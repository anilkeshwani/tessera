export function toolbarTop(top: number, bottom: number, height: number, gap: number, ceiling: number, floor: number, previousBottom: number): number {
  const above = top - gap - height;
  const below = bottom + gap;
  if (above >= ceiling && above >= previousBottom + gap) return above;
  if (below + height <= floor) return below;
  return Math.max(ceiling, above);
}
