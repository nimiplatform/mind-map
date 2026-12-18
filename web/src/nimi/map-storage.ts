import type { NimiAppScope, NimiRequireRuntimeReason } from '@nimiplatform/app-shell';
import type { NimiJsonValue } from '@nimiplatform/sdk/contracts';
import {
  getPassiveNimiScope,
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  onNimiSessionCleared,
} from './runtime';
import { stripHtmlToPlainText, type MindMapTreeNode } from './ai-client';

export const MAPS_INDEX_PATH = 'simple-mind-map/v1/maps-index.json';
export const MAPS_JSON_PREFIX = 'simple-mind-map/v1/maps/';
export const MAPS_ASSETS_PREFIX = 'simple-mind-map/v1/map-assets/';
export const MAPS_INDEX_FORMAT = 'simple-mind-map.nimi-library/v1';

/** Keep direct JSON writes comfortably below Runtime's 256 KiB single-doc limit. */
export const INLINE_JSON_LIMIT_BYTES = 200 * 1024;
const ASSET_WRITE_CHUNK_BYTES = 512 * 1024;
const MAX_SAVED_MAPS = 80;

export interface SimpleMindMapSnapshot {
  readonly root: MindMapTreeNode;
  readonly theme?: {
    template?: string;
    config?: Record<string, unknown>;
  };
  readonly layout?: string;
  readonly view?: unknown;
  readonly [key: string]: unknown;
}

export interface SavedMapEntry {
  readonly id: string;
  readonly name: string;
  readonly nodeCount: number;
  readonly savedAt: string;
  readonly sizeBytes: number;
  readonly storageKind: 'json' | 'assets';
  readonly path: string;
  readonly sha256?: string;
}

export interface SavedMapsIndex {
  readonly format: typeof MAPS_INDEX_FORMAT;
  readonly revision: number;
  readonly updatedAt: string;
  readonly entries: readonly SavedMapEntry[];
}

export type RuntimeStorage = NimiAppScope['client']['storage'];

export type ListSavedMapsResult =
  | {
      readonly status: 'connected';
      readonly viewKey: string;
      readonly entries: SavedMapEntry[];
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
    };

export type SaveMapResult =
  | {
      readonly status: 'saved';
      readonly entry: SavedMapEntry;
      readonly entries: SavedMapEntry[];
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
    };

export type LoadMapResult =
  | {
      readonly status: 'loaded';
      readonly entry: SavedMapEntry;
      readonly snapshot: SimpleMindMapSnapshot;
    }
  | {
      readonly status: 'not-found';
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
    };

export type DeleteMapResult =
  | {
      readonly status: 'deleted';
      readonly entries: SavedMapEntry[];
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
    };

interface CachedLibraryState {
  viewKey: string;
  entries: SavedMapEntry[];
  revision: number;
}

let cachedState: CachedLibraryState | null = null;
let activeLibraryMapId: string | null = null;
let activeLibraryMapName: string | null = null;
let activeLibraryMapDirty = false;
let activeLibraryMapData: SimpleMindMapSnapshot | null = null;
const dismissedGuestPromptViewKeys = new Set<string>();
const cacheListeners = new Set<() => void>();

