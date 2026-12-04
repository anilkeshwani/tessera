/**
 * The icon registry. Only icons named here end up in the bundle.
 * To add one: import its PascalCase export from 'lucide' and add a kebab-case entry below
 * (the name shown on lucide.dev). Unknown names render a neutral placeholder.
 */
import type { IconNode } from 'lucide';
import {
  Activity, AlignLeft, Archive, ArrowDown, ArrowDownUp, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, AtSign, AudioLines,
  Bold, Book, BookOpen, Bookmark, BookmarkPlus, Box, Braces, Brain, Calendar, CalendarDays, Check, CheckSquare,
  ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsDownUp, ChevronsUpDown, Circle, CircleHelp, Clipboard,
  Clock, Code, Columns2, Command, Copy, Cpu, Database, Dices, Download, Ellipsis, EllipsisVertical, Expand, ExternalLink,
  Eye, EyeOff, File, FileAudio, FileCode, FileImage, FilePlus, FileQuestion, FileSearch, FileText, FileVideo, Files,
  Filter, Flag, Folder, FolderClosed, FolderInput, FolderOpen, FolderPlus, FolderTree, Funnel, GitBranch,
  GitFork, Globe, Grid2x2, GripVertical, Hash, Heading, Heading1, Heading2, Heading3, Highlighter, History, House, Image,
  Import, Info, Italic, Kanban, Keyboard, Languages, Layers, LayoutDashboard, LayoutGrid, LayoutList, LayoutTemplate,
  Library, Link, Link2, List, ListChecks, ListOrdered, ListTodo, ListTree, Lock, LogOut, Map as MapIcon, Maximize2,
  Menu, MessageSquare, Mic, Minimize2, Minus, Monitor, Moon, MoveRight, Music, Network, Palette, PanelBottom, PanelLeft,
  PanelLeftClose, PanelLeftOpen, PanelRight, PanelRightClose, PanelRightOpen, Paperclip, Pencil, PencilLine, Pilcrow,
  Pin, PinOff, Play, Plus, Presentation, Printer, Puzzle, Quote, Redo2, RefreshCw, Repeat, Replace, RotateCcw,
  RotateCw, Rows2, Save, Scissors, Search, Send, Settings, Share, Share2, Shapes, Shuffle, SidebarClose, SlidersHorizontal,
  Smartphone, SortAsc, SortDesc, Sparkles, SplitSquareHorizontal, SplitSquareVertical, Square, SquarePen, Star,
  Strikethrough, Sun, SunMoon, Table, Table2, Tag, Tags, Terminal, TextCursorInput, TextQuote, Timer, ToggleLeft,
  Trash, Trash2, Type, Underline, Undo2, Unlink, Upload, Vault, Video, Wand2, Waypoints, Workflow, Wrench, X, ZoomIn,
  ZoomOut,
  Sigma, SquareCode, SquareCheck, MessageSquareQuote, Superscript, Indent, Outdent, FoldVertical, UnfoldVertical, ListPlus, ClipboardCopy, ArrowDownAZ, ArrowUpZA, Brackets, KeyboardOff, Text, Binary, Forward,
  TriangleAlert, Ban, FileJson, CaseSensitive, Regex, WholeWord, TextCursor, TextSelect, BetweenHorizontalEnd, BetweenHorizontalStart, ArrowDownToLine, ArrowRightToLine, ArrowLeftToLine, ClipboardPaste, Maximize, LocateFixed,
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

export const ICONS: Record<string, IconNode> = {
  'local-graph': LocalGraph, 'document-outline': DocumentOutline, 'file-properties': FileProperties, properties: Properties,
  'triangle-alert': TriangleAlert, 'ban': Ban, 'file-json': FileJson, 'case-sensitive': CaseSensitive, 'regex': Regex, 'whole-word': WholeWord, 'text-cursor': TextCursor, 'text-select': TextSelect, 'between-horizontal-end': BetweenHorizontalEnd, 'between-horizontal-start': BetweenHorizontalStart, 'arrow-down-to-line': ArrowDownToLine, 'arrow-right-to-line': ArrowRightToLine, 'arrow-left-to-line': ArrowLeftToLine, 'clipboard-paste': ClipboardPaste, 'maximize': Maximize, 'locate-fixed': LocateFixed,
  'sigma': Sigma, 'square-code': SquareCode, 'square-check': SquareCheck, 'message-square-quote': MessageSquareQuote, 'superscript': Superscript, 'indent': Indent, 'outdent': Outdent, 'fold-vertical': FoldVertical, 'unfold-vertical': UnfoldVertical, 'list-plus': ListPlus, 'clipboard-copy': ClipboardCopy, 'arrow-down-a-z': ArrowDownAZ, 'arrow-up-z-a': ArrowUpZA, 'brackets': Brackets, 'keyboard-off': KeyboardOff, 'text': Text, 'binary': Binary, 'forward': Forward,
  activity: Activity, 'align-left': AlignLeft, archive: Archive, 'arrow-down': ArrowDown, 'arrow-down-up': ArrowDownUp,
  'arrow-left': ArrowLeft, 'arrow-right': ArrowRight, 'arrow-up': ArrowUp, 'arrow-up-down': ArrowUpDown, 'at-sign': AtSign,
  'audio-lines': AudioLines, bold: Bold, book: Book, 'book-open': BookOpen, bookmark: Bookmark, 'bookmark-plus': BookmarkPlus,
  box: Box, braces: Braces, brain: Brain, calendar: Calendar, 'calendar-days': CalendarDays, check: Check,
  'check-square': CheckSquare, 'chevron-down': ChevronDown, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight,
  'chevron-up': ChevronUp, 'chevrons-down-up': ChevronsDownUp, 'chevrons-up-down': ChevronsUpDown, circle: Circle,
  'circle-help': CircleHelp, 'help-circle': CircleHelp, clipboard: Clipboard, clock: Clock, code: Code, 'columns-2': Columns2,
  command: Command, copy: Copy, cpu: Cpu, database: Database, dices: Dices, 'dice-5': Dices, download: Download,
  ellipsis: Ellipsis, 'more-horizontal': Ellipsis, 'ellipsis-vertical': EllipsisVertical, 'more-vertical': EllipsisVertical,
  expand: Expand, 'external-link': ExternalLink, eye: Eye, 'eye-off': EyeOff, file: File, 'file-audio': FileAudio,
  'file-code': FileCode, 'file-image': FileImage, 'file-plus': FilePlus, 'file-question': FileQuestion,
  'file-search': FileSearch, 'file-text': FileText, 'file-video': FileVideo, files: Files, filter: Filter, flag: Flag,
  folder: Folder, 'folder-closed': FolderClosed, 'folder-input': FolderInput, 'folder-open': FolderOpen,
  'folder-plus': FolderPlus, 'folder-tree': FolderTree, funnel: Funnel, 'git-branch': GitBranch,
  'git-fork': GitFork, globe: Globe, 'grid-2x2': Grid2x2, 'grip-vertical': GripVertical, hash: Hash, heading: Heading,
  'heading-1': Heading1, 'heading-2': Heading2, 'heading-3': Heading3, highlighter: Highlighter, history: History,
  house: House, home: House, image: Image, import: Import, info: Info, italic: Italic, kanban: Kanban, keyboard: Keyboard,
  languages: Languages, layers: Layers, 'layout-dashboard': LayoutDashboard, 'layout-grid': LayoutGrid,
  'layout-list': LayoutList, 'layout-template': LayoutTemplate, library: Library, link: Link, 'link-2': Link2, list: List,
  'list-checks': ListChecks, 'list-ordered': ListOrdered, 'list-todo': ListTodo, 'list-tree': ListTree, lock: Lock,
  'log-out': LogOut, map: MapIcon, 'maximize-2': Maximize2, menu: Menu, 'message-square': MessageSquare, mic: Mic,
  'minimize-2': Minimize2, minus: Minus, monitor: Monitor, moon: Moon, 'move-right': MoveRight, music: Music,
  network: Network, palette: Palette, 'panel-bottom': PanelBottom, 'panel-left': PanelLeft, 'panel-left-close': PanelLeftClose,
  'panel-left-open': PanelLeftOpen, 'panel-right': PanelRight, 'panel-right-close': PanelRightClose,
  'panel-right-open': PanelRightOpen, paperclip: Paperclip, pencil: Pencil, 'pencil-line': PencilLine, pilcrow: Pilcrow,
  pin: Pin, 'pin-off': PinOff, play: Play, plus: Plus, presentation: Presentation, printer: Printer, puzzle: Puzzle,
  quote: Quote, 'redo-2': Redo2, redo: Redo2, 'refresh-cw': RefreshCw, repeat: Repeat, replace: Replace,
  'rotate-ccw': RotateCcw, 'rotate-cw': RotateCw, 'rows-2': Rows2, save: Save, scissors: Scissors, search: Search,
  send: Send, settings: Settings, share: Share, 'share-2': Share2, shapes: Shapes, shuffle: Shuffle,
  'sidebar-close': SidebarClose, 'sliders-horizontal': SlidersHorizontal, smartphone: Smartphone, 'sort-asc': SortAsc,
  'sort-desc': SortDesc, sparkles: Sparkles, 'split-square-horizontal': SplitSquareHorizontal,
  'split-square-vertical': SplitSquareVertical, square: Square, 'square-pen': SquarePen, 'edit': SquarePen, star: Star,
  strikethrough: Strikethrough, sun: Sun, 'sun-moon': SunMoon, table: Table, 'table-2': Table2, tag: Tag, tags: Tags,
  terminal: Terminal, 'text-cursor-input': TextCursorInput, 'text-quote': TextQuote, timer: Timer,
  'toggle-left': ToggleLeft, trash: Trash, 'trash-2': Trash2, type: Type, underline: Underline, 'undo-2': Undo2,
  undo: Undo2, unlink: Unlink, upload: Upload, vault: Vault, video: Video, 'wand-2': Wand2, waypoints: Waypoints,
  workflow: Workflow, wrench: Wrench, x: X, 'zoom-in': ZoomIn, 'zoom-out': ZoomOut,
};

const cache = new Map<string, string>();

function escapeAttr(v: unknown): string {
  return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Inner SVG markup for an icon name, cached. */
export function iconMarkup(name: string): string {
  let s = cache.get(name);
  if (s !== undefined) return s;
  const node = ICONS[name];
  if (!node) {
    s = '<rect x="5" y="5" width="14" height="14" rx="3" stroke-dasharray="3 3"/>';
  } else {
    s = node
      .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(' ')}/>`)
      .join('');
  }
  cache.set(name, s);
  return s;
}

export function hasIcon(name: string): boolean {
  return name in ICONS;
}
