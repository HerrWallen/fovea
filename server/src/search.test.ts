import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { type AuthConfig, SESSION_COOKIE_NAME } from './auth.js';
import { validateDataDir } from './fs-service.js';
import {
  computeJumpToLineTransaction,
  computeReplaceAllTransaction,
  computeReplaceCurrentTransaction,
  findDocumentMatches,
  wrapMatchIndex,
} from '../../web/src/editor/docSearch.js';

const TEST_PASSWORD = 'search-test-password';
const TEST_AUTH: AuthConfig = {
  username: 'admin',
  passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4),
  sessionSecret: 'search-test-secret-with-at-least-32-characters-long',
  cookieSecure: true,
};

async function loginCookie(app: FastifyInstance): Promise<Record<string, string>> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: TEST_AUTH.username, password: TEST_PASSWORD },
  });
  const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!;
  return { [SESSION_COOKIE_NAME]: cookie.value };
}

describe('Innehållssökning API (GET /api/search)', () => {
  let tmpBase: string;
  let dataDir: string;
  let outsideDir: string;
  let rootRealPath: string;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-search-'));
    dataDir = path.join(tmpBase, 'vault');
    outsideDir = path.join(tmpBase, 'outside');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    rootRealPath = await validateDataDir(dataDir);
    app = await buildApp({
      rootRealPath,
      auth: TEST_AUTH,
      logLevel: 'silent',
    });
    cookies = await loginCookie(app);
  });

  afterEach(async () => {
    await app.close();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('kräver inloggning (401) och avvisar ogiltig dir (403/400)', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/search?q=test' });
    expect(unauth.statusCode).toBe(401);

    for (const badDir of ['../outside', '.git', '/etc']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/search?q=test&dir=${encodeURIComponent(badDir)}`,
        cookies,
      });
      expect([400, 403]).toContain(res.statusCode);
    }
  });

  it('hittar skiftlägesokänsliga träffar inkl. åäöÅÄÖ, returnerar max 2 utdrag + totalräknare och respekterar dir', async () => {
    await fs.mkdir(path.join(dataDir, 'Projekt', 'simp-md'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'Annat'), { recursive: true });
    await fs.mkdir(path.join(dataDir, '.hidden'), { recursive: true });

    await fs.writeFile(
      path.join(dataDir, 'Projekt', 'simp-md', 'anteckning.md'),
      'Rad 1: Första ÅTERHÄMTNING här\nRad 2: inget\nRad 3: återhämtning igen\nRad 4: tredje Återhämtning\n',
    );
    await fs.writeFile(
      path.join(dataDir, 'Annat', 'utanfor.md'),
      'Även här finns återhämtning i texten.\n',
    );
    // Dold mapp, otillåten filtyp, binär/PDF, symlink ut ur rot och > 2 MiB-fil ska ignoreras
    await fs.writeFile(path.join(dataDir, '.hidden', 'secret.md'), 'återhämtning');
    await fs.writeFile(path.join(dataDir, 'dokument.pdf'), 'återhämtning');
    await fs.writeFile(path.join(dataDir, 'skript.exe'), 'återhämtning');
    await fs.writeFile(path.join(outsideDir, 'ext.md'), 'återhämtning');
    await fs.symlink(path.join(outsideDir, 'ext.md'), path.join(dataDir, 'escape.md'));
    await fs.writeFile(
      path.join(dataDir, 'stor.md'),
      `återhämtning ${'a'.repeat(2 * 1024 * 1024 + 50)}`,
    );

    const globalRes = await app.inject({
      method: 'GET',
      url: `/api/search?q=${encodeURIComponent('återhämtning')}`,
      cookies,
    });
    expect(globalRes.statusCode).toBe(200);
    const globalBody = globalRes.json();
    expect(globalBody.truncated).toBe(false);
    expect(globalBody.hits).toHaveLength(2);
    expect(globalBody.hits.map((h: { path: string }) => h.path)).toEqual([
      'Annat/utanfor.md',
      'Projekt/simp-md/anteckning.md',
    ]);

    const projHit = globalBody.hits[1];
    expect(projHit.totalMatches).toBe(3);
    expect(projHit.snippets).toHaveLength(2);
    expect(projHit.snippets[0].line).toBe(1);
    expect(
      projHit.snippets[0].text.slice(
        projHit.snippets[0].matchStart,
        projHit.snippets[0].matchStart + projHit.snippets[0].matchLength,
      ),
    ).toBe('ÅTERHÄMTNING');
    expect(projHit.snippets[1].line).toBe(3);

    // Med dir-begränsning
    const scopedRes = await app.inject({
      method: 'GET',
      url: `/api/search?q=${encodeURIComponent('återhämtning')}&dir=${encodeURIComponent('Projekt/simp-md')}`,
      cookies,
    });
    expect(scopedRes.statusCode).toBe(200);
    expect(scopedRes.json().hits.map((h: { path: string }) => h.path)).toEqual([
      'Projekt/simp-md/anteckning.md',
    ]);
  });

  it('kapar sökresultat vid 50 filer med truncated: true', async () => {
    for (let i = 1; i <= 55; i++) {
      await fs.writeFile(
        path.join(dataDir, `fil-${String(i).padStart(2, '0')}.md`),
        `Rad med nyckelord i fil ${i}\n`,
      );
    }

    const res = await app.inject({
      method: 'GET',
      url: '/api/search?q=nyckelord',
      cookies,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.hits).toHaveLength(50);
    expect(body.truncated).toBe(true);
  });

  it('stöder maxSnippets och contextChars, klampning av ogiltiga värden och korrekt totalMatches vid flera träffar på samma rad', async () => {
    const longPrefix = 'A'.repeat(90);
    const longSuffix = 'B'.repeat(120);
    const lines = [
      `${longPrefix} salvia och salvia igen ${longSuffix}`,
      'Rad 2 med salvia här',
      'Rad 3 med salvia igen',
      'Rad 4 med salvia nummer fyra',
      'Rad 5 med salvia nummer fem',
      'Rad 6 med salvia nummer sex',
    ];
    await fs.writeFile(path.join(dataDir, 'lang.md'), `${lines.join('\n')}\n`);

    // Standard: 2 snippets, ~100 tecken kontext, totalMatches räknar unika träffrader (6, inte 7)
    const defRes = await app.inject({
      method: 'GET',
      url: '/api/search?q=salvia',
      cookies,
    });
    expect(defRes.statusCode).toBe(200);
    const defHit = defRes.json().hits[0];
    expect(defHit.totalMatches).toBe(6);
    expect(defHit.snippets).toHaveLength(2);
    expect(defHit.snippets[0].text.length).toBeLessThanOrEqual(102);

    // Storsök-parametrar: maxSnippets=4 och contextChars=180
    const bigRes = await app.inject({
      method: 'GET',
      url: '/api/search?q=salvia&maxSnippets=4&contextChars=180',
      cookies,
    });
    expect(bigRes.statusCode).toBe(200);
    const bigHit = bigRes.json().hits[0];
    expect(bigHit.totalMatches).toBe(6);
    expect(bigHit.snippets).toHaveLength(4);
    expect(bigHit.totalMatches - bigHit.snippets.length).toBe(2);
    expect(bigHit.snippets[0].text.length).toBeGreaterThan(140);
    expect(bigHit.snippets[0].text.length).toBeLessThanOrEqual(182);
    const highlighted = bigHit.snippets[0].text.slice(
      bigHit.snippets[0].matchStart,
      bigHit.snippets[0].matchStart + bigHit.snippets[0].matchLength,
    );
    expect(highlighted).toBe('salvia');

    // Ogiltiga och extrema värden klampas säkert
    const clampLow = await app.inject({
      method: 'GET',
      url: '/api/search?q=salvia&maxSnippets=0&contextChars=10',
      cookies,
    });
    expect(clampLow.statusCode).toBe(200);
    expect(clampLow.json().hits[0].snippets).toHaveLength(1);
    expect(clampLow.json().hits[0].snippets[0].text.length).toBeLessThanOrEqual(42);

    const clampHigh = await app.inject({
      method: 'GET',
      url: '/api/search?q=salvia&maxSnippets=999&contextChars=9999',
      cookies,
    });
    expect(clampHigh.statusCode).toBe(200);
    expect(clampHigh.json().hits[0].snippets).toHaveLength(6); // <= 10 och filen har 6 träffrader

    const invalidParams = await app.inject({
      method: 'GET',
      url: '/api/search?q=salvia&maxSnippets=abc&contextChars=NaN',
      cookies,
    });
    expect(invalidParams.statusCode).toBe(200);
    expect(invalidParams.json().hits[0].snippets).toHaveLength(2);

    // Hex/binära strängar avvisas likadant som i Rust-backend och faller tillbaka på standard
    const hexParams = await app.inject({
      method: 'GET',
      url: '/api/search?q=salvia&maxSnippets=0x4&contextChars=0b11111111',
      cookies,
    });
    expect(hexParams.statusCode).toBe(200);
    expect(hexParams.json().hits[0].snippets).toHaveLength(2);
  });
});

describe('Dokumentsök & Ersätt (docSearch.ts)', () => {
  it('hittar alla skiftlägesokänsliga träffar och stegar med wrap-around', () => {
    const matches = findDocumentMatches('Åsa åt Äpple och äpple, ÄPPLE!', 'äpple');
    expect(matches).toHaveLength(3);
    expect(matches.map((m) => m.from)).toEqual([7, 17, 24]);

    expect(wrapMatchIndex(3, 3)).toBe(0);
    expect(wrapMatchIndex(-1, 3)).toBe(2);
    expect(wrapMatchIndex(0, 0)).toBe(-1);
  });

  it('ersätter enstaka träff och hoppar direkt till nästa', () => {
    let state = EditorState.create({
      doc: 'katt hund katt fågel katt',
      extensions: [history()],
    });

    const plan = computeReplaceCurrentTransaction(state, 'katt', 'räv', 0);
    expect(plan).not.toBeNull();
    state = state.update(plan!.tr).state;

    expect(state.doc.toString()).toBe('räv hund katt fågel katt');
    expect(plan!.nextTotal).toBe(2);
    expect(plan!.nextIndex).toBe(0);
    expect(state.selection.main.from).toBe(9);
    expect(state.selection.main.to).toBe(13);
  });

  it('ersätter alla träffar atomärt så ett enda undo-steg återställer allt', () => {
    const original = 'alfa beta Alfa gamma ALFA';
    let state = EditorState.create({
      doc: original,
      extensions: [history()],
    });

    const plan = computeReplaceAllTransaction(state, 'alfa', 'omega');
    expect(plan).not.toBeNull();
    expect(plan!.count).toBe(3);

    state = state.update(plan!.tr).state;
    expect(state.doc.toString()).toBe('omega beta omega gamma omega');

    undo({
      state,
      dispatch: (u) => {
        state = u.state;
      },
    });
    expect(state.doc.toString()).toBe(original);
  });

  it('hoppar till träffrad och markerar sökordet på den raden', () => {
    const state = EditorState.create({
      doc: 'Rad 1\nRad 2 med Sökordet i mitten\nRad 3',
    });
    const tr = computeJumpToLineTransaction(state, 2, 'sökordet');
    const next = state.update(tr).state;
    expect(next.doc.sliceString(next.selection.main.from, next.selection.main.to)).toBe('Sökordet');
  });
});
