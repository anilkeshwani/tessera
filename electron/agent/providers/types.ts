import type { AgentStartOptions } from '../../../src/platform/agentNative';

/**
 * A translator sits between a provider's CLI and the renderer. The renderer speaks one dialect, the
 * JSON lines of Claude Code's stream-json mode, so the session, policy and tools stay the same for
 * every provider. A translator turns the provider's own protocol into that dialect and back.
 */
export interface TranslatorIo {
  /** Writes one line to the CLI's stdin. */
  toChild(line: string): void;
  /** Hands the renderer one line in the Claude dialect. */
  toRenderer(line: string): void;
  /** Reports text for the pane's error area, as stderr does. */
  warn(text: string): void;
}

export interface Translator {
  /** Called once the process runs. */
  start(): void;
  /** One line the CLI printed on stdout. */
  childLine(line: string): void;
  /** One line the renderer wrote, in the Claude dialect. */
  rendererLine(line: string): void;
  /** The process ended or was replaced. Releases servers and timers. */
  dispose(): void;
}

export interface ProviderContext {
  opts: AgentStartOptions;
  /** Absolute path of the vault folder, the CLI's working directory. */
  vaultRoot: string;
  /** Real path of the vault folder. */
  realRoot: string;
  /** The user's environment, which the CLI runs with. */
  env?: NodeJS.ProcessEnv;
  /** Folder of the app's own data. */
  dataDir?: string;
}

export const usesShell = ({ allowShell, readOnly }: AgentStartOptions) => allowShell && !readOnly;

export interface ProviderLaunch {
  args: string[];
  /** Variables added to the user's environment for this process. */
  env?: Record<string, string>;
  /** Absent for a CLI that already speaks the Claude dialect. */
  translator?: (io: TranslatorIo) => Translator;
  /** Runs when the process has ended, after the translator is disposed. */
  cleanup?: () => void;
}

export interface ProviderDefinition {
  /** Program names to look for on PATH, in order. */
  commands: string[];
  /** Folders to try after PATH, with `~` for the home folder. */
  fallbacks: string[];
  /** Arguments that print the version. */
  versionArgs: string[];
  /**
   * False when the CLI can read files in ways the app cannot rule out, so it must not start while
   * anything is excluded or locked.
   */
  protectsExclusions: boolean;
  /** Why the provider cannot be used on this computer, such as a missing login, whatever program is found. */
  unavailable?(): string | undefined;
  launch(ctx: ProviderContext): Promise<ProviderLaunch> | ProviderLaunch;
}
