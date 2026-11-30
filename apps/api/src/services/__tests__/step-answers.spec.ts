/**
 * Step answers — the shared rule set of OtOrder AI and SuperPersonel (parity
 * audit, 27.09). THIS FILE IS IDENTICAL in both repositories
 * (WhatsappRestourant and SuperPersonel apps/api/src/services/__tests__): the
 * two products must give the same outcome for every case below.
 *
 * What the audit found (same table run through both products' real flow code):
 *   - a "no" read as a yes: "hayir dogru degil" confirmed the cart, "nakit
 *     istemiyorum" placed a CASH order, "gel al istemiyorum" chose Gel Al,
 *     "eklemeyin" ADDED the paid upsell item;
 *   - a wish dropped by the confirm shortcut ("acısız olsun", "sadece peynir
 *     olsun"), a new address ("Doğru sokak 12") confirming the OLD one, "menü
 *     kartını atar mısınız" starting an online card payment;
 *   - SuperPersonel only: silence for a voice note at the cart, "bu kadar"
 *     looping at the cart, "kapıda kartla" placed as cash, the restore of an
 *     emptied cart crashing ("Bir hata olustu"), any text at a post-confirm step
 *     sent to the NLU.
 *
 * Real flow code, in-memory Prisma fake, stubbed WhatsApp/LLM.
 * Run: node scripts/test-api.mjs step-answers
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { conversationFlowService } from '../conversation-flow.service';
import { nluOrchestratorService } from '../nlu/orchestrator.service';
import { inboxService } from '../inbox.service';
import { whatsappService } from '../whatsapp.service';
import { billingService } from '../billing.service';
import { storeService } from '../store.service';
import { orderService } from '../order.service';
import { orderPaymentService } from '../order-payment.service';
import { savedAddressService } from '../saved-address.service';
import { surveyService } from '../survey.service';
import { broadcastService } from '../broadcast.service';
import { upsellService } from '../upsell.service';
import { menuMediaService } from '../menu-media.service';
import { geoService } from '../geo.service';
import { menuCandidateService } from '../nlu/menu-candidate.service';
import { whisperService } from '../nlu/whisper.service';
import { TEMPLATES } from '../message-templates';
import type { MessageDto, WhatsAppWebhookPayload } from '@whatres/shared';

const fake = prismaClient as unknown as FakePrisma;

// ---------------------------------------------------------------- helpers

const restores: Array<() => void> = [];
function stub(obj: object, key: string, impl: (...args: any[]) => unknown): Array<any[]> {
  const target = obj as Record<string, unknown>;
  const calls: Array<any[]> = [];
  // Present in one product only (OtOrder's typed-address terms, open special request)
  if (typeof target[key] !== 'function') return calls;
  const orig = target[key];
  target[key] = (...args: any[]) => {
    calls.push(args);
    return impl(...args);
  };
  restores.push(() => {
    target[key] = orig;
  });
  return calls;
}
function resetAll() {
  while (restores.length) restores.pop()!();
  fake.__reset();
}
afterEach(resetAll);

const TAVUK = {
  menuItemId: 'mi-tavuk',
  menuItemName: 'Tavuk Döner Menü',
  qty: 1,
  unitPrice: 250,
  optionsJson: [],
  extrasJson: null,
  notes: null,
};
const KOLA = { ...TAVUK, menuItemId: 'mi-kola', menuItemName: 'Kola', unitPrice: 50 };
// What the stubbed menu search recognises (word start, folded)
const LEXICON: Array<[string, { menuItemId: string; name: string; score: number }]> = [
  ['kola', { menuItemId: 'mi-kola', name: 'Kola', score: 0.9 }],
  ['ayran', { menuItemId: 'mi-ayran', name: 'Ayran', score: 0.9 }],
  ['karisik', { menuItemId: 'mi-sk', name: 'Süper Karışık Pizza', score: 0.8 }],
];
const fold = (t: string) =>
  (t || '')
    .toLowerCase()
    .replace(/̇/g, '')
    .replace(/[çğıöşü]/g, (c) => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' } as Record<string, string>)[c]);
function lexicon(text: string) {
  const ws = fold(text).split(/[^a-z0-9]+/).filter(Boolean);
  return LEXICON.filter(([k]) => ws.some((w) => w.startsWith(k))).map(([, c]) => c);
}

const MENU_MEDIA = [{ id: 'mm1', type: 'IMAGE', url: 'https://cdn.test/menu-1.jpg', filename: 'menu-1.jpg', caption: null }];
const UPSELL_META = { upsellItemId: 'mi-kola', upsellItemName: 'Kola', upsellPrice: 50, upsellSource: 'rule' };

type Sent = { method: string; body: string; ids: string[] };
interface Setup {
  phase: string;
  sub?: string | null;
  meta?: Record<string, unknown> | null;
  /** undefined → a DRAFT with one Tavuk Döner Menü; null → no order */
  order?: Record<string, unknown> | null;
  items?: unknown[];
  /** 'add' → the named product (lexicon) is added; 'none' → nothing extracted; 'noop' → cart re-shown; 'removeAll' → cart emptied */
  nlu?: 'add' | 'none' | 'noop' | 'removeAll';
  savedAddresses?: boolean;
  optionStep?: boolean;
}

