import { lazy, Suspense, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import type { Leaf } from '@/ui/api';
import type { GitDiffRequest } from '@/platform/gitNative';
import type { GitStore, OpenDiffSpec } from '../api';
import { diffSides } from './labels';
import { registerDiffNav } from './navigation';
import { openDiff } from './open';

const DiagramDiff = lazy(() => import('@/features/diagrams/diff/DiagramDiff').then((m) => ({ default: m.DiagramDiff })));

type Read = () => Promise<string | null>;

/** The text of each side, from the index, a commit or the vault, as the text diff would compare them. */
export function diagramSides(app: App, store: GitStore, req: GitDiffRequest): { old: Read; new: Read } {
  const repoPath = req.paths![0];
  const git = (ref: string): Read => () => store.native?.showFile(store.vaultId, ref, repoPath) ?? Promise.resolve(null);
  const vault: Read = async () => {
    const p = store.toVaultPath(repoPath);
    if (!p || !app.vault.get(p)) return null;
    return app.vault.read(p);
  };
  switch (req.kind) {
    case 'worktree':
      return { old: git(''), new: vault };
    case 'staged':
      return { old: git('HEAD'), new: git('') };
    case 'head':
      return { old: git('HEAD'), new: vault };
    case 'commit':
    case 'stash':
      return { old: git(`${req.ref}~1`), new: git(req.ref!) };
    case 'range':
      return { old: git(req.from!), new: git(req.to!) };
  }
}

export function DiagramDiffHost(props: { app: App; store: GitStore; leaf: Leaf; spec: OpenDiffSpec }): JSX.Element {
  const req = props.spec.request;
  const sides = diagramSides(props.app, props.store, req);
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
