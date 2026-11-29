/**
 * Pure (LLM-free) detectors used by the order flow, checked against the real
 * customer wording from the High Five production transcripts (A 12.09, B 30.08,
 * C 28.08). Run: node scripts/test-api.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAddressText,
  hasDeleteVerb,
  hasNegation,
  isAddressConfirmReply,
  isAddressRejectReply,
  isAddressWaitReply,
  isExplicitConsentReply,
  isAreaComplaint,
  isExplicitMidFlowEdit,
  isLocationRefusal,
  hasAddressEvidence,
  isBareMenuMention,
  isMenuRequest,
  isOrderDonePhrase,
  isPaymentQuestion,
  isUndoLastChangeIntent,
  hasNegatedAddVerb,
  isExplicitRefusalReply,
  isPlainConfirmReply,
  isStandaloneAddress,
  paymentChoiceText,
  saveVerbReply,
  stripAddressAck,
  textAfterNegation,
} from '../nlu/flow-text-signals';
import {
  deriveSpecialRequest,
  detectNegativeConstraint,
  exclusionNamesProduct,
} from '../nlu/intent-analysis.service';

test('classifyAddressText: small-town written addresses are addresses, questions are not', () => {
  const cases: Array<[string, string]> = [
    ['Dilaverler köyü 12', 'landmark'],
    ['Ereğli yolu no 15', 'full'],
    ['Gündoğdu köyü muhtarlık yanı', 'landmark'],
    ['Belediye karşısı 3. ev', 'landmark'],
    ['Plaj yolu Akçakoca Otel karşısı', 'landmark'],
    ['evin arkasında bekliyorum', 'directions'],
    ['kapıya getirin', 'directions'],
    ['Siparişim kaçta gelecek', 'none'],
    ['kurye kaçta gelecek', 'none'],
    ['Size çok yakın nasıl yani', 'none'],
  ];
  for (const [text, kind] of cases) {
    assert.equal(classifyAddressText(text).kind, kind, text);
  }
});

test('word-bounded complaint / undo: place names and pin complaints', () => {
  assert.equal(isAreaComplaint('Osmaniye köyü'), false);
  assert.equal(isAreaComplaint('bir saniye'), false);
  assert.equal(isAreaComplaint('yakında gelir'), false);
  assert.equal(isAreaComplaint('Yanlış yere düştü'), true);
  assert.equal(isUndoLastChangeIntent('Yanlış yere düştü'), null);
  assert.equal(isUndoLastChangeIntent('yanlış yer gösteriyor'), null);
});

test('isExplicitMidFlowEdit: everyday Turkish additions that name a product', () => {
  for (const t of [
    'yanına bir ayran alırım',
    'karışık pizza da alırım',
    'bir büyük boy margarita',
    'yanına patates kızartması da',
    'bir kutu kola alabilir miyim',
  ]) {
    assert.equal(isExplicitMidFlowEdit(t, true), true, t);
  }
  assert.equal(isExplicitMidFlowEdit('kolay gelsin', true), false);
  assert.equal(isExplicitMidFlowEdit('çocuk çıkıp alır', false), false);
});

test('address confirmation / wait replies', () => {
  for (const t of ['tamam doğru', 'adres doğru', 'doğru adres', 'tamam güzel', 'Doğru', 'Tamamdır', 'evet doğru adres bu']) {
    assert.equal(isAddressConfirmReply(t), true, t);
  }
  for (const t of ['tamam ama daire 5', 'doğru değil', 'B blok daire 4', 'Hayalim kent']) {
    assert.equal(isAddressConfirmReply(t), false, t);
  }
  for (const t of ['tamam yazıyorum', 'bir saniye', 'şimdi atıyorum konumu']) {
    assert.equal(isAddressWaitReply(t), true, t);
  }
  assert.equal(isAddressWaitReply('Kepez 25 kat 2'), false);
});

test('"that is all" replies are not special requests', () => {
  for (const t of ['tamam başka bir şey istemiyorum', 'tamam sadece bu kadar', 'evet sadece bunlar']) {
    assert.equal(isOrderDonePhrase(t), true, t);
    assert.equal(deriveSpecialRequest(t, null, []), null, t);
  }
  assert.equal(isOrderDonePhrase('sadece mozerella'), false);
  assert.equal(deriveSpecialRequest('artık istemiyorum', null, []), null);
  assert.equal(deriveSpecialRequest('yok istemiyorum', null, []), null);
  assert.equal(deriveSpecialRequest('evet', null, [], ), null);
});

test('removal vs ingredient exclusion: synonyms and categories name the product', () => {
  assert.equal(deriveSpecialRequest('kolayı istemiyorum', null, ['Coca Cola', 'kola']), null);
  assert.equal(deriveSpecialRequest('tatlıyı istemiyorum', null, ['Sufle'], ['Tatlılar']), null);
  assert.equal(exclusionNamesProduct('kolayı istemiyorum', ['Coca Cola']), true);
  assert.equal(exclusionNamesProduct('içeceği istemiyorum', []), true);
  assert.equal(exclusionNamesProduct('soğan istemiyorum', ['Margarita Pizza', 'Pizzalar']), false);
});
import { isInformationalQuestion } from '../nlu/orchestrator.service';
import { TEMPLATES } from '../message-templates';

test('classifyAddressText: transcript addresses and directions', () => {
  const cases: Array<[string, string]> = [
    ['Hayalim kent e gidecek', 'landmark'],
    ["Hayalim Kent'e gidecek", 'landmark'],
    ['Tezel konaklarındayız', 'landmark'],
    ['Tezel konaklarındayız, Akçakoca', 'landmark'],
    ['Konuma geldiğinizde çocuk çıkıp alacak', 'directions'],
    ['Orhangazi Mah. Gül Sok. No:5 Kat 2 Daire 4', 'full'],
    ['Silahtar Sokak No 4', 'full'],
    ['Yeni mahallesi', 'vague'],
    ['Yanlış oldu', 'none'],
    ['Size çok yakın nasıl yani', 'none'],
    ['2 kola ekle', 'none'],
    ['sipariş ne zaman gelecek', 'none'],
    ['merhaba', 'none'],
  ];
  for (const [text, kind] of cases) {
    assert.equal(classifyAddressText(text).kind, kind, text);
  }
});

test('isExplicitMidFlowEdit: only explicit edits that name a menu item', () => {
  // B / C transcript texts never reach the NLU after the order was confirmed
  assert.equal(isExplicitMidFlowEdit('Hayalim kent e gidecek', false), false);
  assert.equal(isExplicitMidFlowEdit('Yanlış oldu', false), false);
  assert.equal(isExplicitMidFlowEdit('Yanlış oldu', true), false);
  assert.equal(isExplicitMidFlowEdit('Size çok yakın nasıl yani', false), false);
  assert.equal(isExplicitMidFlowEdit('İban ve ödeyeceğim miktarı yazar mısınız', true), false);
  assert.equal(isExplicitMidFlowEdit('İtaliano sitesine gidecek', true), false);
  // legitimate additions / removals still work
  assert.equal(isExplicitMidFlowEdit('bir de kola ekle', true), true);
  assert.equal(isExplicitMidFlowEdit('2 ayran', true), true);
  assert.equal(isExplicitMidFlowEdit('kola', true), true);
  assert.equal(isExplicitMidFlowEdit('kolayı çıkar', true), true);
  assert.equal(isExplicitMidFlowEdit('1 İtaliano Tam daha', true), true);
});

test('isPaymentQuestion: IBAN / amount / method questions, not item prices', () => {
  assert.deepEqual(isPaymentQuestion('İban ve ödeyeceğim miktarı yazar mısınız'), {
    asked: true,
    bankTransfer: true,
    amount: true,
  });
  assert.equal(isPaymentQuestion('kapıda kart geçer mi').asked, true);
  assert.equal(isPaymentQuestion('ne kadar tuttu').asked, true);
  assert.equal(isPaymentQuestion('nakit').asked, false);
  assert.equal(isPaymentQuestion('margherita ne kadar').asked, false);
  assert.equal(isPaymentQuestion('defter').bankTransfer, false);
});

test('location refusal, area complaint, undo intent', () => {
  assert.equal(isLocationRefusal('konum atmak istemiyorum'), true);
  assert.equal(isLocationRefusal('adresimi yazayım'), true);
  assert.equal(isAreaComplaint('Size çok yakın nasıl yani'), true);

  assert.equal(isUndoLastChangeIntent('Yanlış oldu'), 'undo');
  assert.equal(isUndoLastChangeIntent('geri al'), 'undo');
  assert.equal(isUndoLastChangeIntent('onu sil'), 'undo');
  assert.equal(isUndoLastChangeIntent('ben eklemedim'), 'undo');
  assert.equal(isUndoLastChangeIntent('istemiyorum'), 'soft');
  assert.equal(isUndoLastChangeIntent('iptal'), null);
  assert.equal(isUndoLastChangeIntent('konum yanlış'), null);
  assert.equal(isUndoLastChangeIntent('adresi yanlış yazdım'), null);
  assert.equal(isUndoLastChangeIntent('kart yanlış'), null);
});

test('deriveSpecialRequest: transcript A becomes an order note, product/quantity wording does not', () => {
  assert.deepEqual(
    deriveSpecialRequest('Sandviç istiyoruz, sade, içinde sadece mozerella olacak', null, [
      'İtaliano Yarım',
      'İtaliano Tam',
    ]),
    { kind: 'only', note: 'Sadece mozerella, sade' }
  );
  assert.equal(deriveSpecialRequest('sadece 1 kola', null, ['Kola']), null);
  assert.equal(deriveSpecialRequest('sadece kola istiyorum', null, ['Kola']), null);
  assert.equal(deriveSpecialRequest('kola istemiyorum', null, ['Kola']), null);
  assert.deepEqual(deriveSpecialRequest('soğan olmasın', null, []), {
    kind: 'exclude',
    note: 'soğan olmasın',
  });
  assert.deepEqual(deriveSpecialRequest('pizzada soğan istemiyorum', null, ['Margarita Pizza']), {
    kind: 'exclude',
    note: 'soğan istemiyorum',
  });
  assert.equal(deriveSpecialRequest('ekleme yapabilir miyim', null, []), null);
  assert.equal(deriveSpecialRequest('kaçmasın', null, []), null);
  assert.equal(deriveSpecialRequest('sadece nakit ödeyebilirim', null, []), null);
});

test('keep: existing detectors on transcript text', () => {
  assert.equal(
    detectNegativeConstraint('Sandviç istiyoruz, sade, içinde sadece mozerella olacak'),
    true
  );
  assert.equal(isInformationalQuestion('Hayalim kent e gidecek'), false);
  assert.equal(isInformationalQuestion('Size çok yakın nasıl yani'), true);
  assert.equal(isInformationalQuestion('Yanlış oldu'), true);
});

test('WhatsApp limits: out-of-area button titles fit 20 chars, at most 3 buttons', () => {
  const groups = [
    TEMPLATES.locationOutOfServiceButtons,
    TEMPLATES.typedAddressContinueButtons.buttons,
  ];
  for (const buttons of groups) {
    assert.ok(buttons.length <= 3);
    for (const b of buttons) assert.ok(b.title.length <= 20, b.title);
  }
  assert.ok(
    TEMPLATES.locationOutOfService({ distanceKm: 4.2, radiusKm: 3, pickupDiscountPercent: 10 })
      .length <= 1024
  );
  assert.ok(
    !/kabul edemiyoruz/i.test(TEMPLATES.locationOutOfService({ distanceKm: null, radiusKm: null }))
  );
});

// Doğrulama bulguları (14.09): ret/şikâyet kelimesi içeren TAM adres reddediliyor,
// "konum atamıyorum" türü cümleler adres sanılıyordu.
test('hasAddressEvidence / isLocationRefusal: lead-in + address is an address, inability is a refusal', () => {
  const addresses = [
    'Açık adresim: Orhangazi Mah. Gül Sok. No 5',
    'Açık adres Tezel konakları B blok daire 4',
    'Konum yok adres: Tezel konakları B blok daire 4',
    'adres vereyim Gül sokak no 5',
    'Yazılı adres: Kepez 25 kat 2',
    'Camiye yakın Gül sokak no 3',
    'Hastane yakını Yeni mahalle 12',
  ];
  for (const a of addresses) {
    assert.equal(hasAddressEvidence(a), true, `address evidence expected: ${a}`);
    assert.equal(isLocationRefusal(a), false, `must not be a refusal: ${a}`);
  }
  const refusals = [
    'konum atamadım',
    'Olmuyor',
    'konum atmayı bilmiyorum',
    'Ben konumu bulamadım',
    'telefonum konum atmıyor',
    'konum gönderemedim',
    'konum atmak istemiyorum',
    'açık adres yazsam olur mu',
  ];
  for (const r of refusals) {
    assert.equal(hasAddressEvidence(r), false, `no address evidence expected: ${r}`);
    assert.equal(isLocationRefusal(r), true, `refusal expected: ${r}`);
  }
  // Tek başına "yok" / "istemiyorum" başka sorulara da cevap olabilir.
  assert.equal(isLocationRefusal('yok'), false);
  assert.equal(isLocationRefusal('istemiyorum'), false);
});

// Menü isteği sözleşmesi (27.09, MENU-SOZLESME.md §1): every ✓ / ✗ example of
// the contract. The same table is the reference for SuperPersonel.
test('isMenuRequest: plain menu requests (contract ✓ list)', () => {
  for (const t of [
    'menü',
    'Menu',
    'menüyü göster',
    'menüyü görebilir miyim',
    'Menüyü görebilir miyim?',
    'menünüz var mı',
    'neler var',
    'menüde neler var',
    'tamam menüyü göster',
    'merhaba menü',
    'menüyü görmek istiyorum',
    'menü atar mısın',
    'bi menü atar mısın',
    'fiyat listesi',
    'fiyatlarınız',
    'menüyü görebilir miyim acaba',
    "menü'yü atar mısınız lütfen",
  ]) {
    assert.equal(isMenuRequest(t), true, `menu request expected: ${t}`);
  }
});

test('isMenuRequest: products, orders, addresses and step answers are not (contract ✗ list)', () => {
  for (const t of [
    "2'li pizza menü",
    'pizza menü',
    'Tavuk Döner Menü',
    'çocuk menüsü istiyorum',
    'bir menü',
    'menü istiyorum',
    '2 menü',
    'paket menü var mı',
    'fiyatı ne',
    'teslimat fiyatı',
    'listeden seçemiyorum',
    'Listeli Sokak No 4',
    'menüden adana istiyorum',
    'menü 1',
    'iptal',
    'evet',
    'tamam',
  ]) {
    assert.equal(isMenuRequest(t), false, `not a menu request: ${t}`);
  }
});

test('isMenuRequest: word limit, conditional fillers, voice placeholder', () => {
  // more than 8 words
  assert.equal(isMenuRequest('merhaba hocam acaba menüyü bana şimdi hemen gönderir misiniz lütfen'), false);
  // "istiyorum" only next to a see/look verb, "bir/bi" only next to a request verb
  assert.equal(isMenuRequest('menüye bakmak istiyorum'), true);
  assert.equal(isMenuRequest('menüyü göster istiyorum'), false);
  assert.equal(isMenuRequest('bir menü gönderir misiniz'), true);
  assert.equal(isMenuRequest('Voice message'), false);
  assert.equal(isMenuRequest(''), false);
});

// Review 27.09: punctuation, everyday greetings/verbs, evaluative sentences.
test('isMenuRequest: punctuation separates words, only apostrophes are deleted', () => {
  for (const t of [
    'Merhaba,menüyü görebilir miyim',
    'Tamam,menüyü görebilir miyim',
    'İyi akşamlar,menüyü atar mısınız',
    'Selam.Menü atar mısın',
    'tamam,menü',
    'menü!!',
    "menü’yü atar mısınız",
  ]) {
    assert.equal(isMenuRequest(t), true, `menu request expected: ${t}`);
  }
  // a separator no longer glues a product onto the head word
  for (const t of ['Menü,Adana', 'menü/adana', 'menü-adana']) {
    assert.equal(isMenuRequest(t), false, `not a menu request: ${t}`);
  }
});

test('isMenuRequest: everyday greetings, thanks and request verbs', () => {
  for (const t of [
    'merhabalar menüyü görebilir miyim',
    'günaydın menü',
    'iyi geceler menü atar mısınız',
    'kolay gelsin menü atar mısınız',
    'İyi günler kolay gelsin menüyü atar mısınız',
    'selamün aleyküm menü',
    'menüyü atar mısınız teşekkürler',
    'menüyü tekrar atar mısın',
    'menüyü bir daha atar mısın',
    'menüyü yollayabilir misiniz',
    'menüyü paylaşabilir misiniz',
    'menüyü atsanıza',
    'menüyü nereden görebilirim',
    'menüye nasıl bakabilirim',
    'menü nerde',
    'bugün neler var',
    'fiyat listesi istiyorum',
    'menünüzü istiyorum',
  ]) {
    assert.equal(isMenuRequest(t), true, `menu request expected: ${t}`);
  }
  // "tekrar/yine/daha" need a request verb; "istiyorum" still needs gör*/bak* (or a price list)
  for (const t of ['yine menü', 'menüyü istiyorum', 'daha menü', 'menü tekrar']) {
    assert.equal(isMenuRequest(t), false, `not a menu request: ${t}`);
  }
});

