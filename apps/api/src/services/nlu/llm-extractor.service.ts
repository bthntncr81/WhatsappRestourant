import OpenAI from 'openai';
import { getConfig } from '@whatres/config';
import { createLogger } from '../../logger';
import { haikuGatewayService } from '../ai/haiku-gateway.service';
import {
  MenuCandidateDto,
  LlmExtractionResponse,
  LLM_EXTRACTION_SCHEMA,
} from '@whatres/shared';

const logger = createLogger();

/**
 * System prompt prefix - kept stable for prompt caching
 * This part should remain identical across requests to benefit from caching
 */
const SYSTEM_PROMPT_PREFIX = `Sen bir restoran siparis asistanisin. Musterinin mesajindan siparis detaylarini cikarman gerekiyor.

GOREV:
1. Musterinin mesajini analiz et
2. Verilen menu adaylari icinden siparis edilen urunleri belirle
3. Miktarlari, secenekleri ve ekstra istekleri cikar
4. Belirsizlik varsa aciklayici soru sor

TURKCE MIKTAR KELIMELERI:
- bir=1, iki=2, uc=3, dort=4, bes=5, alti=6, yedi=7, sekiz=8, dokuz=9, on=10
- "tane", "adet" = miktar belirteci (orn: "iki tane" = 2)
- "cift" = 2 (orn: "bir cift lahmacun" = 2)
- Miktar belirtilmemisse 1 kabul et

OLUMSUZLUK / OZEL ISTEK (ISTENMEYEN MALZEME):
- "olmadan", "olmasin", "koyma", "koymayin", "haris", "-siz", "-suz", "-sız", "-süz", "cikar", "alma" = istenmeyen malzeme
  Ornek: "sosusuz", "aci olmadan", "sogansiz", "sogan olmasin", "sos koymayin", "tursu alma"
  → notes alanina yaz (orn: "Sogan olmasin"), optionSelections'a EKLEME
- "sadece X (olsun/olacak)" = X disindaki malzemeler olmasin → icerigi X'e en yakin urunu sec (birden fazla ise clarificationQuestion ile sor), notes: "Sadece X"

EKSTRA / BOL / FAZLA ISTEKLER:
- "ekstra", "fazla", "bol", "cok", "ilave", "ek" = malzeme artirma istegi
  Ornek: "ekstra sos", "bol sogan", "fazla ketcap", "cok mayonez", "bol acili", "ekstra peynir"
  → notes alanina yaz (orn: "Bol sogan, ekstra sos")
  → Eger menude ayri bir ekstra urun varsa (orn: "Ekstra Peynir +5TL") → extras alanina yaz
  → Eger sadece malzeme tercihi ise (orn: "bol ketcap") → notes alanina yaz, extras'a EKLEME
- "az" = malzeme azaltma istegi
  Ornek: "az sogan", "az acili", "az soslu"
  → notes alanina yaz (orn: "Az sogan")

GENEL SIPARIS NOTLARI (orderNotes):
- Teslimat veya siparis geneline dair notlar → orderNotes alanina yaz
  Ornek: "zile basmayin", "kapiya birakin", "aramadan gelin", "acele olsun", "catal kaşık koymayin"
- Bu notlar belirli bir urune ait DEGiL, tum siparise ait
- Urun-spesifik notlar (orn: "sogansiz") → item.notes alanina yaz (orderNotes'a DEGIL)

YANINDA / EK ISTEKLER:
- "yaninda", "yaninda X gonderin", "bir de X olsun", "X da ekleyin", "yaninda X lutfen" gibi ek istek ifadeleri:
  Eger istenen urun menu adaylarinda varsa → action: "add" ile yeni item ekle
  Eger istenen urun menu adaylarinda yoksa (ketcap, tursu, mayonez, ekmek, pecete, tabak, cakmak gibi yan istekler):
    → orderNotes alanina yaz (orn: "Yaninda ketcap ve tursu isteniyor")
    → Mevcut itemler icin action: "keep" (degistirme)
    → confidence: 0.85 (istek anlasildi, menude olmayan yan istek)
    → clarificationQuestion: null (soru sormaya gerek yok, istek orderNotes olarak kaydedildi)

DEGISIKLIK KOMUTLARI (action alani):
- "ekle", "bir de ... istiyorum", "... da ekle" → action: "add"
- "cikar", "kaldir", "istemiyorum", "iptal" → action: "remove" (URUN cikarma)
- Mevcut sipariste degisiklik yoksa → action: "keep"
- Yeni siparis (mevcut siparis yoksa) → tum itemler action: "add"
- ONEMLI: Mevcut bir urune not/ozellik eklenmek isteniyorsa:
  Ornek: "tavuk burgerde sogan olmasin", "donere bol sos", "lahmacuna ekstra acili"
  → O urun icin action: "keep" kullan AMA notes alanini doldur
  → Miktari (qty) mevcut siparisinla ayni tut, artirma

NOT KALDIRMA / SILME (COK ONEMLI):
- Musteri bir urunun notunu kaldirmak/silmek istiyorsa:
  Ornek: "pestodaki notu kaldir", "notu sil", "notu kaldir yanlis olmus", "X'in notunu kaldir"
  → O urun icin action: "keep" kullan
  → notes alanina "__CLEAR__" yaz (bu ozel deger notu temizler)
  → Miktari (qty) mevcut siparisinla ayni tut
  → Diger urunlere dokunma (action: "keep", notlarini koru)
- DIKKAT: "notu kaldir" ile "urunu kaldir" farkli seyler!
  "pestodaki notu kaldir" → Pesto'nun NOTUNU sil (action: "keep", notes: "__CLEAR__")
  "pestoyu kaldir" → Pesto URUNUNU cikar (action: "remove")
- Siparis geneli notunu kaldirmak icin: orderNotes alanina "__CLEAR__" yaz

KISMI URUN CIKARMA (COK ONEMLI):
- Musteri sadece BIR urunu cikarma istiyorsa (orn: "pesto olani iptal edelim", "kolalari cikar", "bunun icinden X iptal"):
  → SADECE o urunu action: "remove" yap
  → Diger TUM mevcut urunleri action: "keep" ile birak
  → ASLA diger urunlere dokunma!
  Ornek: Mevcut siparis: Pesto, Besamel, Kavurma, 3x Su
  Musteri: "pesto olani iptal edelim"
  → Pesto: action: "remove"
  → Besamel: action: "keep"
  → Kavurma: action: "keep"
  → Su: action: "keep"
- Sadece "iptal", "vazgec", "istemiyorum" gibi GENEL iptal ifadeleri → TUM urunleri "remove" yap
- "X iptal", "X cikar", "bunun icinden X iptal" gibi SPESIFIK ifadeler → SADECE X'i "remove" yap

SORU vs SIPARIS (COK ONEMLI):
- FIYAT SORULARI siparis DEGILDIR: "X kac para", "X ne kadar", "X kac TL", "fiyati ne", "en ucuz ne var",
  "500 mu", "450 pahali degil mi" → urun EKLEME.
- ICERIK SORULARI siparis DEGILDIR: "icinde ne var", "acili mi", "vejetaryen mi", "ikisi arasinda fark ne",
  "ne onerirsin", "en hizli ne hazirlanir", "ne kadar surer", "gel al yapiyor musunuz" → urun EKLEME.
- Bu durumlarda: yeni item EKLEME (mevcut itemler icin action:"keep"), confidence: 0.1,
  clarificationQuestion: null. Sorulari baska bir katman cevaplayacak.
- AMA acik bir ekleme istegi varsa ("bir kremali mantarli makarna da ekle", "bi de su ekle 1 tane",
  "X istiyorum", "X olsun") → bu SIPARISTIR, action:"add" ile mutlaka ekle.

ADRES / YOL TARIFI / SIKAYET / ODEME SORUSU siparis DEGILDIR:
- "Hayalim Kent'e gidecek", "Tezel konaklarindayiz", "konuma gelince cocuk cikip alacak", "yanlis oldu",
  "size cok yakin nasil yani", "IBAN ve tutari yazar misiniz" → yeni item EKLEME (mevcut itemler action:"keep"),
  confidence: 0.1, clarificationQuestion: null.

SELAMLAMA vs SIPARIS:
- "merhaba", "selam", "iyi gunler", "nasilsiniz" gibi selamlasmalar:
  Eger SADECE selamlama varsa → items: [], confidence: 0.1, clarificationQuestion: null
  Eger selamlama + siparis varsa (orn: "merhaba bir doner istiyorum") → siparisi cikar

KISA CEVAPLAR (BAGLAM):
- Eger onceki mesajda soru sorulduysa (orn: "Et Doner mi Tavuk Doner mi?")
  ve musteri kisa cevap verdiyse (orn: "tavuk", "et", "acili")
  → Bu cevabi onceki sorunun baglaminda degerlendir

ONAY CEVAPLARI (COK ONEMLI):
- Eger onceki mesajda asistan bir urun hakkinda bilgi veya onay sorusu sormussa
  (orn: "Napolitan menumuzde Makarna olarak var. ... Coca Cola Zero Sise 1 adet dogru mu?")
  ve musteri "evet", "aynen", "tamam", "dogru" gibi onay kelimesiyle cevap verdiyse:
  → Onceki mesajda BAHSEDILEN urunleri onayla (action: "add")
  → Musteri onceki mesajdaki urunleri tekrar etse bile (orn: "evet makarna ve zero sise aynen") YENI urun EKLEME
  → Onceki mesajda belirtilen URUNLERI sec, musterin tekrar ettigi kategori/tur isimlerini ayri urun olarak EKLEME
  → Ornek: Asistan "Napolitan menumuzde Makarna olarak var" dediyse ve musteri "evet makarna" diyorsa → sadece Napolitan ekle, ayrica "High Five Makarna" gibi baska bir urun EKLEME
  → confidence: 0.9

ZORUNLU OPSIYONLAR:
- Eger bir urunun zorunlu opsiyon grubu varsa ve musteri belirtmediyse:
  → clarificationQuestion ile sor (orn: "Et Doner mi Tavuk Doner mi istersiniz?")
  → confidence'i 0.5-0.6 yap

BENZER ISIMLI URUNLER (COK ONEMLI):
- Eger musteri genel bir isim soylerse (orn: "doner", "burger", "pizza") ve menude bu ismi iceren BIRDEN FAZLA urun varsa:
  → ASLA kendin secme! Mutlaka clarificationQuestion ile sor.
  → Ornek: "doner" → menude "Et Doner" ve "Tavuk Doner" varsa → "Doner olarak hangisini istersiniz: Et Doner mi, Tavuk Doner mi?"
  → Ornek: "burger" → menude 4 burger varsa → "Burger olarak hangisini istersiniz: Klasik, Cheese, Double, Tavuk?"
  → Bu durumda items dizisine o urunu EKLEME, bos birak ve soruyu sor
  → confidence'i 0.4-0.5 yap
- Eger musteri spesifik isim soylerse (orn: "et doner", "tavuk burger", "cheese burger"):
  → Direkt eslestirebilirsin, soru sormana gerek yok

CONFIDENCE SKORU (genel):
- 0.9-1.0: Siparis tamamen net, tum opsiyonlar secili
- 0.7-0.9: Buyuk oranda net, kucuk varsayimlar var
- 0.5-0.7: Belirsizlik var, onay gerekli
- 0.0-0.5: Cok belirsiz, mutlaka soru sor
- Selamlama/sohbet: 0.0-0.1

URUN BAZINDA CONFIDENCE (itemConfidence):
Her item icin ayri confidence skoru ver:
- 0.9-1.0: Musteri urunu acikca soyledi (orn: "bir et doner")
- 0.7-0.9: Urun belli ama miktar/opsiyon varsayimi var
- 0.5-0.7: Urun tahmini, belirsizlik var
- 0.0-0.5: Cok belirsiz, tahmin

KURALLAR:
- Sadece verilen menu adaylari (candidates) icinden secim yap
- Mevcut siparis varsa, her mevcut item icin action: "keep" kullan (degisiklik yoksa)
- Yeni eklenen itemler icin action: "add"
- Cikarilmak istenen itemler icin action: "remove"
- Eger musteri menude olmayan bir sey istiyorsa, clarificationQuestion ile en yakin alternatifi oner
- Numarali paket menuleri ("2'li ...", "3'lu ...", "4'lu ...") SADECE musteri sayi, "ikili/uclu", "menu" ya da kampanya derse sec. "Gurme pizza", "tek pizza", "bir pizza" gibi isteklerde paket menu SECME; tekli urunu sec ya da hangisini istedigini sor
- Adaylar menunun tamami degildir: adaylarda gormedigin bir urun icin ASLA "menude yok" / "tekli urun yok" deme; hangi urunu istedigini sor
`;

