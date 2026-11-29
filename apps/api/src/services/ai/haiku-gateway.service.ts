import Anthropic from '@anthropic-ai/sdk';
import { createLogger } from '../../logger';
import redis from '../../db/redis';
import { readCached, responseCacheDir, responseCacheKey, writeCached } from './response-cache';

const logger = createLogger();

/**
 * HAIKU GATEWAY — one place for every guest-path model call that runs on
 * Claude Haiku instead of the OpenAI-compatible client.
 *
 * Same call pattern as HORECAS's small-model guest path:
 *  - model `claude-haiku-5-5` (NLU_ANTHROPIC_MODEL overrides),
 *  - JSON forced through a single tool (`tool_choice: {type:'tool'}`),
 *  - prompt caching: the stable system block carries `cache_control`,
 *    request-specific text comes after it,
 *  - 15 s timeout, ONE retry on timeout only (SDK retries off) — on any other
 *    failure, or a second timeout, the caller falls back to today's path,
 *  - a daily USD cap (Istanbul day) — over the cap the gateway refuses and
 *    the caller falls back.
 *
 * SWITCH: NLU_PROVIDER=anthropic AND ANTHROPIC_API_KEY. With the switch off
 * nothing here is called and production behaves exactly as before.
 */

export const HAIKU_DEFAULT_MODEL = 'claude-haiku-5-5';
/** 15 s + ONE retry on timeout (manager 29.11): the guest waits ≲ 30 s, never 40+ s. */
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_DAILY_USD = 10;

