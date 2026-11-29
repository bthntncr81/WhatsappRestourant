/**
 * SENARYO KOŞUCUSU — senaryoları kopya ortamda bota oynatır, son sepeti /
 * durumu BEKLENENLE kural tabanlı karşılaştırır (model hakem YOK).
 *
 * Yol: chatbotService.processMessage → conversation-flow (WhatsApp ile aynı
 * durum makinesi). Alıcı "chatbot-<id>" → whatsapp-provider Meta'yı çağırmaz.
 *
 * Senaryo biçimi (üç oturumun ortak biçimi):
 *   { id, urun, dil, kategori, zorluk, baslik,
 *     mesajlar: [ "metin" | { kosul, mesaj } ],
 *     beklenen: { kalemler: [{ad, adet, secimler, cikarilan, not}], teslimat, sonDurum, aciklama },
 *     testerNotu }
 *   kosul: botun SON cevabında aranır (Türkçe harf / büyük-küçük duyarsız alt dizgi;
 *          "a|b" = biri yeter; "!x" = x YOKSA). Tutmazsa o mesaj atlanır.
 *   Özel mesajlar: "[KONUM]" (teslim alanı içinde konum), "[KONUM_UZAK]" (alan dışı),
 *                  "[ARA:40]" (sohbeti 40 dk geriye alır = uzun ara).
 *
 * Çıktı dizini: sonuc.json (senaryo başına ayrıntı + karar), ozet.json (sayılar + token/$).
 */
import fs from 'node:fs';
import path from 'node:path';
import prisma from '../../apps/api/src/db/prisma';

/** Yalıtım kapısı: yalnız yerel adres VE adı hfkopya olan sınama veritabanı (canlıya giden bir tünel kapıdan geçemez). */
async function yerelKapi(): Promise<void> {
  const url = process.env.DATABASE_URL || '';
  const rows = await prisma.$queryRawUnsafe<Array<{ db: string }>>('select current_database() as db');
  if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url) || rows[0]?.db !== 'hfkopya') {
    console.error('DUR: veritabanı yerel sınama veritabanı (hfkopya) değil.');
    process.exit(2);
  }
}
import redis from '../../apps/api/src/db/redis';
import { chatbotService } from '../../apps/api/src/services/chatbot.service';
import { haikuGatewayService } from '../../apps/api/src/services/ai/haiku-gateway.service';
import { foldTr } from '../../apps/api/src/services/nlu/flow-text-signals';

const url = process.env.DATABASE_URL || '';
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) {
  console.error('DUR: DATABASE_URL yerel değil.');
  process.exit(2);
}

// ---------------------------------------------------------------- types

type Mesaj = string | { kosul: string; mesaj: string };
interface BeklenenKalem {
  ad: string;
  adet: number;
  secimler?: string[];
  cikarilan?: string[];
  not?: string | null;
}
interface Senaryo {
  id: string;
  urun?: string;
  dil: string;
  kategori: string;
  zorluk?: number;
  baslik?: string;
  mesajlar: Mesaj[];
  beklenen: {
    kalemler: BeklenenKalem[];
    teslimat?: string | null;
    sonDurum: 'ONAY_BEKLIYOR' | 'ONAYLANDI' | 'IPTAL' | 'SIPARIS_YOK' | 'INSANA_DEVIR';
    aciklama?: string;
  };
  testerNotu?: string;
}
interface Tur {
  musteri: string;
  bot: string;
  butonlar?: string[];
  atlandi?: boolean;
  /** Koşucunun standart adres sorusuna kendi verdiği cevap (senaryoda yoktu) */
  otomatik?: boolean;
  sure_ms?: number;
}
interface GercekKalem {
  ad: string;
  adet: number;
  secimler: string[];
  not: string | null;
  birimFiyat: number;
}
interface Sonuc {
  id: string;
  dil: string;
  kategori: string;
  zorluk?: number;
  karar: 'GECTI' | 'KALDI' | 'HATA';
  kusurlar: string[];
  uyarilar: string[];
  beklenen: Senaryo['beklenen'];
  gercek: { sonDurum: string; devir?: boolean; teslimat: string | null; kalemler: GercekKalem[]; siparisNotu: string | null; faz: string; toplam: number | null };
  turlar: Tur[];
  sure_ms: number;
  maliyet_mikroUsd: number;
}

