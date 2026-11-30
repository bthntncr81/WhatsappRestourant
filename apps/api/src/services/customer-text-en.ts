/**
 * English versions of the bot's fixed Turkish messages (owner decision
 * 28.11.2026: a customer who writes English gets fixed messages and buttons in
 * English). Applied once, at send time, by whatsapp.service — the flow keeps
 * building and storing the Turkish text, so every history check that looks
 * for a Turkish marker keeps working and a Turkish customer sees no change.
 *
 * Menu data (product, pack, option and group names, prices) is not translated:
 * the customer picks and types those names. Free text from the AI is written
 * in the customer's language by the prompt, and passes through untouched
 * (none of the rules below match English).
 *
 * Order: full templates first (exact text), then fixed sentences, then line
 * patterns with dynamic parts. Longer keys win over shorter ones.
 *
 * Spelling: the fixed texts were sent without Turkish characters ("Siparisiniz
 * alindi") until 28.11.2026. The keys below are written in the correct
 * spelling; the old ASCII spelling of every key is derived automatically
 * (foldAscii) and the line patterns accept both spellings (bothSpellings), so
 * history rows stored before the fix still translate in the staff panel.
 */
import { TEMPLATES, INACTIVITY_CANCEL_MINUTES, LEGACY_TEXTS, LEGACY_MIXED_TEXTS } from './message-templates';
import {
  WHATSAPP_KVKK_MESSAGE,
  WHATSAPP_KVKK_ACCEPTED,
  WHATSAPP_MARKETING_ASK,
  WHATSAPP_MARKETING_ACCEPTED,
  WHATSAPP_MARKETING_DECLINED,
} from './legal-texts';

// ---------------------------------------------------------------- whole messages / fixed sentences

