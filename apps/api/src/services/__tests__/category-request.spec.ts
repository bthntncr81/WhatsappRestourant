/**
 * High Five WhatsApp conversation of 13.11.2026, replayed without a model:
 *
 *   "Sipariş için menü alabilir miyim" → a category sentence instead of the menu
 *   "Gurme  pizza"                     → "2'li Efsane Pizza / 1. Efsane Pizza Seçimi seçiminiz:"
 *   "Tek  istiyorum"                   → "Menüde tekli pizza yok" + the same 2'li cart
 *   "Tek pizza ıstiyorum"              → the 2'li options again
 *   inactivity                         → "1 dakika içerisinde…" while the cancel came 2 minutes later
 *
 * The menu below follows the High Five structure of 21.09 (three pizza
 * categories, numbered "N'li … Pizza" packs in the same category, single pizzas
 * whose names do not contain "pizza"). Product names are illustrative.
 * Run: node scripts/test-api.mjs category-request
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import {
  betterMultiPack,
  categoryFamily,
  clampUncuedQuantities,
  detectCategoryRequest,
  hasMultiPackCue,
  hasQuantityCue,
  isMultiPackName,
  renderCategoryListing,
  CategoryMenu,
} from '../nlu/category-request';
import { chatbotService } from '../chatbot.service';
import { isMenuRequest } from '../nlu/flow-text-signals';
import {
  TEMPLATES,
  INACTIVITY_CANCEL_MINUTES,
  optionSelectionPrompt,
} from '../message-templates';
import { INACTIVITY_CANCEL_MS } from '../inactivity-timeout.service';
import { nluOrchestratorService } from '../nlu/orchestrator.service';
import { conversationFlowService } from '../conversation-flow.service';
import { menuService } from '../menu.service';
import { menuCandidateService } from '../nlu/menu-candidate.service';
import { llmExtractorService } from '../nlu/llm-extractor.service';
import { preferencesService } from '../nlu/preferences.service';
import { intentAnalysisService } from '../nlu/intent-analysis.service';
import { modelRouterService } from '../ai/model-router.service';
import { claudeClientService } from '../ai/claude-client.service';
import { trainingCaptureService } from '../ai/training-capture.service';
import { inboxService } from '../inbox.service';
import { whatsappService } from '../whatsapp.service';
import { billingService } from '../billing.service';
import { storeService } from '../store.service';
import { orderService } from '../order.service';
import { savedAddressService } from '../saved-address.service';
import { cacheService } from '../cache.service';
import { embeddingService } from '../nlu/embedding.service';
import type { CanonicalMenuExport, MessageDto, WhatsAppWebhookPayload } from '@whatres/shared';

const fake = prismaClient as unknown as FakePrisma;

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
  while (restores.length) restores.pop()!();
  fake.__reset();
});
const writes = (model: string, method: string) =>
  fake.__calls.filter((c) => c.model === model && c.method === method);

// ---------------------------------------------------------------- menu

const item = (id: string, name: string, price: number) => ({
  id,
  name,
  description: null,
  basePrice: price,
  effectivePrice: price,
  isActive: true,
  isReadyFood: false,
  optionGroupIds: [] as string[],
});

const HF_MENU: CanonicalMenuExport = {
  version: 1,
  exportedAt: '',
  tenant: { id: 't1', name: 'High Five', slug: 'highfive' },
  categories: [
    {
      name: 'Calzone',
      items: [item('i-calzone', 'Calzone', 400)],
    },
    {
      name: 'Efsane Pizzalar',
      items: [
        item('i-ozel', 'Özel', 550),
        item('i-anadolu', 'Anadolu', 600),
        item('i-cheddar', 'Cheddar', 650),
        item('i-meat', 'Meat Five', 700),
        item('b-ef-2', "2'li Efsane Pizza", 1099),
        item('b-ef-2i', "2'li Efsane Pizza + İçecek", 1199),
        item('b-ef-3', "3'lü Efsane Pizza", 1599),
        item('b-ef-4', "4'lü Efsane Pizza", 2099),
      ],
    },
    {
      name: 'Eko Pizzalar',
      items: [
        item('i-cazip', 'Cazip', 350),
        item('i-misir', 'Mısır Sosis', 350),
        item('i-margherita', 'Margherita', 400),
        item('b-eko-2', "2'li Eko Pizza", 699),
      ],
    },
    {
      name: 'Gurme Pizzalar',
      items: [
        item('i-mantarli', 'Mantarlı', 450),
        item('i-dortpeynir', 'Dört Peynirli', 500),
        item('b-gu-2', "2'li Gurme Pizza", 899),
      ],
    },
    { name: 'Makarna', items: [item('i-makarna', 'Kremalı Mantarlı Makarna', 300)] },
    { name: 'Tatlı', items: [item('i-choco', 'Choco Five Yarım', 200)] },
    { name: 'İçecek', items: [item('i-pepsi', 'Pepsi', 60)] },
  ],
  optionGroups: [],
  synonyms: [],
};

const CAT_MENU: CategoryMenu[] = HF_MENU.categories.map((c) => ({
  name: c.name,
  items: c.items.map((i) => ({ id: i.id, name: i.name, price: i.basePrice, isActive: i.isActive })),
}));
const PIZZA_CATS = ['Efsane Pizzalar', 'Eko Pizzalar', 'Gurme Pizzalar'];

// ---------------------------------------------------------------- pure rules

test('menu request: "Sipariş için menü alabilir miyim" is a menu request (13.11 got a category sentence)', () => {
  for (const t of [
    'Sipariş için menü alabilir miyim',
    'sipariş vermek için menüyü görebilir miyim',
    'Merhaba sipariş için menü atar mısınız',
  ]) {
    assert.equal(isMenuRequest(t), true, t);
  }
  for (const t of ['menü siparişi', 'siparişim için menü', "2'li menü sipariş için", 'sipariş için 2 menü']) {
    assert.equal(isMenuRequest(t), false, t);
  }
});

test('multi-pack names and cues', () => {
  for (const n of ["2'li Efsane Pizza", "3'lü Gurme Pizza + İçecek", '4 lü Menü', '2li Eko Pizza']) {
    assert.equal(isMultiPackName(n), true, n);
  }
  for (const n of ['Anadolu', 'Meat Five', 'Lahmacun', "Five'ın Özel"]) assert.equal(isMultiPackName(n), false, n);
  for (const t of ["2'li efsane", 'ikili pizza', 'pizza menü', '3 pizza', 'kampanyalı olan']) {
    assert.equal(hasMultiPackCue(t), true, t);
  }
  for (const t of ['Gurme  pizza', 'tek pizza istiyorum', 'anadolu pizza olsun', 'menümü göster']) {
    assert.equal(hasMultiPackCue(t), false, t);
  }
});

test('category request: the 13.11 messages', () => {
  assert.deepEqual(detectCategoryRequest('Gurme  pizza', CAT_MENU), { categories: ['Gurme Pizzalar'], single: false, addition: false });
  assert.deepEqual(detectCategoryRequest('Tek  istiyorum', CAT_MENU), { categories: [], single: true, addition: false });
  assert.deepEqual(detectCategoryRequest('Tek pizza ıstiyorum', CAT_MENU), { categories: PIZZA_CATS, single: true, addition: false });
  // the bundle option answers and greetings are not category requests
  for (const t of ['Anadolu', 'Kolay gelsin', 'Sipariş için menü alabilir miyim']) {
    assert.equal(detectCategoryRequest(t, CAT_MENU), null, t);
  }
});

test('category request: other wordings', () => {
  const cats = (t: string) => detectCategoryRequest(t, CAT_MENU)?.categories ?? null;
  assert.deepEqual(cats('pizza'), PIZZA_CATS);
  assert.deepEqual(cats('pizzalarınız neler'), PIZZA_CATS);
  assert.deepEqual(cats('efsane pizzalardan istiyorum'), ['Efsane Pizzalar']);
  assert.deepEqual(cats('tatlı var mı'), ['Tatlı']);
  assert.deepEqual(cats('içecekler'), ['İçecek']);
  assert.deepEqual(cats('makarna istiyorum'), ['Makarna']);
  // a product, two categories, a number, an address: the NLU decides
  for (const t of [
    'anadolu pizza',
    'mantarlı olsun',
    'gurme makarna',
    "2'li gurme pizza",
    '2 pizza',
    'Şile tarafına gelecek',
    'pizzada soğan olmasın',
  ]) {
    assert.equal(detectCategoryRequest(t, CAT_MENU), null, t);
  }
});

test('category family: the pizza categories belong together, others stand alone', () => {
  assert.deepEqual(categoryFamily('Efsane Pizzalar', CAT_MENU), PIZZA_CATS);
  assert.deepEqual(categoryFamily('Makarna', CAT_MENU), ['Makarna']);
});

test('listing: singles with prices first, packs briefly; "tek" lists singles only', () => {
  const gurme = renderCategoryListing(CAT_MENU, ['Gurme Pizzalar'], false)!;
  assert.match(gurme.text, /\*Gurme Pizzalar\*/);
  assert.match(gurme.text, /• Mantarlı — 450 TL\n• Dört Peynirli — 500 TL/);
  assert.match(gurme.text, /Menüler: 2'li Gurme Pizza 899 TL/);
  assert.match(gurme.text, /Hangisini istersiniz\?$/);
  assert.ok(gurme.itemIds.includes('i-mantarli') && gurme.itemIds.includes('b-gu-2'));

  const tek = renderCategoryListing(CAT_MENU, PIZZA_CATS, true)!;
  assert.match(tek.text, /\*Efsane Pizzalar:\* Özel 550 TL, Anadolu 600 TL, Cheddar 650 TL, Meat Five 700 TL/);
  assert.match(tek.text, /\*Eko Pizzalar:\* Cazip 350 TL/);
  assert.match(tek.text, /\*Gurme Pizzalar:\* Mantarlı 450 TL/);
  assert.ok(!/2'li|Menüler/.test(tek.text), tek.text);

  const efsane = renderCategoryListing(CAT_MENU, ['Efsane Pizzalar'], false)!;
  // plain packs before "+ İçecek" ones, at most three, the rest counted
  assert.match(efsane.text, /Menüler: 2'li Efsane Pizza 1099 TL, 3'lü Efsane Pizza 1599 TL, 4'lü Efsane Pizza 2099 TL ve 1 menü daha/);
});

test('option list body: no "Seçimi seçiminiz", and says where the options are', () => {
  const body = optionSelectionPrompt("2'li Efsane Pizza", 1, 'Efsane Pizza Seçimi');
  assert.ok(body.startsWith("2'li Efsane Pizza\n1. Efsane Pizza Seçimi:\n"), body);
  assert.ok(!/Seçimi seçiminiz/i.test(body));
  assert.match(body, /Seçenekler listesinden/);
  assert.match(optionSelectionPrompt("2'li Pizza Menü", 2, 'Pizza'), /\n2\. Pizza seçiminiz:\n/);
  assert.match(optionSelectionPrompt('Burger', 1, 'Sos Seçenekleri'), /\n1\. Sos Seçenekleri:\n/);
});

test('inactivity: the warning quotes the real cancel delay, in Turkish letters', () => {
  assert.equal(INACTIVITY_CANCEL_MS, INACTIVITY_CANCEL_MINUTES * 60 * 1000);
  assert.match(TEMPLATES.inactivityWarning, new RegExp(`${INACTIVITY_CANCEL_MINUTES} dakika içinde yanıt alınmazsa`));
  assert.ok(!/1 dakika/.test(TEMPLATES.inactivityWarning));
  assert.match(TEMPLATES.inactivityWarning, /Siparişiniz hâlâ devam ediyor mu\?/);
  assert.match(TEMPLATES.inactivityCancelled, /Uzun süredir yanıt alınamadığı için siparişiniz iptal edildi/);
});

// ---------------------------------------------------------------- orchestrator

const EFSANE_2LI_LINE = {
  id: 'li-2li',
  menuItemId: 'b-ef-2',
  menuItemName: "2'li Efsane Pizza",
  qty: 1,
  unitPrice: 1099,
  optionsJson: [
    { groupName: 'Efsane Pizza Seçimi (2x)', optionName: 'Anadolu', priceDelta: 0 },
    { groupName: 'Efsane Pizza Seçimi (2x)', optionName: 'Anadolu', priceDelta: 0 },
  ],
  extrasJson: null,
  notes: null,
};

function draftWith(...lines: any[]) {
  return {
    id: 'o1',
    tenantId: 't1',
    conversationId: 'c1',
    status: 'DRAFT',
    createdAt: new Date(),
    deliveryType: 'DELIVERY',
    deliveryAddress: null,
    totalPrice: lines.reduce((s, l) => s + l.unitPrice * l.qty, 0),
    notes: null,
    items: lines.map((l) => ({ ...l })),
  };
}

/** In-memory draft that the category path edits (orderItem.delete / order.delete / order.update). */
function backDraft(draft: any | null) {
  const state = { draft, deleted: false };
  fake.__handlers.order = {
    findFirst: async (a: any) => {
      if (!state.draft || state.deleted) return null;
      if (a?.where?.id && a.where.id !== state.draft.id) return null;
      const st = a?.where?.status;
      if (st && typeof st === 'object') return null;
      return state.draft;
    },
    findUnique: async () => (state.deleted ? null : state.draft),
    delete: async () => {
      state.deleted = true;
      return state.draft;
    },
    update: async (a: any) => Object.assign(state.draft, a.data),
    create: async (a: any) => ({ id: 'o-new', ...a.data, items: a.data.items?.create ?? [] }),
  };
  fake.__handlers.orderItem = {
    delete: async (a: any) => {
      state.draft.items = state.draft.items.filter((i: any) => i.id !== a.where.id);
      return null;
    },
    findFirst: async () => state.draft?.items?.[state.draft.items.length - 1] ?? null,
  };
  let lastIntent: any = null;
  fake.__handlers.orderIntent = {
    findFirst: async () => lastIntent,
    create: async (a: any) => (lastIntent = { id: 'oi1', createdAt: new Date(), ...a.data }),
  };
  return state;
}

function setupNlu(opts: { candidates?: Array<{ menuItemId: string; name: string; score: number }>; optionGroups?: Map<string, unknown> } = {}) {
  stub(menuService, 'getPublishedMenu', async () => HF_MENU);
  stub(modelRouterService, 'isEnabled', () => false);
  stub(intentAnalysisService, 'analyze', async () => null);
  stub(llmExtractorService, 'isAvailable', () => true);
  stub(menuCandidateService, 'findCandidates', async () =>
    (opts.candidates ?? []).map((c) => ({ category: 'Efsane Pizzalar', basePrice: 1099, synonymsMatched: [], ...c }))
  );
  stub(menuCandidateService, 'getOptionGroupsForItems', async () => opts.optionGroups ?? new Map());
  stub(preferencesService, 'getPreferences', async () => null);
  const extractCalls = stub(llmExtractorService, 'extractOrder', async () => ({
    items: [],
    missingFields: [],
    confidence: 0.3,
    clarificationQuestion: null,
    orderNotes: null,
  }));
  stub(claudeClientService, 'generateReply', async () => null);
  stub(trainingCaptureService, 'capture', () => undefined);
  return { extractCalls };
}

test('orchestrator: "Gurme  pizza" lists the Gurme pizzas — no model call, no bundle, nothing in the cart', async () => {
  const { extractCalls } = setupNlu();
  backDraft(null);
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'Gurme  pizza');
  assert.equal(extractCalls.length, 0);
  assert.ok(!r.pendingOptionSelection && !r.draftOrderId, JSON.stringify(r));
  assert.equal(r.weakClarification, false);
  assert.match(r.clarificationQuestion!, /Mantarlı — 450 TL/);
  assert.ok(!/Efsane/.test(r.clarificationQuestion!), r.clarificationQuestion);
  assert.equal(writes('order', 'create').length, 0);
  // the listed products are the context of the next turn ("Mantarlı")
  const intent = writes('orderIntent', 'create')[0].args.data.extractedJson;
  assert.ok(intent._candidateIds.includes('i-mantarli'));
});

