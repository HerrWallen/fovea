import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cssPath = path.join(rootDir, 'web/src/windowsScrollbars.css');
const mainTsxPath = path.join(rootDir, 'web/src/main.tsx');

describe('Windows thematic scrollbars CSS', () => {
  const css = fs.readFileSync(cssPath, 'utf8');
  const mainTsx = fs.readFileSync(mainTsxPath, 'utf8');

  it('is imported from web/src/main.tsx after styles.css', () => {
    const stylesIdx = mainTsx.indexOf("import './styles.css';");
    const winSbIdx = mainTsx.indexOf("import './windowsScrollbars.css';");
    expect(stylesIdx).toBeGreaterThan(-1);
    expect(winSbIdx).toBeGreaterThan(stylesIdx);
  });

  it('registers @property --sm-win-sb-thumb with inherits: true and initial-value: transparent', () => {
    expect(css).toMatch(
      /@property\s+--sm-win-sb-thumb\s*\{[\s\S]*?syntax:\s*'<color>';[\s\S]*?inherits:\s*true;[\s\S]*?initial-value:\s*transparent;[\s\S]*?\}/,
    );
  });

  it('uses no hardcoded hex colors (only palette tokens)', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain('var(--sm-faint)');
    expect(css).toContain('var(--sm-muted)');
  });

  it('scopes all scrollbar selectors strictly to Windows desktop app and excludes hidden scrollbars', () => {
    const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const webkitSelectors = cssWithoutComments.match(/[^@{}]+::-webkit-scrollbar[^{]*/g) ?? [];
    expect(webkitSelectors.length).toBeGreaterThanOrEqual(5);
    for (const sel of webkitSelectors) {
      expect(sel).toContain("html[data-desktop='true'][data-desktop-platform='windows']");
      expect(sel).toContain(':not(.desktop-tabstrip)');
      expect(sel).toContain(':not(.no-scrollbar)');
    }
  });

  it('defines transparent track/corner, hidden buttons, and 10px/6px rounded thumb geometry', () => {
    expect(css).toMatch(/::-webkit-scrollbar\s*\{[\s\S]*?width:\s*10px;[\s\S]*?height:\s*10px;/);
    expect(css).toMatch(/::-webkit-scrollbar-track[\s\S]*?::-webkit-scrollbar-corner\s*\{[\s\S]*?background:\s*transparent;/);
    expect(css).toMatch(/::-webkit-scrollbar-button\s*\{[\s\S]*?display:\s*none;/);
    expect(css).toMatch(
      /::-webkit-scrollbar-thumb\s*\{[\s\S]*?border:\s*2px solid transparent;[\s\S]*?border-radius:\s*999px;[\s\S]*?background-clip:\s*content-box;/,
    );
    expect(css).toMatch(/::-webkit-scrollbar-thumb:active\s*\{/);
  });

  it('resets scrollbar-width and scrollbar-color on .timeline-track-viewport for Windows', () => {
    expect(css).toMatch(
      /html\[data-desktop='true'\]\[data-desktop-platform='windows'\]\s+\.timeline-track-viewport\s*\{[\s\S]*?scrollbar-width:\s*auto;[\s\S]*?scrollbar-color:\s*auto;/,
    );
  });

  it('respects forced-colors and prefers-reduced-motion', () => {
    expect(css).toContain('@media (forced-colors: none)');
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?transition-duration:\s*0s;/);
  });
});