function setup(s: Setup) {
  const sent: Sent[] = [];
  const order: any =
    s.order === null
      ? null
      : {
          id: 'o1',
          tenantId: 't1',
          conversationId: 'c1',
          status: 'DRAFT',
          createdAt: new Date(Date.now() - 20 * 60 * 1000),
          deliveryType: 'DELIVERY',
          deliveryAddress: null,
          discountPercent: null,
          discountAmount: null,
          storeId: null,
          totalPrice: 250,
          notes: null,
          parentOrderId: null,
          items: (s.items ?? [TAVUK]).map((i: any) => ({ ...i })),
          ...(s.order || {}),
        };
  const conv: Record<string, any> = {
    id: 'c1',
    tenantId: 't1',
    phase: s.phase,
    status: 'OPEN',
    customerPhone: '905551112233',
    kvkkConsentAt: new Date(),
    activeOrderId: order ? order.id : null,
    flowSubState: s.sub ?? null,
    flowMetadata: s.meta ? JSON.stringify(s.meta) : null,
  };

  stub(inboxService, 'getConversationRaw', async () => conv);
  const phaseUpdates = stub(
    inboxService,
    'updateConversationPhase',
    async (_t: string, _c: string, phase: string, orderId?: string | null) => {
      conv.phase = phase;
      if (orderId !== undefined) conv.activeOrderId = orderId;
    }
  );
  stub(inboxService, 'getConversationGeoCheck', async () => null);
  stub(inboxService, 'updateConversationGeoCheck', async () => undefined);
  stub(billingService, 'isSubscriptionActive', async () => ({ active: true }));
  stub(storeService, 'areAllStoresClosed', async () => false);
  stub(orderService, 'findActiveOrderForConversation', async () => null);
  stub(orderService, 'getOrder', async () => null);
  const statusChanges = stub(orderService, 'setPendingConfirmation', async () => ({ orderNumber: 7 }));
  const savedAddress = { id: 'sa1', name: 'Ev', address: 'Gül sokak no 5', lat: 41.08, lng: 31.12, storeId: 's1' };
  stub(savedAddressService, 'getByCustomerPhone', async () => (s.savedAddresses ? [savedAddress] : []));
  stub(savedAddressService, 'getById', async () => (s.savedAddresses ? savedAddress : null));
  const savedAddresses = stub(savedAddressService, 'create', async () => ({ id: 'sa-new' }));
  stub(menuCandidateService, 'findCandidates', async (_t: string, text: string) =>
    lexicon(text).map((c) => ({ category: 'x', basePrice: 50, synonymsMatched: [], ...c }))
  );
  stub(menuMediaService, 'getMediaForTenant', async () => MENU_MEDIA);
  stub(orderPaymentService, 'getPendingPayment', async () => null);
  const cashPayments = stub(orderPaymentService, 'recordCashPayment', async () => undefined);
  const cardPayments = stub(orderPaymentService, 'initiateCardPayment', async () => ({ checkoutFormUrl: 'https://pay.test/new' }));
  stub(surveyService, 'createSurvey', async () => ({ id: 'sv-new' }));
  stub(surveyService, 'addComment', async () => undefined);
  const optIns = stub(broadcastService, 'handleOptInResponse', async () => undefined);
  stub(broadcastService, 'askOptIn', async () => false);
  const upsellEvents = stub(upsellService, 'logEvent', async () => undefined);
  stub(upsellService, 'getSuggestion', async () => null);
  stub(geoService, 'getTypedAddressTerms', async () => ({
    store: { id: 's1', name: 'Test Sube', phone: '03745550000' },
    deliveryFee: 0,
    minBasket: 100,
    maxRadiusKm: 3,
  }));
  stub(nluOrchestratorService, 'getOpenSpecialRequestQuestion', async () => null);

  const push = (method: string) => async (_t: string, _c: string, body: string, a?: any, b?: any) => {
    const ids =
      method === 'sendInteractiveButtons'
        ? (a || []).map((x: any) => x.id)
        : method === 'sendListMessage'
          ? ((b || []) as any[]).flatMap((sec: any) => (sec.rows || []).map((r: any) => r.id))
          : [];
    sent.push({ method, body: String(body ?? ''), ids });
    return { messageId: 'x' };
  };
  for (const m of ['sendText', 'sendLocationRequest', 'sendInteractiveButtons', 'sendListMessage', 'sendImage', 'sendDocument']) {
    stub(whatsappService, m, push(m));
  }

  const nluMode = s.nlu ?? 'add';
  const nluCalls = stub(nluOrchestratorService, 'processMessage', async (_t: string, _c: string, _m: string, text: string) => {
    if (nluMode === 'removeAll' && order) {
      order.items = [];
      return { success: true, draftOrderId: order.id, itemsExtracted: true, confirmationMessage: 'Siparisiniz bos.' };
    }
    if (nluMode === 'noop' && order) {
      return { success: true, draftOrderId: order.id, itemsExtracted: true, confirmationMessage: 'Kola cikarildi.' };
    }
    const found = lexicon(text)[0];
    if (nluMode === 'add' && found && order) {
      order.items.push({ ...TAVUK, menuItemId: found.menuItemId, menuItemName: found.name });
      order.totalPrice += 250;
      return { success: true, draftOrderId: order.id, itemsExtracted: true, confirmationMessage: `Siparişiniz:\n\n  1x ${found.name}` };
    }
    return { success: true, itemsExtracted: false, clarificationQuestion: null, confirmationMessage: null };
  });

  const orderCreates: any[] = [];
  const optionUpdates: any[] = [];
  const itemCreates: any[] = [];
  fake.__handlers.conversationLock = { findUnique: async () => null };
  fake.__handlers.conversationAssignment = { findUnique: async () => null };
  fake.__handlers.tenant = { findUnique: async () => null };
  fake.__handlers.message = { findFirst: async () => null, findMany: async () => [] };
  fake.__handlers.order = {
    findFirst: async (a: any) => {
      const st = a?.where?.status;
      if (!order || (st && typeof st === 'object')) return null;
      if (a?.where?.id && a.where.id !== order.id) return null;
      return !st || st === order.status ? order : null;
    },
    update: async (a: any) => {
      const { items, ...rest } = a.data || {};
      Object.assign(order, rest);
      if (items?.create) order.items = items.create.map((i: any) => ({ ...i }));
      return order;
    },
    create: async (a: any) => {
      // Prisma rejects any OrderItem field that is not a column (schema.prisma, both products)
      const columns = ['menuItemId', 'menuItemName', 'qty', 'unitPrice', 'optionsJson', 'extrasJson', 'notes', 'addedAt'];
      const rows = a?.data?.items?.create || [];
      for (const r of rows) {
        const bad = Object.keys(r).filter((k) => !columns.includes(k));
        if (bad.length) throw new Error(`PrismaClientValidationError: Unknown argument \`${bad[0]}\``);
      }
      orderCreates.push(a);
      // the restored draft replaces the emptied one (same id: the fake keeps one order)
      order.items = rows.map((r: any) => ({ ...r }));
      order.id = 'o-restored';
      return order;
    },
    updateMany: async (a: any) => {
      if (!order) return { count: 0 };
      Object.assign(order, a.data || {});
      return { count: 1 };
    },
  };
  fake.__handlers.orderItem = {
    findFirst: async () =>
      s.optionStep ? { id: 'oi1', menuItemId: 'mi-burger', optionsJson: [], unitPrice: 300, createdAt: new Date() } : null,
    update: async (a: any) => {
      optionUpdates.push(a);
      return { id: 'oi1' };
    },
    findMany: async () => [{ unitPrice: 300, qty: 1 }],
    create: async (a: any) => {
      itemCreates.push(a);
      if (order) order.items.push({ ...TAVUK, ...(a.data || {}) });
      return { id: 'oi-new', ...(a.data || {}) };
    },
  };
  fake.__handlers.menuItem = {
    findUnique: async () =>
      s.optionStep
        ? {
            id: 'mi-burger',
            name: 'Hamburger',
            optionGroups: [
              {
                group: {
                  name: 'Servis',
                  required: true,
                  minSelect: 1,
                  maxSelect: 1,
                  options: [
                    { name: 'Tek', priceDelta: 0 },
                    { name: 'Menü', priceDelta: 80 },
                  ],
                },
              },
              { group: { name: 'İçecek', required: true, minSelect: 1, maxSelect: 1, options: [{ name: 'Kola', priceDelta: 0 }] } },
            ],
          }
        : null,
  };
  fake.__handlers.conversation = {
    update: async (a: any) => Object.assign(conv, a.data),
    updateMany: async (a: any) => {
      if (a.where?.status && a.where.status !== conv.status) return { count: 0 };
      Object.assign(conv, a.data);
      return { count: 1 };
    },
    findUnique: async () => ({ ...conv }),
  };

  return {
    sent,
    conv,
    order,
    nluCalls,
    phaseUpdates,
    statusChanges,
    savedAddresses,
    cashPayments,
    cardPayments,
    optIns,
    upsellEvents,
    orderCreates,
    optionUpdates,
    itemCreates,
  };
}
type Flow = ReturnType<typeof setup>;