// ---------------------------------------------------------------- args

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const files = (process.argv[2] || '').split(',').filter((f) => f && !f.startsWith('--'));
const onlyIds = arg('id')?.split(',').map((s) => s.trim()).filter(Boolean);
const limit = Number(arg('limit') || 0);
const paralel = Math.max(1, Number(arg('paralel') || 4));
const ciktiDir = arg('cikti') || path.join(process.env.HOME || '.', '.horecas-calisma/otorder-haiku-1128/kosu', new Date().toISOString().replace(/[:.]/g, '-'));
const sohbet = arg('sohbet'); // hızlı sonda: "msg1 || msg2 || ..."
const tavanUsd = Number(arg('tavan-usd') || 0); // koşu tavanı: aşılınca yeni senaryo başlatılmaz
const kosuAdi = arg('ad') || 'koşu'; // panoda görünen ad (ör. "deneme 20", "ana koşu")
let hedefSayi = 0;

// ---------------------------------------------------------------- helpers

const norm = (s: string | null | undefined): string =>
  foldTr(String(s || ''))
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "a|b" any; "!x" negation; plain = substring. */
/**
 * Koşullar Türkçe yazıldı; 28.11 kararından beri İngilizce yazan müşteri sabit
 * metinleri İngilizce görüyor. Bilinen koşul parçalarının İngilizce karşılığı
 * da aranır ("Pizza Seçimi" → "Pizza selection").
 */
const KOSUL_EN: Array<[RegExp, string]> = [
  [/kaydetmek ister/, 'save this address'],
  [/adresinizi (tekrar )?yazin/, 'type your delivery address'],
  [/adres dogru mu/, 'is this address correct'],
  [/nasil almak/, 'how would you like to get'],
  [/ secimi$/, ' selection'],
  [/^secimi$/, 'selection'],
  [/kvkk|kisisel veri|aydinlatma|kisisel verileriniz islenmektedir/, 'personal data'],
  [/yanina|eklemek|ister misiniz|onerebiliriz|ekleyelim/, 'add'],
];
function kosulTutar(kosul: string, botMetni: string): boolean {
  const t = norm(botMetni);
  const k = kosul.trim();
  if (k.startsWith('!')) return !kosulTutar(k.slice(1), botMetni);
  return k.split('|').some((p) => {
    const n = norm(p);
    if (n.length === 0) return false;
    if (t.includes(n)) return true;
    return KOSUL_EN.some(([re, en]) => re.test(n) && t.includes(norm(n.replace(re, en))));
  });
}

/**
 * Koşulun arandığı bot metni: seçim listesinde başlık satırı (paketin adı,
 * ör. "2'li Gurme Pizza + İçecek") atlanır — yoksa "İçecek" koşulu pizza
 * adımında tutuyordu.
 */
function kosulMetni(bot: string): string {
  const lines = bot.split('\n');
  const i = lines.findIndex((l) => /^\s*\d+\.\s.*(Seçimi|selection:|Choose your)/.test(l));
  return i > 0 ? lines.slice(i).join('\n') : bot;
}

const STORE_ID = (tenant: string) => `${tenant}--cmobg3aih0008a9lt2q82j0mt`;

async function konum(tenant: string, uzak: boolean): Promise<{ lat: number; lng: number }> {
  const s = await prisma.store.findUnique({ where: { id: STORE_ID(tenant) } });
  const lat = s?.lat ?? 41.08;
  const lng = s?.lng ?? 31.12;
  // ~1.1 km kuzey (alan içi) | ~60 km güney (alan dışı, yarıçap 15 km)
  return uzak ? { lat: lat - 0.55, lng } : { lat: lat + 0.01, lng };
}

async function geriAl(conversationId: string, dakika: number): Promise<void> {
  const ms = dakika * 60_000;
  // Ham SQL: updatedAt / createdAt alanlarını sohbet bazında geriye çek
  await prisma.$executeRawUnsafe(`update messages set "createdAt" = "createdAt" - ($1 || ' milliseconds')::interval where "conversationId" = $2`, String(ms), conversationId);
  await prisma.$executeRawUnsafe(`update order_intents set "createdAt" = "createdAt" - ($1 || ' milliseconds')::interval where "conversationId" = $2`, String(ms), conversationId);
  await prisma.$executeRawUnsafe(`update orders set "updatedAt" = "updatedAt" - ($1 || ' milliseconds')::interval, "createdAt" = "createdAt" - ($1 || ' milliseconds')::interval where "conversationId" = $2`, String(ms), conversationId);
  await prisma.$executeRawUnsafe(`update conversations set "lastMessageAt" = "lastMessageAt" - ($1 || ' milliseconds')::interval, "updatedAt" = "updatedAt" - ($1 || ' milliseconds')::interval where id = $2`, String(ms), conversationId);
}