const PHRASES: Array<[string, string]> = [
  // ---- legal (texts as sent on WhatsApp) ----
  [
    WHATSAPP_KVKK_MESSAGE,
    'To prepare your order, some of your personal data is processed.\n\n' +
      'By continuing you accept:\n' +
      '• the processing of your personal data for your order\n' +
      '• the analysis of your messages by artificial intelligence\n' +
      '• the processing of your data through WhatsApp and third-party services\n\n' +
      'Reply to this message to continue with your order.',
  ],
  [
    WHATSAPP_KVKK_ACCEPTED,
    'Thank you! Your consent has been recorded.\n\nYou can order now. Type "menu" to see our menu, or just type the items you want.',
  ],
  [
    WHATSAPP_MARKETING_ASK,
    'We would like to send you commercial messages (WhatsApp) about campaigns, discounts and announcements.\n\n' +
      'If you want to receive them, please reply *ONAYLIYORUM* (I agree).\nIf not, reply *HAYIR* (no).',
  ],
  [WHATSAPP_MARKETING_ACCEPTED, 'Your consent for commercial messages has been recorded. You will hear about our campaigns and offers.'],
  [WHATSAPP_MARKETING_DECLINED, 'Understood, we will not send you commercial messages. You can change your mind at any time.'],

  // ---- TEMPLATES (static) ----
  [TEMPLATES.greeting, 'Hello and welcome! What would you like to eat today?'],
  [TEMPLATES.orderEmpty, 'Your cart is empty right now. What would you like?'],
  [
    TEMPLATES.inactivityWarning,
    'Are you still there with your order?\n\nSend any message to continue.\n' +
      `If we do not hear back within ${INACTIVITY_CANCEL_MINUTES} minutes, your order will be *cancelled*.`,
  ],
  [
    TEMPLATES.inactivityCancelled,
    'Your order was cancelled because we did not hear back for a while.\n\nType the items you want for a new order.',
  ],
  [TEMPLATES.inactivityResumed, 'Your order is still open. You can continue where you left off.'],
  [
    TEMPLATES.locationRequest,
    'Please share your delivery location with the button below.\n' +
      'If you prefer not to share a location, you can type your full address instead (neighbourhood, street or building name, building/door no, floor/flat).',
  ],
  [
    TEMPLATES.typedAddressPrompt,
    'Sure, you can order without sharing a location. Could you type your full address? ' +
      'Neighbourhood, street or building name, building/door no and floor/flat are enough for our courier to find you.',
  ],
  [TEMPLATES.typedAddressContinueButtons.body, 'To continue without sharing a location:'],
  [TEMPLATES.deliveryNoteSaved, 'Got your delivery note. You can share your location or type your full address for delivery.'],
  [TEMPLATES.locationReceivedEarly, 'Got your location; I will use it at the delivery step once you confirm your order.'],
  [TEMPLATES.pinReused, 'I am using the location you shared earlier for the delivery.'],
  [TEMPLATES.midFlowAddDeclined, 'OK, I did not add anything to your order.'],
  [TEMPLATES.midFlowUndoHint, 'If this was a mistake, just type *undo*.'],
  [
    TEMPLATES.reminderSendLocation,
    'For delivery you can share your location pin or type your full address (neighbourhood, street or building name, building/door no, floor/flat).',
  ],
  [TEMPLATES.addressRequest, 'Please type your delivery address.\nExample: _Ataturk Mah. Cumhuriyet Cad. No:12 Daire:5_'],
  [TEMPLATES.addressConfirmButtons.body, 'Is this address correct?'],
  [TEMPLATES.addressRetry, 'Please type your delivery address again.'],
  [TEMPLATES.paymentMethodButtons.body, 'Choose a payment method:'],
  [TEMPLATES.paymentFailed, 'The payment failed.\nType *"card"* to try again or *"cash"* to pay in cash.'],
  [TEMPLATES.paymentLinkExpired, 'The payment link has expired. Please choose a payment method again.'],
  [TEMPLATES.savedAddressListHeader, 'Your saved addresses:'],
  [TEMPLATES.askSaveAddressButtons.body, 'Would you like to save this address?'],
  [TEMPLATES.askAddressNameButtons.body, 'Give this address a name:'],
  [TEMPLATES.addressNotSaved, 'OK, the address was not saved.'],
  [TEMPLATES.savedAddressInvalid, 'The saved address you picked could not be found.\nYou can share a new location or type your full address.'],
  [TEMPLATES.storeClosed, 'We are closed right now. You can order again when we open.'],
  [TEMPLATES.orderCancelled, 'Your order has been cancelled.\nType the items you want for a new order.'],
  [TEMPLATES.orderConfirmedNewOrder, 'Your order is being processed. I am here if you need anything else.'],
  [TEMPLATES.clarificationFallback, 'I could not quite catch that. What would you like to know, or what would you like to order?'],
  [TEMPLATES.agentHandoff, 'I am passing you to a team member. Please wait...'],
  [TEMPLATES.menuMediaIntro, 'Have a look at our menu:'],
  [TEMPLATES.menuMediaFooter, 'Anything you like?'],
  [TEMPLATES.menuNotAvailable, 'Our menu image is not uploaded yet, but I can list our items for you. What kind of thing are you looking for?'],
  [TEMPLATES.menuResumeBridge, 'Let us continue where we left off 👇'],
  [TEMPLATES.newOrderPrompt, 'Sure, what would you like for your new order?'],
  [TEMPLATES.surveyAskComment, 'Thank you for your feedback. Could you tell us briefly what happened, so we can do better?'],
  [TEMPLATES.surveyThanksGood, 'Thank you very much! We are glad you enjoyed it. Hope to see you again!'],
  [TEMPLATES.surveyThanksBad, 'Thank you for your feedback. We will look into it as soon as possible. We are sorry!'],
  [TEMPLATES.surveyThanksNeutral, 'Thanks for the rating! We will work to do better.'],
  [TEMPLATES.noFavoritesYet, 'You have no orders yet. Your favourites will show up here after you order!'],
  [TEMPLATES.broadcastOptInAsk, 'Would you like to hear about our campaigns and special offers?'],
  [
    TEMPLATES.broadcastOptInConfirmed,
    'Great! We will let you know about special campaigns and offers. You can stop them any time by typing "kampanya istemiyorum".',
  ],
  [TEMPLATES.broadcastOptOutConfirmed, 'OK, campaign messages are turned off. Type "kampanya" any time to turn them back on.'],

  // ---- conversation-flow fixed sentences ----
  [
    'Konuşma sıfırlandı. Yeni sipariş vermek için menüden seçim yapabilirsiniz.\n\n*Menü* görmek için "menü" yazın.',
    'The conversation was reset. You can pick from the menu for a new order.\n\nType "menu" to see the *Menu*.',
  ],
  ['Kusura bakmayın, bunu işleyemedim. Ne yapmak istediğinizi tekrar yazar mısınız?', 'Sorry, I could not process that. Could you write again what you would like to do?'],
  ['Online ödeme başarısız oldu. Mevcut ödeme yönteminiz geçerli olmaya devam edecektir.', 'The online payment failed. Your current payment method stays in place.'],
  ['Sesli mesajınızı anlayamadım. Ne almak istediğinizi yazar mısınız?', 'I could not understand your voice message. Could you type what you would like?'],
  ['Görseli okuyamıyorum. Ne almak istediğinizi yazar mısınız?', 'I cannot read images. Could you type what you would like?'],
  ['Bu mesaj türünü okuyamadım. Ne yapmak istediğinizi yazar mısınız?', 'I could not read this type of message. Could you type what you would like to do?'],
  ['Önce ne yemek istersiniz?', 'First, what would you like to eat?'],
  ['Kampanya bildirimleri kapatıldı.', 'Campaign messages are turned off.'],
  ['Çalışma saatlerimiz henüz ayarlanmamış. Sipariş vermek için ürün adını yazabilirsiniz.', 'Our opening hours are not set yet. Type an item name to order.'],
  ['Sipariş vermek için ürün adını yazabilirsiniz.', 'Type an item name to order.'],
  ['Çalışma saatlerimiz:', 'Our opening hours:'],
  ['Çalışma saatlerimiz:', 'Our opening hours:'],
  ['Buyurun, sizi dinliyorum.', 'Go ahead, I am listening.'],
  ['Tabii, yardımcı olayım. Ne yemek istersiniz ya da menü hakkında neyi merak ediyorsunuz?', 'Sure, happy to help. What would you like to eat, or what would you like to know about the menu?'],
  ['Buyurun, nasıl yardımcı olabilirim?', 'Hello, how can I help you?'],
  ['Bugün kapalı günümüz.', 'We are closed today.'],
  ['Şu an yoğun bir dönemimiz var.', 'We are busy right now.'],
  ['Sipariş vermeye devam edebilirsiniz.', 'You can still place your order.'],
  ['Seçimi size bırakıyoruz ki tam istediğiniz gelsin. Listeden hangisini istersiniz?', 'We leave the choice to you so you get exactly what you want. Which one from the list would you like?'],
  ['Önce paketteki seçimi tamamlayalım, hemen ardından devam ediyoruz.', 'Let us finish the choices for this pack first, then we will carry on.'],
  // pack step after two unread answers (30.11)
  ['Önce paketteki seçimi tamamlayalım. Numarasını ya da adını yazmanız yeterli:', 'Let us finish the choices for this pack first. Just type the number or the name:'],
  ['Bu adımı anlayamadım. Numarasını ya da adını yazmanız yeterli:', 'I could not match that to this step. Just type the number or the name:'],
  ['0. Paketi sepetten çıkar', '0. Remove this pack from the cart'],
  ['Paketi sepetten çıkardım. Sepetiniz şu an boş; istediğiniz ürünü yazabilirsiniz.', 'I removed the pack from the cart. Your cart is empty now; just type what you would like.'],
  ['Paketi sepetten çıkardım.', 'I removed the pack from the cart.'],
  ['Sepetinizde bu üründen birden fazla var. Kaç tanesini çıkaralım? Ürün adı ve adediyle yazar mısınız?', 'There is more than one of that product in your cart. How many should I remove? Please write the product name with the number.'],
  ['Sepetinizde bu üründen birden fazla var. Hangisini çıkaralım? Seçimiyle birlikte yazar mısınız?', 'There is more than one of that product in your cart. Which one should I remove? Please write it with its choices.'],
  ['Seçiminizi anlayamadım. Lütfen listeden bir seçenek seçin veya iptal etmek için "iptal" yazın.', 'I did not understand your choice. Please pick an option from the list, or type "cancel" to cancel.'],
  ['_Seçenekler listesinden seçebilir ya da adını yazabilirsiniz._', '_Pick one from the Options list or type its name._'],
  ['Tamam, ekleme kaydedildi! Başka bir isteğiniz olursa yazabilirsiniz.', 'OK, the addition is saved! Let me know if you need anything else.'],
  ['Ekleme iptal edildi. Başka bir isteğiniz var mı?', 'The addition was cancelled. Anything else?'],
  ['Buyurun, başka ne yapabilirim?', 'Sure, what else can I do for you?'],
  ['Sesli mesajınızı anlayamadım. Ne eklemek istediğinizi yazar mısınız?', 'I could not understand your voice message. Could you type what you would like to add?'],
  ['Görseli okuyamıyorum. Ne eklemek istediğinizi yazar mısınız?', 'I cannot read images. Could you type what you would like to add?'],
  ['Sesli mesajınızı anlayamadım. Siparişinizi onaylamak için aşağıdaki *Onayla* butonunu kullanabilirsiniz.', 'I could not understand your voice message. You can confirm your order with the *Confirm* button below.'],
  ['Görseli okuyamıyorum. Siparişinizde değişiklik varsa yazabilirsiniz.', 'I cannot read images. If you want to change your order, please type it.'],
  ['Hangi ürünü siparişinizden çıkaralım? Lütfen ürün adını belirtin.', 'Which item should I remove from your order? Please name it.'],
  ['Tabii, siparişinizde neyi değiştirelim?', 'Sure, what should we change in your order?'],
  ['Yanında başka bir şey ister misiniz?', 'Would you like anything else with it?'],
  ['Bu ürün şu anda müsait değil. Başka bir ürün denemek ister misiniz?', 'This item is not available right now. Would you like to try another one?'],
  ['Siparişinizi nasıl almak istersiniz?', 'How would you like to get your order?'],
  ['Lütfen "Gel Al" veya "Paket Servis" seçeneklerinden birini seçin:', 'Please choose "Pickup" or "Delivery":'],
  ['Görseli okuyamıyorum. Konumunuzu paylaşabilir ya da açık adresinizi yazabilirsiniz.', 'I cannot read images. You can share your location or type your full address.'],
  ['Sesli mesajınızı anlayamadım. Konumunuzu paylaşabilir ya da açık adresinizi yazabilirsiniz.', 'I could not understand your voice message. You can share your location or type your full address.'],
  ['Online ödeme iptal edildi. Mevcut ödeme yönteminiz geçerlidir.', 'The online payment was cancelled. Your current payment method stays in place.'],
  ['Siparişiniz restorana iletildi; buradan iptal edemiyorum. İptal için lütfen restoranımızı arayın.', 'Your order has already been passed to the restaurant, so I cannot cancel it here. Please call the restaurant to cancel.'],
  ['Siparişiniz hazırlanıyor; bu aşamada buradan iptal edilemiyor. İptal için lütfen restoranımızı arayın.', 'Your order is being prepared, so it cannot be cancelled here at this stage. Please call the restaurant to cancel.'],
  ['Lütfen 1-5 arası bir puan verin veya butonlardan seçim yapın.', 'Please give a rating from 1 to 5 or use the buttons.'],
  ['Lütfen yazılı mesaj gönderin.', 'Please send a text message.'],
  ['Lütfen butonlardan birini seçin.', 'Please choose one of the buttons.'],
  [TEMPLATES.temporaryGlitch, 'Sorry, there was a short hiccup. Could you send your message again?'],
  [TEMPLATES.cardWhereQuestion.body, 'Would you like to pay by card at the door, or online now?'],
  [TEMPLATES.cardWhereQuestionPickup.body, 'Would you like to pay by card at the counter, or online now?'],
  [TEMPLATES.onlinePaymentUnavailable, 'Online payment is not available right now. You can pay cash or card on delivery.'],
  [TEMPLATES.onlinePaymentUnavailablePickup, 'Online payment is not available right now. You can pay cash or card at the counter.'],
  ['Ödeme linki oluşturulamadı. Nakit ödemek için "nakit" yazın.', 'The payment link could not be created. Type "cash" to pay in cash.'],
  ['Nakit ödemek için "nakit" yazın.', 'Type "cash" to pay in cash.'],
  ['Ödeme linki oluşturulamadı:', 'The payment link could not be created:'],
  ['Lütfen teslimat adresinizi metin olarak yazın.', 'Please type your delivery address as text.'],
  ['Adresinizi aldık. Şimdi ödeme yöntemini seçelim.', 'We have your address. Now let us choose the payment method.'],
  ['Adres için bir isim yazın (örnek: _Annemin Evi_, _Ofis_):', 'Type a name for the address (e.g. _Home_, _Office_):'],
  ['Lütfen adres için bir isim yazın:', 'Please type a name for the address:'],
  ['Ana sipariş bulunamadı. Lütfen yeni sipariş verin.', 'The original order could not be found. Please place a new order.'],
  ['Rica ederim, afiyet olsun.', 'You are welcome, enjoy your meal.'],
  ['Bunu şu an net çıkaramadım. Siparişinize eklemek istediğiniz başka bir şey var mı?', 'I could not quite catch that. Is there anything else you would like to add to your order?'],
  ['Bunu şu an net çıkaramadım. Bugün canın ne çekiyor, yardımcı olayım?', 'I could not quite catch that. What are you in the mood for today?'],
  ['Teslimat notunuzu aldım, siparişinize ekleyeceğim.', 'Got your delivery note; I will add it to your order.'],
  ['Teslimat notunuzu aldım, teslimat adımında kullanacağım.', 'Got your delivery note; I will use it at the delivery step.'],
  ['Teslimat notunuzu aldım.', 'Got your delivery note.'],
  ['Adresinizi teslimat adımında alacağım.', 'I will take your address at the delivery step.'],
  ['Önce ne sipariş etmek istediğinizi yazar mısınız?', 'First, could you tell me what you would like to order?'],
  ['Adres bilginizi not aldım, teslimat adımında kullanacağım.', 'I noted your address; I will use it at the delivery step.'],
  ['Siparişinize eklenecek bir şey bulamadım. Ne eklemek istersiniz?', 'I could not find anything to add to your order. What would you like to add?'],
  ['Siparişiniz zaten online ödeme ile onaylandı.', 'Your order is already confirmed with online payment.'],
  ['Online ödeme linki oluşturulamadı. Mevcut ödeme yönteminiz geçerli olmaya devam edecektir.', 'The online payment link could not be created. Your current payment method stays in place.'],
  ['Hangi ürünü çıkaralım? Lütfen ürün adını yazın.', 'Which item should I remove? Please type its name.'],
  ['Bu ürünü siparişinize ekleyemedim. Eklemek istediğiniz ürünün adını yazar mısınız?', 'I could not add this item to your order. Could you type the name of the item you want to add?'],
  ['Sepetiniz aynen korundu.', 'Your cart is unchanged.'],
  ['Talebinizi restoran ekibimize ilettim. Şu an kapalıyız; açıldığımızda ekibimiz size dönecek. Bu arada siparişinizle ilgili sorularınızı yanıtlayabilirim.', 'I have passed your request to our restaurant team. We are closed right now; our team will get back to you when we open. Meanwhile I can answer questions about your order.'],
  ['Şu an yoğunluk nedeniyle ekibimiz hemen dönemedi; en kısa sürede size döneceğiz. Bu arada siparişinizle ilgilenmeye devam edebilirim.', 'Our team is very busy right now and could not get back to you yet; we will contact you as soon as possible. Meanwhile I can keep helping with your order.'],
  ['En yakın şube', 'Nearest branch'],
  ['Az önce yazdığınız siparişe devam edelim.', 'Let us continue with the order you just wrote.'],
  ['Az önce yazdığınız siparişi özel isteğinizle birlikte hazırladım, kontrol edip onaylar mısınız?', 'I have prepared the order you just wrote with your special request. Could you check and confirm it?'],
  ['Talebinizi restoran ekibimize ilettim. Bu arada siparişinizle ilgilenmeye devam edebilirim; ne yapmak istersiniz?', 'I have passed your request to our restaurant team. Meanwhile I can keep helping with your order; what would you like to do?'],
  // the same when the rest of the message (an address, a payment) is answered right after (review 29.11 A1c)
  ['Talebinizi restoran ekibimize ilettim.', 'I have passed your request to our restaurant team.'],
  ['Özel isteğinizi sipariş notuna ekledim, mutfağımız buna göre hazırlayacak.', 'I added your special request to the order note; our kitchen will prepare it that way.'],
  ['Ben restoranın sipariş asistanıyım, o konuda yardımcı olamıyorum. Menümüz, ürünlerimiz veya siparişiniz hakkında her şeyi sorabilirsiniz.', 'I am the restaurant\'s ordering assistant, so I cannot help with that. Ask me anything about our menu, our products or your order.'],
  ['Bu konuda size yardımcı olamıyorum. Siparişiniz için buradayım.', 'I cannot help with that. I am here for your order.'],
  ['Hangisini istersiniz?', 'Which one would you like?'],
  ['Siparişin tamamını iptal etmek isterseniz *iptal* yazın.', 'If you want to cancel the whole order, type *cancel*.'],
  ['Siparişinizi tam anlayamadım. Lütfen ne istediğinizi biraz daha açıklar mısınız?', 'I did not fully understand your order. Could you explain a bit more what you would like?'],
  ['Menümüzden ne istediğinizi tam anlayamadım. Hangi ürünü denemek istersiniz?', 'I did not quite catch what you would like from our menu. Which item would you like to try?'],

  // ---- fixed parts of dynamic templates ----
  ['*Siparişiniz alındı!*', '*Your order has been placed!*'],
  ['Restoran onayınız bekleniyor...', 'Waiting for the restaurant to confirm...'],
  ['Ödeme: Kapıda nakit', 'Payment: cash on delivery'],
  ['Ödeme: Kasada nakit', 'Payment: cash at the counter'],
  ['Ödeme: Kapıda kredi kartı', 'Payment: card on delivery'],
  ['Ödeme: Kasada kredi kartı', 'Payment: card at the counter'],
  ['*Online ödemeniz başarıyla alındı!*', '*Your online payment was received!*'],
  ['Ödeme yöntemi güncellendi: Online kredi kartı', 'Payment method updated: online card payment'],
  ['*Ödemeniz başarıyla alındı!*', '*Your payment was received!*'],
  ['Kredi kartı ile ödeme için aşağıdaki linke tıklayınız:', 'Tap the link below to pay by card:'],
  ['Link 30 dakika geçerlidir.', 'The link is valid for 30 minutes.'],
  ['Nakit ödemeye geçmek için *"nakit"* yazabilirsiniz.', 'Type *"cash"* to switch to cash.'],
  ['Vazgeçmek için *"iptal"* yazabilirsiniz.', 'Type *"cancel"* to stop.'],
  ['Ödeme bekleniyor.', 'Waiting for payment.'],
  ['Ödeme linkiniz:', 'Your payment link:'],
  ['Nakit ödemek için *"nakit"* yazabilirsiniz.', 'Type *"cash"* to pay in cash.'],
  ['Siparişiniz restoran tarafından onay bekliyor.', 'Your order is waiting for the restaurant to confirm.'],
  ['Onaylanınca size bildirim göndereceğiz.', 'We will let you know once it is confirmed.'],
  ['*Siparişiniz onaylandı!*', '*Your order has been confirmed!*'],
  ['*Siparişiniz hazırlanıyor!*', '*Your order is being prepared!*'],
  ['Siparişiniz hazırlanıyor!', 'Your order is being prepared!'],
  ['Tahmini hazırlık süresi: 25-30 dakika', 'Estimated preparation time: 25-30 minutes'],
  ['Tahmini süre: 25-30 dakika', 'Estimated time: 25-30 minutes'],
  ['*Siparişiniz hazır!*', '*Your order is ready!*'],
  ['Kurye yola çıkmak üzere!', 'The courier is about to leave!'],
  ['*Siparişiniz teslim edildi!*', '*Your order has been delivered!*'],
  ['Afiyet olsun!', 'Enjoy your meal!'],
  ['Tekrar sipariş için ürün yazabilirsiniz.', 'Type an item to order again.'],
  ['*Siparişiniz iptal edildi.*', '*Your order has been cancelled.*'],
  ['Yeni sipariş için istediğiniz ürünleri yazabilirsiniz.', 'Type the items you want for a new order.'],
  ['Yeni sipariş için ürün yazabilirsiniz.', 'Type an item for a new order.'],
  ['*Siparişiniz reddedildi.*', '*Your order was declined.*'],
  ['*Eklemeniz onaylandı!*', '*Your addition has been confirmed!*'],
  ['Ek ürünleriniz hazırlanıyor.', 'Your extra items are being prepared.'],
  ['*Eklemeniz reddedildi.*', '*Your addition was declined.*'],
  ['Yeni sipariş vermek için ürün adını yazabilirsiniz.', 'Type an item name to place a new order.'],
  ['Yeni sipariş vermek için ürün adını yazın.', 'Type an item name to place a new order.'],
  ['Eklemek istediğiniz ürünleri yazın.', 'Type the items you want to add.'],
  ['İadeniz 3-5 iş günü içerisinde kartınıza yansıyacaktır.', 'It will reach your card within 3-5 business days.'],
  ['Hizmetimizi nasıl buldunuz?', 'How was our service?'],
  ['Lütfen 1-5 arası puan verin:', 'Please rate us from 1 to 5:'],
  ['Gönderdiğiniz konum paket servis alanımızın dışında görünüyor. Konum pini bazen yanlış yere düşebilir.', 'The location you sent looks outside our delivery area. A location pin can sometimes land in the wrong place.'],
  ['Siparişinizi kaybetmeyelim, sepetiniz aynen duruyor:', 'Let us not lose your order; your cart is still here:'],
  ['- *Başka Konum*: konum yanlış düştüyse yenisini gönderin', '- *Another pin*: if the pin landed in the wrong place, send a new one'],
  ['- *Adresimi Yazayım*: açık adresinizi yazın, ekibimiz teslimat bölgesini kontrol etsin', '- *Type my address*: type your full address and our team will check the delivery area'],
  ['Vazgeçmek isterseniz *iptal* yazabilirsiniz.', 'Type *cancel* if you want to stop.'],
  ['Haklısınız olabilir, kusura bakmayın.', 'You may be right, we are sorry.'],
  ['Konum pini bazen yanlış yere düşebiliyor. Açık adresinizi yazarsanız ekibimiz kontrol etsin, ya da siparişinizi Gel Al olarak hazırlayalım.', 'A location pin can land in the wrong place. Type your full address and our team will check it, or we can prepare your order for pickup.'],
  ['Konum paylaşılmadığı için adresiniz ekibimiz tarafından kontrol edilecek.', 'Since no location was shared, our team will check your address.'],
  ['Blok, daire veya tarif eklemek isterseniz şimdi yazabilirsiniz.', 'If you want to add a block, flat number or directions, you can type them now.'],
  ['Açık adresinizi tamamlamak için mahalle, sokak veya site adı, bina/kapı no ve kat/daire bilgisini de yazar mısınız? Bu bilgi kuryemizin sizi bulabilmesi için gerekli. İsterseniz konumunuzu paylaşmanız da yeterli.', 'To complete your address, could you also type the neighbourhood, street or building name, building/door no and floor/flat? Our courier needs this to find you. Sharing your location is also enough.'],
  ['Konumunuzu paylaşırsanız bölge kontrolünü hemen yaparız. Konum paylaşmadan bu adresle de devam edebilirsiniz.', 'If you share your location we can check the area right away. You can also continue with this address without sharing a location.'],
  ['Sepetiniz şu an boş.', 'Your cart is empty right now.'],
  ['IBAN / havale / EFT ile ödeme almıyoruz.', 'We do not accept IBAN / bank transfer payments.'],
  ['Siparişinizi onayladığınızda ödeme yöntemini birlikte seçelim.', 'We will choose the payment method together once you confirm your order.'],
  ['Tamam, son değişiklik geri alındı.', 'OK, the last change was undone.'],
  ['Ondan önceki değişiklik de yanlışsa tekrar *geri al* yazın.', 'If the change before that was wrong too, type *undo* again.'],
  ['Yerine başka bir şey eklemek isterseniz yazabilirsiniz.', 'If you want something else instead, just type it.'],
  ['Neyi değiştirmek istersiniz? Çıkarmak istediğiniz ürünün adını yazabilirsiniz (örnek: _kolayı çıkar_).', 'What would you like to change? You can type the name of the item to remove (e.g. _remove the cola_).'],
  ['Lütfen daha fazla ürün ekleyin veya *"iptal"* yazın.', 'Please add more items or type *"cancel"*.'],
  ['Lütfen sadece hazır ürünler seçin veya *"iptal"* yazın.', 'Please choose only ready items or type *"cancel"*.'],
  ['Siparişiniz hazır durumunda olduğu için sadece hazır ürünler eklenebilir.', 'Your order is already ready, so only ready-made items can be added.'],
  ['Güncellendi! Güncel siparişiniz:', 'Updated! Your current order:'],
  ['Güncel siparişiniz:', 'Your current order:'],
  ['Gel al seçildi!', 'Pickup selected!'],
];

