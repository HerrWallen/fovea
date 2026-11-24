import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { validateDataDir } from './fs-service.js';

describe('simp-md backend API & filsystemssäkerhet', () => {
  let tmpBase: string;
  let dataDir: string;
  let outsideDir: string;
  let app: FastifyInstance;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-test-'));
    dataDir = path.join(tmpBase, 'vault');
    outsideDir = path.join(tmpBase, 'outside');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    const rootRealPath = await validateDataDir(dataDir);
    app = await buildApp({ rootRealPath, logLevel: 'silent' });
  });

  afterEach(async () => {
    await app.close();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('svarar 200 OK på /api/health', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('listar endast vanliga undermappar och .md-filer och döljer dolda filer/mappar samt övriga filtyper', async () => {
    await fs.mkdir(path.join(dataDir, '.obsidian'));
    await fs.mkdir(path.join(dataDir, '.git'));
    await fs.mkdir(path.join(dataDir, 'Anteckningar'));
    await fs.writeFile(path.join(dataDir, '.DS_Store'), 'junk');
    await fs.writeFile(path.join(dataDir, '.obsidian', 'app.json'), '{}');
    await fs.writeFile(path.join(dataDir, 'bild.png'), 'pngdata');
    await fs.writeFile(path.join(dataDir, 'readme.txt'), 'text');
    await fs.writeFile(path.join(dataDir, 'Hem.md'), '# Hem\n');
    await fs.writeFile(path.join(dataDir, 'Anteckningar', 'Idéer.md'), '- punkt 1\n');

    const rootRes = await app.inject({ method: 'GET', url: '/api/tree' });
    expect(rootRes.statusCode).toBe(200);
    const rootBody = rootRes.json();
    expect(rootBody.path).toBe('');
    expect(rootBody.entries.map((e: { name: string; type: string }) => [e.name, e.type])).toEqual([
      ['Anteckningar', 'dir'],
      ['Hem.md', 'file'],
    ]);

    const subRes = await app.inject({
      method: 'GET',
      url: '/api/tree?path=Anteckningar',
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.json().entries.map((e: { name: string }) => e.name)).toEqual(['Idéer.md']);
  });

  it('avvisar path traversal, absoluta sökvägar, dolda sökvägar och symlänkar ut ur rotmappen', async () => {
    const secretPath = path.join(outsideDir, 'hemlig.md');
    await fs.writeFile(secretPath, 'HEMLIGT');
    await fs.symlink(secretPath, path.join(dataDir, 'escape.md'));
    await fs.symlink(outsideDir, path.join(dataDir, 'escape-dir'));
    await fs.mkdir(path.join(dataDir, '.obsidian'));
    await fs.writeFile(path.join(dataDir, '.obsidian', 'note.md'), 'hidden');

    // Symlänkar som pekar utanför rotmappen ska döljas i listningen
    const treeRes = await app.inject({ method: 'GET', url: '/api/tree' });
    expect(treeRes.statusCode).toBe(200);
    expect(treeRes.json().entries).toEqual([]);

    // Path traversal
    const traversal = await app.inject({
      method: 'GET',
      url: '/api/file?path=../outside/hemlig.md',
    });
    expect([400, 403]).toContain(traversal.statusCode);

    // Absolut sökväg
    const abs = await app.inject({
      method: 'GET',
      url: `/api/file?path=${encodeURIComponent(secretPath)}`,
    });
    expect([400, 403]).toContain(abs.statusCode);

    // Dold mapp/fil
    const hidden = await app.inject({
      method: 'GET',
      url: '/api/file?path=.obsidian/note.md',
    });
    expect([400, 403]).toContain(hidden.statusCode);

    // Symlänk ut ur rotmappen
    const symlinkFile = await app.inject({
      method: 'GET',
      url: '/api/file?path=escape.md',
    });
    expect(symlinkFile.statusCode).toBe(403);

    const symlinkDir = await app.inject({
      method: 'GET',
      url: '/api/tree?path=escape-dir',
    });
    expect(symlinkDir.statusCode).toBe(403);
  });

  it('skapar nya filer (med och utan .md), avvisar ogiltiga namn med 400 och dubletter med 409', async () => {
    // Utan .md
    const c1 = await app.inject({
      method: 'POST',
      url: '/api/file',
      payload: { dir: '', name: 'Dagbok', content: '# Dagbok\n' },
    });
    expect(c1.statusCode).toBe(201);
    expect(c1.json().path).toBe('Dagbok.md');

    // Med .md
    const c2 = await app.inject({
      method: 'POST',
      url: '/api/file',
      payload: { dir: '', name: 'Lista.md', content: '- [ ] Testa\n' },
    });
    expect(c2.statusCode).toBe(201);
    expect(c2.json().path).toBe('Lista.md');

    // Dublett → 409 utan att skriva över
    const dup = await app.inject({
      method: 'POST',
      url: '/api/file',
      payload: { dir: '', name: 'Dagbok', content: 'ÖVERSKRIVEN' },
    });
    expect(dup.statusCode).toBe(409);
    expect(await fs.readFile(path.join(dataDir, 'Dagbok.md'), 'utf8')).toBe('# Dagbok\n');

    // Ogiltiga namn → 400
    for (const badName of ['', '   ', '.hidden', 'a/b', '..', '../hack']) {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/file',
        payload: { dir: '', name: badName },
      });
      expect(bad.statusCode).toBe(400);
    }
  });

  it('läser och sparar oförvanskad UTF-8 atomärt och hanterar 409-konflikt samt force-överskrivning', async () => {
    const rawContent = '# Rubrik\r\n\r\n| A | B |\r\n| - | - |\r\n| 1 | 2 |\r\n[[Obsidian-länk]]  \r\n';
    await fs.writeFile(path.join(dataDir, 'Notis.md'), rawContent, 'utf8');

    const readRes = await app.inject({ method: 'GET', url: '/api/file?path=Notis.md' });
    expect(readRes.statusCode).toBe(200);
    const initial = readRes.json();
    expect(initial.content).toBe(rawContent);
    expect(initial.etag).toBeTruthy();

    // Sparning med giltig etag lyckas
    const updatedContent = rawContent + 'Ny rad\n';
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      payload: { path: 'Notis.md', content: updatedContent, etag: initial.etag },
    });
    expect(saveRes.statusCode).toBe(200);
    const saved = saveRes.json();
    expect(saved.etag).not.toBe(initial.etag);
    expect(await fs.readFile(path.join(dataDir, 'Notis.md'), 'utf8')).toBe(updatedContent);

    // Inga kvarlämnade temporärfiler
    const diskEntries = await fs.readdir(dataDir);
    expect(diskEntries.filter((n) => n.startsWith('.simp-md-tmp'))).toEqual([]);

    // Extern ändring på disk → metadata reflekterar nytt etag
    await fs.writeFile(path.join(dataDir, 'Notis.md'), 'Ändrad i Obsidian\n', 'utf8');
    const metaRes = await app.inject({ method: 'GET', url: '/api/file/meta?path=Notis.md' });
    expect(metaRes.statusCode).toBe(200);
    expect(metaRes.json().etag).not.toBe(saved.etag);

    // Sparning med gammal etag → 409 Conflict och disk orörd
    const conflictRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      payload: { path: 'Notis.md', content: 'Min lokala text', etag: saved.etag },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(await fs.readFile(path.join(dataDir, 'Notis.md'), 'utf8')).toBe('Ändrad i Obsidian\n');

    // Sparning med force: true → skriver över
    const forceRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      payload: {
        path: 'Notis.md',
        content: 'Min lokala text',
        etag: saved.etag,
        force: true,
      },
    });
    expect(forceRes.statusCode).toBe(200);
    expect(await fs.readFile(path.join(dataDir, 'Notis.md'), 'utf8')).toBe('Min lokala text');
  });

  it('återskapar aldrig en borttagen/flyttad fil tyst utan returnerar 404 Not Found', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/file',
      payload: { dir: '', name: 'Tillfällig.md', content: 'Hej' },
    });
    const { etag } = createRes.json();

    // Ta bort filen utifrån på disk
    await fs.unlink(path.join(dataDir, 'Tillfällig.md'));

    // Meta-kontroll → 404
    const metaRes = await app.inject({
      method: 'GET',
      url: '/api/file/meta?path=Tillf%C3%A4llig.md',
    });
    expect(metaRes.statusCode).toBe(404);

    // Sparning (även med force: true) → 404 och filen skapas INTE på nytt
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      payload: { path: 'Tillfällig.md', content: 'Ny text', etag, force: true },
    });
    expect(saveRes.statusCode).toBe(404);

    await expect(fs.access(path.join(dataDir, 'Tillfällig.md'))).rejects.toThrow();
  });
});

describe('validateDataDir (startup fail-fast)', () => {
  it('kastar tydligt fel när DATA_DIR saknas eller inte existerar', async () => {
    await expect(validateDataDir('')).rejects.toThrow(/DATA_DIR/);
    await expect(
      validateDataDir(path.join(os.tmpdir(), 'simp-md-nonexistent-dir-xyz')),
    ).rejects.toThrow(/saknas|läsa/);
  });

  it('kastar tydligt fel när DATA_DIR saknar skrivrättigheter', async () => {
    const roDir = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-ro-'));
    try {
      await fs.chmod(roDir, 0o555);
      // Om testerna körs som root ignorerar OS skrivspärr, men annars ska detta fela
      if (process.getuid?.() !== 0) {
        await expect(validateDataDir(roDir)).rejects.toThrow(/skriv/);
      }
    } finally {
      await fs.chmod(roDir, 0o755).catch(() => {});
      await fs.rm(roDir, { recursive: true, force: true });
    }
  });
});
