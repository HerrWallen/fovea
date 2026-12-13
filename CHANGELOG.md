# Changelog

User-facing highlights for each release of Fovea.

## 0.1.61

- Added inline file renaming from expanded cards in **Cards View**, keeping the document's first `#` heading in sync with the filename and updating open editor tabs.
- Updated Windows desktop and NSIS installer icons with transparent rounded corners and native Windows proportions.

## 0.1.59

- Made plain `.excalidraw` JSON the default format for new sketches, with client-rendered light-mode previews in Markdown and Reading Mode, automatic updates when files change on disk, one-click clean SVG export, and safe conversion and fallback decoding for legacy `.excalidraw.svg` files.
- Added horizontal drag-and-drop tab reordering in the desktop tab bar.
- Reduced idle CPU usage in the Windows desktop app by removing unnecessary background file-index polling and optimizing directory traversal.
- Added themed fading scrollbars and left-aligned tab overview / new tab controls on Windows.

## 0.1.54

- Added **Windows 10/11 (x64)** desktop app support with frameless integrated tab bar, custom window controls, hidden Win32 menu bar, `Ctrl` shortcuts, Windows Explorer/OS integration, and `%LOCALAPPDATA%` AI settings storage.
- Added cross-platform Windows-safe filename and folder validation across macOS, Windows, and web for reliable Syncthing sync.
- Added a unified GitHub Actions release workflow building macOS (`.dmg`) and Windows (NSIS `.exe`) installers in parallel.

## 0.1.53

- Added **Cursor Style** (*Line* or *Block*) in the desktop editor with character-width adaptation, inverted character contrast across all palettes, and smooth or standard blinking.

## 0.1.52

- Added **Settings…** (`⌘,`) to the macOS **Fovea** application menu bar, available across all modes including Focus mode and empty state.
- Redesigned **Settings** and **About Fovea** as a docked right-hand side panel with smooth transitions and fullscreen drawer on mobile.
- Improved Kanban quick-edit panel with reliable auto-save and Unicode filename handling on macOS.

## 0.1.49

- Added **Cards View** for browsing documents in a visual card layout.
- Added **Timeline View** for viewing documents chronologically along a timeline.
- Added **Bullet Threads** with connected hierarchy lines for nested lists.
- Added **Smooth Cursor** with optional smooth caret animation in the editor.

## 0.1.45

- Added **Markdown Templates** with a configurable templates folder, automatic `Templates/` detection, dynamic `{{date}}`, `{{time}}`, and `{{title}}` placeholders, and one-step undo when inserting into open documents.
- Added **Reading Mode** (`⌘/Ctrl+E`) with collapsible sections, one-at-a-time or independent section controls, and clean read-only rendering for tables, callouts, code blocks, and images.
- Introduced the new **Fovea** identity, English and Swedish language support, and the **About Fovea** dialog.

## 0.1.39

- Introduced the new **Fovea** identity with a refreshed logo and typography.
- Added English and Swedish language support across the web app and macOS desktop app.
- Added the new **About Fovea** dialog with release highlights, open source credits, and one-click version info copy.
- Improved Kanban cards with double-click editing and richer card properties.
