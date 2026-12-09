import { lazyFeature } from '../lazyFeature';
import { installStartupGuard } from './startupGuard';

const isAge = (p: string | null) => !!p && /\.age$/i.test(p);

/** Eager stub: the encrypted note view and the commands. Everything else loads with the feature. */
export const encryptionLazyFeature = lazyFeature(
  { id: 'encryption', name: 'Encryption', description: 'Encrypt notes and lock folders with a password.', core: true },
  () => import('./index').then((m) => m.encryptionFeature),
  {
    commands: [
      { id: 'encryption:encrypt-note', name: 'Encryption: Encrypt this note', icon: 'lock', available: (app) => /\.md$/i.test(app.workspace.activeFile() ?? '') },
      { id: 'encryption:remove', name: 'Encryption: Remove encryption from this note', icon: 'lock', available: (app) => isAge(app.workspace.activeFile()) },
      { id: 'encryption:lock-folder', name: 'Encryption: Lock a folder', icon: 'lock' },
      { id: 'encryption:unlock', name: 'Encryption: Unlock', icon: 'lock-open' },
      { id: 'encryption:lock-all', name: 'Encryption: Lock all', icon: 'lock' },
      { id: 'encryption:change-password', name: 'Encryption: Change password', icon: 'lock' },
      { id: 'encryption:new-recovery-key', name: 'Encryption: Make a new recovery key', icon: 'lock' },
    ],
    views: [{ type: 'encrypted-note', extensions: ['age'], icon: 'lock', title: (s) => s.file?.replace(/^.*\/|(\.md)?\.age$/gi, '') || 'Locked note' }],
    tabs: [{ id: 'encryption', title: 'Encryption', icon: 'lock', order: 35, section: 'options' }],
    fileMenu: true,
    // Explorer badges and the idle timer need the feature as soon as a vault holds encrypted files.
    background: true,
    // Writes next to a lock file wait for the feature, so nothing plain lands in a lock during startup.
    eager: (app, lazy) => installStartupGuard(app.vault, () => lazy.ensure()),
  },
);
