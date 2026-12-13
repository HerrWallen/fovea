import fs from 'node:fs/promises';
import path from 'node:path';
import { isKanbanDirReal } from './kanban.js';
import {
  HttpError,
  formatMtime,
  isAllowedFile,
  isWithinRoot,
  naturalCompare,
  parseRelativePath,
  resolveExistingPath,
} from './paths.js';

const TRASH_DIR_NAME = '.trash';

export interface TrashFileResponse {
  trashedPath: string;
  originalPath: string;
  name: string;
}

export interface TrashItem {
  trashPath: string;
  originalPath: string;
  name: string;
  mtime: string;
}

export interface TrashRestoreResponse {
  restoredPath: string;
  name: string;
  renamed: boolean;
}

async function ensureTrashRoot(
  rootRealPath: string,
  createIfMissing: boolean,
): Promise<string | null> {
  const trashAbs = path.join(rootRealPath, TRASH_DIR_NAME);
  let stat;
  try {
    stat = await fs.lstat(trashAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      if (!createIfMissing) return null;
      await fs.mkdir(trashAbs, { recursive: true });
      const createdReal = await fs.realpath(trashAbs);
      if (!isWithinRoot(rootRealPath, createdReal)) {
        throw new HttpError(403, 'forbidden_path', 'Papperskorgen pekar utanför rotmappen.');
      }
      return createdReal;
    }
    throw err;
  }

  if (stat.isSymbolicLink()) {
    const real = await fs.realpath(trashAbs);
    if (!isWithinRoot(rootRealPath, real)) {
      throw new HttpError(403, 'forbidden_path', 'Papperskorgen pekar utanför rotmappen.');
    }
    const targetStat = await fs.stat(real);
    if (!targetStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', '.trash är inte en giltig mapp.');
    }
    return real;
  }

  if (!stat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', '.trash är inte en giltig mapp.');
  }

  return trashAbs;
}

async function pickUniquePath(
  dirReal: string,
  desiredName: string,
  style: 'trash' | 'restore',
  language = 'en',
): Promise<{ fileName: string; fullPath: string; renamed: boolean }> {
  const ext = path.extname(desiredName);
  const base = ext ? desiredName.slice(0, -ext.length) : desiredName;

  const exists = async (candidate: string): Promise<boolean> => {
    try {
      await fs.lstat(candidate);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  };

  const firstPath = path.join(dirReal, desiredName);
  if (!(await exists(firstPath))) {
    return { fileName: desiredName, fullPath: firstPath, renamed: false };
  }

  const suffix = language === 'sv' ? 'återställd' : 'restored';
  for (let i = 2; i <= 9999; i++) {
    const candidateName =
      style === 'trash'
        ? `${base}-${i}${ext}`
        : i === 2
          ? `${base} (${suffix})${ext}`
          : `${base} (${suffix} ${i - 1})${ext}`;
    const candidatePath = path.join(dirReal, candidateName);
    if (!(await exists(candidatePath))) {
      return { fileName: candidateName, fullPath: candidatePath, renamed: true };
    }
  }

  throw new HttpError(409, 'collision', 'Kunde inte hitta ett ledigt filnamn.');
}

export async function trashFile(rootRealPath: string, rawPath: string): Promise<TrashFileResponse> {
  const segments = parseRelativePath(rawPath, false);
  const fileName = segments[segments.length - 1];
  if (!isAllowedFile(fileName)) {
    throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte flyttas till papperskorgen.');
  }

  const { realPath: sourceRealPath } = await resolveExistingPath(rootRealPath, segments);
  const stat = await fs.stat(sourceRealPath);
  if (!stat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
  }

  const trashRoot = (await ensureTrashRoot(rootRealPath, true))!;
  const parentSegments = segments.slice(0, -1);
  const destDirAbs =
    parentSegments.length === 0 ? trashRoot : path.join(trashRoot, ...parentSegments);

  if (parentSegments.length > 0) {
    await fs.mkdir(destDirAbs, { recursive: true });
  }
  const destDirReal = await fs.realpath(destDirAbs);
  if (!isWithinRoot(trashRoot, destDirReal)) {
    throw new HttpError(403, 'forbidden_path', 'Målsökvägen i papperskorgen pekar utanför rotmappen.');
  }

  const { fileName: destFileName, fullPath: destPath } = await pickUniquePath(
    destDirReal,
    fileName,
    'trash',
  );

  await fs.rename(sourceRealPath, destPath);
  const now = new Date();
  await fs.utimes(destPath, now, now).catch(() => {});

  return {
    trashedPath: [...parentSegments, destFileName].join('/'),
    originalPath: segments.join('/'),
    name: destFileName,
  };
}

export async function deleteEmptyFolder(
  rootRealPath: string,
  rawPath: string,
): Promise<{ deletedPath: string }> {
  const segments = parseRelativePath(rawPath, false);
  const { realPath } = await resolveExistingPath(rootRealPath, segments);
  const stat = await fs.stat(realPath);
  if (!stat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
  }

  if (await isKanbanDirReal(realPath)) {
    throw new HttpError(
      409,
      'kanban_folder',
      'Avaktivera kanbanbrädan innan mappen tas bort.',
    );
  }

  const entries = await fs.readdir(realPath);
  if (entries.length > 0) {
    throw new HttpError(409, 'folder_not_empty', 'Mappen är inte tom på disk');
  }

  try {
    await fs.rmdir(realPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTEMPTY' || code === 'EEXIST') {
      throw new HttpError(409, 'folder_not_empty', 'Mappen är inte tom på disk');
    }
    throw err;
  }

  return { deletedPath: segments.join('/') };
}

export async function listTrash(rootRealPath: string): Promise<{ items: TrashItem[] }> {
  const trashRoot = await ensureTrashRoot(rootRealPath, false);
  if (!trashRoot) {
    return { items: [] };
  }

  const collected: Array<TrashItem & { mtimeNs: bigint }> = [];
  const visitedDirs = new Set<string>([trashRoot]);

  const walk = async (dirReal: string, relSegments: string[]): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(dirReal, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;

      const abs = path.join(dirReal, entry.name);
      let real: string;
      try {
        real = await fs.realpath(abs);
      } catch {
        continue;
      }
      if (!isWithinRoot(trashRoot, real)) continue;

      let stat;
      try {
        stat = await fs.stat(real, { bigint: true });
      } catch {
        continue;
      }

      const nextSegments = [...relSegments, entry.name];
      const relPath = nextSegments.join('/');

      if (stat.isDirectory()) {
        if (visitedDirs.has(real)) continue;
        visitedDirs.add(real);
        await walk(real, nextSegments);
      } else if (stat.isFile() && isAllowedFile(entry.name)) {
        collected.push({
          trashPath: relPath,
          originalPath: relPath,
          name: entry.name,
          mtime: formatMtime(stat),
          mtimeNs: stat.mtimeNs,
        });
      }
    }
  };

  await walk(trashRoot, []);

  collected.sort((a, b) => {
    if (a.mtimeNs !== b.mtimeNs) {
      return b.mtimeNs > a.mtimeNs ? 1 : -1;
    }
    return naturalCompare(a.trashPath, b.trashPath);
  });

  return {
    items: collected.map(({ mtimeNs: _mtimeNs, ...rest }) => rest),
  };
}

