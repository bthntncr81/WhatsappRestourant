/**
 * No internal error text reaches the customer (manager decision 29.11.2026).
 *
 * Seen on the local copy: a customer typed "kart" at the payment step of a
 * tenant without iyzico keys and got the admin text "Ödeme linki
 * oluşturulamadı: Bu işletme için iyzico yapılandırması yapılmamış. Ayarlar
 * sayfasından iyzico API bilgilerini girin." — error.message was glued into
 * the WhatsApp reply. Now: "online payment is not available right now", the
 * payment choice again without the online button, one short staff notice, the
 * reason in the log. A tenant with iyzico keys sees no change.
 *
 * (a) the real flow + the real order-payment / iyzico services on the
 *     in-memory Prisma fake (fetch stubbed: nothing leaves the process);
 * (b) a static scan (TypeScript AST) of apps/api/src/services: no customer
 *     send call may carry an error's text.
 *
 * Run: node scripts/test-api.mjs customer-error-leak
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { conversationFlowService } from '../conversation-flow.service';
import { nluOrchestratorService } from '../nlu/orchestrator.service';
import { inboxService } from '../inbox.service';
import { whatsappService } from '../whatsapp.service';
import { whatsappProviderService } from '../whatsapp-provider.service';
import { whatsappConfigService } from '../whatsapp-config.service';
import { billingService } from '../billing.service';
import { storeService } from '../store.service';
import { orderService } from '../order.service';
import { orderPaymentService } from '../order-payment.service';
import { savedAddressService } from '../saved-address.service';
import { broadcastService } from '../broadcast.service';
import { menuMediaService } from '../menu-media.service';
import { TEMPLATES } from '../message-templates';
import { toEnglish, titleToEnglish } from '../customer-text-en';
import type { MessageDto, WhatsAppWebhookPayload } from '@whatres/shared';

const fake = prismaClient as unknown as FakePrisma;
const realFetch = globalThis.fetch;

const restores: Array<() => void> = [];
function stub(obj: object, key: string, impl: (...args: any[]) => unknown): Array<any[]> {
  const target = obj as Record<string, unknown>;
  if (typeof target[key] !== 'function') throw new Error(`cannot stub ${key}`);
  const orig = target[key];
  const calls: Array<any[]> = [];
  target[key] = (...args: any[]) => {
    calls.push(args);
    return impl(...args);
  };
  restores.push(() => {
    target[key] = orig;
  });
  return calls;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  while (restores.length) restores.pop()!();
  fake.__reset();
});

const CUSTOMER_PHONE = '905551112233';
const CUSTOMER_NAME = 'Deneme Müşteri';
const STAFF_PHONE = '905000000001';

type Sent = { method: string; body: string; buttons?: Array<{ id: string; title: string }> };

interface Setup {
  iyzico: boolean;
  deliveryType?: 'DELIVERY' | 'PICKUP';
}

function setupFlow(s: Setup) {
  const sent: Sent[] = [];
  const staff: Array<{ phone: string; text: string }> = [];
  const fetches: string[] = [];
  const order: Record<string, any> = {
    id: 'ord_ckx1234567890abcd',
    tenantId: 't1',
    conversationId: 'c1',
    status: 'DRAFT',
    orderNumber: null,
    createdAt: new Date(),
    deliveryType: s.deliveryType ?? 'DELIVERY',
    deliveryAddress: 'Kepez Mah. 5',
    customerName: CUSTOMER_NAME,
    customerPhone: CUSTOMER_PHONE,
    discountPercent: null,
    discountAmount: null,
    totalPrice: 610,
    notes: null,
    items: [{ id: 'oi1', menuItemId: 'm1', menuItemName: 'Peynir Mantarlı', qty: 1, unitPrice: 610, optionsJson: [], extrasJson: null, notes: null }],
  };
  const conv: Record<string, any> = {
    id: 'c1',
    tenantId: 't1',
    phase: 'PAYMENT_METHOD_SELECTION',
    status: 'OPEN',
    customerPhone: CUSTOMER_PHONE,
    customerName: CUSTOMER_NAME,
    kvkkConsentAt: new Date(),
    activeOrderId: order.id,
    flowSubState: null,
    flowMetadata: null,
  };

  stub(inboxService, 'getConversationRaw', async () => conv);
  stub(inboxService, 'updateConversationPhase', async (_t: string, _c: string, phase: string, orderId?: string | null) => {
    conv.phase = phase;
    if (orderId !== undefined) conv.activeOrderId = orderId;
  });
  stub(inboxService, 'getConversationGeoCheck', async () => null);
  stub(inboxService, 'updateConversationGeoCheck', async () => undefined);
  stub(billingService, 'isSubscriptionActive', async () => ({ active: true }));
  stub(storeService, 'areAllStoresClosed', async () => false);
  stub(orderService, 'findActiveOrderForConversation', async () => null);
  const submitted = stub(orderService, 'setPendingConfirmation', async (_t: string, _o: string, data: any) => {
    order.status = 'PENDING_CONFIRMATION';
    return { orderNumber: 7, totalPrice: order.totalPrice, ...data };
  });
  stub(savedAddressService, 'getByCustomerPhone', async () => []);
  stub(menuMediaService, 'getMediaForTenant', async () => []);
  stub(orderPaymentService, 'getPendingPayment', async () => null);
  stub(orderPaymentService, 'recordCashPayment', async () => undefined);
  stub(broadcastService, 'askOptIn', async () => false);
  const nluCalls = stub(nluOrchestratorService, 'processMessage', async () => ({ success: false }));

  // Customer-facing sends
  for (const method of ['sendText', 'sendLocationRequest', 'sendListMessage', 'sendImage', 'sendDocument']) {
    stub(whatsappService, method, async (_t: string, _c: string, body: string) => {
      sent.push({ method, body: String(body) });
    });
  }
  stub(whatsappService, 'sendInteractiveButtons', async (_t: string, _c: string, body: string, buttons: any) => {
    sent.push({ method: 'sendInteractiveButtons', body, buttons });
  });
  // Staff notices: the real notifyStaffPhones, the provider stubbed
  stub(whatsappConfigService, 'getDecryptedConfig', async () => ({ phoneNumberId: 'pn', accessToken: 'tok' }));
  stub(whatsappProviderService, 'sendTextWithConfig', async (phone: string, text: string) => {
    staff.push({ phone, text });
    return { messageId: 's' };
  });
  stub(whatsappProviderService, 'sendTemplateWithConfig', async (phone: string) => {
    staff.push({ phone, text: '[template]' });
    return { messageId: 's' };
  });
  // iyzico: only reached when the tenant has keys; answered here, never the network
  globalThis.fetch = (async (url: unknown) => {
    fetches.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', token: 'tok-1', paymentPageUrl: 'https://pay.test/checkout/tok-1' }),
    } as unknown as Response;
  }) as typeof fetch;

  fake.__handlers.conversationLock = { findUnique: async () => null };
  fake.__handlers.conversationAssignment = { findUnique: async () => null };
  fake.__handlers.tenant = {
    findUnique: async () => ({
      iyzicoApiKey: s.iyzico ? 'sandbox-key' : null,
      iyzicoSecretKey: s.iyzico ? 'sandbox-secret' : null,
      iyzicoMode: 'sandbox',
      orderNotifyPhones: [STAFF_PHONE],
      isBusy: false,
      workingHours: null,
    }),
  };
  fake.__handlers.message = { findFirst: async () => null, findMany: async () => [] };
  fake.__handlers.order = {
    findFirst: async (a: any) => {
      const st = a?.where?.status;
      if (a?.where?.id && a.where.id !== order.id) return null;
      if (st && typeof st === 'object') return null;
      return !st || st === order.status ? { ...order, conversation: conv } : null;
    },
    update: async (a: any) => Object.assign(order, a.data),
    updateMany: async (a: any) => {
      Object.assign(order, a.data);
      return { count: 1 };
    },
  };
  fake.__handlers.conversation = {
    update: async (a: any) => Object.assign(conv, a.data),
    updateMany: async (a: any) => {
      Object.assign(conv, a.data);
      return { count: 1 };
    },
    findUnique: async () => ({ flowMetadata: conv.flowMetadata }),
  };

  return { sent, staff, fetches, order, conv, submitted, nluCalls };
}

let msgSeq = 0;
function send(text: string, buttonId?: string) {
  const message = { id: `m${++msgSeq}`, kind: buttonId ? 'INTERACTIVE' : 'TEXT', text, direction: 'IN' } as unknown as MessageDto;
  const payload = buttonId ? { interactive: { buttonReply: { id: buttonId, title: text } } } : {};
  return conversationFlowService.handleIncomingMessage('t1', 'c1', message, payload as unknown as WhatsAppWebhookPayload);
}

const bodies = (sent: Sent[]) => JSON.stringify(sent.map((m) => `${m.method}: ${m.body}${m.buttons ? ' ' + m.buttons.map((b) => b.id).join(',') : ''}`));
/** Everything the customer can read: bodies and button titles. */
const customerText = (sent: Sent[]) =>
  sent.map((m) => [m.body, ...(m.buttons ?? []).map((b) => b.title)].join('\n')).join('\n');
