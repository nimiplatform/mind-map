import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Editor from '@toast-ui/editor';
import Viewer from '@toast-ui/editor/dist/toastui-editor-viewer';
import {
  disableToastUiUsageStatistics,
  TOAST_UI_PRIVACY_OPTIONS,
} from './toast-ui-privacy';

const WEB_ROOT = path.resolve(process.cwd(), 'web');
const WEB_SRC_ROOT = path.join(WEB_ROOT, 'src');

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(fullPath));
    } else if (
      /\.(vue|js|ts|mjs|cjs)$/.test(entry.name) &&
      !/\.d\.ts$/.test(entry.name) &&
      !/\.(spec|test)\.[jt]s$/.test(entry.name)
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractBalancedObjectLiteral(source: string, openBraceIndex: number): string {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex, i + 1);
      }
    }
  }
  return source.slice(openBraceIndex);
}

function installProseMirrorJsdomShims(): () => void {
  const cleanups: Array<() => void> = [];
  if (typeof Range !== 'undefined') {
    if (!Range.prototype.getClientRects) {
      const orig = Range.prototype.getClientRects;
      Range.prototype.getClientRects = (() => ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      })) as unknown as Range['getClientRects'];
      cleanups.push(() => {
        Range.prototype.getClientRects = orig;
      });
    }
    if (!Range.prototype.getBoundingClientRect) {
      const orig = Range.prototype.getBoundingClientRect;
      Range.prototype.getBoundingClientRect = () =>
        ({
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          toJSON: () => ({}),
        }) as DOMRect;
      cleanups.push(() => {
        Range.prototype.getBoundingClientRect = orig;
      });
    }
  }
  if (typeof document.elementFromPoint !== 'function') {
    const orig = (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint =
      () => null;
    cleanups.push(() => {
      if (orig === undefined) {
        delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
      } else {
        (document as unknown as { elementFromPoint?: unknown }).elementFromPoint = orig;
      }
    });
  }
  return () => {
    for (const fn of cleanups.reverse()) {
      fn();
    }
  };
}

function spyImagePingSrcs(): string[] {
  const createdImageSrcs: string[] = [];
  const originalCreateElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((
    tagName: string,
    options?: ElementCreationOptions,
  ) => {
    const el = originalCreateElement(tagName, options);
    if (tagName.toLowerCase() === 'img') {
      Object.defineProperty(el, 'src', {
        configurable: true,
        get() {
          return el.getAttribute('src') ?? '';
        },
        set(value: string) {
          createdImageSrcs.push(String(value));
          el.setAttribute('src', String(value));
        },
      });
    }
    return el;
  }) as typeof document.createElement);
  return createdImageSrcs;
}

