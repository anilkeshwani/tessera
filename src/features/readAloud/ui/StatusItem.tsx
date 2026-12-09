import { createSignal, onCleanup } from 'solid-js';
import { Icon } from '@/ui/Icon';
import type { ReadAloudRuntime } from '../runtime';
import { formatLeft, formatRate } from './format';

/** The status bar side of the player: what is being read and how long is left. Click to show or hide the player. */
export default function StatusItem(props: { runtime: ReadAloudRuntime }) {
  const rt = props.runtime;
  const ctl = rt.ctl;
  const [tick, setTick] = createSignal(0);
  const timer = setInterval(() => setTick((t) => t + 1), 1000);
  onCleanup(() => clearInterval(timer));
  const label = () => {
    tick();
    const state = ctl.status() === 'paused' ? 'Paused' : 'Reading';
    return `${state} ${ctl.noteTitle()}, ${formatLeft(ctl.secondsLeft())} left at ${formatRate(ctl.rate())}`;
  };
  return (
    <button
      type="button"
      class="ra-status"
      data-status={ctl.status()}
      aria-pressed={rt.expanded()}
      aria-label={`${label()}. ${rt.expanded() ? 'Hide' : 'Show'} the player`}
      title={rt.expanded() ? 'Hide the player' : 'Show the player'}
      onClick={() => rt.setExpanded(!rt.expanded())}
    >
      <Icon name={ctl.status() === 'paused' ? 'pause' : 'audio-lines'} size={13} />
      <span class="ra-status-left">{(tick(), formatLeft(ctl.secondsLeft()))}</span>
    </button>
  );
}
