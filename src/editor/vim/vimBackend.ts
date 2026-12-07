import { VimUnavailableError, type VimBackend } from './vimLoader';

/** Replace the body with a wrapper around the Vim package once it is a dependency (docs/VIM_MODE.md). */
export function createVimBackend(): VimBackend {
  throw new VimUnavailableError('The Vim key bindings package is not installed in this build.');
}
