/**
 * Haiku gateway (NLU_PROVIDER=anthropic) — switch, guards, fallbacks.
 *
 * The Anthropic client is replaced by an in-memory fake: no test reaches the
 * network. scripts/test-api.mjs also removes every real LLM key from the env.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import {
  haikuGatewayService,
  costMicroUsd,
  normalizeMessages,
  istanbulDay,
  HaikuUnavailableError,
} from '../ai/haiku-gateway.service';
import { llmExtractorService, normalizeExtraction } from '../nlu/llm-extractor.service';
import { intentAnalysisService } from '../nlu/intent-analysis.service';
import { conversationAnswerService } from '../nlu/conversation-answer.service';
import { claudeClientService } from '../ai/claude-client.service';
import { menuService } from '../menu.service';

const gw = haikuGatewayService as any;
const ENV_KEYS = ['NLU_PROVIDER', 'ANTHROPIC_API_KEY', 'NLU_ANTHROPIC_MODEL', 'NLU_ANTHROPIC_DAILY_USD', 'AI_MODEL_SIMPLE', 'AI_MODEL_COMPLEX'];
const saved: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];

const restores: Array<() => void> = [];
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  while (restores.length) restores.pop()!();
  gw.client = null;
  gw.spent = { day: '', microUsd: 0 };
  haikuGatewayService.resetTotals();
});

function enable(): void {
  process.env.NLU_PROVIDER = 'anthropic';
  process.env.ANTHROPIC_API_KEY = 'test-placeholder-not-a-key';
}

type Body = Record<string, any>;
/** Fake Anthropic client: records request bodies, answers with `reply(body)`. */
function fakeClient(reply: (body: Body) => unknown): Body[] {
  const bodies: Body[] = [];
  gw.client = {
    messages: {
      create: async (body: Body) => {
        bodies.push(body);
        const r = reply(body);
        if (r instanceof Error) throw r;
        return r;
      },
    },
  };
  return bodies;
}

function toolMessage(name: string, input: unknown, usage: Partial<Record<string, number>> = {}): unknown {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 'tu_1', name, input }],
    usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage },
  };
}

function stub(obj: object, key: string, impl: (...args: any[]) => unknown): void {
  const target = obj as Record<string, unknown>;
  const orig = target[key];
  target[key] = impl;
  restores.push(() => {
    target[key] = orig;
  });
}

const CANDIDATES = [
  { menuItemId: 'mi-marg', name: 'Margherita', category: 'Eko Pizzalar', basePrice: 450, synonymsMatched: [], score: 0.9 },
];

// ---------------------------------------------------------------- switch

test('switch off: gateway disabled, extractor unavailable without an OpenAI key (behaviour as before)', async () => {
  delete process.env.NLU_PROVIDER;
  process.env.ANTHROPIC_API_KEY = 'test-placeholder-not-a-key';
  assert.equal(haikuGatewayService.isEnabled(), false);
  assert.equal(llmExtractorService.isAvailable(), false);
  assert.equal(intentAnalysisService.isAvailable(), false);
  await assert.rejects(
    haikuGatewayService.structured({ feature: 't', stableSystem: 's', messages: [], tool: { name: 'x', description: '', inputSchema: {} } }),
    (e: unknown) => e instanceof HaikuUnavailableError && e.reason === 'disabled',
  );
  // switch off: the OpenAI-only extractor throws exactly like before
  await assert.rejects(llmExtractorService.extractOrder('bir margherita', CANDIDATES, new Map()), /OpenAI client not configured/);
});

test('switch needs both NLU_PROVIDER=anthropic and ANTHROPIC_API_KEY', () => {
  process.env.NLU_PROVIDER = 'anthropic';
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(haikuGatewayService.isEnabled(), false);
  process.env.ANTHROPIC_API_KEY = 'test-placeholder-not-a-key';
  assert.equal(haikuGatewayService.isEnabled(), true);
  process.env.NLU_PROVIDER = 'openai';
  assert.equal(haikuGatewayService.isEnabled(), false);
});

