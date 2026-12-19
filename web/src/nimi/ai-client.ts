import type { NimiAIConfigSnapshot, NimiImageCapabilityProfile } from '@nimiplatform/sdk/ai';
import type {
  NimiLocalAppImageGenerateSpec,
  NimiLocalAppScenarioArtifact,
  NimiLocalAppScenarioJob,
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnEvent,
} from '@nimiplatform/sdk/app';
import type { NimiRequireRuntimeReason } from '@nimiplatform/app-shell';
import { transformMarkdownTo } from 'simple-mind-map/src/parse/markdownTo';
import {
  guardNimiRuntime,
  ILLUSTRATION_SLOT_ID,
  isNimiConnectionRequiredResult,
  MAIN_SLOT_ID,
  registerActiveNimiOperation,
} from './runtime';

export type MindMapAiMode = 'create' | 'expand' | 'summarize';
export type IllustrationAspectRatio = '16:9' | '1:1' | '4:3';

export interface MindMapTreeNode {
  data: {
    text?: string;
    uid?: string;
    richText?: boolean;
    [key: string]: unknown;
  };
  children?: MindMapTreeNode[];
}

export interface StreamMindMapTextInput {
  readonly mode: MindMapAiMode;
  readonly prompt: string;
  readonly rootTitle?: string;
  readonly targetNodeTitle?: string;
  readonly branchPath?: string;
  readonly mapOutline?: string;
  readonly language?: string;
  readonly signal?: AbortSignal;
  readonly onDelta?: (accumulatedText: string, chunk: string) => void;
}

export type StreamMindMapTextResult =
  | {
      readonly status: 'completed';
      readonly rawText: string;
      readonly cleanedMarkdown: string;
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
    }
  | {
      readonly status: 'cancelled';
      readonly partialText: string;
    }
  | {
      readonly status: 'error';
      readonly message: string;
      readonly partialText: string;
    };

export interface MindMapChatTurn {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface StreamMindMapChatInput {
  readonly history: readonly MindMapChatTurn[];
  readonly mapOutline?: string;
  readonly language?: string;
  readonly signal?: AbortSignal;
  readonly onDelta?: (accumulatedText: string, chunk: string) => void;
}

export type StreamMindMapChatResult =
  | {
      readonly status: 'completed';
      readonly text: string;
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
    }
  | {
      readonly status: 'cancelled';
      readonly partialText: string;
    }
  | {
      readonly status: 'error';
      readonly message: string;
      readonly partialText: string;
    };

export interface IllustrationProgress {
  readonly status: NimiLocalAppScenarioJob['status'];
  readonly progressPercent: number;
  readonly currentStep: number;
  readonly totalSteps: number;
}

export interface GenerateNodeIllustrationInput {
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly aspectRatio?: IllustrationAspectRatio;
  readonly style?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: IllustrationProgress) => void;
}

export type GenerateNodeIllustrationResult =
  | {
      readonly status: 'completed';
      readonly bytes: Uint8Array;
      readonly dataUrl: string;
      readonly mimeType: string;
      readonly width: number;
      readonly height: number;
      readonly displayWidth: number;
      readonly displayHeight: number;
      readonly jobId: string;
      readonly artifactId: string;
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
    }
  | {
      readonly status: 'cancelled';
    }
  | {
      readonly status: 'error';
      readonly message: string;
    };

const TERMINAL_JOB_STATUSES = new Set<NimiLocalAppScenarioJob['status']>([
  'completed',
  'failed',
  'canceled',
  'timeout',
]);

// ── Mind-map text & outline helpers ─────────────────────────────────────────

export function stripHtmlToPlainText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>\s*<p[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractMindMapOutline(
  rootNode: MindMapTreeNode | null | undefined,
  maxNodes = 120
): string {
  if (!rootNode || typeof rootNode !== 'object') {
    return '';
  }
  const lines: string[] = [];
  let count = 0;

  const walk = (node: MindMapTreeNode, depth: number) => {
    if (count >= maxNodes || !node || typeof node !== 'object') {
      return;
    }
    const text = stripHtmlToPlainText(node.data?.text);
    if (text) {
      if (depth === 0) {
        lines.push(`# ${text}`);
      } else {
        const indent = '  '.repeat(Math.min(depth - 1, 5));
        lines.push(`${indent}- ${text}`);
      }
      count += 1;
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (count >= maxNodes) {
          break;
        }
        walk(child, depth + 1);
      }
    }
  };

  walk(rootNode, 0);
  return lines.join('\n');
}

