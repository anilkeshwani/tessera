import { safeLink } from './frame/sanitize';

const PAGE_PREFIX = 'data:page/id,';
const ACTION_PREFIX = 'data:action/json,';
const MAX_LINK_LENGTH = 100_000;
const CONTROL = /[\u0000-\u001f\u007f]/;
const INVALID_XML_TEXT = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const RESERVED_PROPERTIES = new Set(['id', 'label', 'link', 'placeholders', 'tooltip', 'tags', 'xmlns']);
const XML_NAME = /^[A-Z_a-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02ff\u0370-\u037d\u037f-\u1fff\u200c-\u200d\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd][A-Z_a-z0-9.\-\u00b7\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u037d\u037f-\u1fff\u200c-\u200d\u203f-\u2040\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd]*$/u;

export function isPropertyName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 100 && XML_NAME.test(name) && !RESERVED_PROPERTIES.has(name);
}

export function isXmlText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100_000 && !INVALID_XML_TEXT.test(value);
}

export function isDiagramTag(tag: string): boolean {
  return tag.length > 0 && isXmlText(tag) && !/\s/.test(tag);
}

export type ActionTarget = { tags: string[]; cells?: string[] } | { cells: string[]; tags?: string[] };
export type VisibilityAction = 'toggle' | 'show' | 'hide';
export type LinkAction =
  | { type: 'open'; href: string }
  | { type: VisibilityAction | 'select'; target: ActionTarget };

export type LinkSpec =
  | { kind: 'none' }
  | { kind: 'url'; href: string }
  | { kind: 'page'; pageId: string }
  | { kind: 'action'; actions: LinkAction[]; title?: string };

export type ParsedLink = LinkSpec | { kind: 'unknown'; raw: string };

function pageIdOf(link: string): string | null {
  if (!link.startsWith(PAGE_PREFIX)) return null;
  const id = link.slice(PAGE_PREFIX.length);
  return id.trim() && !CONTROL.test(id) ? id : null;
}

function ordinaryLink(link: unknown): string | null {
  if (typeof link !== 'string' || CONTROL.test(link) || !isXmlText(link)) return null;
  const href = safeLink(link);
  return href && !/^data:|^[\\/]{2}/i.test(href) ? href : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTarget(value: unknown): value is ActionTarget {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => {
    const items = value[key];
    if (!Array.isArray(items) || !items.length) return false;
    if (key === 'tags') return items.every((tag) => typeof tag === 'string' && isDiagramTag(tag));
    return key === 'cells' && items.every((id) => typeof id === 'string' && id.trim() && !CONTROL.test(id));
  });
}

function decodeStep(step: unknown): LinkAction | null {
  if (!isRecord(step) || Object.keys(step).length !== 1) return null;
  const [type, value] = Object.entries(step)[0];
  if (type === 'open') {
    if (typeof value !== 'string') return null;
    const href = pageIdOf(value) ? value : ordinaryLink(value);
    return href ? { type, href } : null;
  }
  if ((type === 'toggle' || type === 'show' || type === 'hide' || type === 'select') && isTarget(value)) {
    return { type, target: value };
  }
  return null;
}

export function parseLinkAction(link: string | null | undefined): ParsedLink {
  if (link == null || !link.trim()) return { kind: 'none' };
  const unknown = { kind: 'unknown', raw: link } as const;
  if (link.length > MAX_LINK_LENGTH || !isXmlText(link)) return unknown;
  const trimmed = link.trim();
  const pageId = pageIdOf(trimmed);
  if (pageId !== null) return { kind: 'page', pageId };
  if (!trimmed.startsWith(ACTION_PREFIX)) {
    const href = ordinaryLink(link);
    return href ? { kind: 'url', href } : unknown;
  }

  try {
    const data: unknown = JSON.parse(trimmed.slice(ACTION_PREFIX.length));
    if (!isRecord(data) || Object.keys(data).some((key) => key !== 'title' && key !== 'actions') ||
        !Array.isArray(data.actions) || !data.actions.length ||
        ('title' in data && !isXmlText(data.title))) return unknown;

    const actions: LinkAction[] = [];
    for (const step of data.actions) {
      const action = decodeStep(step);
      if (!action) return unknown;
      actions.push(action);
    }
    return typeof data.title === 'string' ? { kind: 'action', actions, title: data.title } : { kind: 'action', actions };
  } catch {
    return unknown;
  }
}

export function buildLinkAction(spec: LinkSpec): string {
  let link: string;
  switch (spec.kind) {
    case 'none': return '';
    case 'url': link = spec.href.trim(); break;
    case 'page': link = PAGE_PREFIX + spec.pageId; break;
    case 'action':
      link = ACTION_PREFIX + JSON.stringify({
        actions: spec.actions.map((action) => action.type === 'open' ? { open: action.href } : { [action.type]: action.target }),
        ...(spec.title === undefined ? {} : { title: spec.title }),
      });
      break;
  }
  if (parseLinkAction(link).kind !== spec.kind) throw new Error('This link type is not supported.');
  return link;
}
