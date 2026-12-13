import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DesktopTabBar } from '../../web/src/components/DesktopTabBar.js';
import type { TabDocState } from '../../web/src/lib/tabs.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeTab(id: string, name: string): TabDocState {
  return {
    id,
    kind: 'doc',
    path: `notes/${name}`,
    name,
    etag: `etag-${id}`,
    savedContent: '',
    content: '',
    docVersion: 1,
    isDraft: false,
    hasConflict: false,
    missingOnDisk: false,
    saveError: null,
  };
}

function renderTabBar(isWindows: boolean, tabs: TabDocState[] = [makeTab('t1', 'alpha.md'), makeTab('t2', 'beta.md')]) {
  return renderToStaticMarkup(
    createElement(DesktopTabBar, {
      tabs,
      activeTabId: tabs[0]?.id ?? null,
      recentlyClosed: [],
      hasMainFolder: true,
      isWindows,
      onSelectTab: () => {},
      onCloseTab: () => {},
      onNewDraftTab: () => {},
      onReopenClosedTab: () => {},
    }),
  );
}

describe('DesktopTabBar Windows vs macOS layout order', () => {
  it('renders Fliköversikt, +, tabstrip, drag spacer, and window controls from left to right on Windows', () => {
    const html = renderTabBar(true);

    const leftGroupIdx = html.indexOf('class="desktop-titlebar-left-actions"');
    const overviewIdx = html.indexOf('class="tab-overview-wrapper"');
    const newDraftIdx = html.indexOf('aria-label="New note in inbox"');
    const tabstripIdx = html.indexOf('class="desktop-tabstrip"');
    const dragSpacerIdx = html.indexOf('class="desktop-titlebar-drag-spacer"');
    const windowControlsIdx = html.indexOf('class="window-controls"');

    expect(leftGroupIdx).toBeGreaterThan(-1);
    expect(overviewIdx).toBeGreaterThan(leftGroupIdx);
    expect(newDraftIdx).toBeGreaterThan(overviewIdx);
    expect(tabstripIdx).toBeGreaterThan(newDraftIdx);
    expect(dragSpacerIdx).toBeGreaterThan(tabstripIdx);
    expect(windowControlsIdx).toBeGreaterThan(dragSpacerIdx);
  });

  it('keeps Fliköversikt and + on the left with drag spacer and window controls when 0 tabs are open on Windows', () => {
    const html = renderTabBar(true, []);

    const leftGroupIdx = html.indexOf('class="desktop-titlebar-left-actions"');
    const overviewIdx = html.indexOf('class="tab-overview-wrapper"');
    const newDraftIdx = html.indexOf('aria-label="New note in inbox"');
    const tabstripIdx = html.indexOf('class="desktop-tabstrip"');
    const dragSpacerIdx = html.indexOf('class="desktop-titlebar-drag-spacer"');
    const windowControlsIdx = html.indexOf('class="window-controls"');

    expect(leftGroupIdx).toBeGreaterThan(-1);
    expect(overviewIdx).toBeGreaterThan(leftGroupIdx);
    expect(newDraftIdx).toBeGreaterThan(overviewIdx);
    expect(tabstripIdx).toBeGreaterThan(newDraftIdx);
    expect(dragSpacerIdx).toBeGreaterThan(tabstripIdx);
    expect(windowControlsIdx).toBeGreaterThan(dragSpacerIdx);
  });

  it('preserves macOS order (tabstrip, drag spacer, +, Fliköversikt) without left group or window controls', () => {
    const html = renderTabBar(false);

    const tabstripIdx = html.indexOf('class="desktop-tabstrip"');
    const dragSpacerIdx = html.indexOf('class="desktop-titlebar-drag-spacer"');
    const newDraftIdx = html.indexOf('aria-label="New note in inbox"');
    const overviewIdx = html.indexOf('class="tab-overview-wrapper"');

    expect(tabstripIdx).toBeGreaterThan(-1);
    expect(dragSpacerIdx).toBeGreaterThan(tabstripIdx);
    expect(newDraftIdx).toBeGreaterThan(dragSpacerIdx);
    expect(overviewIdx).toBeGreaterThan(newDraftIdx);
    expect(html).not.toContain('desktop-titlebar-left-actions');
    expect(html).not.toContain('window-controls');
  });

  it('includes Windows-scoped CSS for left-pinned controls, tabstrip width reserve, and left-anchored popover', () => {
    const entryCss = fs.readFileSync(path.join(rootDir, 'web/src/styles.css'), 'utf8');
    expect(entryCss).toContain("@import './styles/desktop-chrome.css';");

    const css = fs.readFileSync(path.join(rootDir, 'web/src/styles/desktop-chrome.css'), 'utf8');

    expect(css).toMatch(/\.desktop-titlebar-left-actions\s*\{[\s\S]*?flex-shrink:\s*0;/);
    expect(css).toMatch(
      /html\[data-desktop='true'\]\[data-desktop-platform='windows'\] \.desktop-titlebar\s*\{[\s\S]*?padding:\s*10px 0 0 4px;/,
    );
    expect(css).toMatch(
      /html\[data-desktop='true'\]\[data-desktop-platform='windows'\] \.desktop-tabstrip\s*\{[\s\S]*?max-width:\s*calc\(100% - 262px\);/,
    );
    expect(css).toMatch(
      /html\[data-desktop='true'\]\[data-desktop-platform='windows'\] \.tab-overview-popover\s*\{[\s\S]*?left:\s*0;[\s\S]*?right:\s*auto;/,
    );
  });
});
