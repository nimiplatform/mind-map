declare module '@toast-ui/editor' {
  export interface ToastUiEditorOptions {
    el: HTMLElement;
    height?: string;
    initialEditType?: 'markdown' | 'wysiwyg';
    previewStyle?: 'tab' | 'vertical';
    usageStatistics?: boolean;
    [key: string]: unknown;
  }

  export default class Editor {
    constructor(options: ToastUiEditorOptions);
    setMarkdown(markdown: string): void;
    getMarkdown(): string;
    destroy(): void;
  }
}

declare module '@toast-ui/editor/dist/toastui-editor-viewer' {
  export interface ToastUiViewerOptions {
    el: HTMLElement;
    initialValue?: string;
    usageStatistics?: boolean;
    [key: string]: unknown;
  }

  export default class Viewer {
    constructor(options: ToastUiViewerOptions);
    setMarkdown(markdown: string): void;
    destroy(): void;
  }
}
