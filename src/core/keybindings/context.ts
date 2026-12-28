import type { OS } from './keys';
import type { ContextGetter } from './when';

/** App state the DOM cannot tell. Each hook is optional; a missing hook reads as false. */
export interface ContextHooks {
  modalOpen?: () => boolean;
  sidebarVisible?: (side: 'left' | 'right') => boolean;
  activeViewType?: () => string | null;
  editorHasSelection?: () => boolean;
  zenMode?: () => boolean;
}

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const h = el as HTMLElement;
  if (h.isContentEditable) return true;
  if (/^(TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/.test(type);
  }
  return false;
}

/**
 * Context keys for a keystroke, computed from the event target when asked, so nothing has to
 * track focus. The focus keys are mutually exclusive: text in a CodeMirror editor is
 * `editorTextFocus`, the editor's find panel is `searchPanelFocus`, and any other editable
 * element (including inputs inside editor widgets) is `inputFocus`.
 */
export function createContext(os: OS, target: Element | null, hooks: ContextHooks = {}): ContextGetter {
  const el = target && target.nodeType === 1 ? target : (typeof document !== 'undefined' ? document.activeElement : null);
  let focus: Record<string, boolean> | null = null;
  const computeFocus = () => {
    const f: Record<string, boolean> = {};
    const editable = isEditableElement(el);
    const cm = el?.closest('.cm-editor') ?? null;
    const inPanel = !!cm && !!el?.closest('.cm-panels, .sp-panel');
    const inText = !!cm && !inPanel && el!.matches('.cm-content');
    f.searchPanelFocus = inPanel && editable;
    f.editorTextFocus = inText;
    f.editorFocus = !!cm && (f.editorTextFocus || inPanel || !editable);
    f.terminalFocus = !!el?.closest('.term-panel');
    f.inputFocus = editable && !f.editorTextFocus && !f.searchPanelFocus && !f.terminalFocus;
    const leafType = (el?.closest('.ws-leaf-content') as HTMLElement | null)?.dataset.type ?? null;
    const free = !editable;
    f.explorerFocus = free && !!el?.closest('.fx');
    f.graphFocus = free && (leafType === 'graph' || leafType === 'localgraph');
    // A database card's side peek floats over the canvas tab; its keys are its own.
    f.canvasFocus = free && leafType === 'canvas' && !el?.closest('.db-peek');
    f.basesFocus = free && leafType === 'base';
    // The diagram engine runs in a frame and forwards the keys the app claims; the frame element is the target.
    f.diagramFocus = free && leafType === 'diagram';
    return f;
  };
  return (key) => {
    switch (key) {
      case 'isMac':
        return os === 'mac';
      case 'isWindows':
        return os === 'windows';
      case 'isLinux':
        return os === 'linux';
      case 'modalOpen':
        return !!hooks.modalOpen?.();
      case 'leftSidebarVisible':
        return !!hooks.sidebarVisible?.('left');
      case 'rightSidebarVisible':
        return !!hooks.sidebarVisible?.('right');
      case 'activeViewType':
        return hooks.activeViewType?.() ?? undefined;
      case 'editorHasSelection':
        return !!hooks.editorHasSelection?.();
      case 'visualEditorTextFocus':
        return !!(el as HTMLElement | null)?.dataset.visual;
      case 'zenMode':
        return !!hooks.zenMode?.();
      default:
        focus ??= computeFocus();
        return focus[key];
    }
  };
}
