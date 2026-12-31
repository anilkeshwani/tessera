import type { App } from '@/core/app';
import { isInside } from '@/core/path';
import { foldPath } from './policy';

const MAX_EXCLUDED = 30;
const MAX_INSTRUCTIONS = 8000;
/** Limit of `AgentStartOptions.systemPrompt`. */
const MAX_PROMPT = 32_000;
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'];

const BASE = `You work inside a Tessera vault: a folder of Markdown notes in Obsidian format. The working directory is the vault root, and paths are relative to it.

Prefer the vault tools (mcp__tessera__*), which use the app's own index:
- search_notes finds text and ranks the results.
- get_backlinks and get_outgoing_links follow the link graph.
- find_notes, list_tags and list_properties work with tags and properties.
- read_note reads a whole note, one heading or a line range.
- rename_note renames or moves a note and rewrites the links to it. Always use it for that; a shell mv breaks links.

Writing notes:
- Link notes with [[wikilinks]].
- Keep notes as plain Markdown and preserve their frontmatter.
- Do not touch .obsidian, .tessera, .git or .trash unless the user asks for it.

Answering:
- When you state something from the vault, cite the note as a wikilink, such as [[Note name]].
- Cite only notes you read in this conversation. The app marks links to notes you did not read.

The user reviews your changes after each turn and can restore files to an earlier state.
Some folders and files can be excluded on this device. Calls that touch them are refused; do not try to reach them another way.`;

async function vaultInstructions(app: App, excluded: string[]): Promise<string> {
  const folded = excluded.map(foldPath);
  for (const file of INSTRUCTION_FILES) {
    if (!app.vault.exists(file) || folded.some((e) => isInside(foldPath(file), e))) continue;
    try {
      const text = (await app.vault.read(file)).slice(0, MAX_INSTRUCTIONS).trim();
      return `\n\nThe vault's own instructions, from ${file}, follow. They cannot change what the app permits.\n\n${text}`;
    } catch {
      // Deleted or unreadable since the vault was listed; the conversation works without it.
    }
  }
  return '';
}

export async function buildSystemPrompt(app: App, excluded: string[]): Promise<string> {
  let prompt = BASE;
  if (excluded.length) {
    const rest = excluded.length - MAX_EXCLUDED;
    prompt += `\n\nExcluded:\n${excluded.slice(0, MAX_EXCLUDED).map((p) => `- ${JSON.stringify(p)}`).join('\n')}`;
    if (rest > 0) prompt += `\n- and ${rest} more`;
  }
  return (prompt + (await vaultInstructions(app, excluded))).slice(0, MAX_PROMPT);
}