// ── Markdown sanitization & branch parser ───────────────────────────────────

export function stripReasoningAndFences(rawText: string): string {
  // Strip completed <think>...</think> blocks and any trailing incomplete <think> during streaming.
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/giu, '')
    .replace(/<think>[\s\S]*$/iu, '')
    .trim();

  if (!cleaned) {
    return '';
  }

  const fenced = cleaned.match(/```(?:markdown|md)?\s*\r?\n([\s\S]*?)```/iu);
  if (fenced) {
    cleaned = fenced[1].trim();
  } else {
    cleaned = cleaned.replace(/^```(?:markdown|md)?\s*\r?\n/iu, '').replace(/\r?\n```\s*$/u, '').trim();
  }
  return cleaned;
}

/**
 * Extracts clean Markdown suitable for `simple-mind-map`'s `transformMarkdownTo`.
 * Ensures a single top-level `# Root` heading exists so sibling bullets or headings
 * are never dropped by `transformMarkdownTo`.
 */
export function extractMarkdownOutline(rawText: string, fallbackRootTitle = 'Mind Map'): string {
  const candidate = stripReasoningAndFences(rawText);
  if (!candidate) {
    return '';
  }

  const lines = candidate.split(/\r?\n/);
  const firstStructuralIdx = lines.findIndex((line) =>
    /^\s*(#{1,6}\s+|[-*+]\s+|\d+\.\s+)/.test(line)
  );
  const sliced = (firstStructuralIdx >= 0 ? lines.slice(firstStructuralIdx) : lines)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0 && !/^\s*[-*_]{3,}\s*$/.test(line));

  if (sliced.length === 0) {
    return '';
  }

  const firstLine = sliced[0];
  const hasTopHeading = /^\s*#\s+/.test(firstLine);
  const topHeadingCount = sliced.filter((line) => /^\s*#\s+/.test(line)).length;

  // If output starts with bullets/subheadings or has multiple `# ` top-level headings,
  // wrap under a single root heading so transformMarkdownTo keeps every branch.
  if (!hasTopHeading || topHeadingCount > 1) {
    const adjusted = sliced.map((line) => {
      if (/^\s*#{1,5}\s+/.test(line)) {
        return line.replace(/^(\s*)(#{1,5})(\s+)/, '$1#$2$3');
      }
      return line;
    });
    const safeRoot = fallbackRootTitle.trim() || 'Mind Map';
    return `# ${safeRoot}\n${adjusted.join('\n')}`;
  }

  return sliced.join('\n');
}

/**
 * Parses streamed/final Markdown for branch expansion into child nodes suitable for
 * appending directly under the selected target node in Simple Mind Map.
 */
export function parseBranchChildrenMarkdown(
  rawText: string,
  targetNodeTitle: string
): MindMapTreeNode[] {
  const candidate = stripReasoningAndFences(rawText);
  if (!candidate) {
    return [];
  }

  const lines = candidate.split(/\r?\n/);
  const firstStructuralIdx = lines.findIndex((line) =>
    /^\s*(#{1,6}\s+|[-*+]\s+|\d+\.\s+)/.test(line)
  );
  const sliced = (firstStructuralIdx >= 0 ? lines.slice(firstStructuralIdx) : lines)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0 && !/^\s*[-*_]{3,}\s*$/.test(line));

  if (sliced.length === 0) {
    return [];
  }

  const safeTarget = targetNodeTitle.trim() || 'Branch';
  const topH1Indices = sliced
    .map((line, index) => (/^\s*#\s+/.test(line) ? index : -1))
    .filter((index) => index >= 0);

  let wrappedMarkdown: string;
  if (topH1Indices.length === 1 && topH1Indices[0] === 0) {
    // Single root heading (e.g. `# Selected Node` or `# Subtopics`): parse and unwrap its children.
    wrappedMarkdown = sliced.join('\n');
  } else {
    // Bullets only, `##` headings, or multiple `#` headings: demote headings and wrap under synthetic root.
    const demoted = sliced.map((line) => {
      if (/^\s*#{1,5}\s+/.test(line)) {
        return line.replace(/^(\s*)(#{1,5})(\s+)/, '$1#$2$3');
      }
      return line;
    });
    wrappedMarkdown = `# ${safeTarget}\n${demoted.join('\n')}`;
  }

  const parsed = transformMarkdownTo(wrappedMarkdown) as MindMapTreeNode | undefined;
  if (!parsed) {
    return [];
  }
  if (Array.isArray(parsed.children) && parsed.children.length > 0) {
    return parsed.children;
  }
  // If single heading had no children and wasn't identical to target, treat it as a single child node.
  const parsedText = stripHtmlToPlainText(parsed.data?.text);
  if (parsedText && parsedText.toLowerCase() !== safeTarget.toLowerCase()) {
    return [parsed];
  }
  return [];
}

/**
 * Parses full-map Markdown into a valid Simple Mind Map root tree node.
 */
export function parseFullMindMapMarkdown(
  rawText: string,
  fallbackRootTitle = 'Mind Map'
): MindMapTreeNode | null {
  const markdown = extractMarkdownOutline(rawText, fallbackRootTitle);
  if (!markdown) {
    return null;
  }
  const parsed = transformMarkdownTo(markdown) as MindMapTreeNode | undefined;
  return parsed && parsed.data ? parsed : null;
}

export function looksLikeMarkdownOutline(text: string): boolean {
  const cleaned = stripReasoningAndFences(text);
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const structuralCount = lines.filter((l) => /^\s*(#{1,6}\s+|[-*+]\s+)/.test(l)).length;
  return structuralCount >= 3;
}

// ── Prompt construction ─────────────────────────────────────────────────────

export function buildMindMapMessages(input: StreamMindMapTextInput): NimiLocalAppTextMessage[] {
  const isZh = input.language === 'zh' || input.language === 'zhtw';
  const langRule = isZh
    ? 'Respond in the same language as the user input (default to Simplified Chinese if unclear).'
    : 'Respond in the same language as the user input (default to English if unclear).';

  if (input.mode === 'expand') {
    const systemPrompt = [
      'You are an expert mind-map architect for Simple Mind Map.',
      'Expand ONLY the selected target node with concrete, high-signal child branches and sub-items.',
      'Output ONLY clean Markdown using `# <Target Node>` on the first line followed by nested `- ` bullet points (2-space indentation, 2 to 3 levels deep).',
      'Do NOT include prose commentary, numbering prefixes, or markdown code fences.',
      langRule,
    ].join('\n');

    const contextLines = [
      input.rootTitle ? `Mind map root topic: ${input.rootTitle}` : '',
      input.branchPath ? `Selected node path: ${input.branchPath}` : '',
      `Selected node to expand: ${input.targetNodeTitle || '(unnamed node)'}`,
      input.prompt.trim()
        ? `User expansion focus:\n${input.prompt.trim()}`
        : 'Expand this node with 4 to 6 concrete sub-topics and actionable details.',
    ].filter(Boolean);

    return [
      { role: 'system', text: systemPrompt },
      { role: 'user', text: contextLines.join('\n\n') },
    ];
  }

  if (input.mode === 'summarize') {
    const systemPrompt = [
      'You are an expert knowledge synthesizer and mind-map organizer for Simple Mind Map.',
      'Distill or reorganize the provided mind map into a cleaner, sharper hierarchical Markdown mind map.',
      'Output ONLY clean Markdown starting with a single `# Central Topic` heading followed by nested `- ` bullet points (2-space indentation, 2 to 4 levels deep).',
      'Keep labels concise and scannable. Do NOT include prose commentary or markdown code fences.',
      langRule,
    ].join('\n');

    const userParts = [
      'Current mind map outline:',
      input.mapOutline?.trim() || '(empty mind map)',
      '',
      input.prompt.trim()
        ? `Instructions:\n${input.prompt.trim()}`
        : 'Summarize and reorganize this mind map into clear top-level themes with concise sub-points.',
    ];

    return [
      { role: 'system', text: systemPrompt },
      { role: 'user', text: userParts.join('\n') },
    ];
  }

  // Default: 'create'
  const systemPrompt = [
    'You are an expert mind-map architect for Simple Mind Map.',
    'Transform the user topic or pasted document into a well-structured, comprehensive Markdown mind map.',
    'Output ONLY clean Markdown starting with a single `# Central Topic` heading followed by nested `- ` bullet points (2-space indentation, 2 to 4 levels deep).',
    'Keep every node label crisp and scannable. Do NOT include prose explanations or markdown code fences.',
    langRule,
  ].join('\n');

  return [
    { role: 'system', text: systemPrompt },
    { role: 'user', text: input.prompt.trim() },
  ];
}

// ── Streaming Text AI (`slotId: "main"`) ────────────────────────────────────

export async function streamMindMapText(
  input: StreamMindMapTextInput
): Promise<StreamMindMapTextResult> {
  const prompt = input.prompt.trim();
  const hasOutline = Boolean(input.mapOutline?.trim());
  const hasTarget = Boolean(input.targetNodeTitle?.trim());

  if (input.mode === 'create' && !prompt) {
    return {
      status: 'error',
      message:
        input.language === 'zh' || input.language === 'zhtw'
          ? '请输入主题或粘贴文本内容。'
          : 'Please enter a topic or paste document text.',
      partialText: '',
    };
  }
  if (input.mode === 'expand' && !prompt && !hasTarget) {
    return {
      status: 'error',
      message:
        input.language === 'zh' || input.language === 'zhtw'
          ? '请先在画布中选中要续写的节点。'
          : 'Please select a node on the canvas to expand.',
      partialText: '',
    };
  }
  if (input.mode === 'summarize' && !prompt && !hasOutline) {
    return {
      status: 'error',
      message:
        input.language === 'zh' || input.language === 'zhtw'
          ? '当前导图为空，无法总结或重组。'
          : 'The current mind map is empty.',
      partialText: '',
    };
  }

  const feature =
    input.mode === 'expand'
      ? 'AI Branch Expansion'
      : input.mode === 'summarize'
        ? 'AI Map Summarize & Reorganize'
        : 'AI Mind Map Generator';

  const guard = await guardNimiRuntime({
    feature,
    action: 'ai',
    slotId: MAIN_SLOT_ID,
  });

  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return {
        status: 'connection-required',
        reason: guard.reason,
        prompted: guard.prompted,
      };
    }
    return {
      status: 'error',
      message: 'Unable to access Nimi Runtime.',
      partialText: '',
    };
  }

  const scope = guard.scope;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { status: 'cancelled', partialText: '' };
  }

  const messages = buildMindMapMessages({ ...input, prompt });
  let accumulated = '';
  let cancelled = false;
  let cancelStream: (() => Promise<void>) | null = null;

  const triggerCancel = () => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    void cancelStream?.().catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(triggerCancel);
  const onScopeAbort = () => triggerCancel();
  const onCallerAbort = () => triggerCancel();
  scope.signal.addEventListener('abort', onScopeAbort, { once: true });
  input.signal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: MAIN_SLOT_ID },
      messages,
      temperature: input.mode === 'summarize' ? 0.4 : 0.6,
    });
    cancelStream = () => stream.cancel();

    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      await stream.cancel().catch(() => undefined);
      return { status: 'cancelled', partialText: accumulated };
    }

    let failureMessage: string | null = null;

    try {
      for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
        if (cancelled || input.signal?.aborted || scope.signal.aborted) {
          await stream.cancel().catch(() => undefined);
          return { status: 'cancelled', partialText: accumulated };
        }
        if (event.type === 'delta' && event.text) {
          accumulated += event.text;
          input.onDelta?.(accumulated, event.text);
        } else if (event.type === 'failed') {
          failureMessage =
            event.actionHint ||
            event.reasonCode ||
            (input.language === 'zh' || input.language === 'zhtw'
              ? 'AI 生成失败，请稍后重试。'
              : 'AI generation failed.');
          break;
        } else if (event.type === 'completed') {
          break;
        }
      }
    } finally {
      if (cancelled) {
        await stream.cancel().catch(() => undefined);
      }
    }

    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }

    if (failureMessage) {
      return { status: 'error', message: failureMessage, partialText: accumulated };
    }

    const fallbackRoot =
      input.mode === 'expand'
        ? input.targetNodeTitle || 'Branch'
        : input.rootTitle || prompt.slice(0, 48) || 'Mind Map';

    return {
      status: 'completed',
      rawText: accumulated,
      cleanedMarkdown: extractMarkdownOutline(accumulated, fallbackRoot),
    };
  } catch (error) {
    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'error', message, partialText: accumulated };
  } finally {
    unregister();
    scope.signal.removeEventListener('abort', onScopeAbort);
    input.signal?.removeEventListener('abort', onCallerAbort);
  }
}