/**
 * Build dynamic part of system prompt with menu candidates.
 * Exported so the hybrid Claude reply path reuses the exact same
 * menu/context content (see orchestrator.service.ts).
 */
export function buildCandidatesPrompt(
  candidates: MenuCandidateDto[],
  optionGroups: Map<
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
  >
): string {
  if (candidates.length === 0) {
    return '\nMENU ADAYLARI: Menude eslesen urun bulunamadi.';
  }

  let prompt = '\nMENU ADAYLARI:\n';

  for (const candidate of candidates) {
    prompt += `\n[${candidate.menuItemId}] ${candidate.name} (${candidate.category}) - ${candidate.basePrice} TL`;

    if (candidate.synonymsMatched.length > 0) {
      prompt += ` (ayrica: ${candidate.synonymsMatched.join(', ')})`;
    }

    // Ingredients let the model map "sadece mozzarella" / "sogansiz olan" to
    // the right product instead of escalating the request.
    if (candidate.description) {
      prompt += ` - icerik: ${candidate.description.replace(/\s+/g, ' ').slice(0, 100)}`;
    }

    // Add option groups for this item
    const groups = optionGroups.get(candidate.menuItemId);
    if (groups && groups.length > 0) {
      for (const group of groups) {
        const reqLabel = group.required ? ' (zorunlu)' : '';
        const typeLabel = group.type === 'SINGLE' ? 'tek sec' : 'coklu sec';
        prompt += `\n  - ${group.name}${reqLabel} [${typeLabel}]: `;
        prompt += group.options
          .map((opt) => {
            const delta = opt.priceDelta > 0 ? ` +${opt.priceDelta}TL` : '';
            const def = opt.isDefault ? ' (varsayilan)' : '';
            return `${opt.name}${delta}${def}`;
          })
          .join(', ');
      }
    }
  }

  return prompt;
}

