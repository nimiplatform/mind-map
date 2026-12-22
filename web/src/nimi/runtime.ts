import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeBlockedResult,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeReason,
  type NimiRequireRuntimeResult,
  type NimiScopeChangeReason,
  type NimiShellElement,
} from '@nimiplatform/app-shell';

export { isNimiConnectionRequiredResult, isNimiSlotReady, NIMI_CONNECTION_REQUIRED_REASON_CODE };

export const MAIN_SLOT_ID = 'main';
export const ILLUSTRATION_SLOT_ID = 'illustration';

export type RequireRuntimeFn = (
  options?: NimiRequireRuntimeOptions
) => Promise<NimiRequireRuntimeResult>;

export interface NimiSlotModelSummary {
  readonly modelName: string;
  readonly source: string;
  readonly ready: boolean;
}

export interface NimiSessionState {
  readonly nimiMode: boolean;
  readonly connected: boolean;
  readonly revoked: boolean;
  readonly viewKey: string | null;
  readonly accountLabel: string | null;
  readonly slotModels: Readonly<Record<string, NimiSlotModelSummary>>;
}

type SessionListener = (state: NimiSessionState) => void;
type ClearListener = (reason: string) => void;

const sessionListeners = new Set<SessionListener>();
const clearListeners = new Set<ClearListener>();
const activeOperations = new Set<(reason: string) => void>();

let customRequireRuntime: RequireRuntimeFn | null = null;
let initialized = false;
let attachedShell: NimiShellElement | null = null;
let activeScope: NimiAppScope | null = null;
let activeViewKey: string | null = null;
let activeIdentityKey: string | null = null;
let sessionRevoked = false;
let sessionGeneration = 0;

let sessionState: NimiSessionState = {
  nimiMode: false,
  connected: false,
  revoked: false,
  viewKey: null,
  accountLabel: null,
  slotModels: {},
};

export function isNimiRuntimeBuild(): boolean {
  if (
    typeof globalThis !== 'undefined' &&
    (globalThis as { __NIMI_APP_SHELL_BOOTSTRAP__?: unknown }).__NIMI_APP_SHELL_BOOTSTRAP__
  ) {
    return true;
  }
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    if (document.querySelector('nimi-shell') !== null) {
      return true;
    }
  }
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  return env?.VITE_NIMI_MODE === '1';
}

export class NimiConnectionRequiredError extends Error {
  readonly code = NIMI_CONNECTION_REQUIRED_REASON_CODE;
  readonly reason: NimiRequireRuntimeReason;
  readonly prompted: boolean;
  readonly slotId?: string;
  readonly feature?: string;

  constructor(result: NimiRequireRuntimeBlockedResult, feature?: string) {
    super(formatConnectionRequiredReason(result.reason, feature, result.slotId));
    this.name = 'NimiConnectionRequiredError';
    this.reason = result.reason;
    this.prompted = result.prompted;
    if (result.slotId !== undefined) {
      this.slotId = result.slotId;
    }
    if (feature !== undefined) {
      this.feature = feature;
    }
  }
}

export function isNimiConnectionRequiredError(
  error: unknown
): error is NimiConnectionRequiredError {
  if (error instanceof NimiConnectionRequiredError) {
    return true;
  }
  if (!error || typeof error !== 'object') {
    return false;
  }
  return (error as { code?: unknown }).code === NIMI_CONNECTION_REQUIRED_REASON_CODE;
}

