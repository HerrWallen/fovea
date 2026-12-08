import type { TimelineFileItem } from '../api';
import { isSameOrInsideDirNormalized, normalizePathKey } from './path-normalize';

export function canOpenTimelineFolder(path: string, assetsDir: string, activeTemplatesDir: string): boolean {
  if (!path || path === '/') return false;
  return ![assetsDir, activeTemplatesDir].some((dir) =>
    dir && isSameOrInsideDirNormalized(path, dir),
  );
}

export type TimelineResolution = 'day' | 'week' | 'month';
export type TimelineLocale = 'sv-SE' | 'en-US';
export type TimelineBalance = 'more-bottom' | 'balanced' | 'more-top';

export interface TimelinePeriod {
  key: string;
  label: string;
  files: TimelineFileItem[];
  isOutlier: boolean;
}

export interface TimelineSelection {
  resolution: TimelineResolution;
  pinnedPeriodKey: string;
  dateKey: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const EARLIEST_REGULAR_DAY = Date.UTC(1995, 0, 1);
const UNKNOWN_DATE_KEY = 'unknown';
const BALANCE_KEY = 'fovea:timeline-balance';
const CARD_LIMITS: Record<TimelineBalance, number> = {
  'more-bottom': 4,
  balanced: 8,
  'more-top': 16,
};

const sessionSelections = new Map<string, TimelineSelection>();

// Use UTC arithmetic on local calendar dates to avoid 23- and 25-hour days.
function calendarDay(year: number, month: number, day: number): number {
  return new Date(0).setUTCFullYear(year, month, day);
}

function localDay(timestamp: number): number {
  const date = new Date(timestamp);
  return calendarDay(date.getFullYear(), date.getMonth(), date.getDate());
}

function dateKey(day: number): string {
  const date = new Date(day);
  return Number.isFinite(date.getTime()) ? date.toISOString().split('T')[0] : UNKNOWN_DATE_KEY;
}

function parseDateKey(key: string): number {
  if (!/^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}$/.test(key)) return NaN;
  const day = Date.parse(key);
  return dateKey(day) === key ? day : NaN;
}

function parseMtime(mtime: string): number {
  // Both backends send ISO timestamps. Date.parse alone also accepts values such as "0".
  const day = /^(\d{4}|[+-]\d{6})-\d{2}-\d{2}(?=T|$)/.exec(mtime)?.[0];
  if (!day || !Number.isFinite(parseDateKey(day))) return -Infinity;
  const timestamp = Date.parse(mtime);
  return Number.isFinite(timestamp) ? timestamp : -Infinity;
}

function rankFiles(files: readonly TimelineFileItem[]) {
  return files.map((file) => ({ file, timestamp: parseMtime(file.mtime) }))
    .sort((a, b) => b.timestamp - a.timestamp);
}

