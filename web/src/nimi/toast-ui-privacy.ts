declare global {
  interface Window {
    tui?: {
      usageStatistics?: boolean;
      [key: string]: unknown;
    };
  }
}

export const TOAST_UI_PRIVACY_OPTIONS = Object.freeze({
  usageStatistics: false as const,
});

export function disableToastUiUsageStatistics(
  target: { tui?: Record<string, unknown> } | undefined = typeof window !== 'undefined'
    ? (window as unknown as { tui?: Record<string, unknown> })
    : undefined,
): void {
  if (!target) {
    return;
  }
  const existing =
    target.tui && typeof target.tui === 'object' ? target.tui : {};
  target.tui = {
    ...existing,
    usageStatistics: false,
  };
}

// Defensively disable Toast UI's built-in Google Analytics hostname beacon
// before any Editor or Viewer component can instantiate Toast UI.
disableToastUiUsageStatistics();
