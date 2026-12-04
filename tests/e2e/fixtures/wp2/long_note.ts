/**
 * A synthetic long note for reading-view timing: about `lines` lines of headings, prose, lists,
 * tables and fenced code (one code block every ~40 lines). The content is invented.
 */
export function longNote(lines = 26_000): string {
  const words = ['river', 'lantern', 'quartz', 'meadow', 'signal', 'harbor', 'copper', 'orbit', 'fable', 'cedar', 'ember', 'prism', 'tundra', 'violet', 'atlas', 'beacon'];
  const sentence = (seed: number, n = 14): string => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(words[(seed * 7 + i * 3) % words.length]);
    out[0] = out[0][0].toUpperCase() + out[0].slice(1);
    return out.join(' ') + '.';
  };
  const out: string[] = ['---', 'title: Long synthetic note', 'tags: [perf, synthetic]', '---', ''];
  let section = 0;
  while (out.length < lines) {
    section++;
    out.push(`## Section ${section}: ${words[section % words.length]} notes`, '');
    out.push(`${sentence(section)} ${sentence(section + 1)} See [[Another note]] and #tag/${words[section % words.length]}.`, '');
    out.push(`- ${sentence(section + 2, 6)}`, `- ${sentence(section + 3, 8)}`, `  - nested ${words[section % 5]}`, '');
    out.push('```ts', `export function f${section}(x: number): number {`, `  const y = x * ${section};`, '  return y + 1;', '}', '```', '');
    if (section % 3 === 0) out.push('| Key | Value | Note |', '| --- | ---: | --- |', `| ${words[1]} | ${section} | ${sentence(section, 4)} |`, `| ${words[2]} | ${section * 2} | ${sentence(section + 5, 4)} |`, '');
    out.push(`> ${sentence(section + 4, 10)}`, '');
    out.push(`${sentence(section + 6, 20)} **${words[section % 7]}** and \`code ${section}\`.`, '');
    if (section % 10 === 0) out.push(`### Detail ${section}`, '', sentence(section + 9, 18), '');
  }
  return out.join('\n');
}

/** A long note that is mostly one top-level bullet list with nested code, like a clipped outline. */
export function longListNote(items = 4_000): string {
  const out: string[] = ['# Outline', ''];
  for (let i = 1; i <= items; i++) {
    out.push(`- Item ${i}: a point about topic ${i % 37} with **bold** text and a [[Link ${i % 50}]].`);
    out.push(`  - Detail ${i}.a with \`inline\` code`);
    if (i % 8 === 0) out.push('  ```js', `  console.log(${i});`, '  ```');
    out.push(`  - Detail ${i}.b`);
  }
  return out.join('\n');
}