let msgSeq = 0;
function send(text: string, payload: Partial<WhatsAppWebhookPayload> = {}) {
  const message = { id: `m${++msgSeq}`, kind: 'TEXT', text, direction: 'IN' } as unknown as MessageDto;
  return conversationFlowService.handleIncomingMessage('t1', 'c1', message, payload as WhatsAppWebhookPayload);
}
function sendVoice(transcript: string) {
  stub(whisperService, 'isAvailable', () => true);
  stub(whisperService, 'transcribeVoiceMessage', async () => transcript);
  const message = {
    id: `m${++msgSeq}`,
    kind: 'VOICE',
    text: null,
    direction: 'IN',
    payloadJson: { voiceId: 'v1' },
  } as unknown as MessageDto;
  return conversationFlowService.handleIncomingMessage('t1', 'c1', message, {} as WhatsAppWebhookPayload);
}
/** Run `body` on a fresh setup per case. */
async function each(cases: string[], s: Setup, body: (f: Flow, text: string) => void | Promise<void>) {
  for (const text of cases) {
    const f = setup(s);
    await send(text);
    await body(f, text);
    resetAll();
  }
}
const bodies = (f: Flow) => JSON.stringify(f.sent.map((m) => `${m.method}: ${m.body.slice(0, 90)} [${m.ids.join(',')}]`));
const asked = (f: Flow, buttonId: string) => f.sent.some((m) => m.ids.includes(buttonId));
const said = (f: Flow, re: RegExp) => f.sent.some((m) => re.test(m.body));
const cancelled = (f: Flow) => f.sent.some((m) => m.body === TEMPLATES.orderCancelled);

