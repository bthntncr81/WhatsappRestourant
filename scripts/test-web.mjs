#!/usr/bin/env node
/**
 * Pure web helpers' specs (apps/web/src/**\/*.node.spec.ts) with node:test — no browser, no Angular.
 * Usage: node scripts/test-web.mjs
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'apps/web/src');
const specs = readdirSync(src, { recursive: true }).map(String).filter((p) => p.endsWith('.node.spec.ts')).map((p) => path.join(src, p));
const tmp = mkdtempSync(path.join(tmpdir(), 'web-tests-'));
try {
  const out = [];
  for (const s of specs) {
    const outfile = path.join(tmp, path.basename(s).replace(/\.ts$/, '.cjs'));
    await build({ entryPoints: [s], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'warning' });
    out.push(outfile);
  }
  const r = spawnSync(process.execPath, ['--test', ...out], { stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