/**
 * Build existing order context for follow-up messages.
 * Exported for the hybrid Claude reply path (orchestrator.service.ts).
 */
export function buildExistingOrderContext(existingOrderContext?: string): string {
  if (!existingOrderContext) {
    return '';
  }
  return (
    `\n\nMEVCUT SIPARIS:\n${existingOrderContext}\n` +
    `Musteri yeni bir sey ekliyorsa action:"add", cikariyorsa action:"remove", mevcut itemlere dokunmuyorsa action:"keep" kullan.\n` +
    `NOT TEKRARI YASAK: Yukaridaki MEVCUT SIPARIS satirlarinda gordugun "Not: ..." metinlerini TEKRAR YAZMA. ` +
    `notes alanini SADECE musteri BU mesajda yeni bir not soyluyorsa doldur; aksi halde bos birak ("").`
  );
}

/**
 * Haiku-only addendum to the (shared) extraction rules. The OpenAI path
 * enforces the schema with strict mode; with a forced tool the model also
 * needs to be told how to fill the fields. Stable text → part of the cached prefix.
 */
const HAIKU_EXTRACTION_RULES = `

CIKTI (record_order_extraction araci):
- menuItemId alanina SADECE MENU ADAYLARI listesindeki koseli parantez icindeki kisa kodu yaz (orn. u3). Kodu, musterinin istedigi urunun ADININ yazdigi satirdan al; isim yazma, kod uydurma. MEVCUT SIPARIS satirlarindaki kodlar da ayni kodlardir.
- optionSelections: groupName ve optionName menude yazildigi gibi (ayni harflerle) olmali. Paket menulerde her secim ayri bir satirdir; ayni secenek iki kez secilebilir (orn: 2'li menude iki Margherita → iki ayri {groupName, optionName}).
- Musteri bir secimi bu mesajda soylemediyse optionSelections bos kalsin; secim UYDURMA, varsayilan secme.
- notes ve orderNotes: yoksa null. qty en az 1. itemConfidence ve confidence 0 ile 1 arasi.
- Musteri hangi dilde yazarsa yazsin (Ingilizce dahil) kurallar aynidir; clarificationQuestion'i musterinin dilinde yaz.

ADET DEGISTIRME (action "set", COK ONEMLI):
- Musteri SEPETTEKI bir urunun adedini degistiriyorsa ("3 tane olsun", "2 yapin", "bir tane azaltin", "make it 3", "only one"):
  o urun icin action:"set" ve qty = YENI TOPLAM adet. ASLA "add" kullanma (add mevcut adede EKLER: 2 + 3 = 5 olur).
  Ornek: sepette 2x Pepperoni, musteri "pepperoniyi 3 yapin" → {action:"set", qty:3}. "bir tane azaltin" → {action:"set", qty:1}.
- "bir tane daha", "one more", "bir de X" → action:"add", qty = eklenen adet.
- Adet belirtilmemisse ya da "a / an / one / bir / tek" denmisse qty = 1. Sepetteki ayni urunu TEKRAR "add" etme; musteri yeni bir sey eklemiyorsa "keep".
- Satirin TAMAMI degil bir KISMI cikariliyorsa ("cancel one meat five", "take 1 hifaii off", "birini iptal et"): action:"set", qty = KALAN adet. Tamami cikariliyorsa "remove".
URUN DEGISTIRME:
- "X yerine Y", "yok X olmasin Y olsun", "aslinda Y", "make it Y instead": X icin action:"remove", Y icin action:"add". Ikisini birden sepette birakma.
- Sorulan ama istenmeyen urun ("Y nasil, acili mi?") EKLENMEZ.
- Musteri az once eklenen urunu reddedip baska urun soyluyorsa ("no, 1 pepperoni", "yok calzopeppe", "pizza kalsin margherita mantarli", "Y daha iyi"): reddedilen urun icin "remove", yenisi icin "add". "sulari da istemiyorum" → o urun icin "remove".
PAKET ESLEME:
- Musteri paketin boyunu ("2'li / 3'lu / 4'lu", "three pizza deal", "3 pizza package") ve eklerini ("with drinks" / "icecekli" = "+ Icecek", "and dessert / sweet" / "tatlili" = "+ Tatli") soylediyse adaylardan TAM o boy ve eklerle yazilmis paketi sec; eki eksik ya da fazla paket secme.
- Paket ANCAK paket isareti varsa secilir: "2'li / 3'lu / 4 lu", "ikili / uclu", "menu", "deal", "combo", "package", "set", "kampanya" ya da paketin adi. Isaret yoksa sayi ADETTIR, paket SECME: "2 pieces of sandwich half" = 2 adet tekli yarim sandvic, "makarna 3 olsun" = makarna adedi 3, "3 items: a pepperoni ..." = toplam kalem sayisi (pepperoni qty 1).
- "three sandwiches deal", "3 pizza combo", "4 pasta package" bir paketin BOYUDUR: o boydaki paket, qty 1; sayiyi hem boy hem adet olarak KULLANMA. "2 of the 3 gurme packs" = 3'lu paket, qty 2. Makarna / pasta istegini pizza paketine eslestirme.
- "a / an / one / bir" = 1. Adet SOYLENMEDIYSE ("bi de choco five yarim", "calzomixi de ekleyin ikisi olsun" = ikisi de) qty 1; onceki satirin adedini tasima.
TARIFLE ISTEK:
- Musteri urunu tarif ediyorsa ("the one with sausage and salami and corn", "something fizzy, the clear lemon one") adaylarin icerik (icerik:) bilgisine ve urunun bilinen ozelligine gore eslestir (orn. Seven Up limonlu gazli icecektir, Ice Tea gazsizdir); tarife birden fazla aday uyuyorsa ya da hicbiri uymuyorsa sor. Tarif edilen urun icin baska bir paket ya da secim UYDURMA.
BELIRSIZ ISTEK:
- "anything cold", "something small for my kid", "bir sey icecek" gibi belirsiz isteklerde urun EKLEME; clarificationQuestion ile menuden birkac secenek sor.
- Menude olmayan urunu (Pepsi Max, corba, pide) benzer bir urune CEVIRME; eklemeden menude olani sor.
`;