export function formatConnectionRequiredReason(
  reason: NimiRequireRuntimeReason,
  feature?: string,
  slotId?: string,
  zh = false
): string {
  if (reason === 'slot-unconfigured' || reason === 'slot-blocked') {
    const slot = slotId ?? MAIN_SLOT_ID;
    return zh
      ? `请先在 Nimi Center 中为「${slot}」槽位配置可用模型，再使用${feature ?? '此 AI 功能'}。`
      : `Configure an available model for the "${slot}" slot in Nimi Center before using ${feature ?? 'this AI action'}.`;
  }
  if (reason === 'revoked') {
    return zh
      ? '你的 Nimi PC 授权已撤销或暂停，请在 Nimi Center 重新连接后继续。'
      : 'Your Nimi PC authorization was revoked or paused. Reconnect in Nimi Center to continue.';
  }
  return zh
    ? `请在 Nimi Center 中登录并连接你的 Nimi PC 以使用${feature ?? '此功能'}。`
    : `Sign in and connect your Nimi PC in Nimi Center to use ${feature ?? 'this feature'}.`;
}

/** Test seam to inject a mock `requireNimiRuntime` without touching DOM globals. */
export function setRequireRuntimeOverride(fn: RequireRuntimeFn | null): void {
  customRequireRuntime = fn;
}

export async function guardNimiRuntime(
  options: NimiRequireRuntimeOptions
): Promise<NimiRequireRuntimeResult> {
  const fn = customRequireRuntime ?? requireNimiRuntime;
  return fn(options);
}

/** Register an abort/cancel hook for an in-flight AI or storage operation. */
export function registerActiveNimiOperation(abortFn: (reason: string) => void): () => void {
  activeOperations.add(abortFn);
  return () => {
    activeOperations.delete(abortFn);
  };
}

export function getActiveNimiOperationCount(): number {
  return activeOperations.size;
}

export function abortAllActiveNimiOperations(reason: string): void {
  const ops = [...activeOperations];
  activeOperations.clear();
  for (const abortFn of ops) {
    try {
      abortFn(reason);
    } catch {
      // Best-effort abort during teardown or revocation.
    }
  }
}

export function onNimiSessionCleared(listener: ClearListener): () => void {
  clearListeners.add(listener);
  return () => {
    clearListeners.delete(listener);
  };
}

export function subscribeNimiSession(listener: SessionListener): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getNimiSessionState(): NimiSessionState {
  return sessionState;
}

export function getNimiSessionGeneration(): number {
  return sessionGeneration;
}

export function isNimiSessionRevoked(): boolean {
  const shell = attachedShell ?? (typeof document !== 'undefined' ? getNimiShell() : null);
  return sessionRevoked || Boolean(shell?.snapshot?.revoked);
}

/**
 * Returns the active passive scope if connected and non-aborted.
 * Never prompts or opens Nimi Center.
 */
export function getPassiveNimiScope(): NimiAppScope | null {
  const shell = attachedShell ?? (typeof document !== 'undefined' ? getNimiShell() : null);
  if (sessionRevoked || shell?.snapshot?.revoked) {
    return null;
  }
  if (activeScope && !activeScope.signal.aborted) {
    return activeScope;
  }
  const scope = shell?.snapshot?.view?.scope ?? null;
  if (scope && !scope.signal.aborted) {
    return scope;
  }
  return null;
}

function emitState(next: NimiSessionState): void {
  sessionState = next;
  for (const listener of sessionListeners) {
    try {
      listener(sessionState);
    } catch {
      // Ignore subscriber errors.
    }
  }
}

