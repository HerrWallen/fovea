import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getBreadcrumbSegments,
  getDirectChildDirs,
  isVirtualInboxDir,
  resolveCreateDefaultDir,
  resolveDirOnModeChange,
  searchFolders,
} from '../../web/src/lib/folder-picker.js';
import { buildApp } from './app.js';

describe('Smart mappväljare – frontend-hjälplogik (folder-picker.ts)', () => {
  const dirs = [
    'Anteckningar',
    'Anteckningar/Arkiv',
    'Projekt',
    'Projekt/Arkiv',
    'Projekt/inbox',
    'Projekt/spec',
    'UtanInkorg',
    'UtanInkorg/docs',
    'UtanInkorg/sub',
    'UtanInkorg/sub/inbox',
  ];

  it.each([
    [null, 'inbox'],
    ['Projekt', 'Projekt/inbox'],
    ['UtanInkorg', 'UtanInkorg'],
  ])('använder filens mappstandard för Ny skiss med Mappzoom %j', (zoomedDir, expected) => {
    expect(
      resolveCreateDefaultDir({ mode: 'sketch', contextDir: null, zoomedDir, inboxDir: 'inbox', dirs }),
    ).toBe(expected);
  });

  it('väljer huvudmappens Inkorg för Ny fil och Huvudmapp för Ny mapp utan Mappzoom', () => {
    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: null,
        zoomedDir: null,
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('inbox');

    expect(
      resolveCreateDefaultDir({
        mode: 'folder',
        contextDir: null,
        zoomedDir: null,
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('');

    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: null,
        zoomedDir: null,
        inboxDir: '',
        dirs,
      }),
    ).toBe('');
  });

  it('matchar lokal Inkorg skiftlägesokänsligt på sista segmentet av inboxDir vid Mappzoom', () => {
    // Enkelt segment: "Inbox" -> hittar befintlig "Projekt/inbox"
    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: null,
        zoomedDir: 'Projekt',
        inboxDir: 'Inbox',
        dirs,
      }),
    ).toBe('Projekt/inbox');

    // Flerledad sökväg: "Anteckningar/Inbox" -> sista segmentet "Inbox" matchar "Projekt/inbox"
    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: null,
        zoomedDir: 'Projekt',
        inboxDir: 'Anteckningar/Inbox',
        dirs,
      }),
    ).toBe('Projekt/inbox');

    // Mapp utan direktundermapp "inbox" (trots nästlad UtanInkorg/sub/inbox) -> faller tillbaka på Z
    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: null,
        zoomedDir: 'UtanInkorg',
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('UtanInkorg');

    // Tom inboxDir -> väljer Z direkt
    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: null,
        zoomedDir: 'Projekt',
        inboxDir: '',
        dirs,
      }),
    ).toBe('Projekt');

    // Ny mapp med aktiv Mappzoom -> alltid Z
    expect(
      resolveCreateDefaultDir({
        mode: 'folder',
        contextDir: null,
        zoomedDir: 'Projekt',
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('Projekt');
  });

  it('behåller kontextvald mapp vid växling mellan Ny fil och Ny mapp', () => {
    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: 'Anteckningar/Arkiv',
        zoomedDir: 'Projekt',
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('Anteckningar/Arkiv');

    expect(
      resolveCreateDefaultDir({
        mode: 'folder',
        contextDir: 'Anteckningar/Arkiv',
        zoomedDir: 'Projekt',
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('Anteckningar/Arkiv');
  });

  it('växlar automatiskt mellan Inkorg och Huvudmapp/Mappzoom före manuell navigering men låser mappen efter manuell navigering', () => {
    // Före manuell navigering utan Mappzoom: Ny fil (inbox) -> Ny mapp ("") -> Ny fil (inbox)
    expect(
      resolveDirOnModeChange({
        currentDir: 'inbox',
        nextMode: 'folder',
        hasManualNav: false,
        contextDir: null,
        zoomedDir: null,
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('');

    expect(
      resolveDirOnModeChange({
        currentDir: '',
        nextMode: 'file',
        hasManualNav: false,
        contextDir: null,
        zoomedDir: null,
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('inbox');

    // Före manuell navigering med Mappzoom på Projekt: Projekt/inbox <-> Projekt
    expect(
      resolveDirOnModeChange({
        currentDir: 'Projekt/inbox',
        nextMode: 'folder',
        hasManualNav: false,
        contextDir: null,
        zoomedDir: 'Projekt',
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('Projekt');

    // Efter manuell navigering (eller + Ny mapp här): vald mapp behålls alltid vid lägesbyte
    expect(
      resolveDirOnModeChange({
        currentDir: 'Anteckningar/Arkiv',
        nextMode: 'folder',
        hasManualNav: true,
        contextDir: null,
        zoomedDir: 'Projekt',
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('Anteckningar/Arkiv');

    expect(
      resolveDirOnModeChange({
        currentDir: 'Anteckningar/Arkiv',
        nextMode: 'file',
        hasManualNav: true,
        contextDir: null,
        zoomedDir: null,
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('Anteckningar/Arkiv');

    // Kontextvald mapp behålls alltid även utan manuell navigering
    expect(
      resolveDirOnModeChange({
        currentDir: 'Projekt/spec',
        nextMode: 'folder',
        hasManualNav: false,
        contextDir: 'Projekt/spec',
        zoomedDir: null,
        inboxDir: 'inbox',
        dirs,
      }),
    ).toBe('Projekt/spec');
  });

  it('identifierar virtuell Inkorg när den saknas i dirs', () => {
    expect(isVirtualInboxDir('inbox', 'inbox', dirs)).toBe(true);
    expect(isVirtualInboxDir('inbox', 'inbox', [...dirs, 'inbox'])).toBe(false);
    expect(isVirtualInboxDir('Projekt', 'inbox', dirs)).toBe(false);
    expect(isVirtualInboxDir('', '', dirs)).toBe(false);
  });

  it('listar endast direktundermappar per nivå och bygger klickbara brödsmulor', () => {
    expect(getDirectChildDirs(dirs, '').map((e) => e.name)).toEqual([
      'Anteckningar',
      'Projekt',
      'UtanInkorg',
    ]);
    expect(getDirectChildDirs(dirs, 'Projekt').map((e) => e.path)).toEqual([
      'Projekt/Arkiv',
      'Projekt/inbox',
      'Projekt/spec',
    ]);
    expect(getDirectChildDirs(dirs, 'Projekt/spec')).toEqual([]);

    expect(getBreadcrumbSegments('', 'priv-ai')).toEqual([{ path: '', label: 'priv-ai' }]);
    expect(getBreadcrumbSegments('Projekt/inbox', 'priv-ai')).toEqual([
      { path: '', label: 'priv-ai' },
      { path: 'Projekt', label: 'Projekt' },
      { path: 'Projekt/inbox', label: 'inbox' },
    ]);
  });

  it('söker platt över hela Huvudmapp inkl. toppnivå, likadana mappnamn och virtuell Inkorg', () => {
    const arkivHits = searchFolders(dirs, 'arkiv', 'priv-ai', 'inbox');
    expect(arkivHits).toEqual([
      { path: 'Anteckningar/Arkiv', name: 'Arkiv', parent: 'Anteckningar', isRoot: false, isVirtual: false },
      { path: 'Projekt/Arkiv', name: 'Arkiv', parent: 'Projekt', isRoot: false, isVirtual: false },
    ]);

    const rootHits = searchFolders(dirs, 'priv-ai', 'priv-ai', 'inbox');
    expect(rootHits.some((h) => h.isRoot && h.path === '' && h.name === 'priv-ai')).toBe(true);

    const inboxHits = searchFolders(dirs, 'inbox', 'priv-ai', 'inbox');
    expect(inboxHits.some((h) => h.path === 'inbox' && h.isVirtual)).toBe(true);
    expect(inboxHits.some((h) => h.path === 'Projekt/inbox' && !h.isVirtual)).toBe(true);
  });
});

describe('Auto-skapande av saknad konfigurerad Inkorg i Node-backend', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function buildTestApp(inboxDir: string) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-inbox-auto-'));
    const rootRealPath = await fs.realpath(dataDir);
    tempDirs.push(dataDir);
    const passwordHash = await bcrypt.hash('secret', 4);
    const app = await buildApp({
      rootRealPath,
      inboxDir,
      auth: {
        username: 'tester',
        passwordHash,
        sessionSecret: 'a-very-long-test-session-secret-0123456789',
        cookieSecure: false,
      },
      logLevel: 'silent',
    });
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'tester', password: 'secret' },
    });
    const cookie = loginRes.cookies[0];
    return { app, dataDir, cookieHeader: `${cookie.name}=${cookie.value}` };
  }

  it('auto-skapar saknad konfigurerad inboxDir vid POST /api/file och POST /api/folder, men ger 404 för andra obefintliga mappar', async () => {
    const { app, dataDir, cookieHeader } = await buildTestApp('Anteckningar/Inkorg');

    // Annan icke-existerande mapp ska fortsatt ge 404
    const missingFile = await app.inject({
      method: 'POST',
      url: '/api/file',
      headers: { cookie: cookieHeader },
      payload: { dir: 'borttagen-mapp', name: 'test', content: '' },
    });
    expect(missingFile.statusCode).toBe(404);

    const missingSub = await app.inject({
      method: 'POST',
      url: '/api/file',
      headers: { cookie: cookieHeader },
      payload: { dir: 'Anteckningar/Inkorg/extra', name: 'test', content: '' },
    });
    expect(missingSub.statusCode).toBe(404);

    // Exakt match mot konfigurerad inboxDir auto-skapas vid POST /api/file
    const createdFile = await app.inject({
      method: 'POST',
      url: '/api/file',
      headers: { cookie: cookieHeader },
      payload: { dir: 'Anteckningar/Inkorg', name: 'notering', content: '' },
    });
    expect(createdFile.statusCode).toBe(201);
    expect(createdFile.json().path).toBe('Anteckningar/Inkorg/notering.md');

    const stat = await fs.stat(path.join(dataDir, 'Anteckningar', 'Inkorg', 'notering.md'));
    expect(stat.isFile()).toBe(true);

    await app.close();
  });

  it('auto-skapar saknad konfigurerad inboxDir även vid POST /api/folder (t.ex. + Ny mapp här)', async () => {
    const { app, cookieHeader } = await buildTestApp('inbox');

    const createdFolder = await app.inject({
      method: 'POST',
      url: '/api/folder',
      headers: { cookie: cookieHeader },
      payload: { dir: 'inbox', name: 'snabbprojekt' },
    });
    expect(createdFolder.statusCode).toBe(201);
    expect(createdFolder.json().path).toBe('inbox/snabbprojekt');

    // Annan obefintlig föräldramapp ger fortsatt 404
    const missingParent = await app.inject({
      method: 'POST',
      url: '/api/folder',
      headers: { cookie: cookieHeader },
      payload: { dir: 'finns-inte', name: 'sub' },
    });
    expect(missingParent.statusCode).toBe(404);

    await app.close();
  });
});
