import { DESKTOP_PLATFORM, IS_WINDOWS, type DesktopPlatform } from './platform';

export const ABOUT_LINKS = {
  repository: 'https://github.com/HerrWallen/fovea',
  issues: 'https://github.com/HerrWallen/fovea/issues',
} as const;

export const EASTER_EGG_THRESHOLD = 5;

export interface OpenSourceProject {
  name: string;
  roleKey:
    | 'about.foss.roleReact'
    | 'about.foss.roleCodeMirror'
    | 'about.foss.roleExcalidraw'
    | 'about.foss.rolePhosphor'
    | 'about.foss.roleDndKit'
    | 'about.foss.roleFastify'
    | 'about.foss.roleTauri'
    | 'about.foss.roleTauriWindows'
    | 'about.foss.roleAxum'
    | 'about.foss.roleVite'
    | 'about.foss.roleFonts';
  license: string;
  url: string;
}

export const OPEN_SOURCE_PROJECTS: readonly OpenSourceProject[] = [
  {
    name: 'React',
    roleKey: 'about.foss.roleReact',
    license: 'MIT',
    url: 'https://react.dev',
  },
  {
    name: 'CodeMirror 6',
    roleKey: 'about.foss.roleCodeMirror',
    license: 'MIT',
    url: 'https://codemirror.net',
  },
  {
    name: 'Excalidraw',
    roleKey: 'about.foss.roleExcalidraw',
    license: 'MIT',
    url: 'https://excalidraw.com',
  },
  {
    name: 'Phosphor Icons',
    roleKey: 'about.foss.rolePhosphor',
    license: 'MIT',
    url: 'https://phosphoricons.com',
  },
  {
    name: 'dnd-kit',
    roleKey: 'about.foss.roleDndKit',
    license: 'MIT',
    url: 'https://dndkit.com',
  },
  {
    name: 'Fastify',
    roleKey: 'about.foss.roleFastify',
    license: 'MIT',
    url: 'https://fastify.dev',
  },
  {
    name: 'Tauri',
    roleKey: IS_WINDOWS ? 'about.foss.roleTauriWindows' : 'about.foss.roleTauri',
    license: 'MIT / Apache-2.0',
    url: 'https://tauri.app',
  },
  {
    name: 'Axum',
    roleKey: 'about.foss.roleAxum',
    license: 'MIT',
    url: 'https://github.com/tokio-rs/axum',
  },
  {
    name: 'Vite',
    roleKey: 'about.foss.roleVite',
    license: 'MIT',
    url: 'https://vite.dev',
  },
  {
    name: 'Libre Baskerville & Space Mono',
    roleKey: 'about.foss.roleFonts',
    license: 'OFL-1.1',
    url: 'https://fontsource.org',
  },
];

function normalizeVersionHeading(heading: string): string {
  const trimmed = heading.trim();
  const match = trimmed.match(/^v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)(?:\b|$)/);
  return match ? match[1] : trimmed.replace(/^v/i, '');
}

/**
 * Extracts bullet items for the exact running version from CHANGELOG.md.
 * Never falls back to another version's section if the exact version is missing.
 */
export function parseChangelogForVersion(markdown: string, version: string): string[] {
  const target = version.trim().replace(/^v/i, '');
  if (!markdown || !target) return [];

  const lines = markdown.split(/\r?\n/);
  let inTargetSection = false;
  const items: string[] = [];

  for (const rawLine of lines) {
    const headingMatch = rawLine.match(/^##\s+(.+?)\s*$/);
    if (headingMatch) {
      if (inTargetSection) {
        break;
      }
      if (normalizeVersionHeading(headingMatch[1]) === target) {
        inTargetSection = true;
      }
      continue;
    }

    if (!inTargetSection) continue;

    const bulletMatch = rawLine.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (bulletMatch) {
      const text = bulletMatch[1].replace(/\*\*([^*]+)\*\*/g, '$1').trim();
      if (text) {
        items.push(text);
      }
    }
  }

  return items;
}

/**
 * Formats the clipboard version string containing only app name, build version, and platform.
 */
export function formatVersionInfo(
  version: string,
  isDesktopApp: boolean,
  desktopPlatform: DesktopPlatform = DESKTOP_PLATFORM,
): string {
  const platform = !isDesktopApp
    ? 'Web'
    : desktopPlatform === 'windows'
      ? 'Windows Desktop'
      : 'macOS Desktop';
  return `Fovea ${version} (${platform})`;
}

/**
 * Advances the easter-egg click counter. Triggers and resets to 0 on the 5th activation.
 */
export function advanceEasterEggCount(current: number): {
  nextCount: number;
  triggered: boolean;
} {
  const next = current + 1;
  if (next >= EASTER_EGG_THRESHOLD) {
    return { nextCount: 0, triggered: true };
  }
  return { nextCount: next, triggered: false };
}
