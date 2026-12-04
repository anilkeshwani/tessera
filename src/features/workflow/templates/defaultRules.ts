import { dirname, isInside, normalizePath } from '@/core/path';
import type { DefaultTemplateRule, Settings, SettingsStore } from '@/core/settings';

export interface TemplateMatch {
  template: string;
  label: string;
  ruleId?: string;
}

export function templateRules(config: Settings['templates']): DefaultTemplateRule[] {
  return Array.isArray(config.rules) ? config.rules.filter((r) => r && typeof r.folder === 'string' && typeof r.template === 'string') : [];
}

export function matchDefaultTemplate(config: Settings['templates'], path: string, override?: string): TemplateMatch | null {
  if (typeof override === 'string' && override.trim()) return { template: normalizePath(override.trim()), label: 'Database view template' };
  const parent = dirname(normalizePath(path)).toLowerCase();
  let winner: DefaultTemplateRule | undefined;
  let depth = -1;
  for (const rule of templateRules(config)) {
    if (!rule.enabled || !rule.template.trim()) continue;
    const folder = normalizePath(rule.folder);
    if (folder.length > depth && isInside(parent, folder.toLowerCase())) {
      winner = rule;
      depth = folder.length;
    }
  }
  if (winner) return { template: normalizePath(winner.template.trim()), label: `Folder rule "${winner.folder || '/'}"`, ruleId: winner.id };
  const fallback = typeof config.defaultTemplate === 'string' ? config.defaultTemplate.trim() : '';
  return fallback ? { template: normalizePath(fallback), label: 'Vault default' } : null;
}

export function renamedPath(path: string, from: string, to: string): string {
  const normalized = normalizePath(path);
  return normalized && isInside(normalized.toLowerCase(), from.toLowerCase()) ? to + normalized.slice(from.length) : path;
}

export function renameTemplateRules(settings: SettingsStore, from: string, to: string): void {
  const config = settings.store.templates;
  const rules = templateRules(config);
  let changed = false;
  const next = rules.map((rule) => {
    const folder = renamedPath(rule.folder, from, to);
    const template = renamedPath(rule.template, from, to);
    if (folder === rule.folder && template === rule.template) return rule;
    changed = true;
    return { ...rule, folder, template };
  });
  const folder = renamedPath(config.folder, from, to);
  const fallback = renamedPath(config.defaultTemplate ?? '', from, to);
  if (changed || folder !== config.folder || fallback !== (config.defaultTemplate ?? '')) {
    settings.set('templates', {
      ...config, folder,
      ...(changed ? { rules: next } : {}),
      ...(fallback !== config.defaultTemplate && config.defaultTemplate !== undefined ? { defaultTemplate: fallback } : {}),
    });
  }
}
