// Measures the replace preview in the page, for the skins spec.

/** Runs in the page: layout and contrast problems of the visible preview rows, as readable strings. */
export function measurePreview(): string[] {
  const problems: string[] = [];
  const cv = document.createElement('canvas');
  cv.width = cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  const rgba = (c: string): number[] => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const background = (el: Element): number[] => {
    const layers: number[][] = [];
    for (let n: Element | null = el; n; n = n.parentElement) {
      const c = rgba(getComputedStyle(n).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 0.999) break;
    }
    let bg = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    return bg;
  };
  const lum = (c: number[]) => {
    const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const contrast = (el: Element) => {
    const bg = background(el);
    const fg = over(rgba(getComputedStyle(el).color), bg);
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  const check = (el: Element | null, what: string) => {
    if (!el || !el.textContent?.trim() || !(el as HTMLElement).offsetWidth) return;
    const c = contrast(el);
    if (c < 4.5) problems.push(`${what} contrast ${c.toFixed(2)}`);
  };

  /** A description of the numbers when the context is clipped although its row could show it whole. */
  const contextClip = (row: Element): string | null => {
    const pre = row.querySelector('.rp-pre') as HTMLElement;
    const line = row.querySelector('.sr-match-line') as HTMLElement;
    const content = (el: HTMLElement) => {
      const cs = getComputedStyle(el);
      return el.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    };
    const text = document.createRange();
    text.selectNodeContents(pre.querySelector('.rp-pre-text')!);
    const textWidth = text.getBoundingClientRect().width;
    const shown = content(pre);
    if (textWidth <= shown + 0.01) return null;
    // Each part's natural width, as if nothing had to shrink.
    const natural = (el: HTMLElement) => {
      const c = el.cloneNode(true) as HTMLElement;
      c.style.cssText = 'position:absolute;visibility:hidden;width:max-content;min-width:0;max-width:none;flex:none';
      line.appendChild(c);
      const w = c.getBoundingClientRect().width;
      c.remove();
      return w;
    };
    const room = content(line);
    const parts = [...line.children] as HTMLElement[];
    const need = parts.reduce((sum, el) => sum + natural(el), 0) + (parts.length - 1) * (parseFloat(getComputedStyle(line).columnGap) || 0);
    const cap = getComputedStyle(pre).maxWidth;
    const preCap = cap.endsWith('%') ? (room * parseFloat(cap)) / 100 : parseFloat(cap) || Infinity;
    if (need > room || natural(pre) > preCap) return null;
    return `text ${textWidth.toFixed(2)} px in ${shown.toFixed(2)} px, row needs ${need.toFixed(2)} of ${room.toFixed(2)} px`;
  };

  const list = document.querySelector('.rp-list')!;
  const lr = list.getBoundingClientRect();
  const rows = [...document.querySelectorAll('.rp-match')].filter((r) => {
    const b = r.getBoundingClientRect();
    return b.top >= lr.top && b.bottom <= lr.bottom;
  });
  for (const r of rows.slice(0, 8)) {
    const name = (r.querySelector('.rp-old')?.textContent ?? '') + ' @ ' + (r.querySelector('.sr-snip-num')?.textContent ?? '');
    const rb = r.getBoundingClientRect();
    if (r.scrollWidth > r.clientWidth + 1) problems.push(`row overflows (${r.scrollWidth} > ${r.clientWidth}): ${name}`);
    const num = r.querySelector('.sr-snip-num');
    if (num) {
      const nb = num.getBoundingClientRect();
      if (nb.width < 4 || nb.right > rb.right + 0.5) problems.push(`line number clipped: ${name}`);
    }
    // Context that is not cut short in the source must not be clipped either.
    const pre = r.querySelector('.rp-pre') as HTMLElement;
    // Context gives way when the row is short, but must not lose a letter to an ellipsis when the
    // row has room for all of it. Integer scrollWidth cannot tell those apart, so measure fractions.
    const clip = contextClip(r);
    if (clip) problems.push(`context clipped although the row has room (${clip}): ${name}`);
    for (const sel of ['.rp-pre', '.sr-snip-post']) {
      const el = r.querySelector(sel);
      if (el?.textContent?.trim() && el.getBoundingClientRect().width < 8) problems.push(`${sel} collapsed: ${name}`);
    }
    const actions = r.querySelector('.rp-actions')!;
    const shown = getComputedStyle(actions).opacity !== '0';
    for (const sel of ['.rp-old', '.rp-new']) {
      const b = r.querySelector(sel)!.getBoundingClientRect();
      if (b.width < 8 || b.right > rb.right + 0.5) problems.push(`${sel} hidden or outside its row: ${name}`);
      if (shown && b.right > actions.getBoundingClientRect().left + 0.5) problems.push(`${sel} runs under the row buttons: ${name}`);
    }
    for (const sel of ['.rp-old', '.rp-new', '.rp-pre-text', '.sr-snip-post', '.sr-snip-num']) check(r.querySelector(sel), sel);
  }
  for (const d of document.querySelectorAll('.rp-file .ps-file-dir')) {
    const w = d.getBoundingClientRect().width;
    if (w > 0 && w < 20) problems.push(`folder squeezed to ${w.toFixed(1)} px: ${d.textContent}`);
    check(d, 'folder');
  }
  const sum = document.querySelector('[data-testid=replace-summary]')!;
  if (sum.scrollWidth > sum.clientWidth + 1) problems.push(`summary truncated: ${sum.textContent}`);
  check(sum, 'summary');
  const sel = document.querySelector('.rp-match.is-selected');
  if (!sel || rgba(getComputedStyle(sel).backgroundColor)[3] === 0) problems.push('selected row has no visible fill');
  return problems;
}