const lastButtons = (sent: Sent[]) => [...sent].reverse().find((m) => m.method === 'sendInteractiveButtons');

/** Words of the admin / error text that must never reach a customer. */
const LEAK_WORDS: RegExp[] = [/iyzico/i, /yapılandır/i, /yapilandir/i, /Ayarlar/, /\bAPI\b/, /admin/i, /\bError\b/i, /stack/i];
function assertNoLeak(sent: Sent[]) {
  const all = customerText(sent);
  for (const re of LEAK_WORDS) assert.ok(!re.test(all), `customer saw ${re}: ${bodies(sent)}`);
}

// ---------------------------------------------------------------- (a) iyzico not set up

test('online button without iyzico keys (stale button): "online payment is off", door choices again, one staff notice, no error text', async () => {
  const s = setupFlow({ iyzico: false });
  await send('Online Kredi Kartı', 'pay_card_online');

  assertNoLeak(s.sent);
  assert.equal(s.fetches.length, 0, 'iyzico never called');
  assert.ok(s.sent.some((m) => m.body === TEMPLATES.onlinePaymentUnavailable), `no unavailable text: ${bodies(s.sent)}`);
  const btn = lastButtons(s.sent);
  assert.ok(btn, `payment choice not offered again: ${bodies(s.sent)}`);
  assert.deepEqual(btn!.buttons!.map((b) => b.id), ['pay_cash', 'pay_card_door']);
  assert.deepEqual(btn!.buttons!.map((b) => b.title), ['Nakit (kapıda)', 'Kart (kapıda)']);
  assert.ok(s.sent.indexOf(btn!) > s.sent.findIndex((m) => m.body === TEMPLATES.onlinePaymentUnavailable));
  assert.equal(s.conv.phase, 'PAYMENT_METHOD_SELECTION');
  assert.equal(s.order.status, 'DRAFT', 'order not submitted');

  assert.equal(s.staff.length, 1, `one staff notice: ${JSON.stringify(s.staff)}`);
  assert.equal(s.staff[0].phone, STAFF_PHONE);
  assert.match(s.staff[0].text, /^Online ödeme bağlantısı oluşturulamadı \(iyzico ayarı eksik ya da hata\) — sipariş #/);
  assert.ok(!s.staff[0].text.includes(CUSTOMER_PHONE) && !s.staff[0].text.includes(CUSTOMER_NAME), 'no customer data in the notice');
  assert.equal(s.nluCalls.length, 0);
});

test('after the failure: a typed "kart" is card at the door, the buttons stay without online, no second notice', async () => {
  const s = setupFlow({ iyzico: false });
  await send('Online Kredi Kartı', 'pay_card_online');
  assert.equal(s.staff.length, 1);

  // An unclear reply re-sends the choice: still no online button
  s.sent.length = 0;
  await send('hmm');
  assert.deepEqual(lastButtons(s.sent)?.buttons?.map((b) => b.id), ['pay_cash', 'pay_card_door'], bodies(s.sent));

  // The old online button tapped again (still in the chat): same answer, no new notice
  s.sent.length = 0;
  await send('Online Kredi Kartı', 'pay_card_online');
  assertNoLeak(s.sent);
  assert.ok(s.sent.some((m) => m.body === TEMPLATES.onlinePaymentUnavailable), bodies(s.sent));
  assert.equal(s.staff.length, 1, 'one notice per order');

  // "kart" now means the card at the door
  s.sent.length = 0;
  await send('kart');
  assert.equal(s.submitted.length, 1, `order not submitted: ${bodies(s.sent)}`);
  assert.equal(s.submitted[0][2].paymentMethod, 'CREDIT_CARD');
  assert.ok(s.sent.some((m) => /Ödeme: Kapıda kredi kartı/.test(m.body)), bodies(s.sent));
  assert.equal(s.fetches.length, 0);
  assertNoLeak(s.sent);
});

test('pickup without iyzico keys: the counter wording and counter buttons', async () => {
  const s = setupFlow({ iyzico: false, deliveryType: 'PICKUP' });
  await send('Online Kredi Kartı', 'pay_card_online');
  assertNoLeak(s.sent);
  assert.ok(s.sent.some((m) => m.body === TEMPLATES.onlinePaymentUnavailablePickup), bodies(s.sent));
  assert.deepEqual(lastButtons(s.sent)?.buttons?.map((b) => b.title), ['Nakit (kasada)', 'Kart (kasada)']);
  assert.equal(s.staff.length, 1);
});

test('an iyzico error answer (keys set, request refused) is not shown either', async () => {
  const s = setupFlow({ iyzico: true });
  globalThis.fetch = (async () =>
    ({ ok: true, status: 200, json: async () => ({ status: 'failure', errorCode: '1001', errorMessage: 'api bilgileri bulunamadı' }) }) as unknown as Response) as typeof fetch;
  await send('Online Kredi Kartı', 'pay_card_online');
  assertNoLeak(s.sent);
  assert.ok(!s.sent.some((m) => /bulunamadı|1001/.test(m.body)), bodies(s.sent));
  assert.ok(s.sent.some((m) => m.body === TEMPLATES.onlinePaymentUnavailable), bodies(s.sent));
  assert.equal(s.staff.length, 1);
});

// ---------------------------------------------------------------- iyzico set up: unchanged

test('iyzico set up: the choice shows the online button, the online button sends the link, no staff notice', async () => {
  const s = setupFlow({ iyzico: true });
  await send('hmm');
  assert.deepEqual(lastButtons(s.sent)?.buttons?.map((b) => b.id), ['pay_cash', 'pay_card_door', 'pay_card_online']);

  s.sent.length = 0;
  await send('Online Kredi Kartı', 'pay_card_online');
  assert.equal(s.fetches.length, 1, 'iyzico checkout requested');
  assert.deepEqual(s.sent.map((m) => m.body), [TEMPLATES.paymentLinkSent('https://pay.test/checkout/tok-1')]);
  assert.equal(s.conv.phase, 'PAYMENT_PENDING');
  assert.equal(s.staff.length, 0);
  assert.equal(s.conv.flowMetadata, null, 'nothing written to flowMetadata');
});

// ---------------------------------------------------------------- bare "kart" (owner default 29.11)

test('bare "kart", online set up: ONE question (door / online), nothing submitted, no link yet', async () => {
  const s = setupFlow({ iyzico: true });
  await send('kart');
  assert.equal(s.fetches.length, 0, bodies(s.sent));
  assert.equal(s.submitted.length, 0);
  const q = lastButtons(s.sent);
  assert.equal(q?.body, TEMPLATES.cardWhereQuestion.body);
  assert.deepEqual(q?.buttons?.map((b) => b.id), ['pay_card_door', 'pay_card_online']);
  assert.equal(s.conv.phase, 'PAYMENT_METHOD_SELECTION');
});

test('bare "kart" again after the question → card at the door; "online" → the link', async () => {
  const s = setupFlow({ iyzico: true });
  await send('kart');
  s.sent.length = 0;
  await send('kart');
  assert.equal(s.submitted.length, 1, bodies(s.sent));
  assert.equal(s.submitted[0][2].paymentMethod, 'CREDIT_CARD');
  assert.equal(s.fetches.length, 0);

  const o = setupFlow({ iyzico: true });
  await send('kart');
  await send('online kartla');
  assert.equal(o.fetches.length, 1, bodies(o.sent));
});

test('bare "kart", online NOT set up: card at the door at once, no question, no staff notice, no online button ever', async () => {
  const s = setupFlow({ iyzico: false });
  await send('hmm');
  assert.deepEqual(lastButtons(s.sent)?.buttons?.map((b) => b.id), ['pay_cash', 'pay_card_door']);
  await send('kartla ödeyeceğim');
  assert.equal(s.submitted.length, 1, bodies(s.sent));
  assert.equal(s.submitted[0][2].paymentMethod, 'CREDIT_CARD');
  assert.equal(s.staff.length, 0);
  assert.equal(s.fetches.length, 0);
  assertNoLeak(s.sent);
});

test('English: the door / online question', () => {
  assert.equal(toEnglish(TEMPLATES.cardWhereQuestion.body), 'Would you like to pay by card at the door, or online now?');
  assert.equal(toEnglish(TEMPLATES.cardWhereQuestionPickup.body), 'Would you like to pay by card at the counter, or online now?');
});

// ---------------------------------------------------------------- English

test('English customer: exact translations of the new texts', () => {
  assert.equal(toEnglish(TEMPLATES.onlinePaymentUnavailable), 'Online payment is not available right now. You can pay cash or card on delivery.');
  assert.equal(toEnglish(TEMPLATES.onlinePaymentUnavailablePickup), 'Online payment is not available right now. You can pay cash or card at the counter.');
  assert.equal(titleToEnglish('Kart (kapıda)'), 'Card on delivery');
  assert.equal(titleToEnglish('Kart (kasada)'), 'Card at counter');
});

// ---------------------------------------------------------------- (b) static scan

const SERVICES = path.resolve(process.env.API_SRC_DIR || path.resolve(__dirname, '..', '..'), 'services');

/**
 * Deliberate exceptions: a send call (file + a fragment of its text) that may
 * carry an error's text because it goes to staff / the panel, never to a
 * customer. Every entry must still match a finding (no stale entries).
 * Empty today: staff notices go through notifyStaff / notifyStaffPhones with
 * fixed texts, and panel API errors are not send calls.
 */
const ALLOWED: Array<{ file: string; fragment: string; why: string }> = [];

const ERROR_NAME = /^(e|ex|err|error|\w*Err|\w*Error|\w*err|\w*error)$/;

/** Customer send calls whose arguments carry an error's text. */
function findErrorTextInSends(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  // Error values: catch variables, and variables built from an error's text.
  const tainted = new Set<string>();
  const carriesError = (node: ts.Node): boolean => {
    let hit = false;
    const visit = (n: ts.Node) => {
      if (hit) return;
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'message') {
        const obj = n.expression;
        const base = ts.isIdentifier(obj) ? obj.text : ts.isPropertyAccessExpression(obj) ? obj.name.text : '';
        if (ERROR_NAME.test(base) || tainted.has(base)) {
          hit = true;
          return;
        }
      }
      if (ts.isIdentifier(n) && tainted.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        hit = true;
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    return hit;
  };
  const collect = (n: ts.Node) => {
    if (ts.isCatchClause(n) && n.variableDeclaration && ts.isIdentifier(n.variableDeclaration.name)) {
      tainted.add(n.variableDeclaration.name.text);
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && carriesError(n.initializer)) {
      tainted.add(n.name.text);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  collect(sf); // second pass: variables derived from variables

  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const e = n.expression;
      const name = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '';
      if (/^send[A-Z]/.test(name) && !/Typing/.test(name) && n.arguments.some(carriesError)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
        found.push(`${fileName}:${line} ${n.getText().replace(/\s+/g, ' ').slice(0, 160)}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

test('static scan: the scanner catches the old leak shapes', () => {
  const old = `
    class X { async f(ctx: any) {
      try { await pay(); } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        await this.sendText(ctx, \`Ödeme linki oluşturulamadı: \${errMsg}\`);
      }
      try { await pay(); } catch (e) { await whatsappService.sendText(t, c, 'Hata: ' + e?.message); }
      try { await pay(); } catch (err) { await whatsappService.sendInteractiveButtons(t, c, JSON.stringify(err), []); }
      const r = await pay(); await whatsappService.sendText(t, c, r.error.message);
      await this.sendText(ctx, ctx.message.text); // the incoming message: fine
    } }`;
  const hits = findErrorTextInSends('old.ts', old);
  assert.equal(hits.length, 4, hits.join('\n'));
});

test('static scan: no customer send call in apps/api/src/services carries an error text', () => {
  const files = fs
    .readdirSync(SERVICES, { recursive: true })
    .map((p) => String(p).split(path.sep).join('/'))
    .filter((p) => p.endsWith('.ts') && !p.includes('__tests__'));
  assert.ok(files.includes('conversation-flow.service.ts') && files.length > 30, `scanned ${files.length} files`);

  const findings = files.flatMap((f) => findErrorTextInSends(f, fs.readFileSync(path.join(SERVICES, f), 'utf8')));
  const matches = (h: string, a: (typeof ALLOWED)[number]) => h.startsWith(`${a.file}:`) && h.includes(a.fragment);
  const leaks = findings.filter((h) => !ALLOWED.some((a) => matches(h, a)));
  assert.deepEqual(leaks, [], `error text in a customer message:\n${leaks.join('\n')}`);
  for (const a of ALLOWED) assert.ok(findings.some((h) => matches(h, a)), `stale allow-list entry: ${a.file} ${a.fragment}`);
});

test('answer "kapıda" to the door / online question is the CARD at the door, never cash (review 29.11)', async () => {
  for (const reply of ['kapıda', 'kapıda olsun', 'kapıda öderim', 'at the door']) {
    const s = setupFlow({ iyzico: true });
    await send('kart');
    await send(reply);
    assert.equal(s.submitted.length, 1, `${reply}: ${bodies(s.sent)}`);
    assert.equal(s.submitted[0][2].paymentMethod, 'CREDIT_CARD', reply);
    assert.ok(s.sent.some((m) => /Kapıda kredi kartı/.test(m.body)), `${reply}: ${bodies(s.sent)}`);
  }
  // without the question, "kapıda" stays cash at the door (old meaning)
  const c = setupFlow({ iyzico: true });
  await send('kapıda');
  assert.equal(c.submitted[0]?.[2]?.paymentMethod, 'CASH', bodies(c.sent));
});
