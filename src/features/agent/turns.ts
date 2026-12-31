import { createSignal } from 'solid-js';

/** One turn, from before its first checkpoint until after its last. */
export interface LoggedTurn {
  /** Another agent had a turn at some moment of this one. */
  readonly overlapped: boolean;
  /** Conversation notes the app wrote meanwhile. They are not the work of an agent. */
  readonly savedNotes: ReadonlySet<string>;
  end(): void;
}

/** The turns of all agents of a window. They work on the same files, so one turn can list the edits of another. */
export interface TurnLog {
  begin(): LoggedTurn;
  savedNote(path: string): void;
  /** Reactive. Also true for a closed agent, until its process has ended and its last checkpoint is taken. */
  running(): boolean;
  /** Throws while a turn runs, because a revert would change files under it. */
  assertIdle(): void;
  /** Runs `fn`, which puts files back. Rejects while a turn runs, and no message is sent until it is done. */
  revert<T>(fn: () => Promise<T>): Promise<T>;
  reverting(): boolean;
}

export function createTurnLog(): TurnLog {
  const open = new Set<{ overlapped: boolean; savedNotes: Set<string> }>();
  const [running, setRunning] = createSignal(false);
  let reverts = 0;
  const assertIdle = () => {
    if (open.size) throw new Error('Files cannot be reverted while an agent is working.');
  };
  return {
    begin() {
      const turn = {
        overlapped: open.size > 0,
        savedNotes: new Set<string>(),
        end() {
          open.delete(turn);
          setRunning(open.size > 0);
        },
      };
      for (const other of open) other.overlapped = true;
      open.add(turn);
      setRunning(true);
      return turn;
    },
    savedNote(path) {
      for (const turn of open) turn.savedNotes.add(path);
    },
    running,
    assertIdle,
    async revert(fn) {
      assertIdle();
      reverts++;
      try {
        return await fn();
      } finally {
        reverts--;
      }
    },
    reverting: () => reverts > 0,
  };
}
