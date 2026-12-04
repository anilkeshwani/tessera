import type { Token } from 'markdown-it';
import { displayWidth } from '../logic/tableModel';
import { tableDisplayText } from './tableLayout';

export function styleStaticTables(tokens: Token[]): void {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'table_open') continue;
    const table = tokens[i], cells: { token: Token; col: number }[] = [], lengths: number[] = [];
    let col = 0;
    for (i++; i < tokens.length && tokens[i].type !== 'table_close'; i++) {
      const token = tokens[i];
      if (token.type === 'tr_open') col = 0;
      if (token.type !== 'th_open' && token.type !== 'td_open') continue;
      cells.push({ token, col });
      const text = tableDisplayText(tokens[i + 1]?.content ?? '');
      lengths[col] = Math.max(lengths[col] ?? 0, ...text.split('\n').map(displayWidth));
      col++;
    }
    table.attrJoin('class', 'md-table-static');
    for (const { token, col } of cells) {
      const length = lengths[col];
      token.attrJoin('style', `;--table-cell-min:${length <= 24 ? Math.max(1, length) : 13}ch`);
      if (length <= 24) token.attrJoin('class', 'md-table-label');
    }
  }
}
