import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveOverviewFolder } from '../timeline.js';
import { MAX_EXCALIDRAW_FILE_BYTES } from './excalidraw.js';
import { resolveTemplatesDir } from './index.js';
import {
  isKanbanDirReal,
  listDirectMarkdownEntries,
  updateKanbanReferencesAfterRename,
} from './kanban.js';
import {
  type FsServiceContext,
  HttpError,
  LOSSY_UTF8_DECODER,
  MAX_TEXT_FILE_BYTES,
  STRICT_UTF8_DECODER,
  formatBirthtime,
  formatEtag,
  formatMtime,
  formatTimestampMinute,
  getFileCategory,
  isAllowedFile,
  isMarkdownFile,
  isWithinRoot,
  parseRelativePath,
  resolveExistingPath,
  resolveOrAutoCreateParentDir,
  splitFileExt,
  validateRelativeDirPath,
  validateWindowsSafeName,
  writeAtomicUtf8,
} from './paths.js';

export interface FileMeta {
  path: string;
  etag: string;
  mtime: string;
  birthtime?: string;
  size?: number;
}

export interface FileResponse extends FileMeta {
  name: string;
  content: string;
  readOnly?: boolean;
  encodingWarning?: boolean;
}

export interface FolderResponse {
  name: string;
  path: string;
}

export interface MoveRenameResponse extends FileMeta {
  oldPath: string;
  name: string;
  kanbanRefUpdates?: {
    updatedRefs: number;
    failedCards: Array<{ path: string; error: string }>;
  };
}

/**
 * Validates a single filename for creating a new Markdown file.
 * Auto-appends ".md" if omitted.
 */
function normalizeNewFileName(rawName: string | undefined): string {
  const trimmed = validateWindowsSafeName(rawName, 'invalid_filename', 'Filnamnet');
  if (isMarkdownFile(trimmed)) {
    const stem = validateWindowsSafeName(trimmed.slice(0, -3), 'invalid_filename', 'Filnamnet');
    return `${stem}${trimmed.slice(-3)}`;
  }
  return `${trimmed}.md`;
}

function normalizeRenamedFileName(oldName: string, rawNewName: string | undefined): string {
  const trimmed = validateWindowsSafeName(rawNewName, 'invalid_filename', 'Filnamnet');

  const [, oldExt] = splitFileExt(oldName);

  if (isMarkdownFile(oldName)) {
    if (trimmed.toLowerCase().endsWith('.md')) {
      const stem = validateWindowsSafeName(trimmed.slice(0, -3), 'invalid_filename', 'Filnamnet');
      return `${stem}${oldExt || '.md'}`;
    }
    const [, typedExtRaw] = splitFileExt(trimmed);
    const typedExt = typedExtRaw.toLowerCase();
    if (typedExt && typedExt !== '.md' && getFileCategory(trimmed) !== null) {
      throw new HttpError(
        400,
        'extension_change_forbidden',
        'Filändelsen är låst och kan inte ändras.',
      );
    }
    return `${trimmed}${oldExt || '.md'}`;
  }

  const [, typedExt] = splitFileExt(trimmed);
  if (oldExt && typedExt.toLowerCase() === oldExt.toLowerCase()) {
    if (trimmed.length <= oldExt.length) {
      throw new HttpError(400, 'invalid_filename', 'Filnamnet saknar namn före filändelsen.');
    }
    const stem = validateWindowsSafeName(
      trimmed.slice(0, trimmed.length - oldExt.length),
      'invalid_filename',
      'Filnamnet',
    );
    return `${stem}${oldExt}`;
  }

  if (typedExt) {
    throw new HttpError(
      400,
      'extension_change_forbidden',
      'Filändelsen är låst och kan inte ändras.',
    );
  }

  return `${trimmed}${oldExt}`;
}

