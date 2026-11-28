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
 */
import { TEMPLATES, INACTIVITY_CANCEL_MINUTES } from './message-templates';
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
  ['Kusura bakmayin, bunu isleyemedim. Ne yapmak istediginizi tekrar yazar misiniz?', 'Sorry, I could not process that. Could you write again what you would like to do?'],
  ['Online odeme basarisiz oldu. Mevcut odeme yonteminiz gecerli olmaya devam edecektir.', 'The online payment failed. Your current payment method stays in place.'],
  ['Sesli mesajinizi anlayamadim. Ne almak istediginizi yazar misiniz?', 'I could not understand your voice message. Could you type what you would like?'],
  ['Gorseli okuyamiyorum. Ne almak istediginizi yazar misiniz?', 'I cannot read images. Could you type what you would like?'],
  ['Bu mesaj turunu okuyamadim. Ne yapmak istediginizi yazar misiniz?', 'I could not read this type of message. Could you type what you would like to do?'],
  ['Once ne yemek istersiniz?', 'First, what would you like to eat?'],
  ['Kampanya bildirimleri kapatildi.', 'Campaign messages are turned off.'],
  ['Çalışma saatlerimiz henüz ayarlanmamış. Sipariş vermek için ürün adını yazabilirsiniz.', 'Our opening hours are not set yet. Type an item name to order.'],
  ['Sipariş vermek için ürün adını yazabilirsiniz.', 'Type an item name to order.'],
  ['Çalışma saatlerimiz:', 'Our opening hours:'],
  ['Calisma saatlerimiz:', 'Our opening hours:'],
  ['Buyurun, sizi dinliyorum.', 'Go ahead, I am listening.'],
  ['Tabii, yardimci olayim. Ne yemek istersiniz ya da menu hakkinda neyi merak ediyorsunuz?', 'Sure, happy to help. What would you like to eat, or what would you like to know about the menu?'],
  ['Buyurun, nasil yardimci olabilirim?', 'Hello, how can I help you?'],
  ['Bugun kapali gunumuz.', 'We are closed today.'],
  ['Su an yogun bir donemimiz var.', 'We are busy right now.'],
  ['Siparis vermeye devam edebilirsiniz.', 'You can still place your order.'],
  ['Seçimi size bırakıyoruz ki tam istediğiniz gelsin. Listeden hangisini istersiniz?', 'We leave the choice to you so you get exactly what you want. Which one from the list would you like?'],
  ['Önce paketteki seçimi tamamlayalım, hemen ardından devam ediyoruz.', 'Let us finish the choices for this pack first, then we will carry on.'],
  ['Seçiminizi anlayamadım. Lütfen listeden bir seçenek seçin veya iptal etmek için "iptal" yazın.', 'I did not understand your choice. Please pick an option from the list, or type "cancel" to cancel.'],
  ['_Seçenekler listesinden seçebilir ya da adını yazabilirsiniz._', '_Pick one from the Options list or type its name._'],
  ['Tamam, ekleme kaydedildi! Baska bir istegininiz olursa yazabilirsiniz.', 'OK, the addition is saved! Let me know if you need anything else.'],
  ['Ekleme iptal edildi. Baska bir istegininiz var mi?', 'The addition was cancelled. Anything else?'],
  ['Buyurun, baska ne yapabilirim?', 'Sure, what else can I do for you?'],
  ['Sesli mesajinizi anlayamadim. Ne eklemek istediginizi yazar misiniz?', 'I could not understand your voice message. Could you type what you would like to add?'],
  ['Gorseli okuyamiyorum. Ne eklemek istediginizi yazar misiniz?', 'I cannot read images. Could you type what you would like to add?'],
  ['Sesli mesajinizi anlayamadim. Siparisinizi onaylamak icin asagidaki *Onayla* butonunu kullanabilirsiniz.', 'I could not understand your voice message. You can confirm your order with the *Confirm* button below.'],
  ['Gorseli okuyamiyorum. Siparisinizde degisiklik varsa yazabilirsiniz.', 'I cannot read images. If you want to change your order, please type it.'],
  ['Hangi urunu siparisinizden cikaralim? Lutfen urun adini belirtin.', 'Which item should I remove from your order? Please name it.'],
  ['Tabii, siparisinizde neyi degistirelim?', 'Sure, what should we change in your order?'],
  ['Yaninda baska bir sey ister misiniz?', 'Would you like anything else with it?'],
  ['Bu urun su anda musait degil. Baska bir urun denemek ister misiniz?', 'This item is not available right now. Would you like to try another one?'],
  ['Siparişinizi nasıl almak istersiniz?', 'How would you like to get your order?'],
  ['Lutfen "Gel Al" veya "Paket Servis" seceneklerinden birini secin:', 'Please choose "Pickup" or "Delivery":'],
  ['Gorseli okuyamiyorum. Konumunuzu paylasabilir ya da acik adresinizi yazabilirsiniz.', 'I cannot read images. You can share your location or type your full address.'],
  ['Sesli mesajinizi anlayamadim. Konumunuzu paylasabilir ya da acik adresinizi yazabilirsiniz.', 'I could not understand your voice message. You can share your location or type your full address.'],
  ['Online odeme iptal edildi. Mevcut odeme yonteminiz gecerlidir.', 'The online payment was cancelled. Your current payment method stays in place.'],
  ['Siparişiniz restorana iletildi; buradan iptal edemiyorum. İptal için lütfen restoranımızı arayın.', 'Your order has already been passed to the restaurant, so I cannot cancel it here. Please call the restaurant to cancel.'],
  ['Siparişiniz hazırlanıyor; bu aşamada buradan iptal edilemiyor. İptal için lütfen restoranımızı arayın.', 'Your order is being prepared, so it cannot be cancelled here at this stage. Please call the restaurant to cancel.'],
  ['Lutfen 1-5 arasi bir puan verin veya butonlardan secim yapin.', 'Please give a rating from 1 to 5 or use the buttons.'],
  ['Lutfen yazili mesaj gonderin.', 'Please send a text message.'],
  ['Lutfen butonlardan birini secin.', 'Please choose one of the buttons.'],
  ['Odeme linki olusturulamadi. Nakit odemek icin "nakit" yazin.', 'The payment link could not be created. Type "cash" to pay in cash.'],
  ['Nakit odemek icin "nakit" yazin.', 'Type "cash" to pay in cash.'],
  ['Odeme linki olusturulamadi:', 'The payment link could not be created:'],
  ['Lutfen teslimat adresinizi metin olarak yazin.', 'Please type your delivery address as text.'],
  ['Adresinizi aldik. Simdi odeme yontemini secelim.', 'We have your address. Now let us choose the payment method.'],
  ['Adres icin bir isim yazin (ornek: _Annemin Evi_, _Ofis_):', 'Type a name for the address (e.g. _Home_, _Office_):'],
  ['Lutfen adres icin bir isim yazin:', 'Please type a name for the address:'],
  ['Ana siparis bulunamadi. Lutfen yeni siparis verin.', 'The original order could not be found. Please place a new order.'],
  ['Rica ederim, afiyet olsun.', 'You are welcome, enjoy your meal.'],
  ['Bunu su an net cikaramadim. Siparisinize eklemek istediginiz baska bir sey var mi?', 'I could not quite catch that. Is there anything else you would like to add to your order?'],
  ['Bunu su an net cikaramadim. Bugun canin ne cekiyor, yardimci olayim?', 'I could not quite catch that. What are you in the mood for today?'],
  ['Teslimat notunuzu aldim, siparisinize ekleyecegim.', 'Got your delivery note; I will add it to your order.'],
  ['Teslimat notunuzu aldim, teslimat adiminda kullanacagim.', 'Got your delivery note; I will use it at the delivery step.'],
  ['Teslimat notunuzu aldim.', 'Got your delivery note.'],
  ['Adresinizi teslimat adiminda alacagim.', 'I will take your address at the delivery step.'],
  ['Once ne siparis etmek istediginizi yazar misiniz?', 'First, could you tell me what you would like to order?'],
  ['Adres bilginizi not aldim, teslimat adiminda kullanacagim.', 'I noted your address; I will use it at the delivery step.'],
  ['Siparisinize eklenecek bir sey bulamadim. Ne eklemek istersiniz?', 'I could not find anything to add to your order. What would you like to add?'],
  ['Siparisiniz zaten online odeme ile onaylandi.', 'Your order is already confirmed with online payment.'],
  ['Online odeme linki olusturulamadi. Mevcut odeme yonteminiz gecerli olmaya devam edecektir.', 'The online payment link could not be created. Your current payment method stays in place.'],
  ['Hangi urunu cikaralim? Lutfen urun adini yazin.', 'Which item should I remove? Please type its name.'],
  ['Bu urunu siparisinize ekleyemedim. Eklemek istediginiz urunun adini yazar misiniz?', 'I could not add this item to your order. Could you type the name of the item you want to add?'],
  ['Sepetiniz aynen korundu.', 'Your cart is unchanged.'],
  ['Talebinizi restoran ekibimize ilettim. Şu an kapalıyız; açıldığımızda ekibimiz size dönecek. Bu arada siparişinizle ilgili sorularınızı yanıtlayabilirim.', 'I have passed your request to our restaurant team. We are closed right now; our team will get back to you when we open. Meanwhile I can answer questions about your order.'],
  ['Şu an yoğunluk nedeniyle ekibimiz hemen dönemedi; en kısa sürede size döneceğiz. Bu arada siparişinizle ilgilenmeye devam edebilirim.', 'Our team is very busy right now and could not get back to you yet; we will contact you as soon as possible. Meanwhile I can keep helping with your order.'],
  ['En yakin sube', 'Nearest branch'],
  ['Az once yazdiginiz siparise devam edelim.', 'Let us continue with the order you just wrote.'],
  ['Az once yazdiginiz siparisi ozel isteginizle birlikte hazirladim, kontrol edip onaylar misiniz?', 'I have prepared the order you just wrote with your special request. Could you check and confirm it?'],
  ['Talebinizi restoran ekibimize ilettim. Bu arada siparişinizle ilgilenmeye devam edebilirim; ne yapmak istersiniz?', 'I have passed your request to our restaurant team. Meanwhile I can keep helping with your order; what would you like to do?'],
  ['Ozel isteginizi siparis notuna ekledim, mutfagimiz buna gore hazirlayacak.', 'I added your special request to the order note; our kitchen will prepare it that way.'],
  ['Ben restoranin siparis asistaniyim, o konuda yardimci olamiyorum. Menumuz, urunlerimiz veya siparisiniz hakkinda her seyi sorabilirsiniz.', 'I am the restaurant\'s ordering assistant, so I cannot help with that. Ask me anything about our menu, our products or your order.'],
  ['Bu konuda size yardimci olamiyorum. Siparisiniz icin buradayim.', 'I cannot help with that. I am here for your order.'],
  ['Hangisini istersiniz?', 'Which one would you like?'],

  // ---- fixed parts of dynamic templates ----
  ['*Siparisiniz alindi!*', '*Your order has been placed!*'],
  ['Restoran onayiniz bekleniyor...', 'Waiting for the restaurant to confirm...'],
  ['Odeme: Kapida nakit', 'Payment: cash on delivery'],
  ['Odeme: Kasada nakit', 'Payment: cash at the counter'],
  ['Odeme: Kapida kredi karti', 'Payment: card on delivery'],
  ['Odeme: Kasada kredi karti', 'Payment: card at the counter'],
  ['*Online odemeniz basariyla alindi!*', '*Your online payment was received!*'],
  ['Odeme yontemi guncellendi: Online kredi karti', 'Payment method updated: online card payment'],
  ['*Odemeniz basariyla alindi!*', '*Your payment was received!*'],
  ['Kredi karti ile odeme icin asagidaki linke tiklayiniz:', 'Tap the link below to pay by card:'],
  ['Link 30 dakika gecerlidir.', 'The link is valid for 30 minutes.'],
  ['Nakit odemeye gecmek icin *"nakit"* yazabilirsiniz.', 'Type *"cash"* to switch to cash.'],
  ['Vazgecmek icin *"iptal"* yazabilirsiniz.', 'Type *"cancel"* to stop.'],
  ['Odeme bekleniyor.', 'Waiting for payment.'],
  ['Odeme linkiniz:', 'Your payment link:'],
  ['Nakit odemek icin *"nakit"* yazabilirsiniz.', 'Type *"cash"* to pay in cash.'],
  ['Siparisiniz restoran tarafindan onay bekliyor.', 'Your order is waiting for the restaurant to confirm.'],
  ['Onaylaninca size bildirim gonderecegiz.', 'We will let you know once it is confirmed.'],
  ['*Siparisiniz onaylandi!*', '*Your order has been confirmed!*'],
  ['*Siparisiniz hazirlaniyor!*', '*Your order is being prepared!*'],
  ['Siparisiniz hazirlaniyor!', 'Your order is being prepared!'],
  ['Tahmini hazirlık suresi: 25-30 dakika', 'Estimated preparation time: 25-30 minutes'],
  ['Tahmini sure: 25-30 dakika', 'Estimated time: 25-30 minutes'],
  ['*Siparisiniz hazir!*', '*Your order is ready!*'],
  ['Kurye yola cikmak uzere!', 'The courier is about to leave!'],
  ['*Siparisiniz teslim edildi!*', '*Your order has been delivered!*'],
  ['Afiyet olsun!', 'Enjoy your meal!'],
  ['Tekrar siparis icin urun yazabilirsiniz.', 'Type an item to order again.'],
  ['*Siparisiniz iptal edildi.*', '*Your order has been cancelled.*'],
  ['Yeni siparis icin istediginiz urunleri yazabilirsiniz.', 'Type the items you want for a new order.'],
  ['Yeni siparis icin urun yazabilirsiniz.', 'Type an item for a new order.'],
  ['*Siparisiniz reddedildi.*', '*Your order was declined.*'],
  ['*Eklemeniz onaylandi!*', '*Your addition has been confirmed!*'],
  ['Ek urunleriniz hazirlaniyor.', 'Your extra items are being prepared.'],
  ['*Eklemeniz reddedildi.*', '*Your addition was declined.*'],
  ['Yeni siparis vermek icin urun adini yazabilirsiniz.', 'Type an item name to place a new order.'],
  ['Yeni siparis vermek icin urun adini yazin.', 'Type an item name to place a new order.'],
  ['Eklemek istediginiz urunleri yazin.', 'Type the items you want to add.'],
  ['Iadeniz 3-5 is gunu icerisinde kartiniza yansiyacaktir.', 'It will reach your card within 3-5 business days.'],
  ['Hizmetimizi nasil buldunuz?', 'How was our service?'],
  ['Lutfen 1-5 arasi puan verin:', 'Please rate us from 1 to 5:'],
  ['Gonderdiginiz konum paket servis alanimizin disinda gorunuyor. Konum pini bazen yanlis yere dusebilir.', 'The location you sent looks outside our delivery area. A location pin can sometimes land in the wrong place.'],
  ['Siparisinizi kaybetmeyelim, sepetiniz aynen duruyor:', 'Let us not lose your order; your cart is still here:'],
  ['- *Baska Konum*: konum yanlis dustuyse yenisini gonderin', '- *Another pin*: if the pin landed in the wrong place, send a new one'],
  ['- *Adresimi Yazayim*: acik adresinizi yazin, ekibimiz teslimat bolgesini kontrol etsin', '- *Type my address*: type your full address and our team will check the delivery area'],
  ['Vazgecmek isterseniz *iptal* yazabilirsiniz.', 'Type *cancel* if you want to stop.'],
  ['Haklisiniz olabilir, kusura bakmayin.', 'You may be right, we are sorry.'],
  ['Konum pini bazen yanlis yere dusebiliyor. Acik adresinizi yazarsaniz ekibimiz kontrol etsin, ya da siparisinizi Gel Al olarak hazirlayalim.', 'A location pin can land in the wrong place. Type your full address and our team will check it, or we can prepare your order for pickup.'],
  ['Konum paylasilmadigi icin adresiniz ekibimiz tarafindan kontrol edilecek.', 'Since no location was shared, our team will check your address.'],
  ['Blok, daire veya tarif eklemek isterseniz simdi yazabilirsiniz.', 'If you want to add a block, flat number or directions, you can type them now.'],
  ['Acik adresinizi tamamlamak icin mahalle, sokak veya site adi, bina/kapi no ve kat/daire bilgisini de yazar misiniz? Bu bilgi kuryemizin sizi bulabilmesi icin gerekli. Isterseniz konumunuzu paylasmaniz da yeterli.', 'To complete your address, could you also type the neighbourhood, street or building name, building/door no and floor/flat? Our courier needs this to find you. Sharing your location is also enough.'],
  ['Konumunuzu paylasirsaniz bolge kontrolunu hemen yapariz. Konum paylasmadan bu adresle de devam edebilirsiniz.', 'If you share your location we can check the area right away. You can also continue with this address without sharing a location.'],
  ['Sepetiniz su an bos.', 'Your cart is empty right now.'],
  ['IBAN / havale / EFT ile odeme almiyoruz.', 'We do not accept IBAN / bank transfer payments.'],
  ['Siparisinizi onayladiginizda odeme yontemini birlikte secelim.', 'We will choose the payment method together once you confirm your order.'],
  ['Tamam, son degisiklik geri alindi.', 'OK, the last change was undone.'],
  ['Ondan onceki degisiklik de yanlissa tekrar *geri al* yazin.', 'If the change before that was wrong too, type *undo* again.'],
  ['Yerine baska bir sey eklemek isterseniz yazabilirsiniz.', 'If you want something else instead, just type it.'],
  ['Neyi degistirmek istersiniz? Cikarmak istediginiz urunun adini yazabilirsiniz (ornek: _kolayi cikar_).', 'What would you like to change? You can type the name of the item to remove (e.g. _remove the cola_).'],
  ['Lutfen daha fazla urun ekleyin veya *"iptal"* yazin.', 'Please add more items or type *"cancel"*.'],
  ['Lutfen sadece hazir urunler secin veya *"iptal"* yazin.', 'Please choose only ready items or type *"cancel"*.'],
  ['Siparisiniz hazir durumunda oldugu icin sadece hazir urunler eklenebilir.', 'Your order is already ready, so only ready-made items can be added.'],
  ['Guncellendi! Guncel siparisiniz:', 'Updated! Your current order:'],
  ['Guncel siparisiniz:', 'Your current order:'],
  ['Gel al secildi!', 'Pickup selected!'],
];

