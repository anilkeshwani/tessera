const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface HtmlDocumentInput {
  title: string;
  /** Rendered note HTML. */
  bodyHtml: string;
  /** Theme CSS variables, name (with "--") to resolved value. */
  variables: Record<string, string>;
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
table{border-collapse:collapse}
th,td{border:1px solid var(--border);padding:.4em .7em}
hr{border:0;border-top:1px solid var(--border);margin:2em 0}
.frontmatter,.md-properties{color:var(--text-muted);font-size:.9em}
`;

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