test('isMenuRequest: "my menu", menu options and judgements are not requests', () => {
  for (const t of [
    'menüm nerede',
    'menümü ne zaman getirirsiniz',
    'menüsüz',
    'menülü',
    'menü iyi',
    'menü tamam',
    'fiyatlar tamam',
    'menü evet',
  ]) {
    assert.equal(isMenuRequest(t), false, `not a menu request: ${t}`);
  }
  // an acknowledgement in FRONT of the head still asks; "iyi" as a greeting still counts
  assert.equal(isMenuRequest('evet menü'), true);
  assert.equal(isMenuRequest('iyi akşamlar menü'), true);
});

test('isBareMenuMention: the word alone may answer "Dürüm mü, Menü mü?"; an explicit request may not', () => {
  for (const t of ['menü', 'Menü', 'menüyü', 'menü lütfen', 'tamam menü']) {
    assert.equal(isBareMenuMention(t), true, `bare mention expected: ${t}`);
  }
  for (const t of ['menüyü göster', 'menü atar mısın', 'menünüz var mı', 'menüde neler var', 'fiyat listesi', 'pizza menü']) {
    assert.equal(isBareMenuMention(t), false, `not a bare mention: ${t}`);
  }
});

// ---------------------------------------------------------------- yes / no guards (shared rule set B1–B5, 27.09)
// Same predicates and cases as SuperPersonel. Folded CONFIRM 'dogru' / 'super'
// / 'guzel' matched inside a "no" and CANCEL 'sil' matched "Şile".

