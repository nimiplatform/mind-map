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
  initNimiLifecycle,
  isNimiSlotConfigured,
  registerActiveNimiOperation,
  resetNimiLifecycleForTests,
  setRequireRuntimeOverride,
  shouldClearPrivateCachesOnScopeLoss,
} from './runtime';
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
    snapshot: initialScope
      ? {
          identity: {
            status: 'signed-in',
            user: { displayName: 'Alice', handle: 'alice' },
          },
          pendingRevocation: false,
        }
      : { identity: { status: 'signed-out' }, pendingRevocation: false },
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
    setRequireRuntimeOverride(async () => ({
      ok: true as const,
      scope: {
        viewKey: 'vk-storage',
        signal: new AbortController().signal,
        client: { storage },
      } as unknown as NimiAppScope,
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
});
