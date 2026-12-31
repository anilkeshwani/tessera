import fs from 'node:fs';
import path from 'node:path';
import { buildCliArgs, isFile, sandboxAvailable, spillSettings } from '../cli';
import type { ProviderDefinition } from './types';

/** Folder of the app's data that holds copies of vault files, which the agent must not read. */
export const checkpointDir = (dataDir: string) => path.join(dataDir, 'agent-checkpoints');

/** Claude Code, whose own dialect the renderer speaks. */
export function claudeProvider(): ProviderDefinition {
  return {
    commands: ['claude'],
    fallbacks: ['~/.local/bin', '~/.claude/local', '/opt/homebrew/bin', '/usr/local/bin'],
    versionArgs: ['--version'],
    protectsExclusions: true,
    async launch({ opts, vaultRoot, realRoot, env, dataDir }) {
      if (!dataDir) throw new Error('The folder of file checkpoints is unknown, so the agent cannot be kept out of it.');
      const { args } = buildCliArgs(opts, vaultRoot, {
        sandbox: sandboxAvailable(process.platform, env?.PATH, isFile),
        aliases: [realRoot],
        protect: [checkpointDir(dataDir)],
      });
      const spilled = await spillSettings(args, path.join(dataDir, 'agent-settings'));
      if (spilled === args) return { args };
      const file = spilled[spilled.indexOf('--settings') + 1];
      return { args: spilled, cleanup: () => fs.rmSync(file, { force: true }) };
    },
  };
}
