/**
 * Response cache for the scenario LOOP runs only (manager 28.11.2026): after a
 * change in the deterministic layer (flow / orchestrator / option readers) the
 * whole 1.000 can be re-run for regressions, and only requests whose prompt or
 * input changed reach the model.
 *
 * Off unless BOTH hold: NODE_ENV === 'test' and NLU_YANIT_ONBELLEGI_DIZIN is
 * set (only scripts/senaryo/calistir.mjs --onbellek sets it). The API and the
 * worker never run with NODE_ENV=test, so production can not read or write it.
 * The final measurement runs without it.
 *
 * Key = sha256 of the full request body (model, system, messages, tools,
 * tool_choice, output settings): a prompt or model change is a new key.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function responseCacheDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = (env.NLU_YANIT_ONBELLEGI_DIZIN || '').trim();
  return env.NODE_ENV === 'test' && dir ? dir : null;
}

/** Stable JSON: object keys sorted, so the same request always hashes the same. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as any)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as any)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export function responseCacheKey(body: unknown): string {
  return createHash('sha256').update(stableJson(body)).digest('hex');
}

export function readCached<T>(dir: string, key: string): T | null {
  try {
    return JSON.parse(readFileSync(path.join(dir, `${key}.json`), 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeCached(dir: string, key: string, value: unknown): void {
  try {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${key}.json`);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, file);
  } catch {
    /* a cache that can not be written only costs money, never a result */
  }
}
