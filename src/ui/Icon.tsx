import type { JSX } from 'solid-js';
import { iconMarkup } from './icons';

export interface IconProps {
  /** Kebab-case Lucide name registered in `src/ui/icons.ts`. */
  name: string;
  size?: number;
  strokeWidth?: number;
  class?: string;
  style?: JSX.CSSProperties;
}

/** `<Icon name="file-text" size={16}/>`. Add new names in `src/ui/icons.ts`. */
export function Icon(props: IconProps) {
  return (
    <svg
      class={`icon ${props.class ?? ''}`}
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={props.strokeWidth ?? 1.75}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style={props.style}
      innerHTML={iconMarkup(props.name)}
    />
  );
}
