import type { Feature } from '@/core/app';
import { AttachmentsView } from './AttachmentsView';

export const attachmentsFeature: Feature = {
  id: 'attachments', name: 'Attachments', description: 'Find unused and missing attachments.',
  setup(app) {
    const view = app.workspace.registerView({ type: 'attachments', icon: 'paperclip', title: () => 'Attachments', component: () => <AttachmentsView app={app} /> });
    const command = app.commands.register({ id: 'attachments:find-unused', name: 'Attachments: find unused attachments', icon: 'paperclip', run: () => { app.workspace.openView('attachments'); } });
    return () => { command(); view(); };
  },
};
