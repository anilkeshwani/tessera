// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { searchResult } from '@/features/bases/BaseView';
import type { EvalResult, ResultRow } from '@/features/bases/engine';

function row(basename: string, cell: string): ResultRow {
  return { file: { rec: { basename } }, cells: [cell] } as unknown as ResultRow;
}

function result(rows: ResultRow[]): EvalResult {
  return { rows, groups: null, summaries: [], summarizeRows: null } as unknown as EvalResult;
}

describe('database search', () => {
  const rows = [row('Résumé', 'Zoë'), row('Straße', 'plain'), row('Other', 'text')];

  it('ignores accents in the query and in the row text', () => {
    expect(searchResult(result(rows), 'resume').rows.map((r) => r.file.rec.basename)).toEqual(['Résumé']);
    expect(searchResult(result(rows), 'RÉSUMÉ').rows.length).toBe(1);
    expect(searchResult(result(rows), 'zoe').rows.length).toBe(1);
    expect(searchResult(result(rows), 'strasse').rows.length).toBe(1);
  });

  it('requires every word to match', () => {
    expect(searchResult(result(rows), 'resume zoe').rows.length).toBe(1);
    expect(searchResult(result(rows), 'resume plain').rows.length).toBe(0);
  });
});
