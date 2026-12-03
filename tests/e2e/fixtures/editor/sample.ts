import { MATH_IN_PARAGRAPH_NOTE, MATH_NOTE } from './math_note';

export const SAMPLE_NOTES: Record<string, string> = {
  'Welcome.md': `---
tags:
  - project
  - reading
status: draft
due: 2026-12-10
aliases:
  - Start here
---
# Field notes on tessellation

Tessera keeps **plain Markdown** files and renders them as you type. Links like [[Projects/Alpha|the alpha project]] and [[Missing note]] stay readable, and ==highlights== or ~~strikes~~ look the way they read. Inline \`code\`, a #project/alpha tag and an [external link](https://example.com) sit in the same line. %%A private comment.%%

## Lists and tasks

- Collect tile samples
- Compare grout colors
  - Warm gray
  - Sand
- [ ] Order the blue tiles
- [x] Measure the hallway

1. Sketch the pattern
2. Cut the border pieces
3. Lay the field

> [!tip] Grout first
> Mix a small batch and test it on a spare tile before committing.

> A plain blockquote keeps its quiet left rule.

| Tile | Size | Price |
| :-- | :-: | --: |
| Hex | 4 in | $3.20 |
| Penny | 1 in | $0.80 |

\`\`\`ts
export function area(w: number, h: number): number {
  return w * h;
}
\`\`\`

The area is $A = w \\times h$, and for the full room:

$$
A_{total} = \\sum_{i=1}^{n} w_i h_i
$$

---

A footnote reference[^1] points below. ^intro-block

[^1]: Tiles are usually sold by the box.
`,
  'Math.md': MATH_NOTE,
  'MathInParagraph.md': MATH_IN_PARAGRAPH_NOTE,
  'Projects/Alpha.md': `# Alpha\n\nThe first project.\n\n## Budget\n\nUnder control.\n`,
};
