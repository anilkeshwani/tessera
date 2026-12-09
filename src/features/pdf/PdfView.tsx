import { onCleanup, onMount } from 'solid-js';
import type { App } from '@/core/app';
import type { ViewProps } from '@/ui/api';
import { openPdf } from './engine';

export function PdfView(props: ViewProps & { app: App }) {
  let host!: HTMLDivElement;
  let disposed = false;
  onMount(async () => {
    const file = props.leaf.viewState().file;
    if (!file) return;
    const doc = await openPdf(await props.app.vault.readBinary(file));
    onCleanup(() => void doc.loadingTask.destroy());
    if (disposed) return;
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    canvas.width = vp.width;
    canvas.height = vp.height;
    host.append(canvas);
    await page.render({ canvas, viewport: vp }).promise;
  });
  onCleanup(() => (disposed = true));
  return <div ref={host} class="pdf-view" />;
}