function notifyCleared(reason: string): void {
  sessionGeneration += 1;
  abortAllActiveNimiOperations(reason);
  for (const listener of clearListeners) {
    try {
      listener(reason);
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function readSlotModels(
  shell: NimiShellElement | null
): Record<string, NimiSlotModelSummary> {
  if (!shell || typeof shell.getSlotState !== 'function') {
    return {};
  }
  const result: Record<string, NimiSlotModelSummary> = {};
  for (const slotId of [MAIN_SLOT_ID, ILLUSTRATION_SLOT_ID] as const) {
    const state = shell.getSlotState(slotId);
    if (state) {
      result[slotId] = {
        modelName: state.modelName,
        source: state.source,
        ready: isNimiSlotReady(state),
      };
    }
  }
  return result;
}

/**
 * Checks declared AI slot readiness through the official v2 App Shell helper
 * (`isNimiSlotReady`) without hand-rolled posture string checks.
 */
export function isNimiSlotConfigured(slotId: string): boolean {
  const shell = attachedShell ?? (typeof document !== 'undefined' ? getNimiShell() : null);
  if (!shell || typeof shell.getSlotState !== 'function') {
    return false;
  }
  return isNimiSlotReady(shell.getSlotState(slotId));
}

/**
 * Distinguishes explicit sign-out/revocation/non-retained disconnect from transient
 * disconnects on `nimi:scope-change` (`scope: null`). Transient disconnects must ONLY
 * abort in-flight operations and NEVER wipe active workspace state or local drafts.
 */
export function shouldClearPrivateCachesOnScopeLoss(
  detail:
    | {
        readonly retained?: boolean;
        readonly reason?: NimiScopeChangeReason | string;
      }
    | null
    | undefined
): boolean {
  const retained = detail?.retained;
  const reason = detail?.reason;
  if (reason === 'signed-out' || reason === 'revoked') {
    return true;
  }
  if (retained === true || reason === 'transient-disconnect') {
    return false;
  }
  return retained === false || reason === 'manual-disconnect' || reason === 'session-changed';
}

function resolveAccountLabel(snapshot: NimiAppSessionSnapshot | undefined): string | null {
  if (!snapshot) {
    return null;
  }
  if (snapshot.identity.status === 'signed-in') {
    return snapshot.identity.user?.displayName ?? snapshot.identity.user?.handle ?? 'Nimi PC';
  }
  return null;
}

function isSameIdentityConnectionRotation(
  prevIdentityKey: string | null,
  nextIdentityKey: string | null,
  prevViewKey: string | null,
  nextViewKey: string | null
): boolean {
  return (
    prevIdentityKey !== null &&
    nextIdentityKey !== null &&
    prevIdentityKey === nextIdentityKey &&
    prevViewKey !== null &&
    nextViewKey !== null &&
    prevViewKey !== nextViewKey &&
    prevViewKey.startsWith('connection-') &&
    nextViewKey.startsWith('connection-')
  );
}

export function resolveStorageViewKey(scope: NimiAppScope): string | null {
  const shell = attachedShell ?? (typeof document !== 'undefined' ? getNimiShell() : null);
  const snapshot = shell?.snapshot;
  if (sessionRevoked || snapshot?.revoked || scope.signal.aborted) {
    return null;
  }
  const view = snapshot?.view;
  if (view?.scope === scope) {
    if (
      activeScope === scope &&
      activeViewKey !== null &&
      view.viewKey.startsWith('connection-') &&
      activeViewKey.startsWith('connection-')
    ) {
      return activeViewKey;
    }
    return view.viewKey || null;
  }
  if (!snapshot && activeScope === scope && activeViewKey !== null) {
    return activeViewKey;
  }
  return null;
}

function syncFromShell(shell: NimiShellElement, snapshot = shell.snapshot): void {
  const identityKey = snapshot.identity.status === 'signed-in' ? snapshot.identity.viewKey : null;
  const explicitlySignedOut =
    snapshot.runtime?.status === 'disconnected' && snapshot.runtime.reason === 'signed-out';
  const manualDisconnect =
    snapshot.runtime?.status === 'disconnected' && snapshot.runtime.reason === 'manual-disconnect';
  const signedOut = explicitlySignedOut || snapshot.identity.status === 'signed-out';
  const nextViewKey = snapshot.view?.viewKey ?? null;
  const scope = snapshot.view?.scope;

  if (snapshot.revoked || signedOut || manualDisconnect) {
    const wasRevoked = sessionRevoked;
    sessionRevoked = Boolean(snapshot.revoked);
    const shouldClear = snapshot.revoked
      ? !wasRevoked || activeViewKey !== null || activeIdentityKey !== null || activeScope !== null
      : explicitlySignedOut || manualDisconnect || activeViewKey !== null || activeIdentityKey !== null;
    if (shouldClear) {
      notifyCleared(
        snapshot.revoked
          ? 'Nimi session revoked'
          : manualDisconnect
            ? 'Nimi session disconnected'
            : 'Nimi session signed out'
      );
    }
    activeIdentityKey = null;
    activeViewKey = null;
    activeScope = null;
  } else {
    sessionRevoked = false;
    const rotatingConnection = isSameIdentityConnectionRotation(
      activeIdentityKey,
      identityKey,
      activeViewKey,
      nextViewKey
    );
    const switched =
      (activeIdentityKey !== null && identityKey !== null && activeIdentityKey !== identityKey) ||
      (!rotatingConnection &&
        activeViewKey !== null &&
        nextViewKey !== null &&
        activeViewKey !== nextViewKey);
    if (switched) {
      notifyCleared('Nimi account switched');
    } else if (activeScope && (!scope || scope.signal.aborted)) {
      abortAllActiveNimiOperations('Nimi session transiently disconnected');
    }
    activeIdentityKey = identityKey ?? activeIdentityKey;
    activeScope = scope && !scope.signal.aborted ? scope : null;
    activeViewKey = switched
      ? nextViewKey
      : rotatingConnection
        ? activeViewKey
        : (nextViewKey ?? activeViewKey);
  }
  emitState({
    nimiMode: isNimiRuntimeBuild(),
    connected: Boolean(activeScope),
    revoked: sessionRevoked,
    viewKey: activeViewKey,
    accountLabel: activeViewKey ? (resolveAccountLabel(snapshot) ?? 'Nimi PC') : null,
    slotModels: readSlotModels(shell),
  });
}

export function attachNimiShell(shell: NimiShellElement): void {
  if (attachedShell === shell) {
    return;
  }
  attachedShell = shell;
  if (shell.snapshot) syncFromShell(shell);

  shell.addEventListener('nimi:ready', () => {
    syncFromShell(shell);
  });

  shell.addEventListener('nimi:slot-change', () => {
    emitState({ ...sessionState, slotModels: readSlotModels(shell) });
  });

  shell.addEventListener('nimi:scope-change', (event) => {
    const detail = event.detail ?? ({} as Partial<typeof event.detail>);
    const nextScope = detail.scope ?? null;
    const prevViewKey = activeViewKey;

    if (detail.reason === 'revoked' || shell.snapshot?.revoked) {
      const wasRevoked = sessionRevoked;
      const hadSession = activeScope !== null || activeViewKey !== null || activeIdentityKey !== null;
      sessionRevoked = true;
      activeScope = null;
      activeViewKey = null;
      activeIdentityKey = null;
      if (!wasRevoked || hadSession) {
        notifyCleared('Nimi session revoked');
      }
      emitState({
        nimiMode: isNimiRuntimeBuild(),
        connected: false,
        revoked: true,
        viewKey: null,
        accountLabel: null,
        slotModels: readSlotModels(shell),
      });
      return;
    }

    sessionRevoked = false;
    if (!nextScope || nextScope.signal.aborted) {
      activeScope = null;
      if (shouldClearPrivateCachesOnScopeLoss(detail)) {
        activeViewKey = null;
        activeIdentityKey = null;
        const clearReason =
          detail.reason === 'signed-out'
            ? 'Nimi session signed out'
            : detail.reason === 'session-changed'
              ? 'Nimi account session changed'
              : 'Nimi session disconnected';
        notifyCleared(clearReason);
      } else {
        // Transient disconnect: ONLY abort in-flight AI operations; preserve active canvas & state.
        activeViewKey = detail.viewKey ?? prevViewKey;
        abortAllActiveNimiOperations('Nimi session transiently disconnected');
      }
      emitState({
        nimiMode: isNimiRuntimeBuild(),
        connected: false,
        revoked: false,
        viewKey: activeViewKey,
        accountLabel: activeViewKey ? sessionState.accountLabel : null,
        slotModels: readSlotModels(shell),
      });
      return;
    }
    const rawViewKey = detail.viewKey ?? resolveStorageViewKey(nextScope);
    const identity = shell.snapshot?.identity;
    const identityKey = identity?.status === 'signed-in' ? identity.viewKey : null;
    const rotatingConnection = isSameIdentityConnectionRotation(
      activeIdentityKey,
      identityKey,
      prevViewKey,
      rawViewKey
    );
    if (
      (!rotatingConnection && prevViewKey !== null && rawViewKey !== null && prevViewKey !== rawViewKey) ||
      (activeIdentityKey !== null && identityKey !== null && activeIdentityKey !== identityKey)
    ) {
      notifyCleared('Nimi account switched');
    }
    const nextViewKey = rotatingConnection ? prevViewKey : rawViewKey;
    activeIdentityKey = identityKey ?? activeIdentityKey;
    activeScope = nextScope;
    activeViewKey = nextViewKey;
    emitState({
      nimiMode: isNimiRuntimeBuild(),
      connected: true,
      revoked: false,
      viewKey: nextViewKey,
      accountLabel: resolveAccountLabel(shell.snapshot) ?? 'Nimi PC',
      slotModels: readSlotModels(shell),
    });
  });

  shell.addEventListener('nimi:revoked', () => {
    const wasRevoked = sessionRevoked;
    const hadSession = activeScope !== null || activeViewKey !== null || activeIdentityKey !== null;
    sessionRevoked = true;
    activeScope = null;
    activeViewKey = null;
    activeIdentityKey = null;
    if (!wasRevoked || hadSession) {
      notifyCleared('Nimi session revoked');
    }
    emitState({
      nimiMode: isNimiRuntimeBuild(),
      connected: false,
      revoked: true,
      viewKey: null,
      accountLabel: null,
      slotModels: readSlotModels(shell),
    });
  });

  shell.addEventListener('nimi:state-change', (event) => {
    syncFromShell(shell, event.detail.snapshot);
  });

  shell.addEventListener('nimi:disconnected', (event) => {
    const hadSession = activeScope !== null || activeViewKey !== null || activeIdentityKey !== null;
    activeScope = null;
    if (event.detail?.retained === false) {
      activeViewKey = null;
      activeIdentityKey = null;
      if (hadSession) {
        notifyCleared('Nimi PC disconnected');
      }
    } else {
      abortAllActiveNimiOperations('Nimi PC disconnected');
    }
    emitState({
      nimiMode: isNimiRuntimeBuild(),
      connected: false,
      revoked: sessionRevoked,
      viewKey: activeViewKey,
      accountLabel: activeViewKey ? sessionState.accountLabel : null,
      slotModels: readSlotModels(shell),
    });
  });
}

/**
 * Passive startup hook: attaches to `<nimi-shell>` when present without ever
 * triggering sign-in, opening Nimi Center, or delaying initial mind-map render.
 */
export function initNimiLifecycle(): void {
  if (initialized) {
    return;
  }
  initialized = true;
  const nimiMode = isNimiRuntimeBuild();
  emitState({ ...sessionState, nimiMode });
  if (!nimiMode || typeof document === 'undefined') {
    return;
  }

  const existing = getNimiShell();
  if (existing) {
    attachNimiShell(existing);
    return;
  }

  void waitForNimiShell({ timeoutMs: 15_000 })
    .then((shell) => attachNimiShell(shell))
    .catch(() => {
      // Guest-preview remains fully usable even if shell element is absent.
    });
}

/** Reset internal singleton state between isolated unit tests. */
export function resetNimiLifecycleForTests(): void {
  abortAllActiveNimiOperations('test-reset');
  initialized = false;
  attachedShell = null;
  activeScope = null;
  activeViewKey = null;
  activeIdentityKey = null;
  sessionRevoked = false;
  sessionGeneration = 0;
  customRequireRuntime = null;
  sessionListeners.clear();
  sessionState = {
    nimiMode: false,
    connected: false,
    revoked: false,
    viewKey: null,
    accountLabel: null,
    slotModels: {},
  };
}
