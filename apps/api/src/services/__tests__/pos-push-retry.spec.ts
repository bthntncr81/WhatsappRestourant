/**
 * POS push retry (manager decision 28.11.2026): a confirmed order that did not
 * reach the POS used to stay confirmed with only a log line. Now: state on
 * the order, staff notice, SYSTEM note, worker retries 1 / 5 / 15 min later,
 * OtOrder's 409 counts as success (no duplicate order), after the last retry
 * "enter it by hand". The customer is never told anything.
 * An in-memory order table that understands the where shapes used by the
 * service (null / lte / notIn / equality), so the conditional claim really
 * decides who pushes.
 * Run: node scripts/test-api.mjs pos-push-retry
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { posIntegrationService, posPushStateOf, POS_NOTE_MARKER } from '../pos-integration.service';
import { whatsappService } from '../whatsapp.service';
import { whatsappProviderService } from '../whatsapp-provider.service';
import { whatsappConfigService } from '../whatsapp-config.service';
import { orderService } from '../order.service';

const fake = prismaClient as unknown as FakePrisma;
const realFetch = globalThis.fetch;
const restores: Array<() => void> = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  while (restores.length) restores.pop()!();
  fake.__reset();
});

const STAFF_PHONE = '905000000001';
const CUSTOMER_PHONE = '905999999999';
const MIN = 60_000;

type Row = Record<string, any>;
function cond(row: Row, where: Record<string, any>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'tenant') return true; // tenant POS settings: the tenant handler below
    if (v === null) return row[k] == null;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v && v.not === null) return row[k] != null;
      if ('lte' in v) return row[k] != null && +row[k] <= +v.lte;
      if ('notIn' in v) return !v.notIn.includes(row[k]);
      if ('in' in v) return v.in.includes(row[k]);
      return true;
    }
    return row[k] === v;
  });
}

interface World {
  orders: Row[];
  notes: string[];
  staff: Array<{ phone: string; text: string }>;
  customer: string[];
  pushes: number;
}

function world(over: Row = {}, opts: { pos?: boolean } = {}): World {
  const w: World = { orders: [], notes: [], staff: [], customer: [], pushes: 0 };
  w.orders.push({
    id: 'o1', tenantId: 't1', conversationId: 'c1', orderNumber: 42, status: 'PENDING_CONFIRMATION',
    externalOrderId: null, posPushAttempts: 0, posPushNextAt: null, posPushLastError: null, posPushFailedAt: null,
    deliveryType: 'DELIVERY', customerName: 'Ayşe', customerPhone: CUSTOMER_PHONE, deliveryAddress: 'adres', notes: null,
    totalPrice: 610, discountAmount: null,
    items: [{ menuItemId: 'm1', menuItemName: 'Peynir Mantarlı', qty: 1, unitPrice: 610, notes: null, optionsJson: [] }],
    ...over,
  });
  const pos = opts.pos !== false;
  fake.__handlers.tenant = {
    findUnique: async () => ({
      posApiUrl: pos ? 'http://pos.invalid/' : null,
      posApiKey: pos ? 'k' : null,
      orderNotifyPhones: [STAFF_PHONE],
    }),
  };
  fake.__handlers.order = {
    findMany: async (a: any) =>
      pos ? w.orders.filter((r) => cond(r, a.where)).map((r) => ({ ...r })) : [],
    findFirst: async (a: any) => {
      const r = w.orders.find((x) => cond(x, a.where));
      return r ? { ...r } : null;
    },
    updateMany: async (a: any) => {
      let count = 0;
      for (const r of w.orders) if (cond(r, a.where)) (Object.assign(r, a.data), count++);
      return { count };
    },
    update: async (a: any) => {
      const r = w.orders.find((x) => x.id === a.where.id)!;
      Object.assign(r, a.data);
      return { ...r };
    },
  };
  // Release branch: the live payload looks each product up by id (findFirst).
  fake.__handlers.menuItem = {
    findFirst: async () => ({ id: 'm1', externalItemId: 'P-m1' }),
  };
  fake.__handlers.message = {
    create: async (a: any) => {
      assert.equal(a.data.kind, 'SYSTEM');
      w.notes.push(a.data.text);
      return { id: `msg${w.notes.length}`, ...a.data };
    },
  };

  // Staff notices go through the provider with the tenant config.
  patch(whatsappConfigService, 'getDecryptedConfig', async () => ({ phoneNumberId: 'pn', accessToken: 'tok' }));
  patch(whatsappProviderService, 'sendTextWithConfig', async (phone: string, text: string) => {
    w.staff.push({ phone, text });
    return { messageId: 's' };
  });
  patch(whatsappProviderService, 'sendTemplateWithConfig', async (phone: string) => {
    w.staff.push({ phone, text: '[template]' });
    return { messageId: 's' };
  });
  // Every customer-facing send is recorded: it must stay empty.
  const sends = Object.getOwnPropertyNames(Object.getPrototypeOf(whatsappService)).filter((n) => n.startsWith('send'));
  assert.ok(sends.includes('sendText'));
  for (const name of sends) {
    patch(whatsappService, name, async (_t: string, _c: string, text: unknown) => {
      w.customer.push(`${name}: ${String(text)}`);
      return { messageId: 'c' };
    });
  }
  for (const name of ['sendText', 'sendTemplate', 'sendInteractiveButtons', 'sendImage']) {
    if (typeof (whatsappProviderService as any)[name] === 'function') {
      patch(whatsappProviderService, name, async (to: string, text: unknown) => {
        w.customer.push(`provider.${name} ${to}: ${String(text)}`);
        return { messageId: 'c' };
      });
    }
  }
  return w;
}

function patch(target: any, name: string, fn: (...a: any[]) => any) {
  const orig = target[name];
  target[name] = fn;
  restores.push(() => (target[name] = orig));
}

/** POS answers, one per push; a function may throw (network). */
function pos(w: World, answers: Array<{ status: number; body?: unknown } | 'network'>) {
  globalThis.fetch = (async () => {
    w.pushes += 1;
    await new Promise((r) => setTimeout(r, 1));
    const a = answers.shift();
    if (!a) throw new Error('unexpected POS call');
    if (a === 'network') throw Object.assign(new Error('connect ECONNREFUSED'), { name: 'TypeError' });
    return {
      ok: a.status >= 200 && a.status < 300,
      status: a.status,
      json: async () => a.body,
      text: async () => JSON.stringify(a.body ?? {}),
    };
  }) as any;
}

