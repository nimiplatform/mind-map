# Simple Mind Map

Simple Mind Map (思绪思维导图) is an open-source mind mapping studio adapted for Nimi Desktop and Hosted Web. Build structured mind maps, logic charts, organization charts, timelines, and fishbone diagrams with rich themes, icons, stickers, KaTeX math formulas, notes, summaries, and associative lines—then accelerate brainstorming with Nimi AI and organize saved maps in your Nimi PC Mind Map Library.

## First steps

1. Open Simple Mind Map to edit immediately on the canvas—Guest Preview requires no sign-in. Press `Tab` to insert child nodes, `Enter` for sibling nodes, double-click to edit rich text, and use the right sidebar to switch layouts, themes, node styles, or outline mode.
2. Click the **AI** button in the top toolbar (or right-click any node and choose **AI Continuation** / open **AI Chat** from the bottom-right menu) to open Nimi AI powered by your connected Nimi PC:
   - **Generate Full Mind Map**: Enter a topic or paste notes/documents to stream structured node proposals, review and accept nodes individually or insert selected branches, or apply the selected outline onto the canvas.
   - **Expand Selected Branch**: Right-click any node (or open AI Architect with a node selected) to stream proposed sub-branches and accept them per node onto that branch without disturbing existing nodes or edits.
   - **Summarize / Reorganize Map**: Distill or restructure the current mind map into a clean executive hierarchy.
   - **AI Dialogue**: Discuss ideas and refine structure interactively in the AI sidebar.
   - **AI Node Artwork (optional)**: Select a node, open the **Image** dialog (or the AI Artwork tab), describe an illustration, and generate cover artwork onto the node via the optional `illustration` slot.
3. Click **Nimi Library** in the top toolbar to save named `.smm` mind maps to your Nimi PC, browse and reload saved maps across sessions, or delete old maps.
4. Import or export `.smm`, XMind, Markdown, JSON, PNG, SVG, PDF, FreeMind, Excel, and plain text files at any time from the top toolbar.

## Models and configuration

All AI model routing and credentials are managed in Nimi Center on your Nimi PC. Simple Mind Map does not ask for, store, or proxy third-party API keys.

- **AI Mind Map Architect (`main`, required for text AI actions):** Streams full mind maps, branch expansions, map summaries/reorganizations, and AI chat replies.
- **AI Node Cover & Visual Illustrator (`illustration`, optional):** Generates visual artwork (`image.generate`) for selected mind-map nodes. Leave unset if you only use text-based mind-map generation.

## Data handling and storage

- **Guest Preview (before connecting Nimi):** Your active working mind map, canvas view, language, and UI preferences are saved locally in browser `localStorage` on your device. Nothing is sent to your Nimi PC until you connect and explicitly save.
- **Nimi PC Mind Map Library (when connected):** Saving a map writes to Nimi Runtime managed storage (`scope.client.storage`) under your connected Nimi account. Compact maps up to 200 KiB are stored in JSON storage (`simple-mind-map/v1/maps/<id>.json`), while larger `.smm` maps (such as maps containing embedded node images or generated artwork over 200 KiB) automatically spill to Runtime `storage.assets` with SHA-256 verification and an index at `simple-mind-map/v1/maps-index.json`.
- **Explicit Library saves & isolation:** Local browser drafts are never silently merged into a connected Nimi PC account. Use the **Library** dialog whenever you explicitly want to save the active map to Nimi PC or load a saved map.
- **Disconnect, revocation, or sign-out:** Transient disconnects only cancel in-flight AI text streams and node artwork jobs while preserving your active mind-map canvas and local state. Explicit sign-out or revocation clears cached private Nimi PC Library listings without wiping your active canvas.

## Known limitations

- **Separate Desktop and Web storage partitions:** Nimi Desktop (`managed-web`) and Hosted Web (`web`) maintain isolated Runtime storage partitions. Export and import `.smm` files from the toolbar to transfer maps across partitions or upstream Simple Mind Map.
- **Foreground AI generation:** Streaming mind-map generation and node artwork jobs run in the active session and can be stopped at any time; closing or reloading the page cancels active jobs.
- **Local File System Access API:** Direct local folder browsing (`Directory` / `Open` / `Save As`) depends on browser support for the File System Access API; standard **Import** and **Export** work across all browsers and Desktop.

## Help and source

- Nimi adaptation repository: https://github.com/nimiplatform/mind-map
- Issue tracker and support: [Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- Upstream Simple Mind Map project (MIT): https://github.com/wanglin2/mind-map
