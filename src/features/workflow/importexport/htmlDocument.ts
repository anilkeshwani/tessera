import tableStyles from '@/editor/live/tableStatic.css?raw';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface HtmlDocumentInput {
  title: string;
  /** Rendered note HTML. */
  bodyHtml: string;
  /** Theme CSS variables, name (with "--") to resolved value. */
  variables: Record<string, string>;
  syntaxCss?: string;
  dark?: boolean;
}

const BASE_CSS = `
*{box-sizing:border-box}
body{margin:0;background:var(--bg-primary);color:var(--text-normal);font-family:var(--font-text);font-size:var(--font-size-text,16px);line-height:var(--line-height-text,1.6)}
main{max-width:var(--line-width,44rem);margin:0 auto;padding:3rem 1.25rem 5rem}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.6em 0 .5em}
h1{font-size:2em;margin-top:0}
a{color:var(--text-accent)}
img,video{max-width:100%}
blockquote{margin:1em 0;padding:.1em 1em;border-left:3px solid var(--border-strong);color:var(--text-muted)}
code{font-family:var(--font-mono);font-size:.9em;background:var(--bg-tertiary);border-radius:var(--radius-s,4px);padding:.1em .35em}
pre{background:var(--bg-secondary);border:1px solid var(--border);border-radius:var(--radius-m,8px);padding:.9em 1em;overflow:auto}
pre code{background:none;padding:0}
.md-code-pre{background:var(--code-bg)}
.md-code-header{text-align:right;color:var(--text-muted);font-family:var(--font-interface);font-size:var(--font-size-ui-xs)}
.md-code-lang.is-detected{font-style:italic}
table{border-collapse:collapse}
th,td{border:1px solid var(--border);padding:.4em .7em}
hr{border:0;border-top:1px solid var(--border);margin:2em 0}
.frontmatter,.md-properties{color:var(--text-muted);font-size:.9em}
.md-toc{margin:0 0 2em}
@page{margin:2cm 1.5cm;@bottom-center{content:counter(page) " / " counter(pages);font-size:9pt}}
@media print{main{max-width:none;padding:0}pre,table,img{break-inside:avoid}h1,h2,h3{break-after:avoid}}
`;

/** Export uses the loaded token rules so its colors follow the editor's stylesheet. */
export function codeSyntaxStyles(doc: Document): string {
  const out: string[] = [];
  for (const sheet of doc.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if ('selectorText' in rule && /\.tok-[\w-]+/.test(String(rule.selectorText))) out.push(rule.cssText);
      }
    } catch { /* Cross-origin stylesheets cannot be serialized. */ }
  }
  return out.join('\n');
}

/** A self-contained HTML page: theme variables inlined on `:root`, no scripts and no external CSS. */
export function buildHtmlDocument(input: HtmlDocumentInput): string {
  const vars = Object.entries(input.variables)
    .filter(([k, v]) => /^--[\w-]+$/.test(k) && v)
    .map(([k, v]) => `${k}:${v.replace(/[<>{};]/g, '')}`)
    .join(';');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(input.title)}</title>
<style>
:root{${vars};color-scheme:${input.dark ? 'dark' : 'light'}}
${BASE_CSS}
${(input.syntaxCss ?? '').replace(/</g, '\\3c ')}
${tableStyles}
</style>
</head>
<body>
<main class="md-rendered">
${input.bodyHtml}
</main>
</body>
</html>
`;
}
