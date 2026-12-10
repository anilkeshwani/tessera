import { Suspense, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import type { Leaf } from '@/ui/api';
import type { GitStore, OpenDiffSpec } from '../api';
import { diagramSides } from './diagramSides';
import { diffSides } from './labels';
import { registerDiffNav } from './navigation';
import { openDiff } from './open';
import { lazyComponent } from '@/ui/lazyComponent';

const DiagramDiff = lazyComponent(() => import('@/features/diagrams/diff/DiagramDiff').then((m) => ({ default: m.DiagramDiff })));

export function DiagramDiffHost(props: { app: App; store: GitStore; leaf: Leaf; spec: OpenDiffSpec }): JSX.Element {
  const req = props.spec.request;
  const path = req.paths![0];
  const sides = diagramSides(props.app, props.store, req, { oldPath: props.spec.oldPath ?? path, newPath: path });
  const labels = diffSides(req);
  return (
    <Suspense fallback={<div class="lazy-placeholder" />}>
      <DiagramDiff
        app={props.app}
        readOld={sides.old}
        readNew={sides.new}
        oldLabel={labels.from}
        newLabel={labels.to}
        registerNav={(nav) => registerDiffNav(props.leaf, nav)}
        onShowXml={() => openDiff(props.app, { ...props.spec, text: true }, { target: 'tab' })}
      />
    </Suspense>
  );
}
