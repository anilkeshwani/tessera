# Code highlighting

Fenced code uses syntax colors in live preview, reading view, visual mode and exported HTML. Inline code stays plain. A language tag gives the most reliable result. Highlighting never changes the note's text.

## Language tags

Tags are case-insensitive. Attributes after a tag do not affect its grammar: `python title="x.py"`, `python {1,3-5}`, `{python}`, `{.python}`, `python:file.py` and `python,linenos` all select Python.

Tessera uses the grammars in CodeMirror's language catalog. The following aliases are supported in every mode:

| Language | Tags |
| --- | --- |
| Python | `python`, `python3`, `py`, `py3`, `ipython`, `pycon`, `jupyter` |
| Shell | `sh`, `shell`, `zsh`, `bash`, `shellscript`, `console`, `terminal`, `git` |
| JavaScript | `js`, `mjs`, `cjs`, `javascript`, `node` |
| JSX | `jsx` |
| TypeScript | `ts`, `typescript` |
| TSX | `tsx` |
| JSON | `json` |
| JSON with comments | `jsonc`, `json5` |
| YAML | `yaml`, `yml` |
| TOML | `toml` |
| C | `c` |
| C++ | `c++`, `cpp`, `cc`, `h`, `hpp` |
| Ruby | `ruby`, `rb` |
| Rust | `rust`, `rs` |
| Go | `go`, `golang` |
| Java | `java` |
| SQL | `sql` |
| HTML | `html` |
| XML | `xml` |
| CSS | `css` |
| Markdown | `md`, `markdown` |
| Protocol buffers | `proto`, `protobuf` |
| BibTeX | `bibtex`, `bib` |
| Makefile | `makefile`, `make` |
| Dockerfile | `dockerfile`, `docker` |
| INI | `ini`, `conf`, `cfg` |
| LaTeX | `tex`, `latex` |
| Diff | `diff`, `patch` |
| Lisp | `lisp`, `emacs`, `elisp` |

`git` selects the shell grammar for command examples. Use `diff` or `patch` for patch output. Lisp aliases use CodeMirror's legacy Common Lisp mode. The installed catalog has no Lean grammar, so `lean` stays plain. Makefile and BibTeX use small local tokenizers. Other unsupported tags stay plain.

`text`, `txt`, `plain`, `plaintext`, `none`, `default`, `block`, `output` and `log` always stay plain, even when their contents look like code.

## Language detection

Settings > Editor > **Detect language of untagged code blocks** controls detection and defaults to on. Turning it off leaves untagged blocks plain. Explicit language tags keep their colors.

An empty tag, `unknown`, `auto` or `autodetect` permits detection. The detector recognizes Python, JavaScript, TypeScript, JSON, YAML, TOML, shell, C, C++, Rust, Go, Java, SQL, HTML, XML, CSS, diff, Markdown, Makefile and INI. It also recognizes Dockerfile instructions and shell transcripts with `$ ` prompts.

The detector requires distinctive syntax. Its highest score must reach six points and exceed the next candidate by at least two points. Valid JSON containers receive a separate structural check. Ambiguous snippets stay plain, including ordinary prose, tables made from characters, directory trees, logs and pseudocode. Very short fragments can need an explicit tag.

Detected labels appear in italic muted text with the tooltip “Detected language”. Explicit tags use upright labels. Detection never writes a tag into the file.

Content caches keep at most 128 blocks and 500,000 characters per editor or render. Syntax heuristics examine the first 12,000 characters with a limit of 512 characters per line; JSON validation uses the whole block. Detection skips blocks longer than 100,000 characters. Reading view and HTML export also skip grammar parsing above that limit. The live editor inspects visible fences after an 80 ms pause, reuses unchanged results and parses detected code in scheduled slices. Rendered callouts and visual blocks wait until code enters the viewport. While a block is being edited, a previous detection remains until another language has clear evidence. Leaving the block releases a retained guess when the text no longer identifies a language. Token marks do not change line height or spacing.

Lists, blockquotes and callouts preserve code highlighting. Backtick and tilde fences work, including fences longer than three characters. Indented code blocks do not use automatic detection.

## Theme colors

The `--syntax-*` tokens control code colors in every mode. `--code-bg` supplies the code block background. The color tokens are `keyword`, `string`, `number`, `atom`, `regexp`, `comment`, `function`, `property`, `type`, `tag`, `attr`, `attrval`, `variable`, `operator` and `special`, each prefixed with `--syntax-`. `--syntax-keyword-weight` controls keyword weight.

All syntax colors, including comments, need a contrast ratio of at least 4.5:1 against `--code-bg`. Tests also require a CIE76 color distance of at least 15 between keywords, strings, numbers, functions and comments. Instrument applies that separation to types and properties too. Its palette combines amber keywords, blue functions, green strings and warm numbers with graphite comments. Mosaic defines its remaining syntax tokens explicitly so its palette does not inherit default-theme light colors.

HTML export includes the active syntax rules and resolved theme variables. Language grammars load on first use. The editor and detector load outside the startup bundle.