for (const text of ['Tek  istiyorum', 'Tek pizza ıstiyorum']) {
  test(`orchestrator: "${text}" with a 2'li in the cart takes the 2'li out and lists the single pizzas`, async () => {
    const { extractCalls } = setupNlu();
    const state = backDraft(draftWith(EFSANE_2LI_LINE));
    const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', text);
    assert.equal(extractCalls.length, 0);
    assert.equal(state.draft.items.length, 0);
    assert.equal(state.deleted, true);
    assert.equal(r.categoryListing?.cartChanged, true);
    assert.equal(r.draftOrderId, undefined);
    const q = r.clarificationQuestion!;
    assert.match(q, /^Tamam, \*2'li Efsane Pizza\* sepetten çıkarıldı\./);
    assert.match(q, /Anadolu 600 TL/);
    assert.match(q, /Margherita 400 TL/);
    assert.match(q, /Mantarlı 450 TL/);
    assert.ok(!/tekli pizza yok|Menüler/i.test(q), q);
  });
}

test('orchestrator: "tek" keeps the other cart lines and the draft', async () => {
  setupNlu();
  const pepsi = { id: 'li-pepsi', menuItemId: 'i-pepsi', menuItemName: 'Pepsi', qty: 2, unitPrice: 60, optionsJson: null, extrasJson: null, notes: null };
  const state = backDraft(draftWith(EFSANE_2LI_LINE, pepsi));
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'tekli olsun');
  assert.deepEqual(state.draft.items.map((i: any) => i.menuItemName), ['Pepsi']);
  assert.equal(state.deleted, false);
  assert.equal(Number(state.draft.totalPrice), 120);
  assert.equal(r.draftOrderId, 'o1');
});

