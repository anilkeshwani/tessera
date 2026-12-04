export const MAX_CODE_LENGTH = 100_000;
export const DETECTION_THRESHOLD = 6;

export interface Detection { language: string; confidence: number }

/** Scores independent syntax clues. Ambiguous snippets need an explicit tag. */
export function detectCode(code: string): Detection | null {
  if (code.length > MAX_CODE_LENGTH || !code.trim()) return null;
  const s = code.slice(0, 12_000).split('\n').map(line => line.slice(0, 512)).join('\n').trim();
  if (!s) return null;
  const scores = new Map<string, number>();
  const add = (lang: string, points: number, pattern: RegExp) => {
    if (pattern.test(s)) scores.set(lang, (scores.get(lang) ?? 0) + points);
  };
  if (/^[\s]*[\[{]/.test(code)) {
    try {
      const value: unknown = JSON.parse(code);
      if (value && typeof value === 'object' && /["\d]|\b(?:true|false|null)\b/.test(code)) return { language: 'json', confidence: 12 };
    } catch { /* Incomplete JSON needs another syntax clue. */ }
  }
  add('python', 6, /^[ \t]*(?:async\s+)?def\s+\w+\([^\n]*\)\s*(?:->[^\n]+)?\s*:/m);
  add('python', 6, /^[ \t]*(?:from\s+[\w.]+\s+import\s+\w+|import\s+\w+(?:\s+as\s+\w+)?)\s*$/m);
  add('python', 6, /^[ \t]*(?:for\s+\w+(?:,\s*\w+)*\s+in\s+[^\n]+|if\s+__name__\s*==\s*['"]__main__['"]|class\s+\w+(?:\([^\n]*\))?)\s*:\s*$/m);
  add('python', 3, /\b(?:print|range|enumerate|len)\([^\n]*\)|\b(?:True|False|None)\b/);
  add('python', 3, /^[ \t]*(?:if|elif|while|with|except)\s+[^\n]+:\s*$|^[ \t]*(?:return|yield|raise)\s+\S/m);

  add('javascript', 6, /\b(?:const|let|var)\s+[\w$]+\s*=\s*[^\n]+[;{]|\b(?:const|let)\s+[\w$]+\s*=\s*\([^\n]*\)\s*=>/);
  add('javascript', 6, /\b(?:async\s+)?function\s+[\w$]*\s*\([^\n]*\)\s*\{|\bimport\s+.+\s+from\s+['"][^'"\n]+['"]/);
  add('javascript', 3, /\b(?:console\.(?:log|error)|document\.\w+|require)\s*\(|=>/);
  add('javascript', 3, /\b(?:const|let|var)\s+[\w$]+\s*=/);
  add('typescript', 12, /\b(?:interface\s+\w+(?:\s+extends\s+\w+)?\s*\{|type\s+\w+(?:<[^>]+>)?\s*=|(?:const|let)\s+\w+\s*:\s*[\w[\]<>| ]+\s*=)/);
  add('typescript', 12, /\b(?:function\s+\w+\s*\([^\n]*:\s*\w+[^\n]*\)|(?:public|private|readonly)\s+\w+\s*:\s*\w+)/);

  add('rust', 9, /^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+\w+\s*(?:<[^>]*>)?\s*\(/m);
  add('rust', 9, /\b(?:let\s+mut\s+\w+|impl(?:<[^>]*>)?\s+\w+|match\s+\w+\s*\{)/);
  add('rust', 15, /^[ \t]*use\s+\w+::/m);
  add('rust', 3, /\b(?:println!|vec!|Some\(|Ok\(|Err\(|&mut\b)/);
  add('go', 9, /^[ \t]*(?:func\s+(?:\([^\n]*\)\s*)?\w+\s*\(|package\s+\w+\s*$)/m);
  add('go', 6, /\b\w+\s*:=\s*[^\n]+/);
  add('go', 3, /\bfmt\.\w+\(|\b(?:go|defer)\s+\w+\(/);
  add('java', 12, /\b(?:public\s+(?:static\s+)?(?:class|void|int|String)|private\s+(?:final\s+)?\w+\s+\w+|System\.out\.print\w*\s*\()/);
  add('java', 6, /^[ \t]*import\s+java[\w.]*;|\b(?:class|interface)\s+\w+\s+(?:extends|implements)\s+/m);
  add('cpp', 12, /\bstd::\w+|^[ \t]*#\s*include\s*<(?:iostream|vector|string|map|memory|algorithm)>|\btemplate\s*</m);
  add('cpp', 9, /\b(?:class\s+\w+\s*\{|using\s+namespace\s+\w+;|(?:public|private|protected):)/);
  add('c', 6, /^[ \t]*#\s*(?:include\s*[<"]\w[^>"\n]*\.h[>"]|define\s+\w+\s+\S)/m);
  add('c', 6, /\b(?:int|void|char|double|float|size_t)\s+\*?\w+\s*\([^\n]*\)\s*\{|\btypedef\s+struct\b/);
  add('c', 3, /\b(?:printf|malloc|free|sizeof|fprintf)\s*\(/);
  add('c', 3, /\b(?:int|char|float|double|size_t)\s+\*?\w+(?:\[[^\]]*\])?\s*[=;]/);

  add('shell', 9, /^#![^\n]*\b(?:bash|sh|zsh)\b/);
  add('shell', 6, /^\$ (?:git|npm|npx|pip|python[\d.]*|cd|ls|cat|echo|curl|docker|cargo|make|sudo|export)\b/m);
  add('shell', 6, /^[ \t]*(?:for\s+\w+\s+in\s+[^\n]+;\s*do|if\s+\[.+\];\s*then|(?:export\s+)?\w+=\$\(|(?:export\s+)\w+=\S)/m);
  add('shell', 3, /^[ \t]*(?:echo|printf|cd|mkdir|chmod|curl|grep|sed|awk|git|npm|pip|docker)\s+[^\n]+/m);
  add('shell', 3, /\$\{?[A-Za-z_]\w*|\|\s*(?:grep|sed|awk|sort|head|tail|wc)\b|(?:^|\n)[ \t]*(?:fi|done|esac)\s*(?:\n|$)/);
  add('sql', 9, /^[ \t]*(?:(?:INSERT\s+INTO|CREATE\s+TABLE|ALTER\s+TABLE|DELETE\s+FROM)\s+\w+|UPDATE\s+\w+\s+SET\s+\w+\s*=)/mi);
  // Searching after the first SELECT avoids rescanning incomplete query transcripts.
  const select = /^[ \t]*SELECT\s+/mi.exec(s);
  if (select) {
    const query = s.slice(select.index + select[0].length);
    const from = /\bFROM[ \t]+[\w"`[]/i.exec(query);
    const columns = from ? query.slice(0, from.index).trim() : '';
    if (from && (/[,*();]/.test(columns) || /^[\w."`[\]]+$/.test(columns) || /;\s*$/.test(s))) scores.set('sql', 9);
  }

  const tags = s.match(/<([A-Za-z][\w:-]*)\b[^<>]*>/g) ?? [];
  if (tags.length && /<\/\w[\w:-]*\s*>|<\w[\w:-]*\b[^<>]*\/>/.test(s)) {
    const html = /<!doctype\s+html|<(?:html|head|body|div|span|p|a|ul|li|button|section|script|style|h[1-6]|input|form|table)\b/i.test(s);
    scores.set(html ? 'html' : 'xml', 9);
  }
  add('xml', 12, /^[ \t]*<\?xml\s+version=/);
  add('css', 9, /(?:^|\n)[ \t]*[.#@:]?[\w*][^\n{};=]*\{\s*(?:--[\w-]+|color|background(?:-color)?|display|margin(?:-\w+)?|padding(?:-\w+)?|font(?:-\w+)?|width|height|border(?:-\w+)?|position|gap|grid[\w-]*|align-items)\s*:[^{}]+[;}]/);
  add('diff', 9, /^diff --git |^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m);
  if (/^--- \S/m.test(s) && /^\+\+\+ \S/m.test(s)) scores.set('diff', 9);
  add('dockerfile', 3, /^[ \t]*FROM\s+[\w./:-]+(?:\s+AS\s+\w+)?\s*$/mi);
  add('dockerfile', 3, /^[ \t]*(?:RUN|COPY|ADD|WORKDIR|EXPOSE|ENTRYPOINT|CMD|ENV|ARG)\s+\S/m);
  add('makefile', 9, /^[\w./%$()-]+(?:[ \t]+[\w./%$()-]+)*:[^=\n]*\n\t\S/m);
  add('makefile', 6, /^\.PHONY:\s+\S|^[A-Z][A-Z0-9_]*\s*[:?+]\s*=\s*\S/m);
  add('makefile', 3, /\$\([\w-]+\)|^\t[@-]?\w/m);
  if ((s.match(/^[A-Z][A-Z0-9_]*[ \t]*[:?+]?[ \t]*=/gm)?.length ?? 0) >= 2) scores.set('makefile', 9);
  add('markdown', 3, /^#{1,6} \S/m);
  add('markdown', 3, /\[[^\]\n]+\]\((?:https?:\/\/|\.{0,2}\/)[^)]+\)|\*\*[^*\n]+\*\*/);
  add('markdown', 6, /^\|[^\n]+\|\s*\n\|[\s:|-]+\|/m);
  add('markdown', 3, /^[ \t]*- \[[ xX]\] \S/m);

  const lines = s.split('\n').map(l => l.trim()).filter(l => l && !/^[#;]/.test(l));
  const sections = lines.filter(l => /^\[\[?[\w. "'-]+\]\]?$/.test(l));
  const assignments = lines.filter(l => /^[\w."'-]+\s*=\s*\S/.test(l));
  if (assignments.length >= 1 && sections.length && assignments.length + sections.length === lines.length) {
    const typed = assignments.every(l => /=\s*(?:["'\[{]|(?:true|false)\b|[+-]?\d)/.test(l));
    scores.set(typed ? 'toml' : 'ini', 9);
  } else if (assignments.length >= 2 && assignments.length === lines.length && assignments.every(l => /=\s*(?:["'\[{]|(?:true|false)\b|[+-]?\d)/.test(l))) {
    scores.set('toml', 6);
  }
  const yamlKeys = lines.filter(l => /^(?:- )?[\w.-]+:\s*(?:$|\S)/.test(l));
  if ((yamlKeys.length >= 2 || (yamlKeys.length === 1 && lines.filter(l => /^- /.test(l)).length >= 2)) && lines.every(l => /^(?:[\w.-]+:|[\]}]|- |---$|\.\.\.$)/.test(l))) {
    const structured = yamlKeys.some(l => /:\s*(?:$|[\[{'"&*|>]|(?:true|false|null)\b|[+-]?\d)/.test(l)) || lines.some(l => /^- /.test(l));
    if (structured) scores.set('yaml', 6);
  }
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  const best = ranked[0];
  if (!best || best[1] < DETECTION_THRESHOLD || best[1] - (ranked[1]?.[1] ?? 0) < 2) return null;
  return { language: best[0], confidence: best[1] };
}

/** A bounded content cache belongs to one editor or render, so closed notes release their text. */
export class DetectionCache {
  private values = new Map<string, Detection | null>();
  private chars = 0;
  get(code: string): Detection | null {
    if (code.length > MAX_CODE_LENGTH) return null;
    if (this.values.has(code)) {
      const result = this.values.get(code)!;
      this.values.delete(code);
      this.values.set(code, result);
      return result;
    }
    const result = detectCode(code);
    this.values.set(code, result);
    this.chars += code.length;
    while (this.values.size > 128 || this.chars > 500_000) {
      const oldest = this.values.keys().next().value!;
      this.chars -= oldest.length;
      this.values.delete(oldest);
    }
    return result;
  }
}
