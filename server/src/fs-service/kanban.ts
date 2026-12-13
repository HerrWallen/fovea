import fs from 'node:fs/promises';
import path from 'node:path';
import {
  KANBAN_FILE_NAME,
  defaultKanbanColumns,
  type KanbanCardMetadata,
  type KanbanCardMetadataPatch,
  type KanbanColumn,
  parseCardFrontmatter,
  parseKanbanBoardFile,
  patchCardFrontmatter,
  resolveKanbanCardRef,
  rewriteBoardOrderForRename,
  rewriteCardReferencesForRename,
  serializeNewKanbanBoardFile,
  updateKanbanBoardFile,
} from '../kanban.js';
import {
  type FsServiceContext,
  HttpError,
  LOSSY_UTF8_DECODER,
  MAX_TEXT_FILE_BYTES,
  STRICT_UTF8_DECODER,
  formatBirthtime,
  formatEtag,
  formatMtime,
  isInsideAssetsDir,
  isMarkdownFile,
  isWithinRoot,
  naturalCompare,
  parseRelativePath,
  resolveExistingPath,
  validateRelativeDirPath,
  validateWindowsSafeName,
  writeAtomicUtf8,
} from './paths.js';

export interface KanbanCardItem {
  path: string;
  name: string;
  title: string;
  etag: string;
  mtime: string;
  birthtime?: string;
  size: number;
  metadata: KanbanCardMetadata;
  body: string;
  content: string;
  yamlError: string | null;
  readOnly: boolean;
  encodingWarning: boolean;
  tooLargeError?: { size: number; maxBytes: number } | null;
}

export interface KanbanBoardResponse {
  folderPath: string;
  etag: string;
  version: number;
  description?: string;
  columns: KanbanColumn[];
  order: Record<string, string[]>;
  boardError: string | null;
  cards: KanbanCardItem[];
}

export interface KanbanConfigUpdateResponse {
  etag: string;
  description?: string;
  columns: KanbanColumn[];
  order: Record<string, string[]>;
  updatedCards: string[];
  failedCards: Array<{ path: string; error: string }>;
}

export interface KanbanCardDependentsResponse {
  isKanbanCard: boolean;
  dependentPaths: string[];
}

export async function isKanbanDirReal(dirRealPath: string): Promise<boolean> {
  const markerAbs = path.join(dirRealPath, KANBAN_FILE_NAME);
  try {
    const lst = await fs.lstat(markerAbs);
    return !lst.isSymbolicLink() && lst.isFile();
  } catch {
    return false;
  }
}

async function resolveSafeKanbanMarker(
  rootRealPath: string,
  dirRealPath: string,
): Promise<string> {
  const markerAbs = path.join(dirRealPath, KANBAN_FILE_NAME);
  let lst;
  try {
    lst = await fs.lstat(markerAbs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new HttpError(404, 'board_not_found', 'Mappen är inte en kanbanbräda.');
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new HttpError(403, 'forbidden', 'Åtkomst nekad.');
    }
    throw err;
  }
  if (lst.isSymbolicLink()) {
    throw new HttpError(403, 'forbidden_path', 'Kanbanmarkören får inte vara en symlänk.');
  }
  let realPath: string;
  try {
    realPath = await fs.realpath(markerAbs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new HttpError(404, 'board_not_found', 'Mappen är inte en kanbanbräda.');
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new HttpError(403, 'forbidden', 'Åtkomst nekad.');
    }
    throw err;
  }
  if (!isWithinRoot(rootRealPath, realPath) || path.dirname(realPath) !== dirRealPath) {
    throw new HttpError(403, 'forbidden_path', 'Kanbanfilen pekar utanför brädmappen.');
  }
  const stat = await fs.stat(realPath);
  if (!stat.isFile()) {
    throw new HttpError(400, 'not_a_file', 'Kanbanmarkören är inte en vanlig fil.');
  }
  return realPath;
}

