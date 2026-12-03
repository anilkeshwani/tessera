// Deterministic synthetic vault generator. Content is lorem-ipsum style filler only.

const WORDS = (
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ' +
  'enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in ' +
  'reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa ' +
  'qui officia deserunt mollit anim id est laborum'
).split(' ');

const FOLDER_WORDS = ['alpha', 'beta', 'gamma', 'delta', 'archive', 'projects', 'daily', 'reference', 'inbox', 'drafts', 'Meeting Notes', 'Reading List', 'Area 51', 'Team Docs', 'ideas', 'journal'];
const TAGS = ['project', 'idea', 'todo', 'review', 'draft', 'meeting', 'reading', 'archive'];
const NESTED_TAGS = ['project/alpha', 'project/beta', 'area/health', 'area/work/ops', 'status/active'];
const LANGS = ['js', 'py', 'sh', 'json'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateVault(count, seed = 1) {
  const rnd = mulberry32(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (arr) => arr[int(arr.length)];
  const chance = (p) => rnd() < p;
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  const words = (n) => Array.from({ length: n }, () => pick(WORDS));
  const sentence = () => {
    const s = words(6 + int(10)).join(' ');
    return cap(s) + '.';
  };

  const folderCount = Math.max(1, Math.min(50, 20 + int(31), count));
  const folders = [''];
  const usedFolders = new Set(['']);
  for (let guard = 0; folders.length < folderCount + 1 && guard < 1000; guard++) {
    const parent = pick(folders);
    const depth = parent === '' ? 0 : parent.split('/').length;
    if (depth >= 3) continue;
    const path = (parent ? parent + '/' : '') + pick(FOLDER_WORDS);
    if (usedFolders.has(path)) continue;
    usedFolders.add(path);
    folders.push(path);
  }

  // Titles: a small pool of repeated basenames lands in different folders.
  const titles = [];
  const dupePool = Array.from({ length: Math.max(2, Math.floor(count / 25)) }, () => cap(pick(WORDS)) + ' ' + pick(WORDS));
  for (let i = 0; i < count; i++) {
    titles.push(chance(0.08) ? pick(dupePool) : `${cap(pick(WORDS))} ${pick(WORDS)} ${i}`);
  }

  const notes = [];
  const taken = new Set();
  for (let i = 0; i < count; i++) {
    let folder = pick(folders);
    let path = (folder ? folder + '/' : '') + titles[i] + '.md';
    while (taken.has(path)) {
      folder = pick(folders);
      path = (folder ? folder + '/' : '') + titles[i] + '.md';
      if (taken.has(path) && folders.length === 1) path = titles[i] + ` ${int(1e6)}.md`;
    }
    taken.add(path);
    notes.push({ path, title: titles[i], headings: [] });
  }

  const link = (self) => {
    const r = rnd();
    if (r < 0.05) return `[[Missing ${pick(WORDS)} ${int(1000)}]]`;
    const other = notes[int(notes.length)];
    if (other === self && notes.length > 1) return link(self);
    if (r < 0.35 && other.headings.length) return `[[${other.title}#${pick(other.headings)}]]`;
    if (r < 0.55) return `[[${other.title}|${words(2).join(' ')}]]`;
    return `[[${other.title}]]`;
  };

  // Headings are decided up front so links can point at them.
  for (const n of notes) {
    n.headings = Array.from({ length: 2 + int(4) }, () => `${cap(pick(WORDS))} ${pick(WORDS)}`);
  }

  const out = [];
  for (const note of notes) {
    let text = '';
    if (chance(0.85)) {
      const tags = Array.from({ length: 1 + int(3) }, () => (chance(0.3) ? pick(NESTED_TAGS) : pick(TAGS)));
      text += '---\ntags:\n' + [...new Set(tags)].map((t) => `  - ${t}`).join('\n') + '\n';
      if (chance(0.3)) text += `aliases:\n  - ${cap(pick(WORDS))} ${pick(WORDS)}\n`;
      text += `rating: ${int(100)}\n`;
      text += `created: 20${String(20 + int(7))}-${String(1 + int(12)).padStart(2, '0')}-${String(1 + int(28)).padStart(2, '0')}\n`;
      text += `done: ${chance(0.5)}\n`;
      if (chance(0.2)) text += `related: "[[${notes[int(notes.length)].title}]]"\n`;
      text += '---\n\n';
    }
    text += `# ${note.title}\n\n`;
    let h = 0;
    while (text.length < 2600 + int(900)) {
      const r = rnd();
      if (r < 0.14 && h < note.headings.length) {
        text += `${'#'.repeat(2 + int(2))} ${note.headings[h++]}\n\n`;
      } else if (r < 0.24) {
        const n = 2 + int(4);
        const marks = ['[ ]', '[x]', '[?]'];
        text += Array.from({ length: n }, () => `- ${pick(marks)} ${words(3 + int(5)).join(' ')}`).join('\n') + '\n\n';
      } else if (r < 0.3) {
        text += '```' + pick(LANGS) + '\n' + Array.from({ length: 2 + int(4) }, () => `${pick(WORDS)}(${pick(WORDS)}); // ${pick(WORDS)}`).join('\n') + '\n```\n\n';
      } else if (r < 0.34) {
        const other = notes[int(notes.length)];
        text += `![[${other.title}]]\n\n`;
      } else {
        let p = '';
        const sentences = 2 + int(4);
        for (let s = 0; s < sentences; s++) {
          p += sentence() + ' ';
          if (chance(0.35)) p += `See ${link(note)}. `;
          if (chance(0.25)) p += `#${chance(0.4) ? pick(NESTED_TAGS) : pick(TAGS)} `;
        }
        p = p.trimEnd();
        if (chance(0.1)) p += ` ^${Math.floor(rnd() * 0xffffff).toString(36).padStart(5, 'a')}`;
        text += p + '\n\n';
      }
    }
    out.push({ path: note.path, text: text.trimEnd() + '\n' });
  }
  return out;
}