test('hasNegation: a "no" word anywhere; "sorun yok" is not one', () => {
  for (const t of ['hayır doğru değil', 'doğru değil', 'Hayır', 'yanlış adres', 'süper ama istemiyorum', 'hiç güzel değil', 'olmaz', 'tamam değil']) {
    assert.equal(hasNegation(t), true, `negation expected: ${t}`);
  }
  for (const t of ['evet', 'tamam doğru', 'sorun yok', 'Güzelyalı mah 12', 'Değirmendere', 'süper']) {
    assert.equal(hasNegation(t), false, `no negation: ${t}`);
  }
});

test('isAddressConfirmReply / isAddressRejectReply: a short yes, a short "no"', () => {
  for (const t of ['evet', 'Evet.', 'tamam doğru', 'adres doğru', 'Tamamdır', 'evet doğru adres bu', 'sorun yok']) {
    assert.equal(isAddressConfirmReply(t), true, `confirm expected: ${t}`);
  }
  for (const t of ['doğru değil', 'hayır doğru', 'tamam ama daire 5', 'Güzelyalı mah 12. sok no 5', 'Güzelbahçe Atatürk caddesi']) {
    assert.equal(isAddressConfirmReply(t), false, `not a confirm: ${t}`);
  }
  for (const t of ['doğru değil', 'hayır doğru değil', 'yanlış adres', 'adres yanlis']) {
    assert.equal(isAddressRejectReply(t), true, `reject expected: ${t}`);
  }
  for (const t of ['evet', 'hayır', 'Değirmen sok no 4 yanlış yazmışım kusura bakmayın']) {
    assert.equal(isAddressRejectReply(t), false, `not a reject: ${t}`);
  }
});

