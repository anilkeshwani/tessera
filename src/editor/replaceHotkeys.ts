/** Mod+H is Hide on macOS and iOS keyboards, so Apple platforms bind replace to Mod+Alt+F only. */
export function replaceHotkeys(isApple: boolean): string[] {
  return isApple ? ['Mod+Alt+f'] : ['Mod+Alt+f', 'Mod+h'];
}
