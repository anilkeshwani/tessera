import type { App } from '@/core/app';
import { MCP_SERVER, type ToolContext, type VaultTool } from './types';

/** Whose call a message is. The CLI can take a call back while its approval is open. */
export interface RelayedCall {
  requestId: unknown;
  withdrawn: boolean;
}

export const CANCELLED = 'The request was cancelled.';

export interface McpServerOptions {
  app: App;
  tools: VaultTool[];
  ctx: ToolContext;
  version: string;
  /** Whether `tools/list` offers a tool. One left out still goes through `authorize` when called. */
  offers?(tool: VaultTool): boolean;
  /**
   * Asked before each call, with the CLI's tool use id when the call carries one.
   * Resolves to null when the tool may run, otherwise to the refusal for the agent.
   */
  authorize?(tool: VaultTool, input: Record<string, unknown>, toolUseId: string | undefined, call: RelayedCall): Promise<string | null>;
}

type Json = Record<string, unknown>;

/** Key in a call's `_meta` under which the CLI names the tool use the call belongs to. */
const TOOL_USE_KEY = 'claudecode/toolUseId';
const FALLBACK_PROTOCOL = '2025-06-18';

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const failure = (id: unknown, code: number, message: string): Json => ({ jsonrpc: '2.0', id, error: { code, message } });
const toolText = (text: string, isError: boolean): Json => ({ content: [{ type: 'text', text }], isError });

/** Returns the JSON-RPC response for a request, or null for a notification. Never throws. */
export function createMcpServer(o: McpServerOptions): { handle(message: unknown, call?: RelayedCall): Promise<Record<string, unknown> | null> } {
  async function callTool(params: Json, call: RelayedCall): Promise<Json> {
    const tool = o.tools.find((t) => t.name === params.name);
    if (!tool) return toolText(`Unknown tool "${String(params.name)}".`, true);
    const args = params.arguments ?? {};
    if (!isObject(args)) return toolText('The arguments must be an object.', true);
    const toolUseId = isObject(params._meta) ? params._meta[TOOL_USE_KEY] : undefined;
    try {
      const refusal = await o.authorize?.(tool, args, typeof toolUseId === 'string' && toolUseId ? toolUseId : undefined, call);
      if (refusal) return toolText(refusal, true);
      if (call.withdrawn) return toolText(CANCELLED, true);
      const result = await tool.run(o.app, args, o.ctx);
      return toolText(result.text, !!result.isError);
    } catch (err) {
      return toolText(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function result(method: string, params: Json, call: RelayedCall): Promise<Json | null> {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : FALLBACK_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: MCP_SERVER, version: o.version },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return {
          tools: o.tools.filter((t) => o.offers?.(t) ?? true).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: { readOnlyHint: t.kind === 'read' },
          })),
        };
      case 'tools/call':
        return callTool(params, call);
      default:
        return null;
    }
  }

  return {
    async handle(message, call = { requestId: undefined, withdrawn: false }) {
      if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return failure(null, -32600, 'Invalid request');
      }
      const { id, method } = message;
      // A message without an id expects no answer, so it must not run a tool either.
      if (id === undefined || method.startsWith('notifications/')) return null;
      try {
        const out = await result(method, isObject(message.params) ? message.params : {}, call);
        return out ? { jsonrpc: '2.0', id, result: out } : failure(id, -32601, `Method not found: ${method}`);
      } catch (err) {
        return failure(id, -32603, err instanceof Error ? err.message : String(err));
      }
    },
  };
}