test('review: "bir de tek pizza istiyorum" / "tek pizza da olsun" add, never take the configured 2\'li out', async () => {
  for (const text of ['bir de tek pizza istiyorum', 'tek pizza da olsun', 'bir tek pizza daha istiyorum']) {
    setupNlu();
    const state = backDraft(draftWith(EFSANE_2LI_LINE));
    const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', text);
    assert.equal(state.draft.items.length, 1, text);
    assert.notEqual(r.categoryListing?.cartChanged, true, text);
    while (restores.length) restores.pop()!();
    fake.__reset();
  }
});

test('review: "tek olsun" on a ×2 pack line is left to the NLU (fewer, not single)', async () => {
  const { extractCalls } = setupNlu({ candidates: [{ menuItemId: 'b-ef-2', name: "2'li Efsane Pizza", score: 0.2 }] });
  const state = backDraft(draftWith({ ...EFSANE_2LI_LINE, qty: 2 }));
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'tek olsun');
  assert.equal(state.draft.items.length, 1);
  assert.equal(r.categoryListing, undefined);
  assert.equal(extractCalls.length, 1);
});

test('review: generic words that fold onto a category stay with the NLU', () => {
  const menu: CategoryMenu[] = [
    ...CAT_MENU,
    { name: 'Dürümler', items: [{ id: 'd1', name: 'Tavuk Dürüm', price: 200, isActive: true }, { id: 'd2', name: 'Et Dürüm', price: 250, isActive: true }] },
    { name: 'Yan Ürünler', items: [{ id: 'y1', name: 'Patates', price: 80, isActive: true }, { id: 'y2', name: 'Soğan Halkası', price: 90, isActive: true }] },
    { name: 'Ana Yemekler', items: [{ id: 'a1', name: 'Köfte', price: 300, isActive: true }, { id: 'a2', name: 'Tavuk Şiş', price: 280, isActive: true }] },
  ];
  for (const t of ['durum ne', 'durum nedir', 'dürüm', 'hangi ürünler var', 'ürünler', 'ana']) {
    assert.equal(detectCategoryRequest(t, menu), null, t);
  }
});

