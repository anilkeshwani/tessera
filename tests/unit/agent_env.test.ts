// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agentEnv, loginShellEnv, parseEnvOutput } from '../../electron/agent/env';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-env-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const shell = (name: string, body: string) => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
};

describe('parseEnvOutput', () => {
  it('reads NUL separated pairs after the marker, past shell startup noise', () => {
    expect(parseEnvOutput('welcome\nA=noise\n__TESSERA_ENV__\nPATH=/a:/b\0MULTI=one\ntwo\0EQ=a=b\0EMPTY=\0junk\0')).toEqual({ PATH: '/a:/b', MULTI: 'one\ntwo', EQ: 'a=b', EMPTY: '' });
  });

  it('gives null without a marker or pairs', () => {
    expect(parseEnvOutput('PATH=/a\0')).toBeNull();
    expect(parseEnvOutput('\n__TESSERA_ENV__\n')).toBeNull();
  });
});

describe('agentEnv', () => {
  it('strips what ties the CLI to the app or an outer session and keeps the rest', () => {
    expect(agentEnv({
      PATH: '/a', CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_USE_BEDROCK: '1',
      ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ASAR: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', TESSERA_AGENT_CLI: 'x',
      CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SSE_PORT: '1',
    })).toEqual({ PATH: '/a', CLAUDE_CONFIG_DIR: '/c', ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_USE_BEDROCK: '1', ENABLE_TOOL_SEARCH: 'false' });
  });
});

describe('loginShellEnv', () => {
  it('drops relative PATH entries', () => {
    expect(agentEnv({ PATH: '/usr/bin:.:bin::/opt/x' }).PATH).toBe('/usr/bin:/opt/x');
  });

  it('uses what the login shell prints', async () => {
    const SHELL = shell('ok', 'echo hello; printf "\\n__TESSERA_ENV__\\nPATH=/from/shell\\0TESSERA_X=1\\0"');
    expect(await loginShellEnv({ SHELL, PATH: '/usr/bin:/bin' })).toEqual({ PATH: '/from/shell', ENABLE_TOOL_SEARCH: 'false' });
  });

  it('falls back when the shell fails or hangs', async () => {
    for (const SHELL of [shell('bad', 'exit 1'), shell('hang', 'sleep 30'), path.join(tmp, 'missing')]) {
      const started = Date.now();
      expect(await loginShellEnv({ SHELL, PATH: '/usr/bin:/bin' }, 300)).toMatchObject({ PATH: '/usr/bin:/bin' });
      expect(Date.now() - started).toBeLessThan(3000);
    }
  });
});
