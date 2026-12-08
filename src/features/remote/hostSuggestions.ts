/** Host aliases that contain what the user typed, without the one already typed in full. */
export function matchHosts(all: string[], typed: string, limit = 8): string[] {
  const q = typed.trim().toLowerCase();
  return all.filter((h) => h.toLowerCase().includes(q) && h !== typed.trim()).slice(0, limit);
}
