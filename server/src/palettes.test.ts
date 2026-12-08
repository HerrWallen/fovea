import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PALETTES,
  PALETTE_IDS,
  PALETTE_TOKEN_KEYS,
  generatePalettesCss,
  type PaletteTokens,
} from '../../web/src/lib/palettes.js';

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(raw: string): Rgba {
  const s = raw.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 6) {
      return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
  }
  const rgbaMatch = s.match(
    /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)$/i,
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    };
  }
  throw new Error(`Unsupported color format: ${raw}`);
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relativeLuminance(c: Rgba): number {
  const toLinear = (v: number) => {
    const srgb = v / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b);
}

function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function checkVariantContrast(label: string, tokens: PaletteTokens) {
  const paper = parseColor(tokens['--sm-paper']);
  const text = parseColor(tokens['--sm-text']);
  const textSec = parseColor(tokens['--sm-text-sec']);
  const muted = parseColor(tokens['--sm-muted']);
  const faint = parseColor(tokens['--sm-faint']);
  const accentBtn = parseColor(tokens['--sm-accent-btn']);
  const accentFg = parseColor(tokens['--sm-accent-fg']);
  const red = parseColor(tokens['--sm-red']);
  const redFg = parseColor(tokens['--sm-red-fg']);

  expect(contrastRatio(text, paper), `${label} --sm-text vs --sm-paper`).toBeGreaterThanOrEqual(7);
  expect(
    contrastRatio(textSec, paper),
    `${label} --sm-text-sec vs --sm-paper`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    contrastRatio(muted, paper),
    `${label} --sm-muted vs --sm-paper`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(faint, paper), `${label} --sm-faint vs --sm-paper`).toBeGreaterThanOrEqual(
    3,
  );
  expect(
    contrastRatio(accentFg, accentBtn),
    `${label} --sm-accent-fg vs --sm-accent-btn`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(redFg, red), `${label} --sm-red-fg vs --sm-red`).toBeGreaterThanOrEqual(4.5);

  const calloutTypes = ['info', 'tip', 'warning', 'danger', 'important', 'neutral'] as const;
  for (const kind of calloutTypes) {
    const fg = parseColor(tokens[`--sm-callout-${kind}-fg`]);
    const bg = compositeOver(parseColor(tokens[`--sm-callout-${kind}-bg`]), paper);
    expect(
      contrastRatio(fg, bg),
      `${label} callout-${kind}-fg vs bg`,
    ).toBeGreaterThanOrEqual(4.5);
  }

  // Banner text on composited banner background over paper
  const missingBg = compositeOver(parseColor(tokens['--sm-red-soft']), paper);
  expect(
    contrastRatio(parseColor(tokens['--sm-banner-missing-fg']), missingBg),
    `${label} banner-missing-fg`,
  ).toBeGreaterThanOrEqual(4.5);

  const amberBg = compositeOver(parseColor(tokens['--sm-amber-soft']), paper);
  expect(
    contrastRatio(parseColor(tokens['--sm-banner-conflict-fg']), amberBg),
    `${label} banner-conflict-fg`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    contrastRatio(parseColor(tokens['--sm-banner-auth-fg']), amberBg),
    `${label} banner-auth-fg`,
  ).toBeGreaterThanOrEqual(4.5);

  // Dokumentsök: text inside match & active ring/underline visibility (>= 3:1)
  const searchMatchBg = compositeOver(parseColor(tokens['--sm-search-match-bg']), paper);
  const searchMatchBorder = parseColor(tokens['--sm-search-match-border']);
  const searchActiveBg = compositeOver(parseColor(tokens['--sm-search-active-bg']), paper);
  const searchActiveRing = parseColor(tokens['--sm-search-active-ring']);
  expect(
    contrastRatio(text, searchMatchBg),
    `${label} --sm-text vs --sm-search-match-bg`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    contrastRatio(searchMatchBorder, paper),
    `${label} --sm-search-match-border vs --sm-paper`,
  ).toBeGreaterThanOrEqual(3);
  expect(
    contrastRatio(text, searchActiveBg),
    `${label} --sm-text vs --sm-search-active-bg`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    contrastRatio(searchActiveRing, paper),
    `${label} --sm-search-active-ring vs --sm-paper`,
  ).toBeGreaterThanOrEqual(3);

  // macOS HudWindow chrome alpha <= 0.65
  const chrome = parseColor(tokens['--sm-desktop-chrome']);
  expect(chrome.a, `${label} --sm-desktop-chrome alpha`).toBeLessThanOrEqual(0.65);

  // Green tokens must actually be green-dominant (g > r and g > b)
  const green = parseColor(tokens['--sm-green']);
  const saved = parseColor(tokens['--sm-saved']);
  expect(green.g, `${label} --sm-green g > r`).toBeGreaterThan(green.r);
  expect(green.g, `${label} --sm-green g > b`).toBeGreaterThan(green.b);
  expect(saved.g, `${label} --sm-saved g > r`).toBeGreaterThan(saved.r);
  expect(saved.g, `${label} --sm-saved g > b`).toBeGreaterThan(saved.b);

  // Info callout must be visibly distinct from accent (RGB Euclidean distance >= 40)
  const infoFg = parseColor(tokens['--sm-callout-info-fg']);
  const accent = parseColor(tokens['--sm-accent']);
  const infoAccentDist = Math.hypot(infoFg.r - accent.r, infoFg.g - accent.g, infoFg.b - accent.b);
  expect(infoAccentDist, `${label} info-fg vs accent distance`).toBeGreaterThanOrEqual(40);

  const threadActive = parseColor(tokens['--sm-thread-active']);
  const threadHover = parseColor(tokens['--sm-thread-hover']);
  const threadHoverAccentDistance = Math.hypot(
    threadHover.r - accent.r,
    threadHover.g - accent.g,
    threadHover.b - accent.b,
  );
  const threadActiveHoverDistance = Math.hypot(
    threadActive.r - threadHover.r,
    threadActive.g - threadHover.g,
    threadActive.b - threadHover.b,
  );
  expect(
    contrastRatio(threadActive, paper),
    `${label} --sm-thread-active vs --sm-paper`,
  ).toBeGreaterThanOrEqual(3);
  expect(
    contrastRatio(threadHover, paper),
    `${label} --sm-thread-hover vs --sm-paper`,
  ).toBeGreaterThanOrEqual(3);
  expect(
    threadHoverAccentDistance,
    `${label} --sm-thread-hover vs --sm-accent RGB distance`,
  ).toBeGreaterThanOrEqual(50);
  expect(
    threadActiveHoverDistance,
    `${label} --sm-thread-active vs --sm-thread-hover RGB distance`,
  ).toBeGreaterThanOrEqual(50);
}

describe('Paletter och WCAG-kontrast', () => {
  it('innehåller samtliga 6 paletter med komplett symmetrisk uppsättning tokens', () => {
    expect(PALETTES.map((p) => p.id)).toEqual([...PALETTE_IDS]);
    for (const palette of PALETTES) {
      expect(Object.keys(palette.light).sort()).toEqual([...PALETTE_TOKEN_KEYS].sort());
      expect(Object.keys(palette.dark).sort()).toEqual([...PALETTE_TOKEN_KEYS].sort());
    }
  });

  it('uppfyller samtliga WCAG AA-kontrastkrav och semantiska krav för alla 12 varianter', () => {
    for (const palette of PALETTES) {
      checkVariantContrast(`${palette.id} (light)`, palette.light);
      checkVariantContrast(`${palette.id} (dark)`, palette.dark);
    }
  });

  it('håller web/src/palettes.css exakt synkroniserad med TS-schemat', () => {
    const cssPath = path.resolve(import.meta.dirname, '../../web/src/palettes.css');
    const diskCss = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');
    expect(diskCss).toBe(generatePalettesCss());
  });
});
