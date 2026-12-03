const FALLBACK = { bg: '#ffffff', bg2: '#f6f6f4', border: '#cfcfcb', text: '#1f2024', muted: '#63656d', accent: '#7c6cf0', font: 'sans-serif' };

/** Builds Mermaid `themeVariables` from a map of computed CSS custom properties. Missing values fall back to light defaults. */
export function mermaidThemeVariables(get: (name: string) => string): Record<string, string> {
  const v = (name: string, fb: string) => get(name).trim() || fb;
  const bg = v('--bg-primary', FALLBACK.bg);
  const bg2 = v('--bg-secondary', FALLBACK.bg2);
  const border = v('--border-strong', FALLBACK.border);
  const text = v('--text-normal', FALLBACK.text);
  const muted = v('--text-muted', FALLBACK.muted);
  const accent = v('--text-accent', FALLBACK.accent);
  return {
    background: bg,
    fontFamily: v('--font-text', FALLBACK.font),
    primaryColor: bg2,
    primaryTextColor: text,
    primaryBorderColor: border,
    secondaryColor: bg2,
    tertiaryColor: bg,
    lineColor: muted,
    textColor: text,
    mainBkg: bg2,
    nodeBorder: border,
    clusterBkg: bg,
    clusterBorder: border,
    titleColor: text,
    edgeLabelBackground: bg,
    noteBkgColor: bg2,
    noteTextColor: text,
    noteBorderColor: border,
    actorBkg: bg2,
    actorBorder: border,
    actorTextColor: text,
    signalColor: muted,
    signalTextColor: text,
    labelBoxBkgColor: bg2,
    labelBoxBorderColor: border,
    labelTextColor: text,
    loopTextColor: text,
    activationBkgColor: accent,
    activationBorderColor: border,
  };
}