// ── Streaming AI Dialogue (`slotId: "main"`) ────────────────────────────────

export async function streamMindMapChat(
  input: StreamMindMapChatInput
): Promise<StreamMindMapChatResult> {
  if (!input.history.length) {
    return { status: 'error', message: 'Please enter a message.', partialText: '' };
  }

  const guard = await guardNimiRuntime({
    feature: 'AI Mind Map Dialogue',
    action: 'ai',
    slotId: MAIN_SLOT_ID,
  });

  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return {
        status: 'connection-required',
        reason: guard.reason,
        prompted: guard.prompted,
      };
    }
    return { status: 'error', message: 'Unable to access Nimi Runtime.', partialText: '' };
  }

  const scope = guard.scope;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { status: 'cancelled', partialText: '' };
  }

  const systemParts = [
    'You are a helpful brainstorming and mind-mapping assistant inside Simple Mind Map.',
    'Answer concisely in clean Markdown. When proposing a mind-map structure, use a `# Root` heading and nested `- ` bullets so the user can apply it directly to the canvas.',
  ];
  if (input.mapOutline?.trim()) {
    systemParts.push(`\nCurrent mind map context:\n${input.mapOutline.trim()}`);
  }

  const messages: NimiLocalAppTextMessage[] = [
    { role: 'system', text: systemParts.join('\n') },
    ...input.history.map((turn) => ({
      role: turn.role,
      text: turn.text,
    })),
  ];

  let accumulated = '';
  let cancelled = false;
  let cancelStream: (() => Promise<void>) | null = null;

  const triggerCancel = () => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    void cancelStream?.().catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(triggerCancel);
  const onScopeAbort = () => triggerCancel();
  const onCallerAbort = () => triggerCancel();
  scope.signal.addEventListener('abort', onScopeAbort, { once: true });
  input.signal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: MAIN_SLOT_ID },
      messages,
      temperature: 0.7,
    });
    cancelStream = () => stream.cancel();

    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      await stream.cancel().catch(() => undefined);
      return { status: 'cancelled', partialText: accumulated };
    }

    let failureMessage: string | null = null;

    try {
      for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
        if (cancelled || input.signal?.aborted || scope.signal.aborted) {
          await stream.cancel().catch(() => undefined);
          return { status: 'cancelled', partialText: accumulated };
        }
        if (event.type === 'delta' && event.text) {
          accumulated += event.text;
          input.onDelta?.(accumulated, event.text);
        } else if (event.type === 'failed') {
          failureMessage =
            event.actionHint ||
            event.reasonCode ||
            (input.language === 'zh' || input.language === 'zhtw'
              ? 'AI 对话生成失败，请稍后重试。'
              : 'AI chat generation failed.');
          break;
        } else if (event.type === 'completed') {
          break;
        }
      }
    } finally {
      if (cancelled) {
        await stream.cancel().catch(() => undefined);
      }
    }

    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }
    if (failureMessage) {
      return { status: 'error', message: failureMessage, partialText: accumulated };
    }
    return { status: 'completed', text: accumulated };
  } catch (error) {
    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }
    return {
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
      partialText: accumulated,
    };
  } finally {
    unregister();
    scope.signal.removeEventListener('abort', onScopeAbort);
    input.signal?.removeEventListener('abort', onCallerAbort);
  }
}

