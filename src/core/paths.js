// ⚓ src/core/paths.js — Single source of truth for repository path resolution.
// ROOT walks up to the nearest package.json, so it is correct at any nesting depth.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';

const HERE = dirname(fileURLToPath(import.meta.url));

function findRoot(start) {
  let dir = start;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

export const ROOT = findRoot(HERE);
export const DIR = Object.freeze({
  root: ROOT,
  src: join(ROOT, 'src'),
  bin: join(ROOT, 'bin'),
  data: join(ROOT, 'data'),
  tests: join(ROOT, 'tests'),
});
export const PATH = Object.freeze({
  db: process.env.DB_PATH || join(ROOT, 'data', 'ehentai.db'),
});
export function atRoot(...p) {
  const j = join(...p);
  return j.startsWith('/') ? j : join(ROOT, j);
}
export default { ROOT, DIR, PATH, atRoot };
