import { describe, expect, it } from 'vitest';
import { layoutGraph, type GraphCommit } from '@/features/git/history/layoutGraph';

const c = (hash: string, ...parents: string[]): GraphCommit => ({ hash, parents });
const kinds = (r: { edges: { kind: string; lane: number }[] }) => r.edges.map((e) => `${e.kind}${e.lane}`).sort();

describe('layoutGraph', () => {
  it('keeps a linear history on lane 0', () => {
    const { rows, width } = layoutGraph([c('c', 'b'), c('b', 'a'), c('a')]);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(width).toBe(1);
    expect(kinds(rows[0])).toEqual(['out0']);
    expect(kinds(rows[1])).toEqual(['in0', 'out0']);
    expect(kinds(rows[2])).toEqual(['in0']);
    expect(new Set(rows.map((r) => r.color)).size).toBe(1);
  });

  it('opens a lane for a branch and closes it at the merge', () => {
    // m merges side (s) into main (b); both descend from base (a).
    const { rows } = layoutGraph([c('m', 'b', 's'), c('s', 'a'), c('b', 'a'), c('a')]);
    expect(rows[0].merge).toBe(true);
    expect(rows[0].lane).toBe(0);
    expect(kinds(rows[0])).toEqual(['out0', 'out1']);
    expect(rows[1].lane).toBe(1);
    expect(kinds(rows[1])).toEqual(['in1', 'out1', 'pass0']);
    expect(rows[2].lane).toBe(0);
    // b joins the lane that already waits for the base commit, so the base sits on lane 1.
    expect(kinds(rows[2])).toEqual(['in0', 'out1', 'pass1']);
    expect(rows[3].lane).toBe(1);
    expect(kinds(rows[3])).toEqual(['in1']);
    expect(rows[0].color).not.toBe(rows[0].edges.find((e) => e.kind === 'out' && e.lane === 1)!.color);
  });

  it('draws an octopus merge with one out edge per parent', () => {
    const { rows, width } = layoutGraph([c('m', 'a', 'b', 'c'), c('a', 'r'), c('b', 'r'), c('c', 'r'), c('r')]);
    expect(kinds(rows[0])).toEqual(['out0', 'out1', 'out2']);
    expect(width).toBe(3);
    expect(kinds(rows[2])).toEqual(['in1', 'out0', 'pass0', 'pass2']);
    expect(kinds(rows[3])).toEqual(['in2', 'out0', 'pass0']);
    expect(kinds(rows[4])).toEqual(['in0']);
    expect(rows[4].lane).toBe(0);
  });

  it('reuses freed lanes and handles several roots', () => {
    const { rows, state } = layoutGraph([c('x', 'a'), c('y'), c('a'), c('z')]);
    expect(rows.map((r) => r.lane)).toEqual([0, 1, 0, 0]);
    expect(kinds(rows[1])).toEqual(['pass0']);
    expect(state.waiting).toEqual([]);
  });

  it('draws a merge into an existing lane as an out edge to that lane', () => {
    // b's first parent a is already awaited on lane 1 by s.
    const { rows } = layoutGraph([c('s', 'a'), c('b', 'a'), c('a')]);
    expect(rows[1].lane).toBe(1);
    expect(kinds(rows[1])).toEqual(['out0', 'pass0']);
    expect(kinds(rows[2])).toEqual(['in0']);
  });

  it('continues across pages exactly as one pass does', () => {
    const log = [c('m', 'b', 's'), c('s', 'a'), c('b', 'a'), c('a', 'r'), c('r')];
    const whole = layoutGraph(log);
    for (let cut = 1; cut < log.length; cut++) {
      const first = layoutGraph(log.slice(0, cut));
      const second = layoutGraph(log.slice(cut), first.state);
      expect([...first.rows, ...second.rows]).toEqual(whole.rows);
      expect(second.state).toEqual(whole.state);
    }
  });

  it('does not mutate the state it continues from', () => {
    const first = layoutGraph([c('m', 'b', 's')]);
    const snap = JSON.stringify(first.state);
    layoutGraph([c('s', 'a')], first.state);
    expect(JSON.stringify(first.state)).toBe(snap);
  });

  it('keeps lines alive for parents beyond the loaded page', () => {
    const { state } = layoutGraph([c('b', 'a')]);
    expect(state.waiting).toEqual(['a']);
  });
});