// ---------------------------------------------------------------- ORDER_COLLECTING / SEAMLESS_ADDITION

test('L2 ORDER_COLLECTING: only a plain yes takes the cart shortcut — a wish or a quantity reaches the NLU', async () => {
  await each(
    ['acısız olsun', 'iyi pişmiş olsun', 'sadece peynir olsun', 'tamam soğan olmasın', 'tamam 2 olsun'],
    { phase: 'ORDER_COLLECTING', nlu: 'none' },
    (f, t) => {
      assert.equal(f.nluCalls.length, 1, `${t} must reach the NLU: ${bodies(f)}`);
      assert.ok(!asked(f, 'confirm_order'), `${t}: no cart for Onayla: ${bodies(f)}`);
    }
  );
  await each(['tamamdır', 'tamam olsun', 'evet onaylıyorum', 'her şey tamam', 'bu kadar'], { phase: 'ORDER_COLLECTING' }, (f, t) => {
    assert.equal(f.nluCalls.length, 0, `${t}: ${bodies(f)}`);
    assert.ok(asked(f, 'confirm_order'), `${t}: the cart for Onayla: ${bodies(f)}`);
  });
});

test('B4 SEAMLESS_ADDITION: "acılı olsun" answers the clarification (NLU); a plain "tamamdır" is the acknowledgement', async () => {
  const seamless: Setup = { phase: 'ORDER_COLLECTING', sub: 'SEAMLESS_ADDITION', meta: { parentOrderId: 'o0' }, nlu: 'none' };
  await each(['acılı olsun', 'iyi pişmiş olsun'], seamless, (f, t) => {
    assert.equal(f.nluCalls.length, 1, `${t}: ${bodies(f)}`);
    assert.ok(!said(f, /ekleme kaydedildi/), `${t}: ${bodies(f)}`);
  });
  await each(['tamamdır'], seamless, (f) => {
    assert.equal(f.nluCalls.length, 0);
    assert.ok(said(f, /ekleme kaydedildi/), bodies(f));
  });
});

