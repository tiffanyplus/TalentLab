#!/usr/bin/env node
// Downloads the per-class talent exports from talentsforever.com into ./data.
// Data © talentsforever.com, licensed CC BY 4.0 — keep the credit in the site footer.
// Usage:  node tools/fetch-data.mjs            (all classes)
//         node tools/fetch-data.mjs mage druid (only these)
// Needs Node 18+ (built-in fetch).

import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'data');
const manifest = JSON.parse(await readFile(join(dataDir, 'classes.json'), 'utf8'));
const wanted = process.argv.slice(2);
const ids = (wanted.length ? wanted : manifest.map(c => c.id)).filter(id => id !== 'example');

await mkdir(dataDir, { recursive: true });
let failed = 0;
for (const id of ids) {
  const url = `https://talentsforever.com/export/${id}.json`;
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'talent-lab data sync (github pages fan site)' } });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    const json = await res.json();
    const trees = json?.talents?.trees;
    if (!Array.isArray(trees) || !trees.length) throw new Error('no talents.trees in response');
    await writeFile(join(dataDir, `${id}.json`), JSON.stringify(json, null, 1) + '\n');
    const n = trees.reduce((s, t) => s + (t.talents?.length || 0), 0);
    console.log(`✓ ${id}: ${trees.length} trees, ${n} talents`);
  } catch (e) {
    failed++;
    console.error(`✗ ${id}: ${e.message}`);
  }
}
if (failed) process.exitCode = 1;