test('default model is claude-haiku-5-5; NLU_ANTHROPIC_MODEL overrides', () => {
  enable();
  assert.equal(haikuGatewayService.model(), 'claude-haiku-5-5');
  process.env.NLU_ANTHROPIC_MODEL = 'claude-haiku-4-5';
  assert.equal(haikuGatewayService.model(), 'claude-haiku-4-5');
});

// ---------------------------------------------------------------- request shape

test('structured(): forced tool, cached stable system block, dynamic block after it, no sampling params', async () => {
  enable();
  const bodies = fakeClient(() => toolMessage('rec', { ok: true }));
  const res = await haikuGatewayService.structured<{ ok: boolean }>({
    feature: 'extract',
    stableSystem: 'KURALLAR',
    dynamicSystem: 'ADAYLAR',
    messages: [
      { role: 'assistant', content: 'Hosgeldiniz' },
      { role: 'user', content: 'merhaba' },
      { role: 'user', content: 'bir pizza' },
    ],
    tool: { name: 'rec', description: 'd', inputSchema: { type: 'object' } },
  });
  assert.deepEqual(res.data, { ok: true });
  const b = bodies[0];
  assert.equal(b.model, 'claude-haiku-5-5');
  assert.deepEqual(b.tool_choice, { type: 'tool', name: 'rec' });
  assert.deepEqual(b.system[0], { type: 'text', text: 'KURALLAR', cache_control: { type: 'ephemeral' } });
  assert.deepEqual(b.system[1], { type: 'text', text: 'ADAYLAR' });
  assert.equal(b.temperature, undefined);
  // leading assistant turn dropped, same-role turns merged, ends with the user
  assert.deepEqual(b.messages, [{ role: 'user', content: 'merhaba\n\nbir pizza' }]);
});

test('client is built with a 15 s timeout and no SDK retries', () => {
  enable();
  const c = gw.getClient();
  assert.equal(c.timeout, 15_000);
  assert.equal(c.maxRetries, 0);
});

// ---------------------------------------------------------------- guards / fallbacks

test('spend cap: once today\'s spend reaches NLU_ANTHROPIC_DAILY_USD the gateway refuses (fallback)', async () => {
  enable();
  process.env.NLU_ANTHROPIC_DAILY_USD = '0.001'; // 1000 micro-USD
  let calls = 0;
  fakeClient(() => {
    calls++;
    // 10k input tokens = 1000 micro-USD on Haiku 5.5
    return toolMessage('rec', {}, { input_tokens: 10_000, output_tokens: 0 });
  });
  const req = { feature: 'x', stableSystem: 's', messages: [{ role: 'user' as const, content: 'a' }], tool: { name: 'rec', description: '', inputSchema: {} } };
  await haikuGatewayService.structured(req);
  await assert.rejects(haikuGatewayService.structured(req), (e: unknown) => e instanceof HaikuUnavailableError && e.reason === 'spend_cap');
  assert.equal(calls, 1);
  process.env.NLU_ANTHROPIC_DAILY_USD = '0';
  gw.spent = { day: '', microUsd: 0 };
  await assert.rejects(haikuGatewayService.structured(req), (e: unknown) => e instanceof HaikuUnavailableError && e.reason === 'spend_cap');
});

test('API error / refusal / missing tool call → HaikuUnavailableError (caller falls back)', async () => {
  enable();
  const req = { feature: 'x', stableSystem: 's', messages: [{ role: 'user' as const, content: 'a' }], tool: { name: 'rec', description: '', inputSchema: {} } };
  fakeClient(() => new Anthropic.APIConnectionError({ message: 'down' }));
  await assert.rejects(haikuGatewayService.structured(req), (e: unknown) => e instanceof HaikuUnavailableError && e.reason === 'api');
  fakeClient(() => ({ ...(toolMessage('rec', {}) as object), stop_reason: 'refusal', content: [] }));
  await assert.rejects(haikuGatewayService.structured(req), (e: unknown) => e instanceof HaikuUnavailableError && e.reason === 'refusal');
  fakeClient(() => ({ ...(toolMessage('rec', {}) as object), stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] }));
  await assert.rejects(haikuGatewayService.structured(req), (e: unknown) => e instanceof HaikuUnavailableError && e.reason === 'no_tool');
  assert.equal(haikuGatewayService.getTotals()._all.failures, 3);
});

