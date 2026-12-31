import path from 'node:path';
import { type AgentProvider, type AgentStartOptions, isAgentEffort, isAgentModel, isAgentProvider } from '../../src/platform/agentNative';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Other providers name sessions their own way. No leading dash, so an id can never read as a flag. */
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CHECKPOINT = /^[0-9a-f]{40,64}$/;

/** A normalized vault-relative path: no absolute form and no empty, `.` or `..` segments. */
export function validateRelPath(v: unknown, what = 'path'): string {
  if (typeof v !== 'string' || !v || v.length > 1000 || v.includes('\0') || path.isAbsolute(v) || v.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    throw new TypeError(`${what} must be a normalized vault-relative path`);
  }
  return v;
}

export function validateExclude(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 500) throw new TypeError('exclude must be an array of at most 500 paths');
  return Array.from(v, (p) => validateRelPath(p, 'exclude entry'));
}

export function validateCliPath(v: unknown): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || v.includes('\0') || !path.isAbsolute(v)) throw new TypeError('cliPath must be an absolute path');
  return v;
}

/** Absent means Claude Code. */
export function validateProvider(v: unknown): AgentProvider {
  if (v === undefined) return 'claude';
  if (!isAgentProvider(v)) throw new TypeError('unknown agent provider');
  return v;
}

export function validatePathList(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 200) throw new TypeError('paths must be an array of at most 200 paths');
  return Array.from(v, (p) => {
    if (typeof p !== 'string' || p.length > 4096 || p.includes('\0') || !path.isAbsolute(p)) throw new TypeError('each path must be an absolute path of at most 4,096 characters');
    return p;
  });
}

export function validateCheckpointId(v: unknown): string {
  if (typeof v !== 'string' || !CHECKPOINT.test(v)) throw new TypeError('not a checkpoint id');
  return v;
}

export function validateStartOptions(raw: unknown): AgentStartOptions {
  if (typeof raw !== 'object' || raw === null) throw new TypeError('options must be an object');
  const o = raw as Record<string, unknown>;
  const flag = (k: string): boolean => {
    if (typeof o[k] !== 'boolean') throw new TypeError(`${k} must be a boolean`);
    return o[k] as boolean;
  };
  if (typeof o.vaultId !== 'string') throw new TypeError('vaultId must be a string');
  const provider = validateProvider(o.provider);
  if (o.model !== undefined && o.model !== '' && !isAgentModel(o.model)) throw new TypeError('invalid model');
  if (o.effort !== undefined && !isAgentEffort(o.effort)) throw new TypeError('effort must be low, medium or high');
  if (o.resume !== undefined && (typeof o.resume !== 'string' || !(provider === 'claude' ? UUID : SESSION).test(o.resume))) throw new TypeError('resume must be a session id');
  if (typeof o.systemPrompt !== 'string' || o.systemPrompt.length > 32_000 || o.systemPrompt.includes('\0')) throw new TypeError('systemPrompt must be a string of at most 32,000 characters');
  const exclude = validateExclude(o.exclude);
  const cliPath = validateCliPath(o.cliPath);
  return {
    vaultId: o.vaultId,
    ...(o.provider === undefined ? {} : { provider }),
    ...(o.model ? { model: o.model } : {}),
    ...(o.effort ? { effort: o.effort } : {}),
    ...(o.resume ? { resume: o.resume as string } : {}),
    exclude,
    allowShell: flag('allowShell'),
    allowWeb: flag('allowWeb'),
    readOnly: flag('readOnly'),
    sandboxShell: flag('sandboxShell'),
    systemPrompt: o.systemPrompt,
    ...(cliPath ? { cliPath } : {}),
  };
}
