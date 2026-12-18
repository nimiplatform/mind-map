// Replaced upstream Volcano Ark / localhost proxy AI client with Nimi Runtime AI client.
export {
  buildMindMapMessages,
  bytesToDataUrl,
  computeNodeDisplaySize,
  extractMarkdownOutline,
  extractMindMapOutline,
  generateNodeIllustration,
  looksLikeMarkdownOutline,
  parseBranchChildrenMarkdown,
  parseFullMindMapMarkdown,
  streamMindMapChat,
  streamMindMapText,
  stripHtmlToPlainText,
  stripReasoningAndFences,
} from '@/nimi/ai-client'
