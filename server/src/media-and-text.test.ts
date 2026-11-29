import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { type AuthConfig, SESSION_COOKIE_NAME } from './auth.js';
import {
  MAX_IMAGE_FILE_BYTES,
  MAX_PDF_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  validateDataDir,
} from './fs-service.js';
import { buildFileTree } from '../../web/src/lib/storage.js';
import {
  extractTextFormatMeta,
  formatFileSize,
  getFileCategory,
  restoreTextFormat,
} from '../../web/src/lib/file-types.js';
import {
  applyFileRenamedOrMoved,
  applyFileTrashed,
  createEmptyTabsState,
  getTabTitle,
  openFileInActiveTab,
} from '../../web/src/lib/tabs.js';

const TEST_PASSWORD = 'media-text-password';
const TEST_AUTH: AuthConfig = {
  username: 'admin',
  passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4),
  sessionSecret: 'media-text-test-secret-with-at-least-32-characters',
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

describe('Etapp 1 – Filindex, sortering, ASSETS_DIR och ren text', () => {
  let tmpBase: string;
  let dataDir: string;
  let rootRealPath: string;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-media-'));
    dataDir = path.join(tmpBase, 'vault');
    await fs.mkdir(dataDir, { recursive: true });
    rootRealPath = await validateDataDir(dataDir);
    app = await buildApp({
      rootRealPath,
      assetsDir: 'attachments',
      auth: TEST_AUTH,
      logLevel: 'silent',
    });
    cookies = await loginCookie(app);
  });

  afterEach(async () => {
    await app.close();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('indexerar allowlistade filtyper, sorterar mappar -> .md -> övriga och exkluderar icke-.md i ASSETS_DIR', async () => {
    await fs.mkdir(path.join(dataDir, 'Mapp'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'assets'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'attachments'), { recursive: true });

    await fs.writeFile(path.join(dataDir, '.DS_Store'), 'junk');
    await fs.writeFile(path.join(dataDir, 'skiss.af'), 'af');
    await fs.writeFile(path.join(dataDir, 'program.exe'), 'exe');
    await fs.writeFile(path.join(dataDir, 'alfa.png'), 'png');
    await fs.writeFile(path.join(dataDir, 'zeta.md'), '# Zeta');
    await fs.writeFile(path.join(dataDir, 'beta.pdf'), '%PDF-1.4');
    await fs.writeFile(path.join(dataDir, 'config.YAML'), 'k: v\n');
    await fs.writeFile(path.join(dataDir, 'assets', 'referens.png'), 'png');
    // Även om det råkar ligga en .md i ASSETS_DIR ska icke-.md där inne hållas dolda
    await fs.writeFile(path.join(dataDir, 'attachments', 'index.md'), 'attachments-md');
    await fs.writeFile(path.join(dataDir, 'attachments', 'pasted.png'), 'png');
    await fs.writeFile(path.join(dataDir, 'attachments', 'hemmis.txt'), 'hemligt ord salvia');

    const treeRes = await app.inject({ method: 'GET', url: '/api/tree', cookies });
    expect(treeRes.statusCode).toBe(200);
    const entries = treeRes.json().entries as Array<{ name: string; type: string }>;
    expect(entries.map((e) => [e.name, e.type])).toEqual([
      ['assets', 'dir'],
      ['attachments', 'dir'],
      ['Mapp', 'dir'],
      ['zeta.md', 'file'],
      ['alfa.png', 'file'],
      ['beta.pdf', 'file'],
      ['config.YAML', 'file'],
    ]);

    const attTree = await app.inject({ method: 'GET', url: '/api/tree?path=attachments', cookies });
    expect(attTree.json().entries.map((e: { name: string }) => e.name)).toEqual(['index.md']);

    const indexRes = await app.inject({ method: 'GET', url: '/api/index', cookies });
    const indexBody = indexRes.json();
    expect(indexBody.files).toContain('zeta.md');
    expect(indexBody.files).toContain('alfa.png');
    expect(indexBody.files).toContain('beta.pdf');
    expect(indexBody.files).toContain('config.YAML');
    expect(indexBody.files).toContain('assets/referens.png');
    expect(indexBody.files).toContain('attachments/index.md');
    expect(indexBody.files).not.toContain('attachments/pasted.png');
    expect(indexBody.files).not.toContain('attachments/hemmis.txt');
    expect(indexBody.files).not.toContain('.DS_Store');
    expect(indexBody.files).not.toContain('skiss.af');
    expect(indexBody.files).not.toContain('program.exe');

    // Frontend tree builder sorterar också Mappar -> .md -> övriga A–Ö
    const tree = buildFileTree(indexBody.dirs, indexBody.files);
    expect(tree.map((n) => n.name)).toEqual([
      'assets',
      'attachments',
      'Mapp',
      'zeta.md',
      'alfa.png',
      'beta.pdf',
      'config.YAML',
    ]);
  });

  it('innehållssöker i .md och textfiler (.txt/.json/.yaml/.yml/.csv/.log <= 2 MiB) och hoppar över ASSETS_DIR icke-.md, > 2 MiB, bilder, PDF och ogiltig UTF-8', async () => {
    await fs.mkdir(path.join(dataDir, 'attachments'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'anteckning.md'), 'Här nämns kanelbulle.\n');
    await fs.writeFile(path.join(dataDir, 'data.json'), '{"bakverk": "kanelbulle"}\n');
    await fs.writeFile(path.join(dataDir, 'app.log'), '[INFO] kanelbulle redo\n');
    await fs.writeFile(path.join(dataDir, 'lista.csv'), 'namn;kommentar\na;kanelbulle\n');
    await fs.writeFile(path.join(dataDir, 'bild.png'), 'kanelbulle');
    await fs.writeFile(path.join(dataDir, 'rapport.pdf'), 'kanelbulle');
    await fs.writeFile(path.join(dataDir, 'attachments', 'skrap.txt'), 'kanelbulle');
    await fs.writeFile(
      path.join(dataDir, 'win1252.csv'),
      Buffer.from([0x6b, 0x61, 0x6e, 0x65, 0x6c, 0x62, 0x75, 0x6c, 0x6c, 0x65, 0x20, 0xe5, 0xe4, 0xf6]),
    );
    await fs.writeFile(
      path.join(dataDir, 'stor.txt'),
      `kanelbulle ${'x'.repeat(MAX_TEXT_FILE_BYTES + 10)}`,
    );

    const res = await app.inject({ method: 'GET', url: '/api/search?q=kanelbulle', cookies });
    expect(res.statusCode).toBe(200);
    const hits = (res.json().hits as Array<{ path: string }>).map((h) => h.path);
    expect(hits).toEqual(['anteckning.md', 'app.log', 'data.json', 'lista.csv']);
  });

  it('läser textfiler, flaggar .log och icke-UTF-8 som läsläge, nekar sparning av dessa och avvisar > 2 MiB med 413', async () => {
    await fs.writeFile(path.join(dataDir, 'tom.txt'), '');
    await fs.writeFile(path.join(dataDir, 'server.log'), 'rad 1\n');
    await fs.writeFile(
      path.join(dataDir, 'excel.csv'),
      Buffer.from('Namn;Stad\nÅsa;Malm\xF6\n', 'latin1'),
    );
    await fs.writeFile(path.join(dataDir, 'stor.txt'), 'a'.repeat(MAX_TEXT_FILE_BYTES + 1));

    const emptyRes = await app.inject({ method: 'GET', url: '/api/file?path=tom.txt', cookies });
    expect(emptyRes.statusCode).toBe(200);
    expect(emptyRes.json().content).toBe('');
    expect(emptyRes.json().readOnly).toBe(false);

    const logRes = await app.inject({ method: 'GET', url: '/api/file?path=server.log', cookies });
    expect(logRes.statusCode).toBe(200);
    expect(logRes.json().readOnly).toBe(true);
    expect(logRes.json().encodingWarning).toBe(false);

    const logSave = await app.inject({
      method: 'PUT',
      url: '/api/file',
      cookies,
      payload: { path: 'server.log', content: 'ny', etag: logRes.json().etag },
    });
    expect(logSave.statusCode).toBe(403);

    const csvRes = await app.inject({ method: 'GET', url: '/api/file?path=excel.csv', cookies });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.json().readOnly).toBe(true);
    expect(csvRes.json().encodingWarning).toBe(true);

    const csvSave = await app.inject({
      method: 'PUT',
      url: '/api/file',
      cookies,
      payload: { path: 'excel.csv', content: 'skriv över', etag: csvRes.json().etag, force: true },
    });
    expect(csvSave.statusCode).toBe(403);
    // Originalbytes på disk är orörda
    expect(await fs.readFile(path.join(dataDir, 'excel.csv'))).toEqual(
      Buffer.from('Namn;Stad\nÅsa;Malm\xF6\n', 'latin1'),
    );

    const largeRes = await app.inject({ method: 'GET', url: '/api/file?path=stor.txt', cookies });
    expect(largeRes.statusCode).toBe(413);
    expect(largeRes.json().error).toBe('file_too_large');
    expect(largeRes.json().size).toBe(MAX_TEXT_FILE_BYTES + 1);
  });

  it('bevarar UTF-8 BOM, CRLF-radslut, tabbar och avslutande radbrytning exakt vid rundgång', async () => {
    const originalDisk = '\uFEFFkol1\tkol2\r\na\t1\r\nb\t2\r\n';
    await fs.writeFile(path.join(dataDir, 'data.csv'), originalDisk, 'utf8');

    const readRes = await app.inject({ method: 'GET', url: '/api/file?path=data.csv', cookies });
    expect(readRes.statusCode).toBe(200);
    const meta = extractTextFormatMeta(readRes.json().content);
    expect(meta.hasBom).toBe(true);
    expect(meta.lineEnding).toBe('\r\n');
    expect(meta.normalized).toBe('kol1\tkol2\na\t1\nb\t2\n');

    const editedNormalized = meta.normalized.replace('b\t2', 'b\t3');
    const diskPayload = restoreTextFormat(editedNormalized, meta);
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      cookies,
      payload: { path: 'data.csv', content: diskPayload, etag: readRes.json().etag },
    });
    expect(saveRes.statusCode).toBe(200);
    expect(await fs.readFile(path.join(dataDir, 'data.csv'), 'utf8')).toBe(
      '\uFEFFkol1\tkol2\r\na\t1\r\nb\t3\r\n',
    );
  });

  it('klassificerar filkategorier och formaterar filstorlekar korrekt', () => {
    expect(getFileCategory('note.MD')).toBe('markdown');
    expect(getFileCategory('config.YAML')).toBe('text');
    expect(getFileCategory('server.log')).toBe('log');
    expect(getFileCategory('diagram.SVG')).toBe('image');
    expect(getFileCategory('rapport.PDF')).toBe('pdf');
    expect(getFileCategory('.DS_Store')).toBeNull();
    expect(getFileCategory('okand.docx')).toBeNull();
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1,5 KiB');
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2 MiB');
  });

  it('Etapp 2: döper om (låst ändelse), flyttar och slänger/återställer .png, .pdf och .json med krocksuffix före ändelsen', async () => {
    await fs.mkdir(path.join(dataDir, 'Arkiv'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'bild.png'), 'png1');
    await fs.writeFile(path.join(dataDir, 'config.yml'), 'a: 1\n');
    await fs.writeFile(path.join(dataDir, 'rapport.pdf'), '%PDF-1.4');
    await fs.writeFile(path.join(dataDir, 'data.json'), '{"x":1}');

    // Försök byta filändelse avvisas (400)
    const badExt1 = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      cookies,
      payload: { path: 'config.yml', newName: 'config.yaml' },
    });
    expect(badExt1.statusCode).toBe(400);

    const badExt2 = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      cookies,
      payload: { path: 'data.json', newName: 'data.md' },
    });
    expect(badExt2.statusCode).toBe(400);

    // Döp om bild.png -> skiss.png och flytta till Arkiv
    const ren = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      cookies,
      payload: { path: 'bild.png', newName: 'skiss.png' },
    });
    expect(ren.statusCode).toBe(200);
    expect(ren.json().path).toBe('skiss.png');

    const mov = await app.inject({
      method: 'POST',
      url: '/api/file/move',
      cookies,
      payload: { path: 'skiss.png', targetDir: 'Arkiv' },
    });
    expect(mov.statusCode).toBe(200);
    expect(mov.json().path).toBe('Arkiv/skiss.png');

    // Krocksuffix i papperskorg & återställning före filändelse
    const t1 = await app.inject({
      method: 'POST',
      url: '/api/trash/file',
      cookies,
      payload: { path: 'Arkiv/skiss.png' },
    });
    expect(t1.statusCode).toBe(200);
    expect(t1.json().trashedPath).toBe('Arkiv/skiss.png');

    await fs.writeFile(path.join(dataDir, 'Arkiv', 'skiss.png'), 'png2');
    const t2 = await app.inject({
      method: 'POST',
      url: '/api/trash/file',
      cookies,
      payload: { path: 'Arkiv/skiss.png' },
    });
    expect(t2.statusCode).toBe(200);
    expect(t2.json().trashedPath).toBe('Arkiv/skiss-2.png');

    // Släng rapport.pdf och data.json
    expect(
      (await app.inject({ method: 'POST', url: '/api/trash/file', cookies, payload: { path: 'rapport.pdf' } })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/api/trash/file', cookies, payload: { path: 'data.json' } })).statusCode,
    ).toBe(200);

    // Återställ Arkiv/skiss.png när en ny fil redan finns på plats -> Arkiv/skiss (återställd).png
    await fs.writeFile(path.join(dataDir, 'Arkiv', 'skiss.png'), 'png3');
    const rest = await app.inject({
      method: 'POST',
      url: '/api/trash/restore',
      cookies,
      payload: { trashPath: 'Arkiv/skiss.png' },
    });
    expect(rest.statusCode).toBe(200);
    expect(rest.json().restoredPath).toBe('Arkiv/skiss (återställd).png');

    // Fliktitlar behåller ändelse för icke-.md
    expect(getTabTitle({ name: 'anteckning.md', isDraft: false })).toBe('anteckning');
    expect(getTabTitle({ name: 'skiss.png', isDraft: false })).toBe('skiss.png');
    expect(getTabTitle({ name: 'rapport.pdf', isDraft: false })).toBe('rapport.pdf');
  });

  it('Etapp 2: SVG har sandbox-CSP + nosniff, bild > 25 MiB ger 413 inline men tillåts med ?download=1, och /api/file/meta inkluderar size', async () => {
    await fs.writeFile(
      path.join(dataDir, 'vektor.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    );
    const svgRes = await app.inject({
      method: 'GET',
      url: '/api/asset?path=vektor.svg',
      cookies,
    });
    expect(svgRes.statusCode).toBe(200);
    expect(svgRes.headers['x-content-type-options']).toBe('nosniff');
    expect(svgRes.headers['content-security-policy']).toContain('sandbox');

    const metaRes = await app.inject({
      method: 'GET',
      url: '/api/file/meta?path=vektor.svg',
      cookies,
    });
    expect(metaRes.statusCode).toBe(200);
    expect(metaRes.json().size).toBeGreaterThan(10);

    // Stor bild (> 25 MiB): 413 vid inline-visning, 200 attachment vid ?download=1
    const bigPngPath = path.join(dataDir, 'jatte.png');
    const handle = await fs.open(bigPngPath, 'w');
    await handle.truncate(MAX_IMAGE_FILE_BYTES + 10);
    await handle.close();

    const inlineBig = await app.inject({
      method: 'GET',
      url: '/api/asset?path=jatte.png',
      cookies,
    });
    expect(inlineBig.statusCode).toBe(413);

    const downloadBig = await app.inject({
      method: 'GET',
      url: '/api/asset?path=jatte.png&download=1',
      cookies,
    });
    expect(downloadBig.statusCode).toBe(200);
    expect(downloadBig.headers['content-disposition']).toContain('attachment');
    expect(downloadBig.headers['x-content-type-options']).toBe('nosniff');
  });

  it('Etapp 3: PDF serveras inline med nosniff, respekterar 50 MiB-gräns och tillåter ?download=1', async () => {
    await fs.writeFile(path.join(dataDir, 'manual.pdf'), '%PDF-1.4\n%%EOF\n');

    const inlinePdf = await app.inject({
      method: 'GET',
      url: '/api/asset?path=manual.pdf',
      cookies,
    });
    expect(inlinePdf.statusCode).toBe(200);
    expect(inlinePdf.headers['content-type']).toContain('application/pdf');
    expect(inlinePdf.headers['content-disposition']).toContain('inline');
    expect(inlinePdf.headers['x-content-type-options']).toBe('nosniff');

    const bigPdfPath = path.join(dataDir, 'tung.pdf');
    const handle = await fs.open(bigPdfPath, 'w');
    await handle.truncate(MAX_PDF_FILE_BYTES + 10);
    await handle.close();

    const inlineBigPdf = await app.inject({
      method: 'GET',
      url: '/api/asset?path=tung.pdf',
      cookies,
    });
    expect(inlineBigPdf.statusCode).toBe(413);
    expect(inlineBigPdf.json().error).toBe('file_too_large');

    const downloadBigPdf = await app.inject({
      method: 'GET',
      url: '/api/asset?path=tung.pdf&download=1',
      cookies,
    });
    expect(downloadBigPdf.statusCode).toBe(200);
    expect(downloadBigPdf.headers['content-disposition']).toContain('attachment');
    expect(downloadBigPdf.headers['x-content-type-options']).toBe('nosniff');

    // Textfil > 2 MiB ger 413 på /api/file men laddas ned med /api/asset?download=1
    const bigTxtPath = path.join(dataDir, 'stor.txt');
    await fs.writeFile(bigTxtPath, 'a'.repeat(MAX_TEXT_FILE_BYTES + 10));
    const readBigTxt = await app.inject({
      method: 'GET',
      url: '/api/file?path=stor.txt',
      cookies,
    });
    expect(readBigTxt.statusCode).toBe(413);

    const downloadBigTxt = await app.inject({
      method: 'GET',
      url: '/api/asset?path=stor.txt&download=1',
      cookies,
    });
    expect(downloadBigTxt.statusCode).toBe(200);
    expect(downloadBigTxt.headers['content-disposition']).toContain('attachment');
  });

  it('Etapp 1–3 web-hjälpfunktioner: trädsortering, BOM/CRLF/tabb-bevarande och flikuppdateringar', () => {
    const tree = buildFileTree(
      ['Mapp'],
      ['bild.png', 'zeta.md', 'Mapp/inuti.txt', 'alfa.md', 'rapport.pdf'],
    );
    expect(tree.map((n) => n.name)).toEqual(['Mapp', 'alfa.md', 'zeta.md', 'bild.png', 'rapport.pdf']);

    const emptyMeta = extractTextFormatMeta('');
    expect(restoreTextFormat('', emptyMeta)).toBe('');

    const crlfMeta = extractTextFormatMeta('\uFEFFa\t1\r\nb\t2\r\n');
    expect(crlfMeta.hasBom).toBe(true);
    expect(crlfMeta.lineEnding).toBe('\r\n');
    expect(restoreTextFormat('a\t1\nb\t3\n', crlfMeta)).toBe('\uFEFFa\t1\r\nb\t3\r\n');

    expect(getFileCategory('diagram.svg')).toBe('image');
    expect(getFileCategory('manual.pdf')).toBe('pdf');
    expect(formatFileSize(1536)).toContain('KiB');

    let tabs = createEmptyTabsState();
    tabs = openFileInActiveTab(
      tabs,
      {
        path: 'skiss.png',
        name: 'skiss.png',
        etag: 'e1',
        fileCategory: 'image',
        savedContent: '',
        content: '',
      },
      't1',
    ).state;
    tabs = applyFileRenamedOrMoved(tabs, 'skiss.png', {
      path: 'Bilder/ny-skiss.png',
      name: 'ny-skiss.png',
    });
    expect(tabs.tabs[0]?.path).toBe('Bilder/ny-skiss.png');
    expect(getTabTitle(tabs.tabs[0]!)).toBe('ny-skiss.png');

    tabs = applyFileTrashed(tabs, 'Bilder/ny-skiss.png');
    expect(tabs.tabs).toHaveLength(0);
    expect(tabs.recentlyClosed).toHaveLength(0);
  });

  it('Motgranskning: bevarar blandade radslut och ensamma CR, validerar trasig PDF (422) + HEAD, och hindrar ASSETS_DIR-symlänkläcka', async () => {
    // 1. Blandade radslut (CRLF + LF + ensamt \r) och enstaka teckenändring bevarar orörda radslut exakt
    const mixedDisk = '\uFEFFrad1\r\nrad2\nrad3\rrad4\r\n';
    const meta = extractTextFormatMeta(mixedDisk);
    expect(meta.mixedLineEndings).toBe(true);
    expect(meta.normalized).toBe('rad1\nrad2\nrad3\nrad4\n');
    expect(restoreTextFormat(meta.normalized, meta)).toBe(mixedDisk);
    expect(restoreTextFormat('rad1\nrad2!\nrad3\nrad4\n', meta)).toBe(
      '\uFEFFrad1\r\nrad2!\nrad3\rrad4\r\n',
    );
    expect(restoreTextFormat('rad1\nny\nrad2\nrad3\nrad4\n', meta)).toBe(
      '\uFEFFrad1\r\nny\r\nrad2\nrad3\rrad4\r\n',
    );

    // 2. Trasig/avkortad PDF -> 422 på inline GET och HEAD, 200 med ?download=1
    await fs.writeFile(path.join(dataDir, 'trasig.pdf'), '%PDF-1.4\navhuggen');
    const badHead = await app.inject({
      method: 'HEAD',
      url: '/api/asset?path=trasig.pdf',
      cookies,
    });
    expect(badHead.statusCode).toBe(422);

    const badGet = await app.inject({
      method: 'GET',
      url: '/api/asset?path=trasig.pdf',
      cookies,
    });
    expect(badGet.statusCode).toBe(422);
    expect(badGet.json().error).toBe('invalid_pdf');

    const badDownload = await app.inject({
      method: 'GET',
      url: '/api/asset?path=trasig.pdf&download=1',
      cookies,
    });
    expect(badDownload.statusCode).toBe(200);
    expect(badDownload.headers['content-disposition']).toContain('attachment');

    await fs.writeFile(path.join(dataDir, 'ok.pdf'), '%PDF-1.4\n%%EOF\n');
    const okHead = await app.inject({
      method: 'HEAD',
      url: '/api/asset?path=ok.pdf',
      cookies,
    });
    expect(okHead.statusCode).toBe(200);
    expect(okHead.headers['content-type']).toContain('application/pdf');
    expect(okHead.headers['content-disposition']).toBe('inline');

    const okGet = await app.inject({
      method: 'GET',
      url: '/api/asset?path=ok.pdf',
      cookies,
    });
    expect(okGet.statusCode).toBe(200);
    expect(okGet.headers['content-length']).toBe('15');

    // 3. Symlänk utanför ASSETS_DIR som pekar in i ASSETS_DIR döljs i index, tree och sökning
    await fs.mkdir(path.join(dataDir, 'attachments'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'attachments', 'dold-anteckning.txt'), 'hemligbilaga');
    await fs.symlink(
      path.join(dataDir, 'attachments', 'dold-anteckning.txt'),
      path.join(dataDir, 'genvag.txt'),
    );

    const indexRes = await app.inject({ method: 'GET', url: '/api/index', cookies });
    expect(indexRes.statusCode).toBe(200);
    expect(indexRes.json().files).not.toContain('genvag.txt');

    const treeRes = await app.inject({ method: 'GET', url: '/api/tree', cookies });
    expect(treeRes.statusCode).toBe(200);
    expect(treeRes.json().entries.map((e: { name: string }) => e.name)).not.toContain('genvag.txt');

    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/search?q=hemligbilaga',
      cookies,
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().hits).toHaveLength(0);
  });
});