test('isExplicitConsentReply: only a plain yes is campaign consent', () => {
  for (const t of ['evet', 'Evet, istiyorum', 'isterim', 'evet isterim', 'olur', 'kabul ediyorum', 'tabii ki', 'Evet lütfen', 'onaylıyorum']) {
    assert.equal(isExplicitConsentReply(t), true, `consent expected: ${t}`);
  }
  for (const t of [
    'Yemekler çok güzeldi, teşekkürler',
    'Süper, teşekkürler',
    'Doğru, sağolun',
    'süper ama istemiyorum',
    'hiç güzel değil',
    'tamam',
    'tamam teşekkürler',
    'iyi günler',
    'iyi akşamlar',
    'menüyü görebilir miyim',
    'istemiyorum',
    'evet ama çok sık atmayın',
    'evet 2',
  ]) {
    assert.equal(isExplicitConsentReply(t), false, `not consent: ${t}`);
  }
});

test('hasDeleteVerb: "sil" and its request forms, never a word that only starts with "sil"', () => {
  for (const t of ['sil', 'kolayı sil', 'hepsini silin', 'silebilir misin', 'siler misin', 'siler misiniz', 'siparişi silelim', 'silinsin']) {
    assert.equal(hasDeleteVerb(t), true, `delete verb expected: ${t}`);
  }
  for (const t of ['Şile Kumbaba Mah.', 'Şile', 'Silivri merkez', 'Silifke', 'şilte', 'Şili', 'Silahtar Sok. No 4', 'silindir', 'yeşil biber']) {
    assert.equal(hasDeleteVerb(t), false, `no delete verb: ${t}`);
  }
});

// ---------------------------------------------------------------- parity audit, round 2 (27.09)
// The same table in OtOrder AI and SuperPersonel: both products must read
// every one of these step answers identically.

test('isPlainConfirmReply: a plain yes only — a wish, a product or a quantity is an order line', () => {
  for (const t of ['tamam', 'Tamamdır', 'tamam olsun', 'evet onaylıyorum', 'Süper, teşekkürler', 'her şey tamam', 'evet böyle kalsın', 'tamam kardeşim', 'evet aynen öyle', 'iyi', 'doğru']) {
    assert.equal(isPlainConfirmReply(t), true, `plain yes expected: ${t}`);
  }
  for (const t of [
    'acısız olsun',
    'iyi pişmiş olsun',
    'sadece peynir olsun',
    'tamam soğan olmasın',
    'kola olsun',
    'tavuk menü olsun',
    'tamam 2 olsun',
    'sos az olsun',
    'doğru değil',
    'tamam ama',
    '',
  ]) {
    assert.equal(isPlainConfirmReply(t), false, `not a plain yes: ${t}`);
  }
});

test('textAfterNegation: only what follows the last "no" word chooses; null without a "no"', () => {
  assert.equal(textAfterNegation('paket istemiyorum gel al'), 'gel al');
  assert.equal(textAfterNegation('gel al istemiyorum'), '');
  assert.equal(textAfterNegation('nakit değil kartla'), 'kartla');
  assert.equal(textAfterNegation('yanlış bastım nakit'), 'bastim nakit');
  assert.equal(textAfterNegation('gel al'), null);
});

test('paymentChoiceText: "X değil Y" chooses Y, "X istemiyorum" nothing, the menu card never a card', () => {
  const cases: Array<[string, string]> = [
    ['nakit', 'nakit'],
    ['kapıda kartla ödeyeceğim', 'kapida kartla odeyecegim'],
    ['nakit istemiyorum', ''],
    ['kartla ödemek istemiyorum', ''],
    ['nakit değil kartla', 'kartla'],
    ['kart değil nakit', 'nakit'],
    ['kapıda nakit değil kartla', 'kapida kartla'],
    ['kapıda değil kartla', 'kartla'],
    ['kapıda ödeme istemiyorum kartla', 'kartla'],
    ['menü kartını atar mısınız', ''],
    ['menü kartı', ''],
  ];
  for (const [text, choice] of cases) assert.equal(paymentChoiceText(text), choice, text);
});