test('"hepsini silin" cancels the whole order (ORDER_COLLECTING, ORDER_REVIEW, LOCATION_REQUEST)', async () => {
  for (const phase of ['ORDER_COLLECTING', 'ORDER_REVIEW', 'LOCATION_REQUEST']) {
    await each(['hepsini silin', 'hepsini silebilir misiniz'], { phase }, (f, t) => {
      assert.ok(cancelled(f), `${phase} "${t}": ${bodies(f)}`);
      assert.equal(f.conv.phase, 'IDLE');
      assert.equal(f.nluCalls.length, 0);
    });
  }
});

test('OPTION_SELECTION: a typed option stores the option\'s own name; an unmatched text gets the list again', async () => {
  let f = setup({ phase: 'ORDER_COLLECTING', sub: 'OPTION_SELECTION', optionStep: true });
  await send('menü');
  assert.equal(f.optionUpdates[0]?.data?.optionsJson?.[0]?.optionName, 'Menü', bodies(f));
  resetAll();

  f = setup({ phase: 'ORDER_COLLECTING', sub: 'OPTION_SELECTION', optionStep: true });
  await send('Şili');
  assert.ok(said(f, /Seçiminizi anlayamadım/), bodies(f));
  assert.ok(f.sent.some((m) => m.method === 'sendListMessage' && m.ids.some((id) => id.startsWith('opt_'))), bodies(f));
  assert.ok(!cancelled(f));
  assert.equal(f.optionUpdates.length, 0);
});

// ---------------------------------------------------------------- ORDER_REVIEW

test('ORDER_REVIEW: a short yes is read with letters folded; a "no" or a product never confirms', async () => {
  await each(['süper', 'doğru', 'tamam doğru', 'evet', 'bu kadar', 'başka bir şey istemiyorum'], { phase: 'ORDER_REVIEW' }, (f, t) => {
    assert.ok(asked(f, 'delivery_type_pickup'), `${t} confirms: ${bodies(f)}`);
    assert.equal(f.conv.phase, 'DELIVERY_TYPE_SELECTION', t);
  });
  await each(['hayir dogru degil', 'dogru degil', 'hayır doğru değil'], { phase: 'ORDER_REVIEW', nlu: 'none' }, (f, t) => {
    assert.ok(!asked(f, 'delivery_type_pickup'), `${t} never confirms: ${bodies(f)}`);
  });
  await each(['Süper Karışık'], { phase: 'ORDER_REVIEW' }, (f) => {
    assert.ok(!asked(f, 'delivery_type_pickup'), bodies(f));
    assert.equal(f.nluCalls.length, 1, 'a product reaches the NLU');
  });
});

test('ORDER_REVIEW: a voice note is transcribed — "menü" gets the menu and the summary, "evet" confirms', async () => {
  let f = setup({ phase: 'ORDER_REVIEW' });
  await sendVoice('menü');
  assert.ok(f.sent.some((m) => m.method === 'sendImage'), `menu expected: ${bodies(f)}`);
  assert.ok(asked(f, 'confirm_order'), `summary again: ${bodies(f)}`);
  assert.equal(f.conv.phase, 'ORDER_REVIEW');
  resetAll();

  f = setup({ phase: 'ORDER_REVIEW' });
  await sendVoice('evet');
  assert.ok(asked(f, 'delivery_type_pickup'), bodies(f));
});

