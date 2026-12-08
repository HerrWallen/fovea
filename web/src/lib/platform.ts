export type DesktopPlatform = 'macos' | 'windows' | 'linux' | 'unknown';

export function detectPlatform(
  platformStr = typeof navigator !== 'undefined' ? navigator.platform ?? '' : '',
  userAgentStr = typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : '',
): DesktopPlatform {
  if (/mac/i.test(platformStr) || /macintosh|mac os x/i.test(userAgentStr)) {
    return 'macos';
  }
  if (/win/i.test(platformStr) || /windows/i.test(userAgentStr)) {
    return 'windows';
  }
  if (/linux/i.test(platformStr) || /linux/i.test(userAgentStr)) {
    return 'linux';
  }
  return 'unknown';
}

export const DESKTOP_PLATFORM: DesktopPlatform = detectPlatform();
export const IS_MAC: boolean = DESKTOP_PLATFORM === 'macos';
export const IS_WINDOWS: boolean = DESKTOP_PLATFORM === 'windows';

export function isPrimaryModifier(
  e: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>,
  platform: DesktopPlatform = DESKTOP_PLATFORM,
): boolean {
  return platform === 'macos' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export function adaptShortcutText(
  text: string,
  platform: DesktopPlatform = DESKTOP_PLATFORM,
): string {
  if (platform === 'macos' || platform === 'unknown') return text;
  return text
    .replace(/⌘⇧/g, 'Ctrl+Shift+')
    .replace(/⌘⌥/g, 'Ctrl+Alt+')
    .replace(/⌘/g, 'Ctrl+')
    .replace(/⌥/g, 'Alt+')
    .replace(/⇧/g, 'Shift+');
}
