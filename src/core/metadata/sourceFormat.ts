export const CANVAS_MARKER = '\u0000tessera-canvas\u0000';
export const DIAGRAM_MARKER = '\u0000tessera-diagram\u0000';

export const isCanvasPath = (path: string): boolean => /\.canvas$/i.test(path);
export const isDiagramPath = (path: string): boolean => /\.(?:drawio(?:\.xml)?|dio)$/i.test(path);
