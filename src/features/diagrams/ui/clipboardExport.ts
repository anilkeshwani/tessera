import { dataUrlToBytes } from '../fileFormats';
import { checkedExportSvg } from '../printDocument';
import type { DiagramSession } from '../session';

const labels = { png: 'PNG', svg: 'SVG', text: 'text' } as const;

export async function copyAs(session: DiagramSession, kind: keyof typeof labels): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    throw new Error('Clipboard writing is unavailable.');
  }

  try {
    const nativeSvg = kind === 'svg' && ClipboardItem.supports?.('image/svg+xml');
    const data = session.engine.call('clipboardData', kind).then((value: unknown) => {
      if (typeof value !== 'string') throw new Error('The clipboard data is invalid.');
      if (kind === 'png' && !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
        throw new Error('The clipboard image is not a PNG.');
      }
      if (kind === 'svg') {
        if (!value.startsWith('<svg') && !value.startsWith('<?xml')) throw new Error('The clipboard image is not an SVG.');
        checkedExportSvg(value, 'Clipboard');
      }
      return value;
    });
    // Start the write during the command's user gesture, before the frame replies.
    const entries: Record<string, Promise<Blob>> = kind === 'png' ? {
      'image/png': data.then((value) => new Blob([new Uint8Array(dataUrlToBytes(value))], { type: 'image/png' })),
    } : {
      'text/plain': data.then((value) => new Blob([value], { type: 'text/plain' })),
    };
    if (nativeSvg) {
      entries['image/svg+xml'] = data.then((value) => new Blob([value], { type: 'image/svg+xml' }));
    }
    const blobs = Promise.all(Object.values(entries));
    void blobs.catch(() => {});
    await Promise.all([blobs, navigator.clipboard.write([new ClipboardItem(entries)])]);
  } catch {
    throw new Error(`Could not copy the diagram as ${labels[kind]}.`);
  }

  session.app.ui.notice(`Copied as ${labels[kind]}.`);
}
