import { copyText, read, type Ctx } from './ctx';
import { pick, promptValid } from './pick';
import { tagItems } from './refs';
import { validateRefName } from './validate';
import { pickAction } from './actions';
import { checkoutRef } from './branch';

async function pickTag(ctx: Ctx, placeholder: string): Promise<string> {
  const tags = await read(ctx, (g, id) => g.tags(id));
  return pick(ctx.app, { placeholder, items: tagItems(tags ?? []), emptyText: 'This repository has no tags' });
}

/** A lightweight tag when the message is left empty, an annotated one otherwise. */
export async function createTag(ctx: Ctx, ref?: string): Promise<void> {
  const name = await promptValid(ctx.app, { title: ref ? `New tag at ${ref.slice(0, 7)}` : 'New tag', placeholder: 'Tag name', confirmLabel: 'Next', validate: validateRefName });
  if (!name) return;
  const message = await promptValid(ctx.app, {
    title: 'Tag message (leave empty for a lightweight tag)',
    placeholder: 'Message',
    confirmLabel: 'Create tag',
    allowEmpty: true,
    validate: () => null,
  });
  if (message === null) return;
  await ctx.store.run(`Creating tag ${name}...`, (g, id) => g.createTag(id, name, { ref, message: message || undefined }));
}

export async function deleteTag(ctx: Ctx, name?: string): Promise<void> {
  const tag = name ?? (await pickTag(ctx, 'Select a tag to delete'));
  const sure = await ctx.app.ui.confirm({ title: `Delete tag ${tag}?`, message: 'Only the local tag is removed.', confirmLabel: 'Delete tag', danger: true });
  if (!sure) return;
  await ctx.store.run(`Deleting tag ${tag}...`, (g, id) => g.deleteTag(id, tag));
}

export async function pushTags(ctx: Ctx): Promise<void> {
  await ctx.store.run('Pushing tags...', (g, id) => g.push(id, { tags: true }));
}

/** The tag list with a follow-up menu for the chosen tag. */
export async function tagList(ctx: Ctx): Promise<void> {
  const tag = await pickTag(ctx, 'Tags');
  const action = await pickAction(ctx.app, tag, [
    { value: 'checkout', title: 'Check out (detached)', icon: 'git-fork' },
    { value: 'copy', title: 'Copy tag name', icon: 'copy' },
    { value: 'delete', title: 'Delete tag...', icon: 'trash-2' },
  ]);
  if (action === 'checkout') await checkoutRef(ctx, tag);
  else if (action === 'copy') await copyText(ctx.app, tag, 'Copied the tag name');
  else await deleteTag(ctx, tag);
}
