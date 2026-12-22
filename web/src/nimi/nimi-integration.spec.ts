import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiShellElement,
  type NimiShellSlotState,
} from '@nimiplatform/app-shell';
import {
  isNimiStorageNotFoundError,
  type NimiLocalAppScenarioJobEvent,
  type NimiLocalAppTextTurnEvent,
} from '@nimiplatform/sdk/app';
import {
  attachNimiShell,
  getActiveNimiOperationCount,
  getNimiSessionState,
  getPassiveNimiScope,
  initNimiLifecycle,
  isNimiSessionRevoked,
  isNimiSlotConfigured,
  onNimiSessionCleared,
  registerActiveNimiOperation,
  resetNimiLifecycleForTests,
  resolveStorageViewKey,
  setRequireRuntimeOverride,
  shouldClearPrivateCachesOnScopeLoss,
} from './runtime';
import {
  acceptProposalNodeOntoTarget,
  acceptSelectedProposalsOntoTarget,
  buildFullMapProposal,
  buildProposalNodes,
  collectSelectedFullMapTree,
  countPendingSelectedProposals,
  flattenProposalNodes,
  rejectProposalNode,
  setProposalSelectionRecursive,
  type MindMapInstanceLike,
  type MindMapLiveNodeLike,
} from './proposals';
import { transformToMarkdown } from 'simple-mind-map/src/parse/toMarkdown';
import { transformMarkdownTo } from 'simple-mind-map/src/parse/markdownTo';
import xmind from 'simple-mind-map/src/parse/xmind';
import {
  extractMarkdownOutline,
  extractMindMapOutline,
  generateNodeIllustration,
  looksLikeMarkdownOutline,
  parseBranchChildrenMarkdown,
  parseFullMindMapMarkdown,
  streamMindMapChat,
  streamMindMapText,
  type MindMapTreeNode,
} from './ai-client';
import {
  clearMapLibraryCache,
  computePrefixedSha256,
  connectAndListSavedMaps,
  countMindMapNodes,
  deleteMapFromNimiPc,
  getActiveLibraryMapData,
  getActiveLibraryMapId,
  getCachedSavedMaps,
  INLINE_JSON_LIMIT_BYTES,
  isActiveLibraryMapDirty,
  listSavedMapsPassive,
  loadMapFromNimiPc,
  saveMapToNimiPc,
  updateActiveLibraryMapInMemory,
  type SimpleMindMapSnapshot,
} from './map-storage';

// ── Mock helpers ────────────────────────────────────────────────────────────

function createBridgeNotFoundError() {
  const err = new Error('not-found') as Error & { code?: string };
  err.name = 'BridgeError';
  err.code = 'not-found';
  return err;
}

