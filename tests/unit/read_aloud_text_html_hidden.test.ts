import { expect, it } from 'vitest';
import { prepareNote } from '@/features/readAloud/text/prepare';

const speech = (source: string) => prepareNote(source).map((u) => u.speech).join(' | ');

it('does not read script or style contents in an HTML block', () => {
  const said = speech('Before the block.\n\n<script>\nconst secret = "token";\nalert(secret);\n</script>\n\n<style>\n.a { color: red; }\n</style>\n\nAfter the block.');
  expect(said).toContain('Before the block.');
  expect(said).toContain('After the block.');
  expect(said).not.toMatch(/secret|token|alert|color|red/);
});

it('does not read elements hidden by attribute or inline style', () => {
  const said = speech('Shown text <span hidden>hidden words</span> and more <span style="display: none">invisible words</span> here.\n\n<div style="color:blue;display:none">\n\nnested <b>bold</b> block\n\n</div>\n\nLast line.');
  expect(said).toContain('Shown text');
  expect(said).toContain('and more');
  expect(said).toContain('Last line.');
  expect(said).not.toMatch(/hidden words|invisible|bold|nested/);
});

it('still reads visible inline HTML', () => {
  expect(speech('A <b>bold</b> and <span style="color: red">red</span> word.')).toBe('A bold and red word.');
});
