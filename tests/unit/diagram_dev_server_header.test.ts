import { describe, expect, it, vi } from 'vitest';
import type { Connect, ViteDevServer } from 'vite';
import { FRAME_CSP, FRAME_HEADER_CSP } from '../../scripts/drawio_frame_policy.mjs';
// @ts-expect-error The vendor helper is plain ESM without type declarations.
import { isVendored, spec } from '../../scripts/fetch_drawio.mjs';
import { drawioPlugin } from '../../scripts/vite_drawio_plugin.mjs';

function devServer() {
  let middleware: Connect.NextHandleFunction;
  const server = {
    watcher: { add() {}, on() {} },
    middlewares: { use(fn: Connect.NextHandleFunction) { middleware = fn; } },
  };
  const { configureServer } = drawioPlugin();
  if (typeof configureServer !== 'function') throw new Error('Expected a configureServer function');
  configureServer.call({} as ThisParameterType<typeof configureServer>, server as unknown as ViteDevServer);
  return async (url: string) => {
    const req = { url };
    const res = { setHeader: vi.fn(), end: vi.fn() };
    const next = vi.fn();
    await middleware(req as Connect.IncomingMessage, res as unknown as Parameters<Connect.NextHandleFunction>[1], next);
    return { ...res, next };
  };
}

describe('diagram dev server middleware', () => {
  const request = devServer();

  it('serves the frame with the header and meta policies', async () => {
    const { setHeader, end, next } = await request('/diagrams/frame.html');
    expect(next).not.toHaveBeenCalled();
    expect(setHeader).toHaveBeenCalledWith('Content-Security-Policy', FRAME_HEADER_CSP);
    expect(setHeader).toHaveBeenCalledWith('Content-Type', 'text/html');
    expect(end).toHaveBeenCalledOnce();
    const body = end.mock.calls[0][0];
    expect(body).toContain('<!DOCTYPE html>');
    expect(body).toContain(`<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">`);
    expect(body).toContain(`/drawio/${spec.version}/js/app.min.js`);
  });

  it('serves the cached engine script without the frame policy', async () => {
    // The vendor stamp prevents the real asset request from downloading draw.io.
    expect(isVendored(), 'the pinned draw.io assets must be present').toBe(true);
    const { setHeader, end, next } = await request(`/drawio/${spec.version}/js/app.min.js`);
    expect(next).not.toHaveBeenCalled();
    expect(setHeader.mock.calls.some(([name]) => name.toLowerCase() === 'content-security-policy')).toBe(false);
    expect(end).toHaveBeenCalledOnce();
    expect(end.mock.calls[0][0]).toBeInstanceOf(Buffer);
  });

  it('passes an unknown diagram path to the next middleware', async () => {
    const { setHeader, end, next } = await request('/diagrams/nope.js');
    expect(next).toHaveBeenCalledExactlyOnceWith();
    expect(setHeader).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });
});
