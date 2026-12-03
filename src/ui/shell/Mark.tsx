/**
 * The Tessera mark: a small mosaic of tiles in accent tints, one tile set slightly out of
 * the grid. Colors come from the accent variables so it follows the user's accent.
 */
export function TesseraMark(props: { size?: number; class?: string }) {
  const tiles: [number, number, number][] = [
    [0, 0, 0.95], [1, 0, 0.55], [2, 0, 0.3],
    [0, 1, 0.55], [1, 1, 0.8], [2, 1, 0.45],
    [0, 2, 0.3], [1, 2, 0.45],
  ];
  return (
    <svg class={`tessera-mark ${props.class ?? ''}`} width={props.size ?? 32} height={props.size ?? 32} viewBox="0 0 32 32" aria-hidden="true">
      {tiles.map(([x, y, o]) => (
        <rect x={2 + x * 9.6} y={2 + y * 9.6} width="8.4" height="8.4" rx="2" fill="var(--accent)" opacity={o} />
      ))}
      <rect x={2 + 2 * 9.6 + 1.2} y={2 + 2 * 9.6 + 1.2} width="8.4" height="8.4" rx="2" fill="var(--accent)" transform="rotate(12 26.6 26.6)" />
    </svg>
  );
}
