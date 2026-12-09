import type { Plugin } from 'vite';

export const ENGINE_SCRIPTS: string[];
export const FRAME_CSP: string;
export function buildFrame(opts: { minify: boolean }): Promise<{ fileName: string; source: string | Uint8Array }[]>;
export function drawioPlugin(): Plugin;