function assertSafeResolvedBoardDir(
  rootRealPath: string,
  dirRealPath: string,
  normalizedAssetsDir: string,
): string {
  const realRelPath = path
    .relative(rootRealPath, dirRealPath)
    .split(path.sep)
    .join('/');
  if (!realRelPath || realRelPath.startsWith('..')) {
    throw new HttpError(
      403,
      'forbidden_board_folder',
      'Huvudmappen kan inte användas som kanbanbräda.',
    );
  }
  if (realRelPath.split('/').some((seg) => seg.startsWith('.'))) {
    throw new HttpError(
      403,
      'forbidden_board_folder',
      'Dolda mappar kan inte användas som kanbanbräda.',
    );
  }
  if (normalizedAssetsDir && isInsideAssetsDir(realRelPath, normalizedAssetsDir)) {
    throw new HttpError(
      403,
      'forbidden_board_folder',
      'Bildmappen kan inte användas som kanbanbräda.',
    );
  }
  return realRelPath;
}

function validateBoardDirSegments(
  rawPath: string | undefined,
  assetsDir = 'attachments',
): { segments: string[]; relPath: string; normalizedAssetsDir: string } {
  const trimmed = (rawPath ?? '').trim();
  if (!trimmed || trimmed === '/') {
    throw new HttpError(
      403,
      'forbidden_board_folder',
      'Huvudmappen kan inte användas som kanbanbräda.',
    );
  }
  const segments = parseRelativePath(trimmed, false);
  const relPath = segments.join('/');
  const normalizedAssetsDir = validateRelativeDirPath(
    assetsDir || 'attachments',
    'ASSETS_DIR',
  ).join('/');
  if (normalizedAssetsDir && isInsideAssetsDir(relPath, normalizedAssetsDir)) {
    throw new HttpError(
      403,
      'forbidden_board_folder',
      'Bildmappen kan inte användas som kanbanbräda.',
    );
  }
  return { segments, relPath, normalizedAssetsDir };
}

export async function listDirectMarkdownEntries(
  rootRealPath: string,
  dirRealPath: string,
  segments: string[],
): Promise<Array<{ name: string; relPath: string; realPath: string }>> {
  const entries = await fs.readdir(dirRealPath, { withFileTypes: true });
  const items: Array<{ name: string; relPath: string; realPath: string }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !isMarkdownFile(entry.name)) continue;
    const abs = path.join(dirRealPath, entry.name);
    let real: string;
    try {
      real = await fs.realpath(abs);
    } catch {
      continue;
    }
    if (!isWithinRoot(rootRealPath, real)) continue;
    if (path.dirname(real) !== dirRealPath || path.basename(real).startsWith('.')) continue;
    try {
      const st = await fs.stat(real);
      if (st.isFile()) {
        items.push({
          name: entry.name,
          relPath: [...segments, entry.name].join('/'),
          realPath: real,
        });
      }
    } catch {
      continue;
    }
  }
  return items;
}

