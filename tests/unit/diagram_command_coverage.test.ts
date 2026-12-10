// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { DIAGRAM_COMMANDS } from '../../src/features/diagrams/commandTable';
import { STOCK_ACTIONS } from '../../src/features/diagrams/stockActions';
import { loadIcons, hasIcon } from '../../src/ui/icons';
import { ACT_IDS } from '../../src/features/diagrams/index';
import { MENU_COMMAND_IDS } from '../../src/features/diagrams/ui/menus';

describe('diagram commands', () => {
  const ids = DIAGRAM_COMMANDS.map((c) => c.id.slice('diagrams:'.length));

  it('gives every command an action', () => {
    expect(ids.filter((id) => !ACT_IDS.includes(id))).toEqual([]);
  });

  it('lists only registered commands in the More menu', () => {
    expect(MENU_COMMAND_IDS.filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('maps stock commands to registered ids', () => {
    expect(Object.keys(STOCK_ACTIONS).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('uses only registered icons', async () => {
    await loadIcons();
    expect(DIAGRAM_COMMANDS.filter((c) => !hasIcon(c.icon)).map((c) => c.icon)).toEqual([]);
  });

  it('has unique ids', () => {
    expect(new Set(ids).size).toBe(ids.length);
  });
});