test('cost: Haiku 5.5 rates incl. cache read/write; long prompt ×5', () => {
  assert.equal(costMicroUsd('claude-haiku-5-5', { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }), 10_000);
  assert.equal(costMicroUsd('claude-haiku-5-5', { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }), 500_000); // >100K → ×5
  assert.equal(costMicroUsd('claude-haiku-5-5', { inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 }), 500_000);
  assert.equal(costMicroUsd('claude-haiku-5-5', { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 }), 50_000); // >100K → ×5 of 10_000
  assert.equal(costMicroUsd('claude-haiku-5-5', { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 3000, cacheWriteTokens: 0 }), 180);
});

test('istanbulDay rolls over at 21:00 UTC', () => {
  assert.equal(istanbulDay(new Date('2026-11-28T20:59:00Z')), '2026-11-28');
  assert.equal(istanbulDay(new Date('2026-11-28T21:00:00Z')), '2026-11-29');
});

test('normalizeMessages never sends an empty list or a trailing assistant turn', () => {
  assert.deepEqual(normalizeMessages([]), [{ role: 'user', content: '(bos mesaj)' }]);
  const out = normalizeMessages([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]);
  assert.equal(out[out.length - 1].role, 'user');
});

// ---------------------------------------------------------------- callers

test('extractor on Haiku: prefix cached, candidates in the dynamic block, output normalized', async () => {
  enable();
  const bodies = fakeClient(() =>
    toolMessage('record_order_extraction', {
      items: [
        { menuItemId: '[U1]', qty: 0, optionSelections: [{ groupName: 'x' }], action: 'weird', itemConfidence: 4 },
        { menuItemId: 'u9', qty: 1, action: 'add' }, // unknown code → dropped, never guessed
      ],
      confidence: '0.9',
    }),
  );
  const r = await llmExtractorService.extractOrder('bir margherita', CANDIDATES, new Map(), [], undefined, undefined);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0], {
    menuItemId: 'mi-marg', qty: 1, optionSelections: [], extras: [], notes: null, action: 'add', itemConfidence: 1,
  });
  assert.equal(r.confidence, 0.9);
  assert.equal(r.clarificationQuestion, null);
  assert.deepEqual(r.missingFields, []);
  const b = bodies[0];
  assert.ok(b.system[0].text.startsWith('Sen bir restoran siparis asistanisin.'));
  assert.ok(b.system[0].cache_control);
  assert.ok(!b.system[0].text.includes('Margherita ('), 'candidates must stay out of the cached prefix');
  // short codes instead of long ids (Haiku copied the wrong cuid: "1 ayran" → High Five Özel)
  assert.ok(b.system[1].text.includes('[u1] Margherita'));
  assert.ok(!b.system[1].text.includes('mi-marg'));
});

test('extractor: cart lines in MEVCUT SIPARIS use the same short codes', async () => {
  enable();
  const bodies = fakeClient(() => toolMessage('record_order_extraction', { items: [{ menuItemId: 'u2', qty: 1, action: 'add' }], confidence: 0.9 }));
  const cands = [...CANDIDATES, { menuItemId: 'mi-ayran', name: 'Ayran', category: 'İçecek', basePrice: 45, synonymsMatched: [], score: 1 }];
  const r = await llmExtractorService.extractOrder('bir de 1 ayran', cands, new Map(), [], '- 1x Margherita [mi-marg]');
  assert.equal(r.items[0].menuItemId, 'mi-ayran');
  assert.ok(bodies[0].system[1].text.includes('- 1x Margherita [u1]'));
});

test('extractor: Haiku failure without an OpenAI client rethrows (orchestrator hands off as today)', async () => {
  enable();
  fakeClient(() => new Anthropic.APIConnectionError({ message: 'down' }));
  await assert.rejects(llmExtractorService.extractOrder('bir margherita', CANDIDATES, new Map()), HaikuUnavailableError);
});

