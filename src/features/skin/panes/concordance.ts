import { createSignal, onCleanup, type Accessor } from 'solid-js';
import { watchLayout } from '@/core/skin/layout';
import './panes.css';

/**
 * True while `searchResults: concordance` is on. The stylesheet fits the line to the pane width, so
 * the narrow sidebar uses the same layout as a wide pane. Call inside a component.
 */
export function createConcordance(): Accessor<boolean> {
  const [on, setOn] = createSignal(false);
  const unwatch = watchLayout('searchResults', (v) => setOn(v === 'concordance'));
  onCleanup(unwatch);
  return on;
}