async function readCardItem(
  relPath: string,
  fileName: string,
  realPath: string,
): Promise<KanbanCardItem> {
  const stat = await fs.stat(realPath, { bigint: true });
  const size = Number(stat.size);
  const title = fileName.replace(/\.md$/i, '').normalize('NFC');
  const etag = formatEtag(stat);
  const mtime = formatMtime(stat);
  const birthtime = formatBirthtime(stat);

  if (size > MAX_TEXT_FILE_BYTES) {
    return {
      path: relPath,
      name: fileName,
      title,
      etag,
      mtime,
      birthtime,
      size,
      metadata: {
        status: null,
        priority: null,
        tags: [],
        parent: null,
        blocked_by: [],
        archived: false,
      },
      body: '',
      content: '',
      yamlError: 'Filen överskrider storleksgränsen på 2 MiB.',
      readOnly: true,
      encodingWarning: false,
      tooLargeError: { size, maxBytes: MAX_TEXT_FILE_BYTES },
    };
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

  const parsed = parseCardFrontmatter(content);
  return {
    path: relPath,
    name: fileName,
    title,
    etag,
    mtime,
    birthtime,
    size,
    metadata: parsed.metadata,
    body: parsed.body,
    content,
    yamlError: parsed.yamlError,
    readOnly: encodingWarning,
    encodingWarning,
    tooLargeError: null,
  };
}

export async function updateKanbanReferencesAfterRename(
  ctx: FsServiceContext,
  parentSegments: string[],
  parentRealPath: string,
  oldCardName: string,
  newCardName: string,
  directMdBeforeRename: string[],
): Promise<{ updatedRefs: number; failedCards: Array<{ path: string; error: string }> }> {
  let updatedRefs = 0;
  const failedCards: Array<{ path: string; error: string }> = [];

  // 1. Update `.kanban.md` card order (serialized via path lock)
  try {
    const markerReal = await resolveSafeKanbanMarker(ctx.rootRealPath, parentRealPath);
    await ctx.withPathLock(markerReal, async () => {
      const markerStat = await fs.stat(markerReal);
      if (markerStat.size > MAX_TEXT_FILE_BYTES) {
        throw new Error('.kanban.md överskrider 2 MiB.');
      }
      const markerBytes = await fs.readFile(markerReal);
      let markerRaw: string;
      try {
        markerRaw = STRICT_UTF8_DECODER.decode(markerBytes);
      } catch {
        throw new Error('.kanban.md är inte giltig UTF-8.');
      }
      const nextBoardRaw = rewriteBoardOrderForRename(markerRaw, oldCardName, newCardName);
      if (nextBoardRaw !== null) {
        await writeAtomicUtf8(markerReal, nextBoardRaw, markerStat.mode & 0o777);
      }
    });
  } catch (err) {
    failedCards.push({
      path: [...parentSegments, KANBAN_FILE_NAME].join('/'),
      error: err instanceof Error ? err.message : 'Kunde inte uppdatera kortordningen.',
    });
  }

  // 2. Update `parent` and `blocked_by` across sibling `.md` files in board folder
  const cardEntries = await listDirectMarkdownEntries(
    ctx.rootRealPath,
    parentRealPath,
    parentSegments,
  ).catch(() => []);
  for (const cardEntry of cardEntries) {
    if (cardEntry.name === newCardName) continue;
    try {
      const updated = await ctx.withPathLock(cardEntry.realPath, async () => {
        const st = await fs.stat(cardEntry.realPath, { bigint: true });
        if (!st.isFile()) return false;
        if (Number(st.size) > MAX_TEXT_FILE_BYTES) {
          failedCards.push({
            path: cardEntry.relPath,
            error: 'Filen överskrider storleksgränsen på 2 MiB.',
          });
          return false;
        }
        const bytes = await fs.readFile(cardEntry.realPath);
        let rawContent: string;
        try {
          rawContent = STRICT_UTF8_DECODER.decode(bytes);
        } catch {
          failedCards.push({
            path: cardEntry.relPath,
            error: 'Filen är inte giltig UTF-8.',
          });
          return false;
        }
        const rewritten = rewriteCardReferencesForRename(
          rawContent,
          oldCardName,
          newCardName,
          directMdBeforeRename,
        );
        if (!rewritten) return false;
        await writeAtomicUtf8(
          cardEntry.realPath,
          rewritten.content,
          Number(st.mode & 0o777n),
        );
        return true;
      });
      if (updated) {
        updatedRefs += 1;
      }
    } catch (err) {
      failedCards.push({
        path: cardEntry.relPath,
        error: err instanceof Error ? err.message : 'Kunde inte uppdatera referenser.',
      });
    }
  }

  return { updatedRefs, failedCards };
}

export async function getKanbanBoard(
  rootRealPath: string,
  rawPath: string,
  assetsDir = 'attachments',
): Promise<KanbanBoardResponse> {
  const { segments, relPath, normalizedAssetsDir } = validateBoardDirSegments(
    rawPath,
    assetsDir,
  );
  const { realPath: dirRealPath } = await resolveExistingPath(rootRealPath, segments);
  assertSafeResolvedBoardDir(rootRealPath, dirRealPath, normalizedAssetsDir);

  const dirStat = await fs.stat(dirRealPath);
  if (!dirStat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
  }

  const markerRealPath = await resolveSafeKanbanMarker(rootRealPath, dirRealPath);
  const markerStat = await fs.stat(markerRealPath, { bigint: true });
  if (Number(markerStat.size) > MAX_TEXT_FILE_BYTES) {
    throw new HttpError(413, 'file_too_large', '.kanban.md är för stor.');
  }
  const markerBytes = await fs.readFile(markerRealPath);
  let markerRaw = '';
  let markerEncodingError: string | null = null;
  try {
    markerRaw = STRICT_UTF8_DECODER.decode(markerBytes);
  } catch {
    markerRaw = LOSSY_UTF8_DECODER.decode(markerBytes);
    markerEncodingError = '.kanban.md är inte giltig UTF-8 och visas i läsläge.';
  }
  const parsedBoard = parseKanbanBoardFile(markerRaw);

  const cardCandidates = await listDirectMarkdownEntries(rootRealPath, dirRealPath, segments);

  cardCandidates.sort((a, b) => naturalCompare(a.name, b.name));

  const cardResults = await Promise.all(
    cardCandidates.map(async (c): Promise<KanbanCardItem | null> => {
      try {
        return await readCardItem(c.relPath, c.name, c.realPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return null;
        }
        return {
          path: c.relPath,
          name: c.name,
          title: c.name.replace(/\.md$/i, '').normalize('NFC'),
          etag: '',
          mtime: new Date().toISOString(),
          birthtime: undefined,
          size: 0,
          metadata: {
            status: null,
            priority: null,
            tags: [],
            parent: null,
            blocked_by: [],
            archived: false,
          },
          body: '',
          content: '',
          yamlError: err instanceof Error ? err.message : 'Kunde inte läsa kortet.',
          readOnly: true,
          encodingWarning: false,
          tooLargeError: null,
        };
      }
    }),
  );
  const cards = cardResults.filter((card): card is KanbanCardItem => card !== null);

  return {
    folderPath: relPath,
    etag: formatEtag(markerStat),
    version: parsedBoard.version,
    ...(parsedBoard.description !== undefined ? { description: parsedBoard.description } : {}),
    columns: parsedBoard.columns,
    order: parsedBoard.order,
    boardError: markerEncodingError ?? parsedBoard.boardError,
    cards,
  };
}

export async function createOrConvertKanbanBoard(
  rootRealPath: string,
  rawPath: string,
  createFolder: boolean,
  assetsDir = 'attachments',
  language = 'en',
): Promise<KanbanBoardResponse> {
  const { segments, relPath, normalizedAssetsDir } = validateBoardDirSegments(
    rawPath,
    assetsDir,
  );

  let dirRealPath: string;
  let createdNewDir = false;
  if (createFolder) {
    const folderName = validateWindowsSafeName(
      segments[segments.length - 1],
      'invalid_folder_name',
      'Mappnamnet',
    );
    const parentSegments = segments.slice(0, -1);
    const { realPath: parentRealPath } = await resolveExistingPath(rootRealPath, parentSegments);
    const parentStat = await fs.stat(parentRealPath);
    if (!parentStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Överordnad sökväg är inte en mapp.');
    }
    if (parentRealPath !== rootRealPath) {
      assertSafeResolvedBoardDir(rootRealPath, parentRealPath, normalizedAssetsDir);
    }
    const targetDirAbs = path.join(parentRealPath, folderName);
    try {
      await fs.lstat(targetDirAbs);
      throw new HttpError(409, 'already_exists', `Mappen "${folderName}" finns redan.`);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    try {
      await fs.mkdir(targetDirAbs);
      createdNewDir = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new HttpError(409, 'already_exists', `Mappen "${folderName}" finns redan.`);
      }
      throw err;
    }
    dirRealPath = await fs.realpath(targetDirAbs);
    if (!isWithinRoot(rootRealPath, dirRealPath)) {
      await fs.rmdir(dirRealPath).catch(() => {});
      throw new HttpError(403, 'forbidden_path', 'Mappen pekar utanför rotmappen.');
    }
    try {
      assertSafeResolvedBoardDir(rootRealPath, dirRealPath, normalizedAssetsDir);
    } catch (err) {
      await fs.rmdir(dirRealPath).catch(() => {});
      throw err;
    }
  } else {
    const resolved = await resolveExistingPath(rootRealPath, segments);
    dirRealPath = resolved.realPath;
    assertSafeResolvedBoardDir(rootRealPath, dirRealPath, normalizedAssetsDir);
    const st = await fs.stat(dirRealPath);
    if (!st.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
    }
  }

  const markerAbs = path.join(dirRealPath, KANBAN_FILE_NAME);
  const initialContent = serializeNewKanbanBoardFile(defaultKanbanColumns(language));
  let handle;
  try {
    handle = await fs.open(markerAbs, 'wx');
    await handle.writeFile(initialContent, 'utf8');
  } catch (err) {
    if (createdNewDir) {
      await fs.rmdir(dirRealPath).catch(() => {});
    }
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new HttpError(409, 'already_kanban', 'Mappen är redan en kanbanbräda.');
    }
    throw err;
  } finally {
    await handle?.close();
  }

  return getKanbanBoard(rootRealPath, relPath, assetsDir);
}

