// `npm run lint:boundaries` — architectural rules from AGENTS.md §5 that a type checker cannot see:
//   1. packages/ must not import Node builtins (they run in browsers and at the edge).
//   2. Cross-package imports go through '@hearth/<pkg>' only (no deep paths).
//   3. Source files stay under MAX_LINES lines: TypeScript, .mjs scripts and stylesheets in packages/, apps/ and tools/.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

const MAX_LINES = 500;
const problems = [];
const importPattern = /from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function walk(dir, out = [], skip = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (['node_modules', 'dist', 'build', ...skip].includes(name)) continue;
      walk(path, out, skip);
    } else out.push(path);
  }
  return out;
}

/** Every file the line budget applies to; the import rules below only look at TypeScript. */
const SOURCE_FILE = /\.(tsx?|mjs|css)$/;

function checkFile(file, { isPackage }) {
  if (!SOURCE_FILE.test(file)) return;
  const rel = relative(ROOT, file).split('\\').join('/');
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n').length;
  if (lines > MAX_LINES) problems.push(`${rel}: ${lines} lines (max ${MAX_LINES})`);
  if (!isPackage || !/\.tsx?$/.test(file)) return;
  for (const m of text.matchAll(importPattern)) {
    const spec = m[1] ?? m[2];
    if (/^node:/.test(spec)) problems.push(`${rel}: Node builtin import "${spec}" is not allowed inside packages/`);
    if (/^@hearth\/[^/]+\/./.test(spec)) problems.push(`${rel}: deep cross-package import "${spec}" (use '@hearth/<pkg>' root only)`);
  }
}

// Rules apply to each package's `src/` only: tests legitimately use node:test, apps may use Node builtins.
// The line budget also covers stylesheets, .mjs scripts and everything under tools/ except the local context tooling.
const groups = [
  { dir: join(ROOT, 'packages'), isPackage: true },
  { dir: join(ROOT, 'apps'), isPackage: false },
];
let checked = 0;
for (const g of groups) {
  if (!existsSync(g.dir)) continue;
  for (const name of readdirSync(g.dir)) {
    const src = join(g.dir, name, 'src');
    if (!existsSync(src) || !statSync(src).isDirectory()) continue;
    for (const file of walk(src)) {
      checkFile(file, g);
      if (SOURCE_FILE.test(file)) checked++;
    }
  }
}
for (const file of walk(join(ROOT, 'tools'), [], ['ctx'])) {
  checkFile(file, { isPackage: false });
  if (SOURCE_FILE.test(file)) checked++;
}

if (problems.length > 0) {
  console.error(`✗ 边界检查失败（${problems.length} 处）：`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`✓ 边界检查通过（${checked} 个源文件）`);
