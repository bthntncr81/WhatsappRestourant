/**
 * Centralized Turkish message templates for WhatsApp bot responses
 */

/**
 * Staff flag written FIRST into Order.notes when the customer gave a written
 * address instead of a pin. No commas (the NLU note merger splits on ',').
 */
export const TYPED_ADDRESS_NOTE = 'Konum paylasilmadi - yazili adres - bolge kontrolu yapilmadi';

/**
 * Marker phrase inside the explicit "please type your address" prompts. The
 * flow looks for it in outbound history to know it already asked (survives the
 * inactivity sub-state reset). Prisma `contains` is case-sensitive: keep the
 * exact lowercase spelling inside the templates.
 */
export const ADDRESS_ASK_MARKER = 'kuryemizin sizi bulabilmesi için';
/** The same marker as stored before the 28.11.2026 spelling fix (rows in the history still carry it). */
export const LEGACY_ADDRESS_ASK_MARKER = 'kuryemizin sizi bulabilmesi icin';

/**
 * Prisma `where` fragment that finds a stored message by ANY of the given
 * spellings. Texts were sent without Turkish characters until 28.11.2026, so a
 * history search for a fixed text must look for the new AND the old wording.
 * Spread it into a `where` that has no `OR` of its own.
 */
export function textContainsAny(...markers: string[]): { OR: Array<{ text: { contains: string } }> } {
  return { OR: markers.map((m) => ({ text: { contains: m } })) };
}

/**
 * Minutes between the inactivity warning and the automatic cancel. The worker
 * (inactivity-timeout.service) waits exactly this long, and the warning text
 * quotes it — one number, so the two can never drift apart again.
 */
export const INACTIVITY_CANCEL_MINUTES = 2;

/**
 * Inactivity warning wordings before 14.11.2026 — old rows still in the history.
 * The live worker (built 26.08) still sends the "⏳ " form until it is rebuilt;
 * the API's last-question filter never recognised it.
 */
const LEGACY_INACTIVITY_WARNING_TEXT =
  'Siparisiniz hala devam ediyor mu?\n\nDevam etmek icin herhangi bir mesaj gonderin.\n1 dakika icerisinde yanit alinmazsa siparisiniz *iptal* edilecektir.';
export const LEGACY_INACTIVITY_WARNINGS = [LEGACY_INACTIVITY_WARNING_TEXT, `⏳ ${LEGACY_INACTIVITY_WARNING_TEXT}`];

/**
 * Body of the option-selection list ("2'li Efsane Pizza / 1. Efsane Pizza
 * Seçimi"). A group whose name already says "seçimi / seçenekleri" is not
 * followed by another "seçiminiz" (High Five 13.11: "Efsane Pizza Seçimi
 * seçiminiz:"). The options travel in the list behind the "Seçenekler" button,
 * which a customer can miss — the second line says where they are and that a
 * typed name works too.
 */
export function optionSelectionPrompt(itemName: string, stepNumber: number, groupName: string): string {
  const folded = groupName
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .replace(/ç/g, 'c')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .trim();
  const label = /\b(secimi|secim|secimleri|secenek|secenegi|secenekleri)$/.test(folded)
    ? groupName
    : `${groupName} seçiminiz`;
  return `${itemName}\n${stepNumber}. ${label}:\n_Seçenekler listesinden seçebilir ya da adını yazabilirsiniz._`;
}

/**
 * Order.notes without the written-address staff flag. The flag is an
 * instruction for staff; every customer-facing summary must drop it.
 */
export function stripTypedAddressNote(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const rest = notes
    .split(' | ')
    .filter((p) => !p.startsWith(TYPED_ADDRESS_NOTE))
    .join(' | ')
    .trim();
  return rest || null;
}

interface OrderSummaryItem {
  name: string;
  qty: number;
  price: number;
  originalPrice?: number;
  options?: string[];
  notes?: string | null;
}