test('normalizeExtraction drops items without an id and keeps valid ones', () => {
  const r = normalizeExtraction({ items: [{ qty: 2 }, { menuItemId: 'a', qty: 2, action: 'remove', notes: '' }], orderNotes: 'zile basmayin' });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].action, 'remove');
  assert.equal(r.items[0].qty, 2);
  assert.equal(r.items[0].notes, null);
  assert.equal(r.orderNotes, 'zile basmayin');
  assert.deepEqual(normalizeExtraction(null).items, []);
});

test('intent analysis on Haiku; failure → null (as when the local LLM is down)', async () => {
  enable();
  fakeClient(() =>
    toolMessage('record_analysis', {
      language: 'tr', intents: ['order_item'], actionableIntentCount: 2.4, urgency: 'high',
      isConfirmation: false, negativeConstraint: false, negativeConstraintText: null,
    }),
  );
  const a = await intentAnalysisService.analyze('acele bir pizza, sogan olmasin');
  assert.ok(a);
  assert.equal(a!.actionableIntentCount, 2);
  assert.equal(a!.urgency, 'high');
  assert.equal(a!.negativeConstraint, true, 'regex detector is still OR-ed in');
  fakeClient(() => new Anthropic.APIConnectionError({ message: 'down' }));
  assert.equal(await intentAnalysisService.analyze('merhaba'), null);
});

test('conversation answer: stable + dynamic parts are byte-identical to the old single prompt', () => {
  const svc = conversationAnswerService as any;
  const opts = {
    menuBlock: 'MENU:\n- Margherita - 450.00 TL',
    cart: [{ name: 'Margherita', qty: 1, unitPrice: 450, notes: 'Az pismis' }],
    cartTotal: 450,
    recentProducts: ['Margherita'],
    priceObjection: true,
  };
  const parts = svc.buildSystemPromptParts(opts);
  assert.equal(parts.stable + parts.dynamic, svc.buildSystemPrompt(opts));
  assert.ok(parts.stable.includes('MENU:'));
  assert.ok(!parts.stable.includes('SEPETI'), 'cart must stay out of the cached prefix');
});

test('conversation answer on Haiku returns the tool reply', async () => {
  enable();
  stub(menuService, 'getPublishedMenu', async () => ({
    categories: [{ name: 'Pizza', items: [{ id: 'mi-marg', name: 'Margherita', basePrice: 450, isActive: true, description: 'domates, mozzarella' }] }],
  }));
  fakeClient(() => toolMessage('send_answer', { scope: 'restoran', reply: 'Margherita 450 TL, icinde domates ve mozzarella var.' }));
  const r = await conversationAnswerService.answer({ tenantId: 't', conversationId: 'c', userText: 'margherita icinde ne var' });
  assert.deepEqual(r, { text: 'Margherita 450 TL, icinde domates ve mozzarella var.', kind: 'answer' });
});

test('hybrid reply rewrite on Haiku: haiku-5-5 for both routes, guarded text call', async () => {
  enable();
  const bodies = fakeClient(() => ({
    id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn',
    content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'Hangi pizzayi istersiniz?' }],
    usage: { input_tokens: 10, output_tokens: 5 },
  }));
  const r = await claudeClientService.generateReply({
    choice: 'sonnet',
    system: 'RULES+MENU',
    systemParts: { stable: 'RULES', dynamic: '+MENU' },
    messages: [{ role: 'user', content: 'pizza' }],
  });
  assert.deepEqual(r, { text: 'Hangi pizzayi istersiniz?', model: 'claude-haiku-5-5' });
  assert.equal(bodies[0].model, 'claude-haiku-5-5');
  assert.deepEqual(bodies[0].output_config, { effort: 'low' });
  assert.equal(bodies[0].system[0].text, 'RULES');
  // explicit override still wins
  process.env.AI_MODEL_COMPLEX = 'claude-sonnet-5-5';
  await claudeClientService.generateReply({ choice: 'sonnet', system: 'S', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(bodies[1].model, 'claude-sonnet-5-5');
  assert.equal(bodies[1].output_config, undefined);
});

