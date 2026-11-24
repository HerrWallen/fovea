import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface TreeEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  mtime?: string;
  size?: number;
}

export interface TreeResponse {
  path: string;
  entries: TreeEntry[];
}

export interface FileMeta {
  path: string;
  etag: string;
  mtime: string;
}

export interface FileResponse extends FileMeta {
  name: string;
  content: string;
}

function formatEtag(stat: { mtimeNs: bigint; size: bigint; ino: bigint }): string {
  return `${stat.mtimeNs.toString(36)}-${stat.size.toString(36)}-${stat.ino.toString(36)}`;
}

function formatMtime(stat: { mtimeMs: bigint }): string {
  return new Date(Number(stat.mtimeMs)).toISOString();
}

function isMarkdownFile(name: string): boolean {
  return name.toLowerCase().endsWith('.md');
}

function isWithinRoot(rootRealPath: string, candidateRealPath: string): boolean {
  return (
    candidateRealPath === rootRealPath ||
    candidateRealPath.startsWith(rootRealPath + path.sep)
  );
}

/**
 * Verifies that DATA_DIR is configured, exists as a directory, and is both readable and writable.
 * Fails fast with an actionable error message if any check fails.
 */
export async function validateDataDir(dataDir: string): Promise<string> {
  if (!dataDir || !dataDir.trim()) {
    throw new Error(
      'DATA_DIR är inte angiven. Montera din Markdown-mapp och sätt miljövariabeln DATA_DIR (t.ex. DATA_DIR=/data).',
    );
  }

  let realRoot: string;
  try {
    realRoot = await fs.realpath(dataDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `DATA_DIR ("${dataDir}") saknas eller går inte att läsa (${code ?? 'okänt fel'}). Kontrollera volymmontering och rättigheter.`,
    );
  }

  const stat = await fs.stat(realRoot);
  if (!stat.isDirectory()) {
    throw new Error(`DATA_DIR ("${dataDir}") är inte en mapp.`);
  }

  try {
    await fs.access(realRoot, fsConstants.R_OK | fsConstants.W_OK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `DATA_DIR ("${realRoot}") saknar läs- eller skrivrättigheter (${code ?? 'EACCES'}). Kontrollera user UID:GID i compose.yaml.`,
    );
  }

  const probePath = path.join(
    realRoot,
    `.simp-md-probe-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
  );
  try {
    const handle = await fs.open(probePath, 'wx');
    await handle.close();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `DATA_DIR ("${realRoot}") är inte skrivbar (${code ?? 'okänt fel'}). Kontrollera filsystemets behörigheter och user UID:GID.`,
    );
  } finally {
    await fs.unlink(probePath).catch(() => {});
  }

  return realRoot;
}

export class FsService {
  readonly rootRealPath: string;

  constructor(rootRealPath: string) {
    this.rootRealPath = rootRealPath;
  }

  /**
   * Validates a relative POSIX-style path from the API and returns clean segments.
   * Rejects absolute paths, traversal (".."), backslashes, null bytes, and hidden segments (starting with ".").
   */
  private parseRelativePath(rawPath: string | undefined, allowEmpty: boolean): string[] {
    const input = rawPath ?? '';
    if (input === '') {
      if (allowEmpty) return [];
      throw new HttpError(400, 'invalid_path', 'Sökväg saknas.');
    }

    if (input.includes('\0') || input.includes('\\')) {
      throw new HttpError(400, 'invalid_path', 'Ogiltiga tecken i sökvägen.');
    }

    if (input.startsWith('/') || /^[a-zA-Z]:/.test(input)) {
      throw new HttpError(403, 'forbidden_path', 'Absoluta sökvägar är inte tillåtna.');
    }

    const segments = input.split('/');
    for (const seg of segments) {
      if (seg === '' || seg === '.' || seg === '..') {
        throw new HttpError(403, 'forbidden_path', 'Ogiltig sökväg eller path traversal.');
      }
      if (seg.startsWith('.')) {
        throw new HttpError(403, 'hidden_path', 'Dolda filer och mappar är inte åtkomliga.');
      }
    }

    return segments;
  }

  /**
   * Validates a single filename for creating a new Markdown file.
   * Auto-appends ".md" if omitted.
   */
  private normalizeNewFileName(rawName: string | undefined): string {
    const trimmed = (rawName ?? '').trim();
    if (!trimmed) {
      throw new HttpError(400, 'invalid_filename', 'Filnamn får inte vara tomt.');
    }
    if (
      trimmed.includes('/') ||
      trimmed.includes('\\') ||
      trimmed.includes('\0') ||
      trimmed.includes('..')
    ) {
      throw new HttpError(400, 'invalid_filename', 'Filnamnet innehåller ogiltiga tecken.');
    }
    if (trimmed.startsWith('.')) {
      throw new HttpError(400, 'invalid_filename', 'Filnamnet får inte börja med punkt.');
    }
    return isMarkdownFile(trimmed) ? trimmed : `${trimmed}.md`;
  }

  private async resolveExistingPath(
    segments: string[],
  ): Promise<{ absolutePath: string; realPath: string }> {
    const absolutePath =
      segments.length === 0
        ? this.rootRealPath
        : path.join(this.rootRealPath, ...segments);

    let realPath: string;
    try {
      realPath = await fs.realpath(absolutePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        throw new HttpError(404, 'not_found', 'Filen eller mappen hittades inte.');
      }
      if (code === 'EACCES' || code === 'EPERM') {
        throw new HttpError(403, 'forbidden', 'Åtkomst nekad.');
      }
      throw err;
    }

    if (!isWithinRoot(this.rootRealPath, realPath)) {
      throw new HttpError(403, 'forbidden_path', 'Sökvägen pekar utanför rotmappen.');
    }

    return { absolutePath, realPath };
  }

  async listDirectory(rawPath = ''): Promise<TreeResponse> {
    const segments = this.parseRelativePath(rawPath, true);
    const { realPath } = await this.resolveExistingPath(segments);

    const dirStat = await fs.stat(realPath);
    if (!dirStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
    }

    const dirEntries = await fs.readdir(realPath, { withFileTypes: true });
    const entries: TreeEntry[] = [];

    for (const entry of dirEntries) {
      if (entry.name.startsWith('.')) continue;

      const entryAbsPath = path.join(realPath, entry.name);
      let entryRealPath: string;
      try {
        entryRealPath = await fs.realpath(entryAbsPath);
      } catch {
        // Broken symlink or unreadable entry — skip
        continue;
      }

      if (!isWithinRoot(this.rootRealPath, entryRealPath)) {
        // Symlink pointing outside root — hide from listing
        continue;
      }

      let entryStat;
      try {
        entryStat = await fs.stat(entryRealPath, { bigint: true });
      } catch {
        continue;
      }

      const relPath = [...segments, entry.name].join('/');

      if (entryStat.isDirectory()) {
        entries.push({
          name: entry.name,
          path: relPath,
          type: 'dir',
        });
      } else if (entryStat.isFile() && isMarkdownFile(entry.name)) {
        entries.push({
          name: entry.name,
          path: relPath,
          type: 'file',
          mtime: formatMtime(entryStat),
          size: Number(entryStat.size),
        });
      }
    }

    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, 'sv', { numeric: true, sensitivity: 'base' });
    });

    return {
      path: segments.join('/'),
      entries,
    };
  }

  async readFile(rawPath: string): Promise<FileResponse> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    if (!isMarkdownFile(fileName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Endast .md-filer kan öppnas.');
    }

    const { realPath } = await this.resolveExistingPath(segments);
    const stat = await fs.stat(realPath, { bigint: true });
    if (!stat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    const content = await fs.readFile(realPath, 'utf8');
    return {
      path: segments.join('/'),
      name: fileName,
      content,
      etag: formatEtag(stat),
      mtime: formatMtime(stat),
    };
  }

  async getFileMeta(rawPath: string): Promise<FileMeta> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    if (!isMarkdownFile(fileName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Endast .md-filer stöds.');
    }

    const { realPath } = await this.resolveExistingPath(segments);
    const stat = await fs.stat(realPath, { bigint: true });
    if (!stat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    return {
      path: segments.join('/'),
      etag: formatEtag(stat),
      mtime: formatMtime(stat),
    };
  }

  async createFile(
    rawDir = '',
    rawName = '',
    content = '',
  ): Promise<FileResponse> {
    const dirSegments = this.parseRelativePath(rawDir, true);
    const fileName = this.normalizeNewFileName(rawName);
    const { realPath: parentRealPath } = await this.resolveExistingPath(dirSegments);

    const parentStat = await fs.stat(parentRealPath);
    if (!parentStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Målmappen är inte en giltig mapp.');
    }

    const targetPath = path.join(parentRealPath, fileName);

    // Check if an entry already exists (including broken symlinks)
    try {
      await fs.lstat(targetPath);
      throw new HttpError(409, 'already_exists', `Filen "${fileName}" finns redan.`);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    // Create exclusively via wx flag to avoid race conditions
    let handle;
    try {
      handle = await fs.open(targetPath, 'wx');
      await handle.writeFile(content, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new HttpError(409, 'already_exists', `Filen "${fileName}" finns redan.`);
      }
      throw err;
    } finally {
      await handle?.close();
    }

    const stat = await fs.stat(targetPath, { bigint: true });
    const relPath = [...dirSegments, fileName].join('/');
    return {
      path: relPath,
      name: fileName,
      content,
      etag: formatEtag(stat),
      mtime: formatMtime(stat),
    };
  }

  async saveFile(
    rawPath: string,
    content: string,
    expectedEtag: string | undefined,
    force = false,
  ): Promise<FileMeta> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    if (!isMarkdownFile(fileName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Endast .md-filer kan sparas.');
    }

    if (!force && (!expectedEtag || typeof expectedEtag !== 'string')) {
      throw new HttpError(
        400,
        'missing_etag',
        'Versionsmarkör (etag) krävs vid sparning.',
      );
    }

    // Must already exist on disk — never silently recreate a deleted/moved file!
    const { realPath } = await this.resolveExistingPath(segments);
    const existingStat = await fs.stat(realPath, { bigint: true });
    if (!existingStat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    const currentEtag = formatEtag(existingStat);
    if (!force && currentEtag !== expectedEtag) {
      throw new HttpError(
        409,
        'conflict',
        'Filen har ändrats på disk sedan du öppnade den.',
        {
          currentEtag,
          mtime: formatMtime(existingStat),
        },
      );
    }

    // Atomic write: hidden temp file in the SAME directory + rename
    const dir = path.dirname(realPath);
    const tmpName = `.simp-md-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    const tmpPath = path.join(dir, tmpName);
    const mode = Number(existingStat.mode & 0o777n);

    try {
      await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode });
      await fs.rename(tmpPath, realPath);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }

    const newStat = await fs.stat(realPath, { bigint: true });
    return {
      path: segments.join('/'),
      etag: formatEtag(newStat),
      mtime: formatMtime(newStat),
    };
  }
}