function notifyCacheListeners(): void {
  for (const listener of cacheListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

onNimiSessionCleared(() => {
  cachedState = null;
  activeLibraryMapId = null;
  activeLibraryMapName = null;
  activeLibraryMapDirty = false;
  activeLibraryMapData = null;
  dismissedGuestPromptViewKeys.clear();
  notifyCacheListeners();
});

export function subscribeMapLibraryCache(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

export function clearMapLibraryCache(): void {
  cachedState = null;
  activeLibraryMapId = null;
  activeLibraryMapName = null;
  activeLibraryMapDirty = false;
  activeLibraryMapData = null;
  dismissedGuestPromptViewKeys.clear();
  notifyCacheListeners();
}

export function getCachedSavedMaps(): readonly SavedMapEntry[] {
  return cachedState?.entries ?? [];
}

export function getActiveLibraryMapId(): string | null {
  return activeLibraryMapId;
}

export function getActiveLibraryMapName(): string | null {
  return activeLibraryMapName;
}

export function isActiveLibraryMapDirty(): boolean {
  return activeLibraryMapDirty;
}

export function getActiveLibraryMapData(): SimpleMindMapSnapshot | null {
  return activeLibraryMapData;
}

export function updateActiveLibraryMapInMemory(patch: Partial<SimpleMindMapSnapshot>): void {
  if (activeLibraryMapId === null) {
    return;
  }
  activeLibraryMapData = {
    ...(activeLibraryMapData ?? ({ root: { data: { text: '' }, children: [] } } as SimpleMindMapSnapshot)),
    ...patch,
  };
  activeLibraryMapDirty = true;
  notifyCacheListeners();
}

export function setActiveLibraryMap(
  id: string | null,
  name: string | null = null,
  data: SimpleMindMapSnapshot | null = null
): void {
  activeLibraryMapId = id;
  activeLibraryMapName = id ? name : null;
  activeLibraryMapData = id ? data : null;
  activeLibraryMapDirty = false;
  notifyCacheListeners();
}

export function isGuestMapPromptDismissed(viewKey: string | null): boolean {
  return Boolean(viewKey && dismissedGuestPromptViewKeys.has(viewKey));
}

export function dismissGuestMapPrompt(viewKey: string | null): void {
  if (viewKey) {
    dismissedGuestPromptViewKeys.add(viewKey);
    notifyCacheListeners();
  }
}

export function countMindMapNodes(root: MindMapTreeNode | null | undefined): number {
  if (!root || typeof root !== 'object') {
    return 0;
  }
  let count = 1;
  if (Array.isArray(root.children)) {
    for (const child of root.children) {
      count += countMindMapNodes(child);
    }
  }
  return count;
}

export function inferMapTitle(snapshot: SimpleMindMapSnapshot | null | undefined): string {
  const rootText = stripHtmlToPlainText(snapshot?.root?.data?.text);
  return rootText ? rootText.slice(0, 64) : 'Untitled Mind Map';
}

export function isValidMindMapSnapshot(value: unknown): value is SimpleMindMapSnapshot {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<SimpleMindMapSnapshot>;
  return Boolean(
    candidate.root &&
      typeof candidate.root === 'object' &&
      candidate.root.data &&
      typeof candidate.root.data === 'object'
  );
}

/**
 * Checks whether a local guest draft contains user content beyond a blank root node.
 */
export function hasNonEmptyGuestDraft(rawStoredJson: string | null): boolean {
  if (!rawStoredJson || !rawStoredJson.trim()) {
    return false;
  }
  try {
    const parsed = JSON.parse(rawStoredJson) as unknown;
    if (!isValidMindMapSnapshot(parsed)) {
      return false;
    }
    return countMindMapNodes(parsed.root) >= 1 && Boolean(stripHtmlToPlainText(parsed.root.data.text));
  } catch {
    return false;
  }
}

export async function computePrefixedSha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `sha256:${hex}`;
}

function asChunkedStream(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      if (bytes.byteLength === 0) {
        return;
      }
      for (let offset = 0; offset < bytes.byteLength; offset += ASSET_WRITE_CHUNK_BYTES) {
        yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + ASSET_WRITE_CHUNK_BYTES));
      }
    },
  };
}

/**
 * Recognizes Nimi Runtime `BridgeError` (`code: 'not-found'`, `message: 'not-found'`, no `.status`)
 * as well as standard 404 / ENOENT / NOT_FOUND shapes.
 */
