/**
 * Loop-run response cache (manager 28.11.2026): only in scenario loops, never in production.
 * Run: node scripts/test-api.mjs response-cache
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readCached, responseCacheDir, responseCacheKey, stableJson, writeCached } from '../ai/response-cache';

test('off unless NODE_ENV=test AND a directory is given', () => {
  assert.equal(responseCacheDir({ NODE_ENV: 'production', NLU_YANIT_ONBELLEGI_DIZIN: '/x' } as any), null);
  assert.equal(responseCacheDir({ NODE_ENV: 'development', NLU_YANIT_ONBELLEGI_DIZIN: '/x' } as any), null);
  assert.equal(responseCacheDir({ NODE_ENV: 'test', NLU_YANIT_ONBELLEGI_DIZIN: '  ' } as any), null);
  assert.equal(responseCacheDir({ NODE_ENV: 'test' } as any), null);
  assert.equal(responseCacheDir({ NODE_ENV: 'test', NLU_YANIT_ONBELLEGI_DIZIN: '/x' } as any), '/x');
});

test('the key ignores key order but changes with model, prompt, input or tool', () => {
  const body = { model: 'claude-haiku-5-5', system: [{ type: 'text', text: 'kural' }], messages: [{ role: 'user', content: '2 ayran' }], tools: [{ name: 't' }] };
  const k = responseCacheKey(body);
  assert.equal(responseCacheKey({ tools: body.tools, messages: body.messages, system: body.system, model: body.model }), k);
  assert.notEqual(responseCacheKey({ ...body, model: 'claude-sonnet-5-5' }), k);
  assert.notEqual(responseCacheKey({ ...body, system: [{ type: 'text', text: 'kural!' }] }), k);
  assert.notEqual(responseCacheKey({ ...body, messages: [{ role: 'user', content: '3 ayran' }] }), k);
  assert.notEqual(responseCacheKey({ ...body, tools: [{ name: 'u' }] }), k);
  assert.equal(stableJson({ a: undefined, b: 1 }), '{"b":1}');
});

test('write then read; a missing entry is null', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yanit-onbellek-'));
  try {
    assert.equal(readCached(dir, 'yok'), null);
    writeCached(path.join(dir, 'alt'), 'k', { content: [{ type: 'text', text: 'ok' }] });
    assert.deepEqual(readCached(path.join(dir, 'alt'), 'k'), { content: [{ type: 'text', text: 'ok' }] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