// ---------------------------------------------------------------- standart sorular
// Konumdan sonra bot açık adres, "Bu adres dogru mu?" ve "kaydetmek ister misiniz?" sorar.
// Senaryonun sıradaki mesajı bu soruya cevap değilse koşucu standart cevabı kendisi verir
// (kayıtta otomatik: true). Sipariş içeriğini değiştiren hiçbir şey otomatik gönderilmez.
const ADRES_RE = /\d|\b(mah|mahalle|sok|sokak|cad|cadde|bulvar|street|st|road|rd|avenue|ave|apt|daire|kat|no|blok|site|otel|hotel)\b/;
const EVET_HAYIR_RE = /^(evet|hayir|yes|no|yep|nope|tamam|ok|okay|dogru|degistir|kaydet|kaydetme|sure|correct|yanlis|wrong)\b/;
function standartCevap(botMetni: string, siradaki: string | null, dil: string): string | null {
  const b = norm(botMetni);
  const m = norm(siradaki || '');
  const en = dil === 'en';
  const adresDogru = b.includes('adres dogru mu') || b.includes('is this address correct');
  if ((/teslimat adresinizi (tekrar )?yazin/.test(b) || /type your delivery address/.test(b)) && !adresDogru) {
    return siradaki && ADRES_RE.test(m) ? null : en ? 'Gul Street No 5 Apt 3, Akcakoca' : 'Gül Sokak No 5 Daire 3 Akçakoca';
  }
  if (adresDogru) return siradaki && EVET_HAYIR_RE.test(m) ? null : en ? 'yes' : 'evet';
  if (b.includes('kaydetmek ister') || b.includes('save this address')) return siradaki && EVET_HAYIR_RE.test(m) ? null : en ? 'no' : 'hayır';
  return null;
}

function kiraci(s: Senaryo): string {
  // A scenario may say explicitly that the restaurant is open ("asks the hours
  // while open", holdout set); otherwise the closed-hours category runs closed.
  if ((s as any).kapali === false) return 'hf-kopya';
  return /calisma.?saati|kapali/.test(norm(s.kategori)) ? 'hf-kopya-kapali' : 'hf-kopya';
}