test('hasNegatedAddVerb: "eklemeyin" / "hayır ekleme" never accept an offer; "ekle" / "ekleyin" do not match', () => {
  for (const t of ['eklemeyin', 'hayır ekleme', 'istemiyorum ekleme', 'eklemesin']) assert.equal(hasNegatedAddVerb(t), true, t);
  for (const t of ['ekle', 'ekleyin', 'evet ekleyelim', 'kola ekle']) assert.equal(hasNegatedAddVerb(t), false, t);
});

test('isExplicitRefusalReply: a plain no to the campaign question; a comment is neither yes nor no', () => {
  for (const t of ['hayır', 'Hayır, teşekkürler', 'yok sağol', 'gerek yok', 'istemem', 'şimdilik kalsın']) {
    assert.equal(isExplicitRefusalReply(t), true, `refusal expected: ${t}`);
  }
  for (const t of ['hiç güzel değil', 'yemekler çok güzeldi', 'evet', 'Şili', 'hayır ama pizza soğuktu 2 kez']) {
    assert.equal(isExplicitRefusalReply(t), false, `not a refusal: ${t}`);
  }
});

test('saveVerbReply: "kaydet" is a yes, "kaydetme" a no, "kaydetmek" alone neither', () => {
  for (const t of ['kaydet', 'kaydedin lütfen', 'kaydeder misin', 'evet kaydedelim']) assert.equal(saveVerbReply(t), 'yes', t);
  for (const t of ['kaydetme', 'tamam kaydetme', 'kaydetmeyin', 'hayır doğru adres kaydetme']) assert.equal(saveVerbReply(t), 'no', t);
  for (const t of ['kaydetmek', 'evet', 'Silivri']) assert.equal(saveVerbReply(t), null, t);
});

test('stripAddressAck / isStandaloneAddress: detail extends, a complete new address replaces', () => {
  assert.equal(stripAddressAck('evet ama daire 5'), 'daire 5');
  assert.equal(stripAddressAck('Tamam, B blok'), 'B blok');
  assert.equal(stripAddressAck('doğru ama kat 3'), 'kat 3');
  assert.equal(stripAddressAck('Doğru sokak 12'), 'Doğru sokak 12');
  assert.equal(stripAddressAck('Süper sitesi 5'), 'Süper sitesi 5');
  assert.equal(stripAddressAck('evet'), '');
  for (const t of ['Güzelyalı mah 12. sok no 5', 'Doğrular sok no 4', 'Doğru sokak 12', 'Atatürk Cad. No:7']) {
    assert.equal(isStandaloneAddress(t), true, `complete address expected: ${t}`);
  }
  for (const t of ['daire 5', 'B blok', 'Süperkent sitesi A blok', 'kat 3 daire 7', 'Şile']) {
    assert.equal(isStandaloneAddress(t), false, `detail expected: ${t}`);
  }
});

test('menu card: "menü kartını atar mısınız" / "menü kartı" ask for the menu, never the bare answer "menü"', () => {
  for (const t of ['menü kartını atar mısınız', 'menü kartı', 'Menü kartınızı gönderir misiniz']) {
    assert.equal(isMenuRequest(t), true, t);
    assert.equal(isBareMenuMention(t), false, t);
  }
  for (const t of ['kartla ödeyeceğim', 'kart menü', 'menü kart 2']) assert.equal(isMenuRequest(t), false, t);
});

test('G10 misspelt cash and personal payment questions (28.11 copy-env)', async () => {
  const { misspeltPaymentChoice, hasPersonalQuestionSignal, isPaymentQuestion } = await import('../nlu/flow-text-signals');
  for (const t of ['cahs', 'nkt', 'nakid', 'nakıt', 'nakitt', 'csh']) assert.equal(misspeltPaymentChoice(t), 'CASH', t);
  for (const t of ['kart', 'card', 'cart', 'evet', 'paket servis', 'nakit ile karti birlikte nasil yapariz acaba', 'vakit', 'vakit yok acele', 'çok vakit geçti', 'nakil', 'case', 'in that case card']) assert.equal(misspeltPaymentChoice(t), null, t);
  assert.ok(hasPersonalQuestionSignal('ödemeyi kapıda kartla yapabilir miyim önce söyleyin'));
  assert.ok(isPaymentQuestion('ödemeyi kapıda mı yapıyorum').asked);
  assert.ok(isPaymentQuestion('can I pay by card at the door?').asked);
  assert.ok(!hasPersonalQuestionSignal('kapıda nakit'));
});

test('sınıflama 28.11 G: more ways to ask for a person; not "insanlar beğendi"', async () => {
  const { isHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['bir yetkiliyle konuşmak istiyorum', 'lütfen bir insan yönlendirin', 'bir yetkiliye bağlayın', 'lütfen insana bağlayın',
    'Lütfen beni bir insana aktarın.', 'insana aktarın', 'I need to talk to the owner, please connect me', 'please give us a person',
    'please connect me to someone, urgent'])
    assert.ok(isHumanRequest(t), t);
  for (const t of ['insanlar çok beğeniyor', 'bunu arkadaşa aktarın lütfen sepete', 'connect the pizza to the drink deal'])
    assert.ok(!isHumanRequest(t), t);
});

test('sınıflama 28.11: the answer layer never claims a hand-over / note / change, nor a false refusal', async () => {
  const { claimsOrderAction } = await import('../nlu/conversation-answer.service');
  for (const t of ['Talebinizi restoran ekibine iletiyorum.', 'Canlı destek personelimize aktarılıyorsunuz.', 'Tamam, Karışık yerine Acılı olarak not aldım.',
    'Siparisinizi ben onaylayamiyorum.', "I'm sorry, I can't confirm the order myself.", 'We have noted that you would like to speak to someone.',
    "Of course, I'll update it.", 'Tamam, güncelliyorum.'])
    assert.ok(claimsOrderAction(t), t);
  for (const t of ['Margherita 400 TL, içinde mozzarella ve fesleğen var.', 'Paket servisimiz 30-40 dakikada gelir.', 'Hangi içeceği istersiniz?'])
    assert.ok(!claimsOrderAction(t), t);
});