test('review: the answer to the model\'s own question ("tavuk olsun") goes to the NLU', async () => {
  const { extractCalls } = setupNlu({ candidates: [{ menuItemId: 'i-mantarli', name: 'Mantarlı', score: 0.3 }] });
  backDraft(null);
  fake.__handlers.orderIntent.findFirst = async () => ({
    createdAt: new Date(),
    extractedJson: { clarificationQuestion: 'Gurme mi Efsane mi?' },
  });
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'gurme pizza olsun');
  assert.equal(r.categoryListing, undefined);
  assert.equal(extractCalls.length, 1);
});

test('orchestrator: past review (allowCartChange=false) a "tek" request lists but never empties the cart', async () => {
  setupNlu();
  const state = backDraft(draftWith(EFSANE_2LI_LINE));
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'tek pizza istiyorum', { allowCartChange: false });
  assert.equal(state.draft.items.length, 1);
  assert.equal(r.categoryListing?.cartChanged, false);
  assert.match(r.clarificationQuestion!, /Anadolu 600 TL/);
});

test('orchestrator: "pizza" with a complete 2\'li in the cart lists, never removes', async () => {
  setupNlu();
  const state = backDraft(draftWith(EFSANE_2LI_LINE));
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'pizza');
  assert.equal(state.draft.items.length, 1);
  assert.equal(r.categoryListing?.cartChanged, false);
});