test('ORDER_REVIEW: "kolayı çıkar" takes the removal route; an NLU that empties a 2-item cart is undone', async () => {
  // 30.11: a named line is removed without the NLU (TR and EN the same way)
  let f = setup({ phase: 'ORDER_REVIEW', items: [TAVUK, KOLA], nlu: 'noop' });
  await send('kolayı çıkar');
  assert.equal(f.nluCalls.length, 0);
  assert.ok(said(f, /\*Kola\* sepetten çıkarıldı/), bodies(f));
  assert.ok(asked(f, 'confirm_order'), bodies(f));
  resetAll();

  // a swap still goes to the NLU; an NLU that empties the cart is undone
  f = setup({ phase: 'ORDER_REVIEW', items: [TAVUK, KOLA], nlu: 'removeAll' });
  await send('kolayı sil yerine ayran');
  assert.ok(!said(f, /Bir hata olustu/i), bodies(f));
  assert.equal(f.orderCreates.length, 1, 'draft restored');
  assert.deepEqual(
    f.order.items.map((i: any) => i.menuItemName),
    ['Tavuk Döner Menü', 'Kola']
  );
  assert.ok(said(f, /Hangi ürünü/), bodies(f));
  assert.ok(asked(f, 'confirm_order'), bodies(f));
  assert.ok(!cancelled(f));
});

test('UPSELL_OFFERED: a refusal never adds the offered item; "ekle" / "evet ekleyin" still do', async () => {
  const upsell: Setup = { phase: 'ORDER_REVIEW', sub: 'UPSELL_OFFERED', meta: UPSELL_META };
  await each(['eklemeyin', 'hayır ekleme', 'istemiyorum ekleme', 'kalsın', 'yok'], upsell, (f, t) => {
    assert.equal(f.itemCreates.length, 0, `${t} added the item: ${bodies(f)}`);
    assert.ok(!said(f, /sepete eklendi/), t);
    assert.deepEqual(f.upsellEvents.map((c) => c[5]), [false], `${t}: logged as rejected`);
  });
  await each(['ekle', 'evet ekleyin'], upsell, (f, t) => {
    assert.equal(f.itemCreates.length, 1, `${t}: ${bodies(f)}`);
    assert.deepEqual(f.upsellEvents.map((c) => c[5]), [true], t);
  });
});

// ---------------------------------------------------------------- post-confirm steps

test('DELIVERY_TYPE: "gel al istemiyorum" chooses nothing; "paket istemiyorum gel al" / "paket değil gel al" choose Gel Al', async () => {
  await each(['gel al istemiyorum'], { phase: 'DELIVERY_TYPE_SELECTION', order: { deliveryType: null } }, (f) => {
    assert.equal(f.order.deliveryType, null, bodies(f));
    assert.ok(!said(f, /^Gel al seçildi/), bodies(f));
    assert.ok(asked(f, 'delivery_type_pickup'), 'the question again');
  });
  await each(['paket istemiyorum gel al', 'paket değil gel al'], { phase: 'DELIVERY_TYPE_SELECTION', order: { deliveryType: null } }, (f, t) => {
    assert.equal(f.order.deliveryType, 'PICKUP', `${t}: ${bodies(f)}`);
    assert.ok(!cancelled(f));
  });
});

