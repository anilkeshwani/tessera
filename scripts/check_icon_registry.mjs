import fs from 'node:fs'; import path from 'node:path';
import * as lucide from 'lucide';
const reg = fs.readFileSync('src/ui/icons.ts','utf8');
const have = new Set([...reg.matchAll(/(?:'([a-z0-9-]+)'|\b([a-z0-9]+)):\s*[A-Z]/g)].map(m=>m[1]||m[2]));
const used = new Set();
const walk=d=>{for(const f of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,f.name); if(f.isDirectory())walk(p); else if(/\.tsx?$/.test(f.name)){const s=fs.readFileSync(p,'utf8'); for(const m of s.matchAll(/\b(?:icon|name)[:=]\s*\{?['"]([a-z][a-z0-9-]*)['"]/g)) used.add(m[1]);}}};
walk('src');
const pascal=n=>n.split('-').map(x=>x[0].toUpperCase()+x.slice(1)).join('');
const missing=[...used].filter(n=>!have.has(n));
const ok=[],bad=[];
for(const n of missing){ (lucide[pascal(n)]?ok:bad).push(n); }
console.log('addable',ok.join(' ')); console.log('no lucide export',bad.join(' '));