// ---------------------------------------------------------------- patterns with dynamic parts

type Rule = [RegExp, string | ((...m: string[]) => string)];

const DAYS: Record<string, string> = {
  Pazartesi: 'Monday', Sali: 'Tuesday', Salı: 'Tuesday', Carsamba: 'Wednesday', Çarşamba: 'Wednesday',
  Persembe: 'Thursday', Perşembe: 'Thursday', Cuma: 'Friday', Cumartesi: 'Saturday', Pazar: 'Sunday',
};
const DAY_RE = '(Pazartesi|Sali|Salı|Carsamba|Çarşamba|Persembe|Perşembe|Cumartesi|Cuma|Pazar)';

const RULES: Rule[] = [
  // order summary
  [/^Siparisiniz:$/gm, 'Your order:'],
  [/^Ara Toplam:/gm, 'Subtotal:'],
  [/^Teslimat Ucreti:/gm, 'Delivery fee:'],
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
  [/^Siparis No: #/gm, 'Order no: #'],
  [/^Siparis #(\d+) icin online odeme linki:$/gm, 'Online payment link for order #$1:'],
  [/^Siparis #(\d+) icin odeme iadesi baslatildi\.$/gm, 'A refund has been started for order #$1.'],
  [/^Siparis #(\d+) tutari: /gm, 'Order #$1 total: '],
  [/^Sectiginiz odeme: Nakit\.$/gm, 'Your payment choice: cash.'],
  [/^Sectiginiz odeme: Kredi karti\.$/gm, 'Your payment choice: card.'],
  [/^Siparis #(\d+) teslim edildi!$/gm, 'Order #$1 has been delivered!'],
  [/^Siparis #(\d+)'e ekleme yapiyorsunuz\.$/gm, 'You are adding to order #$1.'],
  [/^Siparis #(\d+) teslim edilmis veya iptal edilmis\.$/gm, 'Order #$1 has been delivered or cancelled.'],
  [/^Siparis #(\d+)$/gm, 'Order #$1'],
  [/^Neden: /gm, 'Reason: '],
  [/^Ek tutar: /gm, 'Extra amount: '],
  [/^Ek odeme icin: /gm, 'Pay the extra here: '],
  [/^Yeni toplam: /gm, 'New total: '],
  [/^\*(.+)\* siparisinize \(#(\d+)\) eklendi!$/gm, '*$1* added to your order (#$2)!'],
  [/^Mevcut siparisinia \(#(\d+)\) var\. Ekleme mi yapmak istiyorsunuz, yoksa yeni siparis mi vermek istiyorsunuz\?$/gm, 'You have an open order (#$1). Do you want to add to it, or place a new order?'],
  [/^Sepet tutariniz: /gm, 'Your cart total: '],
  [/^Paket servis teslimat ucreti: /gm, 'Delivery fee: '],
  [
    /^Odemeyi (kasada|kapida) nakit veya kredi karti ile( ya da size gonderecegimiz online odeme linkiyle)? yapabilirsiniz\.$/gm,
    (_m, where, online) =>
      `You can pay cash or by card ${where === 'kasada' ? 'at the counter' : 'on delivery'}${online ? ', or with an online payment link we send you' : ''}.`,
  ],
  [/ \(adres kontrolunden sonra kesinlesir\)/g, ' (final after the address check)'],
  // location / address
  [/^\*(.+)\* subemizden teslimat yapilacak\.$/gm, 'Your order will be delivered from our *$1* branch.'],
  [/^Mesafe: /gm, 'Distance: '],
  [/^Teslimat ucreti: /gm, 'Delivery fee: '],
  [/^Teslimat adresiniz:$/gm, 'Your delivery address:'],
  [/^Teslimat adresiniz: /gm, 'Your delivery address: '],
  [/^Adresinizi aldim: /gm, 'Got your address: '],
  [/^Daha once yazdiginiz adres: /gm, 'The address you typed earlier: '],
  [/^Adres \*"(.+)"\* olarak kaydedildi\.$/gm, 'Address saved as *"$1"*.'],
  [/^Kayitli adresiniz \*(.+)\* su an teslimat alanimizin disinda gorunuyor\.$/gm, 'Your saved address *$1* is currently outside our delivery area.'],
  [
    /^Konumunuz subemize yaklasik \*([\d.,]+) km\* uzaklikta, paket servis alanimiz \*([\d.,]+) km\*\.$/gm,
    'Your location is about *$1 km* from our branch; our delivery area is *$2 km*.',
  ],
  [
    /^- \*Gel Al\*: hazir olunca subemizden alirsiniz(?: \(%(\d+) indirimli\))?$/gm,
    (_m, pct) => `- *Pickup*: collect it from our branch when it is ready${pct ? ` (${pct}% off)` : ''}`,
  ],
  [
    / Paylastiginiz konum (?:\*(.+)\* subemize|subemize) ([\d.,]+) km gorunuyor(?:; paket servis alanimiz su an ([\d.,]+) km\.|\.)/g,
    (_m, store, km, radius) =>
      ` The location you shared looks ${km} km from our ${store ? `*${store}* ` : ''}branch${radius ? `; our delivery area is currently ${radius} km.` : '.'}`,
  ],
  [/^Dilerseniz bizi (.+) numarasindan da arayabilirsiniz\.$/gm, 'You can also call us on $1.'],
  [/^Minimum sepet tutari /gm, 'The minimum order is '],
  [/^Mevcut sepetiniz: /gm, 'Your cart: '],
  [/^Not: Minimum siparis tutari (.+?) TL\. Mevcut sepetiniz: /gm, 'Note: the minimum order is $1 TL. Your cart: '],
  [/^Note: Minimum siparis tutari (.+?) TL\. Mevcut sepetiniz: /gm, 'Note: the minimum order is $1 TL. Your cart: '],
  [/^Siparisinizde su an bunlar var:$/gm, 'This is your order right now:'],
  [/^\*(.+)\* siparisinize eklensin mi\?$/gm, 'Shall I add *$1* to your order?'],
  [/^Siparisinize \*(.+)\* ekleyelim mi\? \((.+)\)$/gm, 'Shall we add *$1* to your order? ($2)'],
  // pickup discount
  [
    /%(\d+) indirim uygulandı \(([\d.,]+) TL indirim\)\. Yeni toplam: ([\d.,]+) TL/g,
    '$1% discount applied ($2 TL off). New total: $3 TL',
  ],
  // hours / busy
  [new RegExp(`^${DAY_RE}: Kapali$`, 'gm'), (_m, d) => `${DAYS[d]}: Closed`],
  [new RegExp(`^${DAY_RE}: 24 Saat Acik$`, 'gm'), (_m, d) => `${DAYS[d]}: Open 24 hours`],
  [new RegExp(`^${DAY_RE}: `, 'gm'), (_m, d) => `${DAYS[d]}: `],
  [new RegExp(`Bir sonraki acilis: ${DAY_RE} \\(24 saat acik\\)`, 'g'), (_m, d) => `Next opening: ${DAYS[d]} (open 24 hours)`],
  [new RegExp(`Bir sonraki acilis: ${DAY_RE} `, 'g'), (_m, d) => `Next opening: ${DAYS[d]} `],
  [/Su an siparis alamiyoruz\. Bugunun calisma saati: /g, 'We cannot take orders right now. Today\'s hours: '],
  [/Tahmini teslimat suresi: ~(\d+) dakika\./g, 'Estimated delivery time: ~$1 minutes.'],
  [/^Tamam, paketi \*(.+)\* olarak değiştirdim\.$/gm, 'OK, I changed the pack to *$1*.'],
  // favourites
  [/^En cok siparis verdiginiz (\d+) urun$/gm, 'Your $1 most ordered items'],
  // category list (nlu/category-request)
  [/^Menüler: /gm, 'Menus: '],
  [/ ve (\d+) menü daha$/gm, ' and $1 more menus'],
  // special-request clarification (nlu/orchestrator)
  [
    /^Ozel isteginizi \((.+)\) siparis notuna ekleyecegim\. Hangisini istersiniz: (.+)\?$/gm,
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
  'Nakit (kapida)': 'Cash on delivery',
  'Kart (kapida)': 'Card on delivery',
  'Nakit (kasada)': 'Cash at counter',
  'Kart (kasada)': 'Card at counter',
  'Online Kredi Karti': 'Online card payment',
  "Gel Al'a Gec": 'Switch to pickup',
  'Baska Konum Gonder': 'Send another pin',
  'Adresimi Yazayim': 'Type my address',
  'Bu adresle devam': 'Use this address',
  'Evet, ekle': 'Yes, add it',
  'Hayir, eklemeyin': "No, don't add",
  'Evet, Dogru': 'Yes, correct',
  'Hayir, Degistir': 'No, change it',
  'Evet, Kaydet': 'Yes, save it',
  Hayir: 'No',
  Ev: 'Home',
  Is: 'Work',
  Diger: 'Other',
  '5 - Cok iyi': '5 - Very good',
  '3 - Orta': '3 - Okay',
  '1 - Kotu': '1 - Poor',
  'Evet, istiyorum': 'Yes, please',
  Seçenekler: 'Options',
  'Adres Sec': 'Choose address',
  'Yeni Adres': 'New address',
  'Konum paylasin veya adres yazin': 'Share a location or type an address',
  'Yazdiginiz adres': 'Address you typed',
  Adresler: 'Addresses',
  'En yakin sube': 'Nearest branch',
  Favorilerim: 'My favourites',
  Favorileriniz: 'Your favourites',
};

const PHRASES_SORTED = [...PHRASES].sort((a, b) => b[0].length - a[0].length);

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
  const exact = TITLES[title];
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
