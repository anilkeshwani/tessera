import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createMcpServer } from '@/features/agent/mcpServer';
import type { ToolContext, VaultTool } from '@/features/agent/types';

const run = vi.fn<VaultTool['run']>(async (_app, input) => ({ text: `got ${String(input.path)}` }));
const tools: VaultTool[] = [
  { name: 'echo', description: 'Echoes.', inputSchema: { type: 'object' }, kind: 'read', run },
  { name: 'boom', description: 'Throws.', inputSchema: { type: 'object' }, kind: 'write', run: async () => { throw new Error('kaput'); } },
];
const server = createMcpServer({ app: {} as App, ctx: {} as ToolContext, tools, version: '1.2.3' });
const request = (method: string, params?: unknown) => server.handle({ jsonrpc: '2.0', id: 2, method, params });
const content = (text: string, isError: boolean) => ({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text }], isError } });

describe('agent MCP handler', () => {
  it('initializes with the client protocol version', async () => {
    expect(await request('initialize', { protocolVersion: '2030-01-01' })).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: { protocolVersion: '2030-01-01', capabilities: { tools: {} }, serverInfo: { name: 'tessera', version: '1.2.3' } },
    });
  });

  it('answers ping and lists tools with read-only hints', async () => {
    expect(await request('ping')).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    const list = (await request('tools/list'))!.result as { tools: unknown[] };
    expect(list.tools[0]).toEqual({ name: 'echo', description: 'Echoes.', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } });
    expect(list.tools[1]).toMatchObject({ annotations: { readOnlyHint: false } });
  });

  it('calls a tool as the CLI sends it', async () => {
    const reply = await server.handle({ method: 'tools/call', params: { name: 'echo', arguments: { path: 'Beta.md' }, _meta: {} }, jsonrpc: '2.0', id: 2 });
    expect(reply).toEqual(content('got Beta.md', false));
  });

  it('reports unknown tools, throwing tools and bad arguments as tool errors', async () => {
    expect(await request('tools/call', { name: 'nope' })).toEqual(content('Unknown tool "nope".', true));
    expect(await request('tools/call', { name: 'boom' })).toEqual(content('kaput', true));
    expect(await request('tools/call', { name: 'echo', arguments: 'x' })).toEqual(content('The arguments must be an object.', true));
  });

  it('answers an unknown method with -32601', async () => {
    expect(await request('resources/list')).toMatchObject({ id: 2, error: { code: -32601 } });
  });

  it('stays silent for notifications and runs nothing', async () => {
    run.mockClear();
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await server.handle({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'echo' } })).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('answers malformed messages with -32600 and a null id', async () => {
    for (const bad of [null, 'x', [], {}, { id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 1 }]) {
      expect(await server.handle(bad)).toMatchObject({ id: null, error: { code: -32600 } });
    }
  });
});
