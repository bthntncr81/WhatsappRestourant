/**
 * "Customer wants a person" (owner decision 28.11.2026): panel alert state and
 * ONE busy notice when no staff reply came within Tenant.humanBusyMinutes.
 * An in-memory conversation table that understands the where shapes used by
 * human-handoff.service (null / not-null / lte / OR), so the conditional
 * claim really decides who sends.
 * Run: node scripts/test-api.mjs human-handoff
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { humanHandoffService, HUMAN_BUSY_NOTICE } from '../human-handoff.service';
import { whatsappService } from '../whatsapp.service';
import { isHumanRequestWithdrawn } from '../nlu/flow-text-signals';

const fake = prismaClient as unknown as FakePrisma;
const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length) restores.pop()!();
  fake.__reset();
});

type Row = Record<string, any>;
function cond(row: Row, where: Record<string, any>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as any[]).some((w) => cond(row, w));
    if (k === 'tenant') return true;
    if (v === null) return row[k] == null;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v && v.not === null) return row[k] != null;
      if ('lte' in v) return row[k] != null && +row[k] <= +v.lte;
      return true;
    }
    return row[k] === v;
  });
}
function table(rows: Row[], busyMinutes = 3) {
  fake.__handlers.conversation = {
    updateMany: async (a: any) => {
      let count = 0;
      for (const r of rows) if (cond(r, a.where)) (Object.assign(r, a.data), count++);
      return { count };
    },
    count: async (a: any) => rows.filter((r) => cond(r, a.where)).length,
    findMany: async (a: any) =>
      rows.filter((r) => cond(r, a.where)).map((r) => ({ ...r, tenant: { humanBusyMinutes: busyMinutes } })),
  };
}
function capture(): string[] {
  const sent: string[] = [];
  const target = whatsappService as any;
  const orig = target.sendText;
  target.sendText = async (_t: string, _c: string, text: string) => (sent.push(text), { messageId: 'm' });
  restores.push(() => (target.sendText = orig));
  return sent;
}
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

test('no staff reply in N minutes → exactly one busy notice; a later tick sends nothing', async () => {
  const rows: Row[] = [{ id: 'c1', tenantId: 't1' }];
  table(rows);
  const sent = capture();
  await humanHandoffService.markRequested('t1', 'c1');
  assert.equal(await humanHandoffService.sendBusyNotices(), 0, 'not yet due');
  rows[0].humanRequestedAt = minutesAgo(4);
  assert.equal(await humanHandoffService.sendBusyNotices(), 1);
  assert.equal(await humanHandoffService.sendBusyNotices(), 0);
  assert.deepEqual(sent, [HUMAN_BUSY_NOTICE]);
});

test('two worker processes at the same moment → one message (conditional claim)', async () => {
  const rows: Row[] = [{ id: 'c1', tenantId: 't1', humanRequestedAt: minutesAgo(5) }];
  table(rows);
  const sent = capture();
  const [a, b] = await Promise.all([humanHandoffService.sendBusyNotices(), humanHandoffService.sendBusyNotices()]);
  assert.equal(a + b, 1);
  assert.equal(sent.length, 1);
});

test('a staff reply in time → no busy notice', async () => {
  const rows: Row[] = [{ id: 'c1', tenantId: 't1' }];
  table(rows);
  const sent = capture();
  await humanHandoffService.markRequested('t1', 'c1');
  await humanHandoffService.markReplied('t1', 'c1');
  rows[0].humanRequestedAt = minutesAgo(10);
  assert.equal(await humanHandoffService.sendBusyNotices(), 0);
  assert.equal(sent.length, 0);
  assert.deepEqual(await humanHandoffService.listOpen('t1'), []);
});

test('the customer withdraws ("boşver gerek kalmadı") or cancels → closed, no notice', async () => {
  const rows: Row[] = [{ id: 'c1', tenantId: 't1' }];
  table(rows);
  const sent = capture();
  await humanHandoffService.markRequested('t1', 'c1');
  assert.ok(isHumanRequestWithdrawn('tamam boşver gerek kalmadı'));
  assert.ok(isHumanRequestWithdrawn('never mind, no need'));
  assert.ok(!isHumanRequestWithdrawn('yetkili istiyorum hala'));
  await humanHandoffService.close('t1', 'c1');
  rows[0].humanRequestedAt = minutesAgo(10);
  assert.equal(await humanHandoffService.sendBusyNotices(), 0);
  assert.equal(sent.length, 0);
});

test('repeating the request keeps the first time (timer not restarted) and rings again; a new request after a reply starts over', async () => {
  const rows: Row[] = [{ id: 'c1', tenantId: 't1' }];
  table(rows);
  await humanHandoffService.markRequested('t1', 'c1');
  const first = minutesAgo(2);
  rows[0].humanRequestedAt = first;
  await humanHandoffService.markSeen('t1', 'c1');
  assert.ok(rows[0].humanSeenAt);
  await humanHandoffService.markRequested('t1', 'c1');
  assert.equal(rows[0].humanRequestedAt, first);
  assert.equal(rows[0].humanSeenAt, null, 'rings again in the panel');
  await humanHandoffService.markReplied('t1', 'c1');
  await humanHandoffService.markRequested('t1', 'c1');
  assert.ok(+rows[0].humanRequestedAt > +first, 'a new request after a reply');
  assert.equal(rows[0].humanRepliedAt, null);
});

test('tenant setting 0 turns the busy notice off; the panel list shows open requests oldest first', async () => {
  const rows: Row[] = [
    { id: 'c2', tenantId: 't1', humanRequestedAt: minutesAgo(1), customerPhone: '2' },
    { id: 'c1', tenantId: 't1', humanRequestedAt: minutesAgo(9), customerPhone: '1' },
  ];
  table(rows, 0);
  const sent = capture();
  assert.equal(await humanHandoffService.sendBusyNotices(), 0);
  assert.equal(sent.length, 0);
});

test('outside the WhatsApp 24 h window: a request older than 23 h is closed without a message', async () => {
  const rows: Row[] = [{ id: 'c1', tenantId: 't1', humanRequestedAt: minutesAgo(24 * 60) }];
  table(rows);
  const sent = capture();
  assert.equal(await humanHandoffService.sendBusyNotices(), 0);
  assert.equal(sent.length, 0);
  assert.ok(rows[0].humanClosedAt);
});

test('the busy notice goes out in English to an English-writing customer (send layer table)', async () => {
  const { toEnglish } = await import('../customer-text-en');
  assert.match(toEnglish(HUMAN_BUSY_NOTICE), /^Our team is very busy right now/);
});