export const TEMPLATES = {
  // ==================== GREETING ====================
  greeting:
    'Merhaba, hoş geldiniz. Bugün ne yemek istersiniz?',

  // ==================== ORDER ====================
  orderSummary(items: OrderSummaryItem[], total: number, deliveryFee?: number, orderNotes?: string | null): string {
    let msg = 'Siparişiniz:\n\n';
    items.forEach((i) => {
      let line = `  ${i.qty}x ${i.name}`;
      if (i.options && i.options.length > 0) {
        line += ` (${i.options.join(', ')})`;
      }
      if (i.originalPrice && i.originalPrice > i.price) {
        line += ` - ~${(i.qty * i.originalPrice).toFixed(2)} TL~ *${(i.qty * i.price).toFixed(2)} TL*`;
      } else {
        line += ` - ${(i.qty * i.price).toFixed(2)} TL`;
      }
      if (i.notes) {
        line += `\n    Not: ${i.notes}`;
      }
      msg += line + '\n';
    });
    msg += `\nAra Toplam: ${total.toFixed(2)} TL`;
    if (deliveryFee != null && deliveryFee > 0) {
      msg += `\nTeslimat Ücreti: ${deliveryFee.toFixed(2)} TL`;
      msg += `\nGenel Toplam: ${(total + deliveryFee).toFixed(2)} TL`;
    }
    if (orderNotes) {
      msg += `\n\nNot: ${orderNotes}`;
    }
    return msg;
  },

  orderConfirmButtons: {
    buttons: [
      { id: 'confirm_order', title: 'Onayla' },
      { id: 'cancel_order', title: 'İptal' },
    ],
  },

  orderEmpty: 'Sepetiniz şu an boş. Ne almak istersiniz?',

  orderItemAdded(itemName: string, qty: number): string {
    return `${qty}x ${itemName} sepete eklendi.`;
  },

  seamlessAdditionConfirmed(orderNumber: number, addedItems: string, additionTotal: number, newTotal: number): string {
    return (
      `*${addedItems}* siparişinize (#${orderNumber}) eklendi!\n\n` +
      `Ek tutar: ${additionTotal.toFixed(2)} TL\n` +
      `Yeni toplam: ${newTotal.toFixed(2)} TL`
    );
  },

  seamlessAdditionPaymentNeeded(orderNumber: number, addedItems: string, additionTotal: number, paymentUrl: string, newTotal: number): string {
    return (
      `*${addedItems}* siparişinize (#${orderNumber}) eklendi!\n\n` +
      `Ek tutar: ${additionTotal.toFixed(2)} TL\n` +
      `Ek ödeme için: ${paymentUrl}\n\n` +
      `Yeni toplam: ${newTotal.toFixed(2)} TL`
    );
  },

  // ==================== PAYMENT CHANGE ====================

  paymentChangeLinkSent(orderNumber: number, total: number, url: string): string {
    return (
      `Sipariş #${orderNumber} için online ödeme linki:\n\n` +
      `${url}\n\n` +
      `Toplam: ${total.toFixed(2)} TL\n` +
      `Link 30 dakika geçerlidir.\n` +
      `Vazgeçmek için *"iptal"* yazabilirsiniz.`
    );
  },

  paymentChangeSuccess(orderNumber: number): string {
    return (
      `*Online ödemeniz başarıyla alındı!*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Ödeme yöntemi güncellendi: Online kredi kartı`
    );
  },

  // ==================== INACTIVITY TIMEOUT ====================

  // The minutes come from INACTIVITY_CANCEL_MINUTES — the same number the
  // worker waits. The text said "1 dakika" while the order was cancelled 2
  // minutes later (High Five 13.11: warning 15:39, cancel 15:41).
  inactivityWarning:
    'Siparişiniz hâlâ devam ediyor mu?\n\nDevam etmek için herhangi bir mesaj gönderin.\n' +
    `${INACTIVITY_CANCEL_MINUTES} dakika içinde yanıt alınmazsa siparişiniz *iptal* edilecektir.`,

  inactivityCancelled:
    'Uzun süredir yanıt alınamadığı için siparişiniz iptal edildi.\n\nYeni sipariş için istediğiniz ürünleri yazabilirsiniz.',

  inactivityResumed:
    'Siparişiniz devam ediyor. Kaldığınız yerden devam edebilirsiniz.',

  // ==================== LOCATION ====================
  // The pin is preferred but never mandatory: a customer who does not want to
  // share a location can always continue with a written address.
  locationRequest:
    'Teslimat için konumunuzu aşağıdaki butonla paylaşın.\n' +
    'Konum paylaşmak istemezseniz açık adresinizi de yazabilirsiniz (mahalle, sokak veya site adı, bina/kapı no, kat/daire).',

  /**
   * Out-of-area pin. Built from structured fields (never from geo.service's
   * panel message) and always offers a way to finish the order.
   */
  locationOutOfService(o: { distanceKm: number | null; radiusKm: number | null; pickupDiscountPercent?: number | null }): string {
    const head =
      o.distanceKm != null && o.radiusKm != null
        ? `Konumunuz şubemize yaklaşık *${o.distanceKm.toFixed(1)} km* uzaklıkta, paket servis alanımız *${o.radiusKm} km*.`
        : 'Gönderdiğiniz konum paket servis alanımızın dışında görünüyor. Konum pini bazen yanlış yere düşebilir.';
    return (
      `${head}\n\nSiparişinizi kaybetmeyelim, sepetiniz aynen duruyor:\n` +
      `- *Gel Al*: hazır olunca şubemizden alırsınız${o.pickupDiscountPercent ? ` (%${o.pickupDiscountPercent} indirimli)` : ''}\n` +
      '- *Başka Konum*: konum yanlış düştüyse yenisini gönderin\n' +
      '- *Adresimi Yazayım*: açık adresinizi yazın, ekibimiz teslimat bölgesini kontrol etsin\n\n' +
      'Vazgeçmek isterseniz *iptal* yazabilirsiniz.'
    );
  },

  // Titles must stay <= 20 chars: the provider does not truncate and Meta
  // rejects the whole message (the customer would get nothing).
  locationOutOfServiceButtons: [
    { id: 'oos_pickup', title: "Gel Al'a Geç" },
    { id: 'oos_new_location', title: 'Başka Konum Gönder' },
    { id: 'oos_type_address', title: 'Adresimi Yazayım' },
  ],

  /** Reply to "size cok yakin nasil yani" after an out-of-area pin. */
  outOfAreaComplaint(o: { distanceKm: number | null; radiusKm: number | null; storeName: string | null; storePhone: string | null }): string {
    let msg = 'Haklısınız olabilir, kusura bakmayın.';
    if (o.distanceKm != null) {
      msg +=
        ` Paylaştığınız konum ${o.storeName ? `*${o.storeName}* şubemize` : 'şubemize'} ${o.distanceKm.toFixed(1)} km görünüyor` +
        (o.radiusKm ? `; paket servis alanımız şu an ${o.radiusKm} km.` : '.');
    }
    msg += '\nKonum pini bazen yanlış yere düşebiliyor. Açık adresinizi yazarsanız ekibimiz kontrol etsin, ya da siparişinizi Gel Al olarak hazırlayalım.';
    if (o.storePhone) {
      msg += `\nDilerseniz bizi ${o.storePhone} numarasından da arayabilirsiniz.`;
    }
    return msg;
  },

  locationConfirmed(storeName: string, deliveryFee: number, distance: number | null): string {
    return (
      `*${storeName}* şubemizden teslimat yapılacak.\n` +
      (distance != null && distance > 0 ? `Mesafe: ${distance.toFixed(1)} km\n` : '') +
      `Teslimat ücreti: ${deliveryFee.toFixed(2)} TL`
    );
  },

  // ---- Written address (no pin) ----
  typedAddressPrompt:
    'Tabii, konum paylaşmadan da sipariş verebilirsiniz. Açık adresinizi yazar mısınız? ' +
    'Mahalle, sokak veya site adı, bina/kapı no ve kat/daire bilgisi kuryemizin sizi bulabilmesi için yeterli.',

  typedAddressDetailAsk(partial: string): string {
    return (
      `Adresinizi aldım: *${partial}*\n` +
      'Açık adresinizi tamamlamak için mahalle, sokak veya site adı, bina/kapı no ve kat/daire bilgisini de yazar mısınız? ' +
      'Bu bilgi kuryemizin sizi bulabilmesi için gerekli. İsterseniz konumunuzu paylaşmanız da yeterli.'
    );
  },

  typedAddressAccepted(address: string, storeName: string | null, deliveryFee: number | null): string {
    return (
      `Teslimat adresiniz: *${address}*\n` +
      'Konum paylaşılmadığı için adresiniz ekibimiz tarafından kontrol edilecek.' +
      (storeName ? `\n*${storeName}* şubemizden teslimat yapılacak.` : '') +
      (deliveryFee != null && deliveryFee > 0
        ? `\nTeslimat ücreti: ${deliveryFee.toFixed(2)} TL (adres kontrolünden sonra kesinleşir)`
        : '') +
      '\nBlok, daire veya tarif eklemek isterseniz şimdi yazabilirsiniz.'
    );
  },

  typedAddressContinueButtons: {
    body: 'Konum paylaşmadan devam etmek için:',
    buttons: [{ id: 'use_typed_address', title: 'Bu adresle devam' }],
  },

  locationRequestWithParked(address: string): string {
    return (
      `Daha önce yazdığınız adres: *${address}*\n` +
      'Konumunuzu paylaşırsanız bölge kontrolünü hemen yaparız. Konum paylaşmadan bu adresle de devam edebilirsiniz.'
    );
  },

  deliveryNoteSaved:
    'Teslimat notunuzu aldım. Teslimat için konumunuzu paylaşabilir ya da açık adresinizi yazabilirsiniz.',

  /** A pin that arrived before the order was confirmed; it IS reused at the address step. */
  locationReceivedEarly:
    'Konumunuzu aldım, siparişinizi onayladıktan sonra teslimat adımında kullanacağım.',

  pinReused: 'Daha önce paylaştığınız konumu teslimat için kullanıyorum.',

  // ---- A product named after the order was confirmed, without clear add wording ----
  midFlowAddAsk(itemName: string): string {
    return `*${itemName}* siparişinize eklensin mi?`;
  },

  midFlowAddButtons: [
    { id: 'mid_add_yes', title: 'Evet, ekle' },
    { id: 'mid_add_no', title: 'Hayır, eklemeyin' },
  ],

  midFlowAddDeclined: 'Tamam, siparişinize bir şey eklemedim.',

  // ---- Payment questions (answered in any phase) ----
  paymentInfo(o: {
    subtotal: number | null;
    isPickup: boolean;
    deliveryFee: number | null;
    feeIsEstimate: boolean;
    onlineEnabled: boolean;
    bankTransferAsked: boolean;
    preConfirm: boolean;
  }): string {
    let msg =
      o.subtotal != null && o.subtotal > 0
        ? `Sepet tutarınız: ${o.subtotal.toFixed(2)} TL`
        : 'Sepetiniz şu an boş.';
    if (!o.isPickup && o.deliveryFee != null && o.deliveryFee > 0) {
      msg += `\nPaket servis teslimat ücreti: ${o.deliveryFee.toFixed(2)} TL${o.feeIsEstimate ? ' (adres kontrolünden sonra kesinleşir)' : ''}`;
    }
    msg +=
      `\n\nÖdemeyi ${o.isPickup ? 'kasada' : 'kapıda'} nakit veya kredi kartı ile` +
      (o.onlineEnabled ? ' ya da size göndereceğimiz online ödeme linkiyle' : '') +
      ' yapabilirsiniz.';
    if (o.bankTransferAsked) msg += '\nIBAN / havale / EFT ile ödeme almıyoruz.';
    if (o.preConfirm) msg += '\nSiparişinizi onayladığınızda ödeme yöntemini birlikte seçelim.';
    return msg;
  },

  paymentInfoConfirmed(orderNumber: number, total: number, paymentMethod: string | null, bankTransferAsked: boolean): string {
    const label =
      paymentMethod === 'CASH' ? 'Nakit' : paymentMethod === 'CREDIT_CARD' ? 'Kredi kartı' : null;
    return (
      `Sipariş #${orderNumber} tutarı: ${total.toFixed(2)} TL` +
      (label ? `\nSeçtiğiniz ödeme: ${label}.` : '') +
      (bankTransferAsked ? '\nIBAN / havale / EFT ile ödeme almıyoruz.' : '')
    );
  },

  // ---- Undo of a cart change made after the order was confirmed ----
  midFlowUndoHint: 'Yanlış eklendiyse *geri al* yazmanız yeterli.',

  midFlowUndoDone(cart: string, moreToUndo: boolean): string {
    return (
      `Tamam, son değişiklik geri alındı.\n\nGüncel siparişiniz:\n\n${cart}` +
      (moreToUndo ? '\n\nOndan önceki değişiklik de yanlışsa tekrar *geri al* yazın.' : '') +
      '\n\nYerine başka bir şey eklemek isterseniz yazabilirsiniz.'
    );
  },

  midFlowUndoNothing(cart: string): string {
    return (
      `Siparişinizde şu an bunlar var:\n\n${cart}\n\n` +
      'Neyi değiştirmek istersiniz? Çıkarmak istediğiniz ürünün adını yazabilirsiniz (örnek: _kolayı çıkar_).'
    );
  },

  locationMinBasketNotMet(minBasket: number, currentTotal: number): string {
    return (
      `Minimum sepet tutarı ${minBasket.toFixed(2)} TL.\n` +
      `Mevcut sepetiniz: ${currentTotal.toFixed(2)} TL\n\n` +
      `Lütfen daha fazla ürün ekleyin veya *"iptal"* yazın.`
    );
  },

  reminderSendLocation:
    'Teslimat için konum pininizi paylaşabilir ya da açık adresinizi yazabilirsiniz (mahalle, sokak veya site adı, bina/kapı no, kat/daire).',

  // ==================== ADDRESS COLLECTION ====================
  addressRequest:
    'Lütfen teslimat adresinizi yazın.\n' +
    'Örnek: _Atatürk Mah. Cumhuriyet Cad. No:12 Daire:5_',

  addressConfirmation(address: string): string {
    return (
      `Teslimat adresiniz:\n\n` +
      `*${address}*`
    );
  },

  addressConfirmButtons: {
    body: 'Bu adres doğru mu?',
    buttons: [
      { id: 'address_confirm', title: 'Evet, Doğru' },
      { id: 'address_retry', title: 'Hayır, Değiştir' },
    ],
  },

  addressRetry:
    'Lütfen teslimat adresinizi tekrar yazın.',

  // ==================== PAYMENT ====================
  paymentMethodButtons: {
    body: 'Ödeme yöntemini seçin:',
    buttons: [
      { id: 'pay_cash', title: 'Nakit (kapıda)' },
      { id: 'pay_card_door', title: 'Kart (kapıda)' },
      { id: 'pay_card_online', title: 'Online Kredi Kartı' },
    ],
  },

  // The online card link could not be created (iyzico not set up for the
  // tenant, or an iyzico error). The reason goes to the log and to the staff;
  // the customer only learns that online payment is off and what is left.
  // The model did not answer in time (twice): the customer did nothing wrong (29.11)
  temporaryGlitch: 'Kısa bir aksaklık oldu, mesajınızı tekrar gönderir misiniz?',

  // A bare "kart" when online payment is set up: one question (owner default 29.11)
  cardWhereQuestion: {
    body: 'Kartla kapıda mı ödemek istersiniz, yoksa şimdi online mı?',
    buttons: [
      { id: 'pay_card_door', title: 'Kart (kapıda)' },
      { id: 'pay_card_online', title: 'Online Kredi Kartı' },
    ],
  },
  cardWhereQuestionPickup: {
    body: 'Kartla kasada mı ödemek istersiniz, yoksa şimdi online mı?',
    buttons: [
      { id: 'pay_card_door', title: 'Kart (kasada)' },
      { id: 'pay_card_online', title: 'Online Kredi Kartı' },
    ],
  },

  onlinePaymentUnavailable:
    'Online ödeme şu an kullanılamıyor. Kapıda nakit ya da kart ile ödeyebilirsiniz.',
  onlinePaymentUnavailablePickup:
    'Online ödeme şu an kullanılamıyor. Kasada nakit ya da kart ile ödeyebilirsiniz.',

  paymentLinkSent(url: string): string {
    return (
      `Kredi kartı ile ödeme için aşağıdaki linke tıklayınız:\n\n` +
      `${url}\n\n` +
      `Link 30 dakika geçerlidir.\n` +
      `Nakit ödemeye geçmek için *"nakit"* yazabilirsiniz.`
    );
  },

  paymentSuccess(orderNumber: number): string {
    return (
      `*Ödemeniz başarıyla alındı!*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Restoran onayınız bekleniyor...`
    );
  },

  paymentFailed:
    'Ödeme başarısız oldu.\nTekrar denemek için *"kart"*, nakit ödemek için *"nakit"* yazın.',

  cashConfirmed(orderNumber: number): string {
    return (
      `*Siparişiniz alındı!*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Ödeme: Kapıda nakit\n` +
      `Restoran onayınız bekleniyor...`
    );
  },

  reminderPayment(url: string): string {
    return (
      `Ödeme bekleniyor.\n\n` +
      `Ödeme linkiniz: ${url}\n\n` +
      `Nakit ödemek için *"nakit"* yazabilirsiniz.`
    );
  },

  /** The checkout link is older than 30 minutes; the payment buttons follow. */
  paymentLinkExpired: 'Ödeme linkinin süresi doldu. Lütfen ödeme yöntemini tekrar seçin.',

  pendingConfirmation(orderNumber: number): string {
    return (
      `Sipariş No: #${orderNumber}\n` +
      `Siparişiniz restoran tarafından onay bekliyor.\n` +
      `Onaylanınca size bildirim göndereceğiz.`
    );
  },

  restaurantApproved(orderNumber: number): string {
    return (
      `*Siparişiniz onaylandı!*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Siparişiniz hazırlanıyor!\n` +
      `Tahmini hazırlık süresi: 25-30 dakika`
    );
  },

  // ==================== ORDER STATUS UPDATES ====================
  orderPreparing(orderNumber: number): string {
    return (
      `*Siparişiniz hazırlanıyor!*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Tahmini süre: 25-30 dakika`
    );
  },

  orderReady(orderNumber: number): string {
    return (
      `*Siparişiniz hazır!*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Kurye yola çıkmak üzere!`
    );
  },

  orderDelivered(orderNumber: number): string {
    return (
      `*Siparişiniz teslim edildi!*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Afiyet olsun!\n` +
      `Tekrar sipariş için ürün yazabilirsiniz.`
    );
  },

  orderCancelledNotification(orderNumber: number): string {
    return (
      `*Siparişiniz iptal edildi.*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Yeni sipariş için ürün yazabilirsiniz.`
    );
  },

  // ==================== ORDER ADDITION ====================
  additionPrompt(orderNumber: number): string {
    return `Mevcut siparişiniz (#${orderNumber}) var. Ekleme mi yapmak istiyorsunuz, yoksa yeni sipariş mi vermek istiyorsunuz?`;
  },

  additionStarted(parentOrderNumber: number): string {
    return (
      `Sipariş #${parentOrderNumber}'e ekleme yapıyorsunuz.\n` +
      `Eklemek istediğiniz ürünleri yazın.`
    );
  },

  newOrderPrompt: 'Yeni siparişiniz için buyurun, ne alalım?',

  additionNotAllowed(orderNumber: number): string {
    return (
      `Sipariş #${orderNumber} teslim edilmiş veya iptal edilmiş.\n` +
      `Yeni sipariş vermek için ürün adını yazın.`
    );
  },

  additionReadyFoodOnly(nonReadyItemNames: string): string {
    return (
      `Siparişiniz hazır durumunda olduğu için sadece hazır ürünler eklenebilir.\n` +
      `Şu ürünler eklenemez: *${nonReadyItemNames}*\n\n` +
      `Lütfen sadece hazır ürünler seçin veya *"iptal"* yazın.`
    );
  },

  additionApproved(orderNumber: number): string {
    return (
      `*Eklemeniz onaylandı!*\n\n` +
      `Sipariş #${orderNumber}\n` +
      `Ek ürünleriniz hazırlanıyor.`
    );
  },

  additionRejected(orderNumber: number, reason: string): string {
    return (
      `*Eklemeniz reddedildi.*\n\n` +
      `Sipariş #${orderNumber}\n` +
      `Neden: *${reason}*\n\n` +
      `Yeni sipariş vermek için ürün adını yazabilirsiniz.`
    );
  },

  orderRejected(orderNumber: number, reason: string): string {
    return (
      `*Siparişiniz reddedildi.*\n\n` +
      `Sipariş No: #${orderNumber}\n` +
      `Neden: *${reason}*\n\n` +
      `Yeni sipariş vermek için ürün adını yazabilirsiniz.`
    );
  },

  refundInitiated(orderNumber: number): string {
    return (
      `Sipariş #${orderNumber} için ödeme iadesi başlatıldı.\n` +
      `İadeniz 3-5 iş günü içerisinde kartınıza yansıyacaktır.`
    );
  },

  // ==================== SAVED ADDRESSES ====================
  savedAddressListHeader: 'Kayıtlı adresleriniz:',
  savedAddressListButton: 'Adres Seç',
  newAddressRowTitle: 'Yeni Adres',
  newAddressRowDescription: 'Konum paylaşın veya adres yazın',
  parkedAddressRowTitle: 'Yazdığınız adres',

  askSaveAddressButtons: {
    body: 'Bu adresi kaydetmek ister misiniz?',
    buttons: [
      { id: 'save_address_yes', title: 'Evet, Kaydet' },
      { id: 'save_address_no', title: 'Hayır' },
    ],
  },

  askAddressNameButtons: {
    body: 'Bu adrese bir isim verin:',
    buttons: [
      { id: 'addr_name_ev', title: 'Ev' },
      { id: 'addr_name_is', title: 'İş' },
      { id: 'addr_name_diger', title: 'Diğer' },
    ],
  },

  addressSaved(name: string): string {
    return `Adres *"${name}"* olarak kaydedildi.`;
  },

  addressNotSaved: 'Tamam, adres kaydedilmedi.',

  // Only for a saved address that no longer exists; an out-of-area saved
  // address gets the out-of-area options instead.
  savedAddressInvalid:
    'Seçtiğiniz kayıtlı adres bulunamadı.\nYeni konum paylaşabilir ya da açık adresinizi yazabilirsiniz.',

  savedAddressOutOfArea(name: string): string {
    return `Kayıtlı adresiniz *${name}* şu an teslimat alanımızın dışında görünüyor.`;
  },

  // ==================== STORE STATUS ====================
  storeClosed: 'Şu anda kapalıyız. Açıldığımızda tekrar sipariş verebilirsiniz.',

  // ==================== GENERAL ====================
  orderCancelled: 'Siparişiniz iptal edildi.\nYeni sipariş için istediğiniz ürünleri yazabilirsiniz.',

  orderConfirmedNewOrder:
    'Siparişiniz işleniyor. Başka bir isteğiniz olursa buradayım.',

  clarificationFallback:
    'Bunu tam çıkaramadım. Neyi merak ediyorsunuz ya da ne almak istersiniz?',

  agentHandoff:
    'Sizi bir temsilciye yönlendiriyorum. Lütfen bekleyin...',

  // ==================== MENU MEDIA ====================
  menuMediaIntro: 'Menümüze göz atın:',

  menuMediaFooter: 'Beğendiğiniz bir şey var mı?',

  menuNotAvailable:
    'Menü görseli henüz yüklenmemiş ama ürünlerimizi size sayabilirim. Ne tür bir şey arıyorsunuz?',

  /** Sent instead of menuMediaFooter when a step question is still open; that question follows it. */
  menuResumeBridge: 'Kaldığımız yerden devam edelim 👇',

  // ==================== UPSELL ====================
  upsellButtons(price: number): { buttons: Array<{ id: string; title: string }> } {
    return {
      buttons: [
        { id: 'upsell_accept', title: `Ekle ${price.toFixed(0)} TL` },
        { id: 'upsell_reject', title: 'Hayır' },
      ],
    };
  },

  /** The open upsell asked again (the original, possibly AI-written, text is not stored). */
  upsellReask(itemName: string, price: number): string {
    return `Siparişinize *${itemName}* ekleyelim mi? (${price.toFixed(0)} TL)`;
  },

  // ==================== SATISFACTION SURVEY ====================
  surveyAsk(orderNumber: number): string {
    return (
      `Sipariş #${orderNumber} teslim edildi!\n\n` +
      `Hizmetimizi nasıl buldunuz?\n` +
      `Lütfen 1-5 arası puan verin:`
    );
  },

  surveyButtons: {
    // Titles are plain text (no star emoji). The rating is carried by the id,
    // so the handler is unaffected.
    buttons: [
      { id: 'survey_5', title: '5 - Çok iyi' },
      { id: 'survey_3', title: '3 - Orta' },
      { id: 'survey_1', title: '1 - Kötü' },
    ],
  },

  surveyAskComment:
    'Geri bildiriminiz için teşekkürler. Bizi daha iyi yapabilmemiz için neler yaşadığınızı kısa bir mesajla yazar mısınız?',

  surveyThanksGood:
    'Çok teşekkür ederiz! Sizi memnun ettiğimize sevindik. Yine bekleriz!',

  surveyThanksBad:
    'Geri bildiriminiz için teşekkürler. Sorunuzu en kısa sürede değerlendireceğiz. Özür dileriz!',

  surveyThanksNeutral:
    'Puan için teşekkürler! Daha iyisini yapmak için çalışacağız.',

  // ==================== REORDER / FAVORITES ====================
  favoritesListHeader(count: number): string {
    return `En çok sipariş verdiğiniz ${count} ürün`;
  },

  favoritesListButton: 'Favorilerim',

  favoritesListHeaderText: 'Favorileriniz',

  noFavoritesYet:
    'Henüz sipariş geçmişiniz yok. Sipariş verdikten sonra favorileriniz burada görünecek!',

  // ==================== BROADCAST / CAMPAIGN ====================
  broadcastOptInAsk:
    'Kampanyalarımızdan ve size özel fırsatlardan haberdar olmak ister misiniz?',

  broadcastOptInButtons: {
    buttons: [
      { id: 'broadcast_yes', title: 'Evet, istiyorum' },
      { id: 'broadcast_no', title: 'Hayır' },
    ],
  },

  broadcastOptInConfirmed:
    'Harika! Size özel kampanyalar ve fırsatlar hakkında bildirim göndereceğiz. ' +
    'İstediğiniz zaman "kampanya istemiyorum" yazarak iptal edebilirsiniz.',

  broadcastOptOutConfirmed:
    'Tamam, kampanya bildirimleri kapatıldı. ' +
    'İstediğiniz zaman "kampanya" yazarak tekrar açabilirsiniz.',
};

