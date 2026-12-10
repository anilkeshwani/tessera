/**
 * The icon registry. Only icons named here or in `iconsMore.ts` end up in the bundle.
 * This file holds the icons the first frame can show: shell chrome, the file explorer, tab
 * headers and the sidebar and ribbon icons every feature manifest declares. It is part of the
 * entry chunk. Every other icon goes in `iconsMore.ts`, which loads right after first paint.
 * To add one: import its PascalCase export from 'lucide' and add a kebab-case entry
 * (the name shown on lucide.dev). Unknown names render a neutral placeholder.
 */
import { createSignal } from 'solid-js';
import type { IconNode } from 'lucide';
import {
  AlignLeft, ArrowLeft, ArrowRight, ArrowUpDown, AtSign, AudioLines, Bold, Bookmark, BookmarkPlus, Brackets, Calendar,
  CalendarDays, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Code, Command, Database, Dices, Ellipsis,
  EllipsisVertical, File, FileAudio, FileCode, FileImage, FileQuestion, FileSearch, FileText, FileVideo, Files,
  Folder, FolderOpen, FolderPlus, Forward, GitBranch, GitCompare, Globe, Hash, Heading, History, House, Image, Indent, Info,
  Italic, Keyboard, KeyboardOff, LayoutDashboard, LayoutList, Library, Link, Link2, List, ListChecks, ListTree,
  Lock, LocateFixed, Menu, Mic, Outdent, PanelLeft, PanelLeftClose, PanelLeftOpen, PanelRight, PanelRightClose,
  PanelRightOpen, Paperclip, Pin, Plus, Redo2, RefreshCw, Search, Settings, SidebarClose, SlidersHorizontal, Sparkles,
  Square, SquarePen, Table2, Tags, Text, TextQuote, Type, Undo2, Video, Waypoints, Workflow, X, ZoomIn, ZoomOut
} from 'lucide';

const LocalGraph: IconNode = [
  ['path', { d: 'm6 7 4 3m4-1 4-4m-3 8 4 3m-9-1-3 4', 'stroke-width': 2 }],
  ['circle', { cx: 4, cy: 6, r: 2, 'stroke-width': 2 }],
  ['circle', { cx: 19, cy: 4, r: 2, 'stroke-width': 2 }],
  ['circle', { cx: 20, cy: 17, r: 2, 'stroke-width': 2 }],
  ['circle', { cx: 6, cy: 20, r: 2, 'stroke-width': 2 }],
  ['circle', { cx: 12, cy: 12, r: 3, fill: 'currentColor', 'stroke-width': 2 }],
];
const DocumentOutline: IconNode = [
  ['path', { d: 'M4 5h16M7 10h13M10 15h10M13 20h7', 'stroke-width': 2 }],
];
const FileProperties: IconNode = [
  ['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M7 12h1m4 0h5M7 17h1m4 0h5', 'stroke-width': 2 }],
];
const Properties: IconNode = [
  ['path', { d: 'M3 6h3m5 0h10M3 12h3m5 0h10M3 18h3m5 0h10', 'stroke-width': 2 }],
];