function periodStart(day: number, resolution: TimelineResolution): number {
  const date = new Date(day);
  if (resolution === 'week') return day - ((date.getUTCDay() + 6) % 7) * DAY_MS;
  if (resolution === 'month') return calendarDay(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return day;
}

function nextPeriod(day: number, resolution: TimelineResolution): number {
  if (resolution === 'month') {
    const date = new Date(day);
    return calendarDay(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }
  return day + (resolution === 'week' ? 7 : 1) * DAY_MS;
}

export function getTimelinePeriodKey(
  selectedDateKey: string,
  resolution: TimelineResolution,
): string {
  return dateKey(periodStart(parseDateKey(selectedDateKey), resolution));
}

export function changeTimelineResolution(
  selection: TimelineSelection,
  resolution: TimelineResolution,
): TimelineSelection {
  return {
    ...selection,
    resolution,
    pinnedPeriodKey: getTimelinePeriodKey(selection.dateKey, resolution),
  };
}

export function buildTimelinePeriods(
  files: readonly TimelineFileItem[],
  options: {
    resolution?: TimelineResolution;
    locale?: TimelineLocale;
    pinnedPeriodKey?: string | null;
    now?: Date;
  } = {},
): { resolution: TimelineResolution; periods: TimelinePeriod[]; selectedPeriodKey: string | null } {
  const { locale = 'sv-SE', pinnedPeriodKey, now = new Date() } = options;
  const latestRegularTime = now.getTime() + DAY_MS;
  const datedFiles = rankFiles(files).map((entry) => {
    const day = localDay(entry.timestamp);
    return { ...entry, day, isRegular: day >= EARLIEST_REGULAR_DAY && entry.timestamp <= latestRegularTime };
  });
  let newestDay = -Infinity;
  let oldestDay = Infinity;
  for (const { day, isRegular } of datedFiles) {
    if (!isRegular) continue;
    newestDay = Math.max(newestDay, day);
    oldestDay = Math.min(oldestDay, day);
  }
  const span = (newestDay - oldestDay) / DAY_MS;
  const resolution = options.resolution ?? (span > 365 ? 'month' : span > 60 ? 'week' : 'day');

  const periods = new Map<string, TimelinePeriod & { start: number }>();
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    ...(resolution !== 'month' && { day: 'numeric' }),
  });

  function ensurePeriod(start: number, isOutlier: boolean) {
    const key = dateKey(start);
    let period = periods.get(key);
    if (!period) {
      let label: string;
      if (key === UNKNOWN_DATE_KEY) {
        label = locale === 'sv-SE' ? 'Okänt datum' : 'Unknown date';
      } else {
        const end = start + 6 * DAY_MS;
        label = resolution === 'week' && Number.isFinite(new Date(end).getTime())
          ? formatter.formatRange(start, end)
          : formatter.format(start);
      }
      period = { key, start: key === UNKNOWN_DATE_KEY ? -Infinity : start, label, files: [], isOutlier };
      periods.set(key, period);
    }
    return period;
  }

  const last = periodStart(newestDay, resolution);
  for (let day = periodStart(oldestDay, resolution); day <= last; day = nextPeriod(day, resolution)) {
    ensurePeriod(day, false);
  }

  for (const { day, file, isRegular } of datedFiles) {
    ensurePeriod(periodStart(day, resolution), !isRegular).files.push(file);
  }

  if (pinnedPeriodKey && !periods.has(pinnedPeriodKey)) {
    const pinnedDay = parseDateKey(pinnedPeriodKey);
    if (pinnedDay === periodStart(pinnedDay, resolution) || pinnedPeriodKey === UNKNOWN_DATE_KEY) {
      ensurePeriod(pinnedDay, pinnedPeriodKey === UNKNOWN_DATE_KEY);
    }
  }

  const sorted = [...periods.values()].sort((a, b) => a.start - b.start);
  // Default to the newest regular activity. Outliers remain selectable.
  let latestOccupied: string | null = null;
  let latestRegular: string | null = null;
  for (const period of sorted) {
    if (period.files.length === 0) continue;
    latestOccupied = period.key;
    if (!period.isOutlier) latestRegular = period.key;
  }
  const selectedPeriodKey = pinnedPeriodKey && periods.has(pinnedPeriodKey)
    ? pinnedPeriodKey
    : latestRegular ?? latestOccupied;
  return { resolution, periods: sorted.map(({ start: _start, ...period }) => period), selectedPeriodKey };
}

export function groupTimelineFilesByDate(files: readonly TimelineFileItem[]): {
  dateKey: string;
  files: TimelineFileItem[];
}[] {
  const groups = new Map<number, TimelineFileItem[]>();
  for (const { file, timestamp } of rankFiles(files)) {
    const localDate = localDay(timestamp);
    const day = Number.isFinite(localDate) ? localDate : -Infinity;
    const group = groups.get(day);
    if (group) group.push(file);
    else groups.set(day, [file]);
  }
  return [...groups]
    .sort(([a], [b]) => b - a)
    .map(([day, files]) => ({ dateKey: dateKey(day), files }));
}

export function getRecentTimelineFiles(
  files: readonly TimelineFileItem[],
  balance: TimelineBalance = 'balanced',
  now = new Date(),
): { files: TimelineFileItem[]; usedFallback: boolean } {
  const ranked = rankFiles(files);
  const nowMs = now.getTime();
  const recent = ranked.filter(({ timestamp }) =>
    timestamp >= nowMs - 7 * DAY_MS && timestamp <= nowMs + DAY_MS,
  );
  const usedFallback = recent.length === 0 && ranked.length > 0;
  return {
    files: (usedFallback ? ranked : recent).slice(0, CARD_LIMITS[balance]).map(({ file }) => file),
    usedFallback,
  };
}

export function loadTimelineBalance(storage?: Pick<Storage, 'getItem'>): TimelineBalance {
  try {
    const stored = (storage ?? localStorage).getItem(BALANCE_KEY);
    if (stored === 'more-bottom' || stored === 'more-top') return stored;
  } catch {
    // The default also applies when storage is unavailable.
  }
  return 'balanced';
}

export function saveTimelineBalance(balance: TimelineBalance, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(BALANCE_KEY, balance);
  } catch {
    // The current view can still use the chosen balance.
  }
}

export function loadTimelineSelection(tabId: string | null, folderPath: string): TimelineSelection | undefined {
  const selection = sessionSelections.get(JSON.stringify([tabId, normalizePathKey(folderPath)]));
  return selection && { ...selection };
}

export function saveTimelineSelection(tabId: string | null, folderPath: string, selection: TimelineSelection): void {
  sessionSelections.set(JSON.stringify([tabId, normalizePathKey(folderPath)]), { ...selection });
}
