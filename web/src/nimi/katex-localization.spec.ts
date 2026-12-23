import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultOpt } from '../../../simple-mind-map/src/constants/defaultOptions.js';
import { getFontStyleText } from '../../../simple-mind-map/src/plugins/FormulaStyle.js';

const require = createRequire(import.meta.url);

describe('KaTeX font localization / zero external unpkg CDN requests', () => {
  it('defaults katexFontPath to local ./katex/ instead of unpkg.com or any remote URL', () => {
    expect(defaultOpt.katexFontPath).toBe('./katex/');
    expect(defaultOpt.katexFontPath).not.toMatch(/https?:\/\//i);
    expect(defaultOpt.katexFontPath).not.toContain('unpkg.com');
  });

  it('generates local @font-face rules with every referenced font present in installed katex package', () => {
    const css = getFontStyleText(defaultOpt.katexFontPath);
    expect(css).not.toMatch(/https?:\/\//i);
    expect(css).not.toContain('unpkg.com');

    const katexFontsDir = path.join(
      path.dirname(require.resolve('katex/package.json')),
      'dist',
      'fonts',
    );
    const availableFonts = new Set(readdirSync(katexFontsDir));
    expect(availableFonts.size).toBeGreaterThanOrEqual(60);

    const matches = [...css.matchAll(/url\(\.\/katex\/fonts\/([^)]+)\)/g)].map((m) => m[1]);
    expect(matches.length).toBeGreaterThanOrEqual(60);
    for (const fileName of matches) {
      expect(availableFonts.has(fileName), `Missing localized KaTeX font ${fileName}`).toBe(true);
    }
  });

  it('never references unpkg.com in simple-mind-map/src or web/src', () => {
    const defaultOptionsSource = readFileSync(
      path.resolve(process.cwd(), 'simple-mind-map/src/constants/defaultOptions.js'),
      'utf8',
    );
    expect(defaultOptionsSource).not.toContain('unpkg.com');

    const viteConfigSource = readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteConfigSource).toContain('katex/fonts/');
    expect(existsSync(path.join(path.dirname(require.resolve('katex/package.json')), 'dist', 'fonts'))).toBe(true);
  });
});