export async function deactivateKanbanBoard(
  rootRealPath: string,
  rawPath: string,
  assetsDir = 'attachments',
): Promise<{ deactivatedPath: string }> {
  const { segments, relPath, normalizedAssetsDir } = validateBoardDirSegments(
    rawPath,
    assetsDir,
  );
  const { realPath: dirRealPath } = await resolveExistingPath(rootRealPath, segments);
  assertSafeResolvedBoardDir(rootRealPath, dirRealPath, normalizedAssetsDir);
  const markerReal = await resolveSafeKanbanMarker(rootRealPath, dirRealPath);
  await fs.unlink(markerReal);
  return { deactivatedPath: relPath };
}

export async function updateKanbanConfig(
  ctx: FsServiceContext,
  params: {
    path: string;
    expectedEtag: string;
    description?: string | null;
    columns?: KanbanColumn[];
    order?: Record<string, string[]>;
    renameColumns?: Array<{ from: string; to: string }>;
    assetsDir?: string;
  },
): Promise<KanbanConfigUpdateResponse> {
  if (
    params.description !== undefined &&
    params.description !== null &&
    typeof params.description !== 'string'
  ) {
    throw new HttpError(400, 'invalid_board_config', 'Brädans beskrivning måste vara text.');
  }
  if (params.columns !== undefined) {
    if (!Array.isArray(params.columns)) {
      throw new HttpError(400, 'invalid_board_config', 'Kolumner måste vara en lista.');
    }
    for (const col of params.columns) {
      if (
        col &&
        col.description !== undefined &&
        col.description !== null &&
        typeof col.description !== 'string'
      ) {
        throw new HttpError(
          400,
          'invalid_board_config',
          'Kolumnens beskrivning måste vara text.',
        );
      }
    }
  }
  const assetsDir = params.assetsDir ?? 'attachments';
  const { segments, normalizedAssetsDir } = validateBoardDirSegments(params.path, assetsDir);
  const { realPath: dirRealPath } = await resolveExistingPath(ctx.rootRealPath, segments);
  assertSafeResolvedBoardDir(ctx.rootRealPath, dirRealPath, normalizedAssetsDir);
  const markerReal = await resolveSafeKanbanMarker(ctx.rootRealPath, dirRealPath);

  const markerWriteResult = await ctx.withPathLock(markerReal, async () => {
    const markerStat = await fs.stat(markerReal, { bigint: true });
    if (Number(markerStat.size) > MAX_TEXT_FILE_BYTES) {
      throw new HttpError(413, 'file_too_large', '.kanban.md är för stor.');
    }
    const currentEtag = formatEtag(markerStat);

    if (!params.expectedEtag || currentEtag !== params.expectedEtag) {
      throw new HttpError(409, 'conflict', 'Brädkonfigurationen har ändrats på disk.', {
        currentEtag,
      });
    }

    const markerBytes = await fs.readFile(markerReal);
    let markerRaw: string;
    try {
      markerRaw = STRICT_UTF8_DECODER.decode(markerBytes);
    } catch {
      throw new HttpError(409, 'invalid_board_config', '.kanban.md är inte giltig UTF-8.');
    }
    const parsed = parseKanbanBoardFile(markerRaw);
    if (parsed.boardError) {
      throw new HttpError(409, 'invalid_board_config', parsed.boardError);
    }

    const nextColumns = params.columns ?? parsed.columns;
    const nextOrder = params.order ?? parsed.order;

    let nextRaw: string;
    try {
      nextRaw = updateKanbanBoardFile(markerRaw, nextColumns, nextOrder, {
        updateColumns: params.columns !== undefined,
        description: params.description,
        renameColumns: params.renameColumns,
      });
    } catch (err) {
      throw new HttpError(
        400,
        'invalid_board_config',
        err instanceof Error ? err.message : 'Ogiltig kolumnkonfiguration.',
      );
    }

    await writeAtomicUtf8(markerReal, nextRaw, Number(markerStat.mode & 0o777n));
    const newMarkerStat = await fs.stat(markerReal, { bigint: true });
    return { nextRaw, newMarkerStat };
  });

  const { nextRaw, newMarkerStat } = markerWriteResult;
  const updatedCards: string[] = [];
  const failedCards: Array<{ path: string; error: string }> = [];

  const renames = (params.renameColumns ?? []).filter(
    (r) => r.from.trim() && r.to.trim() && r.from.trim() !== r.to.trim(),
  );
  if (renames.length > 0) {
    const renameMap = new Map<string, string>();
    for (const r of renames) {
      renameMap.set(r.from.trim().toLocaleLowerCase('sv'), r.to.trim());
    }

    const cardEntries = await listDirectMarkdownEntries(ctx.rootRealPath, dirRealPath, segments);
    for (const card of cardEntries) {
      try {
        const wasUpdated = await ctx.withPathLock(card.realPath, async () => {
          const st = await fs.stat(card.realPath, { bigint: true });
          if (Number(st.size) > MAX_TEXT_FILE_BYTES) {
            failedCards.push({ path: card.relPath, error: 'Filen överskrider 2 MiB.' });
            return false;
          }
          const bytes = await fs.readFile(card.realPath);
          let rawCard: string;
          try {
            rawCard = STRICT_UTF8_DECODER.decode(bytes);
          } catch {
            failedCards.push({ path: card.relPath, error: 'Filen är inte giltig UTF-8.' });
            return false;
          }
          const parsedCard = parseCardFrontmatter(rawCard);
          if (parsedCard.yamlError) {
            failedCards.push({ path: card.relPath, error: parsedCard.yamlError });
            return false;
          }
          const status = parsedCard.metadata.status;
          if (!status) return false;
          const mappedTo = renameMap.get(status.toLocaleLowerCase('sv'));
          if (!mappedTo || mappedTo === status) return false;

          const patched = patchCardFrontmatter(rawCard, { status: mappedTo });
          await writeAtomicUtf8(card.realPath, patched.content, Number(st.mode & 0o777n));
          return true;
        });
        if (wasUpdated) {
          updatedCards.push(card.relPath);
        }
      } catch (err) {
        failedCards.push({
          path: card.relPath,
          error: err instanceof Error ? err.message : 'Kunde inte uppdatera status.',
        });
      }
    }
  }

  const reparsed = parseKanbanBoardFile(nextRaw);
  return {
    etag: formatEtag(newMarkerStat),
    ...(reparsed.description !== undefined ? { description: reparsed.description } : {}),
    columns: reparsed.columns,
    order: reparsed.order,
    updatedCards,
    failedCards,
  };
}