const EF2_GROUPS = new Map([
  [
    'b-ef-2',
    [
      {
        id: 'g-ef',
        name: 'Efsane Pizza Seçimi (2x)',
        type: 'MULTI',
        required: true,
        minSelect: 2,
        options: [{ id: 'o-an', name: 'Anadolu', priceDelta: 0, isDefault: false }],
      },
    ],
  ],
]);

test('orchestrator: a bundle the customer did not ask for is never force-added', async () => {
  setupNlu({ candidates: [{ menuItemId: 'b-ef-2', name: "2'li Efsane Pizza", score: 0.85 }], optionGroups: EF2_GROUPS });
  backDraft(null);
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'efsane pizza ile kola');
  assert.ok(!r.pendingOptionSelection, JSON.stringify(r));
  assert.equal(writes('order', 'create').length, 0);
});

test('keep: "2\'li efsane pizza" still starts the bundle', async () => {
  setupNlu({ candidates: [{ menuItemId: 'b-ef-2', name: "2'li Efsane Pizza", score: 0.85 }], optionGroups: EF2_GROUPS });
  backDraft(null);
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', "2'li efsane pizza");
  assert.equal(r.pendingOptionSelection?.itemName, "2'li Efsane Pizza");
  assert.equal(r.pendingOptionSelection?.groupName, 'Efsane Pizza Seçimi');
});

test('orchestrator: a category with one product ("makarna") is left to the NLU', async () => {
  const { extractCalls } = setupNlu({ candidates: [{ menuItemId: 'i-makarna', name: 'Kremalı Mantarlı Makarna', score: 0.6 }] });
  backDraft(null);
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'makarna istiyorum');
  assert.equal(extractCalls.length, 1);
  assert.equal(r.categoryListing, undefined);
});

test('orchestrator: no published menu → the category path steps aside', async () => {
  const { extractCalls } = setupNlu({ candidates: [{ menuItemId: 'i-mantarli', name: 'Mantarlı', score: 0.3 }] });
  stub(menuService, 'getPublishedMenu', async () => null);
  backDraft(null);
  await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'Gurme pizza');
  assert.equal(extractCalls.length, 1);
});

// ---------------------------------------------------------------- candidate ranking (real scorer)

/**
 * The 21.09 structure in full: 2'li / 3'lü / 4'lü × (plain, + İçecek, + Tatlı,
 * + İçecek + Tatlı) = 12 packs per pizza group, 36 in all, in the group's
 * category. Synonyms as the OtOrder sync writes them: every name lowercased,
 * packs with weight 2.
 */
const RANK_CATEGORIES = HF_MENU.categories.map((c) => {
  const group = /^(Efsane|Eko|Gurme) Pizzalar$/.exec(c.name)?.[1];
  if (!group) return c;
  const packs = ["2'li", "3'lü", "4'lü"].flatMap((n, ni) =>
    ['', ' + İçecek', ' + Tatlı', ' + İçecek + Tatlı'].map((v, vi) =>
      item(`p-${group}-${ni}-${vi}`, `${n} ${group} Pizza${v}`, 1000 + ni * 500 + vi * 100)
    )
  );
  return { ...c, items: [...c.items.filter((i) => !isMultiPackName(i.name)), ...packs] };
});
const HF_MENU_WITH_SYNONYMS: CanonicalMenuExport = {
  ...HF_MENU,
  categories: RANK_CATEGORIES,
  synonyms: RANK_CATEGORIES.flatMap((c) =>
    c.items.map((i) => ({
      phrase: i.name.toLocaleLowerCase('tr'),
      mapsTo: { type: 'item' as const, id: i.id, name: i.name },
      weight: isMultiPackName(i.name) ? 2 : 1,
    }))
  ),
};

function realCandidates() {
  stub(cacheService, 'getPublishedMenu', async () => HF_MENU_WITH_SYNONYMS);
  stub(embeddingService, 'isAvailable', () => false);
}

test('ranking: "anadolu pizza" puts the single Anadolu first, not a 2\'li bundle', async () => {
  realCandidates();
  const c = await menuCandidateService.findCandidates('t1', 'anadolu pizza');
  assert.equal(c[0].name, 'Anadolu', JSON.stringify(c.map((x) => [x.name, x.score.toFixed(2)])));
});

test('ranking: a pizza message keeps the single pizzas in the candidate list', async () => {
  realCandidates();
  const names = (await menuCandidateService.findCandidates('t1', 'efsane pizza ile kola')).map((x) => x.name);
  for (const n of ['Özel', 'Anadolu', 'Cheddar', 'Meat Five']) assert.ok(names.includes(n), `${n}: ${names.join(', ')}`);
});

