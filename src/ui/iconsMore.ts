/**
 * Icons the first frame does not need: command palette entries, menus, dialogs, settings and
 * the inside of feature views. `icons.ts` loads this chunk right after first paint. Put an icon
 * in `icons.ts` instead when the shell can show it without any interaction.
 */
import type { IconNode } from 'lucide';
import {
  Activity, Archive, ArrowDown, ArrowDownAZ, ArrowDownToLine, ArrowDownUp, ArrowLeftToLine, ArrowRightToLine, ArrowUp,
  ArrowUpZA, Ban, BetweenHorizontalEnd, BetweenHorizontalStart, Binary, Book, BookOpen, Box, Braces, Brain,
  CaseSensitive, Check, CheckSquare, ChevronLeft, ChevronUp, Circle, CircleHelp, Clipboard, ClipboardCopy,
  ClipboardPaste, Clock, Columns2, Copy, Cpu, Download, Expand, ExternalLink, Eye, EyeOff, FastForward, FileDown,
  FileJson, FilePlus, FileUp, Filter, Flag, FoldVertical, FolderClosed, FolderInput, FolderTree, Funnel, Gauge,
  GitFork, Grid2x2, GripVertical, Heading1, Heading2, Heading3, Highlighter, Import, Kanban, Languages, Layers,
  LayoutGrid, LayoutTemplate, ListOrdered, ListPlus, ListTodo, Locate, LockOpen, LogOut, Map as MapIcon, Maximize,
  Maximize2, MessageSquare, MessageSquareQuote, MicVocal, Minimize2, Minus, Monitor, Moon, MoveRight, Music, Network,
  Palette, PanelBottom, Pause, Pencil, PencilLine, Pilcrow, PinOff, Play, Presentation, Printer, Puzzle, Quote, Regex,
  Repeat, Replace, Rewind, RotateCcw, RotateCw, Route, Rows2, Save, Scissors, Send, Shapes, Share, Share2, Shuffle,
  Sigma, SkipBack, SkipForward, Smartphone, SortAsc, SortDesc, SplitSquareHorizontal, SplitSquareVertical,
  SquareCheck, SquareCode, Star, Strikethrough, Sun, SunMoon, Superscript, Table, Tag, Terminal, TextCursor,
  TextCursorInput, TextSelect, Timer, ToggleLeft, Trash, Trash2, TriangleAlert, Underline, UnfoldVertical, Unlink,
  Upload, Vault, Wand2, WholeWord, Wrench
} from 'lucide';


export const MORE_ICONS: Record<string, IconNode> = {
  'triangle-alert': TriangleAlert, ban: Ban, 'file-json': FileJson, 'file-up': FileUp, 'case-sensitive': CaseSensitive, regex: Regex,
  'whole-word': WholeWord, 'text-cursor': TextCursor, 'text-select': TextSelect, 'between-horizontal-end':
  BetweenHorizontalEnd, 'between-horizontal-start': BetweenHorizontalStart, 'arrow-down-to-line': ArrowDownToLine,
  'arrow-right-to-line': ArrowRightToLine, 'arrow-left-to-line': ArrowLeftToLine, 'clipboard-paste': ClipboardPaste,
  maximize: Maximize, sigma: Sigma, 'square-code': SquareCode, 'square-check': SquareCheck, 'message-square-quote':
  MessageSquareQuote, superscript: Superscript, 'fold-vertical': FoldVertical, 'unfold-vertical': UnfoldVertical,
  'list-plus': ListPlus, 'clipboard-copy': ClipboardCopy, 'arrow-down-a-z': ArrowDownAZ, 'arrow-up-z-a': ArrowUpZA,
  binary: Binary, activity: Activity, archive: Archive, 'arrow-down': ArrowDown, 'arrow-down-up': ArrowDownUp,
  'arrow-up': ArrowUp, book: Book, 'book-open': BookOpen, box: Box, braces: Braces, brain: Brain, check: Check,
  'check-square': CheckSquare, 'chevron-left': ChevronLeft, 'chevron-up': ChevronUp, circle: Circle, 'circle-help':
  CircleHelp, 'help-circle': CircleHelp, clipboard: Clipboard, clock: Clock, 'columns-2': Columns2, copy: Copy, cpu:
  Cpu, download: Download, expand: Expand, 'external-link': ExternalLink, eye: Eye, 'eye-off': EyeOff, 'file-plus':
  FilePlus, filter: Filter, flag: Flag, 'folder-closed': FolderClosed, 'folder-input': FolderInput, 'folder-tree':
  FolderTree, funnel: Funnel, 'git-fork': GitFork, 'grid-2x2': Grid2x2, 'grip-vertical': GripVertical, 'heading-1':
  Heading1, 'heading-2': Heading2, 'heading-3': Heading3, highlighter: Highlighter, import: Import, kanban: Kanban,
  languages: Languages, layers: Layers, 'layout-grid': LayoutGrid, 'layout-template': LayoutTemplate, 'list-ordered':
  ListOrdered, 'list-todo': ListTodo, 'lock-open': LockOpen, 'log-out': LogOut, map: MapIcon, 'maximize-2': Maximize2,
  'message-square': MessageSquare, 'minimize-2': Minimize2, minus: Minus, monitor: Monitor, moon: Moon, 'move-right':
  MoveRight, music: Music, network: Network, palette: Palette, 'panel-bottom': PanelBottom, pencil: Pencil,
  'pencil-line': PencilLine, pilcrow: Pilcrow, 'pin-off': PinOff, play: Play, presentation: Presentation, printer:
  Printer, puzzle: Puzzle, quote: Quote, repeat: Repeat, replace: Replace, 'rotate-ccw': RotateCcw, 'rotate-cw':
  RotateCw, 'rows-2': Rows2, route: Route, save: Save, scissors: Scissors, send: Send, share: Share, 'share-2': Share2, shapes:
  Shapes, shuffle: Shuffle, smartphone: Smartphone, 'sort-asc': SortAsc, 'sort-desc': SortDesc,
  'split-square-horizontal': SplitSquareHorizontal, 'split-square-vertical': SplitSquareVertical, star: Star,
  strikethrough: Strikethrough, sun: Sun, 'sun-moon': SunMoon, table: Table, tag: Tag, terminal: Terminal,
  'text-cursor-input': TextCursorInput, timer: Timer, 'toggle-left': ToggleLeft, trash: Trash, 'trash-2': Trash2,
  underline: Underline, unlink: Unlink, upload: Upload, vault: Vault, 'wand-2': Wand2, wrench:
  Wrench, pause: Pause, 'skip-back': SkipBack, 'skip-forward': SkipForward, 'fast-forward': FastForward, rewind: Rewind,
  locate: Locate, 'mic-vocal': MicVocal, 'file-down': FileDown, gauge: Gauge,
};