// ---------------------------------------------------------------- patterns with dynamic parts

type Rule = [RegExp, string | ((...m: string[]) => string)];

const ASCII_FOLD: Record<string, string> = {
  'ç': 'c', 'Ç': 'C', 'ğ': 'g', 'Ğ': 'G', 'ı': 'i', 'İ': 'I', 'ö': 'o', 'Ö': 'O', 'ş': 's', 'Ş': 'S', 'ü': 'u', 'Ü': 'U',
};
/** The text as it was stored before 28.11.2026: Turkish letters replaced by their ASCII look-alikes. */
export function foldAscii(text: string): string {
  return text.replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => ASCII_FOLD[c]);
}

const REGEX_CLASS: Record<string, string> = {
  'ç': '[cç]', 'Ç': '[CÇ]', 'ğ': '[gğ]', 'Ğ': '[GĞ]', 'ı': '[iı]', 'İ': '[Iİ]', 'ö': '[oö]', 'Ö': '[OÖ]',
  'ş': '[sş]', 'Ş': '[SŞ]', 'ü': '[uü]', 'Ü': '[UÜ]',
};
/** The same pattern, but every Turkish letter also matches its ASCII look-alike (old and new spelling). */
export function bothSpellings(re: RegExp): RegExp {
  return new RegExp(re.source.replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => REGEX_CLASS[c]), re.flags);
}

