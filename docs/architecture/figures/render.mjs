// Render every .mmd in this folder to .svg with Pele (https://pele.run), no browser needed.
// Usage from the repo root:
//   pnpm add --save-dev pele@1.13.0   # a figure-rendering tool, not a dependency of Pivot
//   node docs/architecture/figures/render.mjs
import { render } from 'pele';
import fs from 'node:fs'; import path from 'node:path';
const dir = process.argv[2] ?? path.dirname(new URL(import.meta.url).pathname); let fail = 0;
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.mmd')).sort()) {
  try {
    const { svg } = render(fs.readFileSync(path.join(dir, f), 'utf8'));
    fs.writeFileSync(path.join(dir, f.replace(/\.mmd$/, '.svg')), svg);
    console.log('ok', f, svg.length);
  } catch (e) { fail++; console.log('FAIL', f, String(e.message).slice(0, 200)); }
}
process.exit(fail ? 1 : 0);