test('review 28.11 (handoff): withdrawals and requests are not confused with order sentences', async () => {
  const { isHumanRequest, isHumanRequestWithdrawn } = await import('../nlu/flow-text-signals');
  for (const t of ['soğana gerek yok', 'çatal bıçak gerek yok', 'fatura gerek yok', 'kolayı vazgeçtim', 'kapıya gelince aramayın lütfen sipariş için', 'no need for cutlery', "it's fine, add a cola", 'never mind the cola, add fries'])
    assert.ok(!isHumanRequestWithdrawn(t), `not a withdrawal: ${t}`);
  for (const t of ['boşver', 'tamam gerek kalmadı', 'never mind', 'yetkiliye gerek yok artık', 'no need for a manager anymore', 'aramanıza gerek yok'])
    assert.ok(isHumanRequestWithdrawn(t), `withdrawal: ${t}`);
  for (const t of ['yetkiliye gerek yok', 'yetkiliye gerek kalmadı', 'operatöre gerek yok', 'operatörüm kartı reddetti, nakit ödemek istiyorum',
    'Kartla ödemek istiyorum ama operatörüm sms göndermiyor', 'Sorumluluk sizde, iade istiyorum', 'temsilcilik nerede'])
    assert.ok(!isHumanRequest(t), `not a request: ${t}`);
  for (const t of ['operatöre bağlayın', 'yetkiliyle görüşmek istiyorum', 'temsilciye bağlar mısınız', 'sorumluyla konuşmak istiyorum'])
    assert.ok(isHumanRequest(t), `request: ${t}`);
});

test('sınıflama 28.11 C: a removal wish written with a pick is kept for the line note', async () => {
  const { removalWish } = await import('../nlu/flow-text-signals');
  const opts = ['Cazip Pizza', 'Margherita', 'High Five Özel', 'Anadolu', 'Mantarsız Pizza'];
  assert.equal(removalWish('cazip pizza sucuksuz ve mısırsız olsun', opts), 'sucuksuz, mısırsız');
  assert.equal(removalWish('high five özel biber olmasın', opts), 'biber olmasın');
  assert.equal(removalWish('anadolu yoğurtsuz olsun', opts), 'yoğurtsuz');
  assert.equal(removalWish('margherita without basil', opts), 'without basil');
  for (const t of ['cazip pizza', 'no? ok. high five ozel', 'mantarsız pizza olsun', 'margherita lütfen', 'no problem, anadolu', 'pesto yazar mısınız']) {
    assert.equal(removalWish(t, opts), null, t);
  }
});

test('review 29.11 A3: "biriyle görüşmek istiyorum", "telefonla görüşmek istiyorum", "canlı destek yok mu", "patronla görüşmek istiyorum" are requests', async () => {
  const { isHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['biriyle görüşmek istiyorum', 'biriyle konuşabilir miyim', 'birisiyle görüşmem lazım', 'telefonla görüşmek istiyorum', 'telefonla konuşalım',
    'canlı destek yok mu', 'patronla görüşmek istiyorum', 'patronunuzla konuşmak istiyorum'])
    assert.ok(isHumanRequest(t), t);
});

test('review 29.11 A2: "insan" / "personel" need a talking verb, "manager" / "destek" alone in a sentence are no request', async () => {
  const { isHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['insan gibi pişmiş 2 lahmacun istiyorum', 'insan gibi bir pide lazım', '2 insan için menü istiyorum', 'insan başı bir porsiyon istiyorum',
    'teşekkürler, personeliniz çok ilgiliydi bir de 1 kola istiyorum', 'Personel menü istiyorum', 'Personel yemeği istiyorum 3 tane', 'Manager menü', 'manager menü 1 adet',
    'I want a manager pizza', 'destek menü', 'destek paket menü', 'Destek sok 5', 'sen insan mısın', 'insan mısın', 'yetkili bayi misiniz', 'yetkili misiniz', 'bu fiyata insana bir ayran verin'])
    assert.ok(!isHumanRequest(t), `not a request: ${t}`);
  for (const t of ['insanla konuşmak istiyorum', 'personelinizle görüşmek istiyorum', 'bir insana bağlayın', 'yetkili', 'evet yetkili', 'temsilci lütfen', 'canlı destek',
    'destek', 'destek lazım', 'a manager please', 'can I talk to the manager', 'manager', 'bot değil insan olsun lütfen', 'yetkili var mı'])
    assert.ok(isHumanRequest(t), `request: ${t}`);
});

test('review 29.11 A2 (EN): "manager" / "human" alone in a sentence are no request; "talk to a manager" is', async () => {
  const { isHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['are you a human?', 'are you human', 'the manager special pizza', '2 manager menus please', 'I want a manager pizza'])
    assert.ok(!isHumanRequest(t), `not a request: ${t}`);
  for (const t of ['I want to talk to a manager', 'I want to speak with your manager', 'connect me to a manager', 'can I talk to a human', 'human please', 'is there a manager?', 'I need a real person'])
    assert.ok(isHumanRequest(t), `request: ${t}`);
});

test('review 29.11 A1: "beni arayın" with a bell / door / courier / delivery / site / entrance context is a delivery note in ANY step; an explicit request beside it still counts', async () => {
  const { isHumanRequest, isExplicitHumanRequest, humanRequestRemainder } = await import('../nlu/flow-text-signals');
  for (const t of ['Gül sokak no 5 daire 3, zili çalmayın beni arayın', 'kapıyı çalmayın beni arayın', 'zil bozuk beni arayın', 'site girişinde beni arayın',
    'kuryeniz beni arasın', 'Gül sokak no 5 apartmana girince beni arayın', 'Gül sokak no 5 beni arayın inerim', 'teslimatta beni arayın', 'bebek uyuyor zil çalmasın beni arayın',
    'kapıda kart, gelirken beni arayın', 'Paket servis, zil çalışmıyor beni arayın'])
    assert.ok(!isHumanRequest(t), t);
  assert.ok(isHumanRequest('kurye gelmedi, yetkiliyle görüşmek istiyorum beni arayın'));
  // explicit only (address / payment steps): "beni arayın" alone is not one
  assert.ok(isHumanRequest('nakit, beni arayın'));
  assert.ok(!isExplicitHumanRequest('nakit, beni arayın'));
  for (const t of ['yetkiliyle görüşmek istiyorum', 'temsilciye bağlayın', 'müdürünüzle görüşmek istiyorum', 'canlı destek', 'insanla konuşmak istiyorum'])
    assert.ok(isExplicitHumanRequest(t), t);
  // what is left for the step
  assert.equal(humanRequestRemainder('Gül sokak no 5 daire 3, yetkiliyle görüşmek istiyorum'), 'Gül sokak no 5 daire 3');
  assert.equal(humanRequestRemainder('Atatürk Cad. No 12 yetkiliyle görüşmek istiyorum'), 'Atatürk Cad. No 12');
  assert.equal(humanRequestRemainder('nakit ve yetkiliyle görüşmek istiyorum'), 'nakit');
  assert.equal(humanRequestRemainder('merhaba, yetkiliyle görüşmek istiyorum lütfen'), '');
  assert.equal(humanRequestRemainder('yetkiliyle görüşmek istiyorum'), '');
});