export async function updateKanbanCardMetadata(
  ctx: FsServiceContext,
  params: {
    path: string;
    expectedEtag: string;
    patch: KanbanCardMetadataPatch;
    assetsDir?: string;
  },
): Promise<KanbanCardItem> {
  const segments = parseRelativePath(params.path, false);
  if (segments.length < 2) {
    throw new HttpError(400, 'invalid_card_path', 'Kanbankort måste ligga i en brädmapp.');
  }
  const fileName = segments[segments.length - 1];
  if (!isMarkdownFile(fileName)) {
    throw new HttpError(
      400,
      'unsupported_file_type',
      'Endast Markdown-filer stöds som kanbankort.',
    );
  }
  const assetsDir = params.assetsDir ?? 'attachments';
  const normalizedAssetsDir = validateRelativeDirPath(
    assetsDir || 'attachments',
    'ASSETS_DIR',
  ).join('/');
  const relPath = segments.join('/');
  if (normalizedAssetsDir && isInsideAssetsDir(relPath, normalizedAssetsDir)) {
    throw new HttpError(403, 'forbidden_board_folder', 'Bildmappen stöds inte.');
  }

  const parentSegments = segments.slice(0, -1);
  const { realPath: parentRealPath } = await resolveExistingPath(ctx.rootRealPath, parentSegments);
  assertSafeResolvedBoardDir(ctx.rootRealPath, parentRealPath, normalizedAssetsDir);
  await resolveSafeKanbanMarker(ctx.rootRealPath, parentRealPath);

  const { realPath } = await resolveExistingPath(ctx.rootRealPath, segments);
  if (path.dirname(realPath) !== parentRealPath || path.basename(realPath).startsWith('.')) {
    throw new HttpError(403, 'forbidden_path', 'Kortet ligger inte i den angivna brädmappen.');
  }

  return ctx.withPathLock(realPath, async () => {
    const existingStat = await fs.stat(realPath, { bigint: true });
    if (!existingStat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }
    if (Number(existingStat.size) > MAX_TEXT_FILE_BYTES) {
      throw new HttpError(413, 'file_too_large', 'Kortet är större än 2 MiB.');
    }

    const bytes = await fs.readFile(realPath);
    let rawContent: string;
    try {
      rawContent = STRICT_UTF8_DECODER.decode(bytes);
    } catch {
      throw new HttpError(
        403,
        'invalid_utf8_readonly',
        'Filen på disk är inte kodad i UTF-8 och är låst i läsläge.',
      );
    }

    const currentEtag = formatEtag(existingStat);
    if (!params.expectedEtag || params.expectedEtag !== currentEtag) {
      const currentCard = await readCardItem(relPath, fileName, realPath);
      throw new HttpError(409, 'conflict', 'Kortet har ändrats på disk.', {
        currentEtag,
        currentCard,
      });
    }

    let patched;
    try {
      patched = patchCardFrontmatter(rawContent, params.patch);
    } catch (err) {
      throw new HttpError(
        422,
        'invalid_yaml',
        err instanceof Error ? err.message : 'Ogiltig YAML frontmatter.',
      );
    }

    await writeAtomicUtf8(realPath, patched.content, Number(existingStat.mode & 0o777n));
    return readCardItem(relPath, fileName, realPath);
  });
}

