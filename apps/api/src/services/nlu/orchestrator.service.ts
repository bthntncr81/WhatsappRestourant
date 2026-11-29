import prisma from '../../db/prisma';
import { menuCandidateService } from './menu-candidate.service';
import {
  llmExtractorService,
  buildCandidatesPrompt,
  buildExistingOrderContext as buildExistingOrderPromptSection,
} from './llm-extractor.service';
import { preferencesService } from './preferences.service';
import {
  intentAnalysisService,
  detectNegativeConstraint,
  deriveSpecialRequest,
  exclusionNamesProduct,
  IntentAnalysis,
  SpecialRequest,
} from './intent-analysis.service';
import { stripTypedAddressNote, TEMPLATES } from '../message-templates';
import { HaikuUnavailableError } from '../ai/haiku-gateway.service';
import {
  classifyAddressText,
  foldTr,
  hasAddSignal,
  hasItemRemoveSignal,
} from './flow-text-signals';
import {
  CategoryMenu,
  categoryFamily,
  detectCategoryRequest,
  hasMultiPackCue,
  isMultiPackName,
  renderCategoryListing,
} from './category-request';
import { menuService } from '../menu.service';
import {
  DISH_TYPE_WORDS,
  REPLACE_ADD_RE,
  SOFT_REPLACE_RE,
  STRONG_REPLACE_RE,
  inheritReplacedQuantity,
  planReplacement,
  sameCategoryFamily,
  spokenNumbers,
  verifyCartChange,
  GroundingReason,
} from './cart-grounding';
import { parseOptionPicks } from './option-answer';
import { modelRouterService, RouteDecision } from '../ai/model-router.service';
import { claudeClientService } from '../ai/claude-client.service';
import { customerLanguageService } from '../customer-language.service';
import { trainingCaptureService } from '../ai/training-capture.service';
import { createLogger } from '../../logger';
import {
  OrderIntentDto,
  ExtractedOrderData,
  LlmExtractionResponse,
  LlmExtractedItem,
  MenuCandidateDto,
} from '@whatres/shared';
import crypto from 'crypto';

const logger = createLogger();

export function computeEffectivePrice(
  basePrice: number,
  item: { discountType: string | null; discountValue: unknown; discountStartAt: Date | null; discountEndAt: Date | null },
): number {
  if (!item.discountType || !item.discountValue) return basePrice;
  const val = Number(item.discountValue);
  if (val <= 0) return basePrice;
  const now = new Date();
  if (item.discountStartAt && now < item.discountStartAt) return basePrice;
  if (item.discountEndAt && now > item.discountEndAt) return basePrice;
  if (item.discountType === 'PERCENTAGE') return Math.max(0, basePrice * (1 - val / 100));
  if (item.discountType === 'FIXED_AMOUNT') return Math.max(0, basePrice - val);
  return basePrice;
}

// Confidence threshold for auto-confirmation
const CONFIDENCE_THRESHOLD = 0.7;

// Hard cap for merged item/order notes (defensive: keeps a looping model from
// producing a kitchen ticket nobody can read)
const MAX_NOTES_LENGTH = 240;

// Only candidates that matched the CURRENT text this strongly may be
// force-added. Candidates injected from the previous intent or the cart
// (score 0.2) are context, not intent.
const DIRECT_MATCH_SCORE = 0.5;

// A fresh candidate at/above this score is real product evidence in the message
// (the category boost alone gives 0.3).
const FRESH_EVIDENCE_SCORE = 0.3;

// Staff-visible marker on item/order notes. No commas: mergeNotes splits on ','.
export const SPECIAL_REQUEST_PREFIX = 'Ozel istek: ';

// A special request we could not place yet is kept this long for the follow-up answer.
const PENDING_SPECIAL_REQUEST_TTL_MS = 30 * 60 * 1000;

interface PendingSpecialRequest extends SpecialRequest {
  sourceMessageId: string;
  createdAt: string;
  /** 'menu' → ask which product; 'draft' → ask which cart line */
  scope: 'menu' | 'draft';
  /** The products we asked about; the request only lands on one of these */
  menuItemIds?: string[];
  names?: string[];
  /** Our question, repeated while the request is still open */
  question?: string;
}

// Type for option groups map
type OptionGroupsMap = Map<
  string,
  Array<{
    id: string;
    name: string;
    type: 'SINGLE' | 'MULTI';
    required: boolean;
    options: Array<{
      id: string;
      name: string;
      priceDelta: number;
      isDefault: boolean;
    }>;
  }>
>;

export interface OptionSelectionRequest {
  itemName: string;
  groupName: string;
  stepNumber: number;
  options: Array<{ id: string; name: string; priceDelta: number }>;
}

export interface OrchestrationResult {
  success: boolean;
  draftOrderId?: string;
  clarificationQuestion?: string;
  /** Structured option selection for interactive list message */
  pendingOptionSelection?: OptionSelectionRequest;
  itemsExtracted?: boolean;
  confidence?: number;
  orderIntent?: OrderIntentDto;
  confirmationMessage?: string;
  needsAgentHandoff?: boolean;
  /**
   * True when `clarificationQuestion` is only a generic "I did not understand"
   * placeholder (not a real, useful question from the model). The flow layer
   * prefers the conversational answer layer over these — they are the source
   * of the "Siparisinizi tam anlayamadim" spam.
   */
  weakClarification?: boolean;
  /** The special request ("Sadece mozerella, sade") that was written onto the order, if any */
  specialRequestNote?: string;
  /** A category listing answered the message (no model call); true when a multi-pack was taken out of the cart for it */
  categoryListing?: { cartChanged: boolean };
  error?: string;
}

/**
 * Local, LLM-free detector for informational questions ("kac para", "icinde ne
 * var", "ikisi arasinda fark ne"). Used to keep the bundle force-add fallback
 * from silently dropping a product into the cart when the customer only asked
 * a question.
 */
export function isInformationalQuestion(text: string): boolean {
  // Fold Turkish letters to ASCII so "kaç para" / "içinde ne var" match the
  // ASCII phrase lists below.
  const t = text
    .toLocaleLowerCase('tr')
    .replace(/̇/g, '')
    .replace(/ı/g, 'i')
    .replace(/ç/g, 'c')
    .replace(/ğ/g, 'g')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u');

  // An explicit add/order request always wins over the question heuristic.
  const orderIntentPhrases = [
    'ekle', 'istiyorum', 'olsun', 'alayim', 'alalim', 'siparis ver',
    'getir', 'gonder', 'yollayin', 'lutfen bir', 'bir tane',
    // English order wording ("can I get …?" is an order, not a question)
    'i want', 'i would like', "i'd like", 'id like', "i'll take", 'ill take', 'can i get', 'can i have',
    'could i get', 'give me', 'add ', 'i will take', 'we want', "we'll take", 'order ',
  ];
  if (orderIntentPhrases.some((p) => t.includes(p))) return false;

  const questionPhrases = [
    'kac para', 'kac tl', 'kac lira', 'ne kadar', 'kaca', 'fiyat',
    'icinde ne', 'icinde var', 'neler var', 'ne var',
    'fark ne', 'farki ne', 'hangisi', 'daha iyi', 'onerir', 'oneri',
    'acili mi', 'vejetaryen', 'vejeteryan', 'glutensiz', 'helal',
    'ne kadar surer', 'ne zaman gelir', 'kac dakika',
    'yapiyor musunuz', 'var mi', 'olur mu', 'mumkun mu',
    'pahali', 'ucuz', 'tuzlu',
    // complaints / confusion are not orders either ("Size cok yakin nasil yani",
    // "Yanlis oldu" each force-added a bundle in production)
    'nasil', 'neden', 'niye', 'yanlis', 'anlamadim',
    // English questions / complaints ("how much is the 4'lü Efsane?", "my pizza arrived cold")
    'how much', 'what is', "what's", 'whats', 'is it', 'is there', 'do you have', 'does it', 'how long',
    'which one', 'what do you', 'arrived cold', 'was cold', 'arrived late', 'was late', 'too late', 'complain', 'refund', 'wrong order',
    // "4 eko pizza deal price?", "price difference versus 4 individual pastas",
    // "ok what about just a water and a juice?" (28.11 sınıflama D)
    'price', 'cost', 'difference', 'cheaper', 'what about',
  ];
  return questionPhrases.some((p) => t.includes(p));
}

/**
 * Does a QUESTION also carry an order quantity ("2 pepperoni kaç para, 2 tane
 * yapın", "two margherita please, is it spicy?")? Not a quantity: a pack size
 * ("4'lü", "4 eko pizza deal"), a duration / price / head count, a number in a
 * comparison ("price difference versus 4 individual pastas"), and the English
 * article "a / an" without an order word ("what about just a water and a juice?").
 */