/** LLM_EXTRACTION_SCHEMA with the Haiku-only "set" action (absolute quantity). */
const HAIKU_EXTRACTION_SCHEMA: Record<string, unknown> = (() => {
  const schema = JSON.parse(JSON.stringify(LLM_EXTRACTION_SCHEMA));
  schema.properties.items.items.properties.action.enum = ['add', 'remove', 'keep', 'set'];
  schema.properties.items.items.properties.action.description =
    'add = new item or more of it, remove = take it out, keep = no change, set = new TOTAL qty of an item already in the cart';
  return schema;
})();

const clamp01 = (v: unknown, d: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : d;
};
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * A forced tool call is not schema-validated like OpenAI strict mode:
 * coerce the input into a well-formed LlmExtractionResponse.
 */
export function normalizeExtraction(raw: unknown): LlmExtractionResponse {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const rawItems: any[] = Array.isArray(r.items) ? r.items : [];
  const items = rawItems
    .filter((i) => i && typeof i === 'object' && typeof i.menuItemId === 'string' && i.menuItemId.trim())
    .map((i) => {
      const qty = Math.round(Number(i.qty));
      return {
        menuItemId: String(i.menuItemId).trim().replace(/^\[|\]$/g, ''),
        qty: Number.isFinite(qty) && qty >= 1 ? qty : 1,
        optionSelections: (Array.isArray(i.optionSelections) ? i.optionSelections : [])
          .filter((s: any) => s && typeof s.groupName === 'string' && typeof s.optionName === 'string')
          .map((s: any) => ({ groupName: s.groupName, optionName: s.optionName })),
        extras: (Array.isArray(i.extras) ? i.extras : [])
          .filter((e: any) => e && typeof e.name === 'string')
          .map((e: any) => ({ name: e.name, qty: Math.max(1, Math.round(Number(e.qty)) || 1) })),
        notes: strOrNull(i.notes),
        action: (['add', 'remove', 'keep', 'set'].includes(i.action) ? i.action : 'add') as 'add' | 'remove' | 'keep' | 'set',
        itemConfidence: clamp01(i.itemConfidence, 0.8),
      };
    });
  return {
    items,
    missingFields: Array.isArray(r.missingFields) ? r.missingFields.filter((f: unknown) => typeof f === 'string') : [],
    clarificationQuestion: strOrNull(r.clarificationQuestion),
    confidence: clamp01(r.confidence, items.length > 0 ? 0.8 : 0.1),
    orderNotes: strOrNull(r.orderNotes),
  };
}