// ── Optional Node Cover & Visual Illustrator (`slotId: "illustration"`) ────

const ASPECT_RATIO_ALIGNED_SIZES: Readonly<Record<string, string>> = {
  '16:9': '1344x768',
  '1:1': '1024x1024',
  '4:3': '1152x896',
  '3:4': '896x1152',
  '9:16': '768x1344',
};

interface ResolvedImageCapability {
  readonly imageCaps: NimiImageCapabilityProfile | null;
  readonly isLocal: boolean;
}

function resolveImageCapability(
  snapshot: NimiAIConfigSnapshot | null | undefined
): ResolvedImageCapability {
  const selection =
    snapshot?.effectiveSelections?.find((s) => s.capabilityContract === 'image.generate') ??
    snapshot?.effectiveSelections?.[0];
  if (!selection) {
    return { imageCaps: null, isLocal: false };
  }
  const profile =
    selection.capabilityProfile ??
    (selection.resource?.oneofKind === 'local'
      ? selection.resource.local.capabilityProfile
      : selection.resource?.oneofKind === 'cloud'
        ? selection.resource.cloud.target.capabilityProfile
        : selection.resource?.oneofKind === 'external'
          ? selection.resource.external.target.capabilityProfile
          : undefined);
  return {
    imageCaps: profile?.detail?.oneofKind === 'image' ? profile.detail.image : null,
    isLocal: selection.resource?.oneofKind === 'local',
  };
}