export async function restoreTrashFile(
  rootRealPath: string,
  rawTrashPath: string,
  language = 'en',
): Promise<TrashRestoreResponse> {
  const segments = parseRelativePath(rawTrashPath, false);
  const fileName = segments[segments.length - 1];
  if (!isAllowedFile(fileName)) {
    throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte återställas.');
  }

  const trashRoot = await ensureTrashRoot(rootRealPath, false);
  if (!trashRoot) {
    throw new HttpError(404, 'not_found', 'Filen hittades inte i papperskorgen.');
  }

  const sourceAbs = path.join(trashRoot, ...segments);
  let sourceReal: string;
  try {
    sourceReal = await fs.realpath(sourceAbs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new HttpError(404, 'not_found', 'Filen hittades inte i papperskorgen.');
    }
    throw err;
  }

  if (!isWithinRoot(trashRoot, sourceReal)) {
    throw new HttpError(403, 'forbidden_path', 'Sökvägen pekar utanför papperskorgen.');
  }

  const sourceStat = await fs.stat(sourceReal);
  if (!sourceStat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Angiven sökväg i papperskorgen är inte en fil.');
  }

  const parentSegments = segments.slice(0, -1);
  const destDirAbs =
    parentSegments.length === 0
      ? rootRealPath
      : path.join(rootRealPath, ...parentSegments);

  if (parentSegments.length > 0) {
    await fs.mkdir(destDirAbs, { recursive: true });
  }
  const destDirReal = await fs.realpath(destDirAbs);
  if (!isWithinRoot(rootRealPath, destDirReal)) {
    throw new HttpError(403, 'forbidden_path', 'Målmappen pekar utanför rotmappen.');
  }

  const { fileName: restoredFileName, fullPath: destPath, renamed } = await pickUniquePath(
    destDirReal,
    fileName,
    'restore',
    language,
  );

  await fs.rename(sourceReal, destPath);

  // Clean up empty parent folders inside .trash/ (never deleting .trash itself)
  let curDir = path.dirname(sourceReal);
  while (curDir !== trashRoot && curDir.startsWith(trashRoot + path.sep)) {
    const remaining = await fs.readdir(curDir).catch(() => null);
    if (!remaining || remaining.length > 0) break;
    await fs.rmdir(curDir).catch(() => {});
    curDir = path.dirname(curDir);
  }

  return {
    restoredPath: [...parentSegments, restoredFileName].join('/'),
    name: restoredFileName,
    renamed,
  };
}