test('ranking: "2\'li efsane pizza" still ranks the 2\'li bundle first', async () => {
  realCandidates();
  const c = await menuCandidateService.findCandidates('t1', "2'li efsane pizza");
  assert.equal(c[0].name, "2'li Efsane Pizza", JSON.stringify(c.map((x) => [x.name, x.score.toFixed(2)])));
});

// ---------------------------------------------------------------- flow

type Sent = { method: string; body: string };

function setupFlow(phase: string, draft: any, conv: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  const c: Record<string, any> = {
    id: 'c1',
    tenantId: 't1',
    phase,
    status: 'OPEN',
    customerPhone: '905551112233',
    kvkkConsentAt: new Date(),
    activeOrderId: draft ? draft.id : null,
    flowSubState: null,
    flowMetadata: null,
    ...conv,
  };
  stub(inboxService, 'getConversationRaw', async () => c);
  stub(inboxService, 'updateConversationPhase', async (_t: string, _c: string, p: string, orderId?: string | null) => {
    c.phase = p;
    if (orderId !== undefined) c.activeOrderId = orderId;
  });
  stub(inboxService, 'getConversationGeoCheck', async () => null);
  stub(billingService, 'isSubscriptionActive', async () => ({ active: true }));
  stub(storeService, 'areAllStoresClosed', async () => false);
  stub(orderService, 'findActiveOrderForConversation', async () => null);
  stub(savedAddressService, 'getByCustomerPhone', async () => []);
  for (const m of ['sendText', 'sendInteractiveButtons', 'sendListMessage', 'sendLocationRequest']) {
    stub(whatsappService, m, async (_t: string, _c: string, body: string) => {
      sent.push({ method: m, body });
    });
  }
  const state = backDraft(draft);
  fake.__handlers.conversationLock = { findUnique: async () => null };
  fake.__handlers.conversationAssignment = { findUnique: async () => null };
  fake.__handlers.tenant = { findUnique: async () => null };
  fake.__handlers.conversation = {
    update: async (a: any) => Object.assign(c, a.data),
    updateMany: async (a: any) => {
      Object.assign(c, a.data);
      return { count: 1 };
    },
    findUnique: async () => ({ flowMetadata: c.flowMetadata }),
  };
  return { sent, conv: c, state };
}

let seq = 0;
function send(text: string, payload: Partial<WhatsAppWebhookPayload> = {}) {
  const message = { id: `m${++seq}`, kind: 'TEXT', text, direction: 'IN' } as unknown as MessageDto;
  return conversationFlowService.handleIncomingMessage('t1', 'c1', message, payload as WhatsAppWebhookPayload);
}
const all = (s: Sent[]) => s.map((m) => m.body).join('\n---\n');

test('flow ORDER_REVIEW: "Tek  istiyorum" → the 2\'li is taken out, single pizzas listed, no stale cart, collecting', async () => {
  setupNlu();
  const f = setupFlow('ORDER_REVIEW', draftWith(EFSANE_2LI_LINE));
  await send('Tek  istiyorum');
  const text = all(f.sent);
  assert.match(text, /sepetten çıkarıldı/);
  assert.match(text, /Anadolu 600 TL/);
  assert.ok(!/Siparisiniz:|tekli pizza yok|seçiminiz/i.test(text), text);
  assert.equal(f.sent.filter((m) => m.method === 'sendInteractiveButtons').length, 0);
  assert.equal(f.conv.phase, 'ORDER_COLLECTING');
});

test('flow OPTION_SELECTION: "Tek pizza ıstiyorum" while the 2\'li list is open leaves the list, no "anlayamadım" loop', async () => {
  setupNlu();
  const open = { ...EFSANE_2LI_LINE, optionsJson: [] };
  const f = setupFlow('ORDER_COLLECTING', draftWith(open), { flowSubState: 'OPTION_SELECTION' });
  await send('Tek pizza ıstiyorum');
  const text = all(f.sent);
  assert.ok(!/Seçiminizi anlayamadım/.test(text), text);
  assert.match(text, /sepetten çıkarıldı/);
  assert.match(text, /Mantarlı 450 TL/);
  assert.equal(f.sent.filter((m) => m.method === 'sendListMessage').length, 0);
  assert.equal(f.conv.flowSubState, null);
  assert.equal(f.state.deleted, true);
});

test('flow OPTION_SELECTION: "Gurme pizza" while choosing a 2\'li Efsane switches to the Gurme list', async () => {
  setupNlu();
  const open = { ...EFSANE_2LI_LINE, optionsJson: [] };
  const f = setupFlow('ORDER_COLLECTING', draftWith(open), { flowSubState: 'OPTION_SELECTION' });
  await send('Gurme pizza');
  const text = all(f.sent);
  assert.match(text, /\*Gurme Pizzalar\*/);
  assert.equal(f.state.deleted, true);
  assert.equal(f.conv.flowSubState, null);
});