function createMockStorage() {
  const jsonStore = new Map<string, unknown>();
  const assetStore = new Map<string, { bytes: Uint8Array; sha256: string; mediaType?: string }>();

  const storage = {
    readJson: vi.fn(async (relativePath: string) => {
      if (!jsonStore.has(relativePath)) {
        throw createBridgeNotFoundError();
      }
      const value = jsonStore.get(relativePath);
      return { value, sizeBytes: JSON.stringify(value).length };
    }),
    writeJson: vi.fn(async (relativePath: string, value: unknown) => {
      const cloned = JSON.parse(JSON.stringify(value));
      jsonStore.set(relativePath, cloned);
      return { value: cloned, sizeBytes: JSON.stringify(cloned).length };
    }),
    removeJson: vi.fn(async (relativePath: string) => {
      const removed = jsonStore.delete(relativePath);
      return { removed };
    }),
    assets: {
      stat: vi.fn(async (relativePath: string) => {
        const record = assetStore.get(relativePath);
        if (!record) throw createBridgeNotFoundError();
        return {
          relativePath,
          mediaType: record.mediaType,
          sizeBytes: record.bytes.byteLength,
          sha256: record.sha256,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      }),
      list: vi.fn(async ({ prefix }: { prefix: string }) => ({
        assets: [...assetStore.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([relativePath, v]) => ({
            relativePath,
            mediaType: v.mediaType,
            sizeBytes: v.bytes.byteLength,
            sha256: v.sha256,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          })),
        nextCursor: '',
      })),
      write: vi.fn(
        async (input: {
          relativePath: string;
          body: Uint8Array | AsyncIterable<Uint8Array>;
          mediaType?: string;
        }) => {
          let bytes: Uint8Array;
          if (ArrayBuffer.isView(input.body)) {
            bytes = new Uint8Array(input.body.buffer, input.body.byteOffset, input.body.byteLength);
          } else {
            const chunks: Uint8Array[] = [];
            let total = 0;
            for await (const chunk of input.body) {
              chunks.push(chunk);
              total += chunk.byteLength;
            }
            bytes = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, offset);
              offset += chunk.byteLength;
            }
          }
          const sha256 = await computePrefixedSha256(bytes);
          assetStore.set(input.relativePath, { bytes, sha256, mediaType: input.mediaType });
          return {
            relativePath: input.relativePath,
            mediaType: input.mediaType,
            sizeBytes: bytes.byteLength,
            sha256,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
        }
      ),
      read: vi.fn(async ({ relativePath }: { relativePath: string }) => {
        const record = assetStore.get(relativePath);
        if (!record) throw createBridgeNotFoundError();
        return {
          asset: {
            relativePath,
            mediaType: record.mediaType,
            sizeBytes: record.bytes.byteLength,
            sha256: record.sha256,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          range: {
            offset: 0,
            length: record.bytes.byteLength,
            totalSize: record.bytes.byteLength,
          },
          body: (async function* () {
            yield record.bytes;
          })(),
        };
      }),
      remove: vi.fn(async (relativePath: string) => {
        const removed = assetStore.delete(relativePath);
        return { removed };
      }),
    },
  };

  return { storage, jsonStore, assetStore };
}

function createFakeShell(
  initialScope: NimiAppScope | null = null,
  slotStates: Partial<Record<string, NimiShellSlotState>> = {}
) {
  const listeners = new Map<string, Set<(event: CustomEvent) => void>>();
  return {
    scope: initialScope,
    snapshot: {
      identity: initialScope
        ? { status: 'signed-in', viewKey: 'identity-1', user: { displayName: 'Alice', handle: 'alice' } }
        : { status: 'signed-out' },
      view: (initialScope ? { viewKey: initialScope.viewKey, scope: initialScope } : null) as {
        viewKey: string;
        scope: NimiAppScope | null;
      } | null,
      revoked: false,
    },
    getSlotState: vi.fn((slotId: string) => slotStates[slotId] ?? null),
    addEventListener: vi.fn((type: string, cb: (event: CustomEvent) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    }),
    dispatch(type: string, detail: unknown) {
      const event = { type, detail } as CustomEvent;
      for (const cb of listeners.get(type) ?? []) {
        cb(event);
      }
    },
  };
}

function sampleMindMap(title = 'Product Launch'): SimpleMindMapSnapshot {
  return {
    root: {
      data: { text: title, uid: 'root-1' },
      children: [
        { data: { text: 'Research', uid: 'n-1' }, children: [] },
        {
          data: { text: 'Engineering', uid: 'n-2' },
          children: [{ data: { text: 'Beta Release', uid: 'n-3' }, children: [] }],
        },
      ],
    },
    layout: 'logicalStructure',
    theme: { template: 'default', config: {} },
  };
}

describe('Simple Mind Map Nimi integration', () => {
  beforeEach(() => {
    resetNimiLifecycleForTests();
    clearMapLibraryCache();
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('mounts <nimi-shell> once as an empty sibling with no trackers, intrusive Guest Preview badges, forced guest-import banners, openCenter bypasses, or service workers', () => {
    const htmlPath = path.resolve(__dirname, '../../index.html');
    const html = readFileSync(htmlPath, 'utf8');
    expect(html.match(/<nimi-shell\b/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/<nimi-shell[\s\S]*?><\/nimi-shell>/);
    expect(html).toContain('app-id="io.github.nimiplatform.simple-mind-map"');
    expect(html).toContain('access-mode="guest-preview"');
    expect(html).not.toContain('sdk.51.la');
    expect(html).not.toContain('serviceWorker');

    const aiCreateSrc = readFileSync(
      path.resolve(__dirname, '../pages/Edit/components/AiCreate.vue'),
      'utf8'
    );
    const aiChatSrc = readFileSync(
      path.resolve(__dirname, '../pages/Edit/components/AiChat.vue'),
      'utf8'
    );
    const aiConfigSrc = readFileSync(
      path.resolve(__dirname, '../pages/Edit/components/AiConfigDialog.vue'),
      'utf8'
    );
    const libraryDialogSrc = readFileSync(
      path.resolve(__dirname, '../pages/Edit/components/NimiLibraryDialog.vue'),
      'utf8'
    );
    const editSrc = readFileSync(
      path.resolve(__dirname, '../pages/Edit/components/Edit.vue'),
      'utf8'
    );
    const toolbarSrc = readFileSync(
      path.resolve(__dirname, '../pages/Edit/components/Toolbar.vue'),
      'utf8'
    );
    const enLangSrc = readFileSync(path.resolve(__dirname, '../lang/en_us.js'), 'utf8');
    const zhLangSrc = readFileSync(path.resolve(__dirname, '../lang/zh_cn.js'), 'utf8');
    const storeSrc = readFileSync(path.resolve(__dirname, '../store.js'), 'utf8');

    expect(aiCreateSrc).toContain('<nimi-model-pill');
    expect(aiCreateSrc).toContain('slot-id="main"');
    expect(aiCreateSrc).toContain('slot-id="illustration"');
    expect(aiChatSrc).toContain('slot-id="main"');
    expect(toolbarSrc).not.toContain('<nimi-model-pill');
    expect(aiCreateSrc).not.toContain('http://localhost:');
    expect(aiConfigSrc).not.toContain('API Key');
    expect(storeSrc).not.toContain('ark.cn-beijing.volces.com');

    // No intrusive Nimi status bars, Guest Preview badges, or forced guest-draft import banners
    expect(libraryDialogSrc).not.toContain('guestImportBanner');
    expect(libraryDialogSrc).not.toContain('disconnectedCard');
    expect(libraryDialogSrc).not.toContain('nimi-library-source-badge');
    expect(libraryDialogSrc).not.toContain('openCenter(');
    expect(enLangSrc).not.toContain('Guest Preview mode');
    expect(enLangSrc).not.toContain('Local Guest Draft');
    expect(zhLangSrc).not.toContain('访客预览模式');
    expect(zhLangSrc).not.toContain('本地访客草稿');

    // Edit.vue must never wipe active mind-map canvas on Nimi session clear/disconnect
    expect(editSrc).not.toContain('onNimiSessionCleared');
    expect(editSrc).not.toContain('restoredGuestTip');

    // AiCreate.vue must stream proposals non-destructively (never calling setData during stream)
    // and accept proposals per-node onto the live target node
    expect(aiCreateSrc).not.toContain('this.mindMap.setData(');
    expect(aiCreateSrc).toContain('acceptProposalNodeOntoTarget');
    expect(aiCreateSrc).toContain('acceptSelectedProposalsOntoTarget');
  });

  it('keeps passive startup and passive library listing silent without calling requireNimiRuntime', async () => {
    const requireSpy = vi.fn(async () => ({
      ok: false as const,
      reason: 'disconnected' as const,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
    }));
    setRequireRuntimeOverride(requireSpy);

    initNimiLifecycle();
    const passiveMaps = await listSavedMapsPassive();

    expect(passiveMaps).toEqual({ connected: false, viewKey: null, entries: [] });
    expect(requireSpy).not.toHaveBeenCalled();
    expect(getNimiSessionState().connected).toBe(false);
  });

  it('guards AI and Nimi PC Library actions with requireNimiRuntime and returns connection-required quietly when disconnected', async () => {
    const requireSpy = vi.fn(async () => ({
      ok: false as const,
      reason: 'disconnected' as const,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
    }));
    setRequireRuntimeOverride(requireSpy);

    const textRes = await streamMindMapText({
      mode: 'create',
      prompt: 'Q4 engineering plan',
      language: 'en',
    });
    const chatRes = await streamMindMapChat({
      history: [{ role: 'user', text: 'Summarize branches' }],
    });
    const artRes = await generateNodeIllustration({ prompt: 'Minimal vector cover' });
    const listRes = await connectAndListSavedMaps();
    const saveRes = await saveMapToNimiPc({ name: 'Draft', snapshot: sampleMindMap('Draft') });
    const loadRes = await loadMapFromNimiPc('missing-id');
    const delRes = await deleteMapFromNimiPc('missing-id');

    expect(requireSpy).toHaveBeenCalledWith({
      feature: 'AI Mind Map Generator',
      action: 'ai',
      slotId: 'main',
    });
    expect(requireSpy).toHaveBeenCalledWith({
      feature: 'Nimi PC Mind Map Library',
      action: 'storage',
    });
    for (const res of [textRes, chatRes, artRes, listRes, saveRes, loadRes, delRes]) {
      expect(res).toEqual({
        status: 'connection-required',
        reason: 'disconnected',
        prompted: true,
      });
    }
  });

  it('uses official isNimiSlotReady from @nimiplatform/app-shell for slot readiness projection', () => {
    const readySlot: NimiShellSlotState = {
      slotId: 'main',
      capabilityContract: 'text.generate',
      label: 'AI Mind Map Architect',
      modelName: 'gpt-4o-mini',
      source: 'cloud',
      posture: 'cloud-configured',
      ready: true,
    };
    const unsetSlot: NimiShellSlotState = {
      slotId: 'illustration',
      capabilityContract: 'image.generate',
      label: 'AI Node Cover & Visual Illustrator',
      modelName: '',
      source: 'unset',
      posture: 'unset',
      ready: false,
    };
    expect(isNimiSlotReady(readySlot)).toBe(true);
    expect(isNimiSlotReady(unsetSlot)).toBe(false);
    expect(isNimiSlotReady(null)).toBe(false);

    const shell = createFakeShell(null, { main: readySlot, illustration: unsetSlot });
    attachNimiShell(shell as unknown as NimiShellElement);

    expect(getNimiSessionState().slotModels.main).toEqual({
      modelName: 'gpt-4o-mini',
      source: 'cloud',
      ready: true,
    });
    expect(getNimiSessionState().slotModels.illustration).toEqual({
      modelName: '',
      source: 'unset',
      ready: false,
    });
    expect(isNimiSlotConfigured('main')).toBe(true);
    expect(isNimiSlotConfigured('illustration')).toBe(false);
  });

  it('streams full mind maps via slot "main", strips reasoning/fences, and parses branch expansion across LLM formats', async () => {
    const streamTurn = vi.fn(async (_input: { selection?: { slotId?: string } }) => {
      const events: NimiLocalAppTextTurnEvent[] = [
        {
          type: 'delta',
          sequence: '1',
          traceId: 't-1',
          itemIndex: 0,
          text: '<think>planning hierarchy</think>\n```markdown\n# Launch Roadmap\n',
        },
        {
          type: 'delta',
          sequence: '2',
          traceId: 't-1',
          itemIndex: 0,
          text: '- Design\n  - Wireframes\n- Engineering\n  - QA\n```',
        },
        { type: 'completed', sequence: '3', traceId: 't-1', finishReason: 'stop' },
      ];
      return {
        async *[Symbol.asyncIterator]() {
          for (const e of events) yield e;
        },
        cancel: vi.fn(async () => undefined),
      };
    });

    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: {
        viewKey: 'vk-main',
        signal: new AbortController().signal,
        client: { ai: { text: { streamTurn } } },
      } as unknown as NimiAppScope,
    }));

    const seenChunks: string[] = [];
    const result = await streamMindMapText({
      mode: 'create',
      prompt: 'Launch Roadmap',
      language: 'en',
      onDelta: (_acc, chunk) => seenChunks.push(chunk),
    });

    expect(streamTurn).toHaveBeenCalledTimes(1);
    expect(streamTurn.mock.calls[0]?.[0]?.selection).toEqual({ slotId: 'main' });
    expect(seenChunks).toHaveLength(2);
    expect(result.status).toBe('completed');

    if (result.status === 'completed') {
      const parsedRoot = parseFullMindMapMarkdown(result.cleanedMarkdown);
      expect(parsedRoot?.data.text).toBe('Launch Roadmap');
      expect(parsedRoot?.children).toHaveLength(2);
      expect(parsedRoot?.children?.[0].data.text).toBe('Design');
      expect(parsedRoot?.children?.[0].children?.[0].data.text).toBe('Wireframes');
    }

    // Branch expansion parser: bullets-only, heading-wrapped, and multi-H2 outputs
    const bulletsOnly = parseBranchChildrenMarkdown('- Step A\n  - Sub A1\n- Step B', 'Engineering');
    expect(bulletsOnly).toHaveLength(2);
    expect(bulletsOnly[0].data.text).toBe('Step A');
    expect(bulletsOnly[0].children?.[0].data.text).toBe('Sub A1');
    expect(bulletsOnly[1].data.text).toBe('Step B');

    const wrappedHeading = parseBranchChildrenMarkdown(
      '# Engineering\n- Backend\n- Frontend',
      'Engineering'
    );
    expect(wrappedHeading).toHaveLength(2);
    expect(wrappedHeading[0].data.text).toBe('Backend');

    const multiSubHeadings = parseBranchChildrenMarkdown(
      '## Risks\n- Latency\n## Mitigations\n- Caching',
      'Architecture'
    );
    expect(multiSubHeadings).toHaveLength(2);
    expect(multiSubHeadings[0].data.text).toBe('Risks');
    expect(multiSubHeadings[1].data.text).toBe('Mitigations');

    // Outline extraction strips rich-text HTML cleanly
    const richTree: MindMapTreeNode = {
      data: { text: '<p><strong>Central</strong> &amp; Core</p>' },
      children: [{ data: { text: '<p>Branch 1</p>' }, children: [] }],
    };
    const outline = extractMindMapOutline(richTree);
    expect(outline).toBe('# Central & Core\n- Branch 1');
    expect(extractMarkdownOutline('- Alpha\n- Beta', 'Topic')).toBe('# Topic\n- Alpha\n- Beta');
    expect(looksLikeMarkdownOutline('# Root\n- A\n- B')).toBe(true);
  });

  it('cancels in-flight AI streams cleanly on caller abort and supports multi-turn AI chat', async () => {
    const cancelSpy = vi.fn(async () => undefined);
    const callerAbort = new AbortController();

    const streamTurn = vi.fn(async () => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'delta',
          sequence: '1',
          traceId: 't-cancel',
          itemIndex: 0,
          text: '# Plan\n- Phase 1\n',
        } as NimiLocalAppTextTurnEvent;
        callerAbort.abort();
        yield {
          type: 'delta',
          sequence: '2',
          traceId: 't-cancel',
          itemIndex: 0,
          text: '- Phase 2\n',
        } as NimiLocalAppTextTurnEvent;
      },
      cancel: cancelSpy,
    }));

    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: {
        viewKey: 'vk-cancel',
        signal: new AbortController().signal,
        client: { ai: { text: { streamTurn } } },
      } as unknown as NimiAppScope,
    }));

    const cancelledResult = await streamMindMapText({
      mode: 'summarize',
      prompt: 'Summarize',
      mapOutline: '# Root\n- A',
      signal: callerAbort.signal,
    });
    expect(cancelledResult.status).toBe('cancelled');
    expect(cancelSpy).toHaveBeenCalled();
    expect(getActiveNimiOperationCount()).toBe(0);

    // Multi-turn chat
    const chatStream = vi.fn(async () => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'delta',
          sequence: '1',
          traceId: 't-chat',
          itemIndex: 0,
          text: '# Suggested Additions\n- Security audit\n- Load testing',
        } as NimiLocalAppTextTurnEvent;
        yield { type: 'completed', sequence: '2', traceId: 't-chat', finishReason: 'stop' };
      },
      cancel: vi.fn(async () => undefined),
    }));
    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: {
        viewKey: 'vk-chat',
        signal: new AbortController().signal,
        client: { ai: { text: { streamTurn: chatStream } } },
      } as unknown as NimiAppScope,
    }));

    const chatResult = await streamMindMapChat({
      history: [{ role: 'user', text: 'What is missing from my launch plan?' }],
      mapOutline: '# Launch\n- Build',
    });
    expect(chatResult.status).toBe('completed');
    if (chatResult.status === 'completed') {
      expect(chatResult.text).toContain('Security audit');
    }
  });

  it('generates optional AI node artwork via scenarioJobs on slot "illustration" and returns a scaled PNG data URL', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const submitSpy = vi.fn(
      async (_spec: unknown, _options: { selection?: { slotId?: string } }) => ({
      job: {
        jobId: 'job-node-art-1',
        scenarioType: 'image-generate',
        status: 'running',
        progressPercent: 15,
        progressCurrentStep: 1,
        progressTotalSteps: 8,
        reasonCode: '',
        reasonDetail: '',
        artifacts: [],
        traceId: 'tr-art',
        createdAt: null,
        updatedAt: null,
      },
    }));
    const subscribeSpy = vi.fn(async () => ({
      async *[Symbol.asyncIterator]() {
        yield {
          eventType: 'completed',
          sequence: '1',
          traceId: 'tr-art',
          timestamp: null,
          job: {
            jobId: 'job-node-art-1',
            scenarioType: 'image-generate',
            status: 'completed',
            progressPercent: 100,
            progressCurrentStep: 8,
            progressTotalSteps: 8,
            reasonCode: '',
            reasonDetail: '',
            artifacts: [
              {
                artifactRole: 'primary',
                artifactId: 'art-node-1',
                mimeType: 'image/png',
                bytes: pngBytes,
                sizeBytes: pngBytes.byteLength,
                sha256: 'sha256:node-art',
                durationMs: 0,
                width: 1024,
                height: 576,
                sampleRateHz: 0,
                channels: 0,
              },
            ],
            traceId: 'tr-art',
            createdAt: null,
            updatedAt: null,
          },
        } as NimiLocalAppScenarioJobEvent;
      },
      cancel: vi.fn(async () => undefined),
    }));

    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: {
        viewKey: 'vk-art',
        signal: new AbortController().signal,
        client: {
          ai: {
            scenarioJobs: {
              submit: submitSpy,
              subscribe: subscribeSpy,
              get: vi.fn(),
              cancel: vi.fn(async () => undefined),
            },
            artifacts: { read: vi.fn() },
          },
        },
      } as unknown as NimiAppScope,
    }));

    const result = await generateNodeIllustration({
      prompt: 'Clean isometric mind map node cover',
      aspectRatio: '16:9',
    });

    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        type: 'image-generate',
        size: '',
        aspectRatio: '',
        quality: '',
        style: '',
        outputFormat: 'png',
      })
    );
    expect(submitSpy.mock.calls[0]?.[1]?.selection).toEqual({ slotId: 'illustration' });
    expect(result.status).toBe('completed');
    if (result.status === 'completed') {
      expect(result.dataUrl).toMatch(/^data:image\/png;base64,/);
      expect(result.displayWidth).toBe(220);
      expect(result.displayHeight).toBe(124);
    }
  });

  it('negotiates image.generate geometry for local Stable Diffusion and cloud capability profiles and folds style into prompt', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const submitSpy = vi.fn(async (_spec: unknown, _options: { selection?: { slotId?: string } }) => ({
      job: {
        jobId: 'job-node-art-caps',
        scenarioType: 'image-generate',
        status: 'completed',
        progressPercent: 100,
        progressCurrentStep: 1,
        progressTotalSteps: 1,
        reasonCode: '',
        reasonDetail: '',
        artifacts: [
          {
            artifactRole: 'primary',
            artifactId: 'art-node-caps',
            mimeType: 'image/png',
            bytes: pngBytes,
            sizeBytes: pngBytes.byteLength,
            sha256: 'sha256:caps',
            durationMs: 0,
            width: 1344,
            height: 768,
            sampleRateHz: 0,
            channels: 0,
          },
        ],
        traceId: 'tr-caps',
        createdAt: null,
        updatedAt: null,
      },
    }));

    const aiConfigGet = vi
      .fn()
      // 1. Local SD with empty supportedAspectRatios & empty supportedSizes
      .mockResolvedValueOnce({
        config: null,
        revision: 'rev-sd',
        effectiveSelections: [
          {
            capabilityContract: 'image.generate',
            state: 'ready',
            reasons: [],
            resource: {
              oneofKind: 'local',
              local: {
                loadoutRef: 'sd-local',
                label: 'Local SD',
                capabilityContract: 'image.generate',
                implementation: {
                  implementationId: 'sdcpp',
                  driverId: 'stablediffusion',
                  driverDialect: 'sdcpp',
                },
                implementationSupportedFeatures: [],
                configuredFeatures: [],
                state: 'ready',
                reasons: [],
                capabilityProfile: {
                  wireDialect: 'sdcpp',
                  inputRoles: [],
                  silentIgnoreFields: [],
                  detail: {
                    oneofKind: 'image',
                    image: {
                      supportedBackgrounds: [],
                      supportedControlTypes: [],
                      supportedOutputFormats: ['png'],
                      supportedSizes: [],
                      supportedAspectRatios: [],
                      supportsNegativePrompt: true,
                      supportsSeed: true,
                      supportsStrength: false,
                      supportedScales: [],
                    },
                  },
                },
              },
            },
          },
        ],
      })
      // 2. Local SD 4:3 with explicit pixel supportedSizes
      .mockResolvedValueOnce({
        config: null,
        revision: 'rev-sd-sizes',
        effectiveSelections: [
          {
            capabilityContract: 'image.generate',
            state: 'ready',
            reasons: [],
            resource: {
              oneofKind: 'local',
              local: {
                loadoutRef: 'sd-local-sized',
                label: 'Local SD Sized',
                capabilityContract: 'image.generate',
                implementation: {
                  implementationId: 'sdcpp',
                  driverId: 'stablediffusion',
                  driverDialect: 'sdcpp',
                },
                implementationSupportedFeatures: [],
                configuredFeatures: [],
                state: 'ready',
                reasons: [],
                capabilityProfile: {
                  wireDialect: 'sdcpp',
                  inputRoles: [],
                  silentIgnoreFields: [],
                  detail: {
                    oneofKind: 'image',
                    image: {
                      supportedBackgrounds: [],
                      supportedControlTypes: [],
                      supportedOutputFormats: ['png'],
                      supportedSizes: ['1024x1024', '1152x896', '1344x768'],
                      supportedAspectRatios: [],
                      supportsNegativePrompt: false,
                      supportsSeed: true,
                      supportsStrength: false,
                      supportedScales: [],
                    },
                  },
                },
              },
            },
          },
        ],
      })
      // 3. Cloud model with supportedAspectRatios & scale-tier supportedSizes
      .mockResolvedValueOnce({
        config: null,
        revision: 'rev-cloud',
        effectiveSelections: [
          {
            capabilityContract: 'image.generate',
            state: 'ready',
            reasons: [],
            resource: {
              oneofKind: 'cloud',
              cloud: {
                connector: {
                  connectorRef: 'c-1',
                  label: 'Cloud',
                  provider: 'google',
                  state: 'ready',
                  reasons: [],
                },
                target: {
                  connectorRef: 'c-1',
                  label: 'Cloud Image',
                  capabilityContract: 'image.generate',
                  target: {
                    provider: 'google',
                    modelId: 'cloud-image',
                    wireDialect: 'gemini',
                    targetSource: 'catalog',
                  },
                  supportedFeatures: [],
                  state: 'ready',
                  reasons: [],
                  capabilityProfile: {
                    wireDialect: 'gemini',
                    inputRoles: [],
                    silentIgnoreFields: [],
                    detail: {
                      oneofKind: 'image',
                      image: {
                        supportedBackgrounds: [],
                        supportedControlTypes: [],
                        supportedOutputFormats: ['png', 'jpeg'],
                        supportedSizes: ['1K', '2K', '4K'],
                        supportedAspectRatios: ['1:1', '16:9', '4:3', '3:4'],
                        supportsNegativePrompt: false,
                        supportsSeed: false,
                        supportsStrength: false,
                        supportedScales: [],
                      },
                    },
                  },
                },
              },
            },
          },
        ],
      });

    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: {
        viewKey: 'vk-art-caps',
        signal: new AbortController().signal,
        client: {
          aiConfig: { get: aiConfigGet },
          ai: {
            scenarioJobs: {
              submit: submitSpy,
              subscribe: vi.fn(),
              get: vi.fn(),
              cancel: vi.fn(async () => undefined),
            },
            artifacts: { read: vi.fn() },
          },
        },
      } as unknown as NimiAppScope,
    }));

    const localWide = await generateNodeIllustration({
      prompt: 'Clean isometric mind map node cover',
      aspectRatio: '16:9',
      style: 'minimal flat vector',
      negativePrompt: 'blurry text',
    });
    expect(localWide.status).toBe('completed');
    expect(aiConfigGet).toHaveBeenCalledWith({ slotId: 'illustration' });
    expect(submitSpy.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        prompt: 'Clean isometric mind map node cover\nStyle: minimal flat vector',
        negativePrompt: 'blurry text',
        size: '1344x768',
        aspectRatio: '',
        quality: '',
        style: '',
        outputFormat: 'png',
      })
    );

    const localFourThree = await generateNodeIllustration({
      prompt: 'Systems diagram cover',
      aspectRatio: '4:3',
      negativePrompt: 'disallowed when unsupported',
    });
    expect(localFourThree.status).toBe('completed');
    expect(submitSpy.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        prompt: 'Systems diagram cover',
        negativePrompt: '',
        size: '1152x896',
        aspectRatio: '',
        quality: '',
        style: '',
        outputFormat: 'png',
      })
    );

    const cloudResult = await generateNodeIllustration({
      prompt: 'Clean isometric mind map node cover',
      aspectRatio: '16:9',
      style: 'editorial ink',
      negativePrompt: 'watermark',
    });
    expect(cloudResult.status).toBe('completed');
    expect(submitSpy.mock.calls[2]?.[0]).toEqual(
      expect.objectContaining({
        prompt: 'Clean isometric mind map node cover\nStyle: editorial ink',
        negativePrompt: '',
        size: '',
        aspectRatio: '16:9',
        quality: '',
        style: '',
        outputFormat: 'png',
      })
    );
  });

  it('handles storage not-found via official isNimiStorageNotFoundError, stores small maps in JSON, spills >200 KiB maps to assets with SHA-256 verification, and deletes cleanly', async () => {
    // Official SDK helper recognizes Electron BridgeError, APP_STORAGE_ENTRY_NOT_FOUND, and gRPC NOT_FOUND (5)
    const liveBridgeErr = createBridgeNotFoundError();
    expect(isNimiStorageNotFoundError(liveBridgeErr)).toBe(true);
    expect(isNimiStorageNotFoundError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' })).toBe(true);
    expect(isNimiStorageNotFoundError({ grpcCode: 5 })).toBe(true);
    expect(isNimiStorageNotFoundError(new Error('network timeout'))).toBe(false);

    const { storage, jsonStore, assetStore } = createMockStorage();
    const storageScope = {
      viewKey: 'vk-storage',
      signal: new AbortController().signal,
      client: { storage },
    } as unknown as NimiAppScope;
    const storageShell = createFakeShell(storageScope);
    attachNimiShell(storageShell as unknown as NimiShellElement);
    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: storageScope,
    }));

    // 1. Fresh account: readJson throws BridgeError('not-found') -> returns empty library cleanly
    const initialList = await connectAndListSavedMaps();
    expect(initialList).toEqual({ status: 'connected', viewKey: 'vk-storage', entries: [] });

    // 2. Small .smm map -> inline JSON storage
    const smallMap = sampleMindMap('Q3 Strategy');
    expect(countMindMapNodes(smallMap.root)).toBe(4);
    const smallSave = await saveMapToNimiPc({ name: 'Q3 Strategy', snapshot: smallMap });
    expect(smallSave.status).toBe('saved');
    if (smallSave.status === 'saved') {
      expect(smallSave.entry.storageKind).toBe('json');
      expect(smallSave.entry.nodeCount).toBe(4);
      expect(jsonStore.has(smallSave.entry.path)).toBe(true);

      const loaded = await loadMapFromNimiPc(smallSave.entry.id);
      expect(loaded.status).toBe('loaded');
      if (loaded.status === 'loaded') {
        expect(loaded.snapshot.root.data.text).toBe('Q3 Strategy');
      }

      // Missing underlying payload returns { status: 'not-found' } via isNimiStorageNotFoundError
      jsonStore.delete(smallSave.entry.path);
      const missingPayload = await loadMapFromNimiPc(smallSave.entry.id);
      expect(missingPayload).toEqual({ status: 'not-found' });
    }

    // 3. Large .smm map (> 200 KiB with embedded node artwork) -> spills to storage.assets with SHA-256 verification
    const heavyImage = `data:image/png;base64,${'B'.repeat(INLINE_JSON_LIMIT_BYTES + 24 * 1024)}`;
    const heavyMap: SimpleMindMapSnapshot = {
      root: {
        data: { text: 'Visual Roadmap', image: heavyImage, imageSize: { width: 220, height: 124 } },
        children: [{ data: { text: 'Milestone 1' }, children: [] }],
      },
      layout: 'mindMap',
    };
    const heavySave = await saveMapToNimiPc({ name: 'Visual Roadmap', snapshot: heavyMap });
    expect(heavySave.status).toBe('saved');
    if (heavySave.status === 'saved') {
      expect(heavySave.entry.storageKind).toBe('assets');
      expect(heavySave.entry.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(assetStore.has(heavySave.entry.path)).toBe(true);

      const loadedHeavy = await loadMapFromNimiPc(heavySave.entry.id);
      expect(loadedHeavy.status).toBe('loaded');
      if (loadedHeavy.status === 'loaded') {
        expect(loadedHeavy.snapshot.root.data.text).toBe('Visual Roadmap');
      }

      // Tampered asset must fail closed on SHA-256 check
      const storedRecord = assetStore.get(heavySave.entry.path)!;
      const corrupted = new Uint8Array(storedRecord.bytes);
      corrupted[0] = corrupted[0] ^ 0xff;
      assetStore.set(heavySave.entry.path, { ...storedRecord, bytes: corrupted });
      await expect(loadMapFromNimiPc(heavySave.entry.id)).rejects.toThrow(/integrity check failed/i);

      // Delete removes asset + index entry
      const deleted = await deleteMapFromNimiPc(heavySave.entry.id);
      expect(deleted.status).toBe('deleted');
      expect(assetStore.has(heavySave.entry.path)).toBe(false);
    }
  });

  it('retains the map ID across connection rotation and clears it on snapshot-only revocation', async () => {
    const { storage } = createMockStorage();
    const scope = {
      viewKey: 'connection-1',
      signal: new AbortController().signal,
      client: { storage },
    } as unknown as NimiAppScope;
    const shell = createFakeShell(scope);
    shell.snapshot.view = { viewKey: 'web-1', scope };
    attachNimiShell(shell as unknown as NimiShellElement);
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope }));
    await saveMapToNimiPc({ name: 'Draft', snapshot: sampleMindMap('Draft') });
    const mapId = getActiveLibraryMapId();
    expect(mapId).toBeTruthy();
    const clear = vi.fn();
    const unsubscribe = onNimiSessionCleared(clear);
    shell.dispatch('nimi:state-change', { snapshot: { ...shell.snapshot, view: null } });
    expect(getActiveLibraryMapId()).toBe(mapId);
    const next = { ...scope, viewKey: 'connection-2', signal: new AbortController().signal };
    shell.snapshot.view = { viewKey: 'web-1', scope: next };
    shell.dispatch('nimi:scope-change', { viewKey: 'web-1', scope: next, retained: true, reason: 'connected' });
    shell.dispatch('nimi:state-change', { snapshot: shell.snapshot });
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: next }));
    const listed = await connectAndListSavedMaps();
    expect(listed).toMatchObject({ status: 'connected', viewKey: 'web-1' });
    expect(getActiveLibraryMapId()).toBe(mapId);
    expect(clear).not.toHaveBeenCalled();
    shell.dispatch('nimi:state-change', { snapshot: { ...shell.snapshot, revoked: true, view: null } });
    expect(clear).toHaveBeenCalledWith('Nimi session revoked');
    expect(getActiveLibraryMapId()).toBeNull();
    unsubscribe();
  });

  it('preserves active mind map state on transient nimi:scope-change disconnect and clears private Nimi PC cache only on explicit sign-out or revocation', async () => {
    expect(
      shouldClearPrivateCachesOnScopeLoss({ retained: true, reason: 'transient-disconnect' })
    ).toBe(false);
    expect(shouldClearPrivateCachesOnScopeLoss({})).toBe(false);
    expect(
      shouldClearPrivateCachesOnScopeLoss({ retained: true, reason: 'manual-disconnect' })
    ).toBe(false);
    expect(
      shouldClearPrivateCachesOnScopeLoss({ retained: false, reason: 'manual-disconnect' })
    ).toBe(true);
    expect(
      shouldClearPrivateCachesOnScopeLoss({ retained: false, reason: 'signed-out' })
    ).toBe(true);
    expect(
      shouldClearPrivateCachesOnScopeLoss({ retained: false, reason: 'revoked' })
    ).toBe(true);

    const { storage } = createMockStorage();
    const scopeA = {
      viewKey: 'vk-user-a',
      signal: new AbortController().signal,
      client: { storage },
    } as unknown as NimiAppScope;
    const shell = createFakeShell(scopeA);

    // Seed an existing local browser draft
    const localDraftJson = JSON.stringify(sampleMindMap('My Local Draft'));
    localStorage.setItem('SIMPLE_MIND_MAP_DATA', localDraftJson);

    attachNimiShell(shell as unknown as NimiShellElement);
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: scopeA }));

    const saved = await saveMapToNimiPc({
      name: 'Account A Private Map',
      snapshot: sampleMindMap('Account A Private Map'),
    });
    expect(saved.status).toBe('saved');
    expect(getCachedSavedMaps()).toHaveLength(1);
    expect(getActiveLibraryMapId()).not.toBeNull();
    expect(isActiveLibraryMapDirty()).toBe(false);

    // In-memory edits to an active Nimi PC map mark dirty without touching localStorage
    updateActiveLibraryMapInMemory({
      root: { data: { text: 'Edited Active Map' }, children: [] },
    });
    expect(isActiveLibraryMapDirty()).toBe(true);
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Edited Active Map');
    expect(localStorage.getItem('SIMPLE_MIND_MAP_DATA')).toBe(localDraftJson);

    // 1. Transient disconnect: ONLY aborts in-flight AI operations; preserves active map, cache & localStorage!
    const transientAbortSpy = vi.fn();
    registerActiveNimiOperation(transientAbortSpy);
    shell.dispatch('nimi:scope-change', {
      scope: null,
      viewKey: 'vk-user-a',
      retained: true,
      reason: 'transient-disconnect',
    });
    expect(transientAbortSpy).toHaveBeenCalledWith('Nimi session transiently disconnected');
    expect(getNimiSessionState().connected).toBe(false);
    expect(getNimiSessionState().viewKey).toBe('vk-user-a');
    expect(getCachedSavedMaps()).toHaveLength(1);
    expect(getActiveLibraryMapId()).not.toBeNull();
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Edited Active Map');
    expect(isActiveLibraryMapDirty()).toBe(true);
    expect(localStorage.getItem('SIMPLE_MIND_MAP_DATA')).toBe(localDraftJson);

    // 2. Partial scope: null without retained=false or explicit sign-out/revoked also preserves state
    const partialAbortSpy = vi.fn();
    registerActiveNimiOperation(partialAbortSpy);
    shell.dispatch('nimi:scope-change', { scope: null });
    expect(partialAbortSpy).toHaveBeenCalledWith('Nimi session transiently disconnected');
    expect(getCachedSavedMaps()).toHaveLength(1);
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Edited Active Map');

    // 3. Explicit sign-out via nimi:scope-change clears private Nimi PC cache while preserving localStorage
    const signOutAbortSpy = vi.fn();
    shell.dispatch('nimi:scope-change', {
      scope: scopeA,
      viewKey: 'vk-user-a',
      retained: true,
      reason: 'connected',
    });
    expect(getNimiSessionState().connected).toBe(true);
    registerActiveNimiOperation(signOutAbortSpy);
    shell.dispatch('nimi:scope-change', {
      scope: null,
      viewKey: null,
      retained: false,
      reason: 'signed-out',
    });
    expect(signOutAbortSpy).toHaveBeenCalledWith('Nimi session signed out');
    expect(getCachedSavedMaps()).toHaveLength(0);
    expect(getActiveLibraryMapId()).toBeNull();
    expect(getActiveLibraryMapData()).toBeNull();
    expect(isActiveLibraryMapDirty()).toBe(false);
    expect(getNimiSessionState().connected).toBe(false);
    expect(localStorage.getItem('SIMPLE_MIND_MAP_DATA')).toBe(localDraftJson);

    // 4. Explicit revocation via nimi:revoked also aborts in-flight ops & clears private Nimi PC cache
    shell.dispatch('nimi:scope-change', {
      scope: scopeA,
      viewKey: 'vk-user-a',
      retained: false,
      reason: 'connected',
    });
    await saveMapToNimiPc({
      name: 'Account A Map 2',
      snapshot: sampleMindMap('Account A Map 2'),
    });
    expect(getCachedSavedMaps()).toHaveLength(2);
    const revokeAbortSpy = vi.fn();
    registerActiveNimiOperation(revokeAbortSpy);
    shell.dispatch('nimi:revoked', {});
    expect(revokeAbortSpy).toHaveBeenCalledWith('Nimi session revoked');
    expect(getCachedSavedMaps()).toHaveLength(0);
    expect(getActiveLibraryMapId()).toBeNull();
    expect(getNimiSessionState().connected).toBe(false);
    expect(localStorage.getItem('SIMPLE_MIND_MAP_DATA')).toBe(localDraftJson);
  });

  it('handles 0.27 shell lifecycle: nimi:ready sync, explicit signed-out/session-changed clearing, and cross-account viewKey isolation', async () => {
    expect(
      shouldClearPrivateCachesOnScopeLoss({ retained: false, reason: 'session-changed' })
    ).toBe(true);
    expect(shouldClearPrivateCachesOnScopeLoss({ reason: 'session-changed' })).toBe(true);
    expect(
      shouldClearPrivateCachesOnScopeLoss({ retained: true, reason: 'session-changed' })
    ).toBe(false);

    const storeA = createMockStorage();
    const storeB = createMockStorage();
    const scopeA = {
      viewKey: 'vk-acct-a',
      signal: new AbortController().signal,
      client: { storage: storeA.storage },
    } as unknown as NimiAppScope;
    const scopeB = {
      viewKey: 'vk-acct-b',
      signal: new AbortController().signal,
      client: { storage: storeB.storage },
    } as unknown as NimiAppScope;

    // 1. Attach before shell upgrades, then sync when nimi:ready fires
    const shell = createFakeShell(null);
    Reflect.deleteProperty(shell, 'snapshot');
    attachNimiShell(shell as unknown as NimiShellElement);
    expect(getNimiSessionState().connected).toBe(false);

    shell.scope = scopeA;
    shell.snapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1', user: { displayName: 'Alice', handle: 'alice' } },
      view: { viewKey: scopeA.viewKey, scope: scopeA },
      revoked: false,
    };
    shell.dispatch('nimi:ready', { shell, snapshot: shell.snapshot });
    expect(getNimiSessionState().connected).toBe(true);
    expect(getNimiSessionState().viewKey).toBe('vk-acct-a');

    // Save a private map under Account A
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: scopeA }));
    const savedA = await saveMapToNimiPc({
      name: 'Alice Secret Map',
      snapshot: sampleMindMap('Alice Secret Map'),
    });
    expect(savedA.status).toBe('saved');
    const savedAId = savedA.status === 'saved' ? savedA.entry.id : '';
    expect(getActiveLibraryMapId()).toBe(savedAId);

    // 2. Direct cross-account viewKey switch at storage layer clears Account A cache & active map ID
    shell.scope = scopeB;
    shell.snapshot.view = { viewKey: scopeB.viewKey, scope: scopeB };
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: scopeB }));
    const listedB = await connectAndListSavedMaps();
    expect(listedB).toEqual({ status: 'connected', viewKey: 'vk-acct-b', entries: [] });
    expect(getCachedSavedMaps()).toHaveLength(0);
    expect(getActiveLibraryMapId()).toBeNull();

    // Even if a stale caller passes Account A's map ID after switching to Account B, storage generates a fresh Account B ID
    shell.scope = scopeA;
    shell.snapshot.view = { viewKey: scopeA.viewKey, scope: scopeA };
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: scopeA }));
    await saveMapToNimiPc({ id: savedAId, name: 'Alice Map', snapshot: sampleMindMap('Alice Map') });
    shell.scope = scopeB;
    shell.snapshot.view = { viewKey: scopeB.viewKey, scope: scopeB };
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: scopeB }));
    const savedB = await saveMapToNimiPc({
      id: savedAId,
      name: 'Bob Map',
      snapshot: sampleMindMap('Bob Map'),
    });
    expect(savedB.status).toBe('saved');
    if (savedB.status === 'saved') {
      expect(savedB.entry.id).not.toBe(savedAId);
    }

    // 3. Explicit signed-out via nimi:state-change clears private caches without revocation
    shell.dispatch('nimi:state-change', {
      snapshot: {
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected', reason: 'signed-out' },
        busy: 'none',
        issue: null,
        revoked: false,
        view: null,
      },
    });
    expect(getCachedSavedMaps()).toHaveLength(0);
    expect(getActiveLibraryMapId()).toBeNull();
    expect(getNimiSessionState().viewKey).toBeNull();

    // 4. Non-retained nimi:disconnected clears private caches
    shell.dispatch('nimi:scope-change', {
      scope: scopeB,
      viewKey: 'vk-acct-b',
      retained: false,
      reason: 'connected',
    });
    await saveMapToNimiPc({ name: 'Bob Map 2', snapshot: sampleMindMap('Bob Map 2') });
    expect(getCachedSavedMaps().length).toBeGreaterThan(0);
    shell.dispatch('nimi:disconnected', { manual: false, retained: false });
    expect(getCachedSavedMaps()).toHaveLength(0);
    expect(getActiveLibraryMapId()).toBeNull();
  });

  it('preserves 3-level guest mind map hierarchy, fold state, and round-trip .smm/Markdown/XMind import/export without flattening or login wall', async () => {
    const requireSpy = vi.fn(async () => ({
      ok: false as const,
      reason: 'signed-out' as const,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
    }));
    setRequireRuntimeOverride(requireSpy);

    const guestThreeLevel: SimpleMindMapSnapshot = {
      root: {
        data: { text: 'Guest Architecture', uid: 'r-root', expand: true },
        children: [
          {
            data: { text: 'Frontend', uid: 'r-l1-a', expand: false, note: 'Collapsed branch note' },
            children: [
              {
                data: { text: 'Editor', uid: 'r-l2-a1', expand: true },
                children: [
                  { data: { text: 'Keyboard Shortcuts', uid: 'r-l3-a1a' }, children: [] },
                  { data: { text: 'Node Folding', uid: 'r-l3-a1b' }, children: [] },
                ],
              },
            ],
          },
          {
            data: { text: 'Export Formats', uid: 'r-l1-b', expand: true },
            children: [
              {
                data: { text: 'Editable Downloads', uid: 'r-l2-b1', expand: true },
                children: [{ data: { text: 'SMM / XMind / Markdown', uid: 'r-l3-b1a' }, children: [] }],
              },
            ],
          },
        ],
      },
      layout: 'logicalStructure',
      theme: { template: 'classic', config: {} },
    };

    // 1. Guest .smm JSON round-trip preserves 3 levels + collapsed branch (`expand: false`) + notes + config
    localStorage.setItem('SIMPLE_MIND_MAP_DATA', JSON.stringify(guestThreeLevel));
    const smmExported = JSON.stringify(guestThreeLevel);
    const smmImported = JSON.parse(smmExported) as SimpleMindMapSnapshot;
    expect(countMindMapNodes(smmImported.root)).toBe(8);
    expect(smmImported.root.children?.[0]?.data.expand).toBe(false);
    expect(smmImported.root.children?.[0]?.data.note).toBe('Collapsed branch note');
    expect(smmImported.root.children?.[0]?.children?.[0]?.children?.[1]?.data.text).toBe(
      'Node Folding'
    );
    expect(smmImported.theme?.template).toBe('classic');

    // 2. Markdown round-trip preserves 3-level hierarchy without flattening
    const mdExported = transformToMarkdown(guestThreeLevel.root);
    const mdImported = transformMarkdownTo(mdExported) as MindMapTreeNode;
    expect(mdImported.data.text).toBe('Guest Architecture');
    expect(mdImported.children).toHaveLength(2);
    expect(mdImported.children?.[0]?.data.text).toBe('Frontend');
    expect(mdImported.children?.[0]?.children?.[0]?.data.text).toBe('Editor');
    expect(mdImported.children?.[0]?.children?.[0]?.children?.map((c) => c.data.text)).toEqual([
      'Keyboard Shortcuts',
      'Node Folding',
    ]);
    expect(mdImported.children?.[1]?.children?.[0]?.children?.[0]?.data.text).toBe(
      'SMM / XMind / Markdown'
    );

    // 3. XMind round-trip preserves 3-level hierarchy & notes without flattening
    const xmindBlob = await xmind.transformToXmind(guestThreeLevel.root, 'Guest Architecture');
    const xmindImported = (await xmind.parseXmindFile(xmindBlob)) as MindMapTreeNode;
    expect(xmindImported.data.text).toBe('Guest Architecture');
    expect(xmindImported.children).toHaveLength(2);
    expect(xmindImported.children?.[0]?.data.note).toBe('Collapsed branch note');
    expect(xmindImported.children?.[0]?.children?.[0]?.children?.map((c) => c.data.text)).toEqual([
      'Keyboard Shortcuts',
      'Node Folding',
    ]);

    // Zero login wall triggered anywhere in guest creation/export/import flow
    expect(requireSpy).not.toHaveBeenCalled();
  });

  it('supports per-node AI proposal acceptance while preserving existing live node references/edits and leaving canvas untouched on cancel/disconnect', async () => {
    // Live canvas nodes with existing references, concurrent edits, and a folded sibling branch
    const siblingNode: MindMapLiveNodeLike = {
      uid: 'uid-sibling',
      nodeData: {
        data: { text: 'Folded Sibling', uid: 'uid-sibling', expand: false },
        children: [{ data: { text: 'Hidden Child', uid: 'uid-hidden' }, children: [] }],
      },
      getData: (key?: string) => (key === 'uid' ? 'uid-sibling' : 'Folded Sibling'),
    };
    const liveTargetNode: MindMapLiveNodeLike = {
      uid: 'uid-target',
      nodeData: {
        data: { text: 'User Edited Target Title', uid: 'uid-target', expand: true },
        children: [{ data: { text: 'Existing Child', uid: 'uid-existing' }, children: [] }],
      },
      getData: (key?: string) => (key === 'uid' ? 'uid-target' : 'User Edited Target Title'),
    };
    const rootNode: MindMapLiveNodeLike = {
      uid: 'uid-root',
      nodeData: { data: { text: 'Root', uid: 'uid-root' }, children: [] },
      getData: (key?: string) => (key === 'uid' ? 'uid-root' : 'Root'),
    };

    const execCommand = vi.fn((command: string, ...args: unknown[]) => {
      if (command === 'INSERT_MULTI_CHILD_NODE') {
        const appointNodes = args[0] as MindMapLiveNodeLike[];
        const children = args[1] as MindMapTreeNode[];
        for (const node of appointNodes) {
          node.nodeData!.children!.push(...children);
        }
      }
    });
    const mindMap: MindMapInstanceLike = {
      renderer: {
        root: rootNode,
        findNodeByUid: (uid: string) =>
          uid === 'uid-target' ? liveTargetNode : uid === 'uid-sibling' ? siblingNode : rootNode,
      },
      execCommand,
    };

    // 1. Cancel / disconnect mid-stream -> ZERO canvas mutations
    const abortController = new AbortController();
    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: {
        viewKey: 'vk-prop',
        signal: new AbortController().signal,
        client: {
          ai: {
            text: {
              streamTurn: vi.fn(async () => ({
                async *[Symbol.asyncIterator]() {
                  yield {
                    type: 'delta',
                    sequence: '1',
                    traceId: 't-p1',
                    itemIndex: 0,
                    text: '# Target\n- Partial Proposal\n',
                  } as NimiLocalAppTextTurnEvent;
                  abortController.abort();
                },
                cancel: vi.fn(async () => undefined),
              })),
            },
          },
        },
      } as unknown as NimiAppScope,
    }));

    const cancelledStream = await streamMindMapText({
      mode: 'expand',
      prompt: 'Expand',
      targetNodeTitle: 'User Edited Target Title',
      signal: abortController.signal,
    });
    expect(cancelledStream.status).toBe('cancelled');
    expect(execCommand).not.toHaveBeenCalled();
    expect(liveTargetNode.nodeData?.data?.text).toBe('User Edited Target Title');
    expect(liveTargetNode.nodeData?.children).toHaveLength(1);
    expect(siblingNode.nodeData?.data?.expand).toBe(false);

    // 2. Build per-node proposals from parsed AI branch markdown
    const parsedChildren = parseBranchChildrenMarkdown(
      '# Engineering\n- Testing\n  - Unit Tests\n  - E2E Tests\n- Deployment\n  - Canary\n- Ignored Idea',
      'Engineering'
    );
    const proposals = buildProposalNodes(parsedChildren, 'expand');
    expect(proposals).toHaveLength(3);
    expect(flattenProposalNodes(proposals)).toHaveLength(6);

    // Reject one sub-node (`E2E Tests`) before accepting `Testing`
    rejectProposalNode(proposals[0].children[1]);
    expect(proposals[0].children[1].status).toBe('rejected');

    // Accept ONLY `Testing` (per-node) onto live target node
    const acceptedOne = acceptProposalNodeOntoTarget(mindMap, 'uid-target', proposals[0]);
    expect(acceptedOne).toBe(true);
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(execCommand.mock.calls[0]?.[0]).toBe('INSERT_MULTI_CHILD_NODE');
    expect(execCommand.mock.calls[0]?.[1]).toEqual([liveTargetNode]);
    // Only `Testing` with `Unit Tests` (excluding rejected `E2E Tests`) was attached
    expect(liveTargetNode.nodeData?.children).toHaveLength(2);
    expect(liveTargetNode.nodeData?.children?.[1]?.data.text).toBe('Testing');
    expect(liveTargetNode.nodeData?.children?.[1]?.children?.map((c) => c.data.text)).toEqual([
      'Unit Tests',
    ]);
    // Existing node reference, concurrent edit, existing child, and folded sibling state are untouched
    expect(liveTargetNode.nodeData?.data?.text).toBe('User Edited Target Title');
    expect(liveTargetNode.nodeData?.children?.[0]?.data.text).toBe('Existing Child');
    expect(siblingNode.nodeData?.data?.expand).toBe(false);

    // Re-accepting an already-accepted node is a safe no-op
    expect(acceptProposalNodeOntoTarget(mindMap, 'uid-target', proposals[0])).toBe(false);
    expect(execCommand).toHaveBeenCalledTimes(1);

    // Deselect `Ignored Idea` and batch-accept remaining selected proposals (`Deployment` + `Canary`)
    setProposalSelectionRecursive(proposals[2], false);
    expect(countPendingSelectedProposals(proposals)).toBe(2);
    const batchCount = acceptSelectedProposalsOntoTarget(mindMap, 'uid-target', proposals);
    expect(batchCount).toBe(1);
    expect(liveTargetNode.nodeData?.children).toHaveLength(3);
    expect(liveTargetNode.nodeData?.children?.[2]?.data.text).toBe('Deployment');
    expect(liveTargetNode.nodeData?.children?.[2]?.children?.map((c) => c.data.text)).toEqual([
      'Canary',
    ]);

    // Full-map proposal selection respects per-node deselection before replacing canvas
    const fullRoot = parseFullMindMapMarkdown('# Plan\n- Keep Branch\n- Drop Branch')!;
    const fullProposal = buildFullMapProposal(fullRoot);
    setProposalSelectionRecursive(fullProposal.children[1], false);
    const filteredMap = collectSelectedFullMapTree(fullProposal);
    expect(filteredMap?.data.text).toBe('Plan');
    expect(filteredMap?.children?.map((c) => c.data.text)).toEqual(['Keep Branch']);
  });

  it('preserves dirty unsaved local mind-map edits across same-identity transient disconnect, reconnect, library refresh, stale load, and concurrent save', async () => {
    const { storage } = createMockStorage();
    const ac1 = new AbortController();
    const scope1 = {
      viewKey: 'connection-1',
      signal: ac1.signal,
      client: { storage },
    } as unknown as NimiAppScope;

    // 1. Hosted Web: stable snapshot.view.viewKey = 'web-1' while scope.viewKey rotates 'connection-1' -> 'connection-2'
    const shell = createFakeShell(scope1);
    shell.snapshot.view = { viewKey: 'web-1', scope: scope1 };
    attachNimiShell(shell as unknown as NimiShellElement);
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: scope1 }));

    const saved = await saveMapToNimiPc({
      name: 'Roadmap v1',
      snapshot: sampleMindMap('Roadmap v1'),
    });
    expect(saved.status).toBe('saved');
    const mapId = saved.status === 'saved' ? saved.entry.id : '';
    expect(getActiveLibraryMapId()).toBe(mapId);

    // User edits the map locally before disconnect
    updateActiveLibraryMapInMemory(sampleMindMap('Roadmap v2 Unsaved Local Edit'));
    expect(isActiveLibraryMapDirty()).toBe(true);
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Roadmap v2 Unsaved Local Edit');

    // Start a slow remote load right before transient disconnect
    let resolveStaleLoad!: (value: { value: unknown; sizeBytes: number }) => void;
    let markPayloadReadStarted!: () => void;
    const payloadReadStarted = new Promise<void>((resolve) => {
      markPayloadReadStarted = resolve;
    });
    const staleLoadPromise = new Promise<{ value: unknown; sizeBytes: number }>((resolve) => {
      resolveStaleLoad = resolve;
    });
    const originalReadJson = storage.readJson.getMockImplementation()!;
    storage.readJson
      .mockImplementationOnce(originalReadJson)
      .mockImplementationOnce(async () => {
        markPayloadReadStarted();
        return staleLoadPromise;
      });
    const pendingStaleLoad = loadMapFromNimiPc(mapId);
    await payloadReadStarted;

    // Transient disconnect aborts connection-1, retains web-1
    ac1.abort();
    shell.scope = null;
    shell.snapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1', user: { displayName: 'Alice', handle: 'alice' } },
      view: { viewKey: 'web-1', scope: null },
      revoked: false,
    };
    shell.dispatch('nimi:scope-change', {
      scope: null,
      viewKey: 'web-1',
      retained: true,
      reason: 'transient-disconnect',
    });
    shell.dispatch('nimi:disconnected', { manual: false, retained: true });
    shell.dispatch('nimi:state-change', { snapshot: shell.snapshot });

    // User keeps editing offline
    updateActiveLibraryMapInMemory(sampleMindMap('Roadmap v3 Offline Local Edit'));
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Roadmap v3 Offline Local Edit');
    expect(isActiveLibraryMapDirty()).toBe(true);

    // Stale pre-disconnect load resolves late -> MUST fail closed and NEVER overwrite v3!
    resolveStaleLoad({ value: sampleMindMap('Roadmap v1'), sizeBytes: 128 });
    const staleLoadOutcome = await pendingStaleLoad;
    expect(staleLoadOutcome.status).toBe('connection-required');
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Roadmap v3 Offline Local Edit');
    expect(isActiveLibraryMapDirty()).toBe(true);

    // Reconnect on same viewKey 'web-1' with rotating scope.viewKey = 'connection-2'
    const ac2 = new AbortController();
    const scope2 = {
      viewKey: 'connection-2',
      signal: ac2.signal,
      client: { storage },
    } as unknown as NimiAppScope;
    shell.scope = scope2;
    shell.snapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1', user: { displayName: 'Alice', handle: 'alice' } },
      view: { viewKey: 'web-1', scope: scope2 },
      revoked: false,
    };
    shell.dispatch('nimi:scope-change', {
      scope: scope2,
      viewKey: 'web-1',
      retained: true,
      reason: 'connected',
    });
    shell.dispatch('nimi:state-change', { snapshot: shell.snapshot });
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: scope2 }));

    // Reconnect library refreshes (both passive & dialog connectAndListSavedMaps) must NOT overwrite dirty v3
    const passiveRefreshed = await listSavedMapsPassive();
    expect(passiveRefreshed.connected).toBe(true);
    expect(passiveRefreshed.viewKey).toBe('web-1');
    const dialogRefreshed = await connectAndListSavedMaps();
    expect(dialogRefreshed).toMatchObject({ status: 'connected', viewKey: 'web-1' });
    expect(getActiveLibraryMapId()).toBe(mapId);
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Roadmap v3 Offline Local Edit');
    expect(isActiveLibraryMapDirty()).toBe(true);

    // 2. Newer local edits made while saveMapToNimiPc is in-flight are NOT overwritten by older save snapshot
    let resolveInFlightWrite!: () => void;
    let markWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const originalWriteJson = storage.writeJson.getMockImplementation()!;
    storage.writeJson.mockImplementationOnce(
      async (relPath: string, val: unknown) =>
        new Promise((resolve) => {
          resolveInFlightWrite = () => resolve(originalWriteJson(relPath, val));
          markWriteStarted();
        })
    );
    const savePromise = saveMapToNimiPc({
      id: mapId,
      name: 'Roadmap v3',
      snapshot: sampleMindMap('Roadmap v3 Offline Local Edit'),
    });
    await writeStarted;
    updateActiveLibraryMapInMemory(sampleMindMap('Roadmap v4 Concurrent Edit During Save'));
    resolveInFlightWrite();
    const saveOutcome = await savePromise;
    expect(saveOutcome.status).toBe('saved');
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Roadmap v4 Concurrent Edit During Save');
    expect(isActiveLibraryMapDirty()).toBe(true);

    // 3. Desktop (managed-web): same identity ('identity-1') rotating connection-1 -> connection-2 preserves dirty edits,
    //    while switching to a different identity ('identity-2') immediately clears private library state!
    resetNimiLifecycleForTests();
    clearMapLibraryCache();
    const deskAc1 = new AbortController();
    const deskScope1 = {
      viewKey: 'connection-1',
      signal: deskAc1.signal,
      client: { storage },
    } as unknown as NimiAppScope;
    const deskShell = createFakeShell(deskScope1);
    attachNimiShell(deskShell as unknown as NimiShellElement);
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: deskScope1 }));
    await saveMapToNimiPc({ name: 'Desktop Draft', snapshot: sampleMindMap('Desktop Draft v1') });
    const deskMapId = getActiveLibraryMapId();
    updateActiveLibraryMapInMemory(sampleMindMap('Desktop Draft v2 Dirty'));

    // Same identity rotates connection-1 -> null -> connection-2
    deskAc1.abort();
    deskShell.scope = null;
    deskShell.snapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1', user: { displayName: 'Alice', handle: 'alice' } },
      view: null,
      revoked: false,
    };
    deskShell.dispatch('nimi:state-change', { snapshot: deskShell.snapshot });
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Desktop Draft v2 Dirty');

    const deskScope2 = {
      viewKey: 'connection-2',
      signal: new AbortController().signal,
      client: { storage },
    } as unknown as NimiAppScope;
    deskShell.scope = deskScope2;
    deskShell.snapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1', user: { displayName: 'Alice', handle: 'alice' } },
      view: { viewKey: 'connection-2', scope: deskScope2 },
      revoked: false,
    };
    deskShell.dispatch('nimi:scope-change', {
      scope: deskScope2,
      viewKey: 'connection-2',
      retained: false,
      reason: 'connected',
    });
    deskShell.dispatch('nimi:state-change', { snapshot: deskShell.snapshot });
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: deskScope2 }));
    await connectAndListSavedMaps();
    expect(getActiveLibraryMapId()).toBe(deskMapId);
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Desktop Draft v2 Dirty');
    expect(isActiveLibraryMapDirty()).toBe(true);

    // Different identity ('identity-2') MUST clear private library state immediately
    const deskScopeB = {
      viewKey: 'connection-3',
      signal: new AbortController().signal,
      client: { storage },
    } as unknown as NimiAppScope;
    deskShell.scope = deskScopeB;
    deskShell.snapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-2', user: { displayName: 'Bob', handle: 'bob' } },
      view: { viewKey: 'connection-3', scope: deskScopeB },
      revoked: false,
    };
    deskShell.dispatch('nimi:state-change', { snapshot: deskShell.snapshot });
    expect(getActiveLibraryMapId()).toBeNull();
    expect(getActiveLibraryMapData()).toBeNull();
  });

  it('respects late-mount snapshot.revoked === true and fails closed on storage operations while revoked', async () => {
    const { storage } = createMockStorage();
    const revokedShell = createFakeShell(null);
    revokedShell.snapshot = {
      identity: { status: 'signed-out' },
      view: null,
      revoked: true,
    };
    const clearSpy = vi.fn();
    const unsub = onNimiSessionCleared(clearSpy);

    attachNimiShell(revokedShell as unknown as NimiShellElement);
    expect(getNimiSessionState().revoked).toBe(true);
    expect(isNimiSessionRevoked()).toBe(true);
    expect(getPassiveNimiScope()).toBeNull();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(clearSpy).toHaveBeenCalledWith('Nimi session revoked');

    // Duplicate nimi:revoked does not double-fire clear
    revokedShell.dispatch('nimi:revoked', {});
    expect(clearSpy).toHaveBeenCalledTimes(1);

    // Even if a stale scope were returned while revoked, storage operations fail closed without I/O
    const staleScope = {
      viewKey: 'connection-stale',
      signal: new AbortController().signal,
      client: { storage },
    } as unknown as NimiAppScope;
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: staleScope }));
    const listRes = await connectAndListSavedMaps();
    const saveRes = await saveMapToNimiPc({ name: 'Blocked', snapshot: sampleMindMap('Blocked') });
    const loadRes = await loadMapFromNimiPc('any-id');
    const delRes = await deleteMapFromNimiPc('any-id');
    expect(listRes).toEqual({ status: 'connection-required', reason: 'revoked', prompted: false });
    expect(saveRes).toEqual({ status: 'connection-required', reason: 'revoked', prompted: false });
    expect(loadRes).toEqual({ status: 'connection-required', reason: 'revoked', prompted: false });
    expect(delRes).toEqual({ status: 'connection-required', reason: 'revoked', prompted: false });
    expect(storage.readJson).not.toHaveBeenCalled();
    expect(storage.writeJson).not.toHaveBeenCalled();
    unsub();
  });

  it('returns null from resolveStorageViewKey for stale/superseded scopes (revoked: false) and fails closed in map-storage without clearing dirty edits', async () => {
    const activeStore = createMockStorage();
    const staleStore = createMockStorage();
    const activeScope = {
      viewKey: 'connection-active',
      signal: new AbortController().signal,
      client: { storage: activeStore.storage },
    } as unknown as NimiAppScope;
    const staleScope = {
      viewKey: 'connection-stale-ephemeral',
      signal: new AbortController().signal,
      client: { storage: staleStore.storage },
    } as unknown as NimiAppScope;

    const shell = createFakeShell(activeScope);
    shell.snapshot.view = { viewKey: 'web-1', scope: activeScope };
    attachNimiShell(shell as unknown as NimiShellElement);
    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: activeScope }));

    const saved = await saveMapToNimiPc({
      name: 'Active Roadmap',
      snapshot: sampleMindMap('Active Roadmap v1'),
    });
    expect(saved.status).toBe('saved');
    const activeMapId = getActiveLibraryMapId();
    expect(activeMapId).toBeTruthy();

    // Make unsaved dirty edits in memory
    updateActiveLibraryMapInMemory(sampleMindMap('Active Roadmap Dirty Local Edit'));
    expect(isActiveLibraryMapDirty()).toBe(true);
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Active Roadmap Dirty Local Edit');

    // Stale/superseded scope (snapshot.view.scope !== staleScope, revoked: false) MUST fail closed
    expect(isNimiSessionRevoked()).toBe(false);
    expect(resolveStorageViewKey(activeScope)).toBe('web-1');
    expect(resolveStorageViewKey(staleScope)).toBeNull();

    setRequireRuntimeOverride(async () => ({ ok: true as const, scope: staleScope }));
    const listRes = await connectAndListSavedMaps();
    const saveRes = await saveMapToNimiPc({
      id: activeMapId!,
      name: 'Should Not Write',
      snapshot: sampleMindMap('Should Not Write'),
    });
    const loadRes = await loadMapFromNimiPc(activeMapId!);
    const delRes = await deleteMapFromNimiPc(activeMapId!);

    expect(listRes).toEqual({ status: 'connection-required', reason: 'disconnected', prompted: false });
    expect(saveRes).toEqual({ status: 'connection-required', reason: 'disconnected', prompted: false });
    expect(loadRes).toEqual({ status: 'connection-required', reason: 'disconnected', prompted: false });
    expect(delRes).toEqual({ status: 'connection-required', reason: 'disconnected', prompted: false });

    // Zero storage I/O performed on staleScope
    expect(staleStore.storage.readJson).not.toHaveBeenCalled();
    expect(staleStore.storage.writeJson).not.toHaveBeenCalled();
    expect(staleStore.storage.removeJson).not.toHaveBeenCalled();

    // Dirty local edits remain completely intact (not cleared by stale scope rejection)
    expect(getActiveLibraryMapId()).toBe(activeMapId);
    expect(getActiveLibraryMapData()?.root.data.text).toBe('Active Roadmap Dirty Local Edit');
    expect(isActiveLibraryMapDirty()).toBe(true);

    // Detached/null shell also fails closed instead of leaking ephemeral scope.viewKey
    resetNimiLifecycleForTests();
    expect(resolveStorageViewKey(staleScope)).toBeNull();
  });
});