test('loop-run response cache: the identical request is answered free, a changed one goes to the model', async () => {
  enable();
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(require('node:path').join(tmpdir(), 'gw-onbellek-'));
  process.env.NLU_YANIT_ONBELLEGI_DIZIN = dir;
  restores.push(() => {
    delete process.env.NLU_YANIT_ONBELLEGI_DIZIN;
    rmSync(dir, { recursive: true, force: true });
  });
  const bodies = fakeClient(() => toolMessage('t', { ok: 1 }));
  const req = { feature: 'extract', stableSystem: 'kural', messages: [{ role: 'user' as const, content: '2 ayran' }], tool: { name: 't', description: 'd', inputSchema: { type: 'object' } } };
  const a = await haikuGatewayService.structured<{ ok: number }>(req);
  const b = await haikuGatewayService.structured<{ ok: number }>(req);
  assert.equal(bodies.length, 1);
  assert.deepEqual(b.data, a.data);
  assert.ok(a.costMicroUsd > 0);
  assert.equal(b.costMicroUsd, 0);
  await haikuGatewayService.structured({ ...req, messages: [{ role: 'user', content: '3 ayran' }] });
  assert.equal(bodies.length, 2);
  const t = haikuGatewayService.getTotals()._all;
  assert.equal(t.calls, 3);
  assert.equal(t.responseCacheHits, 1);
});

test('loop-run response cache is never used outside NODE_ENV=test', async () => {
  enable();
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  process.env.NLU_YANIT_ONBELLEGI_DIZIN = '/nonexistent-should-not-be-written';
  restores.push(() => {
    process.env.NODE_ENV = env;
    delete process.env.NLU_YANIT_ONBELLEGI_DIZIN;
  });
  const bodies = fakeClient(() => toolMessage('t', { ok: 1 }));
  const req = { feature: 'extract', stableSystem: 'kural', messages: [{ role: 'user' as const, content: 'x' }], tool: { name: 't', description: 'd', inputSchema: { type: 'object' } } };
  await haikuGatewayService.structured(req);
  await haikuGatewayService.structured(req);
  assert.equal(bodies.length, 2);
  assert.equal(haikuGatewayService.getTotals()._all.responseCacheHits, 0);
});

test('timeout: retried ONCE with the same request; the answer is used once', async () => {
  enable();
  let n = 0;
  const bodies = fakeClient(() => (++n === 1 ? new Anthropic.APIConnectionTimeoutError() : toolMessage('t', { items: ['ayran'] })));
  const req = { feature: 'extract', stableSystem: 'kural', messages: [{ role: 'user' as const, content: '2 ayran' }], tool: { name: 't', description: 'd', inputSchema: { type: 'object' } } };
  const r = await haikuGatewayService.structured<{ items: string[] }>(req);
  assert.deepEqual(r.data, { items: ['ayran'] });
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0], bodies[1]);
  const t = haikuGatewayService.getTotals();
  assert.equal(t._all.timeouts, 1);
  assert.equal(t._all.calls, 1);
  assert.equal(t._all.failures, 0);
});

test('two timeouts → HaikuUnavailableError(timeout), never a third try; other errors are not retried', async () => {
  enable();
  const bodies = fakeClient(() => new Anthropic.APIConnectionTimeoutError());
  const req = { feature: 'extract', stableSystem: 'kural', messages: [{ role: 'user' as const, content: 'x' }], tool: { name: 't', description: 'd', inputSchema: { type: 'object' } } };
  await assert.rejects(haikuGatewayService.structured(req), (e: any) => e instanceof HaikuUnavailableError && e.reason === 'timeout');
  assert.equal(bodies.length, 2);
  assert.equal(haikuGatewayService.getTotals()._all.timeouts, 2);
  haikuGatewayService.resetTotals();
  const b2 = fakeClient(() => new Anthropic.APIError(500, undefined, 'boom', undefined as any));
  await assert.rejects(haikuGatewayService.structured(req));
  assert.equal(b2.length, 1);
});