test('review 29.11 A1 (EN): "call me when you arrive", "ring me at the gate" are delivery notes; "I want to talk to a manager" is a request; the rest of the clause is kept', async () => {
  const { isHumanRequest, isExplicitHumanRequest, humanRequestRemainder } = await import('../nlu/flow-text-signals');
  for (const t of ['call me when you arrive', 'ring me at the gate', 'please call me at the gate', 'Main st 5, the bell is broken, call me', 'call me when you are downstairs',
    'cash, ring me when you get here', 'the courier should call me', 'give me a call at the entrance'])
    assert.ok(!isHumanRequest(t), t);
  for (const t of ['I want to talk to a manager', 'call me back please', 'ring me', 'the bell is broken, I want to talk to a manager'])
    assert.ok(isHumanRequest(t), t);
  assert.ok(isHumanRequest('cash, call me') && !isExplicitHumanRequest('cash, call me'));
  assert.ok(isExplicitHumanRequest('Main st 5, I want to talk to a manager'));
  assert.equal(humanRequestRemainder('Main st 5, I want to talk to a manager'), 'Main st 5');
  assert.equal(humanRequestRemainder('Main st 5 I want to talk to a manager'), 'Main st 5');
  assert.equal(humanRequestRemainder('cash and can I speak to someone please'), 'cash');
  assert.equal(humanRequestRemainder('hi, I want to talk to a manager please'), '');
});

test('review 29.11 third ORTA-1: «patron» alone is a menu name — only «patronla görüşmek istiyorum», «patronunuzu verin» ask for a person', async () => {
  const { isHumanRequest, isExplicitHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['Patron burger istiyorum', 'patron menü istiyorum', '1 patron kebap verin', 'patron dürüm lazım', '1 patron menü daha istiyorum',
    '2 patron burger istiyorum', 'patron', 'patron menü var mı', 'Patronun tavsiyesini istiyorum']) {
    assert.ok(!isHumanRequest(t), `not a request: ${t}`);
    assert.ok(!isExplicitHumanRequest(t), `not explicit: ${t}`);
  }
  for (const t of ['patronla görüşmek istiyorum', 'patronla konuşmak istiyorum', 'patronunuzu verin', 'patronunuzla konuşmak istiyorum', 'patrona bağlayın'])
    assert.ok(isHumanRequest(t), `request: ${t}`);
});

test('review 29.11 third DÜŞÜK-7: «görüşürüz», «görüşmek üzere» are a goodbye, not a request; a request beside them still counts', async () => {
  const { isHumanRequest, isExplicitHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['personeliniz çok ilgiliydi teşekkürler görüşürüz', 'personel çok iyiydi, görüşmek üzere', 'Gerçek kişiyiz, görüşürüz',
    'yetkili arkadaşa teşekkürler görüşürüz', 'insanlar çok iyi görüşürüz', 'teşekkürler görüşmek üzere personelinize selamlar']) {
    assert.ok(!isHumanRequest(t), `not a request: ${t}`);
    assert.ok(!isExplicitHumanRequest(t), `not explicit: ${t}`);
  }
  for (const t of ['görüşürüz, ama önce yetkiliyle görüşmek istiyorum', 'personelinizle görüşmek istiyorum, görüşmek üzere'])
    assert.ok(isHumanRequest(t), `request: ${t}`);
});

test('review 29.11 third DÜŞÜK-8: «bir insan lazım», «need a human», «müşteri hizmetlerine bağlanmak istiyorum», «müdüre bağlar mısınız», «beni arar mısınız», «aloo kimse yok mu», «agent please» are requests', async () => {
  const { isHumanRequest, isExplicitHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['bir insan lazım', 'bana bir insan lazım', 'insan istiyorum', 'need a human', 'I need a human', 'Is this a bot? I want a human', 'talk to human',
    'can I speak to an agent', 'müşteri hizmetlerine bağlanmak istiyorum', 'müşteri hizmetlerinize bağlar mısınız', 'müdüre bağlar mısınız', 'müdür bey ile konuşabilir miyim',
    'müdür hanımla görüşmek istiyorum', 'beni arar mısınız', 'beni arayabilir misiniz', 'aloo kimse yok mu', 'kimse yok mu', 'alo orada kimse var mı', 'agent please', 'agent'])
    assert.ok(isHumanRequest(t), `request: ${t}`);
  for (const t of ['bir insan lazım', 'need a human', 'müşteri hizmetlerine bağlanmak istiyorum', 'müdüre bağlar mısınız', 'agent please', 'aloo kimse yok mu'])
    assert.ok(isExplicitHumanRequest(t), `explicit: ${t}`);
  // still no request
  for (const t of ['2 insan için menü istiyorum', 'iki insan lazım bu porsiyona', 'insan gibi bir pide lazım', 'Kola soğuk mudur?', 'kapıya gelince beni arar mısınız',
    'kuryeniz beni arayabilir mi', 'evde kimse yok kapıya bırakın', 'agent menü', 'I want a manager pizza'])
    assert.ok(!isHumanRequest(t), `not a request: ${t}`);
  // a call back to fix the address is a request (not a delivery note), even at the address step
  for (const t of ['Yanlış adres yazdım, beni arayın', 'adresi yanlış yazdım beni arar mısınız', 'adresim eksik kaldı beni arayın']) {
    assert.ok(isHumanRequest(t), `request: ${t}`);
    assert.ok(isExplicitHumanRequest(t), `explicit: ${t}`);
  }
  assert.ok(!isHumanRequest('adrese gelince beni arayın'));
  assert.ok(!isExplicitHumanRequest('nakit, beni arayın'));
});

