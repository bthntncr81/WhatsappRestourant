/**
 * "Elle girdim" on the panel POS band (review 29.11): staff entered the order
 * into the POS by hand → posPushAcknowledgedAt, the alert stops. Tenant-scoped,
 * OWNER / ADMIN / AGENT only.
 * Run: node scripts/test-api.mjs pos-ack
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { orderRouter } from '../../routes/order.routes';
import { authService } from '../auth.service';
import { posIntegrationService, posPushStateOf } from '../pos-integration.service';

const fake = prismaClient as unknown as FakePrisma;
const router: any = orderRouter;
const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length) restores.pop()!();
  fake.__reset();
});
function patch(target: any, name: string, fn: (...a: any[]) => any) {
  const orig = target[name];
  target[name] = fn;
  restores.push(() => (target[name] = orig));
}

type Row = Record<string, any>;
const FAILED_AT = new Date('2026-11-29T10:00:00Z');

/** Orders of two tenants; the where shapes used by the service. */
function db(rows: Row[]) {
  const match = (r: Row, w: Row) =>
    Object.entries(w).every(([k, v]) => {
      if (v === null) return r[k] == null;
      if (v && typeof v === 'object' && !(v instanceof Date) && 'not' in v) return r[k] != null;
      return r[k] === v;
    });
  fake.__handlers.order = {
    findFirst: async (a: any) => {
      const r = rows.find((x) => match(x, a.where));
      return r ? { ...r } : null;
    },
    updateMany: async (a: any) => {
      let count = 0;
      for (const r of rows) if (match(r, a.where)) (Object.assign(r, a.data), count++);
      return { count };
    },
  };
  const notes: string[] = [];
  fake.__handlers.message = { create: async (a: any) => (notes.push(a.data.text), { id: 'm' }) };
  return notes;
}
const failedOrder = (over: Row = {}): Row => ({
  id: 'o1', tenantId: 't1', conversationId: 'c1', orderNumber: 42, status: 'PENDING_CONFIRMATION',
  externalOrderId: null, posPushFailedAt: FAILED_AT, posPushAcknowledgedAt: null, ...over,
});

/** Runs the real order router (auth middleware included) on a fake request. */
function call(method: string, url: string, role: string | null, tenantId = 't1'): Promise<{ status: number; body: any }> {
  patch(authService, 'verifyToken', () => ({ sub: 'u1', email: 'x@test', tenantId, role }));
  return new Promise((resolve) => {
    const res: any = {
      statusCode: 200,
      status(c: number) {
        this.statusCode = c;
        return this;
      },
      json(b: any) {
        resolve({ status: this.statusCode, body: b });
      },
    };
    const req: any = { method, url, originalUrl: url, headers: role ? { authorization: 'Bearer t' } : {}, body: {}, query: {} };
    router.handle(req, res, (err?: any) => resolve({ status: err?.statusCode ?? 404, body: { error: err?.code ?? 'NO_ROUTE' } }));
  });
}

test('POST /orders/:id/pos-ack writes posPushAcknowledgedAt, leaves a SYSTEM note; the order leaves pos-alerts and loses its badge', async () => {
  const rows = [failedOrder()];
  const notes = db(rows);
  const r = await call('POST', '/o1/pos-ack', 'AGENT');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.success, true);
  assert.ok(rows[0].posPushAcknowledgedAt instanceof Date);
  assert.equal(r.body.data.acknowledgedAt, rows[0].posPushAcknowledgedAt.toISOString());
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^\[pos\] Sipariş #42 panelde «POS'a elle girildi» olarak işaretlendi\.$/);
  assert.equal(posPushStateOf(rows[0]), 'none', 'no "enter it by hand" badge after the ack');
  assert.equal(posPushStateOf({ ...rows[0], posPushAcknowledgedAt: null }), 'failed');

  // pressing it again: same answer, no second note, no second write
  const first = rows[0].posPushAcknowledgedAt;
  const again = await call('POST', '/o1/pos-ack', 'OWNER');
  assert.equal(again.status, 200);
  assert.equal(+rows[0].posPushAcknowledgedAt, +first);
  assert.equal(notes.length, 1);
});

test('pos-alerts never returns an acknowledged order (where posPushAcknowledgedAt: null)', async () => {
  let where: any;
  fake.__handlers.order = { findMany: async (a: any) => ((where = a.where), []) };
  await posIntegrationService.listPosFailures('t1');
  assert.equal(where.posPushAcknowledgedAt, null);
  assert.equal(where.tenantId, 't1');
});

test('pos-ack is tenant-scoped: another tenant\'s order is 404 and stays untouched', async () => {
  const rows = [failedOrder({ tenantId: 't2' })];
  db(rows);
  const r = await call('POST', '/o1/pos-ack', 'OWNER', 't1');
  assert.equal(r.status, 404);
  assert.equal(rows[0].posPushAcknowledgedAt, null);
});

test('pos-ack: STAFF and no token are refused; ADMIN / AGENT / OWNER allowed', async () => {
  for (const role of ['STAFF', null]) {
    const rows = [failedOrder()];
    db(rows);
    const r = await call('POST', '/o1/pos-ack', role);
    assert.equal(r.status, role ? 403 : 401, String(role));
    assert.equal(rows[0].posPushAcknowledgedAt, null);
    restores.splice(0).reverse().forEach((x) => x());
    fake.__reset();
  }
  for (const role of ['OWNER', 'ADMIN', 'AGENT']) {
    const rows = [failedOrder()];
    db(rows);
    assert.equal((await call('POST', '/o1/pos-ack', role)).status, 200, role);
    restores.splice(0).reverse().forEach((x) => x());
    fake.__reset();
  }
});

test('pos-ack on an order that reached the POS (or never failed) is refused: 400, nothing written', async () => {
  for (const over of [{ externalOrderId: 'pos-1' }, { posPushFailedAt: null }]) {
    const rows = [failedOrder(over)];
    db(rows);
    const r = await call('POST', '/o1/pos-ack', 'ADMIN');
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.equal(r.body.error, 'POS_NOT_FAILED');
    assert.equal(rows[0].posPushAcknowledgedAt, null);
    fake.__reset();
  }
});
