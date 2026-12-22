// PASAR MALAM GP — entry program (Node 22, standard library only).
//
// The game itself lives in game/ as plain static files (index.html plus ES
// modules, no build step, no network). This program hands the entry in: it
// copies game/ and screenshots/ from beside this file into the output
// directory (/output in the grader, $MAKEFUN_OUTPUT_DIR elsewhere) and asks
// the vendored make.fun library to write dossier.json there — the summary of
// screenshots and source that the judge reads.
//
//   node serve.ts                                  play it locally
//   MAKEFUN_OUTPUT_DIR=out node main.ts            hand it in locally

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Caps mirror the scorer's gate: they only make this program refuse what the
// scorer would refuse anyway (screenshot count/size, game tree size), while
// text_max_bytes shapes the dossier text itself.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

function copyTree(name: string): void {
  const from = join(root, name);
  if (!existsSync(from)) throw new Error(`missing ${name}/ beside main.ts`);
  mkdirSync(join(outDir, name), { recursive: true });
  cpSync(from, join(outDir, name), { recursive: true });
}

mkdirSync(outDir, { recursive: true });
copyTree('game');
copyTree('screenshots');

// A short manifest in the log makes a local hand-in easy to eyeball: which
// screenshots went in (first by name is the cover) and how big game/ is.
function treeBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? treeBytes(path) : statSync(path).size;
  }
  return total;
}
const shotNames = readdirSync(join(root, 'screenshots')).filter((n) => !n.startsWith('.')).sort();
console.log(`game/ ${treeBytes(join(root, 'game'))} bytes; screenshots: ${shotNames.join(', ')}`);

try {
  const dossier = buildDossier(outDir, caps);
  writeFileSync(join(outDir, 'dossier.json'), dossier);
  console.log(`dossier.json written (${dossier.length} bytes) to ${outDir}`);
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`dossier refused: ${err.message}`);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
