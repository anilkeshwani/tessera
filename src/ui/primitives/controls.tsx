/**
 * Form controls and setting rows shared by every settings tab and dialog.
 * Feature authors import these from '@/ui/primitives'.
 */
import { createSignal, For, Show, splitProps, type JSX } from 'solid-js';
import { Icon } from '../Icon';
import { hideTooltip, showTooltip } from './Tooltip';

export function SettingRow(props: { name: JSX.Element; description?: JSX.Element; children?: JSX.Element; class?: string; vertical?: boolean }) {
  return (
    <div class={`setting-row ${props.class ?? ''}`} classList={{ 'is-vertical': props.vertical }}>
      <div class="setting-row-info">
        <div class="setting-row-name">{props.name}</div>
        <Show when={props.description}>
          <div class="setting-row-desc">{props.description}</div>
        </Show>
      </div>
      <div class="setting-row-control">{props.children}</div>
    </div>
  );
}

/** A heading that groups setting rows. */
export function SettingHeading(props: { children: JSX.Element }) {
  return <h3 class="setting-heading">{props.children}</h3>;
}

export function Toggle(props: { value: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.value}
      aria-label={props.label}
      class="toggle"
      classList={{ 'is-on': props.value }}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.value)}
    >
      <span class="toggle-knob" />
    </button>
  );
}

export function TextInput(props: {
  value: string;
  onChange: (v: string) => void;
  /** Fires on every keystroke when set; otherwise `onChange` fires on blur and Enter. */
  live?: boolean;
  placeholder?: string;
  type?: 'text' | 'number' | 'search' | 'password';
  class?: string;
  autofocus?: boolean;
  ref?: (el: HTMLInputElement) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  'aria-label'?: string;
}) {
  return (
    <input
      ref={(el) => {
        props.ref?.(el);
        if (props.autofocus) queueMicrotask(() => el.focus());
      }}
      class={`text-input ${props.class ?? ''}`}
      type={props.type ?? 'text'}
      value={props.value}
      placeholder={props.placeholder}
      spellcheck={false}
      aria-label={props['aria-label'] ?? props.placeholder}
      onInput={(e) => props.live && props.onChange(e.currentTarget.value)}
      onChange={(e) => !props.live && props.onChange(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !props.live) props.onChange(e.currentTarget.value);
        props.onKeyDown?.(e);
      }}
    />
  );
}

export function Select<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; 'aria-label'?: string }) {
  return (
    <span class="select-wrap">
      <select class="select" value={props.value} aria-label={props['aria-label']} onChange={(e) => props.onChange(e.currentTarget.value as T)}>
        <For each={props.options}>{(o) => <option value={o.value} selected={o.value === props.value}>{o.label}</option>}</For>
      </select>
      <Icon name="chevrons-up-down" size={14} class="select-chevron" />
    </span>
  );
}

export function Slider(props: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; /** Fires on every input event while dragging, before `onChange`. */ onInput?: (v: number) => void; format?: (v: number) => string; 'aria-label'?: string }) {
  const [local, setLocal] = createSignal<number | null>(null);
  const shown = () => local() ?? props.value;
  return (
    <span class="slider-wrap">
      <input
        type="range"
        class="slider"
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        value={shown()}
        aria-label={props['aria-label']}
        style={{ '--fill': `${((shown() - props.min) / (props.max - props.min)) * 100}%` }}
        onInput={(e) => {
          setLocal(Number(e.currentTarget.value));
          props.onInput?.(Number(e.currentTarget.value));
        }}
        onChange={(e) => {
          setLocal(null);
          props.onChange(Number(e.currentTarget.value));
        }}
      />
      <span class="slider-value">{props.format ? props.format(shown()) : shown()}</span>
    </span>
  );
}

export function Button(props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger' | 'ghost'; icon?: string }) {
  const [local, rest] = splitProps(props, ['variant', 'icon', 'class', 'children']);
  return (
    <button type="button" {...rest} class={`btn btn-${local.variant ?? 'default'} ${local.class ?? ''}`}>
      <Show when={local.icon}>
        <Icon name={local.icon!} size={15} />
      </Show>
      {local.children}
    </button>
  );
}

export function IconButton(
  props: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & { icon: string; label: string; size?: number; active?: boolean; tooltip?: boolean },
) {
  const [local, rest] = splitProps(props, ['icon', 'label', 'size', 'active', 'class', 'tooltip']);
  return (
    <button
      type="button"
      {...rest}
      class={`icon-btn ${local.class ?? ''}`}
      classList={{ 'is-active': local.active }}
      aria-label={local.label}
      onPointerEnter={(e) => local.tooltip !== false && showTooltip(e.currentTarget, local.label, e)}
      onPointerLeave={hideTooltip}
      onPointerDown={(e) => {
        hideTooltip();
        (rest.onPointerDown as ((e: PointerEvent) => void) | undefined)?.(e);
      }}
    >
      <Icon name={local.icon} size={local.size ?? 16} />
    </button>
  );
}

/** Keyboard key caps for hotkey labels. */
export function Kbd(props: { children: JSX.Element }) {
  return <kbd class="kbd">{props.children}</kbd>;
}

/** Renders `text` with `ranges` ([start, end) pairs) wrapped in <mark>. */
export function Highlighted(props: { text: string; ranges?: [number, number][] }) {
  const parts = () => {
    const out: { t: string; m: boolean }[] = [];
    let at = 0;
    for (const [s, e] of props.ranges ?? []) {
      if (s > at) out.push({ t: props.text.slice(at, s), m: false });
      out.push({ t: props.text.slice(s, e), m: true });
      at = e;
    }
    if (at < props.text.length) out.push({ t: props.text.slice(at), m: false });
    return out;
  };
  return <For each={parts()}>{(p) => (p.m ? <mark class="fuzzy-hit" style={{ padding: 0 }}>{p.t}</mark> : p.t)}</For>;
}