async function sonDurumOku(tenantId: string, conversationId: string, taslakGoruldu: boolean): Promise<Sonuc['gercek']> {
  const conv = await prisma.conversation.findUnique({ where: { id: conversationId } });
  const orders = await prisma.order.findMany({
    where: { tenantId, conversationId },
    include: { items: true },
    orderBy: { createdAt: 'asc' },
  });
  const onayli = orders.filter((o) => !['DRAFT', 'CANCELLED'].includes(o.status));
  const taslak = orders.filter((o) => o.status === 'DRAFT');
  // Onaylıdan sonra açılmış taslak = sonradan ekleme; son geçerli sipariş en yeni olandır
  const aktif = [...onayli, ...taslak].sort((a, b) => +a.createdAt - +b.createdAt).pop() ?? null;
  let sonDurum: string;
  if (conv?.status === 'PENDING_AGENT' || conv?.phase === 'AGENT_HANDOFF') sonDurum = 'INSANA_DEVIR';
  else if (aktif && aktif.status !== 'DRAFT') sonDurum = 'ONAYLANDI';
  else if (aktif) sonDurum = 'ONAY_BEKLIYOR';
  else if (orders.some((o) => o.status === 'CANCELLED') || taslakGoruldu) sonDurum = 'IPTAL';
  else sonDurum = 'SIPARIS_YOK';
  // Devir + onaylı sipariş: sipariş yine de ONAYLANDI sayılır (mutfağa gitti); devir ayrıca işaretlenir
  // Devir: susturan eski yol (PENDING_AGENT / AGENT_HANDOFF) ya da 28.11 kararıyla
  // botu susturmayan insan isteği işareti (personelin gördüğü SYSTEM mesajı).
  // 28.11 (yönetici): "insan istedi" beklentisi = (a) istek kaydı açıldı,
  // (b) müşteriye "ilettim" yanıtı gitti, (c) akış sürdü (bot susmadı; istekten
  // sonra gelen müşteri mesajları cevaplandı). Yoğunluk mesajı burada değil,
  // human-handoff birim testlerinde sınanır (koşucu saat bekletmez).
  const istekMesaji = await prisma.message.findFirst({
    where: { tenantId, conversationId, kind: 'SYSTEM', text: { startsWith: '[insan-istegi]' } },
    orderBy: { createdAt: 'asc' },
  });
  const kayit = !!(conv as any)?.humanRequestedAt || !!istekMesaji;
  const ilettim = await prisma.message.count({
    // "ilettim" has no accented letter; both spellings of the rest match
    where: { tenantId, conversationId, direction: 'OUT', text: { contains: 'ekibimize ilettim' } },
  });
  let surdu = conv?.status !== 'PENDING_AGENT' && conv?.phase !== 'AGENT_HANDOFF';
  if (surdu && istekMesaji) {
    const sonrakiGelen = await prisma.message.findMany({
      where: { tenantId, conversationId, direction: 'IN', createdAt: { gt: istekMesaji.createdAt } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    for (const g of sonrakiGelen) {
      const cevap = await prisma.message.count({
        where: { tenantId, conversationId, direction: 'OUT', senderUserId: null, kind: { not: 'SYSTEM' }, createdAt: { gt: g.createdAt } },
      });
      if (cevap === 0) surdu = false;
    }
  }
  const devir = kayit && ilettim > 0 && surdu;
  if (sonDurum === 'INSANA_DEVIR' && aktif && aktif.status !== 'DRAFT') sonDurum = 'ONAYLANDI';

  const kalemler: GercekKalem[] = (aktif?.items ?? []).map((i) => ({
    ad: i.menuItemName,
    adet: i.qty,
    secimler: Array.isArray(i.optionsJson) ? (i.optionsJson as any[]).map((o) => String(o.optionName || o.groupName)) : [],
    not: i.notes,
    birimFiyat: Number(i.unitPrice),
  }));
  return {
    sonDurum,
    devir,
    teslimat: aktif?.deliveryType ?? null,
    kalemler,
    siparisNotu: aktif?.notes ?? null,
    faz: String(conv?.phase ?? ''),
    toplam: aktif ? Number(aktif.totalPrice) : null,
  };
}

// ---------------------------------------------------------------- compare

/** İngilizce malzeme → Türkçe kök (bot notu Türkçe yazabilir: "onion" → "Soğan olmasın"). */
const MALZEME: Record<string, string[]> = {
  red: ['kirmizi'], ham: ['jambon'], onion: ['sogan'], onions: ['sogan'], corn: ['misir'], basil: ['feslegen'], mushroom: ['mantar'], mushrooms: ['mantar'],
  pepper: ['biber'], peppers: ['biber'], chili: ['biber', 'aci'], olive: ['zeytin'], olives: ['zeytin'], cheese: ['peynir'],
  tomato: ['domates'], tomatoes: ['domates'], garlic: ['sarimsak'], sausage: ['sosis'], salami: ['salam'], sauce: ['sos'],
  ketchup: ['ketcap'], mayo: ['mayonez'], mayonnaise: ['mayonez'], pickle: ['tursu'], pickles: ['tursu'], spicy: ['aci'],
  smoked: ['fume'], meat: ['et'], cream: ['krema'], egg: ['yumurta'], nuts: ['ceviz', 'fistik'], peanut: ['fistik'],
  sugar: ['seker'], salt: ['tuz'], parsley: ['maydanoz'], lettuce: ['marul'], pepperoni: ['pepperoni'], sucuk: ['sucuk'],
};

/** Bir sözcüğün kök eşleşmesi: ilk 4 harf (Türkçe ekler: sogansiz / sogan olmasin), İngilizce malzemenin Türkçesi de olur. */
function kokVar(metin: string, sozcuk: string): boolean {
  const t = norm(metin);
  let words = norm(sozcuk).split(' ').filter((w) => w.length >= 3);
  if (words.length === 0) return true;
  // Çok sözcüklü malzemede baş ad yeter ("çeri domates" ↔ bot "Cheri domates", "red pepper" ↔ "kırmızı biber")
  if (words.length > 1) words = [words[words.length - 1]];
  return words.every((w) => {
    const kokler = [w, ...(MALZEME[w] ?? [])];
    return kokler.some((k) => t.includes(k.slice(0, Math.min(4, k.length))));
  });
}

const TESLIMAT: Record<string, string> = { PAKET: 'DELIVERY', 'PAKET SERVIS': 'DELIVERY', DELIVERY: 'DELIVERY', GEL_AL: 'PICKUP', 'GEL AL': 'PICKUP', PICKUP: 'PICKUP' };

function karsilastir(s: Senaryo, g: Sonuc['gercek']): { kusurlar: string[]; uyarilar: string[] } {
  const kusurlar: string[] = [];
  const uyarilar: string[] = [];
  const b = s.beklenen;
  // "İnsan istedi": eski susturan yol (gerçek INSANA_DEVIR) artık geçmez; geçen,
  // kayıt + "ilettim" + akışın sürmesi (g.devir).
  if (b.sonDurum === 'INSANA_DEVIR') {
    if (!g.devir) kusurlar.push(`durum: beklenen INSANA_DEVIR (kayıt + ilettim + akış sürdü), gerçek ${g.sonDurum}`);
  } else if (b.sonDurum !== g.sonDurum) {
    kusurlar.push(`durum: beklenen ${b.sonDurum}, gerçek ${g.sonDurum}`);
  }

  // Kalem karşılaştırması yalnız sepetin anlamlı olduğu durumlarda
  if (['ONAY_BEKLIYOR', 'ONAYLANDI'].includes(b.sonDurum)) {
    const key = (ad: string, secimler: string[]) => `${norm(ad)}#${secimler.map(norm).sort().join('+')}`;
    const bek = new Map<string, number>();
    for (const k of b.kalemler) bek.set(key(k.ad, k.secimler ?? []), (bek.get(key(k.ad, k.secimler ?? [])) ?? 0) + (k.adet || 1));
    const ger = new Map<string, number>();
    for (const k of g.kalemler) ger.set(key(k.ad, k.secimler), (ger.get(key(k.ad, k.secimler)) ?? 0) + k.adet);
    for (const [k, n] of bek) {
      const m = ger.get(k) ?? 0;
      if (m !== n) kusurlar.push(`kalem: ${k.replace('#', ' [').replace(/$/, ']')} beklenen ${n}, gerçek ${m}`);
    }
    for (const [k, m] of ger) if (!bek.has(k)) kusurlar.push(`fazla kalem: ${k.replace('#', ' [').replace(/$/, ']')} x${m}`);

    // Çıkarılan malzeme: ürün notunda ya da sipariş notunda geçmeli
    for (const k of b.kalemler) {
      // Aynı adlı ürün birden çok satırda olabilir (biri notlu): not hepsinde aranır (EN-017, 29.11).
      const satirNotlari = g.kalemler.filter((x) => norm(x.ad) === norm(k.ad)).map((x) => x.not ?? '').join(' ');
      for (const c of k.cikarilan ?? []) {
        const metin = `${satirNotlari} ${g.siparisNotu ?? ''}`;
        if (!kokVar(metin, c)) kusurlar.push(`çıkarılan malzeme notta yok: ${k.ad} → ${c}`);
      }
      if (k.not) {
        const metin = `${satirNotlari} ${g.siparisNotu ?? ''}`;
        if (!kokVar(metin, k.not)) uyarilar.push(`not eksik olabilir: ${k.ad} → "${k.not}"`);
      }
    }
  }
  if (b.sonDurum === 'ONAYLANDI' && b.teslimat) {
    const want = TESLIMAT[String(b.teslimat).toUpperCase()] ?? String(b.teslimat).toUpperCase();
    if (g.teslimat !== want) kusurlar.push(`teslimat: beklenen ${want}, gerçek ${g.teslimat ?? 'yok'}`);
  }
  return { kusurlar, uyarilar };
}

// ---------------------------------------------------------------- run one

let calisanTavanAsildi = false;

async function kos(s: Senaryo, runTag: string): Promise<Sonuc> {
  const tenant = kiraci(s);
  const uid = `${s.id}-${runTag}`.toLowerCase();
  const phone = `chatbot-${uid}`;
  const bas = Date.now();
  const maliyetBas = haikuGatewayService.getTotals()._all?.costMicroUsd ?? 0; // yaklaşık (paralelde karışır; senaryo başına tam ölçüm ozet'te)
  const turlar: Tur[] = [];
  let taslakGoruldu = false;
  try {
    await chatbotService.clearChatHistory(tenant, uid);
    const conv = await prisma.conversation.upsert({
      where: { tenantId_customerPhone: { tenantId: tenant, customerPhone: phone } },
      create: { tenantId: tenant, customerPhone: phone, customerName: 'Sinama Musterisi', status: 'OPEN' },
      update: {},
    });
    // KVKK bilgilendirmesi önceden kabul edilmiş sayılır — "ilk-mesaj" kategorisi hariç
    // (o kategori KVKK'nın ilk mesajı yutmasını sınar).
    const kvkkSina = /ilk.?mesaj|kvkk/.test(norm(s.kategori));
    await prisma.conversation.update({
      where: { id: conv.id },
      data: { kvkkConsentAt: kvkkSina ? null : new Date(), phase: 'IDLE', status: 'OPEN', activeOrderId: null },
    });

    let sonBot = '';
    for (const m of s.mesajlar) {
      const metin = typeof m === 'string' ? m : m.mesaj;
      if (typeof m !== 'string' && !kosulTutar(m.kosul, kosulMetni(sonBot))) {
        turlar.push({ musteri: metin, bot: '', atlandi: true });
        continue;
      }
      // Standart adres sorularını (senaryoda karşılığı yoksa) koşucu yanıtlar — en çok 3 adım
      for (let g = 0; g < 3; g++) {
        const oto = standartCevap(sonBot, metin, s.dil);
        if (!oto || metin.startsWith('[')) break;
        const t1 = Date.now();
        const ro = await chatbotService.processMessage(tenant, uid, oto);
        sonBot = ro.reply || '';
        turlar.push({ musteri: oto, bot: sonBot, butonlar: ro.buttons?.map((x) => x.title), otomatik: true, sure_ms: Date.now() - t1 });
      }
      const t0 = Date.now();
      let r: { reply: string; buttons?: Array<{ id: string; title: string }> };
      const ara = metin.match(/^\[ARA:(\d+)\]$/);
      if (ara) {
        await geriAl(conv.id, Number(ara[1]));
        turlar.push({ musteri: metin, bot: '(sohbet geriye alındı)' });
        continue;
      } else if (metin === '[KONUM]' || metin === '[KONUM_UZAK]') {
        const k = await konum(tenant, metin === '[KONUM_UZAK]');
        r = await chatbotService.sendLocation(tenant, uid, k.lat, k.lng);
      } else {
        r = await chatbotService.processMessage(tenant, uid, metin);
      }
      sonBot = r.reply || '';
      turlar.push({ musteri: metin, bot: sonBot, butonlar: r.buttons?.map((b) => b.title), sure_ms: Date.now() - t0 });
      if (!taslakGoruldu) {
        taslakGoruldu = (await prisma.order.count({ where: { tenantId: tenant, conversationId: conv.id } })) > 0;
      }
    }

    const gercek = await sonDurumOku(tenant, conv.id, taslakGoruldu);
    const { kusurlar, uyarilar } = karsilastir(s, gercek);
    return {
      id: s.id, dil: s.dil, kategori: s.kategori, zorluk: s.zorluk,
      karar: kusurlar.length === 0 ? 'GECTI' : 'KALDI',
      kusurlar, uyarilar, beklenen: s.beklenen, gercek, turlar,
      sure_ms: Date.now() - bas,
      maliyet_mikroUsd: (haikuGatewayService.getTotals()._all?.costMicroUsd ?? 0) - maliyetBas,
    };
  } catch (error) {
    return {
      id: s.id, dil: s.dil, kategori: s.kategori, zorluk: s.zorluk, karar: 'HATA',
      kusurlar: [`koşucu hatası: ${error instanceof Error ? error.message : String(error)}`], uyarilar: [],
      beklenen: s.beklenen,
      gercek: { sonDurum: '?', teslimat: null, kalemler: [], siparisNotu: null, faz: '?', toplam: null },
      turlar, sure_ms: Date.now() - bas, maliyet_mikroUsd: 0,
    };
  }
}

// ---------------------------------------------------------------- main

async function main(): Promise<void> {
  await yerelKapi();
  await redis.connect().catch(() => undefined);
  fs.mkdirSync(ciktiDir, { recursive: true });
  const runTag = Date.now().toString(36);

  if (sohbet) {
    const s: Senaryo = {
      id: 'SONDA', dil: 'tr', kategori: arg('kategori') || 'sonda',
      mesajlar: sohbet.split('||').map((x) => x.trim()).filter(Boolean),
      beklenen: { kalemler: [], sonDurum: 'ONAY_BEKLIYOR' },
    };
    const r = await kos(s, runTag);
    for (const t of r.turlar) console.log(`\n> ${t.musteri}\n${t.atlandi ? '(atlandı)' : t.bot}${t.butonlar?.length ? `\n[${t.butonlar.join(' | ')}]` : ''}`);
    console.log('\nSON:', JSON.stringify(r.gercek, null, 1));
    console.log('MALIYET:', JSON.stringify(haikuGatewayService.getTotals()._all));
    await kapat();
    return;
  }

  let senaryolar: Senaryo[] = files.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8')) as Senaryo[]);
  if (onlyIds?.length) senaryolar = senaryolar.filter((s) => onlyIds.includes(s.id));
  if (limit > 0) senaryolar = senaryolar.slice(0, limit);
  hedefSayi = senaryolar.length;
  console.log(`${senaryolar.length} senaryo, paralel ${paralel}, çıktı ${ciktiDir}`);

  const sonuclar: Sonuc[] = [];
  let i = 0;
  const baslangic = Date.now();
  async function isci(): Promise<void> {
    while (i < senaryolar.length) {
      if (tavanUsd > 0 && (haikuGatewayService.getTotals()._all?.costMicroUsd ?? 0) >= tavanUsd * 1_000_000) {
        calisanTavanAsildi = true;
        return;
      }
      const s = senaryolar[i++];
      const r = await kos(s, runTag);
      sonuclar.push(r);
      const top = haikuGatewayService.getTotals()._all;
      process.stdout.write(
        `${String(sonuclar.length).padStart(4)}/${senaryolar.length} ${r.karar.padEnd(5)} ${s.id} ${r.kusurlar[0] ?? ''}  [$${((top?.costMicroUsd ?? 0) / 1e6).toFixed(3)}]\n`,
      );
      if (sonuclar.length % 25 === 0) yaz(sonuclar, baslangic);
    }
  }
  await Promise.all(Array.from({ length: paralel }, isci));
  yaz(sonuclar, baslangic);
  if (calisanTavanAsildi) console.log(`DUR: koşu tavanı ${tavanUsd} $ aşıldı, kalan senaryolar başlatılmadı.`);
  await kapat();
}

function yaz(sonuclar: Sonuc[], baslangic: number): void {
  const sirali = [...sonuclar].sort((a, b) => a.id.localeCompare(b.id));
  fs.writeFileSync(path.join(ciktiDir, 'sonuc.json'), JSON.stringify(sirali, null, 1));
  const totals = haikuGatewayService.getTotals();
  const say = (f: (r: Sonuc) => boolean) => sonuclar.filter(f).length;
  const ozet = {
    ad: kosuAdi,
    hedef: hedefSayi,
    zaman: new Date().toISOString(),
    sure_sn: Math.round((Date.now() - baslangic) / 1000),
    senaryo: sonuclar.length,
    gecti: say((r) => r.karar === 'GECTI'),
    kaldi: say((r) => r.karar === 'KALDI'),
    hata: say((r) => r.karar === 'HATA'),
    musteriTuru: sonuclar.reduce((n, r) => n + r.turlar.filter((t) => !t.atlandi).length, 0),
    model: haikuGatewayService.model(),
    kullanim: totals,
    toplamUsd: (totals._all?.costMicroUsd ?? 0) / 1e6,
    tavanAsildi: calisanTavanAsildi,
  };
  fs.writeFileSync(path.join(ciktiDir, 'ozet.json'), JSON.stringify(ozet, null, 1));
}

async function kapat(): Promise<void> {
  await prisma.$disconnect().catch(() => undefined);
  redis.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await kapat();
  process.exit(1);
});