/** Icons available at startup. `loadIcons` and lazy features (see the git feature) add more. */
export const ICONS: Record<string, IconNode> = {
  'local-graph': LocalGraph, 'document-outline': DocumentOutline, 'file-properties': FileProperties, properties:
  Properties, 'locate-fixed': LocateFixed, indent: Indent, outdent: Outdent, brackets: Brackets, 'keyboard-off':
  KeyboardOff, text: Text, forward: Forward, 'align-left': AlignLeft, 'arrow-left': ArrowLeft, 'arrow-right':
  ArrowRight, 'arrow-up-down': ArrowUpDown, 'at-sign': AtSign, 'audio-lines': AudioLines, bold: Bold, bookmark:
  Bookmark, 'bookmark-plus': BookmarkPlus, calendar: Calendar, 'calendar-days': CalendarDays, 'chevron-down':
  ChevronDown, 'chevron-right': ChevronRight, 'chevrons-down-up': ChevronsDownUp, 'chevrons-up-down': ChevronsUpDown,
  code: Code, command: Command, database: Database, dices: Dices, 'dice-5': Dices, ellipsis: Ellipsis,
  'more-horizontal': Ellipsis, 'ellipsis-vertical': EllipsisVertical, 'more-vertical': EllipsisVertical, file: File,
  'file-audio': FileAudio, 'file-code': FileCode, 'file-image': FileImage, 'file-question': FileQuestion,
  'file-search': FileSearch, 'file-text': FileText, 'file-video': FileVideo, files: Files, folder: Folder,
  'folder-open': FolderOpen, 'folder-plus': FolderPlus, 'git-branch': GitBranch, 'git-compare': GitCompare, globe: Globe, hash: Hash, heading:
  Heading, history: History, house: House, home: House, image: Image, info: Info, italic: Italic, keyboard: Keyboard,
  'layout-dashboard': LayoutDashboard, 'layout-list': LayoutList, library: Library, link: Link, 'link-2': Link2, list:
  List, 'list-checks': ListChecks, 'list-tree': ListTree, lock: Lock, menu: Menu, mic: Mic, 'panel-left': PanelLeft,
  'panel-left-close': PanelLeftClose, 'panel-left-open': PanelLeftOpen, 'panel-right': PanelRight,
  'panel-right-close': PanelRightClose, 'panel-right-open': PanelRightOpen, paperclip: Paperclip, pin: Pin, plus:
  Plus, 'redo-2': Redo2, redo: Redo2, 'refresh-cw': RefreshCw, search: Search, settings: Settings, 'sidebar-close':
  SidebarClose, 'sliders-horizontal': SlidersHorizontal, sparkles: Sparkles, square: Square, 'square-pen': SquarePen,
  edit: SquarePen, 'table-2': Table2, tags: Tags, 'text-quote': TextQuote, type: Type, 'undo-2': Undo2, undo: Undo2,
  video: Video, waypoints: Waypoints, workflow: Workflow, x: X, 'zoom-in': ZoomIn, 'zoom-out': ZoomOut,
};

const cache = new Map<string, string>();
const [moreLoaded, setMoreLoaded] = createSignal(false);
let moreLoad: Promise<void> | null = null;

/** Loads the icons outside the startup set. Resolves once they are registered; safe to call often. */
export function loadIcons(): Promise<void> {
  moreLoad ??= import('./iconsMore').then(
    (m) => {
      for (const [k, v] of Object.entries(m.MORE_ICONS)) if (!(k in ICONS)) ICONS[k] = v;
      setMoreLoaded(true);
    },
    (err) => {
      // A failed fetch (offline, stale deploy) can succeed later, so the next miss retries.
      moreLoad = null;
      throw err;
    },
  );
  return moreLoad;
}

function escapeAttr(v: unknown): string {
  return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Inner SVG markup for an icon name, cached. Until `loadIcons` finishes, a name outside the
 * startup set gives an empty string and starts the load; inside a Solid effect the call tracks
 * the load, so the icon appears when it arrives.
 */
export function iconMarkup(name: string): string {
  let s = cache.get(name);
  if (s !== undefined) return s;
  const node = ICONS[name];
  if (!node) {
    if (!moreLoaded()) {
      loadIcons().catch(() => {});
      return '';
    }
    // Not cached: a lazy feature may register the name later.
    return '<rect x="5" y="5" width="14" height="14" rx="3" stroke-dasharray="3 3"/>';
  }
  s = node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(' ')}/>`)
    .join('');
  cache.set(name, s);
  return s;
}

/** True for a registered icon. Names outside the startup set count only after `loadIcons()`. */
export function hasIcon(name: string): boolean {
  return name in ICONS;
}