export function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const record = error as {
    code?: unknown;
    reasonCode?: unknown;
    status?: unknown;
    message?: unknown;
  };
  const combined =
    `${String(record.code ?? '')} ${String(record.reasonCode ?? '')} ${String(record.message ?? '')}`.toLowerCase();
  return (
    record.status === 404 ||
    combined.includes('not-found') ||
    combined.includes('not_found') ||
    combined.includes('not found') ||
    combined.includes('enoent') ||
    combined.includes('missing')
  );
}

async function readAssetBytes(
  assets: RuntimeStorage['assets'],
  relativePath: string
): Promise<Uint8Array> {
  const result = await assets.read({ relativePath });
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of result.body) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function sanitizeSlug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return cleaned || 'map';
}

function createMapId(name: string): string {
  const slug = sanitizeSlug(name);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `${slug}-${rand}`;
}

export function buildMindMapSnapshot(fullData: SimpleMindMapSnapshot): SimpleMindMapSnapshot {
  const cloned = JSON.parse(JSON.stringify(fullData)) as SimpleMindMapSnapshot;
  if (!isValidMindMapSnapshot(cloned)) {
    throw new Error('Invalid Simple Mind Map data: missing root node.');
  }
  return cloned;
}

function parseMapsIndex(value: unknown): SavedMapsIndex | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Partial<SavedMapsIndex>;
  if (record.format !== MAPS_INDEX_FORMAT || !Array.isArray(record.entries)) {
    return null;
  }
  return {
    format: MAPS_INDEX_FORMAT,
    revision: typeof record.revision === 'number' ? record.revision : 0,
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    entries: record.entries,
  };
}