const DAYS: Record<string, string> = {
  Pazartesi: 'Monday', Sali: 'Tuesday', Salı: 'Tuesday', Carsamba: 'Wednesday', Çarşamba: 'Wednesday',
  Persembe: 'Thursday', Perşembe: 'Thursday', Cuma: 'Friday', Cumartesi: 'Saturday', Pazar: 'Sunday',
};
const DAY_RE = '(Pazartesi|Sali|Salı|Carsamba|Çarşamba|Persembe|Perşembe|Cumartesi|Cuma|Pazar)';

const RAW_RULES: Rule[] = [
  // a cart line removed by name (30.11; also the category-listing prefix)
  [/Tamam, \*([^*\n]+)\* sepetten çıkarıldı\./g, 'OK, *$1* was removed from your cart.'],
  // order summary
  [/^Siparişiniz:$/gm, 'Your order:'],
  [/^Ara Toplam:/gm, 'Subtotal:'],
  [/^Teslimat Ücreti:/gm, 'Delivery fee:'],
  [/^Genel Toplam:/gm, 'Total:'],
  [/^Toplam:/gm, 'Total:'],
  [/^(\s*)Not: /gm, '$1Note: '],
  [/Ozel istek: /g, 'Special request: '],
  [/^(\d+)x (.+) sepete eklendi\.$/gm, '$1x $2 added to your cart.'],
  [/^(.+) sepete eklendi!$/gm, '$1 added to your cart!'],
  // option step
  [/^(\d+)\. (.+?) [Ss]eçimi:$/gm, '$1. $2 selection:'],
  [/^(\d+)\. (.+?) seçiminiz:$/gm, '$1. Choose your $2:'],
  [/ \((\d+)\. ürün\)$/gm, ' (item $1)'],
  // order numbers / payment
  [/^Sipariş No: #/gm, 'Order no: #'],
  [/^Sipariş #(\d+) için online ödeme linki:$/gm, 'Online payment link for order #$1:'],
  [/^Sipariş #(\d+) için ödeme iadesi başlatıldı\.$/gm, 'A refund has been started for order #$1.'],
  [/^Sipariş #(\d+) tutarı: /gm, 'Order #$1 total: '],
  [/^Seçtiğiniz ödeme: Nakit\.$/gm, 'Your payment choice: cash.'],
  [/^Seçtiğiniz ödeme: Kredi kartı\.$/gm, 'Your payment choice: card.'],
  [/^Sipariş #(\d+) teslim edildi!$/gm, 'Order #$1 has been delivered!'],
  [/^Sipariş #(\d+)'e ekleme yapıyorsunuz\.$/gm, 'You are adding to order #$1.'],
  [/^Sipariş #(\d+) teslim edilmiş veya iptal edilmiş\.$/gm, 'Order #$1 has been delivered or cancelled.'],
  [/^Sipariş #(\d+)$/gm, 'Order #$1'],
  [/^Neden: /gm, 'Reason: '],
  [/^Ek tutar: /gm, 'Extra amount: '],
  [/^Ek ödeme için: /gm, 'Pay the extra here: '],
  [/^Yeni toplam: /gm, 'New total: '],
  [/^Güncel toplam: /gm, 'Current total: '],
  [/^Sipariş tutarı: /gm, 'Order amount: '],
  [/^Genel toplam: /gm, 'Grand total: '],
  [/^\*(.+)\* siparişinize \(#(\d+)\) eklendi!$/gm, '*$1* added to your order (#$2)!'],
  // Wording stored before 28.11.2026 had a typo ("siparisinia").
  [/^Mevcut siparisinia \(#(\d+)\) var\. Ekleme mi yapmak istiyorsunuz, yoksa yeni siparis mi vermek istiyorsunuz\?$/gm, 'You have an open order (#$1). Do you want to add to it, or place a new order?'],
  [/^Mevcut siparişiniz \(#(\d+)\) var\. Ekleme mi yapmak istiyorsunuz, yoksa yeni sipariş mi vermek istiyorsunuz\?$/gm, 'You have an open order (#$1). Do you want to add to it, or place a new order?'],
  [/^Sepet tutarınız: /gm, 'Your cart total: '],
  [/^Paket servis teslimat ücreti: /gm, 'Delivery fee: '],
  [
    /^Ödemeyi (kasada|kapıda) nakit veya kredi kartı ile( ya da size göndereceğimiz online ödeme linkiyle)? yapabilirsiniz\.$/gm,
    (_m, where, online) =>
      `You can pay cash or by card ${where === 'kasada' ? 'at the counter' : 'on delivery'}${online ? ', or with an online payment link we send you' : ''}.`,
  ],
  [/ \(adres kontrolünden sonra kesinleşir\)/g, ' (final after the address check)'],
  // location / address
  [/^\*(.+)\* şubemizden teslimat yapılacak\.$/gm, 'Your order will be delivered from our *$1* branch.'],
  [/^Mesafe: /gm, 'Distance: '],
  [/^Teslimat ücreti: /gm, 'Delivery fee: '],
  [/^Teslimat adresiniz:$/gm, 'Your delivery address:'],
  [/^Teslimat adresiniz: /gm, 'Your delivery address: '],
  [/^Adresinizi aldım: /gm, 'Got your address: '],
  [/^Daha önce yazdığınız adres: /gm, 'The address you typed earlier: '],
  [/^Adres \*"(.+)"\* olarak kaydedildi\.$/gm, 'Address saved as *"$1"*.'],
  [/^Kayıtlı adresiniz \*(.+)\* şu an teslimat alanımızın dışında görünüyor\.$/gm, 'Your saved address *$1* is currently outside our delivery area.'],
  [
    /^Konumunuz şubemize yaklaşık \*([\d.,]+) km\* uzaklıkta, paket servis alanımız \*([\d.,]+) km\*\.$/gm,
    'Your location is about *$1 km* from our branch; our delivery area is *$2 km*.',
  ],
  [
    /^- \*Gel Al\*: hazır olunca şubemizden alırsınız(?: \(%(\d+) indirimli\))?$/gm,
    (_m, pct) => `- *Pickup*: collect it from our branch when it is ready${pct ? ` (${pct}% off)` : ''}`,
  ],
  [
    / Paylaştığınız konum (?:\*(.+)\* şubemize|şubemize) ([\d.,]+) km görünüyor(?:; paket servis alanımız şu an ([\d.,]+) km\.|\.)/g,
    (_m, store, km, radius) =>
      ` The location you shared looks ${km} km from our ${store ? `*${store}* ` : ''}branch${radius ? `; our delivery area is currently ${radius} km.` : '.'}`,
  ],
  [/^Dilerseniz bizi (.+) numarasından da arayabilirsiniz\.$/gm, 'You can also call us on $1.'],
  [/^Minimum sepet tutarı /gm, 'The minimum order is '],
  [/^Mevcut sepetiniz: /gm, 'Your cart: '],
  [/^Not: Minimum sipariş tutarı (.+?) TL\. Mevcut sepetiniz: /gm, 'Note: the minimum order is $1 TL. Your cart: '],
  [/^Note: Minimum sipariş tutarı (.+?) TL\. Mevcut sepetiniz: /gm, 'Note: the minimum order is $1 TL. Your cart: '],
  [/^Siparişinizde şu an bunlar var:$/gm, 'This is your order right now:'],
  [/^\*(.+)\* siparişinize eklensin mi\?$/gm, 'Shall I add *$1* to your order?'],
  [/^Siparişinize \*(.+)\* ekleyelim mi\? \((.+)\)$/gm, 'Shall we add *$1* to your order? ($2)'],
  // pickup discount
  [
    /%(\d+) indirim uygulandı \(([\d.,]+) TL indirim\)\. Yeni toplam: ([\d.,]+) TL/g,
    '$1% discount applied ($2 TL off). New total: $3 TL',
  ],
  // hours / busy
  [new RegExp(`^${DAY_RE}: Kapalı$`, 'gm'), (_m, d) => `${DAYS[d]}: Closed`],
  [new RegExp(`^${DAY_RE}: 24 Saat Açık$`, 'gm'), (_m, d) => `${DAYS[d]}: Open 24 hours`],
  [new RegExp(`^${DAY_RE}: `, 'gm'), (_m, d) => `${DAYS[d]}: `],
  [new RegExp(`Bir sonraki açılış: ${DAY_RE} \\(24 saat açık\\)`, 'g'), (_m, d) => `Next opening: ${DAYS[d]} (open 24 hours)`],
  [new RegExp(`Bir sonraki açılış: ${DAY_RE} `, 'g'), (_m, d) => `Next opening: ${DAYS[d]} `],
  [/Şu an sipariş alamıyoruz\. Bugünün çalışma saati: /g, 'We cannot take orders right now. Today\'s hours: '],
  [/Tahmini teslimat süresi: ~(\d+) dakika\./g, 'Estimated delivery time: ~$1 minutes.'],
  [/^Tamam, paketi \*(.+)\* olarak değiştirdim\.$/gm, 'OK, I changed the pack to *$1*.'],
  // favourites
  [/^En çok sipariş verdiğiniz (\d+) ürün$/gm, 'Your $1 most ordered items'],
  // category list (nlu/category-request)
  [/^Menüler: /gm, 'Menus: '],
  [/ ve (\d+) menü daha$/gm, ' and $1 more menus'],
  // special-request clarification (nlu/orchestrator)
  [/^Size şu lezzetleri önerebilirim: (.+)\. Hangisini isterseniz yazmanız yeterli\.$/gm, 'I can suggest these: $1. Just type the one you want.'],
  // bothSpellings: «ister misiniz» (29.11 A8) and the older «ister mısınız» rows alike
  [/^Menümüzde (.+) bulunmuyor\. (.+) ister mısınız\?$/gm, '$1 is not on our menu. Would you like $2?'],
  // cart grounding questions (nlu/cart-grounding, NLU_DAYANAK=1); the orchestrator may put
  // "Özel isteğinizi (…) not alacağım. " in front of them (translated by the next rule)
  // "A, B ve C eklememi ister misiniz?" (several products offered together): the last " ve " is "and"
  [/^(Özel isteğinizi \(.+\) not alacağım\. )?(.+) eklememi ister misiniz\?$/gm, (_m, pre, names) => `${pre ?? ''}Would you like me to add ${names.replace(/ ve (?=[^,]*$)/, ' and ')}?`],
  [/^(Özel isteğinizi \(.+\) not alacağım\. )?Hangisini istersiniz: (.+)\?$/gm, (_m, pre, list) => `${pre ?? ''}Which one would you like: ${list.replace(/ veya /g, ' or ')}?`],
  [
    /^Sepetinizde (\d+) (.+) var\. Toplam (\d+) tane mi olsun, yoksa (\d+) tane daha mı ekleyeyim\?$/gm,
    'You have $1 $2 in your cart. Should it be $3 in total, or should I add $4 more?',
  ],
  [/^Sepetinizde (\d+) (.+) var\. Bir tane daha ekleyeyim mi\?$/gm, 'You have $1 $2 in your cart. Should I add one more?'],
  // "aynısından bir tane daha" with several cart lines; "hepsinden birer tane daha" with a pack in the cart
  [/^Hangisinden bir tane daha ekleyeyim: (.+)\?$/gm, (_m, list) => `Which one should I add one more of: ${list.replace(/ veya /g, ' or ')}?`],
  [/^(.+) için de (bir|\d+) tane daha ekleyeyim mi\?$/gm, (_m, names, n) => `Should I add ${n === 'bir' ? 'one' : n} more of ${names.replace(/ ve /g, ' and ')} too?`],
  [
    /^(Özel isteğinizi \(.+\) not alacağım\. )?Hangi ürünün yerine (.+) koyayım: (.+)\?$/gm,
    (_m, pre, name, list) => `${pre ?? ''}Which item should I replace with ${name}: ${list.replace(/ veya /g, ' or ')}?`,
  ],
  [/^Özel isteğinizi \((.+?)\) not alacağım\. /gm, 'I will note your special request ($1). '],
  [/^(.+) için emin olamadım\. Tam olarak ne istediğinizi belirtir mısınız\?$/gm, 'I am not sure about $1. Could you tell me exactly what you would like?'],
  [
    /^Özel isteğinizi \((.+)\) hangi ürüne ekleyelim: (.+)\?$/gm,
    'Which item should I add your special request ($1) to: $2?',
  ],
  [
    /^Özel isteğinizi \((.+)\) sipariş notuna ekleyeceğim\. Hangisini istersiniz: (.+)\?$/gm,
    'I will add your special request ($1) to the order note. Which one would you like: $2?',
  ],
];

// ---------------------------------------------------------------- buttons / list labels

const TITLES: Record<string, string> = {
  Onayla: 'Confirm',
  Iptal: 'Cancel',
  İptal: 'Cancel',
  'Gel Al': 'Pickup',
  'Paket Servis': 'Delivery',
  'Nakit (kapıda)': 'Cash on delivery',
  'Kart (kapıda)': 'Card on delivery',
  'Nakit (kasada)': 'Cash at counter',
  'Kart (kasada)': 'Card at counter',
  'Online Kredi Kartı': 'Online card payment',
  "Gel Al'a Geç": 'Switch to pickup',
  'Başka Konum Gönder': 'Send another pin',
  'Adresimi Yazayım': 'Type my address',
  'Bu adresle devam': 'Use this address',
  'Evet, ekle': 'Yes, add it',
  'Hayır, eklemeyin': "No, don't add",
  'Evet, Doğru': 'Yes, correct',
  'Hayır, Değiştir': 'No, change it',
  'Evet, Kaydet': 'Yes, save it',
  Hayır: 'No',
  Ev: 'Home',
  İş: 'Work',
  Diğer: 'Other',
  '5 - Çok iyi': '5 - Very good',
  '3 - Orta': '3 - Okay',
  '1 - Kötü': '1 - Poor',
  'Evet, istiyorum': 'Yes, please',
  Seçenekler: 'Options',
  'Adres Seç': 'Choose address',
  'Yeni Adres': 'New address',
  'Konum paylaşın veya adres yazın': 'Share a location or type an address',
  'Yazdığınız adres': 'Address you typed',
  Adresler: 'Addresses',
  'En yakın şube': 'Nearest branch',
  Favorilerim: 'My favourites',
  Favorileriniz: 'Your favourites',
};

const RULES: Rule[] = RAW_RULES.map(([re, rep]) => [bothSpellings(re), rep] as Rule);

// Old (ASCII) spelling of every fixed sentence, plus the wordings that changed
// by more than the letters (a typo fixed, a word split, a mixed spelling).
const LEGAL_KEYS = new Set([
  WHATSAPP_KVKK_MESSAGE,
  WHATSAPP_KVKK_ACCEPTED,
  WHATSAPP_MARKETING_ASK,
  WHATSAPP_MARKETING_ACCEPTED,
  WHATSAPP_MARKETING_DECLINED,
]);
const LEGACY_PHRASES: Array<[string, string]> = [
  ...PHRASES.filter(([tr]) => !LEGAL_KEYS.has(tr) && foldAscii(tr) !== tr).map(([tr, en]) => [foldAscii(tr), en] as [string, string]),
  [LEGACY_TEXTS.storeClosed, 'We are closed right now. You can order again when we open.'],
  ['Merhaba, hosgeldiniz. Bugun ne yemek istersiniz?', 'Hello and welcome! What would you like to eat today?'],
  ['Tamam, ekleme kaydedildi! Baska bir istegininiz olursa yazabilirsiniz.', 'OK, the addition is saved! Let me know if you need anything else.'],
  ['Ekleme iptal edildi. Baska bir istegininiz var mi?', 'The addition was cancelled. Anything else?'],
  ['Siparisiniz isleniyor. Baska bir istegininiz olursa buradayim.', 'Your order is being processed. I am here if you need anything else.'],
  ['Tahmini hazirlık suresi: 25-30 dakika', 'Estimated preparation time: 25-30 minutes'],
  // rows of the 28.11 spelling fix that still had a mistake (review 29.11 A8: «ister mısınız», «var mi?»)
  [LEGACY_MIXED_TEXTS.menuMediaFooter, 'Anything you like?'],
  ['Yanında başka bir şey ister mısınız?', 'Would you like anything else with it?'],
  ['Bu ürün şu anda müsait değil. Başka bir ürün denemek ister mısınız?', 'This item is not available right now. Would you like to try another one?'],
  ['Bu adresi kaydetmek ister mısınız?', 'Would you like to save this address?'],
  ['Kampanyalarımızdan ve size özel fırsatlardan haberdar olmak ister mısınız?', 'Would you like to hear about our campaigns and special offers?'],
];

const PHRASES_SORTED = [...PHRASES, ...LEGACY_PHRASES].sort((a, b) => b[0].length - a[0].length);

/** Old ASCII spelling of every button / list label (rows stored before 28.11.2026). */
const TITLES_ALL: Record<string, string> = { ...TITLES };
for (const [tr, en] of Object.entries(TITLES)) {
  const old = foldAscii(tr);
  if (!(old in TITLES_ALL)) TITLES_ALL[old] = en;
}

/** Turkish fixed text → English; anything it does not know is returned unchanged. */
export function toEnglish(text: string): string {
  if (!text) return text;
  let out = text;
  for (const [tr, en] of PHRASES_SORTED) {
    if (tr && out.includes(tr)) out = out.split(tr).join(en);
  }
  for (const [re, rep] of RULES) {
    re.lastIndex = 0;
    out = typeof rep === 'string' ? out.replace(re, rep) : out.replace(re, rep as any);
  }
  return out;
}

/** Button / list-row / list-button label → English (WhatsApp limits: 20 / 24 chars, kept). */
export function titleToEnglish(title: string): string {
  if (!title) return title;
  const exact = TITLES_ALL[title];
  if (exact) return exact;
  const add = /^Ekle (\d+) TL$/.exec(title);
  if (add) return `Add ${add[1]} TL`;
  return title;
}

export function buttonsToEnglish<T extends { id: string; title: string }>(buttons: T[]): T[] {
  return buttons.map((b) => ({ ...b, title: titleToEnglish(b.title) }));
}

export function sectionsToEnglish<
  S extends { title: string; rows: Array<{ id: string; title: string; description?: string }> },
>(sections: S[]): S[] {
  return sections.map((s) => ({
    ...s,
    title: titleToEnglish(s.title),
    // Option rows (opt_*) are menu data: the flow matches the tapped title
    // against the option name, so they are never translated ("Diğer", "Ev").
    rows: s.rows.map((r) =>
      r.id.startsWith('opt_')
        ? r
        : {
            ...r,
            title: titleToEnglish(r.title),
            ...(r.description ? { description: titleToEnglish(r.description) } : {}),
          },
    ),
  }));
}