test('flow OPTION_SELECTION: "tatlı var mı" lists desserts and keeps the open 2\'li list', async () => {
  setupNlu();
  const open = { ...EFSANE_2LI_LINE, optionsJson: [] };
  const f = setupFlow('ORDER_COLLECTING', draftWith(open), { flowSubState: 'OPTION_SELECTION' });
  fake.__handlers.menuItem = {
    findUnique: async () => ({
      id: 'b-ef-2',
      name: "2'li Efsane Pizza",
      optionGroups: [
        {
          group: {
            name: 'Efsane Pizza Seçimi (2x)',
            required: true,
            minSelect: 2,
            maxSelect: 2,
            options: [{ name: 'Anadolu', priceDelta: 0 }],
          },
        },
      ],
    }),
  };
  await send('tatlı var mı');
  const text = all(f.sent);
  assert.match(text, /Choco Five Yarım — 200 TL/);
  // the open list comes back after the answer
  assert.equal(f.sent[f.sent.length - 1].method, 'sendListMessage');
  assert.equal(f.state.deleted, false);
  assert.equal(f.state.draft.items.length, 1);
  assert.equal(f.conv.flowSubState, 'OPTION_SELECTION');
  assert.ok(!/Seçiminizi anlayamadım/.test(text), text);
});

// ---------------------------------------------------------------- 28.11 panel test findings

test('quantity cue: digits, number words, birer / ikişer / ikisinden, tane, adet — not the article "bir"', () => {
  for (const t of ['2 karışık', "2'li eko", '3x kola', 'iki ayran', 'ikişer tane', 'ikisinden de', 'birer tane', 'üç adet', 'yarım porsiyon', 'on tane', 'duble']) {
    assert.equal(hasQuantityCue(t), true, t);
  }
  for (const t of ['Karışık', 'bir karışık', 'bir de kola', 'karışık olsun', 'Gurme pizza', 'tek istiyorum']) {
    assert.equal(hasQuantityCue(t), false, t);
  }
});

test('clamp: "Karışık" with no number anywhere → one Karışık, a repeated add is dropped', () => {
  const items = [
    { menuItemId: 'i-k', qty: 2, action: 'add', optionSelections: [] },
    { menuItemId: 'i-k', qty: 1, action: 'add', optionSelections: [] },
    { menuItemId: 'i-p', qty: 3, action: 'keep', optionSelections: [] },
    { menuItemId: 'i-x', qty: 2, action: 'remove', optionSelections: [] },
  ];
  assert.equal(clampUncuedQuantities(items, 'Karışık', 'iptal'), 2);
  assert.deepEqual(items.map((i) => [i.menuItemId, i.qty, i.action]), [['i-k', 1, 'add'], ['i-p', 3, 'keep'], ['i-x', 2, 'remove']]);
});

test('clamp: a number in this message or in the previous one is kept ("2 döner" → "tavuk olsun")', () => {
  const a = [{ menuItemId: 'i-k', qty: 2, action: 'add' }];
  assert.equal(clampUncuedQuantities(a, '2 karışık', null), 0);
  assert.equal(a[0].qty, 2);
  const b = [{ menuItemId: 'i-td', qty: 2, action: 'add' }];
  assert.equal(clampUncuedQuantities(b, 'tavuk olsun', '2 döner istiyorum'), 0);
  assert.equal(b[0].qty, 2);
  // different options are different lines, not a repeat
  const c = [
    { menuItemId: 'i-k', qty: 1, action: 'add', optionSelections: [{ o: 'büyük' }] },
    { menuItemId: 'i-k', qty: 1, action: 'add', optionSelections: [{ o: 'küçük' }] },
  ];
  assert.equal(clampUncuedQuantities(c, 'karışık büyük ve küçük', null), 0);
  assert.equal(c.length, 2);
});

const PACKS = [
  { menuItemId: 'b-ef-2', name: "2'li Efsane Pizza" },
  { menuItemId: 'b-ef-2i', name: "2'li Efsane Pizza + İçecek" },
  { menuItemId: 'b-ef-3', name: "3'lü Efsane Pizza" },
  { menuItemId: 'b-eko-2', name: "2'li Eko Pizza" },
  { menuItemId: 'b-eko-2i', name: "2'li Eko Pizza + İçecek" },
  { menuItemId: 'b-eko-3', name: "3'lü Eko Pizza" },
  { menuItemId: 'i-margherita', name: 'Margherita' },
];
const pack = (id: string) => PACKS.find((p) => p.menuItemId === id)!;

test('pack: "bir de 2li eko pizza" with 2\'li Efsane chosen → 2\'li Eko (same number, plain)', () => {
  assert.equal(betterMultiPack(pack('b-ef-2'), PACKS, 'bir de 2li eko pizza')?.menuItemId, 'b-eko-2');
  assert.equal(betterMultiPack(pack('b-ef-2i'), PACKS, "2'li eko pizza içecekli")?.menuItemId, 'b-eko-2i');
});

test('pack: the model\'s choice stays when the text does not name another kind, or on a tie', () => {
  assert.equal(betterMultiPack(pack('b-ef-2'), PACKS, "2'li efsane pizza"), null);
  assert.equal(betterMultiPack(pack('b-ef-2'), PACKS, '2li pizza'), null);
  assert.equal(betterMultiPack(pack('b-eko-2i'), PACKS, '2li eko pizza'), null);
  // never another number, never a single product
  assert.equal(betterMultiPack(pack('b-ef-3'), PACKS.filter((p) => p.menuItemId !== 'b-eko-3'), '3lü eko pizza'), null);
  assert.equal(betterMultiPack(pack('i-margherita'), PACKS, 'eko margherita'), null);
});