const at = (base: Date, minutes: number) => new Date(base.getTime() + minutes * MIN + 1000);

test('first push fails → attempts 1, retry in 1 min, one staff notice, SYSTEM note, nothing to the customer', async () => {
  const w = world();
  pos(w, [{ status: 500, body: { error: 'down' } }]);
  const now = new Date();
  await posIntegrationService.pushOrderWithRetry('t1', 'o1', now);
  const o = w.orders[0];
  assert.equal(o.posPushAttempts, 1);
  assert.equal(+o.posPushNextAt, now.getTime() + 1 * MIN);
  assert.equal(o.posPushFailedAt, null);
  assert.equal(o.externalOrderId, null);
  assert.match(o.posPushLastError, /HTTP 500/);
  assert.ok(o.posPushLastError.length <= 300);
  assert.equal(w.staff.length, 1);
  assert.equal(w.staff[0].phone, STAFF_PHONE);
  assert.match(w.staff[0].text, /POS'A ULAŞMADI #42/);
  assert.ok(!w.staff[0].text.includes(CUSTOMER_PHONE) && !w.staff[0].text.includes('Ayşe'), 'no customer data in the notice');
  assert.equal(w.notes.length, 1);
  assert.ok(w.notes[0].startsWith(POS_NOTE_MARKER));
  assert.equal(posPushStateOf(o), 'retrying');

  // the same first push reported again (e.g. a double call): no second notice
  pos(w, [{ status: 500, body: {} }]);
  await posIntegrationService.pushOrderWithRetry('t1', 'o1', now);
  assert.equal(w.staff.length, 1);
  assert.equal(w.orders[0].posPushAttempts, 1);
  assert.deepEqual(w.customer, []);
});

test('409 from OtOrder = already there: success, the POS orderId is stored, no second order', async () => {
  const w = world();
  pos(w, [{ status: 409, body: { error: 'duplicate', orderId: 'pos-77', orderNumber: 77, status: 'PENDING' } }]);
  const r = await posIntegrationService.pushOrder('t1', 'o1');
  assert.deepEqual(r, { status: 'sent', externalOrderId: 'pos-77', duplicate: true });
  assert.equal(w.orders[0].externalOrderId, 'pos-77');
  assert.equal(posPushStateOf(w.orders[0]), 'ok');
});

test('a retry that gets 409 (the timed-out first push had got through) clears the state', async () => {
  const now = new Date();
  const w = world({ posPushAttempts: 1, posPushNextAt: new Date(now.getTime() - 1000), posPushLastError: 'POS yanıt vermedi (zaman aşımı)' });
  pos(w, [{ status: 409, body: { error: 'duplicate', orderId: 'pos-9', orderNumber: 9, status: 'PENDING' } }]);
  const out = await posIntegrationService.retryPosPushes(now);
  assert.equal(out.sent, 1);
  assert.equal(w.pushes, 1);
  assert.equal(w.orders[0].externalOrderId, 'pos-9');
  assert.equal(w.orders[0].posPushNextAt, null);
  assert.deepEqual(w.customer, []);
});

test('two worker ticks at the same moment → only one pushes (conditional claim)', async () => {
  const now = new Date();
  const w = world({ posPushAttempts: 1, posPushNextAt: new Date(now.getTime() - 1000) });
  pos(w, [{ status: 201, body: { orderId: 'pos-1', orderNumber: 1 } }, { status: 201, body: { orderId: 'pos-2', orderNumber: 2 } }]);
  const [a, b] = await Promise.all([posIntegrationService.retryPosPushes(now), posIntegrationService.retryPosPushes(now)]);
  assert.equal(w.pushes, 1);
  assert.equal(a.sent + b.sent, 1);
  assert.equal(w.orders[0].externalOrderId, 'pos-1');
  assert.equal(w.orders[0].posPushAttempts, 2);
});

test('retries 1, 5, 15 min apart; the 3rd retry fails → failed + "enter it by hand", then never tried again', async () => {
  const t0 = new Date();
  const w = world();
  pos(w, ['network', { status: 502 }, { status: 503 }, 'network']);
  await posIntegrationService.pushOrderWithRetry('t1', 'o1', t0);
  assert.match(w.orders[0].posPushLastError, /bağlanılamadı/);

  // not due yet
  assert.deepEqual(await posIntegrationService.retryPosPushes(new Date(t0.getTime() + 30_000)), { sent: 0, rescheduled: 0, failed: 0 });
  assert.equal(w.pushes, 1);

  const t1 = at(t0, 1);
  assert.equal((await posIntegrationService.retryPosPushes(t1)).rescheduled, 1);
  assert.equal(w.orders[0].posPushAttempts, 2);
  assert.equal(+w.orders[0].posPushNextAt, t1.getTime() + 5 * MIN);

  const t2 = at(t1, 5);
  assert.equal((await posIntegrationService.retryPosPushes(t2)).rescheduled, 1);
  assert.equal(w.orders[0].posPushAttempts, 3);
  assert.equal(+w.orders[0].posPushNextAt, t2.getTime() + 15 * MIN);

  const t3 = at(t2, 15);
  assert.equal((await posIntegrationService.retryPosPushes(t3)).failed, 1);
  const o = w.orders[0];
  assert.equal(o.posPushAttempts, 4);
  assert.equal(+o.posPushFailedAt, +t3);
  assert.equal(o.posPushNextAt, null);
  assert.equal(posPushStateOf(o), 'failed');
  assert.equal(w.pushes, 4);

  // staff: the first notice + "enter it by hand" — nothing for the rescheduled ones
  assert.equal(w.staff.length, 2);
  assert.match(w.staff[1].text, /ELLE GİRİN #42/);
  assert.ok(w.staff.every((s) => s.phone === STAFF_PHONE));
  assert.equal(w.notes.length, 2);
  assert.match(w.notes[1], /elle girin/);

  // later ticks: no more tries, no more notices
  await posIntegrationService.retryPosPushes(at(t3, 60));
  await posIntegrationService.retryPosPushes(at(t3, 600));
  assert.equal(w.pushes, 4);
  assert.equal(w.staff.length, 2);
  assert.deepEqual(w.customer, [], 'the customer is never told');
});

test('a cancelled (or rejected) order is not retried and shows no badge', async () => {
  const now = new Date();
  const w = world({ status: 'CANCELLED', posPushAttempts: 1, posPushNextAt: new Date(now.getTime() - 1000) });
  pos(w, []);
  assert.deepEqual(await posIntegrationService.retryPosPushes(now), { sent: 0, rescheduled: 0, failed: 0 });
  assert.equal(w.pushes, 0);
  assert.equal(w.staff.length, 0);
  assert.equal(posPushStateOf(w.orders[0]), 'none');
  // delivered too
  w.orders[0].status = 'DELIVERED';
  await posIntegrationService.retryPosPushes(now);
  assert.equal(w.pushes, 0);
});

test('a successful retry clears the state and leaves a short SYSTEM note', async () => {
  const now = new Date();
  const w = world({ posPushAttempts: 2, posPushNextAt: new Date(now.getTime() - 1000), posPushLastError: 'POS hata döndü (HTTP 502)' });
  pos(w, [{ status: 201, body: { orderId: 'pos-5', orderNumber: 5 } }]);
  const out = await posIntegrationService.retryPosPushes(now);
  assert.deepEqual(out, { sent: 1, rescheduled: 0, failed: 0 });
  const o = w.orders[0];
  assert.equal(o.externalOrderId, 'pos-5');
  assert.equal(o.posPushNextAt, null);
  assert.equal(o.posPushLastError, null);
  assert.equal(o.posPushFailedAt, null);
  assert.equal(posPushStateOf(o), 'ok');
  assert.equal(w.notes.length, 1);
  assert.match(w.notes[0], /POS'a ulaştı \(2\. yeniden denemede\)/);
  assert.equal(w.staff.length, 0);
  assert.deepEqual(w.customer, []);
  // and it is not pushed again
  await posIntegrationService.retryPosPushes(at(now, 30));
  assert.equal(w.pushes, 1);
});

test('a worker that was down: an overdue retry is not sent late — failed + "enter it by hand"', async () => {
  const now = new Date();
  const w = world({ posPushAttempts: 1, posPushNextAt: new Date(now.getTime() - 45 * MIN) });
  pos(w, []);
  assert.equal((await posIntegrationService.retryPosPushes(now)).failed, 1);
  assert.equal(w.pushes, 0);
  assert.equal(posPushStateOf(w.orders[0]), 'failed');
  assert.match(w.staff[0].text, /ELLE GİRİN/);
});

test('a worker that died during the last retry: the stale lease ends as failed, not "retrying" for ever', async () => {
  const now = new Date();
  const w = world({ posPushAttempts: 4, posPushNextAt: new Date(now.getTime() - 1000) });
  pos(w, []);
  assert.equal((await posIntegrationService.retryPosPushes(now)).failed, 1);
  assert.equal(w.pushes, 0);
  assert.equal(posPushStateOf(w.orders[0]), 'failed');
});

test('a successful first push leaves no retry state; a tenant without POS: nothing at all', async () => {
  const w = world();
  pos(w, [{ status: 201, body: { orderId: 'pos-1', orderNumber: 1 } }]);
  await posIntegrationService.pushOrderWithRetry('t1', 'o1');
  assert.equal(w.orders[0].posPushAttempts, 0);
  assert.equal(w.staff.length + w.notes.length, 0);
  assert.equal(posPushStateOf(w.orders[0]), 'ok');

  fake.__reset();
  const w2 = world({}, { pos: false });
  pos(w2, []);
  await posIntegrationService.pushOrderWithRetry('t1', 'o1');
  assert.equal(w2.pushes, 0);
  assert.equal(w2.orders[0].posPushAttempts, 0);
  assert.equal(w2.staff.length + w2.notes.length, 0);
  assert.equal(posPushStateOf(w2.orders[0]), 'none');
});

test('stored reason carries no response body, key or customer data', async () => {
  const w = world();
  pos(w, [{ status: 400, body: { error: `bad phone ${CUSTOMER_PHONE}`, apiKey: 'k' } }]);
  await posIntegrationService.pushOrderWithRetry('t1', 'o1');
  const reason = w.orders[0].posPushLastError as string;
  assert.equal(reason, 'POS hata döndü (HTTP 400)');
  assert.ok(!w.notes[0].includes(CUSTOMER_PHONE) && !w.staff[0].text.includes(CUSTOMER_PHONE));
});

test('pos-alerts: only this tenant, open, given-up in the last 24 h, not yet in the POS', async () => {
  const { posIntegrationService: svc } = await import('../pos-integration.service');
  const fakeP = (await import('../../db/prisma')).default as any;
  let where: any;
  let args: any;
  fakeP.__handlers.order = {
    findMany: async (a: any) => {
      where = a.where;
      args = a;
      return [{ id: 'o9', orderNumber: 12, posPushFailedAt: new Date('2026-11-29T10:00:00Z'), posPushLastError: 'POS yanıt vermedi (zaman aşımı)' }];
    },
  };
  const now = new Date('2026-11-29T12:00:00Z');
  const out = await svc.listPosFailures('t1', now);
  assert.equal(where.tenantId, 't1');
  assert.equal(where.externalOrderId, null);
  assert.deepEqual(where.status, { notIn: ['DRAFT', 'CANCELLED', 'DELIVERED'] });
  assert.equal(+where.posPushFailedAt.gte, +now - 24 * 3600 * 1000);
  assert.deepEqual(args.orderBy, { posPushFailedAt: 'desc' }, 'the newest 20, not the oldest');
  assert.equal(args.take, 20);
  assert.deepEqual(out, [{ orderId: 'o9', orderNumber: 12, failedAt: '2026-11-29T10:00:00.000Z', reason: 'POS yanıt vermedi (zaman aşımı)' }]);
});

// ---------------------------------------------------------------- review 29.11: a refused order is not retried

test('a permanent 4xx (400 / 401 / 403 / 404 / 422) on the first push: failed at once + ONE "enter it by hand", never retried', async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    const now = new Date();
    const w = world();
    pos(w, [{ status, body: { error: 'no' } }]);
    await posIntegrationService.pushOrderWithRetry('t1', 'o1', now);
    const o = w.orders[0];
    assert.equal(posPushStateOf(o), 'failed', `HTTP ${status}`);
    assert.equal(o.posPushNextAt, null);
    assert.equal(+o.posPushFailedAt, +now);
    assert.equal(o.posPushAttempts, 1);
    assert.equal(o.posPushLastError, `POS hata döndü (HTTP ${status})`);
    assert.equal(w.staff.length, 1, `HTTP ${status}: one notice`);
    assert.match(w.staff[0].text, /ELLE GİRİN #42/);
    assert.match(w.staff[0].text, /kabul etmedi/);
    assert.ok(!/yeniden deneyecek/.test(w.staff[0].text), 'no "will retry" promise');
    assert.equal(w.notes.length, 1);
    assert.match(w.notes[0], /kabul edilmedi/);
    // the worker never tries it again
    await posIntegrationService.retryPosPushes(at(now, 1));
    await posIntegrationService.retryPosPushes(at(now, 60));
    assert.equal(w.pushes, 1, `HTTP ${status}: pushed again`);
    assert.equal(w.staff.length, 1);
    assert.deepEqual(w.customer, []);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('408 / 429 / 5xx / network / timeout stay retried (retry in 1 min, the "will retry" notice)', async () => {
  for (const answer of [{ status: 408 }, { status: 429 }, { status: 500 }, { status: 503 }, 'network'] as const) {
    const now = new Date();
    const w = world();
    pos(w, [answer as any]);
    await posIntegrationService.pushOrderWithRetry('t1', 'o1', now);
    const o = w.orders[0];
    assert.equal(posPushStateOf(o), 'retrying', JSON.stringify(answer));
    assert.equal(+o.posPushNextAt, now.getTime() + MIN);
    assert.equal(w.staff.length, 1);
    assert.match(w.staff[0].text, /POS'A ULAŞMADI #42/);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
  // a timeout (AbortSignal) is retried too
  const w = world();
  globalThis.fetch = (async () => {
    w.pushes += 1;
    throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  }) as any;
  await posIntegrationService.pushOrderWithRetry('t1', 'o1');
  assert.equal(posPushStateOf(w.orders[0]), 'retrying');
  assert.match(w.orders[0].posPushLastError, /zaman aşımı/);
});

test('a retry that gets a permanent 4xx: failed at once (no 2nd / 3rd retry), one "enter it by hand"', async () => {
  const now = new Date();
  const w = world({ posPushAttempts: 1, posPushNextAt: new Date(now.getTime() - 1000), posPushLastError: 'POS hata döndü (HTTP 502)' });
  pos(w, [{ status: 422, body: { error: 'item inactive' } }]);
  const out = await posIntegrationService.retryPosPushes(now);
  assert.deepEqual(out, { sent: 0, rescheduled: 0, failed: 1 });
  const o = w.orders[0];
  assert.equal(posPushStateOf(o), 'failed');
  assert.equal(o.posPushAttempts, 2);
  assert.equal(o.posPushLastError, 'POS hata döndü (HTTP 422)');
  assert.equal(w.staff.length, 1);
  assert.match(w.staff[0].text, /ELLE GİRİN #42/);
  await posIntegrationService.retryPosPushes(at(now, 30));
  assert.equal(w.pushes, 1);
});

// ---------------------------------------------------------------- review 29.11: the first push is durable

/** The real setPendingConfirmation on the in-memory order; the push itself is replaced by `push`. */
async function submit(w: World, push: (snapshot: Row) => Promise<void> | void) {
  Object.assign(w.orders[0], {
    status: 'DRAFT', orderNumber: null, createdAt: new Date(), updatedAt: new Date(), storeId: 's1',
    conversation: { nearestStoreId: 's1', customerPhone: CUSTOMER_PHONE, customerName: 'Ayşe' },
  });
  patch(orderService as any, 'getNextOrderNumber', async () => 42);
  patch(orderService as any, 'sendOrderNotification', async () => undefined);
  patch(posIntegrationService, 'pushOrderWithRetry', async () => push({ ...w.orders[0] }));
  return orderService.setPendingConfirmation('t1', 'o1', { paymentMethod: 'CASH' });
}
const orderWrites = () => fake.__calls.filter((c) => c.model === 'order' && /^update/.test(c.method));

test('POS set up: the lease (posPushNextAt = now + 2 min) is written WITH the status, BEFORE the push starts; no badge meanwhile', async () => {
  const w = world();
  let seen = null as Row | null;
  const t0 = Date.now();
  const dto = await submit(w, (snap) => {
    seen = snap;
  });
  assert.ok(seen, 'push started');
  assert.equal(seen!.status, 'PENDING_CONFIRMATION');
  assert.equal(seen!.posPushAttempts, 0);
  assert.ok(seen!.posPushNextAt instanceof Date, 'lease written before the push');
  assert.ok(+seen!.posPushNextAt >= t0 + 2 * MIN && +seen!.posPushNextAt <= Date.now() + 2 * MIN);
  assert.equal(orderWrites().length, 1, 'one write: status + lease together');
  assert.equal(dto.posPushState, 'none', 'being sent: no "retrying" badge');
});

test('the API dies during the first push: the worker picks the order after the lease, pushes it, the state is cleared', async () => {
  const w = world();
  await submit(w, () => undefined); // the process died: nothing after the lease
  const lease = +w.orders[0].posPushNextAt;
  pos(w, [{ status: 201, body: { orderId: 'pos-3', orderNumber: 3 } }]);
  assert.deepEqual(await posIntegrationService.retryPosPushes(new Date(lease - 30_000)), { sent: 0, rescheduled: 0, failed: 0 }, 'not before the lease ends');
  assert.equal(w.pushes, 0);
  const out = await posIntegrationService.retryPosPushes(new Date(lease + 1000));
  assert.equal(out.sent, 1);
  assert.equal(w.pushes, 1);
  const o = w.orders[0];
  assert.equal(o.externalOrderId, 'pos-3');
  assert.equal(o.posPushNextAt, null);
  assert.equal(posPushStateOf(o), 'ok');
  assert.match(w.notes[0], /yarım kalan ilk gönderim tamamlandı/);
  assert.equal(w.staff.length, 0);
});

test('the recovered first push fails too: the first-failure notice once, retry in 1 min', async () => {
  const w = world();
  await submit(w, () => undefined);
  const t = new Date(+w.orders[0].posPushNextAt + 1000);
  pos(w, [{ status: 503 }]);
  assert.equal((await posIntegrationService.retryPosPushes(t)).rescheduled, 1);
  const o = w.orders[0];
  assert.equal(o.posPushAttempts, 1);
  assert.equal(+o.posPushNextAt, t.getTime() + MIN);
  assert.equal(posPushStateOf(o), 'retrying');
  assert.equal(w.staff.length, 1);
  assert.match(w.staff[0].text, /POS'A ULAŞMADI #42/);
});

test('a successful first push ends the lease (posPushNextAt null); a 409 too', async () => {
  for (const answer of [{ status: 201, body: { orderId: 'pos-1', orderNumber: 1 } }, { status: 409, body: { orderId: 'pos-1' } }]) {
    const w = world({ posPushNextAt: new Date(Date.now() + 2 * MIN) });
    pos(w, [answer]);
    await posIntegrationService.pushOrderWithRetry('t1', 'o1');
    assert.equal(w.orders[0].externalOrderId, 'pos-1');
    assert.equal(w.orders[0].posPushNextAt, null, `HTTP ${answer.status}`);
    assert.equal(posPushStateOf(w.orders[0]), 'ok');
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
  // already in the POS: the lease is cleared as well
  const w = world({ externalOrderId: 'pos-x', posPushNextAt: new Date(Date.now() + 2 * MIN) });
  pos(w, []);
  await posIntegrationService.pushOrderWithRetry('t1', 'o1');
  assert.equal(w.orders[0].posPushNextAt, null);
});

test('a tenant without POS: setPendingConfirmation writes no lease, the push writes nothing, the badge stays "none"', async () => {
  const w = world({}, { pos: false });
  pos(w, []);
  const realPush = posIntegrationService.pushOrderWithRetry.bind(posIntegrationService);
  let pushed = null as Promise<void> | null;
  const dto = await submit(w, () => {
    pushed = realPush('t1', 'o1');
  });
  await pushed;
  const writes = orderWrites();
  assert.equal(writes.length, 1, `only the status write: ${JSON.stringify(writes.map((c) => c.args.data))}`);
  assert.equal('posPushNextAt' in writes[0].args.data, false);
  const o = w.orders[0];
  assert.equal(o.posPushNextAt, null);
  assert.equal(o.posPushAttempts, 0);
  assert.equal(w.pushes, 0);
  assert.equal(posPushStateOf(o), 'none');
  assert.equal(dto.posPushState, 'none');
});

// ---------------------------------------------------------------- review 29.11: each order its own clock

test('a tick with slow pushes: every order is dated with its OWN time (default clock), not the tick start', async () => {
  const past = new Date(Date.now() - 1000);
  const w = world({ posPushAttempts: 1, posPushNextAt: past });
  w.orders.push({ ...w.orders[0], id: 'o2', orderNumber: 43 });
  globalThis.fetch = (async () => {
    w.pushes += 1;
    await new Promise((r) => setTimeout(r, 60));
    return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
  }) as any;
  const before = Date.now();
  const out = await posIntegrationService.retryPosPushes();
  assert.equal(out.rescheduled, 2);
  const [a, b] = w.orders;
  assert.ok(+a.posPushNextAt >= before + 5 * MIN, 'the first one dated from its own start');
  assert.ok(+b.posPushNextAt - +a.posPushNextAt >= 50, `the second one dated after the first push: ${+b.posPushNextAt - +a.posPushNextAt} ms`);
});

test('a clock function is called per order (the claim lease and the next retry use it)', async () => {
  const t0 = new Date(Date.now() - 1000);
  const w = world({ posPushAttempts: 1, posPushNextAt: t0 });
  w.orders.push({ ...w.orders[0], id: 'o2', orderNumber: 43 });
  pos(w, [{ status: 502 }, { status: 502 }]);
  const times = [0, 1, 2].map((i) => new Date(t0.getTime() + 1000 + i * MIN));
  let calls = 0;
  await posIntegrationService.retryPosPushes(() => times[Math.min(calls++, 2)]);
  assert.equal(calls, 3, 'tick start + one per order');
  assert.equal(+w.orders[0].posPushNextAt, +times[1] + 5 * MIN);
  assert.equal(+w.orders[1].posPushNextAt, +times[2] + 5 * MIN);
});
