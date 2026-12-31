import type { VaultTool } from '../types';
import { getActiveNoteTool } from './activeNote';
import { findNotesTool } from './findNotes';
import { getBacklinksTool, getOutgoingLinksTool, resolveLinkTool } from './links';
import { listFolderTool } from './listFolder';
import { getOutlineTool } from './outline';
import { readNoteTool } from './readNote';
import { searchNotesTool } from './search';
import { listPropertiesTool, listTagsTool } from './vocabulary';
import { createNoteTool, renameNoteTool, updateFrontmatterTool } from './write';

export function createVaultTools(): VaultTool[] {
  return [
    searchNotesTool(),
    readNoteTool(),
    getOutlineTool(),
    getBacklinksTool(),
    getOutgoingLinksTool(),
    listFolderTool(),
    findNotesTool(),
    listTagsTool(),
    listPropertiesTool(),
    resolveLinkTool(),
    getActiveNoteTool(),
    renameNoteTool(),
    createNoteTool(),
    updateFrontmatterTool(),
  ];
}

export * from './activeNote';
export * from './findNotes';
export * from './links';
export * from './listFolder';
export * from './outline';
export * from './readNote';
export * from './search';
export * from './shared';
export * from './vocabulary';
export * from './write';