const EKO2_GROUPS = new Map([
  ...EF2_GROUPS,
  [
    'b-eko-2',
    [
      {
        id: 'g-eko',
        name: 'Eko Pizza Seçimi (2x)',
        type: 'MULTI',
        required: true,
        minSelect: 2,
        options: [{ id: 'o-ma', name: 'Margherita', priceDelta: 0, isDefault: false }],
      },
    ],
  ],
]);

test('orchestrator: the model picks 2\'li Efsane for "bir de 2li eko pizza" → 2\'li Eko starts', async () => {
  setupNlu({
    candidates: [
      { menuItemId: 'b-ef-2', name: "2'li Efsane Pizza", score: 0.8 },
      { menuItemId: 'b-eko-2', name: "2'li Eko Pizza", score: 0.8 },
    ],
    optionGroups: EKO2_GROUPS,
  });
  stub(llmExtractorService, 'extractOrder', async () => ({
    items: [{ menuItemId: 'b-ef-2', qty: 1, action: 'add', optionSelections: [], extras: [], notes: '', itemConfidence: 0.9 }],
    missingFields: [],
    confidence: 0.9,
    clarificationQuestion: null,
    orderNotes: null,
  }));
  backDraft(null);
  const r = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'bir de 2li eko pizza');
  assert.equal(r.pendingOptionSelection?.itemName, "2'li Eko Pizza", JSON.stringify(r));
  assert.equal(r.pendingOptionSelection?.groupName, 'Eko Pizza Seçimi');
});

test('orchestrator: "Margherita" after "iptal" with qty 2 from the model → 1 in the cart', async () => {
  setupNlu({ candidates: [{ menuItemId: 'i-margherita', name: 'Margherita', score: 0.9 }] });
  stub(llmExtractorService, 'extractOrder', async () => ({
    items: [{ menuItemId: 'i-margherita', qty: 2, action: 'add', optionSelections: [], extras: [], notes: '', itemConfidence: 0.9 }],
    missingFields: [],
    confidence: 0.9,
    clarificationQuestion: null,
    orderNotes: null,
  }));
  backDraft(null);
  fake.__handlers.message = {
    findMany: async () => [
      { direction: 'IN', text: 'Margherita' },
      { direction: 'OUT', text: 'Sipariş iptal edildi.' },
      { direction: 'IN', text: 'iptal' },
      { direction: 'OUT', text: "2'li Eko Pizza\n1. Eko Pizza Seçimi:" },
      { direction: 'IN', text: '2li eko pizza' },
    ],
  };
  await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'Margherita');
  const created = writes('order', 'create')[0]?.args.data.items.create;
  assert.deepEqual(created?.map((i: any) => [i.menuItemName, i.qty]), [['Margherita', 1]]);
});

test('orchestrator: "2 margherita" keeps the 2', async () => {
  setupNlu({ candidates: [{ menuItemId: 'i-margherita', name: 'Margherita', score: 0.9 }] });
  stub(llmExtractorService, 'extractOrder', async () => ({
    items: [{ menuItemId: 'i-margherita', qty: 2, action: 'add', optionSelections: [], extras: [], notes: '', itemConfidence: 0.9 }],
    missingFields: [],
    confidence: 0.9,
    clarificationQuestion: null,
    orderNotes: null,
  }));
  backDraft(null);
  await nluOrchestratorService.processMessage('t1', 'c1', 'm1', '2 margherita');
  const created = writes('order', 'create')[0]?.args.data.items.create;
  assert.deepEqual(created?.map((i: any) => [i.menuItemName, i.qty]), [['Margherita', 2]]);
});

for (const text of ['baştan', 'iptal']) {
  test(`flow: "${text}" while a 2'li option step is open leaves no option step behind`, async () => {
    setupNlu();
    const open = { ...EFSANE_2LI_LINE, optionsJson: [] };
    const f = setupFlow('ORDER_COLLECTING', draftWith(open), { flowSubState: 'OPTION_SELECTION', flowMetadata: { x: 1 } });
    await send(text);
    assert.equal(f.conv.phase, 'IDLE');
    assert.equal(f.conv.flowSubState, null);
    assert.equal(f.conv.flowMetadata, null);
  });
}

test('flow: "iptal" in review keeps an open survey question (not about the order)', async () => {
  setupNlu();
  const f = setupFlow('ORDER_REVIEW', draftWith(EFSANE_2LI_LINE), { flowSubState: 'SURVEY_RATING' });
  await send('iptal');
  assert.equal(f.conv.phase, 'IDLE');
  assert.equal(f.conv.flowSubState, 'SURVEY_RATING');
});

test('panel Chatbot Test reset clears the option step', async () => {
  fake.__handlers.conversation = { findFirst: async () => ({ id: 'c-bot' }) };
  await chatbotService.clearChatHistory('t1', 'u1');
  const data = writes('conversation', 'update')[0].args.data;
  assert.equal(data.phase, 'IDLE');
  assert.equal(data.flowSubState, null);
  assert.equal(data.flowMetadata, null);
});
