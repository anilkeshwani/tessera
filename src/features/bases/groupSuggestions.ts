import { yieldTask } from '@/core/yieldTask';
import { toStr, type ResultRow } from './engine';
import type { ColumnInfo } from './layout';

const PRIORITY: Record<string, number> = { select: 0, tags: 1, checkbox: 2, multiselect: 3, text: 4 };

export async function suggestGroups(infos: ColumnInfo[], rows: ResultRow[], cancelled: () => boolean): Promise<ColumnInfo[]> {
  const limit = Math.min(30, Math.floor(rows.length / 2));
  if (!limit) return [];
  const choices = infos.filter((i) => i.type in PRIORITY).sort((a, b) => PRIORITY[a.type] - PRIORITY[b.type]);
  const out: ColumnInfo[] = [];
  let start = performance.now();
  for (const info of choices) {
    const distinct = new Set<string>();
    for (let index = 0; index < rows.length; index++) {
      if (cancelled()) return [];
      const value = rows[index].cells[info.index];
      if (value != null && value !== '') distinct.add(toStr(value));
      if (distinct.size > limit) break;
      if (index % 128 === 0 && performance.now() - start > 4) {
        await yieldTask();
        start = performance.now();
      }
    }
    if (distinct.size && distinct.size <= limit) out.push(info);
    if (out.length === 4) break;
  }
  return out;
}
