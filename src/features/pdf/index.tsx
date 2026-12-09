import type { Feature } from '@/core/app';
import { PdfView } from './PdfView';
import './pdf.css';

export const pdfFeature: Feature = {
  id: 'pdf',
  name: 'PDF reader',
  description: 'Reads, searches and annotates PDF files.',
  core: true,
  setup(app) {
    const offs = [app.workspace.registerView({ type: 'pdf', icon: 'file-text', extensions: ['pdf'], component: (p) => <PdfView {...p} app={app} /> })];
    return () => offs.forEach((o) => o());
  },
};