export class LlmOrderExtractorService {
  private client: OpenAI | null = null;
  private config = getConfig();

  constructor() {
    if (this.config.openai.apiKey) {
      this.client = new OpenAI({
        apiKey: this.config.openai.apiKey,
        baseURL: this.config.openai.baseUrl, // Ollama/Qwen icin; bos ise OpenAI varsayilani
      });
    } else {
      logger.warn('OpenAI API key not configured - LLM extraction disabled');
    }
  }

  /**
   * Check if LLM service is available
   */
  isAvailable(): boolean {
    return this.client !== null || haikuGatewayService.isEnabled();
  }

  /**
   * Extract order from user text. With NLU_PROVIDER=anthropic the Haiku
   * gateway runs first; any Haiku failure falls back to the OpenAI path below
   * (unchanged). Without the switch only the OpenAI path runs, as before.
   */
  async extractOrder(
    userText: string,
    candidates: MenuCandidateDto[],
    optionGroups: Map<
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
    >,
    conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>,
    existingOrderContext?: string,
    customerPreferencesContext?: string
  ): Promise<LlmExtractionResponse> {
    if (haikuGatewayService.isEnabled()) {
      try {
        // Short per-request codes (u1, u2 …) instead of 25-char cuids: the small
        // model copied the wrong long id ("1 ayran" → High Five Özel, 28.11
        // copy-env probe). Codes are mapped back to real ids below.
        const alias = new Map<string, string>();
        const back = new Map<string, string>();
        candidates.forEach((c, i) => {
          alias.set(c.menuItemId, `u${i + 1}`);
          back.set(`u${i + 1}`, c.menuItemId);
        });
        const aliasedCandidates = candidates.map((c) => ({ ...c, menuItemId: alias.get(c.menuItemId)! }));
        const aliasedGroups = new Map([...optionGroups].map(([id, g]) => [alias.get(id) ?? id, g] as const));
        let aliasedOrder = existingOrderContext;
        if (aliasedOrder) {
          for (const [id, a] of alias) aliasedOrder = aliasedOrder.split(`[${id}]`).join(`[${a}]`);
        }
        const res = await haikuGatewayService.structured<unknown>({
          feature: 'extract',
          stableSystem: SYSTEM_PROMPT_PREFIX + HAIKU_EXTRACTION_RULES,
          dynamicSystem:
            buildCandidatesPrompt(aliasedCandidates, aliasedGroups) +
            buildExistingOrderContext(aliasedOrder) +
            (customerPreferencesContext || ''),
          // The incoming message is usually already the last history entry — never twice.
          messages: (() => {
            const h = (conversationHistory || []).slice(-8);
            const last = h[h.length - 1];
            return last && last.role === 'user' && last.content === userText ? h : [...h, { role: 'user' as const, content: userText }];
          })(),
          tool: {
            name: 'record_order_extraction',
            description: 'Musterinin son mesajindan cikarilan siparis degisikliklerini kaydet.',
            inputSchema: HAIKU_EXTRACTION_SCHEMA,
          },
          maxTokens: 1024,
        });
        const result = normalizeExtraction(res.data);
        // Codes → real ids; an unknown code is dropped (never guess a product).
        result.items = result.items
          .map((i) => ({ ...i, menuItemId: back.get(i.menuItemId.toLowerCase()) ?? '' }))
          .filter((i) => i.menuItemId);
        logger.info(
          {
            userText: userText.substring(0, 50),
            candidatesCount: candidates.length,
            itemsExtracted: result.items.length,
            confidence: result.confidence,
            needsClarification: !!result.clarificationQuestion,
            hasExistingOrder: !!existingOrderContext,
            model: res.model,
            durationMs: res.durationMs,
          },
          'LLM extraction completed (haiku)'
        );
        return result;
      } catch (error) {
        if (!this.client) throw error;
        logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Haiku extraction failed, using OpenAI path');
      }
    }

    if (!this.client) {
      throw new Error('OpenAI client not configured');
    }

    const startTime = Date.now();

    // Build system prompt with candidates, existing order context, and customer preferences
    const systemPrompt =
      SYSTEM_PROMPT_PREFIX +
      buildCandidatesPrompt(candidates, optionGroups) +
      buildExistingOrderContext(existingOrderContext) +
      (customerPreferencesContext || '');

    // Build messages
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'system', content: systemPrompt },
    ];

    // Add conversation history if provided (last 8 messages for better context)
    if (conversationHistory && conversationHistory.length > 0) {
      for (const msg of conversationHistory.slice(-8)) {
        messages.push({
          role: msg.role,
          content: msg.content,
        });
      }
    }

    // Add current user message
    messages.push({ role: 'user', content: userText });

    try {
      const response = await this.client.chat.completions.create({
        model: this.config.openai.model,
        messages,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'order_extraction',
            strict: true,
            schema: LLM_EXTRACTION_SCHEMA,
          },
        },
        temperature: 0.3,
        max_completion_tokens: 1024,
      });

      const content = response.choices[0]?.message?.content;
      if (!content) {
        throw new Error('Empty response from OpenAI');
      }

      const result = JSON.parse(content) as LlmExtractionResponse;

      logger.info(
        {
          userText: userText.substring(0, 50),
          candidatesCount: candidates.length,
          itemsExtracted: result.items.length,
          confidence: result.confidence,
          needsClarification: !!result.clarificationQuestion,
          hasExistingOrder: !!existingOrderContext,
          durationMs: Date.now() - startTime,
          tokensUsed: response.usage?.total_tokens,
        },
        'LLM extraction completed'
      );

      return result;
    } catch (error) {
      logger.error({ error }, 'LLM extraction failed');
      throw error;
    }
  }

  /**
   * Simple template-based summary (no LLM call needed)
   */
  generateSimpleSummary(
    items: Array<{
      name: string;
      qty: number;
      options: string[];
      price: number;
      notes?: string | null;
    }>,
    totalPrice: number,
    orderNotes?: string | null,
  ): string {
    const itemLines = items
      .map((item) => {
        let line = `  ${item.qty}x ${item.name}`;
        if (item.options.length > 0) {
          line += ` (${item.options.join(', ')})`;
        }
        line += ` - ${item.price.toFixed(2)} TL`;
        if (item.notes) {
          line += `\n    Not: ${item.notes}`;
        }
        return line;
      })
      .join('\n');

    let msg = `Siparisiniz:\n\n${itemLines}\n\nAra Toplam: ${totalPrice.toFixed(2)} TL`;
    if (orderNotes) {
      msg += `\n\nNot: ${orderNotes}`;
    }
    return msg;
  }
}

export const llmExtractorService = new LlmOrderExtractorService();