export async function getKanbanCardDependents(
  rootRealPath: string,
  rawPath: string,
  assetsDir = 'attachments',
): Promise<KanbanCardDependentsResponse> {
  const segments = parseRelativePath(rawPath, false);
  if (segments.length < 2) {
    return { isKanbanCard: false, dependentPaths: [] };
  }
  const fileName = segments[segments.length - 1];
  if (!isMarkdownFile(fileName)) {
    return { isKanbanCard: false, dependentPaths: [] };
  }

  const normalizedAssetsDir = validateRelativeDirPath(
    assetsDir || 'attachments',
    'ASSETS_DIR',
  ).join('/');
  const parentSegments = segments.slice(0, -1);
  const { realPath: parentRealPath } = await resolveExistingPath(rootRealPath, parentSegments);
  try {
    assertSafeResolvedBoardDir(rootRealPath, parentRealPath, normalizedAssetsDir);
  } catch {
    return { isKanbanCard: false, dependentPaths: [] };
  }
  if (!(await isKanbanDirReal(parentRealPath))) {
    return { isKanbanCard: false, dependentPaths: [] };
  }

  const cardEntries = await listDirectMarkdownEntries(rootRealPath, parentRealPath, parentSegments);
  const mdNames = cardEntries.map((entry) => entry.name);
  const dependentPaths: string[] = [];

  for (const card of cardEntries) {
    if (card.name === fileName) continue;
    try {
      const st = await fs.stat(card.realPath);
      if (!st.isFile() || st.size > MAX_TEXT_FILE_BYTES) continue;
      const bytes = await fs.readFile(card.realPath);
      const content = LOSSY_UTF8_DECODER.decode(bytes);
      const parsed = parseCardFrontmatter(content);
      if (parsed.yamlError) continue;

      const parentMatches =
        parsed.metadata.parent !== null &&
        resolveKanbanCardRef(parsed.metadata.parent, mdNames).resolvedName === fileName;
      const blockedMatches = parsed.metadata.blocked_by.some(
        (ref) => resolveKanbanCardRef(ref, mdNames).resolvedName === fileName,
      );
      if (parentMatches || blockedMatches) {
        dependentPaths.push(card.relPath);
      }
    } catch {
      continue;
    }
  }

  return { isKanbanCard: true, dependentPaths };
}