function parseAspectRatio(ratio: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(ratio);
  if (!match) {
    return null;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : null;
}

function selectClosestAspectRatio(
  requestedRatio: string,
  supportedAspectRatios: readonly string[]
): string {
  if (supportedAspectRatios.includes(requestedRatio)) {
    return requestedRatio;
  }
  const target = parseAspectRatio(requestedRatio);
  if (target === null) {
    return supportedAspectRatios[0] ?? '';
  }
  let best = supportedAspectRatios[0] ?? '';
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of supportedAspectRatios) {
    const candidateRatio = parseAspectRatio(candidate);
    if (candidateRatio === null) {
      continue;
    }
    const diff = Math.abs(Math.log(candidateRatio / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

function selectClosestPixelSize(
  requestedRatio: string,
  supportedSizes: readonly string[] | undefined,
  isLocal: boolean
): string {
  const target = parseAspectRatio(requestedRatio) ?? 16 / 9;
  const preferredArea = 1024 * 1024;
  let bestSize: string | null = null;
  let bestRatioDiff = Number.POSITIVE_INFINITY;
  let bestAreaDiff = Number.POSITIVE_INFINITY;

  for (const raw of supportedSizes ?? []) {
    const match = /^(\d+)x(\d+)$/i.exec(raw.trim());
    if (!match) {
      continue;
    }
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width <= 0 || height <= 0) {
      continue;
    }
    const ratioDiff = Math.abs(Math.log(width / height / target));
    const areaDiff = Math.abs(width * height - preferredArea);
    if (
      ratioDiff < bestRatioDiff - 1e-9 ||
      (Math.abs(ratioDiff - bestRatioDiff) <= 1e-9 && areaDiff < bestAreaDiff)
    ) {
      bestRatioDiff = ratioDiff;
      bestAreaDiff = areaDiff;
      bestSize = `${width}x${height}`;
    }
  }

  if (bestSize) {
    return bestSize;
  }
  const hasNonEmptySizes = (supportedSizes ?? []).some((s) => s.trim().length > 0);
  if (!hasNonEmptySizes || isLocal) {
    return ASPECT_RATIO_ALIGNED_SIZES[requestedRatio] ?? '1024x1024';
  }
  return '';
}

function resolveImageGeometry(
  requestedAspectRatio: string | undefined,
  capability: ResolvedImageCapability
): { readonly size: string; readonly aspectRatio: string } {
  const requestedRatio = (requestedAspectRatio ?? '16:9').trim() || '16:9';
  const supportedAspectRatios = (capability.imageCaps?.supportedAspectRatios ?? [])
    .map((r) => r.trim())
    .filter(Boolean);

  if (supportedAspectRatios.length > 0) {
    return {
      size: '',
      aspectRatio: selectClosestAspectRatio(requestedRatio, supportedAspectRatios),
    };
  }

  if (capability.imageCaps || capability.isLocal) {
    return {
      size: selectClosestPixelSize(
        requestedRatio,
        capability.imageCaps?.supportedSizes,
        capability.isLocal
      ),
      aspectRatio: '',
    };
  }

  return { size: '', aspectRatio: '' };
}

function foldStyleIntoPrompt(prompt: string, style?: string): string {
  const trimmedStyle = (style ?? '').trim();
  if (!trimmedStyle) {
    return prompt;
  }
  if (prompt.toLowerCase().includes(trimmedStyle.toLowerCase())) {
    return prompt;
  }
  return `${prompt}\nStyle: ${trimmedStyle}`;
}

function buildIllustrationGenerateSpec(
  prompt: string,
  input: GenerateNodeIllustrationInput,
  capability: ResolvedImageCapability
): NimiLocalAppImageGenerateSpec {
  const { size, aspectRatio } = resolveImageGeometry(input.aspectRatio, capability);
  const trimmedNegativePrompt = (input.negativePrompt ?? '').trim();
  const negativePrompt =
    capability.imageCaps?.supportsNegativePrompt === false ? '' : trimmedNegativePrompt;
  const supportedFormats = (capability.imageCaps?.supportedOutputFormats ?? [])
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean);
  const outputFormat: NimiLocalAppImageGenerateSpec['outputFormat'] =
    supportedFormats.length > 0 && !supportedFormats.includes('png') ? '' : 'png';

  return {
    type: 'image-generate',
    prompt: foldStyleIntoPrompt(prompt, input.style),
    negativePrompt,
    n: 1,
    size,
    aspectRatio,
    quality: '',
    style: '',
    outputFormat,
  };
}

function makeSubmissionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `smm-art-${crypto.randomUUID()}`;
  }
  return `smm-art-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType = 'image/png'): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  return `data:${mimeType};base64,${base64}`;
}

export function computeNodeDisplaySize(
  width: number,
  height: number,
  maxWidth = 220
): { width: number; height: number } {
  const safeW = width > 0 ? width : 220;
  const safeH = height > 0 ? height : 140;
  if (safeW <= maxWidth) {
    return { width: Math.round(safeW), height: Math.round(safeH) };
  }
  const scale = maxWidth / safeW;
  return {
    width: Math.round(maxWidth),
    height: Math.max(48, Math.round(safeH * scale)),
  };
}

export async function generateNodeIllustration(
  input: GenerateNodeIllustrationInput
): Promise<GenerateNodeIllustrationResult> {
  const prompt = input.prompt.trim();
  if (!prompt) {
    return { status: 'error', message: 'Please enter an illustration prompt.' };
  }

  const guard = await guardNimiRuntime({
    feature: 'AI Node Artwork',
    action: 'ai',
    slotId: ILLUSTRATION_SLOT_ID,
  });

  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return {
        status: 'connection-required',
        reason: guard.reason,
        prompted: guard.prompted,
      };
    }
    return {
      status: 'error',
      message: 'Unable to access Nimi Runtime.',
    };
  }

  const scope = guard.scope;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { status: 'cancelled' };
  }

  let cancelled = false;
  let activeJobId: string | null = null;
  let cancelSub: (() => Promise<void>) | null = null;

  const triggerCancel = () => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    void cancelSub?.().catch(() => undefined);
    if (activeJobId && !scope.signal.aborted) {
      void scope.client.ai.scenarioJobs
        .cancel(activeJobId, 'user_cancelled')
        .catch(() => undefined);
    }
  };

  const unregister = registerActiveNimiOperation(triggerCancel);
  const onScopeAbort = () => triggerCancel();
  const onCallerAbort = () => triggerCancel();
  scope.signal.addEventListener('abort', onScopeAbort, { once: true });
  input.signal?.addEventListener('abort', onCallerAbort, { once: true });

  const report = (job: NimiLocalAppScenarioJob) => {
    input.onProgress?.({
      status: job.status,
      progressPercent: job.progressPercent,
      currentStep: job.progressCurrentStep,
      totalSteps: job.progressTotalSteps,
    });
  };

  try {
    let capability: ResolvedImageCapability = { imageCaps: null, isLocal: false };
    if (typeof scope.client.aiConfig?.get === 'function') {
      try {
        const snapshot = await scope.client.aiConfig.get({ slotId: ILLUSTRATION_SLOT_ID });
        capability = resolveImageCapability(snapshot);
      } catch {
        // Best-effort profile lookup; fall back to conservative empty optional fields.
      }
    }

    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled' };
    }

    const spec = buildIllustrationGenerateSpec(prompt, input, capability);
    const submitted = await scope.client.ai.scenarioJobs.submit(spec, {
      selection: { slotId: ILLUSTRATION_SLOT_ID },
      clientSubmissionId: makeSubmissionId(),
    });
    let job = submitted.job;
    activeJobId = job.jobId;
    report(job);

    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      triggerCancel();
      return { status: 'cancelled' };
    }

    if (!TERMINAL_JOB_STATUSES.has(job.status)) {
      const subscription = await scope.client.ai.scenarioJobs.subscribe(job.jobId);
      cancelSub = () => subscription.cancel();
      try {
        for await (const event of subscription) {
          if (cancelled || input.signal?.aborted || scope.signal.aborted) {
            await subscription.cancel().catch(() => undefined);
            return { status: 'cancelled' };
          }
          job = event.job;
          report(job);
          if (TERMINAL_JOB_STATUSES.has(job.status)) {
            break;
          }
        }
      } finally {
        await subscription.cancel().catch(() => undefined);
      }

      if (!TERMINAL_JOB_STATUSES.has(job.status) && !cancelled) {
        const latest = await scope.client.ai.scenarioJobs.get(job.jobId);
        job = latest.job;
        report(job);
      }
    }

    if (cancelled || job.status === 'canceled') {
      return { status: 'cancelled' };
    }
    if (job.status !== 'completed') {
      return {
        status: 'error',
        message:
          job.reasonDetail ||
          `Illustration generation ended with status: ${job.status} (${job.reasonCode || 'unknown'})`,
      };
    }

    let primary: NimiLocalAppScenarioArtifact | undefined =
      job.artifacts.find((a) => a.artifactRole === 'primary') ?? job.artifacts[0];
    if (!primary) {
      const refreshed = await scope.client.ai.scenarioJobs.get(job.jobId);
      primary =
        refreshed.job.artifacts.find((a) => a.artifactRole === 'primary') ??
        refreshed.job.artifacts[0];
    }
    if (!primary) {
      return {
        status: 'error',
        message: 'Illustration job completed without returning an image artifact.',
      };
    }

    let bytes = primary.bytes;
    let mimeType = primary.mimeType || 'image/png';
    if (!bytes || bytes.byteLength === 0) {
      const read = await scope.client.ai.artifacts.read(primary.artifactId);
      bytes = read.bytes;
      mimeType = read.mimeType || mimeType;
    }

    const display = computeNodeDisplaySize(primary.width, primary.height);
    return {
      status: 'completed',
      bytes,
      dataUrl: bytesToDataUrl(bytes, mimeType),
      mimeType,
      width: primary.width,
      height: primary.height,
      displayWidth: display.width,
      displayHeight: display.height,
      jobId: job.jobId,
      artifactId: primary.artifactId,
    };
  } catch (error) {
    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled' };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'error', message };
  } finally {
    unregister();
    scope.signal.removeEventListener('abort', onScopeAbort);
    input.signal?.removeEventListener('abort', onCallerAbort);
  }
}