export async function readFile(rootRealPath: string, rawPath: string): Promise<FileResponse> {
  const segments = parseRelativePath(rawPath, false);
  const fileName = segments[segments.length - 1];
  const category = getFileCategory(fileName);
  if (
    category !== 'markdown' &&
    category !== 'text' &&
    category !== 'log' &&
    category !== 'excalidraw'
  ) {
    throw new HttpError(
      400,
      'unsupported_file_type',
      'Endast .md, skisser (.excalidraw, .excalidraw.svg) och tillåtna textfiler kan öppnas.',
    );
  }

  const { realPath } = await resolveExistingPath(rootRealPath, segments);
  const stat = await fs.stat(realPath, { bigint: true });
  if (!stat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
  }

  const size = Number(stat.size);
  if (category === 'excalidraw' && size > MAX_EXCALIDRAW_FILE_BYTES) {
    throw new HttpError(
      413,
      'file_too_large',
      'Skissfilen är större än 8 MiB och kan inte öppnas i editorn.',
      {
        size,
        maxBytes: MAX_EXCALIDRAW_FILE_BYTES,
        path: segments.join('/'),
        name: fileName,
        etag: formatEtag(stat),
        mtime: formatMtime(stat),
        birthtime: formatBirthtime(stat),
      },
    );
  }
  if (category !== 'markdown' && category !== 'excalidraw' && size > MAX_TEXT_FILE_BYTES) {
    throw new HttpError(
      413,
      'file_too_large',
      'Textfilen är större än 2 MiB och kan inte öppnas i editorn.',
      {
        size,
        maxBytes: MAX_TEXT_FILE_BYTES,
        path: segments.join('/'),
        name: fileName,
        etag: formatEtag(stat),
        mtime: formatMtime(stat),
        birthtime: formatBirthtime(stat),
      },
    );
  }

  const buf = await fs.readFile(realPath);
  let content: string;
  let encodingWarning = false;
  try {
    content = STRICT_UTF8_DECODER.decode(buf);
  } catch {
    content = LOSSY_UTF8_DECODER.decode(buf);
    encodingWarning = true;
  }

  return {
    path: segments.join('/'),
    name: fileName,
    content,
    etag: formatEtag(stat),
    mtime: formatMtime(stat),
    birthtime: formatBirthtime(stat),
    size,
    readOnly: category === 'log' || encodingWarning,
    encodingWarning,
  };
}

export async function getFileMeta(rootRealPath: string, rawPath: string): Promise<FileMeta> {
  const segments = parseRelativePath(rawPath, false);
  const fileName = segments[segments.length - 1];
  if (!isAllowedFile(fileName)) {
    throw new HttpError(400, 'unsupported_file_type', 'Filtypen stöds inte.');
  }

  const { realPath } = await resolveExistingPath(rootRealPath, segments);
  const stat = await fs.stat(realPath, { bigint: true });
  if (!stat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
  }

  return {
    path: segments.join('/'),
    etag: formatEtag(stat),
    mtime: formatMtime(stat),
    birthtime: formatBirthtime(stat),
    size: Number(stat.size),
  };
}

