# Typed links

A typed link says how two notes relate, for example that one note supports or refutes another. The type lives in the note as plain Markdown, so Obsidian and other tools still read the link as an ordinary link.

## Writing a typed link

Put the type in front of the link as an inline field, the `key:: value` syntax that Dataview also uses:

```markdown
supports:: [[Claim]]
- refutes:: [[Old theory]], [[Other theory]]
The data agree [supports:: [[Claim]]] with the model (part of:: [[Study]]).
```

- At the start of a line (after any list marker, task box or quote marker), the field runs to the end of the line.
- In square brackets or parentheses, the field can sit anywhere in a sentence and ends at the closing bracket.
- One key can type several links, separated by commas or spaces.
- The value must consist of links only. `supports:: see [[Claim]]` stays an untyped link.
- `::` needs a space after it, so text such as `std::vector` is never a field.
- Wikilinks and Markdown links can be typed; embeds cannot.
- Fields inside code blocks, inline code, comments and math are ignored.

A frontmatter property whose value is a link, or a list of links, types those links with the property name:

```yaml
---
supports: "[[Claim]]"
related:
  - "[[Note A]]"
  - "[[Note B]]"
---
```

Links inside longer text values (`note: "see [[A]]"`) and inside nested properties stay untyped.

## Type names

Type names are up to 64 characters long and may contain letters, digits and spaces as well as `-` and `_`. They are case-insensitive: `Supports::` and `supports::` are the same type, shown in lowercase. Links without a field or property stay untyped.

Each type gets a color from the theme's palette (blue, orange, purple, green, pink, cyan, red, yellow), picked from its name, so a type has the same color everywhere. Two types can share a color; the graph legend tells them apart.

## Where types show

In the backlinks and outgoing links panes, each typed link has a chip with its type. When the note has typed links, chips under the filter box narrow the list to one type.

The graph draws typed links in their type's color. The Link types section of the graph settings pane lists each type with its link count and a switch that hides its links. Hiding a type changes only what is drawn, so the layout stays put.

In search, `linktype:supports` finds notes with a `supports` link, `linktype:supports:[[Note]]` narrows to links pointing at Note, `linktype:*` finds notes with any typed link and `backlinktype:supports` finds the notes such links point at. See section 5 of `docs/VAULT_FORMAT_REFERENCE.md`.

In the editor, live preview shows the `key::` of a typed link as a muted label in the type's color. The text stays editable.

Renaming a note rewrites only the link text, so the field key and the type are kept.
