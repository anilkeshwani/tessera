import type { JSX } from 'solid-js';
import type { Section } from './rows';

export interface ChooseEvent {
  mod: boolean;
  alt: boolean;
  shift: boolean;
}

export interface QueryResult<T> {
  sections: Section<T>[];
  /** Candidates that matched the query (not capped by what is listed). */
  matches: number;
  /** Candidates in the scope before filtering. */
  total: number;
}

/** One scope's data source. The palette view owns input, scopes, rows and keys; a provider owns search, rendering and the action. */
export interface PaletteProvider<T = unknown> {
  query(query: string): QueryResult<T>;
  render(item: T, query: string): JSX.Element;
  choose(item: T, ev: ChooseEvent, query: string): void;
  emptyText: string;
  /** Plural noun for the footer count: "commands". */
  noun: string;
  hints: { key: string; label: string }[];
  dispose?(): void;
}

/** A key the user pressed while the palette module was loading, with its modifiers. */
export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type PaletteEvent = KeyLike | { text: string; isComposing: boolean };

/** Input snapshots and navigation keys in their original order while the chunk loads. */
export interface PaletteInit {
  events: PaletteEvent[];
}