export async function createFile(
  rootRealPath: string,
  rawDir = '',
  rawName = '',
  content = '',
  autoCreateInboxDir = '',
): Promise<FileResponse> {
  const dirSegments = parseRelativePath(rawDir, true);
  const fileName = normalizeNewFileName(rawName);
  const parentRealPath = await resolveOrAutoCreateParentDir(
    rootRealPath,
    dirSegments,
    autoCreateInboxDir,
  );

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

  try {
    if (!content) {
      await fs.writeFile(targetPath, '', { flag: 'wx' });
    } else {
      const tmpName = `.fovea-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
      const tmpPath = path.join(parentRealPath, tmpName);
      const temporary = await fs.open(tmpPath, 'wx');
      try {
        try {
          await temporary.writeFile(content, 'utf8');
        } finally {
          await temporary.close();
        }
        // Publish the complete file without replacing a concurrent create.
        try {
          await fs.link(tmpPath, targetPath);
        } catch (error) {
          if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) {
            throw error;
          }
          await fs.writeFile(targetPath, content, { encoding: 'utf8', flag: 'wx' });
        }
      } finally {
        await fs.unlink(tmpPath).catch(() => {});
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new HttpError(409, 'already_exists', `Filen "${fileName}" finns redan.`);
    }
    throw err;
  }

  const stat = await fs.stat(targetPath, { bigint: true });
  const relPath = [...dirSegments, fileName].join('/');
  return {
    path: relPath,
    name: fileName,
    content,
    etag: formatEtag(stat),
    mtime: formatMtime(stat),
    birthtime: formatBirthtime(stat),
  };
}

export async function saveFile(
  rootRealPath: string,
  rawPath: string,
  content: string,
  expectedEtag: string | undefined,
  force = false,
): Promise<FileMeta> {
  const segments = parseRelativePath(rawPath, false);
  const fileName = segments[segments.length - 1];
  const category = getFileCategory(fileName);
  if (category === 'log') {
    throw new HttpError(
      403,
      'read_only_file',
      'Loggfiler (.log) öppnas alltid i läsläge och kan inte ändras.',
    );
  }
  if (category !== 'markdown' && category !== 'text' && category !== 'excalidraw') {
    throw new HttpError(
      400,
      'unsupported_file_type',
      'Endast Markdown-, skiss- och redigerbara textfiler kan sparas.',
    );
  }
  if (category === 'excalidraw') {
    const byteSize = Buffer.byteLength(content, 'utf8');
    if (byteSize > MAX_EXCALIDRAW_FILE_BYTES) {
      throw new HttpError(
        413,
        'file_too_large',
        'Skissfilen överskrider gränsen på 8 MiB och kunde inte sparas.',
        {
          size: byteSize,
          maxBytes: MAX_EXCALIDRAW_FILE_BYTES,
        },
      );
    }
  }

  if (!force && (!expectedEtag || typeof expectedEtag !== 'string')) {
    throw new HttpError(
      400,
      'missing_etag',
      'Versionsmarkör (etag) krävs vid sparning.',
    );
  }

  // Must already exist on disk — never silently recreate a deleted/moved file!
  const { realPath } = await resolveExistingPath(rootRealPath, segments);
  const existingStat = await fs.stat(realPath, { bigint: true });
  if (!existingStat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
  }

  // Never overwrite a non-UTF-8 file from the plain-text editor
  const existingBytes = await fs.readFile(realPath);
  try {
    STRICT_UTF8_DECODER.decode(existingBytes);
  } catch {
    throw new HttpError(
      403,
      'invalid_utf8_readonly',
      'Filen på disk är inte kodad i UTF-8 och är låst i läsläge för att undvika dataförlust.',
    );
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
  const mode = Number(existingStat.mode & 0o777n);
  await writeAtomicUtf8(realPath, content, mode);

  const newStat = await fs.stat(realPath, { bigint: true });
  return {
    path: segments.join('/'),
    etag: formatEtag(newStat),
    mtime: formatMtime(newStat),
    birthtime: formatBirthtime(newStat),
    size: Number(newStat.size),
  };
}

export async function createFolder(
  rootRealPath: string,
  rawParentDir = '',
  rawName = '',
  autoCreateInboxDir = '',
): Promise<FolderResponse> {
  const parentSegments = parseRelativePath(rawParentDir, true);
  const trimmed = validateWindowsSafeName(rawName, 'invalid_folder_name', 'Mappnamnet');

  const parentRealPath = await resolveOrAutoCreateParentDir(
    rootRealPath,
    parentSegments,
    autoCreateInboxDir,
  );
  const parentStat = await fs.stat(parentRealPath);
  if (!parentStat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Överordnad sökväg är inte en mapp.');
  }

  const targetPath = path.join(parentRealPath, trimmed);
  try {
    await fs.lstat(targetPath);
    throw new HttpError(409, 'already_exists', `Mappen "${trimmed}" finns redan.`);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  try {
    await fs.mkdir(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new HttpError(409, 'already_exists', `Mappen "${trimmed}" finns redan.`);
    }
    throw err;
  }

  return {
    name: trimmed,
    path: [...parentSegments, trimmed].join('/'),
  };
}

export async function renameFile(
  ctx: FsServiceContext,
  rawPath: string,
  rawNewName: string,
): Promise<MoveRenameResponse> {
  const segments = parseRelativePath(rawPath, false);
  const oldName = segments[segments.length - 1];
  if (!isAllowedFile(oldName)) {
    throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte döpas om.');
  }

  const newName = normalizeRenamedFileName(oldName, rawNewName);
  const { realPath: sourceRealPath } = await resolveExistingPath(ctx.rootRealPath, segments);
  const sourceStat = await fs.stat(sourceRealPath, { bigint: true });
  if (!sourceStat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
  }

  const parentSegments = segments.slice(0, -1);
  const oldPath = segments.join('/');
  const newPath = [...parentSegments, newName].join('/');

  if (newName === oldName) {
    return {
      oldPath,
      path: newPath,
      name: newName,
      etag: formatEtag(sourceStat),
      mtime: formatMtime(sourceStat),
      birthtime: formatBirthtime(sourceStat),
      size: Number(sourceStat.size),
    };
  }

  const parentRealPath = path.dirname(sourceRealPath);
  const isKanbanMdRename =
    parentSegments.length > 0 &&
    isMarkdownFile(oldName) &&
    (await isKanbanDirReal(parentRealPath));
  const directMdBeforeRename = isKanbanMdRename
    ? (await listDirectMarkdownEntries(ctx.rootRealPath, parentRealPath, parentSegments)).map(
        (entry) => entry.name,
      )
    : [];

  const targetPath = path.join(parentRealPath, newName);
  const isCaseOnlyRename =
    oldName.normalize('NFC').toLowerCase() === newName.normalize('NFC').toLowerCase();

  try {
    const targetLstat = await fs.lstat(targetPath, { bigint: true });
    if (!isCaseOnlyRename || targetLstat.ino !== sourceStat.ino) {
      throw new HttpError(409, 'already_exists', `Det finns redan en fil som heter "${newName}".`);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  await fs.rename(sourceRealPath, targetPath);
  const updatedStat = await fs.stat(targetPath, { bigint: true });

  let kanbanRefUpdates:
    | { updatedRefs: number; failedCards: Array<{ path: string; error: string }> }
    | undefined;
  if (isKanbanMdRename) {
    kanbanRefUpdates = await updateKanbanReferencesAfterRename(
      ctx,
      parentSegments,
      parentRealPath,
      oldName,
      newName,
      directMdBeforeRename,
    );
  }

  return {
    oldPath,
    path: newPath,
    name: newName,
    etag: formatEtag(updatedStat),
    mtime: formatMtime(updatedStat),
    birthtime: formatBirthtime(updatedStat),
    size: Number(updatedStat.size),
    ...(kanbanRefUpdates ? { kanbanRefUpdates } : {}),
  };
}

export async function moveFile(
  rootRealPath: string,
  rawPath: string,
  rawTargetDir = '',
): Promise<MoveRenameResponse> {
  const segments = parseRelativePath(rawPath, false);
  const fileName = segments[segments.length - 1];
  if (!isAllowedFile(fileName)) {
    throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte flyttas.');
  }

  const targetDirSegments = parseRelativePath(rawTargetDir, true);
  const { realPath: sourceRealPath } = await resolveExistingPath(rootRealPath, segments);
  const sourceStat = await fs.stat(sourceRealPath, { bigint: true });
  if (!sourceStat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
  }

  const { realPath: targetDirRealPath } = await resolveExistingPath(rootRealPath, targetDirSegments);
  const targetDirStat = await fs.stat(targetDirRealPath);
  if (!targetDirStat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Målsökvägen är inte en mapp.');
  }

  const oldPath = segments.join('/');
  const newPath = [...targetDirSegments, fileName].join('/');
  const targetPath = path.join(targetDirRealPath, fileName);

  if (path.dirname(sourceRealPath) === targetDirRealPath) {
    return {
      oldPath,
      path: newPath,
      name: fileName,
      etag: formatEtag(sourceStat),
      mtime: formatMtime(sourceStat),
      birthtime: formatBirthtime(sourceStat),
    };
  }

  try {
    await fs.lstat(targetPath);
    throw new HttpError(
      409,
      'already_exists',
      `Filen "${fileName}" finns redan i målmappen.`,
    );
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  await fs.rename(sourceRealPath, targetPath);
  const updatedStat = await fs.stat(targetPath, { bigint: true });

  return {
    oldPath,
    path: newPath,
    name: fileName,
    etag: formatEtag(updatedStat),
    mtime: formatMtime(updatedStat),
    birthtime: formatBirthtime(updatedStat),
  };
}

async function writeInboxFile(
  dir: string,
  content: string,
  resolveTarget: () => Promise<string>,
  now = new Date(),
): Promise<FileResponse> {
  if (!content || content.length === 0) {
    throw new HttpError(400, 'empty_content', 'Skriv minst ett tecken innan snabb-inboxfilen skapas.');
  }

  const targetDirReal = await resolveTarget();
  const baseName = formatTimestampMinute(now);
  let fileName = `${baseName}.md`;
  let targetPath = path.join(targetDirReal, fileName);
  let suffix = 1;

  // Exclusive create with -2, -3... on collision
  while (true) {
    let handle;
    try {
      handle = await fs.open(targetPath, 'wx');
      await handle.writeFile(content, 'utf8');
      await handle.close();
      break;
    } catch (err) {
      await handle?.close().catch(() => {});
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        suffix += 1;
        fileName = `${baseName}-${suffix}.md`;
        targetPath = path.join(targetDirReal, fileName);
        if (suffix > 999) {
          throw new HttpError(500, 'inbox_collision', 'Kunde inte hitta ledigt filnamn i inboxen.');
        }
        continue;
      }
      throw err;
    }
  }

  const stat = await fs.stat(targetPath, { bigint: true });
  const relPath = dir ? `${dir}/${fileName}` : fileName;
  return {
    path: relPath,
    name: fileName,
    content,
    etag: formatEtag(stat),
    mtime: formatMtime(stat),
    birthtime: formatBirthtime(stat),
  };
}

export async function createInboxFile(
  rootRealPath: string,
  inboxDir: string,
  content: string,
  now = new Date(),
): Promise<FileResponse> {
  const dirSegments = validateRelativeDirPath(inboxDir, 'INBOX_DIR');
  return writeInboxFile(dirSegments.join('/'), content, async () => {
    const targetDirAbs =
      dirSegments.length === 0
        ? rootRealPath
        : path.join(rootRealPath, ...dirSegments);

    // Ensure INBOX_DIR exists (create recursively if missing) and verify realpath stays inside root
    if (dirSegments.length > 0) {
      await fs.mkdir(targetDirAbs, { recursive: true });
    }
    const targetDirReal = await fs.realpath(targetDirAbs);
    if (!isWithinRoot(rootRealPath, targetDirReal)) {
      throw new HttpError(403, 'forbidden_path', 'INBOX_DIR pekar utanför rotmappen.');
    }
    return targetDirReal;
  }, now);
}

export async function createTargetedInboxFile(
  rootRealPath: string,
  dir: string,
  content: string,
  assetsDir: string,
  templatesDir: string,
): Promise<FileResponse> {
  return writeInboxFile(dir, content, async () => {
    const { realFolder } = await resolveOverviewFolder(
      rootRealPath,
      dir,
      assetsDir,
      () => resolveTemplatesDir(rootRealPath, templatesDir),
      true,
      () => new HttpError(403, 'forbidden_inbox_folder', 'Ett utkast kan inte sparas i mappen.'),
    );
    return realFolder;
  });
}