test('PAYMENT_METHOD: the choice follows the last "no"; "kapıda kartla" is card at the door; the menu card is the menu', async () => {
  await each(['nakit istemiyorum', 'kartla ödemek istemiyorum'], { phase: 'PAYMENT_METHOD_SELECTION' }, (f, t) => {
    assert.equal(f.cashPayments.length + f.cardPayments.length + f.statusChanges.length, 0, `${t}: ${bodies(f)}`);
    assert.ok(asked(f, 'pay_cash'), `${t}: the payment buttons again`);
  });
  // Refusing the door is the online card
  await each(['kapıda değil kartla'], { phase: 'PAYMENT_METHOD_SELECTION' }, (f, t) => {
    assert.equal(f.cashPayments.length, 0, t);
    assert.equal(f.cardPayments.length, 1, `${t}: online card: ${bodies(f)}`);
  });
  // A bare card after "no cash" (online not set up in this fixture): card at the door (owner default 29.11)
  await each(['nakit değil kartla'], { phase: 'PAYMENT_METHOD_SELECTION' }, (f, t) => {
    assert.equal(f.cardPayments.length, 0, `${t}: ${bodies(f)}`);
    assert.ok(said(f, /Ödeme: Kapıda kredi kartı/), `${t}: card at the door: ${bodies(f)}`);
  });
  await each(['kapıda kartla ödeyeceğim', 'kapıda nakit değil kartla'], { phase: 'PAYMENT_METHOD_SELECTION' }, (f, t) => {
    assert.equal(f.cardPayments.length, 0, `${t}: ${bodies(f)}`);
    assert.equal(f.statusChanges.length, 1, t);
    assert.ok(said(f, /Ödeme: Kapıda kredi kartı/), `${t}: card at the door: ${bodies(f)}`);
  });
  await each(['kart değil nakit'], { phase: 'PAYMENT_METHOD_SELECTION' }, (f) => {
    assert.equal(f.cardPayments.length, 0, bodies(f));
    assert.ok(said(f, /Ödeme: Kapıda nakit/), bodies(f));
  });
  await each(['menü kartını atar mısınız', 'menü kartı'], { phase: 'PAYMENT_METHOD_SELECTION' }, (f, t) => {
    assert.ok(f.sent.some((m) => m.method === 'sendImage'), `${t}: menu expected: ${bodies(f)}`);
    assert.equal(f.cardPayments.length + f.cashPayments.length + f.statusChanges.length, 0, t);
    assert.ok(asked(f, 'pay_cash'), `${t}: the payment question again`);
  });
});

test('ADDRESS_COLLECTION confirm: a new address never confirms the old one; detail extends it, a complete address replaces it', async () => {
  const confirming: Setup = { phase: 'ADDRESS_COLLECTION', order: { deliveryAddress: 'Ataturk Mah. 5' } };
  const cases: Array<[string, string]> = [
    ['Süper sitesi 5', 'Ataturk Mah. 5, Süper sitesi 5'],
    ['Doğru sokak 12', 'Doğru sokak 12'],
    ['Güzelyalı mah 12. sok no 5', 'Güzelyalı mah 12. sok no 5'],
    ['Doğrular sok no 4', 'Doğrular sok no 4'],
    ['evet ama daire 5', 'Ataturk Mah. 5, daire 5'],
    ['Süperkent sitesi A blok', 'Ataturk Mah. 5, Süperkent sitesi A blok'],
    ['tamam bir saniye', 'Ataturk Mah. 5'],
  ];
  for (const [text, address] of cases) {
    const f = setup(confirming);
    await send(text);
    assert.ok(!asked(f, 'save_address_yes'), `"${text}" confirmed the old address: ${bodies(f)}`);
    assert.equal(f.conv.phase, 'ADDRESS_COLLECTION', text);
    assert.equal(f.order.deliveryAddress, address, text);
    assert.ok(asked(f, 'address_confirm'), `"${text}": confirmation again`);
    resetAll();
  }
  await each(['tamam doğru', 'evet'], confirming, (f, t) => {
    assert.ok(asked(f, 'save_address_yes'), `${t} still confirms: ${bodies(f)}`);
  });
});

test('ADDRESS_SAVE_PROMPT: "kaydet" asks for the name; "tamam kaydetme" does not save', async () => {
  const saving: Setup = { phase: 'ADDRESS_SAVE_PROMPT', sub: 'WAITING_SAVE_CONFIRM', order: { deliveryAddress: 'Ataturk Mah. 5' } };
  await each(['kaydet', 'kaydedin lütfen'], saving, (f, t) => {
    assert.ok(asked(f, 'addr_name_ev'), `${t}: ${bodies(f)}`);
    assert.equal(f.conv.flowSubState, 'WAITING_ADDRESS_NAME');
  });
  await each(['tamam kaydetme', 'kaydetmeyin'], saving, (f, t) => {
    assert.ok(f.sent.some((m) => m.body === TEMPLATES.addressNotSaved), `${t}: ${bodies(f)}`);
    assert.ok(!asked(f, 'addr_name_ev'), t);
    assert.equal(f.savedAddresses.length, 0);
  });
});