describe('Toast UI privacy / zero Google Analytics telemetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    disableToastUiUsageStatistics();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
    disableToastUiUsageStatistics();
  });

  it('sets window.tui.usageStatistics = false while preserving existing tui fields', () => {
    const target: { tui?: Record<string, unknown> } = {
      tui: { customFlag: true, usageStatistics: true },
    };
    disableToastUiUsageStatistics(target);
    expect(target.tui).toEqual({
      customFlag: true,
      usageStatistics: false,
    });
    expect(TOAST_UI_PRIVACY_OPTIONS.usageStatistics).toBe(false);
  });

  it('disables window.tui.usageStatistics in web/index.html and web/src/main.js before app mount', () => {
    const indexHtml = readFileSync(path.join(WEB_ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toMatch(/window\.tui\s*=.*usageStatistics\s*:\s*false/);
    expect(indexHtml.indexOf('usageStatistics: false')).toBeLessThan(
      indexHtml.indexOf('/src/main.js'),
    );

    const mainJs = readFileSync(path.join(WEB_SRC_ROOT, 'main.js'), 'utf8');
    const privacyImportIdx = mainJs.indexOf('@/nimi/toast-ui-privacy');
    const appImportIdx = mainJs.indexOf('./App.vue');
    expect(privacyImportIdx).toBeGreaterThanOrEqual(0);
    expect(appImportIdx).toBeGreaterThan(privacyImportIdx);
    expect(mainJs).toContain('disableToastUiUsageStatistics()');
  });

  it('passes usageStatistics: false to every @toast-ui/editor Editor and Viewer instantiation in web/src', () => {
    const files = walkSourceFiles(WEB_SRC_ROOT);
    const toastFiles: string[] = [];
    const instantiations: Array<{ file: string; ctor: string; optionsBlock: string }> = [];

    for (const filePath of files) {
      const content = readFileSync(filePath, 'utf8');
      if (!content.includes('@toast-ui/editor')) {
        continue;
      }
      const rel = path.relative(WEB_ROOT, filePath).replace(/\\/g, '/');
      toastFiles.push(rel);

      const callRegex = /\b(?:new\s+(Editor|Viewer)|(?:Editor|Viewer)\.factory)\s*\(\s*\{/g;
      let match: RegExpExecArray | null;
      while ((match = callRegex.exec(content)) !== null) {
        const openBraceIdx = match.index + match[0].length - 1;
        const optionsBlock = extractBalancedObjectLiteral(content, openBraceIdx);
        instantiations.push({
          file: rel,
          ctor: match[1] || 'factory',
          optionsBlock,
        });
      }
    }

    expect(toastFiles.sort()).toEqual([
      'src/pages/Edit/components/NodeNote.vue',
      'src/pages/Edit/components/NodeNoteContentShow.vue',
      'src/pages/Edit/components/NodeNoteSidebar.vue',
    ]);
    expect(instantiations).toHaveLength(3);

    for (const item of instantiations) {
      expect(
        item.optionsBlock,
        `${item.file} (${item.ctor}) must disable Toast UI usageStatistics`,
      ).toMatch(/\busageStatistics\s*:\s*false\b/);
      expect(
        item.optionsBlock,
        `${item.file} (${item.ctor}) must never enable Toast UI usageStatistics`,
      ).not.toMatch(/\busageStatistics\s*:\s*true\b/);
    }
  });

  it('never fires a google-analytics.com beacon or writes TOAST UI stats keys when Viewer or Editor runs', () => {
    const createdImageSrcs = spyImagePingSrcs();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const restoreShims = installProseMirrorJsdomShims();

    const viewerHost = document.createElement('div');
    const editorHost = document.createElement('div');
    const fallbackEditorHost = document.createElement('div');
    document.body.appendChild(viewerHost);
    document.body.appendChild(editorHost);
    document.body.appendChild(fallbackEditorHost);

    try {
      const viewer = new Viewer({
        el: viewerHost,
        usageStatistics: false,
      });
      viewer.setMarkdown('# Note preview');

      const editor = new Editor({
        el: editorHost,
        height: '500px',
        initialEditType: 'markdown',
        previewStyle: 'vertical',
        usageStatistics: false,
      });
      editor.setMarkdown('Hello note');

      // Defensive proof: even if a caller omits usageStatistics: false,
      // window.tui.usageStatistics === false still blocks Toast UI's GA beacon.
      const guardedEditor = new Editor({
        el: fallbackEditorHost,
        height: '300px',
        initialEditType: 'markdown',
      });

      vi.advanceTimersByTime(5000);

      const gaBeacons = createdImageSrcs.filter((src) =>
        src.toLowerCase().includes('google-analytics.com'),
      );
      expect(gaBeacons).toEqual([]);

      const toastStatsWrites = setItemSpy.mock.calls.filter(([key]) =>
        String(key).includes('TOAST UI') && String(key).includes('Statistics'),
      );
      expect(toastStatsWrites).toEqual([]);

      editor.destroy();
      guardedEditor.destroy();
      viewer.destroy();
    } finally {
      viewerHost.remove();
      editorHost.remove();
      fallbackEditorHost.remove();
      restoreShims();
    }
  });

  it('proves Toast UI would fire a GA beacon without the fix, confirming the spy catches regressions', () => {
    const createdImageSrcs = spyImagePingSrcs();
    const restoreShims = installProseMirrorJsdomShims();
    delete window.tui;

    const unguardedHost = document.createElement('div');
    document.body.appendChild(unguardedHost);

    try {
      const unguardedEditor = new Editor({
        el: unguardedHost,
        height: '300px',
        initialEditType: 'markdown',
      });

      vi.advanceTimersByTime(2000);

      expect(
        createdImageSrcs.some((src) =>
          src.startsWith('https://www.google-analytics.com/collect'),
        ),
      ).toBe(true);

      unguardedEditor.destroy();
    } finally {
      unguardedHost.remove();
      restoreShims();
    }
  });
});