/**
 * Wordings that were stored in the message history BEFORE the 28.11.2026
 * spelling fix (Turkish characters). The flow compares stored rows with
 * TEMPLATES text (store-closed repeat guard, "last question" filter), so each
 * comparison must accept the old row as well as the new one.
 */
export const LEGACY_TEXTS = {
  storeClosed: 'Suanda kapaliyiz. Acildigimizda tekrar siparis verebilirsiniz.',
  menuMediaIntro: 'Menumuze goz atin:',
  menuMediaFooter: 'Begendiginiz bir sey var mi?',
  menuNotAvailable:
    'Menu gorseli henuz yuklenmemis ama urunlerimizi size sayabilirim. Ne tur bir sey ariyorsunuz?',
  menuResumeBridge: 'Kaldigimiz yerden devam edelim 👇',
  inactivityResumed: 'Siparisiniz devam ediyor. Kaldiginiz yerden devam edebilirsiniz.',
};

/**
 * Wordings of the 28.11 spelling fix that still had a mistake (review 29.11
 * A8: «var mi?» for «var mı?»). Rows written with them are still recognised.
 */
export const LEGACY_MIXED_TEXTS = {
  menuMediaFooter: 'Beğendiğiniz bir şey var mi?',
};

/** Old order-status notices (same shape as the TEMPLATES functions, old spelling). */
export const LEGACY_ORDER_NOTICE_TEMPLATES: Array<(orderNumber: number) => string> = [
  (n) =>
    `Siparis No: #${n}\n` +
    `Siparisiniz restoran tarafindan onay bekliyor.\n` +
    `Onaylaninca size bildirim gonderecegiz.`,
  (n) =>
    `*Siparisiniz onaylandi!*\n\n` +
    `Siparis No: #${n}\n` +
    `Siparisiniz hazirlaniyor!\n` +
    `Tahmini hazirlık suresi: 25-30 dakika`,
  (n) => `*Eklemeniz onaylandi!*\n\n` + `Siparis #${n}\n` + `Ek urunleriniz hazirlaniyor.`,
  (n) => `*Siparisiniz hazirlaniyor!*\n\n` + `Siparis No: #${n}\n` + `Tahmini sure: 25-30 dakika`,
  (n) => `*Siparisiniz hazir!*\n\n` + `Siparis No: #${n}\n` + `Kurye yola cikmak uzere!`,
  (n) =>
    `*Siparisiniz teslim edildi!*\n\n` +
    `Siparis No: #${n}\n` +
    `Afiyet olsun!\n` +
    `Tekrar siparis icin urun yazabilirsiniz.`,
  (n) =>
    `*Siparisiniz iptal edildi.*\n\n` + `Siparis No: #${n}\n` + `Yeni siparis icin urun yazabilirsiniz.`,
];