test('review 29.11 third DÜŞÜK-8 (EN): «I need help from a person», «is there a manager I can talk to», «wrong address, call me» are requests; «call me when you arrive» stays a delivery note', async () => {
  const { isHumanRequest, isExplicitHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['I need help from a person', 'I need help from a real person', 'can I get help from someone', 'is there a manager I can talk to', 'live agent please',
    'I gave the wrong address, call me', 'my address is wrong, please call me']) {
    assert.ok(isHumanRequest(t), `request: ${t}`);
    assert.ok(isExplicitHumanRequest(t), `explicit: ${t}`);
  }
  for (const t of ['call me when you arrive', 'wrong address? no, call me when you arrive', 'agent burger please', 'help me pick a pizza'])
    assert.ok(!isHumanRequest(t), `not a request: ${t}`);
  assert.ok(isHumanRequest('cash, call me') && !isExplicitHumanRequest('cash, call me'));
});

test('review 29.11 third DÜŞÜK-9: only a withdrawal aimed at the person closes an open request — «personel menü istemiyorum» declines a menu', async () => {
  const { isHumanRequestWithdrawn } = await import('../nlu/flow-text-signals');
  for (const t of ['personel menü istemiyorum', 'Personel menüsüne gerek yok', 'insan gibi pişmiş lahmacun istemiyorum', 'manager menu, no need for fries', 'yetkili bayi değilseniz istemiyorum kola',
    'no need for fries on the manager burger', 'the staff were great, cancel the cola'])
    assert.ok(!isHumanRequestWithdrawn(t, { bare: false }), `not a withdrawal: ${t}`);
  for (const t of ['yetkiliye gerek yok', 'tamam yetkiliye gerek kalmadı', 'yetkili istemiyorum artık', 'hayır yetkiliyle görüşmek istemiyorum', 'personelle konuşmaya gerek yok',
    'aramanıza gerek yok', 'no need for a manager anymore', "I don't need a human", 'never mind the manager', 'müdürünüzle görüşmekten vazgeçtim',
    "I don't need to talk to a manager anymore", 'no need for staff'])
    assert.ok(isHumanRequestWithdrawn(t, { bare: false }), `withdrawal: ${t}`);
});

test('review 29.11 third DÜŞÜK-6: the rest of the message keeps the whole address, the next sentence and a yes; «Destek» / «Gerçek» street names are no request start', async () => {
  const { humanRequestRemainder, isHumanRequest } = await import('../nlu/flow-text-signals');
  const cases: Array<[string, string]> = [
    ['Atatürk Mah. Gerçek Sok. No 4 yetkiliyle görüşmek istiyorum', 'Atatürk Mah. Gerçek Sok. No 4'],
    ['Destek sokak no 5 yetkiliyle görüşmek istiyorum', 'Destek sokak no 5'],
    ['Gül sokak no 5 daire 2 lütfen bir yetkili ilgilensin', 'Gül sokak no 5 daire 2'],
    ['İnsan Hakları cad no 3 daire 5 müdürünüzle görüşmek istiyorum', 'İnsan Hakları cad no 3 daire 5'],
    ['Yetkili Sokak no 3, yetkiliyle görüşmek istiyorum', 'Yetkili Sokak no 3'],
    ['Atatürk Cad. No. 12 yetkiliyle görüşmek istiyorum', 'Atatürk Cad. No. 12'],
    ['Gül sokak 2. kat yetkiliyle görüşmek istiyorum', 'Gül sokak 2. kat'],
    ['Gül sokak no 5 yetkiliyle görüşmek istiyorum beni arayın', 'Gül sokak no 5'],
    ['Yetkiliyle görüşmek istiyorum. Nakit ödeyeceğim', 'Nakit ödeyeceğim'],
    ['Yetkiliyle görüşmek istiyorum. Adresim Gül sokak no 5', 'Adresim Gül sokak no 5'],
    ['evet, yetkiliyle görüşmek istiyorum', 'evet'],
    ['tamam onaylıyorum ama yetkiliyle de görüşmek istiyorum', 'tamam onaylıyorum'],
    ['paket servis, bir de yetkiliyle görüşmek istiyorum', 'paket servis'],
    ['insan gibi pişmiş lahmacun yetkiliyle görüşmek istiyorum', 'insan gibi pişmiş lahmacun'],
    ['bir yetkili beni arasın', ''],
    ['aloo kimse yok mu', ''],
    ['Can I talk to a real person', ''],
    ['please have someone call me', ''],
    ['merhaba, yetkiliyle görüşmek istiyorum lütfen', ''],
  ];
  for (const [t, rest] of cases) assert.equal(humanRequestRemainder(t), rest, t);
  for (const t of ['Destek sokak no 5', 'Gerçek sokak no 4', 'Atatürk Mah. Gerçek Sok. No 4', 'İnsan Hakları Cad. No 12', 'Yetkili Sokak no:3'])
    assert.ok(!isHumanRequest(t), `street, not a request: ${t}`);
});

test('review 29.11 third DÜŞÜK-6 (EN): the rest keeps «Main St. 5», the next sentence and a «yes»; the English lead-in of the request is dropped', async () => {
  const { humanRequestRemainder } = await import('../nlu/flow-text-signals');
  const cases: Array<[string, string]> = [
    ['Main St. 5, I want to talk to a manager', 'Main St. 5'],
    ['Main st 5 apt 2 please have a manager call me', 'Main st 5 apt 2'],
    ['I want to talk to a manager. I will pay cash', 'I will pay cash'],
    ['yes, I want to talk to a manager', 'yes'],
    ['I need help from a person', ''],
    ['is there a manager I can talk to', ''],
    ['agent please', ''],
    ['need a human', ''],
    ['Is this a bot? I want a human', 'Is this a bot'],
  ];
  for (const [t, rest] of cases) assert.equal(humanRequestRemainder(t), rest, t);
});