export function questionHasOrderQuantity(userText: string): boolean {
  let t = foldTr(userText)
    .replace(/\d\s*'?\s*(li|lu)\b/g, ' ')
    .replace(/\d+\s*(hour|hours|min|mins|minutes|dakika|dk|saat|tl|lira|people|person|persons|kisi\w*)\b/g, ' ')
    .replace(/\b(bir|iki|uc|dort|bes|alti|one|two|three|four|five|six)\s+(kisi\w*|people|person|persons)\b/g, ' ');
  // "4 eko pizza deal": the number is the size of the pack
  t = t.replace(/\b\d+\s+(?:[a-z]+\s+){0,3}?(deals?|packages?|packs?|combos?|menus?|menu\w*|set|paket\w*|kampanya\w*)\b/g, ' $1');
  if (/\b(difference|versus|vs|compared?|cheaper|individual\w*|fark\w*|tek tek|ayri ayri)\b/.test(t)) {
    t = t.replace(/\d+/g, ' ').replace(/\b(bir|iki|uc|dort|bes|one|two|three|four|five)\b/g, ' ');
  }
  if (/\d/.test(t) || /\b(bir|iki|uc|dort|bes|one|two|three|four|five)\b/.test(t)) return true;
  return /\b(a|an)\b/.test(t) && /\b(please|pls|i'?ll|i will|i want|i'?d like|get|take|give|add|order)\b/.test(t);
}

/**
 * The customer asked for a pack: "2'li / 3 lü", "ikili", "menü", "deal",
 * "combo", "package", "set", "kampanya" ("paket servis" is delivery, not a
 * pack). Without one a number is a quantity: "2 pieces of sandwich half",
 * "makarna 3 olsun" (28.11 sınıflama E).
 */
export function hasPackMarker(raw: string): boolean {
  const t = ` ${foldTr(raw).replace(/[^\p{L}\p{N}']+/gu, ' ')} `;
  if (/\d\s*'?\s*(li|lu)\b/.test(t)) return true;
  if (/\s(ikili|uclu|dortlu|besli)\w*\s/.test(t)) return true;
  if (/\s(deals?|packages?|packs?|combos?|kombo\w*|set|sets|kampanya\w*|campaign\w*|bundle\w*)\s/.test(t)) return true;
  if (/\smenu(?!m\b|lu\b|suz\b)\w*\s/.test(t)) return true;
  return /\s(paket|paketi|paketten|pakette|paketler\w*)\s(?!servis)/.test(t);
}

/**
 * TR-235: a price-question series ("2li makarna menü kaç para", "3 lü makarna
 * kaç para") followed by a bare pack name ("4 lü makarna") is the next price
 * question, not an order. Only for a short message that names a pack size and
 * has no order / acceptance word, right after a price question about a pack.
 */
export function isEllipticPackPriceQuestion(
  userText: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
): boolean {
  const t = foldTr(userText);
  const ws = t.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  if (ws.length === 0 || ws.length > 5) return false;
  if (!/\d\s*'?\s*(li|lu)\b/.test(t) && !/\b(ikili|uclu|dortlu)\b/.test(t)) return false;
  if (/\b(tamam|ok|okay|evet|yes|olsun|olur|istiyorum|isterim|alayim|alalim|ekle\w*|ver\w*|getir\w*|please|pls|lutfen|then|zaman|want|give|take|order)\b/.test(t)) return false;
  // the customer's previous message (the current one may already be in the history)
  const users = history.filter((h) => h.role === 'user').map((h) => h.content);
  if (users.length > 0 && foldTr(users[users.length - 1]).trim() === t.trim()) users.pop();
  const prev = users[users.length - 1];
  if (!prev) return false;
  const pf = foldTr(prev);
  return isInformationalQuestion(prev) && /(kac para|kac tl|ne kadar|fiyat|how much|price)/.test(pf) && (/\d\s*'?\s*(li|lu)\b/.test(pf) || hasPackMarker(prev));
}

// Moved to cart-grounding.ts (unchanged); re-exported for the existing callers and specs.
export { planReplacement, inheritReplacedQuantity };

/**
 * Names chosen right after we priced or listed ONE pack ("3lü eko pizza tatlılı
 * kaç para" → "cazip pizza"; "the 2'li Gurme + İçecek is 1099 TL" → "give me 1
 * then. pepperoni") are that pack's choices, not single products (28.11
 * sınıflama D: TR-382, TR-395, TR-431, EN-235). `recentAssistant` are our
 * messages since the customer's message two turns ago; `packs` the multi-packs
 * of the menu with their required groups.
 */
export function pickPendingPack(opts: {
  userText: string;
  recentAssistant: string[];
  packs: Array<{ id: string; name: string; groups: Array<{ name: string; required: boolean; options: string[] }> }>;
  adds: Array<{ menuItemId: string; name: string; qty: number; isPack: boolean }>;
  cartIds: Set<string>;
}): { packId: string; selections: Array<{ groupName: string; optionName: string }> } | null {
  if (opts.adds.length === 0 || opts.adds.some((a) => a.isPack)) return null;
  const t = ` ${foldTr(opts.userText).replace(/[^\p{L}\p{N}']+/gu, ' ')} `;
  // an addition to the cart, or a single on purpose
  if (/\s(bir de|bi de|birde|bide|ayrica|also|too|plus|another|ekle\w*|add|yanina)\s/.test(t)) return null;
  if (/\s(tek|tekli|teklerden|tek basina|single|alone|separately|separate|ayri|individual\w*)\s/.test(t)) return null;
  const said = opts.recentAssistant.map((m) => foldTr(m)).join('\n');
  const named = opts.packs.filter((p) => !opts.cartIds.has(p.id) && said.includes(foldTr(p.name)));
  // "2'li Efsane Pizza + Tatlı" also contains "2'li Efsane Pizza": the longest name only
  const longest = named.filter((p) => !named.some((o) => o !== p && foldTr(o.name).includes(foldTr(p.name))));
  const fits = longest.filter((p) =>
    opts.adds.every((a) => p.groups.some((g) => g.required && g.options.some((o) => foldTr(o) === foldTr(a.name)))),
  );
  if (fits.length !== 1) return null;
  const pack = fits[0];
  const selections: Array<{ groupName: string; optionName: string }> = [];
  for (const a of opts.adds) {
    const g = pack.groups.find((x) => x.required && x.options.some((o) => foldTr(o) === foldTr(a.name)))!;
    const optionName = g.options.find((o) => foldTr(o) === foldTr(a.name))!;
    for (let k = 0; k < Math.max(1, Math.min(a.qty, 10)); k++) selections.push({ groupName: g.name, optionName });
  }
  return { packId: pack.id, selections };
}

/**
 * Indices of 'add' items for a product already in the cart that this message
 * does not name: "ok add 1 ayran" → "hmm add a water too then" added the Ayran
 * again (EN-228). Not for "one more / bir tane daha / aynısından / again".
 */
export function unnamedCartReAdds(
  userText: string,
  items: Array<{ menuItemId: string; action: string; optionSelections?: unknown[] }>,
  cartIds: Set<string>,
  isNamed: (menuItemId: string) => boolean,
): number[] {
  if (/\b(daha|more|again|another|same|ayni\w*|tekrar|double|iki kati)\b/.test(foldTr(userText))) return [];
  return items
    .map((i, k) => (i.action === 'add' && cartIds.has(i.menuItemId) && !isNamed(i.menuItemId) && !(i.optionSelections?.length) ? k : -1))
    .filter((k) => k >= 0);
}

/**
 * "ayranları büyük ayran yapın", "füme cheddar tamları yarım yapın": the
 * plural of a cart line + a change verb + one other product of the same family
 * named in full = every unit of that line becomes the new product (28.11 tur
 * 3: TR-496, TR-415, TR-488). The model asked "kaç adet?" or added one unit
 * with a note.
 */
export function planPluralSwap(opts: {
  userText: string;
  cart: Array<{ menuItemId: string; name: string; qty: number; category: string; isPack: boolean }>;
  fresh: Array<{ menuItemId: string; name: string; category: string; fullyNamed: boolean; isPack: boolean }>;
}): { removeId: string; addId: string; qty: number } | null {
  const t = foldTr(opts.userText);
  if (/\?/.test(t) || /\b(mi|mu|mı|mü)\b/.test(t)) return null;
  if (!/\b(yap\w*|olsun|olsunlar|yerine|degistir\w*|cevir\w*|make|change|swap|switch|turn|instead)\b/.test(t)) return null;
  if (REPLACE_ADD_RE.test(t.replace(/\bdaha (iyi|guzel)\b/g, ' '))) return null;
  const ws = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const plural = (stem: string) =>
    ws.some((w) => w.startsWith(stem) && /^(lar|ler)(i|in|a|e|da|de)?$|^s$/.test(w.slice(stem.length)));
  const lines = [...new Map(opts.cart.filter((c) => !c.isPack).map((c) => [c.menuItemId, c] as const)).values()];
  const olds = lines.filter((c) => {
    const last = foldTr(c.name).split(/[^\p{L}\p{N}]+/u).filter(Boolean).pop() ?? '';
    return last.length >= 3 && plural(last);
  });
  if (olds.length !== 1) return null;
  const old = olds[0];
  const qty = opts.cart.filter((c) => c.menuItemId === old.menuItemId).reduce((s, c) => s + c.qty, 0);
  const news = opts.fresh.filter(
    (f) => f.fullyNamed && !f.isPack && f.menuItemId !== old.menuItemId && !lines.some((c) => c.menuItemId === f.menuItemId) && sameCategoryFamily(f.category, old.category),
  );
  // "büyük ayran" also fully names "Ayran" (in the cart, excluded): the longest new name
  const longest = news.filter((n) => !news.some((o) => o !== n && foldTr(o.name).includes(foldTr(n.name))));
  if (longest.length !== 1 || qty <= 0) return null;
  return { removeId: old.menuItemId, addId: longest[0].menuItemId, qty };
}

/**
 * Quantities the customer did not say (28.11 sınıflama E):
 * - no number anywhere ("bi de choco five yarım" after "2 ice tea", "calzomixi
 *   de ekleyin ikisi olsun" = both) → an added line is 1, not the previous line's qty;
 * - "2 pizza legendary combo": the only number is the pack size → 1 pack.
 * `items[i].packSize` is the N of an "N'li" pack, else null. Mutates qty.
 */
export function fixUnspokenQuantities(
  userText: string,
  items: Array<{ action: string; qty: number; packSize: number | null }>,
  /** menu names in play: their number words ("Choco Five", "Seven Up") are not quantities */
  productNames: string[] = [],
  /** a change of a cart line ("pepsi değil seven up olsun"): its qty is decided by inheritReplacedQuantity */
  isChange = false,
): void {
  if (isChange) return;
  const { t, numberTokens } = spokenNumbers(userText, productNames);
  const collective = /\s(birer|ikiser|ucer|herkes\w*|her biri\w*|each|both|all|everyone|same|ayni\w*|kisi\w*|people|person)\s/.test(t);
  for (const it of items) {
    if (it.action !== 'add' || it.qty <= 1) continue;
    if (numberTokens.length === 0 && !collective) it.qty = 1;
    else if (it.packSize && numberTokens.length === 1 && Number(numberTokens[0]) === it.packSize && it.qty === it.packSize &&
      /\b\d+\s+(?:[a-z]+\s+){0,3}?(deals?|packages?|packs?|combos?|menus?|menu\w*|set|paket\w*)\b/.test(t)) {
      it.qty = 1;
    }
  }
}

/**
 * A dish type the menu does not have, written right next to a product name the
 * model added ("pide olur o zaman karışık pide" → Karışık pizza). Returns that
 * word, or null. `menuTexts` are names, categories, descriptions and synonyms
 * of the candidates of this message.
 */
export function foreignDishNextToProduct(userText: string, addedNames: string[], menuTexts: string[]): string | null {
  const ws = foldTr(userText).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const menuWords = menuTexts.flatMap((m) => foldTr(m).split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length >= 3);
  const nameWords = addedNames.flatMap((n) => foldTr(n).split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length >= 4);
  const isName = (w: string | undefined) => !!w && nameWords.some((n) => w === n || (w.startsWith(n) && w.length - n.length <= 3));
  for (let i = 0; i < ws.length; i++) {
    const type = DISH_TYPE_WORDS.find((d) => ws[i] === d || (ws[i].startsWith(d) && ws[i].length - d.length <= 3));
    if (!type) continue;
    if (menuWords.some((w) => w.startsWith(type) || (type.startsWith(w) && w.length >= 4))) continue; // the menu has it
    if (isName(ws[i - 1]) || isName(ws[i + 1])) return type;
  }
  return null;
}

export class NluOrchestratorService {
  /**
   * Process incoming text message and extract order intent.
   * Does NOT send messages - returns data for the flow service to act on.
   */
  async processMessage(
    tenantId: string,
    conversationId: string,
    messageId: string,
    userText: string,
    /** allowCartChange=false: a category listing may answer but never takes a pack out (past review). */
    opts: { allowCartChange?: boolean } = {}
  ): Promise<OrchestrationResult> {
    const startTime = Date.now();

    try {
      // A message naming only a category ("Gurme pizza", "tek pizza istiyorum")
      // is answered with that category's products — before any model call
      // (High Five 13.11: a 2'li bundle was started instead).
      const categoryReply = await this.tryCategoryRequest(tenantId, conversationId, messageId, userText, {
        allowCartChange: opts.allowCartChange !== false,
      });
      if (categoryReply) return categoryReply;

      // Check if LLM is available
      if (!llmExtractorService.isAvailable()) {
        logger.warn({ tenantId }, 'LLM not available, skipping order extraction');
        return { success: false, needsAgentHandoff: true, error: 'LLM service not configured' };
      }

      // ---- Hybrid AI stage 1: intent analysis + reply-model routing.
      // Runs on every message ONLY when the router is enabled
      // (ANTHROPIC_API_KEY set and AI_ROUTER_ENABLED !== 'false').
      // Without a key this block is skipped entirely — the code path is
      // byte-identical to the pre-hybrid behavior.
      let intentAnalysis: IntentAnalysis | null = null;
      let route: RouteDecision = { model: 'local', negativeConstraint: false };
      if (modelRouterService.isEnabled()) {
        intentAnalysis = await intentAnalysisService.analyze(userText);
        route = modelRouterService.route(intentAnalysis, detectNegativeConstraint(userText));
        logger.info(
          {
            tenantId,
            conversationId,
            replyModel: route.model,
            negativeConstraint: route.negativeConstraint,
            actionableIntentCount: intentAnalysis?.actionableIntentCount ?? null,
          },
          'AI router decision'
        );
      }

      // The local regex also runs without the router: noting a special request
      // is harmless (a note + at most one question), so tenants without
      // ANTHROPIC_API_KEY get it too.
      const hasConstraintSignal = route.negativeConstraint || detectNegativeConstraint(userText);

      // 1. Find menu candidates for current message
      let candidates = await menuCandidateService.findCandidates(
        tenantId,
        userText
      );
      // Product evidence must come from THIS message only — 1b/1c below append
      // carried-over context candidates.
      const freshCandidates = candidates.slice();
      const directMatchIds = new Set(
        freshCandidates.filter((c) => c.score >= DIRECT_MATCH_SCORE).map((c) => c.menuItemId)
      );

      // 1b. Include candidates from previous OrderIntent (for follow-up messages)
      // This covers both: items from previous extraction AND candidates that were
      // shown as options (e.g., when clarification was asked about döner type,
      // Kola/Ayran were also candidates but items was empty)
      const prevIntent = await this.getLastOrderIntent(tenantId, conversationId);
      if (prevIntent?.extractedJson) {
        const prevJson = prevIntent.extractedJson as any;

        // Get IDs from items AND from saved candidate list
        const prevItems = prevJson.items || [];
        const prevCandidateIds: string[] = prevJson._candidateIds || [];

        const allPrevIds = [
          ...prevItems.map((item: any) => item.menuItemId),
          ...prevCandidateIds,
        ].filter((id: string) => id && !candidates.some((c) => c.menuItemId === id));

        // Deduplicate
        const uniquePrevIds = [...new Set(allPrevIds)];

        if (uniquePrevIds.length > 0) {
          const prevMenuItems = await prisma.menuItem.findMany({
            where: { id: { in: uniquePrevIds }, tenantId },
            select: { id: true, name: true, description: true, category: true, basePrice: true, discountType: true, discountValue: true, discountStartAt: true, discountEndAt: true },
          });
          for (const item of prevMenuItems) {
            if (!candidates.some((c) => c.menuItemId === item.id)) {
              const bp = Number(item.basePrice);
              candidates.push({
                menuItemId: item.id,
                name: item.name,
                category: item.category,
                basePrice: bp,
                effectivePrice: computeEffectivePrice(bp, item),
                synonymsMatched: [],
                score: 0.2,
                description: item.description,
              });
            }
          }
        }
      }

      // 1c. Also include items from existing draft order
      const existingDraft = await prisma.order.findFirst({
        where: { tenantId, conversationId, status: 'DRAFT' },
        include: { items: true },
      });
      if (existingDraft) {
        for (const item of existingDraft.items) {
          if (!candidates.some((c) => c.menuItemId === item.menuItemId)) {
            candidates.push({
              menuItemId: item.menuItemId,
              name: item.menuItemName,
              category: '',
              basePrice: Number(item.unitPrice),
              synonymsMatched: [],
              score: 0.2,
            });
          }
        }
      }

      if (candidates.length === 0) {
        logger.info(
          { tenantId, conversationId },
          'No menu candidates found, skipping extraction'
        );
        return { success: true, itemsExtracted: false };
      }

      // 2. Get option groups for candidates
      const optionGroups = await menuCandidateService.getOptionGroupsForItems(
        tenantId,
        candidates.map((c) => c.menuItemId)
      );

      // 3. Get conversation history for context
      const history = await this.getConversationHistory(conversationId);

      // 4. Build existing order context for LLM
      const existingOrderContext = existingDraft
        ? this.buildExistingOrderContext(existingDraft)
        : undefined;

      // 4b. Get customer preferences context
      let customerPreferencesContext: string | undefined;
      try {
        const conversation = await prisma.conversation.findUnique({
          where: { id: conversationId },
          select: { customerPhone: true },
        });
        if (conversation?.customerPhone) {
          const prefs = await preferencesService.getPreferences(
            tenantId,
            conversation.customerPhone
          );
          if (prefs) {
            customerPreferencesContext =
              preferencesService.buildPreferencesPrompt(prefs);
          }
        }
      } catch {
        // Non-critical, continue without preferences
      }

      // 5. Extract order using LLM (with existing order context + preferences)
      let extraction: LlmExtractionResponse;
      try {
        extraction = await llmExtractorService.extractOrder(
          userText,
          candidates,
          optionGroups,
          history,
          existingOrderContext,
          customerPreferencesContext
        );
      } catch (error) {
        // The model did not answer in time (15 s + one retry): the customer wrote
        // nothing wrong — never "I did not understand", never a hand-off (29.11).
        if (error instanceof HaikuUnavailableError && error.reason === 'timeout') {
          logger.warn({ tenantId, conversationId }, 'LLM extraction timed out twice — asking to resend');
          return { success: true, itemsExtracted: false, clarificationQuestion: TEMPLATES.temporaryGlitch };
        }
        logger.error({ error, tenantId, conversationId }, 'LLM extraction failed');
        return { success: false, needsAgentHandoff: true, error: 'LLM extraction failed' };
      }

      // 5b. A question / complaint is not an order: an item the model ADDED for
      // "how much is the 4'lü Efsane?" or "my pizza arrived cold" opened a pack
      // and its steps (28.11 copy-env run). Removals and notes still apply.
      // Only a bare question: a quantity ("2 pepperoni kaç para, 2 tane yapın",
      // "two margherita please, is it spicy?") is an order with a side question
      // (review 28.11). Pack numbers ("4'lü") and durations ("1 hour") are not quantities.
      // 28.11 sınıflama D: "4 eko pizza deal price?", "what about just a water
      // and a juice?" — a pack size or an article is not an order quantity.
      // NLU_DAYANAK=1: the cart-grounding check (cart-grounding.ts) takes over the
      // unspoken-quantity, cart re-add and replacement guards. Off = the old path.
      const groundingOn = process.env.NLU_DAYANAK === '1';
      const modelItems = groundingOn ? new Set(extraction.items) : null;
      const isQuestionTurn =
        (isInformationalQuestion(userText) && !hasAddSignal(userText) && !questionHasOrderQuantity(userText)) ||
        // "3 lü makarna kaç para" → "4 lü makarna": the next price question (TR-235)
        (!hasAddSignal(userText) && isEllipticPackPriceQuestion(userText, history));
      if (isQuestionTurn) {
        extraction.items = extraction.items.filter((i) => i.action !== 'add');
      }
      const guards = await this.applyDeterministicItemGuards({
        tenantId,
        userText,
        extraction,
        candidates,
        freshCandidates,
        directMatchIds,
        optionGroups,
        existingDraft,
        history,
        ...(groundingOn ? { grounding: true } : {}),
      });
      // 5c. Picks of a NEW pack only when named in this message: the model filled
      // "3 pasta combo with drinks" with Napolitan ×3, Su ×3 (or "<UNKNOWN>").
      for (const item of extraction.items) {
        if (item.action !== 'add' || item.optionSelections.length === 0) continue;
        const groups = optionGroups.get(item.menuItemId);
        if (!groups?.some((g) => g.required)) continue;
        const named = parseOptionPicks(userText, groups.flatMap((g) => g.options.map((o) => ({ name: o.name }))));
        const left = new Map<string, number>();
        for (const n of named) left.set(foldTr(n), (left.get(foldTr(n)) ?? 0) + 1);
        item.optionSelections = item.optionSelections.filter((sel) => {
          const k = foldTr(sel.optionName).replace(/\s*\+\s*\d+.*$/, '').trim();
          const n = left.get(k) ?? 0;
          if (n <= 0) return false;
          left.set(k, n - 1);
          return true;
        });
      }

      // 6. Special request ("sadece mozerella", "sogan olmasin"): derive a note
      // from THIS message, or pick up the one the customer gave on the previous
      // turn when we had to ask which product it belongs to.
      // WHY: the old negative-constraint gate parked these conversations in
      // PENDING_AGENT, which silences the bot; nobody answered and real orders
      // were lost (High Five, 12.09). A restrictive request is now written onto
      // the order (kitchen ticket + summary) and the order flow always continues.
      // A plural change ("ayranları büyük ayran yapın") is the whole message: no note.
      const specialRequest = hasConstraintSignal && !guards.pluralSwap
        ? deriveSpecialRequest(
            userText,
            intentAnalysis?.negativeConstraintText,
            // Synonyms count as product words: "kolayi istemiyorum" matched
            // "Coca Cola" through "kola" and is a removal, not a note.
            freshCandidates.flatMap((c) => [c.name, ...(c.synonymsMatched || [])]),
            freshCandidates.map((c) => c.category).filter((c): c is string => !!c)
          )
        : null;
      const pendingRequest = specialRequest ? null : this.readPendingSpecialRequest(prevIntent);
      const effectiveRequest: SpecialRequest | null = specialRequest ?? pendingRequest;
      const removedItemTexts =
        specialRequest?.kind === 'exclude'
          ? await this.describeRemovedItems(tenantId, extraction, candidates, existingDraft)
          : new Map<string, string[]>();
      const srApply = effectiveRequest
        ? this.applySpecialRequest({
            extraction,
            request: effectiveRequest,
            fromThisMessage: !!specialRequest,
            existingDraft,
            freshCandidates,
            userText,
            removedItemTexts,
            // A request carried over from our product question only lands on one
            // of the products we asked about ("2 kola" must not get "Sadece mozerella").
            allowedItemIds:
              !specialRequest && pendingRequest?.menuItemIds?.length
                ? new Set(pendingRequest.menuItemIds)
                : null,
          })
        : { applied: false, noteItemIdx: new Set<number>() };

      // 6b. "make that 2 acili instead", "yarım değil tam olsun hepsi": the
      // replaced cart line goes when the model only added the new one.
      if (!groundingOn) {
        await this.applyReplacementCue({
          tenantId,
          userText,
          extraction,
          candidates,
          directMatchIds,
          existingDraft,
          history,
        });
      }

      // The intent row stores what the extractor returned (before the synthetic
      // bundle force-add below), same as before; it is written after the
      // branches so a still-open special request can be attached to it.
      const extractionForIntent: LlmExtractionResponse = JSON.parse(JSON.stringify(extraction));

      // 7. Build result based on confidence
      const result: OrchestrationResult = {
        success: true,
        confidence: extraction.confidence,
        itemsExtracted: extraction.items.length > 0,
      };

      // Check for low-confidence items (per-item confidence)
      const lowConfidenceItems = extraction.items.filter(
        (i) => i.action === 'add' && i.itemConfidence < 0.5
      );

      // If items were found, check required options FIRST before falling back to LLM clarification
      let hasExtractedItems = extraction.items.filter(i => i.action === 'add').length > 0;

      // If LLM didn't extract items but THIS message clearly named a bundle
      // with required options, force-add it. NEVER for:
      //  - a pure question ("meat five kac para") — the customer asked, not ordered,
      //  - a candidate that only came from an earlier turn or from the cart
      //    (score 0.2 context, not intent): "Hayalim kent e gidecek" and
      //    "Yanlis oldu" each added a 2'li Pizza Menu this way (High Five 28.08/30.08),
      //  - an address / delivery direction,
      //  - a special-request message (never add what the customer did not ask for).
      // Only a request written in THIS message blocks it: a request still open
      // from an earlier turn must not stop "2'li pizza menu" from being added.
      const addressLike = classifyAddressText(userText).kind !== 'none' && !hasAddSignal(userText);
      // A numbered multi-pack ("2'li Efsane Pizza") only when the customer asked
      // for one (a number, "ikili", "menü"): bundles are the items with required
      // options, so this fallback picked them for "Gurme pizza" (High Five 13.11).
      const multiPackAsked = hasMultiPackCue(userText);
      if (
        !hasExtractedItems &&
        directMatchIds.size > 0 &&
        !isInformationalQuestion(userText) &&
        !addressLike &&
        !specialRequest
      ) {
        for (const c of candidates) {
          if (!directMatchIds.has(c.menuItemId)) continue;
          if (!multiPackAsked && isMultiPackName(c.name)) continue;
          // Only a product the customer actually NAMED is force-added: any digit
          // counted as a pack cue, so "fabrikadan 3 pizza", "iki kişilik Gurme
          // Pizza menüsü", "tam saat 20.30'da" opened a 2'li Efsane (28.11 run).
          if (!menuCandidateService.nameFullyInText(c.name, userText)) continue;
          const groups = optionGroups.get(c.menuItemId);
          if (groups?.some(g => g.required)) {
            extraction.items.push({
              menuItemId: c.menuItemId,
              qty: 1,
              action: 'add',
              optionSelections: [],
              extras: [],
              notes: '',
              itemConfidence: 0.8,
            });
            hasExtractedItems = true;
            break;
          }
        }
      }

      // 7b. NLU_DAYANAK=1: every part of the cart change must point at this
      // message; the rest is not applied, at most one question is asked (R12).
      let grounding: { ask: string | null; reasons: GroundingReason[] } | null = null;
      if (groundingOn && modelItems) {
        grounding = await this.applyCartGrounding({
          tenantId,
          userText,
          extraction,
          candidates,
          existingDraft,
          history,
          modelItems,
          noteItemIdx: srApply.noteItemIdx,
        });
        hasExtractedItems = extraction.items.some((i) => i.action === 'add');
        result.itemsExtracted = extraction.items.length > 0;
        const keptItems = new Set(extraction.items);
        for (let k = lowConfidenceItems.length - 1; k >= 0; k--) if (!keptItems.has(lowConfidenceItems[k])) lowConfidenceItems.splice(k, 1);
      }

      // A "no-op keep" is an extraction that names menu items but changes
      // nothing: no add, no remove, no new note. That is a QUESTION about the
      // cart, not an edit to it. Note changes ("az tuz olsun") are explicitly
      // excluded so they still update — and still re-show — the order.
      // 'set' (new total qty, Haiku path) changes the cart like a removal does.
      const hasRemoveAction = extraction.items.some((i) => i.action === 'remove' || i.action === 'set');
      const hasNoteChange =
        !!extraction.orderNotes || extraction.items.some((i) => !!i.notes);
      const isNoOpKeep =
        extraction.items.length > 0 && !hasExtractedItems && !hasRemoveAction && !hasNoteChange;

      const missingOptionsEarly = hasExtractedItems
        ? this.findMissingRequiredOptions(extraction.items, optionGroups, candidates)
        : [];

      if (missingOptionsEarly.length > 0) {
        // Items found but required options missing — skip LLM clarification, use our option selection
        const order = await this.createDraftOrder(
          tenantId, conversationId, extraction, candidates, optionGroups, existingDraft, srApply.noteItemIdx
        );
        if (order) {
          result.draftOrderId = order.id;
        }
        const first = missingOptionsEarly[0];
        const stepNum = first.selectedCount + 1;
        const cleanGroupName = first.groupName.replace(/ \(\d+x\)/, '');
        result.pendingOptionSelection = {
          itemName: first.itemName,
          groupName: cleanGroupName,
          stepNumber: stepNum,
          options: first.options.map((o, idx) => ({
            id: `opt_${idx}_${o.name.substring(0, 20).replace(/\s/g, '_')}`,
            name: o.name,
            priceDelta: o.priceDelta,
          })),
        };
        result.clarificationQuestion = `${stepNum}. ${cleanGroupName} seçin:`;
      } else if (!hasExtractedItems && (extraction.clarificationQuestion || extraction.confidence < CONFIDENCE_THRESHOLD)) {
        if (extraction.clarificationQuestion) {
          // A real question from the model ("Et Doner mi Tavuk Doner mi?") —
          // keep it, it is useful.
          result.clarificationQuestion = extraction.clarificationQuestion;
        } else {
          // Generic "I did not understand" placeholder. Flagged weak so the
          // flow layer can answer conversationally instead.
          result.clarificationQuestion =
            'Siparişinizi tam anlayamadım. Lütfen ne istediğinizi biraz daha açıklar mısınız?';
          result.weakClarification = true;
        }
      } else if (lowConfidenceItems.length > 0 && !extraction.clarificationQuestion) {
        // Some items have low per-item confidence — ask about those specifically
        const itemNames = lowConfidenceItems
          .map((i) => candidates.find((c) => c.menuItemId === i.menuItemId)?.name || i.menuItemId)
          .join(', ');
        result.clarificationQuestion = `${itemNames} için emin olamadım. Tam olarak ne istediğinizi belirtir mısınız?`;
      } else if (extraction.items.length > 0 && !isNoOpKeep) {
        // Check for missing required options before creating draft
        const missingOptions = this.findMissingRequiredOptions(extraction.items, optionGroups, candidates);
        if (missingOptions.length > 0) {
          // Create draft order anyway (so items are saved), but ask for missing options
          const order = await this.createDraftOrder(
            tenantId, conversationId, extraction, candidates, optionGroups, existingDraft, srApply.noteItemIdx
          );
          if (order) {
            result.draftOrderId = order.id;
          }
          // Ask only the FIRST missing option step by step via interactive list
          const first = missingOptions[0];
          const stepNum = first.selectedCount + 1;
          const cleanGroupName = first.groupName.replace(/ \(\d+x\)/, '');
          result.pendingOptionSelection = {
            itemName: first.itemName,
            groupName: cleanGroupName,
            stepNumber: stepNum,
            options: first.options.map((o, idx) => ({
              id: `opt_${idx}_${o.name.substring(0, 20).replace(/\s/g, '_')}`,
              name: o.name,
              priceDelta: o.priceDelta,
            })),
          };
          result.clarificationQuestion = `${stepNum}. ${cleanGroupName} seçin:`;
        } else {
          // High confidence, all required options filled - create/update draft order
          const order = await this.createDraftOrder(
            tenantId, conversationId, extraction, candidates, optionGroups, existingDraft, srApply.noteItemIdx
          );
          if (order) {
            result.draftOrderId = order.id;
            result.confirmationMessage = this.generateConfirmationMessage(order);
          } else {
            // Items matched but the order did not change (recommendation-style
            // question, keep-only actions, or a candidate/ID mismatch). The
            // flow layer sends nothing when neither a confirmation nor a
            // clarification is set, so the customer would get silence —
            // always fall back to a local suggestion (free-text, therefore
            // eligible for the hybrid Claude rewrite below).
            result.clarificationQuestion = this.buildSuggestionFallback(candidates);
            result.weakClarification = true;
          }
        }
      } else if (isNoOpKeep) {
        // Keep-only, no note change: the model recognised menu items in the
        // text but is not changing anything — i.e. the customer asked a
        // QUESTION about products already in the cart ("ikisi arasinda fark
        // ne", "icinde ne var"). Without this branch createDraftOrder returns
        // the unchanged order and the flow re-sends the whole cart summary
        // instead of answering — the cart-summary noise from the transcripts.
        result.clarificationQuestion =
          'Siparişinizi tam anlayamadım. Lütfen ne istediğinizi biraz daha açıklar mısınız?';
        result.weakClarification = true;
      }

      // 7c. The grounding question (one per turn): after the updated cart, or alone.
      if (grounding?.ask && !result.pendingOptionSelection) {
        if (result.confirmationMessage) {
          const withQuestion = `${result.confirmationMessage}\n\n${grounding.ask}`;
          if (withQuestion.length <= 1024) result.confirmationMessage = withQuestion;
        } else {
          result.clarificationQuestion = grounding.ask;
          result.weakClarification = false;
        }
      }

      // 8. Special-request outcome: either the note landed on a draft (tell the
      // customer), or we keep it and keep the product question open. Never a
      // "staff will get back to you" dead end.
      // A request that is not placed yet lives until its 30-minute TTL, a new
      // request, or the answer that places it — never used up by unrelated
      // turns. In production the address and the pin came between our
      // "Yarim / Tam?" question and "yarim", and the old one-extra-turn rule
      // sent the sandwich to the kitchen without the note (High Five, 12.09).
      let pendingToPersist: PendingSpecialRequest | null = null;
      let specialQuestionNames: string[] | null = null;
      if (effectiveRequest && srApply.applied && result.draftOrderId) {
        result.specialRequestNote = effectiveRequest.note;
        if (result.confirmationMessage) {
          const ack = 'Özel isteğinizi sipariş notuna ekledim, mutfağımız buna göre hazırlayacak.';
          // WhatsApp interactive body limit is 1024 chars; when the ack does not
          // fit, the summary's "Not: Ozel istek: ..." line still shows it.
          if (ack.length + 2 + result.confirmationMessage.length <= 1024) {
            result.confirmationMessage = `${ack}\n\n${result.confirmationMessage}`;
          }
        }
      } else if (specialRequest && !result.draftOrderId) {
        const freshEvidence = freshCandidates.some((c) => c.score >= FRESH_EVIDENCE_SCORE);
        const draftCount = existingDraft?.items?.length ?? 0;
        // No product evidence at all ("sadece adres yazabilirim"): drop the
        // request, the normal pipeline answers the message unchanged.
        const scope: PendingSpecialRequest['scope'] | null = freshEvidence ? 'menu' : draftCount >= 2 ? 'draft' : null;
        if (scope) {
          const q = this.buildSpecialRequestQuestion(specialRequest.note, scope, freshCandidates, existingDraft);
          pendingToPersist = {
            ...specialRequest,
            sourceMessageId: messageId,
            createdAt: new Date().toISOString(),
            scope,
            menuItemIds: q?.ids,
            names: q?.names,
            question: q?.text,
          };
          if (!result.pendingOptionSelection) {
            if (result.clarificationQuestion && !result.weakClarification) {
              result.clarificationQuestion = `Özel isteğinizi (${specialRequest.note}) not alacağım. ${result.clarificationQuestion}`;
            } else if (q) {
              result.clarificationQuestion = q.text;
              // A concrete product question — the flow must send it, not route
              // to the generic answer layer that knows nothing about the request.
              result.weakClarification = false;
              specialQuestionNames = q.names;
            }
          }
        }
      } else if (pendingRequest && !srApply.applied) {
        // Still open: keep it with the ORIGINAL createdAt so the TTL stays honest.
        pendingToPersist = { ...pendingRequest };
        specialQuestionNames = pendingRequest.names ?? null;
        if (result.confirmationMessage) {
          // Something else went into the cart ("2 kola"): show it and keep our question open.
          if (pendingRequest.question) {
            const withQuestion = `${result.confirmationMessage}\n\n${pendingRequest.question}`;
            if (withQuestion.length <= 1024) result.confirmationMessage = withQuestion;
          }
        } else if (!result.pendingOptionSelection && !result.draftOrderId) {
          if (result.clarificationQuestion && !result.weakClarification) {
            result.clarificationQuestion = `Özel isteğinizi (${pendingRequest.note}) not alacağım. ${result.clarificationQuestion}`;
          } else if (classifyAddressText(userText).kind === 'none' && !isInformationalQuestion(userText)) {
            // Products named again → ask about those; nothing product-like → repeat our question.
            // Address / directions / a real question are left to the flow, which
            // acknowledges them and appends the open question itself.
            const freshEvidence = freshCandidates.some((c) => c.score >= FRESH_EVIDENCE_SCORE);
            const q =
              freshEvidence && pendingRequest.scope === 'menu'
                ? this.buildSpecialRequestQuestion(pendingRequest.note, 'menu', freshCandidates, existingDraft)
                : null;
            const text = q?.text ?? pendingRequest.question;
            if (text) {
              result.clarificationQuestion = text;
              result.weakClarification = false;
              if (q) {
                pendingToPersist = { ...pendingToPersist, menuItemIds: q.ids, names: q.names, question: q.text };
                specialQuestionNames = q.names;
              }
            }
          }
        }
      }

      // 9. Save order intent (include candidate IDs for follow-up context)
      const orderIntent = await this.saveOrderIntent(
        tenantId,
        conversationId,
        messageId,
        extractionForIntent,
        candidates.map((c) => c.menuItemId),
        grounding && (grounding.reasons.length > 0 || grounding.ask)
          ? { ...(pendingToPersist ? { _pendingSpecialRequest: pendingToPersist } : {}), _grounding: grounding }
          : pendingToPersist ? { _pendingSpecialRequest: pendingToPersist } : undefined
      );
      result.orderIntent = this.mapOrderIntentToDto(orderIntent);

      logger.info(
        {
          tenantId,
          conversationId,
          messageId,
          itemsExtracted: extraction.items.length,
          confidence: extraction.confidence,
          draftOrderId: result.draftOrderId,
          hasExistingDraft: !!existingDraft,
          specialRequest: effectiveRequest
            ? { note: effectiveRequest.note, applied: srApply.applied, pending: !!pendingToPersist }
            : undefined,
          durationMs: Date.now() - startTime,
        },
        'Order extraction completed'
      );

      // ---- Hybrid AI stage 2: reply generation. Only free-text
      // clarification replies are re-generated with Claude (haiku/sonnet).
      // Structured option lists (pendingOptionSelection) and price-bearing
      // order summaries (confirmationMessage) always stay on the
      // local/template path. On any Claude failure the local text is kept.
      if (
        route.model !== 'local' &&
        result.clarificationQuestion &&
        !result.pendingOptionSelection
      ) {
        await this.applyHybridClarificationReply({
          tenantId,
          conversationId,
          userText,
          result,
          route,
          candidates,
          optionGroups,
          existingOrderContext,
          customerPreferencesContext,
          history,
          intentAnalysis,
          specialRequest: pendingToPersist
            ? { note: pendingToPersist.note, names: specialQuestionNames }
            : undefined,
        });
      }

      return result;
    } catch (error) {
      logger.error({ error, tenantId, conversationId }, 'Orchestration failed');
      return { success: false, error: String(error) };
    }
  }

  /**
   * A message naming only a category ("Gurme pizza", "tatlı var mı", "tek
   * pizza istiyorum") gets that category's products and prices — no model
   * call, nothing added. "tek" (single) with a multi-pack in the cart takes the
   * pack out and lists the single products of its family: the customer said
   * they do not want the 2'li (High Five 13.11: "Tek istiyorum" got "Menüde
   * tekli pizza yok" and the same 2'li again).
   *
   * `configuringItemId`: the order line whose options are being asked
   * (OPTION_SELECTION). A single request, or a request in that line's category
   * family ("gurme pizza" while choosing a 2'li Efsane), abandons the line.
   *
   * Returns null when the message is not a category request or the menu is
   * unavailable — the caller continues as before.
   */
  async tryCategoryRequest(
    tenantId: string,
    conversationId: string,
    messageId: string,
    userText: string,
    opts: { configuringItemId?: string | null; allowCartChange?: boolean } = {}
  ): Promise<OrchestrationResult | null> {
    let catMenu: CategoryMenu[];
    try {
      const menu = await menuService.getPublishedMenu(tenantId);
      if (!menu?.categories?.length) return null;
      catMenu = menu.categories.map((c) => ({
        name: c.name,
        items: c.items.map((i) => ({
          id: i.id,
          name: i.name,
          price: Number(i.effectivePrice ?? i.basePrice),
          isActive: i.isActive,
        })),
      }));
    } catch (error) {
      logger.warn({ error, tenantId }, 'Category request: menu load failed');
      return null;
    }

    const req = detectCategoryRequest(userText, catMenu);
    if (!req) return null;

    // The answer to the model's own open question ("Et mi tavuk mu?" → "tavuk
    // olsun") belongs to the NLU, which knows the question — not to a listing.
    if (!opts.configuringItemId && !req.single) {
      const prev = await this.getLastOrderIntent(tenantId, conversationId);
      const q = (prev?.extractedJson as any)?.clarificationQuestion ?? prev?.clarificationQuestion;
      const fresh = prev?.createdAt && Date.now() - new Date(prev.createdAt).getTime() < 30 * 60 * 1000;
      if (q && fresh) return null;
    }

    const draft = await prisma.order.findFirst({
      where: { tenantId, conversationId, status: 'DRAFT' },
      include: { items: true },
    });
    const lines: Array<{ id: string; menuItemId: string; menuItemName: string; qty: number; unitPrice: unknown }> =
      (draft?.items as any[]) ?? [];
    const categoryOf = (line: { menuItemId: string; menuItemName: string }): string | null =>
      catMenu.find((c) => c.items.some((i) => i.id === line.menuItemId))?.name ??
      catMenu.find((c) => c.items.some((i) => i.name === line.menuItemName))?.name ??
      null;
    const inFamilyOf = (line: { menuItemId: string; menuItemName: string }, cats: string[]): boolean => {
      const cat = categoryOf(line);
      return !!cat && categoryFamily(cat, catMenu).some((f) => cats.includes(f));
    };

    let categories = req.categories;
    // The line the request is about: the one being configured, else the only
    // multi-pack in the cart (for "tek").
    let target: (typeof lines)[number] | null = null;
    const configuring = opts.configuringItemId ? lines.find((l) => l.id === opts.configuringItemId) ?? null : null;
    if (opts.configuringItemId && !configuring) {
      // The line being configured is not in this draft: change nothing.
    } else if (configuring) {
      // Only a multi-pack is abandoned this way; a single product's own options stay open.
      if (
        isMultiPackName(configuring.menuItemName) &&
        (req.single || (categories.length > 0 && inFamilyOf(configuring, categories)))
      ) {
        target = configuring;
      }
    } else if (req.single && !req.addition) {
      // "bir de tek pizza" adds one; "tek olsun" on a ×2 line means fewer — neither replaces.
      const packs = lines.filter(
        (l) => isMultiPackName(l.menuItemName) && (categories.length === 0 || inFamilyOf(l, categories))
      );
      if (packs.length === 1 && packs[0].qty === 1) target = packs[0];
    }
    if (categories.length === 0) {
      const cat = target ? categoryOf(target) : null;
      categories = cat ? categoryFamily(cat, catMenu) : [];
    }
    const drop = opts.allowCartChange === false ? null : target;
    if (categories.length === 0) return null;

    const listing = renderCategoryListing(catMenu, categories, req.single);
    if (!listing) return null;
    // One product only ("makarna" → the one pasta): nothing to choose, the NLU
    // adds it. Not while an option list is open — no NLU runs there.
    if (listing.itemIds.length === 1 && !drop && !opts.configuringItemId) return null;

    // Set only when the cart changed and still has lines: the flows treat a
    // draftOrderId as "the cart was updated".
    let draftOrderId: string | undefined;
    let prefix = '';
    if (drop && draft) {
      const remaining = lines.filter((l) => l !== drop);
      await prisma.orderItem.delete({ where: { id: drop.id } });
      if (remaining.length === 0) {
        await prisma.order.delete({ where: { id: draft.id } });
      } else {
        draftOrderId = draft.id;
        await prisma.order.update({
          where: { id: draft.id },
          data: { totalPrice: remaining.reduce((s, l) => s + Number(l.unitPrice) * l.qty, 0) },
        });
      }
      prefix = `Tamam, *${drop.menuItemName}* sepetten çıkarıldı.\n\n`;
    }

    await this.saveOrderIntent(
      tenantId,
      conversationId,
      messageId,
      { items: [], missingFields: [], clarificationQuestion: null, confidence: 1, orderNotes: null },
      listing.itemIds,
      { _categoryListing: categories }
    );

    logger.info(
      { tenantId, conversationId, categories, single: req.single, dropped: drop?.menuItemName ?? null },
      'Category request answered with a listing'
    );

    return {
      success: true,
      itemsExtracted: false,
      draftOrderId,
      clarificationQuestion: `${prefix}${listing.text}`,
      weakClarification: false,
      categoryListing: { cartChanged: !!drop },
    };
  }

  /**
   * Local fallback when extraction matched items but no draft change was
   * possible. Lists the closest menu candidates so the customer always gets
   * a useful reply instead of silence (ASCII Turkish like the other
   * templates; the hybrid Claude rewrite polishes it when routed).
   */
  private buildSuggestionFallback(
    candidates: Array<{ name: string; basePrice: number; effectivePrice?: number }>
  ): string {
    const top = candidates.slice(0, 3);
    if (top.length === 0) {
      return 'Menümüzden ne istediğinizi tam anlayamadım. Hangi ürünü denemek istersiniz?';
    }
    const list = top
      .map((c) => `${c.name} (${(c.effectivePrice ?? c.basePrice).toFixed(2)} TL)`)
      .join(', ');
    return `Size şu lezzetleri önerebilirim: ${list}. Hangisini isterseniz yazmanız yeterli.`;
  }

  // ==================== SPECIAL REQUEST (restrictive order note) ====================

  /** A special request saved on the previous intent, still within its TTL. */
  private readPendingSpecialRequest(prevIntent: { extractedJson: unknown } | null): PendingSpecialRequest | null {
    const p = (prevIntent?.extractedJson as any)?._pendingSpecialRequest;
    if (!p || typeof p.note !== 'string' || !p.note || typeof p.createdAt !== 'string') return null;
    const age = Date.now() - Date.parse(p.createdAt);
    if (!Number.isFinite(age) || age > PENDING_SPECIAL_REQUEST_TTL_MS) return null;
    return p as PendingSpecialRequest;
  }

  /**
   * The product question of a special request that is still open, for turns
   * that never reach the NLU (a pin) or that the flow answers itself (an
   * address before any product). Lets the flow repeat the concrete question
   * instead of a generic "what would you like to order?".
   */
  async getOpenSpecialRequestQuestion(tenantId: string, conversationId: string): Promise<string | null> {
    try {
      const pending = this.readPendingSpecialRequest(await this.getLastOrderIntent(tenantId, conversationId));
      return pending?.question || null;
    } catch {
      return null;
    }
  }

  /**
   * Deterministic checks on the extractor's items, before the draft is
   * written (28.11.2026 sınıflama D / E). Each one is a general rule:
   * - a pack the customer did not ask for (no pack marker) is not opened,
   * - a quantity the customer did not say is 1,
   * - a dish the menu does not have ("karışık pide") is not turned into a product,
   * - names chosen right after we priced / listed one pack fill that pack.
   */
  private async applyDeterministicItemGuards(o: {
    tenantId: string;
    userText: string;
    extraction: LlmExtractionResponse;
    candidates: MenuCandidateDto[];
    freshCandidates: MenuCandidateDto[];
    directMatchIds: Set<string>;
    optionGroups: OptionGroupsMap;
    existingDraft: { items: Array<{ menuItemId: string; menuItemName: string }> } | null;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    /** NLU_DAYANAK=1: quantities and cart re-adds are judged by verifyCartChange (E2 / E3 skipped) */
    grounding?: boolean;
  }): Promise<{ pluralSwap?: boolean }> {
    const { extraction, userText, candidates, freshCandidates } = o;
    const candOf = (id: string) => candidates.find((c) => c.menuItemId === id);
    const cartIds = new Set((o.existingDraft?.items ?? []).map((i) => i.menuItemId));
    const isPackId = (id: string) => {
      const c = candOf(id);
      return !!c && isMultiPackName(c.name);
    };

    // E1. "2 pieces of sandwich half", "makarna 3 olsun": a number without a
    // pack marker is a quantity — a pack matched in THIS message is not opened.
    if (!hasPackMarker(userText)) {
      const dropped: string[] = [];
      extraction.items = extraction.items.filter((i) => {
        if (i.action !== 'add' || !isPackId(i.menuItemId) || cartIds.has(i.menuItemId)) return true;
        if (!freshCandidates.some((c) => c.menuItemId === i.menuItemId)) return true; // context from our own list
        dropped.push(candOf(i.menuItemId)!.name);
        return false;
      });
      if (dropped.length > 0) {
        logger.info({ dropped }, 'Pack without a pack marker not opened');
        if (!extraction.items.some((i) => i.action === 'add' || i.action === 'set' || i.action === 'remove')) {
          const singles = freshCandidates.filter((c) => !isMultiPackName(c.name)).sort((a, b) => b.score - a.score);
          extraction.clarificationQuestion = this.buildSuggestionFallback(singles);
        }
      }
    }

    // E2. Unspoken quantities; "2 pizza … combo" is one pack of 2.
    const names = [...freshCandidates.map((c) => c.name), ...(o.existingDraft?.items ?? []).map((i) => i.menuItemName)];
    const qtyView = extraction.items.map((i) => {
      const c = candOf(i.menuItemId);
      const m = c && isMultiPackName(c.name) ? /^\s*(\d+)/.exec(c.name) : null;
      return { action: i.action, qty: i.qty, packSize: m ? Number(m[1]) : null };
    });
    const ft = foldTr(userText);
    const isChange =
      cartIds.size > 0 && (STRONG_REPLACE_RE.test(ft) || SOFT_REPLACE_RE.test(ft) || /^\s*(no|nope|hayir|yok)\b/.test(ft));
    if (!o.grounding) fixUnspokenQuantities(userText, qtyView, names, isChange);
    qtyView.forEach((v, k) => {
      if (extraction.items[k].qty !== v.qty) {
        logger.info({ from: extraction.items[k].qty, to: v.qty }, 'Unspoken quantity set to what the customer said');
        extraction.items[k].qty = v.qty;
      }
    });

    // E3. An add of a cart product this message does not name ("hmm add a
    // water too then" re-added the Ayran of the previous turn, EN-228) is a keep.
    const isNamed = (id: string) => {
      const c = candOf(id);
      if (o.directMatchIds.has(id) || (c && menuCandidateService.nameFullyInText(c.name, userText) > 0)) return true;
      return !!c && (c.synonymsMatched?.length ?? 0) > 0 && freshCandidates.some((f) => f.menuItemId === id);
    };
    for (const k of o.grounding ? [] : unnamedCartReAdds(userText, extraction.items, cartIds, isNamed)) {
      logger.info({ item: candOf(extraction.items[k].menuItemId)?.name }, 'Cart product not named in this message — kept, not added again');
      extraction.items[k].action = 'keep';
    }

    // E4. "ayranları büyük ayran yapın": every unit of the plural line changes.
    if (cartIds.size > 0) {
      try {
        const cartItems = o.existingDraft?.items ?? [];
        const rows = await prisma.menuItem.findMany({
          where: { id: { in: [...cartIds] }, tenantId: o.tenantId },
          select: { id: true, category: true },
        });
        const catOf = new Map(rows.map((r) => [r.id, r.category]));
        const swap = planPluralSwap({
          userText,
          cart: cartItems.map((c) => ({
            menuItemId: c.menuItemId,
            name: c.menuItemName,
            qty: (c as any).qty ?? 1,
            category: catOf.get(c.menuItemId) ?? '',
            isPack: isMultiPackName(c.menuItemName),
          })),
          fresh: freshCandidates.map((f) => ({
            menuItemId: f.menuItemId,
            name: f.name,
            category: f.category,
            fullyNamed: menuCandidateService.nameFullyInText(f.name, userText) > 0,
            isPack: isMultiPackName(f.name),
          })),
        });
        if (swap) {
          extraction.items = extraction.items.filter((i) => i.menuItemId !== swap.removeId && i.menuItemId !== swap.addId);
          const base = { optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 };
          extraction.items.push({ ...base, menuItemId: swap.removeId, qty: swap.qty, action: 'remove' } as LlmExtractedItem);
          extraction.items.push({ ...base, menuItemId: swap.addId, qty: swap.qty, action: 'add' } as LlmExtractedItem);
          extraction.clarificationQuestion = null;
          extraction.confidence = Math.max(extraction.confidence, CONFIDENCE_THRESHOLD);
          logger.info({ qty: swap.qty }, 'Plural cart line changed to the named product');
          return { pluralSwap: true };
        }
      } catch (err) {
        logger.warn({ err }, 'Plural swap check failed — extraction kept');
      }
    }

    // D4. "karışık pide" when the menu has no pide: ask, do not add Karışık pizza.
    const adds = extraction.items.filter((i) => i.action === 'add');
    if (adds.length > 0) {
      const menuTexts = freshCandidates.flatMap((c) => [c.name, c.category, c.description ?? '', ...(c.synonymsMatched ?? [])]);
      const hit = adds
        .map((i) => ({ i, name: candOf(i.menuItemId)?.name ?? '' }))
        .map((x) => ({ ...x, dish: x.name ? foreignDishNextToProduct(userText, [x.name], menuTexts) : null }))
        .filter((x) => !!x.dish);
      if (hit.length > 0) {
        extraction.items = extraction.items.filter((i) => i.action !== 'add');
        const offer = hit.map((x) => {
          const c = candOf(x.i.menuItemId)!;
          return `${c.name} (${(c.effectivePrice ?? c.basePrice).toFixed(2)} TL)`;
        });
        extraction.clarificationQuestion = `Menümüzde ${hit[0].dish} bulunmuyor. ${offer.join(', ')} ister misiniz?`;
        logger.info({ dish: hit[0].dish }, 'Dish not on the menu — asked instead of adding a look-alike');
        return {};
      }
    }

    // D2. Pending pack: names right after we priced / listed one pack.
    const singleAdds = extraction.items.filter((i) => i.action === 'add');
    if (singleAdds.length === 0 || singleAdds.some((i) => isPackId(i.menuItemId) || o.optionGroups.get(i.menuItemId)?.some((g) => g.required))) return {};
    if (extraction.items.some((i) => i.action === 'remove' || i.action === 'set')) return {};
    // A menu listing (many prices, "Menüler: …") offers singles too: picking
    // from it is not choosing for one pack.
    const recentAssistant = this.recentAssistantMessages(o.history, userText).filter(
      (m) => (m.match(/\d[\d.,]*\s*TL/gi) ?? []).length < 5 && !/men(ü|u)ler:|menus:/i.test(m),
    );
    if (!recentAssistant.some((m) => /\d\s*'?\s*(li|lu)\b/.test(foldTr(m)))) return {};
    try {
      const packs = await menuCandidateService.findMultiPacksNamedIn(o.tenantId, recentAssistant.join('\n'));
      if (packs.length === 0) return {};
      const groups = await menuCandidateService.getOptionGroupsForItems(o.tenantId, packs.map((p) => p.menuItemId));
      const pick = pickPendingPack({
        userText,
        recentAssistant,
        packs: packs.map((p) => ({
          id: p.menuItemId,
          name: p.name,
          groups: (groups.get(p.menuItemId) ?? []).map((g) => ({ name: g.name, required: g.required, options: g.options.map((x) => x.name) })),
        })),
        adds: singleAdds.map((i) => ({ menuItemId: i.menuItemId, name: candOf(i.menuItemId)?.name ?? '', qty: i.qty, isPack: false })),
        cartIds,
      });
      if (!pick) return {};
      const pack = packs.find((p) => p.menuItemId === pick.packId)!;
      const notes = singleAdds.map((i) => i.notes).filter((n): n is string => !!n && n !== '__CLEAR__').join(', ');
      extraction.items = extraction.items.filter((i) => i.action !== 'add');
      extraction.items.push({
        menuItemId: pack.menuItemId,
        qty: 1,
        action: 'add',
        optionSelections: pick.selections,
        extras: [],
        notes: notes || null,
        itemConfidence: 0.9,
      } as LlmExtractedItem);
      if (!candidates.some((c) => c.menuItemId === pack.menuItemId)) candidates.push(pack);
      o.optionGroups.set(pack.menuItemId, groups.get(pack.menuItemId) ?? []);
      logger.info({ pack: pack.name, picks: pick.selections.map((s) => s.optionName) }, 'Choices placed into the pack we just priced');
    } catch (err) {
      logger.warn({ err }, 'Pending pack lookup failed — items kept as extracted');
    }
    return {};
  }

  /** Our messages since the customer's message two turns ago (the current one excluded). */
  private recentAssistantMessages(history: Array<{ role: 'user' | 'assistant'; content: string }>, userText: string): string[] {
    const h = history.slice();
    if (h.length > 0 && h[h.length - 1].role === 'user' && foldTr(h[h.length - 1].content).trim() === foldTr(userText).trim()) h.pop();
    const out: string[] = [];
    let users = 0;
    for (let k = h.length - 1; k >= 0 && users < 2; k--) {
      if (h[k].role === 'user') users++;
      else out.unshift(h[k].content);
    }
    return out;
  }

  /**
   * A change the model returned as an addition only: remove the cart line it
   * replaces (see planReplacement). Runs after the special request so the
   * REMOVE-GUARD never touches it.
   */
  private async applyReplacementCue(o: {
    tenantId: string;
    userText: string;
    extraction: LlmExtractionResponse;
    candidates: MenuCandidateDto[];
    directMatchIds: Set<string>;
    existingDraft: { items: Array<{ menuItemId: string; menuItemName: string; qty: number }> } | null;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
  }): Promise<void> {
    const cart = o.existingDraft?.items ?? [];
    if (cart.length === 0) return;
    const t = foldTr(o.userText);
    const cue = STRONG_REPLACE_RE.test(t) || SOFT_REPLACE_RE.test(t) || /^\s*(no|nope|hayir|yok)\b/.test(t);
    const hasAdd = o.extraction.items.some((i) => i.action === 'add' || i.action === 'set');
    const modelSwap = hasAdd && o.extraction.items.some((i) => i.action === 'remove');
    if (!hasAdd || (!cue && !modelSwap)) return;
    try {
      const ids = [...new Set([...cart.map((c) => c.menuItemId), ...o.extraction.items.map((i) => i.menuItemId)])];
      const rows = await prisma.menuItem.findMany({ where: { id: { in: ids }, tenantId: o.tenantId }, select: { id: true, name: true, category: true } });
      const meta = new Map(rows.map((r) => [r.id, r]));
      const catOf = (id: string) => meta.get(id)?.category || o.candidates.find((c) => c.menuItemId === id)?.category || '';
      const nameOf = (id: string) => meta.get(id)?.name || o.candidates.find((c) => c.menuItemId === id)?.name || '';
      const h = o.history.slice();
      if (h.length > 0 && h[h.length - 1].role === 'user') h.pop();
      const lastAssistant = [...h].reverse().find((x) => x.role === 'assistant')?.content ?? null;
      const remove = planReplacement({
        userText: o.userText,
        lastAssistant,
        items: o.extraction.items.map((i) => ({ menuItemId: i.menuItemId, action: i.action, category: catOf(i.menuItemId), isPack: isMultiPackName(nameOf(i.menuItemId)) })),
        cart: cart.map((c) => ({ menuItemId: c.menuItemId, category: catOf(c.menuItemId), isPack: isMultiPackName(c.menuItemName) })),
        namedIds: o.directMatchIds,
      }) ?? [];
      for (const id of remove) {
        const line = cart.find((c) => c.menuItemId === id)!;
        o.extraction.items = o.extraction.items.filter((i) => !(i.menuItemId === id && i.action === 'keep'));
        o.extraction.items.push({
          menuItemId: id,
          qty: line.qty,
          action: 'remove',
          optionSelections: [],
          extras: [],
          notes: null,
          itemConfidence: 0.9,
        } as LlmExtractedItem);
      }
      if (remove.length > 0) logger.info({ removed: remove.map(nameOf) }, 'Change applied: the replaced cart line is removed');
      // The new line keeps the replaced line's quantity when none was said (TR-497, EN-162, EN-385)
      const view = o.extraction.items.map((i) => ({
        menuItemId: i.menuItemId,
        action: i.action,
        qty: i.qty,
        category: catOf(i.menuItemId),
        isPack: isMultiPackName(nameOf(i.menuItemId)),
      }));
      const cartQty = [...cart.reduce((m, c) => m.set(c.menuItemId, (m.get(c.menuItemId) ?? 0) + c.qty), new Map<string, number>())]
        .map(([menuItemId, qty]) => ({ menuItemId, qty, category: catOf(menuItemId) }));
      if (inheritReplacedQuantity({ userText: o.userText, items: view, cart: cartQty, productNames: [...o.candidates.map((c) => c.name), ...cart.map((c) => c.menuItemName)] })) {
        view.forEach((v, k) => {
          if (o.extraction.items[k].qty !== v.qty) {
            logger.info({ item: nameOf(v.menuItemId), from: o.extraction.items[k].qty, to: v.qty }, 'Changed line keeps the replaced quantity');
            o.extraction.items[k].qty = v.qty;
          }
        });
      }
    } catch (err) {
      logger.warn({ err }, 'Replacement check failed — extraction kept');
    }
  }

  /**
   * NLU_DAYANAK=1: run verifyCartChange (cart-grounding.ts) on the extraction
   * and keep only the grounded part. The model's own items are judged; items
   * our deterministic code produced (pending pack, plural swap, bundle
   * force-add) pass through. Returns the question and the reasons (stored on
   * the order intent), or null when the check could not run (extraction kept).
   */
  private async applyCartGrounding(o: {
    tenantId: string;
    userText: string;
    extraction: LlmExtractionResponse;
    candidates: MenuCandidateDto[];
    existingDraft: { items: Array<{ menuItemId: string; menuItemName: string; qty: number; optionsJson?: unknown; notes?: string | null }> } | null;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    modelItems: Set<LlmExtractedItem>;
    noteItemIdx: Set<number>;
  }): Promise<{ ask: string | null; reasons: GroundingReason[] } | null> {
    try {
      const cart = o.existingDraft?.items ?? [];
      const ops = o.extraction.items;
      const ids = [...new Set([...cart.map((c) => c.menuItemId), ...ops.map((i) => i.menuItemId)])];
      const rows = ids.length > 0
        ? await prisma.menuItem.findMany({ where: { id: { in: ids }, tenantId: o.tenantId }, select: { id: true, name: true, category: true, description: true } })
        : [];
      const meta = new Map(rows.map((r) => [r.id, r]));
      const menu = new Map<string, { menuItemId: string; name: string; category: string; synonyms: string[]; description: string | null }>();
      for (const c of o.candidates) {
        menu.set(c.menuItemId, {
          menuItemId: c.menuItemId,
          name: c.name,
          category: c.category || meta.get(c.menuItemId)?.category || '',
          synonyms: c.synonymsMatched ?? [],
          description: c.description ?? meta.get(c.menuItemId)?.description ?? null,
        });
      }
      for (const r of rows) {
        if (!menu.has(r.id)) menu.set(r.id, { menuItemId: r.id, name: r.name, category: r.category ?? '', synonyms: [], description: r.description ?? null });
      }
      const h = o.history.slice();
      if (h.length > 0 && h[h.length - 1].role === 'user') h.pop();
      const lastBotText = [...h].reverse().find((x) => x.role === 'assistant')?.content ?? null;
      const trusted = new Set(ops.map((op, k) => (o.modelItems.has(op) ? -1 : k)).filter((k) => k >= 0));
      const r = verifyCartChange({
        cart: cart.map((c) => ({
          menuItemId: c.menuItemId,
          name: c.menuItemName,
          qty: c.qty,
          options: c.optionsJson,
          category: menu.get(c.menuItemId)?.category ?? '',
          notes: c.notes ?? null,
        })),
        ops,
        message: o.userText,
        lastBotText,
        menu: [...menu.values()],
        trusted,
      });
      // the special-request note indices follow their items into the new list
      const noted = [...o.noteItemIdx].map((k) => ops[k]).filter(Boolean);
      o.extraction.items = r.apply;
      o.noteItemIdx.clear();
      r.apply.forEach((op, k) => {
        if (noted.some((n) => n === op || (n.menuItemId === op.menuItemId && n.notes === op.notes && n.action === op.action))) o.noteItemIdx.add(k);
      });
      if (r.reasons.length > 0 || r.ask) logger.info({ reasons: r.reasons, ask: r.ask }, 'Cart grounding: ungrounded parts not applied');
      return { ask: r.ask, reasons: r.reasons };
    } catch (err) {
      logger.warn({ err }, 'Cart grounding failed — extraction kept');
      return null;
    }
  }

  /** Name, category and matched synonyms of each item the extractor wants to remove. */
  private async describeRemovedItems(
    tenantId: string,
    extraction: LlmExtractionResponse,
    candidates: MenuCandidateDto[],
    existingDraft: { items: Array<{ menuItemId: string; menuItemName: string }> } | null
  ): Promise<Map<string, string[]>> {
    const ids = [...new Set(extraction.items.filter((i) => i.action === 'remove').map((i) => i.menuItemId))];
    const texts = new Map<string, string[]>();
    if (ids.length === 0) return texts;
    const add = (id: string, ...values: Array<string | null | undefined>) => {
      const list = texts.get(id) ?? [];
      for (const v of values) if (v) list.push(v);
      texts.set(id, list);
    };
    for (const c of candidates) {
      if (ids.includes(c.menuItemId)) add(c.menuItemId, c.name, c.category, ...(c.synonymsMatched || []));
    }
    for (const d of existingDraft?.items ?? []) {
      if (ids.includes(d.menuItemId)) add(d.menuItemId, d.menuItemName);
    }
    try {
      // Cart-only candidates carry no category; the menu row does.
      const rows = await prisma.menuItem.findMany({
        where: { id: { in: ids }, tenantId },
        select: { id: true, name: true, category: true },
      });
      for (const r of rows) add(r.id, r.name, r.category);
    } catch {
      // Non-critical: name/synonyms from the candidates still apply
    }
    return texts;
  }

  /**
   * Put the special request onto the extraction (item note or order note)
   * BEFORE the draft is written. Never adds products and never changes
   * quantities or prices. Returns which extracted items now carry the note.
   */
  private applySpecialRequest(opts: {
    extraction: LlmExtractionResponse;
    request: SpecialRequest;
    fromThisMessage: boolean;
    existingDraft: { items: Array<{ menuItemId: string; qty: number; notes: string | null; optionsJson: unknown }> } | null;
    freshCandidates: MenuCandidateDto[];
    userText: string;
    /** Name / category / synonyms of every removed item */
    removedItemTexts?: Map<string, string[]>;
    /** Carried-over request: only these products may receive it (null = no limit) */
    allowedItemIds?: Set<string> | null;
  }): { applied: boolean; noteItemIdx: Set<number> } {
    const { extraction, request } = opts;
    const items = extraction.items;
    const noteItemIdx = new Set<number>();
    const prefixed = `${SPECIAL_REQUEST_PREFIX}${request.note}`;
    const draftItems = opts.existingDraft?.items ?? [];
    const clean = (n: string | null | undefined) => (n && n !== '__CLEAR__' ? n : null);
    const foldNote = (n: string) => foldTr(n).replace(/^ozel istek:\s*/, '').replace(/\s+/g, ' ').trim();
    const applied = () => ({ applied: true, noteItemIdx });
    const allowed = (menuItemId: string) => !opts.allowedItemIds || opts.allowedItemIds.has(menuItemId);

    // 1. REMOVE-GUARD: the extractor maps "istemiyorum" to remove, so
    // "pizzada sogan istemiyorum" would delete the pizza. An ingredient
    // exclusion without an explicit removal verb keeps the item and notes it.
    // An exclusion that names the removed product itself ("kolayi istemiyorum",
    // "tatliyi istemiyorum") is a real removal and stays one.
    if (opts.fromThisMessage && request.kind === 'exclude' && !hasItemRemoveSignal(opts.userText)) {
      items.forEach((item, idx) => {
        if (item.action !== 'remove') return;
        if (exclusionNamesProduct(request.note, opts.removedItemTexts?.get(item.menuItemId) ?? [])) return;
        item.action = 'keep';
        item.notes = prefixed;
        noteItemIdx.add(idx);
      });
      if (noteItemIdx.size > 0) return applied();
    }

    // 2. The model already wrote notes for this message → trust them, flag for
    // staff. An echo of a note the cart line already has does not count.
    if (opts.fromThisMessage) {
      items.forEach((item, idx) => {
        const notes = clean(item.notes);
        if (item.action === 'remove' || !notes) return;
        if (item.action === 'keep') {
          const d = draftItems.find((di) => di.menuItemId === item.menuItemId);
          if (d?.notes && foldNote(d.notes).includes(foldNote(notes))) return;
        }
        if (!foldTr(notes).startsWith('ozel istek')) item.notes = `${SPECIAL_REQUEST_PREFIX}${notes}`;
        noteItemIdx.add(idx);
      });
      if (noteItemIdx.size > 0) return applied();
    }

    const addIdx = items
      .map((it, i) => (it.action === 'add' && allowed(it.menuItemId) ? i : -1))
      .filter((i) => i >= 0);

    // 3. Exactly one product added → the note belongs to it.
    if (addIdx.length === 1) {
      const it = items[addIdx[0]];
      it.notes = this.mergeNotes(clean(it.notes), prefixed);
      noteItemIdx.add(addIdx[0]);
      return applied();
    }

    // 5. Several products → do not guess the line; the kitchen reads the order note.
    if (addIdx.length >= 2) {
      extraction.orderNotes = this.mergeNotes(clean(extraction.orderNotes), prefixed);
      return applied();
    }

    // 4. Nothing added: a cart line named in this message, or the only cart line.
    const directKeeps = items
      .map((it, i) => (it.action === 'keep' && allowed(it.menuItemId) &&
        opts.freshCandidates.some((c) => c.menuItemId === it.menuItemId && c.score >= DIRECT_MATCH_SCORE) ? i : -1))
      .filter((i) => i >= 0);
    let targetIdx = directKeeps.length === 1 ? directKeeps[0] : -1;
    const freshNonDraft = opts.freshCandidates.some(
      (c) => c.score >= FRESH_EVIDENCE_SCORE && !draftItems.some((d) => d.menuItemId === c.menuItemId)
    );
    if (
      targetIdx < 0 &&
      draftItems.length === 1 &&
      allowed(draftItems[0].menuItemId) &&
      !freshNonDraft &&
      !items.some((i) => i.action === 'remove')
    ) {
      const d = draftItems[0];
      targetIdx = items.findIndex((i) => i.action === 'keep' && i.menuItemId === d.menuItemId);
      if (targetIdx < 0) {
        items.push({
          menuItemId: d.menuItemId,
          qty: d.qty,
          action: 'keep',
          // Carry the line's options so the required-option check does not re-ask them
          optionSelections: Array.isArray(d.optionsJson)
            ? (d.optionsJson as Array<{ groupName: string; optionName: string }>).map((o) => ({
                groupName: o.groupName,
                optionName: o.optionName,
              }))
            : [],
          extras: [],
          notes: '',
          itemConfidence: 0.9,
        });
        targetIdx = items.length - 1;
      }
    }
    if (targetIdx >= 0) {
      items[targetIdx].notes = this.mergeNotes(clean(items[targetIdx].notes), prefixed);
      noteItemIdx.add(targetIdx);
      // Resolved locally: the note edit must reach the draft instead of the
      // low-confidence / clarification branches.
      extraction.confidence = Math.max(extraction.confidence, CONFIDENCE_THRESHOLD);
      extraction.clarificationQuestion = null;
      return applied();
    }

    return { applied: false, noteItemIdx };
  }

  /** One concrete question that places the special request on a product. */
  private buildSpecialRequestQuestion(
    note: string,
    scope: 'menu' | 'draft',
    freshCandidates: MenuCandidateDto[],
    existingDraft: { items: Array<{ menuItemName: string; menuItemId: string }> } | null
  ): { text: string; names: string[]; ids: string[] } | null {
    if (scope === 'draft') {
      const lines = existingDraft?.items ?? [];
      const names = [...new Set(lines.map((i) => i.menuItemName))];
      if (names.length === 0) return null;
      return {
        text: `Özel isteğinizi (${note}) hangi ürüne ekleyelim: ${names.join(', ')}?`,
        names,
        ids: [...new Set(lines.map((i) => i.menuItemId))],
      };
    }
    const sorted = freshCandidates.slice().sort((a, b) => b.score - a.score);
    if (sorted.length === 0) return null;
    const floor = Math.max(0.15, sorted[0].score * 0.5);
    const picks = sorted.filter((c) => c.score >= floor).slice(0, 3);
    const list = picks
      .map((c) => `${c.name} (${(c.effectivePrice ?? c.basePrice).toFixed(2)} TL)`)
      .join(', ');
    return {
      text: `Özel isteğinizi (${note}) sipariş notuna ekleyeceğim. Hangisini istersiniz: ${list}?`,
      names: picks.map((c) => c.name),
      ids: picks.map((c) => c.menuItemId),
    };
  }

  // ==================== HYBRID AI (Claude) REPLY LAYER ====================

  /**
   * System prompt for Claude reply generation. Reuses the EXACT same menu
   * candidates / existing order / preferences prompt sections as the local
   * extraction path (exported from llm-extractor.service.ts) so both models
   * see identical context. Split for caching: fixed rules (stable) +
   * menu/cart/situation (dynamic); stable + dynamic is the old single prompt.
   */
  private buildClaudeReplySystemPromptParts(opts: {
    candidates: MenuCandidateDto[];
    optionGroups: OptionGroupsMap;
    existingOrderContext?: string;
    customerPreferencesContext?: string;
    situation: string;
  }): { stable: string; dynamic: string } {
    const stable =
      `Sen bir restoranin WhatsApp siparis asistanisin. Musteriye kisa, samimi ve net WhatsApp mesajlari yazarsin.

KURALLAR:
- Musterinin dilinde yaz (varsayilan Turkce).
- Sadece asagidaki menu bilgisine dayan; menu disinda urun veya fiyat uydurma.
- Kisa yaz (1-3 cumle). ASLA emoji kullanma.
- Fiyatlar sabittir: indirim, pazarlik veya "size ozel yapariz" gibi seyler ASLA teklif etme.
- ASLA musteriye "su kelimeyi yaz" gibi talimat verme; cevabin ya bilgi ya da net bir soru olsun.
- Siparisi kendin onaylama veya olusturma; sana verilen DURUM talimatini uygula.
- Yanitin SADECE musteriye gidecek mesaj metni olsun; baslik, aciklama veya JSON ekleme.`;
    const dynamic =
      buildCandidatesPrompt(opts.candidates, opts.optionGroups) +
      buildExistingOrderPromptSection(opts.existingOrderContext) +
      (opts.customerPreferencesContext || '') +
      `\n\nDURUM: ${opts.situation}`;
    return { stable, dynamic };
  }

  /**
   * Convert DB conversation history into an Anthropic-compatible message
   * array (must start with a user turn) ending with the current message.
   */
  private buildClaudeMessages(
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    userText: string
  ): Array<{ role: 'user' | 'assistant'; content: string }> {
    const trimmed = history
      .slice(-8)
      .filter((m) => m.content && m.content.trim().length > 0)
      .map((m) => ({ role: m.role, content: m.content }));
    // Anthropic requires the first message to be a user turn
    while (trimmed.length > 0 && trimmed[0].role !== 'user') trimmed.shift();
    // The incoming message is usually already persisted (= last history
    // entry); only append it when it is not.
    const last = trimmed[trimmed.length - 1];
    if (!last || last.role !== 'user' || last.content !== userText) {
      trimmed.push({ role: 'user', content: userText });
    }
    return trimmed;
  }

  /**
   * Hybrid stage 2 for free-text clarification replies: re-phrase the
   * locally produced clarification with Claude (haiku/sonnet). Keeps the
   * local text on any failure and captures a training sample on success.
   */
  private async applyHybridClarificationReply(opts: {
    tenantId: string;
    conversationId?: string;
    userText: string;
    result: OrchestrationResult;
    route: RouteDecision;
    candidates: MenuCandidateDto[];
    optionGroups: OptionGroupsMap;
    existingOrderContext?: string;
    customerPreferencesContext?: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    intentAnalysis: IntentAnalysis | null;
    /** An open special request: the rewrite must mention it and ask only about `names` */
    specialRequest?: { note: string; names: string[] | null };
  }): Promise<void> {
    try {
      const choice = opts.route.model === 'sonnet' ? ('sonnet' as const) : ('haiku' as const);
      let situation = `Sistem su netlestirme ihtiyacini belirledi: "${opts.result.clarificationQuestion}". Musteriye bu netlestirmeyi kendi dilinde, dogal ve kisa bir mesajla sor.`;
      const names = opts.specialRequest?.names ?? [];
      if (opts.specialRequest) {
        situation +=
          ` Musterinin ozel istegi "${opts.specialRequest.note}" siparise not olarak eklenecek; bunu kisaca belirt.` +
          (names.length > 0 ? ` SADECE su urunleri sor: ${names.join(', ')}.` : '') +
          ' Baska urun veya fiyat uydurma.';
      }
      situation += ' "Gorevlimiz kontrol edecek", "temsilci", "size donecegiz" gibi ifadeler ASLA kullanma.';
      if (opts.conversationId && (await customerLanguageService.get(opts.conversationId)) === 'en') {
        situation += ' Musteri Ingilizce yaziyor: mesaji INGILIZCE yaz (urun adlari menudeki gibi kalsin).';
      }
      const systemParts = this.buildClaudeReplySystemPromptParts({
        candidates: opts.candidates,
        optionGroups: opts.optionGroups,
        existingOrderContext: opts.existingOrderContext,
        customerPreferencesContext: opts.customerPreferencesContext,
        situation,
      });
      const system = systemParts.stable + systemParts.dynamic;
      const messages = this.buildClaudeMessages(opts.history, opts.userText);
      const reply = await claudeClientService.generateReply({ choice, system, systemParts, messages });
      if (!reply) return; // Claude failed → keep the local clarification text

      // Guard rails: a "staff will get back to you" promise is exactly what
      // left customers waiting in silence, and a special-request question that
      // lost the product names is no longer answerable — keep the local text.
      const foldedReply = foldTr(reply.text);
      if (['gorevlimiz', 'temsilci', 'size donecegiz', 'donus yapacagiz', 'size donus'].some((p) => foldedReply.includes(p))) {
        logger.warn({ tenantId: opts.tenantId }, 'Hybrid reply promised a staff hand-off, keeping local text');
        return;
      }
      if (names.length > 0 && !names.some((n) => foldedReply.includes(foldTr(n)))) {
        return;
      }

      opts.result.clarificationQuestion = reply.text;

      // Flywheel: every hybrid reply is a teacher sample (fire-and-forget)
      trainingCaptureService.capture({
        tenantId: opts.tenantId,
        source: choice === 'sonnet' ? 'claude-sonnet' : 'claude-haiku',
        model: reply.model,
        intentAnalysis: opts.intentAnalysis,
        system,
        history: messages.slice(0, -1),
        userMessage: opts.userText,
        assistantReply: reply.text,
      });
    } catch (error) {
      logger.warn({ error }, 'Hybrid clarification reply failed, keeping local text');
    }
  }

  /**
   * Build existing order context string for LLM prompt
   */
  private buildExistingOrderContext(draft: any): string {
    if (!draft || !draft.items || draft.items.length === 0) return '';

    const lines = draft.items.map((item: any) => {
      let line = `- ${item.qty}x ${item.menuItemName} [${item.menuItemId}]`;
      if (item.optionsJson && Array.isArray(item.optionsJson) && item.optionsJson.length > 0) {
        const optionNames = item.optionsJson.map((o: any) => o.optionName || o.groupName).join(', ');
        line += ` (${optionNames})`;
      }
      if (item.notes) {
        line += ` - Not: ${item.notes}`;
      }
      return line;
    });

    return lines.join('\n');
  }

  /**
   * Get the last order intent for this conversation (for follow-up context)
   */
  private async getLastOrderIntent(tenantId: string, conversationId: string) {
    return prisma.orderIntent.findFirst({
      where: { tenantId, conversationId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Get recent conversation history for LLM context
   */
  private async getConversationHistory(
    conversationId: string
  ): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
    const messages = await prisma.message.findMany({
      where: {
        conversationId,
        kind: 'TEXT',
        text: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      take: 12,
    });

    return messages
      .reverse()
      .map((m) => ({
        role: m.direction === 'IN' ? ('user' as const) : ('assistant' as const),
        content: m.text!,
      }));
  }

  /**
   * Save order intent to database
   */
  private async saveOrderIntent(
    tenantId: string,
    conversationId: string,
    messageId: string,
    extraction: LlmExtractionResponse,
    candidateIds?: string[],
    meta?: Record<string, unknown>
  ) {
    // Save candidate IDs alongside extraction data for follow-up context
    const extractionWithCandidates = {
      ...extraction,
      _candidateIds: candidateIds || [],
      ...(meta || {}),
    };

    return prisma.orderIntent.create({
      data: {
        tenantId,
        conversationId,
        lastUserMessageId: messageId,
        extractedJson: extractionWithCandidates as any,
        confidence: extraction.confidence,
        needsClarification:
          extraction.confidence < CONFIDENCE_THRESHOLD ||
          !!extraction.clarificationQuestion,
        clarificationQuestion: extraction.clarificationQuestion,
      },
    });
  }

  /**
   * Check for missing required option groups on extracted items.
   * Returns list of items with missing required selections.
   */
  private findMissingRequiredOptions(
    items: LlmExtractedItem[],
    optionGroups: OptionGroupsMap,
    candidates: Array<{ menuItemId: string; name: string }>
  ): Array<{ itemName: string; groupName: string; minSelect: number; maxSelect: number | null; selectedCount: number; options: Array<{ name: string; priceDelta: number }> }> {
    const missing: Array<{ itemName: string; groupName: string; minSelect: number; maxSelect: number | null; selectedCount: number; options: Array<{ name: string; priceDelta: number }> }> = [];

    for (const item of items) {
      // 'keep' is a line already in the cart: its steps were asked when it was
      // added. Echoed back without options it opened a phantom "1. Eko Pizza
      // Seçimi" for a finished 4'lü pack and every later message was lost.
      if (item.action === 'remove' || item.action === 'keep' || item.action === 'set') continue;
      const groups = optionGroups.get(item.menuItemId);
      if (!groups) continue;

      const candidate = candidates.find((c) => c.menuItemId === item.menuItemId);
      const itemName = candidate?.name || item.menuItemId;

      for (const group of groups) {
        if (!group.required) continue;

        const selections = item.optionSelections.filter(
          (s) => s.groupName.toLowerCase() === group.name.toLowerCase()
        );
        const minNeeded = (group as any).minSelect || 1;

        if (selections.length < minNeeded) {
          missing.push({
            itemName,
            groupName: group.name,
            minSelect: minNeeded,
            maxSelect: (group as any).maxSelect || null,
            selectedCount: selections.length,
            options: group.options.map((o) => ({ name: o.name, priceDelta: o.priceDelta })),
          });
        }
      }
    }

    return missing;
  }

  /**
   * Resolve option price deltas for an extracted item.
   * Returns the total price delta from selected options.
   */
  private resolveOptionDeltas(
    item: LlmExtractedItem,
    optionGroups: OptionGroupsMap
  ): { totalDelta: number; resolvedOptions: Array<{ groupName: string; optionName: string; priceDelta: number }> } {
    let totalDelta = 0;
    const resolvedOptions: Array<{ groupName: string; optionName: string; priceDelta: number }> = [];

    const groups = optionGroups.get(item.menuItemId);
    if (!groups || item.optionSelections.length === 0) {
      return { totalDelta, resolvedOptions };
    }

    const perGroup = new Map<string, number>();
    // The prompt renders options as "ekstra cheddar +60TL": the model copied the
    // price into the name, the option was not found and the +60 TL was lost.
    const plain = (n: string) =>
      foldTr(n).replace(/\(?\s*\+\s*\d+(?:[.,]\d+)?\s*tl\s*\)?/g, ' ').replace(/\s*\(varsayilan\)/g, ' ').replace(/\s+/g, ' ').trim();
    for (const selection of item.optionSelections) {
      const group =
        groups.find((g) => g.name.toLowerCase() === selection.groupName.toLowerCase()) ??
        groups.find((g) => plain(g.name) === plain(selection.groupName)) ??
        groups.find((g) => g.options.some((o) => plain(o.name) === plain(selection.optionName)));
      if (group) {
        // Never more picks than the group allows (a 2'li got 4 pizzas: the
        // model repeated choices already on the line, 28.11 copy-env run).
        const cap = (group as any).maxSelect || (group as any).minSelect || (group.type === 'SINGLE' ? 1 : 0);
        const used = perGroup.get(group.name) ?? 0;
        if (cap > 0 && used >= cap) continue;
        perGroup.set(group.name, used + 1);
        const option =
          group.options.find((o) => o.name.toLowerCase() === selection.optionName.toLowerCase()) ??
          group.options.find((o) => plain(o.name) === plain(selection.optionName));
        if (option) {
          totalDelta += option.priceDelta;
          resolvedOptions.push({
            groupName: group.name,
            optionName: option.name,
            priceDelta: option.priceDelta,
          });
        } else {
          // Option not found by exact match, try fuzzy
          resolvedOptions.push({
            groupName: selection.groupName,
            optionName: selection.optionName,
            priceDelta: 0,
          });
        }
      } else {
        resolvedOptions.push({
          groupName: selection.groupName,
          optionName: selection.optionName,
          priceDelta: 0,
        });
      }
    }

    return { totalDelta, resolvedOptions };
  }

  /**
   * Generate a unique key for an order item (menuItemId + sorted options hash)
   * Used for deduplication and merging
   */
  private itemKey(menuItemId: string, optionsJson: any): string {
    if (!optionsJson || !Array.isArray(optionsJson) || optionsJson.length === 0) {
      return menuItemId;
    }
    const sorted = [...optionsJson]
      .sort((a, b) => `${a.groupName}:${a.optionName}`.localeCompare(`${b.groupName}:${b.optionName}`))
      .map((o) => `${o.groupName}:${o.optionName}`)
      .join('|');
    const hash = crypto.createHash('md5').update(sorted).digest('hex').slice(0, 8);
    return `${menuItemId}:${hash}`;
  }

  /**
   * Merge order/item notes without ever repeating the same note.
   *
   * ROOT CAUSE this fixes: the existing draft's notes are rendered into the
   * LLM prompt ("MEVCUT SIPARIS: ... - Not: Bol peynir") and the model echoes
   * them back on every turn. The old code blindly concatenated, so the note
   * length doubled each turn (L -> 2L -> 4L ...); 7 turns produced the
   * observed 128 repetitions.
   *
   * Rules: the same note appears once, DIFFERENT notes are all preserved, and
   * the result is capped so a runaway model cannot blow up the kitchen ticket.
   */
  private mergeNotes(existing: string | null | undefined, incoming?: string | null): string | null {
    const seen = new Set<string>();
    const out: string[] = [];

    for (const part of `${existing ?? ''},${incoming ?? ''}`.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      // Turkish-aware dedup key (İ/I/ı/i collapse to the same letter)
      const key = trimmed
        .toLocaleLowerCase('tr')
        .replace(/̇/g, '')
        .replace(/ı/g, 'i')
        .replace(/\s+/g, ' ')
        // "Ozel istek: Sadece mozerella" and an echoed "Sadece mozerella" are the same note
        .replace(/^ozel istek:\s*/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }

    if (out.length === 0) return null;

    let merged = out.join(', ');
    if (merged.length > MAX_NOTES_LENGTH) {
      merged = merged.substring(0, MAX_NOTES_LENGTH).replace(/,\s*[^,]*$/, '');
    }
    return merged || null;
  }

  /**
   * Create or update draft order with smart merge logic.
   * Handles action: 'add', 'remove', 'keep' from LLM extraction.
   */
  async createDraftOrder(
    tenantId: string,
    conversationId: string,
    extraction: LlmExtractionResponse,
    candidates: Array<{ menuItemId: string; name: string; basePrice: number; effectivePrice?: number }>,
    optionGroups: OptionGroupsMap,
    existingDraft?: any,
    /** Indices of extracted items that carry a special-request note */
    noteItemIdx?: Set<number>
  ) {
    // If all items are 'keep' or no items, nothing to do
    const actionItems = extraction.items.filter((i) => i.action !== 'keep');
    if (extraction.items.length === 0) return null;
    const noteKey = (notes: string | null | undefined) =>
      crypto.createHash('md5').update(foldTr(notes || '').replace(/^ozel istek:\s*/, '').trim()).digest('hex').slice(0, 6);

    // Build a map of existing items (from the draft order) keyed by itemKey
    const existingItemsMap = new Map<string, {
      menuItemId: string;
      menuItemName: string;
      qty: number;
      unitPrice: number;
      optionsJson: any;
      extrasJson: any;
      notes: string | null;
    }>();

    if (existingDraft?.items) {
      for (const [i, item] of (existingDraft.items as any[]).entries()) {
        let key = this.itemKey(item.menuItemId, item.optionsJson);
        // A special-request line lives next to a plain line of the same
        // product; without a distinct key one would overwrite the other.
        if (existingItemsMap.has(key)) key = `${key}:n:${noteKey(item.notes)}:${i}`;
        existingItemsMap.set(key, {
          menuItemId: item.menuItemId,
          menuItemName: item.menuItemName,
          qty: item.qty,
          unitPrice: Number(item.unitPrice),
          optionsJson: item.optionsJson,
          extrasJson: item.extrasJson,
          notes: item.notes,
        });
      }
    }

    // Process each extracted item based on action
    for (const [idx, item] of extraction.items.entries()) {
      const candidate = candidates.find((c) => c.menuItemId === item.menuItemId);
      if (!candidate) continue;

      const action = item.action || 'add';

      // Resolve option price deltas
      const { totalDelta, resolvedOptions } = this.resolveOptionDeltas(item, optionGroups);
      const unitPrice = (candidate.effectivePrice ?? candidate.basePrice) + totalDelta;
      const optionsJson = resolvedOptions.length > 0 ? resolvedOptions : null;
      const extrasJson = item.extras.length > 0 ? item.extras : null;
      let key = this.itemKey(item.menuItemId, optionsJson);

      if (action === 'add') {
        let existing = existingItemsMap.get(key);
        // "1 Italiano Yarim" then "1 Italiano Yarim sadece mozzarella" must stay
        // two lines — merging would put the note on both sandwiches.
        if (existing && noteItemIdx?.has(idx) && noteKey(existing.notes) !== noteKey(item.notes)) {
          key = `${key}:n:${noteKey(item.notes)}`;
          existing = existingItemsMap.get(key);
        }
        if (existing) {
          // Same item+options → increase qty
          existing.qty += item.qty;
          existing.unitPrice = unitPrice; // Update price in case options changed
          if (item.notes === '__CLEAR__') {
            existing.notes = null;
          } else if (item.notes) {
            // Merge (not overwrite): a second note on the same line must not
            // erase the first one, and a repeated note must not duplicate.
            existing.notes = this.mergeNotes(existing.notes, item.notes);
          }
          if (extrasJson) {
            existing.extrasJson = extrasJson;
          }
        } else {
          // New item — dedup inside the incoming string too, in case the model
          // emitted "Bol peynir, Bol peynir" in one shot.
          existingItemsMap.set(key, {
            menuItemId: item.menuItemId,
            menuItemName: candidate.name,
            qty: item.qty,
            unitPrice,
            optionsJson,
            extrasJson,
            notes: item.notes === '__CLEAR__' ? null : this.mergeNotes(null, item.notes),
          });
        }
      } else if (action === 'set') {
        // New TOTAL quantity of a cart line ("pepperoniyi 3 yapın": 3, not 2 + 3).
        const existing =
          existingItemsMap.get(key) ?? [...existingItemsMap.values()].find((v) => v.menuItemId === item.menuItemId);
        if (existing) {
          existing.qty = Math.max(1, item.qty);
          if (item.notes === '__CLEAR__') existing.notes = null;
          else if (item.notes) existing.notes = this.mergeNotes(existing.notes, item.notes);
        } else {
          existingItemsMap.set(key, {
            menuItemId: item.menuItemId,
            menuItemName: candidate.name,
            qty: Math.max(1, item.qty),
            unitPrice,
            optionsJson,
            extrasJson,
            notes: item.notes === '__CLEAR__' ? null : this.mergeNotes(null, item.notes),
          });
        }
      } else if (action === 'remove') {
        // Try to find and remove the item
        // First try exact key match
        if (existingItemsMap.has(key)) {
          existingItemsMap.delete(key);
        } else {
          // Try matching by menuItemId only (if customer says "kolayi cikar" without specifying options)
          for (const [k, v] of existingItemsMap) {
            if (v.menuItemId === item.menuItemId) {
              existingItemsMap.delete(k);
              break;
            }
          }
        }
      }
      // action === 'keep' → preserve item, but apply notes/extras if LLM provided them
      if (action === 'keep') {
        // Find the existing item to update notes/extras (e.g. "sogansiz" on existing burger)
        const existingByKey = existingItemsMap.get(key);
        const existingItem = existingByKey ||
          [...existingItemsMap.values()].find((v) => v.menuItemId === item.menuItemId);
        if (existingItem) {
          if (item.notes === '__CLEAR__') {
            // Special marker: clear notes from this item
            existingItem.notes = null;
          } else if (item.notes) {
            existingItem.notes = this.mergeNotes(existingItem.notes, item.notes);
          }
          if (extrasJson) {
            existingItem.extrasJson = extrasJson;
          }
        }
      }
    }

    // Build final order items array. A bundle with required steps ordered N
    // times and not configured yet becomes N lines of 1: each pack gets its own
    // choices ("3'lü makarna menüden iki tane ama ikisi farklı" — one 2x line
    // took both packs' picks, 28.11 copy-env run).
    const finalItems = Array.from(existingItemsMap.values()).flatMap((it) => {
      const needsSteps = optionGroups.get(it.menuItemId)?.some((g) => g.required);
      const configured = Array.isArray(it.optionsJson) && it.optionsJson.length > 0;
      return needsSteps && !configured && it.qty > 1
        ? Array.from({ length: Math.min(it.qty, 20) }, () => ({ ...it, qty: 1 }))
        : [it];
    });

    if (finalItems.length === 0) {
      // All items removed → delete draft if exists
      if (existingDraft) {
        await prisma.orderItem.deleteMany({ where: { orderId: existingDraft.id } });
        await prisma.order.delete({ where: { id: existingDraft.id } });
      }
      return null;
    }

    // Calculate total price
    const totalPrice = finalItems.reduce(
      (sum, item) => sum + item.unitPrice * item.qty,
      0
    );

    if (existingDraft) {
      // Update existing draft with merged items
      await prisma.orderItem.deleteMany({
        where: { orderId: existingDraft.id },
      });

      await prisma.order.update({
        where: { id: existingDraft.id },
        data: {
          totalPrice,
          ...(extraction.orderNotes === '__CLEAR__'
            ? { notes: null }
            : extraction.orderNotes
              ? { notes: this.mergeNotes(existingDraft.notes, extraction.orderNotes) }
              : {}),
          items: {
            create: finalItems.map((item) => ({
              menuItemId: item.menuItemId,
              menuItemName: item.menuItemName,
              qty: item.qty,
              unitPrice: item.unitPrice,
              optionsJson: item.optionsJson,
              extrasJson: item.extrasJson,
              notes: item.notes,
            })),
          },
        },
      });

      return prisma.order.findUnique({
        where: { id: existingDraft.id },
        include: { items: true },
      });
    } else {
      // Create new draft
      return prisma.order.create({
        data: {
          tenantId,
          conversationId,
          status: 'DRAFT',
          totalPrice,
          notes:
            extraction.orderNotes && extraction.orderNotes !== '__CLEAR__'
              ? this.mergeNotes(null, extraction.orderNotes)
              : null,
          items: {
            create: finalItems.map((item) => ({
              menuItemId: item.menuItemId,
              menuItemName: item.menuItemName,
              qty: item.qty,
              unitPrice: item.unitPrice,
              optionsJson: item.optionsJson,
              extrasJson: item.extrasJson,
              notes: item.notes,
            })),
          },
        },
        include: { items: true },
      });
    }
  }

  /**
   * Generate confirmation message for order using template (no LLM call)
   */
  generateConfirmationMessage(order: any): string {
    const items = order.items.map((item: any) => {
      const options: string[] = [];
      if (item.optionsJson && Array.isArray(item.optionsJson)) {
        for (const opt of item.optionsJson) {
          options.push(opt.optionName || opt.groupName);
        }
      }
      return {
        name: item.menuItemName,
        qty: item.qty,
        options,
        price: Number(item.unitPrice) * item.qty,
        notes: item.notes || null,
      };
    });

    const totalPrice = Number(order.totalPrice);

    // The written-address flag ("Konum paylasilmadi - ...") is for staff; the
    // customer summary must not show it (the flow's buildOrderSummary strips it too).
    return llmExtractorService.generateSimpleSummary(items, totalPrice, stripTypedAddressNote(order.notes));
  }

  /**
   * Get order intents for a conversation
   */
  async getOrderIntents(
    tenantId: string,
    conversationId: string
  ): Promise<OrderIntentDto[]> {
    const intents = await prisma.orderIntent.findMany({
      where: { tenantId, conversationId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    return intents.map((i) => this.mapOrderIntentToDto(i));
  }

  /**
   * Submit agent feedback on order intent
   */
  async submitFeedback(
    tenantId: string,
    intentId: string,
    feedback: 'correct' | 'incorrect'
  ): Promise<void> {
    await prisma.orderIntent.update({
      where: { id: intentId, tenantId },
      data: { agentFeedback: feedback },
    });

    logger.info({ tenantId, intentId, feedback }, 'Order intent feedback submitted');
  }

  /**
   * Map OrderIntent to DTO
   */
  private mapOrderIntentToDto(intent: any): OrderIntentDto {
    return {
      id: intent.id,
      tenantId: intent.tenantId,
      conversationId: intent.conversationId,
      lastUserMessageId: intent.lastUserMessageId,
      extractedJson: intent.extractedJson as ExtractedOrderData,
      confidence: intent.confidence,
      needsClarification: intent.needsClarification,
      clarificationQuestion: intent.clarificationQuestion,
      agentFeedback: intent.agentFeedback as 'correct' | 'incorrect' | null,
      createdAt: intent.createdAt.toISOString(),
    };
  }
}

export const nluOrchestratorService = new NluOrchestratorService();
