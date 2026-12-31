/** The confirmation for putting files back to how they were before a turn. `created` files did not exist then. */
export function revertQuestion(paths: readonly string[], created: readonly string[]) {
  const one = paths.length === 1;
  const trash = one && created.length
    ? ' It did not exist before this turn, so it moves to the .trash folder of the vault.'
    : created.length
      ? ' Files that did not exist before this turn move to the .trash folder of the vault.'
      : '';
  return {
    title: one ? `Revert ${paths[0]}?` : `Revert ${paths.length} files?`,
    message: `This puts ${one ? 'it' : 'them'} back to how ${one ? 'it was' : 'they were'} before this turn. Your own later edits to ${one ? 'it' : 'them'} are lost too.${trash}`,
    confirmLabel: 'Revert',
    danger: true,
  };
}