async function readIndex(
  storage: Pick<RuntimeStorage, 'readJson'>
): Promise<SavedMapsIndex | null> {
  try {
    const doc = await storage.readJson(MAPS_INDEX_PATH);
    return parseMapsIndex(doc.value);
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

async function writeIndex(
  storage: Pick<RuntimeStorage, 'writeJson'>,
  entries: SavedMapEntry[],
  previousRevision: number
): Promise<SavedMapsIndex> {
  const nextIndex: SavedMapsIndex = {
    format: MAPS_INDEX_FORMAT,
    revision: previousRevision + 1,
    updatedAt: new Date().toISOString(),
    entries: entries.slice(0, MAX_SAVED_MAPS),
  };
  await storage.writeJson(MAPS_INDEX_PATH, nextIndex as unknown as NimiJsonValue);
  return nextIndex;
}

/**
 * Passive listing: reads saved maps ONLY if already connected.
 * Never opens Nimi Center or prompts for sign-in.
 */
export async function listSavedMapsPassive(): Promise<{
  connected: boolean;
  viewKey: string | null;
  entries: SavedMapEntry[];
}> {
  const scope = getPassiveNimiScope();
  if (!scope) {
    cachedState = null;
    return { connected: false, viewKey: null, entries: [] };
  }
  const index = await readIndex(scope.client.storage);
  const entries = [...(index?.entries ?? [])].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  cachedState = {
    viewKey: scope.viewKey,
    entries,
    revision: index?.revision ?? 0,
  };
  notifyCacheListeners();
  return { connected: true, viewKey: scope.viewKey, entries };
}

/** Explicit user-initiated connect & list for the Nimi PC Mind Map Library dialog. */
export async function connectAndListSavedMaps(): Promise<ListSavedMapsResult> {
  const guard = await guardNimiRuntime({
    feature: 'Nimi PC Mind Map Library',
    action: 'storage',
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return {
        status: 'connection-required',
        reason: guard.reason,
        prompted: guard.prompted,
      };
    }
    throw new Error('Nimi PC Mind Map Library unavailable.');
  }

  const index = await readIndex(guard.scope.client.storage);
  const entries = [...(index?.entries ?? [])].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  cachedState = {
    viewKey: guard.scope.viewKey,
    entries,
    revision: index?.revision ?? 0,
  };
  notifyCacheListeners();
  return {
    status: 'connected',
    viewKey: guard.scope.viewKey,
    entries,
  };
}

/**
 * Writes small `.smm` maps (<= 200 KiB) directly to JSON storage, and spills larger maps
 * (> 200 KiB, such as maps with embedded images) to `storage.assets` with SHA-256 verification.
 */
export async function writeMapPayload(
  storage: Pick<RuntimeStorage, 'writeJson' | 'assets'>,
  id: string,
  snapshot: SimpleMindMapSnapshot
): Promise<{
  readonly storageKind: 'json' | 'assets';
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256?: string;
}> {
  const serialized = JSON.stringify(snapshot);
  const bytes = new TextEncoder().encode(serialized);

  if (bytes.byteLength <= INLINE_JSON_LIMIT_BYTES) {
    const jsonPath = `${MAPS_JSON_PREFIX}${id}.json`;
    await storage.writeJson(jsonPath, snapshot as unknown as NimiJsonValue);
    return {
      storageKind: 'json',
      path: jsonPath,
      sizeBytes: bytes.byteLength,
    };
  }

  const sha256 = await computePrefixedSha256(bytes);
  const shortHash = sha256.slice('sha256:'.length, 'sha256:'.length + 12);
  const assetPath = `${MAPS_ASSETS_PREFIX}${id}-${shortHash}.smm.json`;
  const written = await storage.assets.write({
    relativePath: assetPath,
    body: bytes.byteLength > ASSET_WRITE_CHUNK_BYTES ? asChunkedStream(bytes) : bytes,
    mediaType: 'application/json',
    overwrite: true,
  });

  if (written.sha256 !== sha256 || written.sizeBytes !== bytes.byteLength) {
    throw new Error(
      `Nimi PC mind-map asset verification failed: expected ${sha256} (${bytes.byteLength} B), got ${written.sha256} (${written.sizeBytes} B).`
    );
  }

  return {
    storageKind: 'assets',
    path: assetPath,
    sizeBytes: bytes.byteLength,
    sha256,
  };
}

export async function readMapPayload(
  storage: Pick<RuntimeStorage, 'readJson' | 'assets'>,
  entry: SavedMapEntry
): Promise<SimpleMindMapSnapshot> {
  if (entry.storageKind === 'json') {
    const doc = await storage.readJson(entry.path);
    if (!isValidMindMapSnapshot(doc.value)) {
      throw new Error(`Saved mind map "${entry.name}" has an invalid payload.`);
    }
    return doc.value;
  }

  const bytes = await readAssetBytes(storage.assets, entry.path);
  if (entry.sha256) {
    const actualSha = await computePrefixedSha256(bytes);
    if (actualSha !== entry.sha256) {
      throw new Error(
        `Saved mind map "${entry.name}" integrity check failed: expected ${entry.sha256}, got ${actualSha}.`
      );
    }
  }
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (!isValidMindMapSnapshot(parsed)) {
    throw new Error(`Saved mind map "${entry.name}" asset payload is invalid.`);
  }
  return parsed;
}

export async function saveMapToNimiPc(input: {
  readonly id?: string;
  readonly name: string;
  readonly snapshot: SimpleMindMapSnapshot;
}): Promise<SaveMapResult> {
  const guard = await guardNimiRuntime({
    feature: 'Save Mind Map to Nimi PC',
    action: 'storage',
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return {
        status: 'connection-required',
        reason: guard.reason,
        prompted: guard.prompted,
      };
    }
    throw new Error('Unable to save mind map to Nimi PC.');
  }

  const scope = guard.scope;
  if (scope.signal.aborted) {
    return { status: 'connection-required', reason: 'disconnected', prompted: false };
  }

  const storage = scope.client.storage;
  const cleanSnapshot = buildMindMapSnapshot(input.snapshot);
  const trimmedName = input.name.trim() || inferMapTitle(cleanSnapshot);
  const id = input.id?.trim() || createMapId(trimmedName);

  const written = await writeMapPayload(storage, id, cleanSnapshot);
  const currentIndex = await readIndex(storage);
  const prevEntries = currentIndex?.entries ?? [];
  const previousEntry = prevEntries.find((item) => item.id === id);

  const nextEntry: SavedMapEntry = {
    id,
    name: trimmedName,
    nodeCount: countMindMapNodes(cleanSnapshot.root),
    savedAt: new Date().toISOString(),
    sizeBytes: written.sizeBytes,
    storageKind: written.storageKind,
    path: written.path,
    ...(written.sha256 ? { sha256: written.sha256 } : {}),
  };

  const mergedEntries = [nextEntry, ...prevEntries.filter((item) => item.id !== id)];
  const nextIndex = await writeIndex(storage, mergedEntries, currentIndex?.revision ?? 0);

  if (previousEntry && previousEntry.path !== nextEntry.path) {
    if (previousEntry.storageKind === 'assets') {
      void storage.assets.remove(previousEntry.path).catch(() => undefined);
    } else {
      void storage.removeJson(previousEntry.path).catch(() => undefined);
    }
  }

  cachedState = {
    viewKey: scope.viewKey,
    entries: [...nextIndex.entries],
    revision: nextIndex.revision,
  };
  activeLibraryMapId = nextEntry.id;
  activeLibraryMapName = nextEntry.name;
  activeLibraryMapData = cleanSnapshot;
  activeLibraryMapDirty = false;
  dismissedGuestPromptViewKeys.add(scope.viewKey);
  notifyCacheListeners();

  return {
    status: 'saved',
    entry: nextEntry,
    entries: [...nextIndex.entries],
  };
}

export async function loadMapFromNimiPc(entryId: string): Promise<LoadMapResult> {
  const guard = await guardNimiRuntime({
    feature: 'Load Mind Map from Nimi PC',
    action: 'storage',
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return {
        status: 'connection-required',
        reason: guard.reason,
        prompted: guard.prompted,
      };
    }
    throw new Error('Unable to load mind map from Nimi PC.');
  }

  const storage = guard.scope.client.storage;
  const index = await readIndex(storage);
  const entry = index?.entries.find((item) => item.id === entryId);
  if (!entry) {
    return { status: 'not-found' };
  }

  const snapshot = await readMapPayload(storage, entry);
  activeLibraryMapId = entry.id;
  activeLibraryMapName = entry.name;
  activeLibraryMapData = snapshot;
  activeLibraryMapDirty = false;
  notifyCacheListeners();
  return { status: 'loaded', entry, snapshot };
}

export async function deleteMapFromNimiPc(entryId: string): Promise<DeleteMapResult> {
  const guard = await guardNimiRuntime({
    feature: 'Delete Nimi PC Mind Map',
    action: 'storage',
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return {
        status: 'connection-required',
        reason: guard.reason,
        prompted: guard.prompted,
      };
    }
    throw new Error('Unable to delete mind map from Nimi PC.');
  }

  const storage = guard.scope.client.storage;
  const currentIndex = await readIndex(storage);
  const prevEntries = currentIndex?.entries ?? [];
  const target = prevEntries.find((item) => item.id === entryId);
  const remaining = prevEntries.filter((item) => item.id !== entryId);
  const nextIndex = await writeIndex(storage, remaining, currentIndex?.revision ?? 0);

  if (target) {
    if (target.storageKind === 'assets') {
      void storage.assets.remove(target.path).catch(() => undefined);
    } else {
      void storage.removeJson(target.path).catch(() => undefined);
    }
  }

  if (activeLibraryMapId === entryId) {
    activeLibraryMapId = null;
    activeLibraryMapName = null;
    activeLibraryMapData = null;
    activeLibraryMapDirty = false;
  }

  cachedState = {
    viewKey: guard.scope.viewKey,
    entries: [...nextIndex.entries],
    revision: nextIndex.revision,
  };
  notifyCacheListeners();

  return {
    status: 'deleted',
    entries: [...nextIndex.entries],
  };
}