/** USD per 1M tokens (Anthropic first-party, prompt ≤100K tokens). */
interface Price {
  in: number;
  out: number;
  cacheRead: number;
  cacheWrite: number;
}
const PRICES: Array<[RegExp, Price]> = [
  [/^claude-haiku-5-5/, { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }],
  [/^claude-haiku-4-5/, { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 }],
  [/^claude-sonnet-5-5/, { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
  [/^claude-sonnet-4-6/, { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 }],
  [/^claude-opus-5-5/, { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 }],
];
/** Unknown model: priced at the top tier so the cap never under-counts (review 28.11). */
const FALLBACK_PRICE: Price = { in: 8, out: 40, cacheRead: 0.8, cacheWrite: 10 };
/** Long prompts (>100K) are billed at 5x on Haiku 5.5. */
const LONG_PROMPT_TOKENS = 100_000;

export interface HaikuUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export function priceFor(model: string): Price {
  const hit = PRICES.find(([re]) => re.test(model));
  return hit ? hit[1] : FALLBACK_PRICE;
}

/** Cost of one call in micro-USD (integer). */
export function costMicroUsd(model: string, u: HaikuUsage): number {
  const p = priceFor(model);
  const promptTokens = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  const mult = /^claude-haiku-5-5/.test(model) && promptTokens > LONG_PROMPT_TOKENS ? 5 : 1;
  const usd =
    (u.inputTokens * p.in + u.outputTokens * p.out + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite) /
    1_000_000;
  return Math.round(usd * mult * 1_000_000);
}

export class HaikuUnavailableError extends Error {
  constructor(
    readonly reason: 'disabled' | 'spend_cap' | 'timeout' | 'api' | 'refusal' | 'no_tool' | 'max_tokens',
    message?: string,
  ) {
    super(message || `haiku unavailable: ${reason}`);
    this.name = 'HaikuUnavailableError';
  }
}

export interface StructuredRequest {
  /** Log / usage label: 'extract' | 'intent' | 'answer' | 'upsell' | 'reply' */
  feature: string;
  /** Stable prefix — cached. Must not contain per-request data. */
  stableSystem: string;
  /** Request-specific system text (menu candidates, cart, situation). Not cached. */
  dynamicSystem?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  tool: { name: string; description: string; inputSchema: Record<string, unknown> };
  maxTokens?: number;
  tenantId?: string;
}

export interface StructuredResult<T> {
  data: T;
  model: string;
  usage: HaikuUsage;
  costMicroUsd: number;
  durationMs: number;
}

interface Totals extends HaikuUsage {
  calls: number;
  failures: number;
  costMicroUsd: number;
  /** Answered from the loop-run response cache (free); 0 outside scenario loops. */
  responseCacheHits: number;
  /** Calls that timed out (each retried once); counted apart for the measurement. */
  timeouts: number;
}

function emptyTotals(): Totals {
  return { calls: 0, failures: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0, responseCacheHits: 0, timeouts: 0 };
}

/** Istanbul calendar day (UTC+3, no DST) — the spend cap resets at local midnight. */
export function istanbulDay(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

export interface TextRequest {
  feature: string;
  stableSystem: string;
  dynamicSystem?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxTokens?: number;
  model?: string;
  tenantId?: string;
}

export interface TextResult {
  text: string;
  model: string;
  usage: HaikuUsage;
  costMicroUsd: number;
}

export class HaikuGatewayService {
  private client: Anthropic | null = null;
  /** In-process counters (per feature + overall); the runner reads them. */
  private totals = new Map<string, Totals>();
  /** Daily spend, in-process (the API runs as one process per host). */
  private spent = { day: '', microUsd: 0 };

  /** True when guest-path NLU should go through Haiku. */
  isEnabled(): boolean {
    return (process.env.NLU_PROVIDER || '').trim().toLowerCase() === 'anthropic' && !!process.env.ANTHROPIC_API_KEY;
  }

  model(): string {
    return (process.env.NLU_ANTHROPIC_MODEL || '').trim() || HAIKU_DEFAULT_MODEL;
  }

  private timeoutMs(): number {
    const v = Number(process.env.NLU_ANTHROPIC_TIMEOUT_MS);
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_TIMEOUT_MS;
  }

  /** Daily cap in micro-USD; 0 → gateway closed. */
  private capMicroUsd(): number {
    const raw = process.env.NLU_ANTHROPIC_DAILY_USD;
    const v = raw === undefined || raw.trim() === '' ? DEFAULT_DAILY_USD : Number(raw);
    return Number.isFinite(v) && v >= 0 ? Math.round(v * 1_000_000) : Math.round(DEFAULT_DAILY_USD * 1_000_000);
  }

  private getClient(): Anthropic {
    if (!this.client) {
      // maxRetries 0: a slow / failing call falls back at once instead of
      // retrying for minutes while the guest waits.
      this.client = new Anthropic({ timeout: this.timeoutMs(), maxRetries: 0 });
    }
    return this.client;
  }

  /** Today's spend so far in THIS process (micro-USD). */
  spentTodayMicroUsd(): number {
    const day = istanbulDay();
    if (this.spent.day !== day) this.spent = { day, microUsd: 0 };
    return this.spent.microUsd;
  }

  /**
   * Today's spend across processes and restarts: Redis counter per Istanbul
   * day (review 28.11: an in-process counter reset on every deploy and was
   * multiplied by the number of processes). The larger of the two is used;
   * if Redis is down the in-process counter still guards.
   */
  private async spentTodayShared(): Promise<number> {
    const local = this.spentTodayMicroUsd();
    try {
      const v = await redis.get(`haiku:spend:${istanbulDay()}`);
      const n = Number(v);
      return Number.isFinite(n) && n > local ? n : local;
    } catch {
      return local;
    }
  }

  private async addSpend(microUsd: number): Promise<void> {
    this.spentTodayMicroUsd();
    this.spent.microUsd += microUsd;
    if (microUsd <= 0) return;
    try {
      const key = `haiku:spend:${istanbulDay()}`;
      await redis.incrby(key, microUsd);
      await redis.expire(key, 3 * 24 * 3600);
    } catch {
      /* in-process counter still applies */
    }
  }

  /**
   * messages.create, or — in scenario loop runs only (see response-cache.ts) —
   * the stored answer to the identical request, with zero usage (free).
   */
  private async create(
    params: Anthropic.MessageCreateParamsNonStreaming,
    feature = 'unknown',
  ): Promise<{ resp: Anthropic.Message; cacheHit: boolean }> {
    const dir = responseCacheDir();
    if (!dir) return { resp: await this.callWithRetry(params, feature), cacheHit: false };
    const key = responseCacheKey(params);
    const hit = readCached<Anthropic.Message>(dir, key);
    if (hit) {
      const usage = { ...hit.usage, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      return { resp: { ...hit, usage } as Anthropic.Message, cacheHit: true };
    }
    const resp = await this.callWithRetry(params, feature);
    writeCached(dir, key, resp);
    return { resp, cacheHit: false };
  }

  /**
   * One model call; a TIMEOUT is retried once (nothing has been applied yet —
   * the caller only acts on the returned answer, so a retry can not apply a
   * message twice). Other errors are not retried (fall back at once).
   */
  private async callWithRetry(params: Anthropic.MessageCreateParamsNonStreaming, feature: string): Promise<Anthropic.Message> {
    try {
      return await this.getClient().messages.create(params);
    } catch (error) {
      if (!(error instanceof Anthropic.APIConnectionTimeoutError)) throw error;
      this.countTimeout(feature);
      logger.warn({ feature, timeoutMs: this.timeoutMs() }, 'Haiku call timed out, retrying once');
      try {
        return await this.getClient().messages.create(params);
      } catch (again) {
        if (again instanceof Anthropic.APIConnectionTimeoutError) this.countTimeout(feature);
        throw again;
      }
    }
  }

  private countTimeout(feature: string): void {
    for (const key of [feature, '_all']) {
      const t = this.totals.get(key) ?? emptyTotals();
      t.timeouts += 1;
      this.totals.set(key, t);
    }
  }

  getTotals(): Record<string, Totals> {
    return Object.fromEntries([...this.totals.entries()].map(([k, v]) => [k, { ...v }]));
  }

  resetTotals(): void {
    this.totals.clear();
  }

  private addTotals(feature: string, usage: HaikuUsage | null, cost: number, failed: boolean, cacheHit = false): void {
    for (const key of [feature, '_all']) {
      const t = this.totals.get(key) ?? emptyTotals();
      t.calls += 1;
      if (cacheHit) t.responseCacheHits += 1;
      if (failed) t.failures += 1;
      if (usage) {
        t.inputTokens += usage.inputTokens;
        t.outputTokens += usage.outputTokens;
        t.cacheReadTokens += usage.cacheReadTokens;
        t.cacheWriteTokens += usage.cacheWriteTokens;
      }
      t.costMicroUsd += cost;
      this.totals.set(key, t);
    }
  }

  /**
   * One forced-tool call. Resolves with the tool input, or throws
   * HaikuUnavailableError — callers catch it and take today's path.
   */
  async structured<T>(req: StructuredRequest): Promise<StructuredResult<T>> {
    if (!this.isEnabled()) throw new HaikuUnavailableError('disabled');

    const cap = this.capMicroUsd();
    const spentNow = cap === 0 ? 0 : await this.spentTodayShared();
    if (cap === 0 || spentNow >= cap) {
      logger.warn({ feature: req.feature, spentMicroUsd: spentNow, capMicroUsd: cap }, 'Haiku daily spend cap reached, falling back');
      this.addTotals(req.feature, null, 0, true);
      throw new HaikuUnavailableError('spend_cap');
    }

    const model = this.model();
    const system: Anthropic.TextBlockParam[] = [
      { type: 'text', text: req.stableSystem, cache_control: { type: 'ephemeral' } },
    ];
    if (req.dynamicSystem && req.dynamicSystem.trim()) {
      system.push({ type: 'text', text: req.dynamicSystem });
    }

    const messages = normalizeMessages(req.messages);
    const started = Date.now();
    let resp: Anthropic.Message;
    let cacheHit = false;
    try {
      ({ resp, cacheHit } = await this.create(
        {
        model,
        max_tokens: req.maxTokens ?? 1024,
        system,
        messages,
        tools: [
          {
            name: req.tool.name,
            description: req.tool.description,
            input_schema: req.tool.inputSchema as Anthropic.Tool.InputSchema,
          },
        ],
        // Forced tool call: Haiku 5.5 accepts it and skips thinking (cheap, fast).
        tool_choice: { type: 'tool', name: req.tool.name },
        },
        req.feature,
      ));
    } catch (error) {
      this.addTotals(req.feature, null, 0, true);
      const timeout = error instanceof Anthropic.APIConnectionTimeoutError;
      logger.warn(
        {
          feature: req.feature,
          model,
          status: error instanceof Anthropic.APIError ? error.status : undefined,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - started,
        },
        'Haiku call failed, falling back',
      );
      throw new HaikuUnavailableError(timeout ? 'timeout' : 'api');
    }

    const usage: HaikuUsage = {
      inputTokens: resp.usage?.input_tokens ?? 0,
      outputTokens: resp.usage?.output_tokens ?? 0,
      cacheReadTokens: resp.usage?.cache_read_input_tokens ?? 0,
      cacheWriteTokens: resp.usage?.cache_creation_input_tokens ?? 0,
    };
    const cost = costMicroUsd(model, usage);
    await this.addSpend(cost);
    const durationMs = Date.now() - started;

    const fail = (reason: HaikuUnavailableError['reason']) => {
      this.addTotals(req.feature, usage, cost, true, cacheHit);
      logger.warn({ feature: req.feature, model, stopReason: resp.stop_reason, durationMs }, `Haiku returned no usable tool call (${reason}), falling back`);
      return new HaikuUnavailableError(reason);
    };
    if (resp.stop_reason === 'refusal') throw fail('refusal');
    if (resp.stop_reason === 'max_tokens') throw fail('max_tokens');
    const block = resp.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === req.tool.name,
    );
    if (!block || typeof block.input !== 'object' || block.input === null) throw fail('no_tool');

    this.addTotals(req.feature, usage, cost, false, cacheHit);
    logger.info(
      { feature: req.feature, model, tenantId: req.tenantId, durationMs, ...usage, costMicroUsd: cost },
      'Haiku call completed',
    );
    return { data: block.input as T, model, usage, costMicroUsd: cost, durationMs };
  }

  /** Free-text reply with the same guards (cap, timeout, cache). Null on any failure — caller keeps its local text. */
  async text(req: TextRequest): Promise<TextResult | null> {
    if (!this.isEnabled()) return null;
    const cap = this.capMicroUsd();
    if (cap === 0 || (await this.spentTodayShared()) >= cap) {
      this.addTotals(req.feature, null, 0, true);
      logger.warn({ feature: req.feature }, 'Haiku daily spend cap reached, keeping local text');
      return null;
    }
    const model = req.model || this.model();
    const system: Anthropic.TextBlockParam[] = [
      { type: 'text', text: req.stableSystem, cache_control: { type: 'ephemeral' } },
    ];
    if (req.dynamicSystem && req.dynamicSystem.trim()) system.push({ type: 'text', text: req.dynamicSystem });
    const started = Date.now();
    try {
      const { resp, cacheHit } = await this.create(
        {
          model,
          max_tokens: req.maxTokens ?? 1024,
          system,
          messages: normalizeMessages(req.messages),
          // A short rewrite: little or no thinking (Haiku 5.5 thinks by default).
          ...(/^claude-haiku-5/.test(model) ? { output_config: { effort: 'low' as const } } : {}),
        },
        req.feature,
      );
      const usage: HaikuUsage = {
        inputTokens: resp.usage?.input_tokens ?? 0,
        outputTokens: resp.usage?.output_tokens ?? 0,
        cacheReadTokens: resp.usage?.cache_read_input_tokens ?? 0,
        cacheWriteTokens: resp.usage?.cache_creation_input_tokens ?? 0,
      };
      const cost = costMicroUsd(model, usage);
      await this.addSpend(cost);
      const text = resp.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();
      const ok = resp.stop_reason !== 'refusal' && resp.stop_reason !== 'max_tokens' && !!text;
      this.addTotals(req.feature, usage, cost, !ok, cacheHit);
      logger.info(
        { feature: req.feature, model, durationMs: Date.now() - started, ...usage, costMicroUsd: cost, stopReason: resp.stop_reason },
        'Haiku text call completed',
      );
      return ok ? { text, model, usage, costMicroUsd: cost } : null;
    } catch (error) {
      this.addTotals(req.feature, null, 0, true);
      logger.warn(
        {
          feature: req.feature,
          model,
          status: error instanceof Anthropic.APIError ? error.status : undefined,
          error: error instanceof Error ? error.message : String(error),
        },
        'Haiku text call failed, keeping local text',
      );
      return null;
    }
  }
}

/**
 * Anthropic requires the first message to be a user turn and every turn to
 * have content. Same-role neighbours are merged (the API would merge them
 * anyway; merging keeps the prompt deterministic for caching).
 */
export function normalizeMessages(
  input: Array<{ role: 'user' | 'assistant'; content: string }>,
): Anthropic.MessageParam[] {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const m of input) {
    const content = (m.content || '').trim();
    if (!content) continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n\n${content}`;
    else out.push({ role: m.role, content });
  }
  while (out.length > 0 && out[0].role !== 'user') out.shift();
  if (out.length === 0) out.push({ role: 'user', content: '(bos mesaj)' });
  // The conversation must end with the customer's turn (no prefill on Haiku 5.5).
  if (out[out.length - 1].role !== 'user') out.push({ role: 'user', content: '(devam)' });
  return out;
}

export const haikuGatewayService = new HaikuGatewayService();