test('BROADCAST_OPT_IN_ASKED: a plain "hayır" is an opt-out; a comment is neither a yes nor a no', async () => {
  const consent: Setup = { phase: 'ORDER_CONFIRMED', order: null, sub: 'BROADCAST_OPT_IN_ASKED' };
  await each(['hayır', 'yok sağol', 'hayır teşekkürler'], consent, (f, t) => {
    assert.deepEqual(f.optIns.map((c) => c[2]), [false], `${t}: ${bodies(f)}`);
    assert.ok(f.sent.some((m) => m.body === TEMPLATES.broadcastOptOutConfirmed), t);
  });
  await each(['hiç güzel değil', 'Şili'], consent, (f, t) => {
    assert.equal(f.optIns.length, 0, `${t}: ${bodies(f)}`);
  });
});

test('post-confirm steps: only an explicit edit naming a product reaches the NLU; an emptied cart is restored', async () => {
  const cases: Array<[Setup, string]> = [
    [{ phase: 'DELIVERY_TYPE_SELECTION', order: { deliveryType: null } }, 'Şile'],
    [{ phase: 'PAYMENT_METHOD_SELECTION' }, 'şilte'],
    [{ phase: 'ADDRESS_SELECTION', savedAddresses: true }, 'Vazgeçmez Sokak'],
  ];
  for (const [s, text] of cases) {
    const f = setup(s);
    await send(text);
    assert.equal(f.nluCalls.length, 0, `${s.phase} "${text}" reached the NLU: ${bodies(f)}`);
    assert.ok(!cancelled(f), `${s.phase} "${text}"`);
    resetAll();
  }

  let f = setup({ phase: 'PAYMENT_METHOD_SELECTION' });
  await send('bir de kola ekle');
  assert.equal(f.nluCalls.length, 1, bodies(f));
  assert.ok(said(f, /^Güncellendi! Güncel siparişiniz/), bodies(f));
  assert.equal(f.order.items.length, 2);
  assert.ok(asked(f, 'pay_cash'), 'the payment buttons again');
  resetAll();

  f = setup({ phase: 'PAYMENT_METHOD_SELECTION', items: [TAVUK], nlu: 'removeAll' });
  await send('kolayı sil');
  assert.equal(f.orderCreates.length, 1, `the emptied cart is restored: ${bodies(f)}`);
  assert.equal(f.order.items.length, 1);
  assert.ok(said(f, /^Hangi ürünü çıkaralım/), bodies(f));
  assert.ok(!cancelled(f));
});

test('LOCATION_REQUEST: a voice note is transcribed — "menü" gets the menu and the location request, "iptal" cancels', async () => {
  let f = setup({ phase: 'LOCATION_REQUEST' });
  await sendVoice('menü');
  assert.ok(f.sent.some((m) => m.method === 'sendImage'), `menu expected: ${bodies(f)}`);
  assert.ok(f.sent.some((m) => m.method === 'sendLocationRequest'), `location request again: ${bodies(f)}`);
  assert.equal(f.conv.phase, 'LOCATION_REQUEST');
  resetAll();

  f = setup({ phase: 'LOCATION_REQUEST' });
  await sendVoice('iptal');
  assert.ok(cancelled(f), bodies(f));
});

test('PAYMENT_PENDING: "nakit değil kartla" is no cash; "kapıda kartla öderim" is the card at the door (review 29.11)', async () => {
  await each(['nakit değil kartla'], { phase: 'PAYMENT_PENDING' }, (f, t) => {
    assert.equal(f.cashPayments.length, 0, `${t}: ${bodies(f)}`);
    assert.equal(f.cardPayments.length, 1, `${t}: online card retried: ${bodies(f)}`);
  });
  await each(['kapıda kartla öderim', 'kapıda kart'], { phase: 'PAYMENT_PENDING' }, (f, t) => {
    assert.equal(f.cardPayments.length, 0, `${t}: ${bodies(f)}`);
    assert.ok(said(f, /Ödeme: Kapıda kredi kartı/), `${t}: card at the door: ${bodies(f)}`);
  });
  await each(['nakit'], { phase: 'PAYMENT_PENDING' }, (f, t) => {
    assert.ok(said(f, /Ödeme: Kapıda nakit/), `${t}: ${bodies(f)}`);
  });
});
