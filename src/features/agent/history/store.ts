import { createStore, del, get, set, update, type UseStore } from 'idb-keyval';
import { isAgentProvider } from '@/platform/agentNative';
import type { SessionSnapshot, TranscriptItem } from '../types';

export interface HistoryEntry {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  notePath?: string;
}

export interface HistoryStore {
  /** Newest first. */
  list(): Promise<HistoryEntry[]>;
  load(id: string): Promise<SessionSnapshot | null>;
  /** Without `notePath` the stored one stays. */
  save(snapshot: SessionSnapshot, notePath?: string): Promise<void>;
  remove(id: string): Promise<void>;
}

export const HISTORY_LIMIT = 100;
const RESULT_LIMIT = 2000;
const INDEX = 'index';
const record = (id: string) => `c:${id}`;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStringList = (v: unknown) => Array.isArray(v) && v.every(isString);

function parseIndex(value: unknown): HistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (e): e is HistoryEntry =>
      isObject(e) && isString(e.id) && isString(e.title) && isNumber(e.createdAt) && isNumber(e.updatedAt) && (e.notePath === undefined || isString(e.notePath)),
  );
}

function isItem(v: unknown): v is TranscriptItem {
  if (!isObject(v) || !isString(v.id)) return false;
  switch (v.kind) {
    case 'user':
    case 'assistant':
    case 'notice':
      return isString(v.text);
    case 'tool':
      return isString(v.name) && isString(v.status) && isObject(v.input) && (v.result === undefined || isString(v.result));
    case 'changes':
      return isString(v.from) && isString(v.to) && Array.isArray(v.files) && v.files.every((f) => isObject(f) && isString(f.path));
    default:
      return false;
  }
}

function parseSnapshot(v: unknown, id: string): SessionSnapshot | null {
  const ok =
    isObject(v) &&
    v.id === id &&
    (v.cliSessionId === null || isString(v.cliSessionId)) &&
    (v.provider === undefined || isAgentProvider(v.provider)) &&
    isString(v.title) &&
    isString(v.model) &&
    isNumber(v.createdAt) &&
    isNumber(v.updatedAt) &&
    Array.isArray(v.items) &&
    v.items.every(isItem) &&
    Array.isArray(v.reads) &&
    v.reads.every((r) => isObject(r) && isString(r.path)) &&
    isStringList(v.changed) &&
    (v.restoredPending === undefined || isStringList(v.restoredPending));
  return ok ? (v as unknown as SessionSnapshot) : null;
}

function trim(item: TranscriptItem): TranscriptItem {
  if (item.kind !== 'tool') return item;
  const { approval: _, ...rest } = item;
  return rest.result === undefined ? rest : { ...rest, result: rest.result.slice(0, RESULT_LIMIT) };
}

/** `vault` tells vaults on this device apart: `vaultIdentity(app)`. */
export function createHistoryStore(vault: string): HistoryStore {
  let db: UseStore | undefined;
  const store = () => (db ??= createStore(`tessera-agent-history:${vault}`, 'conversations'));
  const readIndex = async () => parseIndex(await get(INDEX, store()));

  /** One write at a time, so an older snapshot cannot land after a newer one. */
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }

  return {
    async list() {
      await queue;
      return (await readIndex()).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async load(id) {
      await queue;
      return parseSnapshot(await get(record(id), store()), id);
    },
    save(snapshot, notePath) {
      if (!snapshot.items.length) return Promise.resolve();
      const { id, title, createdAt, updatedAt } = snapshot;
      const value: SessionSnapshot = { ...snapshot, items: snapshot.items.map(trim) };
      return enqueue(async () => {
        const prior = (await readIndex()).find((e) => e.id === id);
        if (prior && prior.updatedAt > updatedAt) return;
        await set(record(id), value, store());
        let dropped: HistoryEntry[] = [];
        // `update` is one transaction, so a second window cannot lose this entry.
        await update<unknown>(
          INDEX,
          (old) => {
            const all = parseIndex(old);
            const path = notePath ?? all.find((e) => e.id === id)?.notePath;
            const next = [{ id, title, createdAt, updatedAt, ...(path ? { notePath: path } : {}) }, ...all.filter((e) => e.id !== id)].sort((a, b) => b.updatedAt - a.updatedAt);
            dropped = next.slice(HISTORY_LIMIT);
            return next.slice(0, HISTORY_LIMIT);
          },
          store(),
        );
        for (const e of dropped) await del(record(e.id), store());
      });
    },
    remove(id) {
      return enqueue(async () => {
        await update<unknown>(INDEX, (old) => parseIndex(old).filter((e) => e.id !== id), store());
        await del(record(id), store());
      });
    },
  };
}
