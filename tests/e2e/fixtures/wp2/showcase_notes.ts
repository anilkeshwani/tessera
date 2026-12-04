/**
 * Invented notes that exercise every element the editor and reading view style: headings, inline
 * marks, links, tags, footnotes, lists, tasks, quotes, callouts, tables, code, images, embeds,
 * raw HTML and rules. Used by the WP2 parity and screenshot specs.
 */

/** Title shown: the first heading differs from the file name. Has properties. */
export const FIELD_GUIDE = `---
title: Field guide to tide pools
tags: [ocean, field-notes]
status: draft
rating: 4
created: 2026-03-12
aliases: [Tide pools]
---

Tide pools form where the sea leaves pockets of water behind at low tide. This guide collects what to look for, how to move between pools without harm and how to record what you find. The notes are written for a first visit and assume nothing beyond curiosity and a pair of shoes with good grip.

## Before you go

Check the tide table the night before and plan to arrive **an hour before low tide**. Bring a *small notebook*, a ==hand lens== and a towel. Leave ~~the bucket~~ at home: animals stay in their pools. Read [[Linked note]] for the checklist, skim [[Unwritten page]] later, and see the [shore guide](https://example.org/shore) for maps. Inline code such as \`tide --low 0.4m\` marks commands. Tagged #ocean and #field/tides for later.[^1]

### What to bring

- Shoes with grip, because the rocks are slick with algae and barnacles cut through thin soles faster than you expect on a first visit
- A hand lens
  - Ten times magnification is plenty
    - Keep it on a lanyard
- A field notebook

1. Arrive early
2. Walk the upper zone first
3. Work down as the water drops

- [ ] Print the tide table
- [x] Pack the hand lens
- [ ] Charge the camera, and check the spare battery too, since cold mornings drain it faster than the gauge suggests

#### Zones

The shore has bands. Each band holds animals that tolerate a certain time out of water.

##### Upper zone

Periwinkles and barnacles.

###### Splash zone

Lichens and the occasional limpet.

> Move slowly. Most of what lives here is small, still and the same color as the rock, and it reveals itself only to people who wait.

> [!tip] Look under ledges
> The shaded undersides of rocks hold sponges and sea squirts that dry out in the sun.

> [!warning] Rogue waves
> Never turn your back on the sea.

## Records

| Species | Zone | Count | Notes |
| --- | --- | ---: | --- |
| Periwinkle | Upper | 48 | Clustered in cracks |
| Ochre star | Lower | 3 | One purple, two orange |
| Anemone | Middle | 12 | Closed at low water |

| Date | Site | Low tide | Water | Air | Wind | Visibility | Observer | Species seen | Highlight of the day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-03-12 | North cove | 0.4 m | 11 C | 14 C | Light | Good | A. Rivera | 14 | Nudibranch under the second ledge |
| 2026-03-19 | South reef | 0.2 m | 12 C | 16 C | Calm | Excellent | J. Okafor | 19 | Octopus den near the channel |

---

## Code

\`\`\`ts
export function lowTide(heights: number[]): number {
  // The smallest height in the series, in meters.
  return Math.min(...heights);
}
\`\`\`

\`\`\`python
def species_per_zone(rows):
    return {zone: sum(1 for r in rows if r.zone == zone) for zone in {"upper", "middle", "lower"}}  # a deliberately long line that scrolls sideways in reading view
\`\`\`

\`\`\`plantuml
@startuml
Visitor -> Pool : looks
@enduml
\`\`\`

## Images

![Shoreline at dusk](wp2/shoreline.png)

A small inline icon ![icon|24](wp2/shoreline.png) sits in the text.

![[shoreline.png|320]]

![Broken remote image](https://images.invalid/tidepool.jpg)

![[Missing sketch]]

## Raw HTML

<div class="note-box"><span style="color: red">Inline styled text</span> inside a raw HTML block.</div>

Text with <span class="x">a span</span>, <kbd>Ctrl</kbd> and <sub>sub</sub>script.

[^1]: Tags group notes across folders.
`;

/** Title hidden: the first block is an h1 equal to the file name. */
export const SHOWCASE = `# Showcase

The first heading repeats the file name, so the inline title stays hidden in both views.

## A short section

Plain paragraph text that runs long enough to wrap onto a second line at the reading measure, so line length and leading can be judged at a glance.
`;

export const LINKED = `# Linked note

A short note that the field guide links to. It exists so the link resolves and the hover card has something to show.

## Checklist

- Tide table
- Shoes
`;
