# Yayın planı — OtOrder AI botu (yayin-otorder-bot-1129-a / -b)

Bunlar YEREL yayın dallarıdır: push yok. Canlıya çıkış ancak sahibin kendi
sohbetinde vereceği onayla, yayın kanalı duyurusu ve sunucu kilidiyle yapılır
(bkz. «Yayın öncesi zorunlu adımlar»).

- Canlı taban: `7a1b436` (canlı sunucunun kaynağı olarak bilinen uç)
- Hedef: OtOrder AI sunucusu `91.241.50.211`, dizin `/opt/whatres`
- İki parça, iki dal (29.11 düzenlemesi, P10: önce A, sonra B; cherry-pick):
  - **Yayın A** (bot + panel + worker + BEŞ göçün beşi): dal
    **`yayin-otorder-bot-1129-a`**, `7a1b436..07f2777` — 5 taşınan commit
    (`7a1b436..3ab8dca`), birinci inceleme A düzeltmeleri (`21edecb`…`382b65b`),
    ikinci inceleme A düzeltmeleri (`8c30981`…`21d1e2c`), B göçleri (`1ab5959`),
    üçüncü inceleme A düzeltmeleri (`cff09b7`…`07f2777`, §1d)
  - **Yayın B** (POS yükü): dal **`yayin-otorder-bot-1129-b`** = A ucu +
    B commit'leri; kod aralığı `07f2777..a05af18` (sonrası yalnız bu belge),
    **yalnız §10'daki koşulların HEPSİ tutunca** (POS sunucusunun Yayın 1'i
    canlıda vb.)
  - 29.11 üçüncü incelemeden sonra `-b` yeni A ucuna yeniden kuruldu: B
    commit'lerinin kısa adları değişti (eski → yeni: `4d31547` → `7c576f5`,
    `c7dd728` → `fdc1168`, `03669ae` → `387d21c`, `0e257bd` → `621a7c1`,
    `c2d2aa4` → `6af4032`, `0a0e34a` → `b19f51a`, `1a95c0d` → `447966f`,
    `9dc0010` → `cf8ad31`); içerik aynı
- Eski dal `yayin-otorder-bot-1129` (B commit'leri altta, A düzeltmeleri üstte)
  SİLİNMEDİ ama paket için KULLANILMAZ. `-b` dalının ucu içerik olarak eski dal
  ucu + ikinci inceleme A düzeltmeleri + B göçlerinin A'ya taşınmasıdır.

## 1. Taşınanlar (madde → commit)

| Madde | Commit | Kaynak (geliştirme dalı) |
|---|---|---|
| 3. Müşteri yetkili istiyor (personel bildirimi, bot susmaz, panel sesli uyarı, tek yoğunluk mesajı, kapalı saatte «açılışta dönülecek») | `133b5c4` | 1f3faba (yalnız insan isteği), 3679c22, 5cd8662, 40a3b43, c388280 (yalnız insan devri), 5d55989'un insan isteği parçaları |
| 4. Müşteriye giden sabit metinler düzgün Türkçe + eski ASCII yazımı tanıyan geçmiş işaretleri | `dc65ff7` | b139deb, 34aca4e |
| 5. Ek satışta «Güncel toplam», «Siparişiniz alındı»da «Sipariş tutarı» | `21e95b2` | dc29fe8 |
| 2. POS'a ulaşmayan sipariş: kalıcı yeniden deneme (1/5/15 dk, worker, 409 = başarı), personel bildirimi, SYSTEM notu, panel rozeti, kabuk bandı, `GET /orders/pos-alerts`, ses kuralı | `a496281` | 711b5f8, 49119bc, 5c5f074 |
| 1. Müşteriye sızan iç hata metni (online ödeme bağlantısı oluşturulamazsa) | `3ab8dca` | 9bf809a |
| 6a. Seçimler POS'a gider (Yayın B) | `7c576f5` (eski dalda `b42337c`) | 54416de |
| 6b. Ödeme yöntemi POS'a gider (Yayın B) | `fdc1168` (eski dalda `5c58ddb`) | 354fa26 |
| 6c. Söylenen kurye ücreti siparişe yazılır ve POS'a gider (Yayın B) | `387d21c` (eski dalda `adc9dd6`) | 0aa15dd (yalnız 3 `recordToldDeliveryFee` çağrısı + yardımcı) |

## 1b. Birinci bağımsız inceleme düzeltmeleri (29.11)

| Bulgu | Yayın | Dal / commit | (eski dalda) |
|---|---|---|---|
| 1 KRİTİK — online ödenmiş sipariş POS'a `ONLINE` gidiyordu (OtOrder: ödenmemiş + PENDING). Artık `paymentMethod` hiç gönderilmez; notun SONUNA «ONLINE ÖDENDİ (<tutar> TL) — ürün bedelini TAHSİL ETMEYİN». CASH / CREDIT_CARD aynen | B | `-b` `621a7c1` | `fc0bf62` |
| 2 YÜKSEK — POS'a nakit / kapıda kart gitmiş sipariş sonradan online ödenirse personele tek «Sipariş #N ONLINE ÖDENDİ — POS'ta tahsil etmeyin» | B | `-b` `6af4032` | `168b2bd` |
| 3 ORTA — kalıcı 4xx (408 / 409 / 429 hariç) yeniden denenmez: hemen failed + «elle girin» | A | `-a` `21edecb` | `a626638` |
| 4 ORTA — ilk gönderim kalıcı: `setPendingConfirmation` durumla aynı yazımda `posPushNextAt` = şimdi + 2 dk kiralama | A | `-a` `f33eea0` | `94f24cf` |
| 5 ORTA — `listPosFailures` en yeni 20 (desc) | A | `-a` `7965b7c` | `c23189e` |
| 6 ORTA — worker POS turu ayrı döngü + kendi «çalışıyor» bayrağı (`singleFlight`); her sipariş kendi `new Date()` | A | `-a` `8a2c86e` | `cacc50c` |
| 7a ORTA — nakit / kapıda kart «Siparişiniz alındı»da ücret varsa «Teslimat ücreti» + «Genel toplam» (`order.deliveryFee` B'de gelir) | B | `-b` `cf8ad31` | `c53b054` |
| 7b ORTA — online ödenmiş teslimatta not «… (X TL, kurye ücreti dahil değil) …»; `deliveryFee` POS'a gitmeye devam | B | `-b` `b19f51a` | `0e8d55e` |
| 8 DÜŞÜK — yazılı adreste ücret kuralı yoksa `order.deliveryFee` = null | B | `-b` `447966f` | `876629a` |
| 9 DÜŞÜK — panel POS bandında «Elle girdim» → `posPushAcknowledgedAt`, `POST /orders/:id/pos-ack` (OWNER / ADMIN / AGENT, kiracı süzgeçli), göç 5 | A | `-a` `382b65b` | `ced1148` |

## 1c. İkinci bağımsız inceleme düzeltmeleri (29.11, cfe38cb üzerinde) — hepsi Yayın A

| Bulgu | Commit (`-a`, `-b`'de de aynı) |
|---|---|
| A3 ORTA — kaçan istekler: «biriyle / telefonla görüşmek istiyorum» (`\b` → `\w*`), «canlı destek yok mu», «patronla görüşmek istiyorum» | `8c30981` |
| A2 ORTA — yanlış alarm: «insan» / «personel» yalnız görüş / konuş / bağla fiiliyle; «Manager menü», «destek menü», «sen insan mısın», «yetkili bayi misiniz» istek değil | `62f909d` |
| A1 YÜKSEK — «zili çalmayın beni arayın», «kuryeniz beni arasın», «site girişinde beni arayın» istek değil; adres / konum / ödeme adımında yalnız açık istek («nakit, beni arayın» = nakit); istek yakalansa da adımın cevabı işlenir (yutulmaz) | `c20ba02` |
| A8 DÜŞÜK — «ister misiniz» (4 metin), «var mı?»; «var mi?» ile yazılmış eski satır tanınır | `7e72b90` |
| A9 DÜŞÜK — açık istek başka soruya verilen yalın «gerek yok» ile ya da «iptal» ile kapanmaz (yalnız «sıfırla») | `2bb1517` |
| A10 DÜŞÜK — bütün şubeler kapalıyken yetkili isteği kaydedilir, «kapalıyız, açıldığımızda dönülecek» | `4d01881` |
| A11 DÜŞÜK — «ilettim» / kapalı / «yoğunluk» metinleri son-soru aramasında atlanır | `21d1e2c` |
| B4 — B'nin iki göçü A'da birlikte uygulanır | `1ab5959` |

## 1d. Üçüncü bağımsız inceleme düzeltmeleri (29.11, `1ab5959` / `e3c6355` üzerinde)

Kod (her biri kendi testiyle; düzeltme geri alınınca test kırmızı):

| Bulgu | Yayın | Commit |
|---|---|---|
| ORTA-1 — yalın «patron» istek değil («Patron burger istiyorum», «1 patron kebap verin», «patron dürüm lazım», «1 patron menü daha istiyorum»); yalnız çekimli biçim + konuşma / istek fiili («patronla görüşmek istiyorum», «patronunuzu verin») | A | `cff09b7` |
| DÜŞÜK-7 — «görüşürüz», «görüşmek üzere» veda, konuşma fiili değil | A | `636cab3` |
| DÜŞÜK-8 — kaçanlar: «bir insan lazım», «need a human», «müşteri hizmetlerine bağlanmak istiyorum», «müdüre bağlar mısınız», «müdür bey ile konuşabilir miyim», «beni arar mısınız» (teslimat bağlamı yoksa), «aloo kimse yok mu», «agent please»; «Yanlış adres yazdım, beni arayın» istek (adres adımında da) | A | `ce7560b` |
| DÜŞÜK-9 — açık isteği yalnız kişiye yönelik geri çekme kapatır; «personel menü istemiyorum» kapatmaz | A | `6390495` |
| DÜŞÜK-6 — kalan metin: adres tam («Atatürk Mah. Gerçek Sok. No 4», «Destek sokak no 5», «Gül sokak no 5 daire 2»), istekten sonraki cümle girer («… istiyorum. Nakit ödeyeceğim» → «Nakit ödeyeceğim»), «evet» atılmaz; sokak adındaki «Destek» / «Gerçek» istek başlangıcı sayılmaz | A | `07f2777` |
| DÜŞÜK-10 — kurye ücreti hiç söylenmemişse (null) POS notuna «kurye ücreti dahil değil» eklenmez; yalnız söylenmiş ücret > 0 | B | `4aa78af` |
| DÜŞÜK-11 — POS'taki sipariş sonradan online ödenince personel bildirimine «Kurye ücreti (Y TL) online ödemeye dahil değil.» (ücret söylenmişse) | B | `a05af18` |

Seçilen yorumlar:
- ORDER_REVIEW'da «evet, yetkiliyle görüşmek istiyorum»: «evet» ONAY olarak
  kalır — istek kaydedilir, kısa «Talebinizi restoran ekibimize ilettim.» ve
  sipariş onaylanır («onayla, …» ve «hayır, …» zaten adımın cevabı olarak
  işleniyordu; «evet» yalnız dolgu listesinde olduğu için sessizce atılıyordu).
  «yok» da artık dolgu değil. «tamam» dolgu kalır (söylem sözcüğü).
- «Yanlış adres yazdım, beni arayın»: istek. Teslimat talimatı varışı anlatır
  (kapı, zil, kurye); bu cümle gönderilmiş siparişteki bir hatayı düzeltmek için
  geri arama ister ve müşteri bunu botla tek başına düzeltemez. Adres / ödeme
  adımında da açık istek sayılır. «adrese gelince beni arayın» yine teslimat notu.
- Müşteriye giden «Online ödemeniz başarıyla alındı! … Ödeme yöntemi
  güncellendi: Online kredi kartı» metni tabandan gelir (Yayın A yalnız Türkçe
  harfleri düzeltti) — kurye ücretinden söz etmez; para / metin kararı olduğu
  için DEĞİŞTİRİLMEDİ (sahip kararı bekler).
- Kalan sınır (değişmedi): istekten SONRA aynı cümlede gelen metin
  («yetkiliyle görüşmek istiyorum lütfen 2 lahmacun», noktalamasız) kalan
  metne girmez; sipariş adımlarında ürün adı geçiyorsa bütün mesaj zaten NLU'ya
  gider (`confirmTextNamesItem`).

Plan (bu belge): ORTA-2 duman / worker kanıtı (§5, §8, §9), ORTA-3 derleme
hatasında hemen §7 adım 2 (§8), ORTA-4 DB geri yüklenirse eski şemayla
generate (§7), ORTA-5 Yayın B koşulları (§10), DÜŞÜK-12 eklenen dosya ön
denetimi, geri dönüşte silme sırası, tar sayımı, `DATABASE_URL` yedek yolu
(§6, §7, §8), `patron` menü denetimi (§6.9).

## 2. Taşınmayanlar

- Haiku ağ geçidi ve `NLU_PROVIDER` (98cd591, 0aad721), zaman aşımı (0472d9c)
- İngilizce müşteri dili (0de3915 ve sonraki bütün İngilizce katman: `customer-text-en.ts`, `customer-language.service.ts`, `whatsapp.service.ts` çeviri katmanı)
- Onay sonrası iptal / iade (1f3faba'nın iptal kısmı, cd29e31, 0d1b85e, 82c5b6d, 5d55989'un iptal kısmı, `rejectOrder({ byCustomer })`)
- Seçim adımı, paket, değiştirme, onay ve iptal sözcük düzeltmelerinin TAMAMI (394f5aa, e3028cd, 20b803a, 7869bea, 4cd4350, f8a0f01, 3db1d9a, 4383dcd, 74bdc5c, 121ae7d, 5c557f0, 3c6bc64, 6105b24, bb0a8bf, c388280'in G/F sınıflama kısmı, 3679c22 / c388280'deki İngilizce «start over» sıfırlama kuralı)
- Yalın «kart» sorusu (015da4a)
- Senaryo araçları (`scripts/senaryo/*`, `.claude/launch.json`), yanıt önbelleği (32f55bf)
- `nlu/` içindeki her değişiklik (insan isteği sözcük kuralı dışında): `conversation-answer.service.ts`'teki «ilettim / aktarılıyorsunuz» söz↔kayıt koruması (c388280), orchestrator / conversation-answer metinlerinin Türkçe yazımı (b139deb)
- upsell LLM istemindeki örnek cümle (b139deb) — istem değişmedi
- KVKK ilk mesajının siparişi yutmaması düzeltmesi (akış düzeltmesi, listede yok)

## 3. Göçler (yalnız ekleyici) — BEŞİ DE Yayın A'da (karar B4)

1. `20261128000000_human_request_tracking`
2. `20261128010000_menu_option_external_id` (sütunu B kodu okur)
3. `20261128020000_pos_push_retry`
4. `20261129000000_order_delivery_fee` (sütunu B kodu okur)
5. `20261129010000_pos_push_ack` (`orders."posPushAcknowledgedAt"`)

Hepsi `ADD COLUMN` (null olabilir ya da varsayılanlı) ve `CREATE INDEX`; veri
değiştirmez, silmez. 1–4 geliştirme dalındakilerle aynı; 5 bu yayında yazıldı.
Yayın A'nın `schema.prisma`'sı 2 ve 4'ün sütunlarını bilmez — `prisma migrate
deploy` şemayla karşılaştırma yapmaz, Yayın A kodu bu iki sütunu okumaz; boş
kalırlar. **Yayın B'de bekleyen göç YOKTUR** (B öncesi / sonrası `migrate
status` «up to date»). Böylece ad sırası sorunu da yok: beşi ad sırasıyla
birlikte uygulanır.

## 4. Yayın öncesi zorunlu adımlar

1. Ajan merkezinde yayın kanalına duyuru: ne (Yayın A ya da B), hedef
   (91.241.50.211 /opt/whatres), dal ve sha (Yayın A: `yayin-otorder-bot-1129-a`
   @ `07f2777`; Yayın B: `yayin-otorder-bot-1129-b` @ `a05af18`), geri dönüş
   etiketi (A: `canli-7a1b436`; B: `canli-07f2777`).
2. Sahibin onayı, işi yapan oturumun KENDİ sohbetinde.
3. Sunucuda `mkdir /root/yayin.kilit` — dizin varsa DUR.
4. **Kapalı saat kapısı** (aşağıda) geçilmeden hiçbir adım atılmaz.

## 5. Kapalı saat kapısı

Yayın yalnız restoranın kapalı olduğu (ya da sahibin onayladığı ölü) saatte:

- Kiracının çalışma saatlerine göre şu an kapalı mı? (panel → Ayarlar → Çalışma
  saatleri; ya da `tenants."workingHours"`)
- Son 30 dk içinde yeni sipariş yok:
  `select count(*) from orders where "createdAt" > now() - interval '30 minutes';` → 0
- Açık sipariş yok: `select id, status, "createdAt" from orders where status in ('PENDING_CONFIRMATION','CONFIRMED','PREPARING','READY') and "createdAt" > now() - interval '6 hours';` → boş ya da sahibin bildiği
- Son 15 dk'da müşteri mesajı yok:
  `select count(*) from messages where direction='IN' and "createdAt" > now() - interval '15 minutes';` → 0
- Biri bile tutmazsa DUR, sahibine yaz.

**Kapalı saat ve duman (ORTA-2):** kapalı saatte IDLE'daki selam / sipariş
mesajı «kapalıyız» metnine düşer; §9'daki duman 1–5 kapalı saatte yazıldığı gibi
KOŞULAMAZ. Yayın kapalı saatte yapılır; duman ya (a) sahibin seçtiği açık ama
sakin bir saatte (aynı gün, ilk açılışta) ya da (b) çalışma saatleri 24 saat
açık olan, POS'u test lokasyonunu gösteren ya da POS'suz bir TEST kiracısında
hemen koşulur. Hangisi olduğu yayın kanalına yazılır.

## 6. Pozitif kimlik (yanlış kap / yanlış DB'ye dokunmamak için)

Hepsi tutmadan yedek de alınmaz, yayın da yapılmaz. Bağlantı adresi
(`DATABASE_URL`) hiçbir adımda ekrana, günlüğe ya da sohbete yazılmaz (P5);
yalnız «host:port/db» özeti basılır.

1. Sunucu: `hostname`, `hostname -I` içinde `91.241.50.211`; `ls /opt/whatres/apps/api/prisma/schema.prisma` var.
2. Doğru süreçler (P7): `pm2 list` — `whatres-api`, `whatres-worker`,
   `whatres-web` (adlar farklıysa not al ve onlarla sür).
   `pm2 describe whatres-api` ve `pm2 describe whatres-worker` → `cwd`
   `/opt/whatres`, betikler `dist/apps/api/main.js` / `dist/apps/worker/main.js`.
   `ls -l --time-style=full-iso /opt/whatres/dist/apps/api/main.js /opt/whatres/dist/apps/worker/main.js`
   → tarihleri not al (yayından sonra yenilenmeli).
3. API'nin ve worker'ın veritabanı aynı mı (P7) — değeri basmadan:
   ```bash
   cd /opt/whatres
   # cluster kipinde `pm2 id` birden çok numara verir («[ 0, 1 ]»): İLKİ alınır
   API_ID=$(pm2 id whatres-api | grep -o '[0-9]\+' | head -1); WK_ID=$(pm2 id whatres-worker | grep -o '[0-9]\+' | head -1)
   # pm2 ortamında yoksa (uygulama .env'i dotenv ile okuyorsa) yedek yol: /opt/whatres/.env (DÜŞÜK-12)
   envurl() { sed -n 's/^DATABASE_URL=//p' /opt/whatres/.env | head -1 | sed 's/^["'"'"']//; s/["'"'"']$//'; }
   dburl() { v=$(pm2 env "$1" | sed -n 's/^DATABASE_URL: //p'); [ -n "$v" ] && printf %s "$v" || envurl; }
   pm2 env $API_ID | grep -q '^DATABASE_URL: ' && echo "api: pm2 ortamından" || echo "api: .env'den (pm2 ortamında yok)"
   test -n "$(dburl $API_ID)" && echo "api DATABASE_URL var" || echo "DUR: api DATABASE_URL yok"
   [ "$(dburl $API_ID | shasum -a 256)" = "$(dburl $WK_ID | shasum -a 256)" ] && echo "worker = api" || echo "DUR: worker farklı DB"
   export DATABASE_URL="$(dburl $API_ID)"          # bu oturumda göç / psql için; ekrana basılmaz
   export PGURL="${DATABASE_URL%%\?*}"             # psql / pg_dump: ?schema=... kırpılır (P5)
   node -e 'const u=new URL(process.env.DATABASE_URL);console.log(u.hostname+":"+(u.port||5432)+u.pathname)'
   ```
   → beklenen «host:port/db» (sahibin bildiği). Farklıysa DUR.
4. Doğru kaynak (P4; `TABAN` / `UC` §8 tablosundan): sunucudaki dosyalar paketin tabanıyla aynı mı — pakette
   DEĞİŞEN (M) dosyaların HEPSİ karşılaştırılır. Yerelde:
   ```bash
   git diff --name-only --diff-filter=M $TABAN $UC -- . ':!YAYIN-PLANI.md' > /tmp/yayin-degisen.txt
   while read f; do echo "$(git show $TABAN:$f | shasum -a 256 | cut -c1-64)  $f"; done < /tmp/yayin-degisen.txt > /tmp/yayin-taban.sha
   ```
   Sunucuda (`/tmp/yayin-taban.sha` paketle birlikte kopyalanır):
   `cd /opt/whatres && sha256sum -c /root/yayin-taban.sha` → hepsi `OK`.
   Bir tane bile `FAILED` ise DUR: sunucuda tabanda olmayan değişiklik var,
   paket onu ezer.
   Paketin EKLEDİĞİ dosyalar sunucuda önceden OLMAMALI (DÜŞÜK-12; yoksa geri
   dönüşte silinirdi):
   `cd /opt/whatres && while read f; do [ -e "/opt/whatres/$f" ] && echo "VAR: $f"; done < /root/yayin-eklenen.txt; echo bitti`
   → yalnız «bitti». Bir «VAR:» satırı bile varsa DUR, sahibine yaz.
5. Doğru DB: `psql "$PGURL" -Atc 'select current_database(), inet_server_port();'`
   → 3. adımdaki özetle aynı ad ve port.
6. Bilinen kiracı: `psql "$PGURL" -c 'select id, slug, name from tenants order by "createdAt";'` —
   sahibin bildiği OtOrder kiracısı listede.
7. Son sipariş zamanı: `select max("createdAt") from orders;` → paneldeki son
   siparişle aynı.
8. Göç durumu (P1) — Prisma 7 yapılandırması `apps/api/prisma.config.ts`'tedir
   ve `DATABASE_URL` yoksa YERELDEKİ varsayılan adrese bağlanır; bu yüzden
   komut `apps/api` içinden ve 3. adımdaki `DATABASE_URL` AÇIKÇA verilerek
   çalışır:
   ```bash
   cd /opt/whatres/apps/api
   DATABASE_URL="$DATABASE_URL" npx prisma migrate status 2>&1 | tee /tmp/goc-oncesi.txt | grep -v -i 'postgres://\|postgresql://'
   ```
   → `Datasource "db": PostgreSQL database "<db>", schema "public" at "<host:port>"`
   satırı 3. adımdaki özetle AYNI olmalı; bekleyen göç listesi TAM OLARAK
   (Yayın A) şu beşi olmalı, ne eksik ne fazla:
   `20261128000000_human_request_tracking`, `20261128010000_menu_option_external_id`,
   `20261128020000_pos_push_retry`, `20261129000000_order_delivery_fee`,
   `20261129010000_pos_push_ack`. Yayın B'de: bekleyen göç YOK («up to
   date»). Değilse DUR.
9. «patron» adlı ürünler (ORTA-1; salt okunur, 1–8'den SONRA):
   `psql "$PGURL" -c "select name from menu_items where name ilike '%patron%';"`
   → sonucu yayın kanalına yaz. Yayın A'dan sonra yalın «patron» yetkili isteği
   SAYILMAZ (bu ürünlerin siparişi alarm üretmez). Bir ürün adında çekimli biçim
   varsa («Patronla…», «Patronunuz…», «Patrona…») DUR, sahibine yaz: o ürünün
   adı + «istiyorum» yetkili isteği sayılır.

## 7. DB yedeği + geri dönüş

Yedek (pozitif kimlikten hemen sonra, yayından hemen önce; `PGURL` = §6.3,
`?schema=` kırpılmış — pg_dump o parametreyi tanımaz):

```bash
mkdir -p /root/yedek && T=$(date +%Y%m%d-%H%M) && \
pg_dump "$PGURL" -Fc -f /root/yedek/whatres-$T-oncesi.dump && \
ls -la /root/yedek/ && pg_restore -l /root/yedek/whatres-$T-oncesi.dump | head -5
```

Kod yedeği (dist DAHİL — geri dönüş derlemesiz bundan yapılır):
`tar czf /root/yedek/whatres-kod-$T.tgz -C /opt/whatres apps libs dist scripts package.json`
(`node_modules` hariç; `ecosystem.config.js` ve `.env` dokunulmaz).
`tar tzf /root/yedek/whatres-kod-$T.tgz | grep -c '^dist/apps/api/main.js$'` → 1.
Geri dönüş etiketi: Yayın A için `canli-7a1b436`, Yayın B için `canli-07f2777`
(bu tar + dump).

**Geri dönüş (P2) — derleme YOK, eski `dist/` geri konur** (en hızlı ve en
güvenli yol: sunucuda yeniden derleme yeni bir hata yüzeyi açar):
1. `pm2 stop whatres-worker` (yeniden deneme / yoğunluk mesajı döngüsü dursun).
2. Eski derlemeyi geri koy:
   ```bash
   cd /opt/whatres && mv dist dist.bozuk-$(date +%H%M) && \
   tar xzf /root/yedek/whatres-kod-$T.tgz -C /opt/whatres dist && \
   ls -l --time-style=full-iso dist/apps/api/main.js dist/apps/worker/main.js   # yayın öncesi tarihler
   pm2 restart whatres-api whatres-worker whatres-web      # --update-env YOK (P9)
   ```
3. Kaynağı da geri al (sonraki bir derleme yanlışlıkla yeni kodu üretmesin).
   SIRA ÖNEMLİ (DÜŞÜK-12): ÖNCE paketin EKLEDİĞİ dosyaları sil, SONRA tar'ı aç
   — tar'dan gelen asıl dosya böylece hiç silinmez. Silinecekler
   `/root/yayin-eklenen.txt` (paketle gelir, §8) içindeki yollar,
   **`apps/api/prisma/migrations/` altındakiler HARİÇ** (uygulanmış göçün
   klasörü silinirse `migrate status` bozulur):
   ```bash
   cd /opt/whatres
   grep -v '^apps/api/prisma/migrations/' /root/yayin-eklenen.txt | (cd /opt/whatres && xargs -r rm -v --)
   tar xzf /root/yedek/whatres-kod-$T.tgz -C /opt/whatres apps libs scripts package.json
   ```
4. DB: göçler yalnız sütun / indeks EKLER; eski kod yeni sütunları okumaz,
   DB geri yüklemesi GEREKMEZ — o zaman Prisma istemcisi de yeniden üretilmez
   (yeni istemci eski kodla çalışır). Yine de gerekirse (yalnız sahip kararıyla)
   `pg_restore --clean --if-exists -d "$PGURL" <dump>` — yayından sonra gelen
   siparişleri siler; önce ayrıca yeni bir dump al. **DB geri yüklendiyse
   (ORTA-4):** yeni istemci artık olmayan sütunları seçer — sıra: (i) 3. adım
   (kaynak geri, eski `schema.prisma`), (ii) `cd /opt/whatres && pnpm db:generate; echo "gen=$?"`
   (eski şemayla; `0` olmalı), (iii) ANCAK SONRA `pm2 restart whatres-api whatres-worker whatres-web`.
5. `pm2 list` (üçü online), kilidi kaldır, sonucu yayın kanalına yaz.

## 8. Yayın adımları (paket + sunucuda derleme)

Dağıtım git pull ile DEĞİL, paket + sunucuda derleme ile yapılır.

Değerler (P6):

| | Yayın A | Yayın B |
|---|---|---|
| Dal | `yayin-otorder-bot-1129-a` | `yayin-otorder-bot-1129-b` |
| `TABAN` | `7a1b436` | `07f2777` |
| `UC` | `07f2777` | `a05af18` |
| Bekleyen göç | beşi (§3) | yok |
| Geri dönüş etiketi | `canli-7a1b436` | `canli-07f2777` |

Yerelde paket (bu belge pakete girmez):

```bash
cd <çalışma ağacı>
TABAN=7a1b436; UC=07f2777          # Yayın B: TABAN=07f2777; UC=a05af18
git diff --name-status $TABAN $UC -- . ':!YAYIN-PLANI.md'   # yalnız A / M (silme yok; paket / kilit dosyası değişmedi)
git diff --name-only --diff-filter=AM $TABAN $UC -- . ':!YAYIN-PLANI.md' > /tmp/yayin-dosyalar.txt
git diff --name-only --diff-filter=A  $TABAN $UC -- . ':!YAYIN-PLANI.md' > /tmp/yayin-eklenen.txt
git archive --format=tar.gz -o /tmp/yayin-$UC.tgz $UC $(cat /tmp/yayin-dosyalar.txt)
tar tzf /tmp/yayin-$UC.tgz | grep -v '/$' | wc -l; wc -l < /tmp/yayin-dosyalar.txt   # ikisi aynı (git archive klasör satırları da yazar: grep -v '/$')
shasum -a 256 /tmp/yayin-$UC.tgz
# + §6.4: /tmp/yayin-taban.sha; dördü birlikte /root'a kopyalanır
```

Sunucuya kopyala (SSH anahtarı `~/.ssh/horecas_deploy`). Sunucuda SIRA (P8):
önce göç, sonra generate + derleme, EN SONDA yeniden başlatma.

```bash
cd /opt/whatres
sha256sum /root/yayin-<UC>.tgz              # yereldekiyle aynı
sha256sum -c /root/yayin-taban.sha          # §6.4, hepsi OK
while read f; do [ -e "/opt/whatres/$f" ] && echo "VAR: $f"; done < /root/yayin-eklenen.txt; echo bitti   # §6.4: yalnız «bitti»
tar xzf /root/yayin-<UC>.tgz -C /opt/whatres

# 1) göç — apps/api içinden, DATABASE_URL açıkça (§6.3 / §6.8)
cd /opt/whatres/apps/api
DATABASE_URL="$DATABASE_URL" npx prisma migrate status 2>&1 | grep -v -i 'postgres://\|postgresql://'   # datasource satırı + TAM beklenen liste (§6.8)
DATABASE_URL="$DATABASE_URL" npx prisma migrate deploy;  echo "deploy=$?"
DATABASE_URL="$DATABASE_URL" npx prisma migrate status 2>&1 | grep -v -i 'postgres://\|postgresql://'   # "Database schema is up to date"

# 2) generate + derleme — API + worker + web BİRLİKTE (worker api kaynağını derler)
cd /opt/whatres
pnpm db:generate;                                        echo "gen=$?"
pnpm exec nx run api:build:production --skip-nx-cache;  echo "api=$?"
pnpm exec nx run worker:build --skip-nx-cache;          echo "worker=$?"
pnpm exec nx run web:build:production --skip-nx-cache;  echo "web=$?"
```

Tuzaklar (deploy_gotchas):
- Çıkış kodunu boru ile gizleme: `| tail` KULLANMA ya da `echo $?`'yu borudan
  önce al.
- **Bir derleme adımının (`gen`, `api`, `worker`, `web`) çıkış kodu `0`
  değilse HEMEN §7 adım 2 (dist'i tar'dan geri koy + restart), sonra §7 adım
  3 (ORTA-3).** Sıradaki adıma geçilmez, «eski kod çalışmaya devam eder» diye
  beklenmez: nx esbuild derlemeye başlarken çıktı klasörünü (`dist/apps/...`)
  SİLER — yarım kalan derlemeden sonra ilk restart ya da çökme API / worker'ı
  açamaz; web `dist/apps/web`'den diskten sunulur ve hemen bozulur.
- `deploy` `0` değilse: derleme YAPMA, restart YAPMA (dist henüz değişmedi),
  `migrate status` çıktısını sahibine götür.
- `--skip-nx-cache` şart (Nx eski derlemeyi sessizce yeniden kullanır).
- `schema.prisma` değişti: `pnpm db:generate` yapılmazsa tsc ilgisiz görünen
  «property does not exist» hataları verir.
- Sunucuda `git stash` / `git reset --hard` / `git checkout --` YOK; sunucudaki
  yerel değişiklikler korunur (§6.4 bunları önceden yakalar).
- Derleme çıktısında `TS2393 Duplicate function implementation` ara.
- Angular dist'te Türkçe metin `\u` kaçışlı olabilir: dist'te ham grep ile
  Türkçe metin bulunamaması derlemenin eski olduğu anlamına gelmez.

3) Yeniden başlat ve doğrula — `--update-env` KULLANMA (P9: pm2'nin kayıtlı
ortamı korunur; oturumdaki `DATABASE_URL` / `PGURL` sürece sızmaz):

```bash
pm2 restart whatres-api whatres-worker whatres-web
pm2 list                                    # üçü online, uptime ~0 sn, restart sayacı arttı
pm2 logs whatres-api --lines 50 --nostream  # açılış hatası yok
ls -l --time-style=full-iso dist/apps/api/main.js dist/apps/worker/main.js   # P7: tarihler şimdi
pm2 describe whatres-worker | grep -E 'script path|exec cwd|status'         # P7
```

### Worker'ın gerçekten çalıştığının doğrulanması

- `pm2 list` → `whatres-worker` online; 60 sn sonra yeniden bak: uptime arttı,
  restart sayacı sabit.
- `pm2 logs whatres-worker --lines 100 --nostream` → `Human busy notice error`,
  `POS push retry error`, `column ... does not exist` YOK (sütun eksikse 30 sn
  içinde bu satırlar çıkar).
- Worker derlemesinin yeni olduğu: `grep -c retryPosPushes /opt/whatres/dist/apps/worker/main.js` → ≥ 1,
  `grep -c sendBusyNotices /opt/whatres/dist/apps/worker/main.js` → ≥ 1.
- Döngü canlı mı (ORTA-2): kanıt yalnız WORKER'ın üretebileceği bir etki
  olabilir; başarı satırı yalnız bir şey yapınca yazılır.
  - AÇIK saatte (§5 (a) ya da (b)) test konsolunda yetkili isteği →
    `humanBusyMinutes` (vars. 3) dk sonra worker günlüğünde
    `Human busy notice: 1 sent` (`pm2 logs whatres-worker --lines 200 --nostream | grep 'Human busy notice'`);
    mesaj test konsolu konuşmasına yazılır, gerçek müşteri yok.
  - ya da POS yeniden deneme günlüğü `POS push retry: N sent, …` (yalnız test
    lokasyonlu POS'ta, P3).
  - `humanBusyNoticeAt`'in dolu olması KANIT DEĞİLDİR: kapalı saatte istek
    alınırken API onu hemen yazar (zamanlayıcı kurulmasın diye).

## 9. Duman adımları — YALNIZ panel test konsolunda (Chatbot Test)

Gerçek bir müşteri numarasına mesaj YOK. Ne zaman: §5 (a) açık ama sakin saat
ya da (b) 24 saat açık test kiracısı — kapalı saatte 1–5 «kapalıyız»a düşer
(ORTA-2). Önce:
- Test edilen kiracının `orderNotifyPhones` listesi yalnız sahibin kendi test
  numarasını içermeli ya da boş olmalı (insan isteği, POS hatası, online ödeme
  hatası ve sipariş bildirimleri bu numaralara GERÇEK WhatsApp mesajı olarak
  gider). Değilse ya test kiracısı seçilir ya da bu adımlar sahibin kararıyla
  atlanır.
- **Sipariş yalnız POS'suz bir kiracıda ya da POS ayarı bir TEST lokasyonunu
  gösteren kiracıda tamamlanır (P3).** Kiracının POS'u gerçek restoranın
  POS'uysa adım 4'te ödeme yöntemi SEÇİLMEDEN durulur (sepet test konsolundan
  sıfırlanır): ödeme seçimi siparişi PENDING_CONFIRMATION yapar ve POS'a
  gönderir — gerçek mutfakta fiş basılır.
- **Hayalet sipariş uyarısı:** panelden siparişi REDDETMEK POS'taki siparişi
  İPTAL ETMEZ. POS'a ulaşmış bir test siparişi POS'tan da elle iptal edilir;
  bu yüzden gerçek POS'ta test siparişi hiç açılmaz.

1. **Selam:** «merhaba» → «Merhaba, hoş geldiniz. Bugün ne yemek istersiniz?»
   (Türkçe karakterli). İkinci «merhaba» selamı tekrarlamaz.
2. **Ürün:** menüde seçeneksiz bir ürün → sepet özeti + Onayla / İptal (düğme «İptal»).
3. **Seçimli ürün:** zorunlu seçenekli bir ürün → seçim listesi; seç → özet.
4. **Onay:** Onayla → (ek satış çıkarsa «evet ekle» → «… sepete eklendi!
   Güncel toplam: … TL») → Paket servis / Gel al → ödeme → «nakit» →
   «Siparişiniz alındı! … Sipariş tutarı: … TL …».
5. **POS'a gidiş:** `pm2 logs whatres-api --lines 50 --nostream | grep -i pos` →
   «Sipariş POS'a başarıyla gönderildi» ya da (POS ayarsız) «yapılandırılmamış».
   DB: `select "externalOrderId", "posPushAttempts", "posPushNextAt", "posPushFailedAt" from orders where id='<sipariş>';`
   → externalOrderId dolu, ya da POS yoksa hepsi boş / 0. Panel → Siparişler:
   rozet yok (ulaştıysa).
6. **İptal:** panelden test siparişini reddet (POS'a gittiyse POS'tan da elle
   iptal — yalnız test lokasyonunda olabilir, P3) (sohbetten onay sonrası iptal bu
   yayında YOK — tabandaki gibi). Yeni bir sepette «iptal» → sepet iptali.
7. **İnsan isteği → panel işareti:** test konsolunda «yetkiliyle görüşmek
   istiyorum» → «Talebinizi restoran ekibimize ilettim. Bu arada siparişinizle
   ilgilenmeye devam edebilirim; ne yapmak istersiniz?» (kapalı saatteyse
   «… Şu an kapalıyız; açıldığımızda ekibimiz size dönecek…»). Panelde her
   sayfada «Müşteri yetkili istiyor» bandı + ses (üst çubuktaki zil ile
   aç/kapa), Gelen kutusunda konuşma en üstte «İnsan bekliyor» rozetiyle, açınca
   ses durur; personel yanıt yazınca rozet kalkar. DB:
   `select "humanRequestedAt","humanSeenAt","humanRepliedAt","humanBusyNoticeAt","humanClosedAt" from conversations where id='<test>';`
   Ayrı bir denemede «boşver gerek kalmadı» → istek kapanır (`humanClosedAt` dolu).
8. **Online ödeme hatası (iyzico ayarsız kiracıda):** ödeme adımında online →
   «Online ödeme şu an kullanılamıyor. Kapıda nakit ya da kart ile
   ödeyebilirsiniz.» + online düğmesi olmadan ödeme düğmeleri; iç hata metni
   YOK; personele tek uyarı (yukarıdaki numara koşulu).
9. Test konuşmasını test konsolundan sıfırla (insan isteği alanları da sıfırlanır).

Bitince: kilidi kaldır (`rmdir /root/yayin.kilit`), sonucu yayın kanalına yaz,
devir belgesi.

## 10. Yayın B (POS yükü) — koşul

`7c576f5`, `fdc1168`, `387d21c` (+ B düzeltmeleri, `07f2777..a05af18`)
yalnız AŞAĞIDAKİLERİN HEPSİ tutunca yayınlanır (ORTA-5); biri bile
doğrulanmadıysa DUR:
1. POS (OtOrder) sunucusunun Yayın 1'i (`yayin1-1128`) CANLIDA — sunucu
   tarafında sürüm / dal ile teyit, «yakında» yetmez (seçenek kimliği / adedi
   / fiyatı, `paymentMethod`, `deliveryFee`, `quotedTotal` alanlarını POS'un
   tanıması).
2. KDV notu (a): POS'un `quotedTotal` karşılaştırması KDV hariç tutarla
   yapılıyordu — düzeltilmiş olmalı ya da bu kiracının ürünleri KDV'siz
   tanımlı olmalı (aksi halde her siparişte yanlış «tutar farkı»).
3. `paymentMethod` sözleşmesi POS şemasında YAZILI ve doğrulanmış: `CASH` ve
   `CREDIT_CARD` okunuyor mu; alan HİÇ yokken (online ödenmiş sipariş) POS ne
   yapıyor — «ödenmemiş + kartla tahsil» gibi görünmemeli.
4. `deliveryFee` alanı yokken POS'un 0 yazdığı (kendi varsayılan ücretini
   EKLEMEDİĞİ ya da eklediğinin bilindiği) ve 409'un YALNIZ «aynı
   `externalOrderId` zaten var» anlamına geldiği teyit (bot 409'u başarı sayar).

Aynı adımlar (4 → 9), değerler §8 tablosunda: paket `TABAN=07f2777 UC=a05af18`, dal `yayin-otorder-bot-1129-b`, bekleyen göç YOK (beşi Yayın A'da uygulandı; `migrate status` «up to date» değilse DUR), geri dönüş etiketi `canli-07f2777`. Ek
duman: seçimli ürünlü test siparişinin POS'a giden yükünde `modifiers` dolu,
nakitte `paymentMethod: CASH`, kapıda kartta `CREDIT_CARD`, paket serviste
`deliveryFee` söylenen ücretle aynı (gel-al'da yok); nakit «Siparişiniz
alındı»da ücret varsa «Teslimat ücreti» + «Genel toplam». Online ödenmiş test
siparişinde (yalnız test iyzico'su varsa) yükte `paymentMethod` YOK ve not
«ONLINE ÖDENDİ (… TL[, kurye ücreti dahil değil — yalnız söylenmiş ücret > 0
ise]) — ürün bedelini TAHSİL ETMEYİN» ile BİTER; değer `ONLINE` hiçbir yükte görünmez. Menü eşitlemesi (`externalOptionId` doldurur) Yayın B'den
sonra bir kez çalıştırılmalı; çalışana dek seçenekler adla gider (geri uyumlu).

## 11. Tabandan davranış farkları (müşteri ve personel ne farklı görecek)

Müşteri:
- «yetkili / temsilci / canlı destek / insan / müdürünüzle görüşmek istiyorum»
  artık deterministik tanınır: «Talebinizi restoran ekibimize ilettim…» ve bot
  SUSMAZ, sipariş sürer. Aynı mesajda ürün varsa sipariş de işlenir. Kapalı
  saatte «açıldığımızda ekibimiz size dönecek». Personel N dk (vars. 3) yazmazsa
  müşteriye TEK «Şu an yoğunluk nedeniyle…» mesajı.
- **Değişen taban yolu:** NLU / LLM hatası (needsAgentHandoff) tabanda
  «Sizi bir temsilciye yonlendiriyorum. Lutfen bekleyin...» + AGENT_HANDOFF
  fazı idi (bot o mesajda kimseyi çağırmadan bekletiyordu, sonraki mesajda
  IDLE'a dönüyordu); artık «Kusura bakmayın, bunu işleyemedim. Ne yapmak
  istediğinizi tekrar yazar mısınız?» + IDLE. Tabanda açık insan isteğinin
  deterministik bir yolu yoktu (NLU'ya gidiyordu). AGENT_HANDOFF fazındaki eski
  konuşmalar tabandaki gibi IDLE'a döner; PENDING_AGENT kuralları değişmedi.
- İlk mesaj (KVKK bildirimi giden) tabandaki gibi yutulur: ilk mesajdaki
  insan isteği ikinci mesajda tanınır.
- Akış ve şablon metinleri Türkçe karakterli («Siparişiniz», «İptal», «Ödeme
  yöntemini seçin»…). `nlu/` içinde üretilen metinler (NLU açıklama soruları,
  özel istek notu, konu dışı yönlendirme) ASCII kalır — aynı konuşmada iki yazım
  görülebilir.
- Ek satış kabulünde «Güncel toplam: … TL»; nakit / kapıda kart sonrası
  «Sipariş tutarı: … TL».
- Online ödeme bağlantısı oluşturulamazsa iç hata metni yerine «Online ödeme şu
  an kullanılamıyor…» ve online düğmesi olmadan seçenekler; bu siparişte
  yazılan «kart» kapıda / kasada kart sayılır.
- Sipariş iptal edildi / hazırlanıyor metinlerindeki «destek yazabilirsiniz»
  artık gerçekten insan isteği yoluna bağlı.

Personel / panel:
- Her sayfada «Müşteri yetkili istiyor» bandı + sesli uyarı (yeni uyarı başına 3
  bip, hatırlatma en erken 2 dk'da tek bip), üst çubukta ses aç/kapa düğmesi
  (eski işlevsiz «3» rozetli zil yerine), Gelen kutusunda «İnsan bekliyor»
  rozeti ve bekleyenler en üstte; konuşmada `[insan-istegi]` SYSTEM notu;
  bildirim telefonlarına «MÜŞTERİ YETKİLİ İSTİYOR» WhatsApp bildirimi (30 dk'da
  bir; pencere kapalıysa `order_alert` şablonu).
- POS'a ulaşmayan sipariş: bildirim telefonlarına «POS'A ULAŞMADI #N» (yeniden
  deneniyor) ve gerekirse «SİPARİŞİ ELLE GİRİN #N»; konuşmada `[pos]` SYSTEM
  notu; Siparişler'de «POS'a yeniden deneniyor» / «POS'a ulaşmadı — elle girin»
  rozeti; kabukta sesli bant. Müşteriye hiçbir şey gitmez. POS 409 döndürürse
  sipariş gönderilmiş sayılır (çift sipariş yok).
- Online ödeme bağlantısı hatasında bildirim telefonlarına tek uyarı.
- Personel bildirimindeki yazılı adres uyarısı «DİKKAT: Konum paylaşılmadı…».
- (Yayın B) POS'ta siparişin seçenekleri, ödeme yöntemi ve kurye ücreti görünür.
- (29.11 inceleme, A) POS siparişi kalıcı bir 4xx ile reddederse yeniden
  deneme yok: hemen «SİPARİŞİ ELLE GİRİN #N» («POS siparişi kabul etmedi»).
  İlk gönderim sırasında API yeniden başlarsa sipariş ~2 dk sonra worker'dan
  gider («yarım kalan ilk gönderim tamamlandı» notu). Gönderilirken rozet yok
  (eskiden yalnız hata sonrası vardı, değişmedi). Panel bandı en yeni 20
  siparişi gösterir; her siparişin yanında «Elle girdim» — basınca bant, ses ve
  Siparişler'deki «elle girin» rozeti kalkar, konuşmaya `[pos]` notu.
- (29.11 ikinci inceleme, A) Yetkili isteği: «zili çalmayın beni arayın»,
  «kuryeniz beni arasın» gibi teslimat notları ve «insan gibi pişmiş»,
  «Manager menü», «destek menü» gibi cümleler artık alarm üretmez; adres /
  ödeme adımında yalnız açık istek («yetkiliyle görüşmek istiyorum»)
  sayılır ve aynı mesajdaki adres / ödeme de işlenir (müşteri kısa «Talebinizi
  restoran ekibimize ilettim.» ve adımın cevabını alır). «iptal» siparişi
  iptal eder, açık yetkili isteğini kapatmaz. Bütün şubeler kapalıyken de
  istek personele ulaşır.
- (29.11 inceleme, B) Online ödenmiş siparişin POS notunun sonunda «ONLINE
  ÖDENDİ (… TL) — ürün bedelini TAHSİL ETMEYİN» (teslimatta söylenmiş ücret > 0
  ise «kurye ücreti dahil değil»; ücret hiç söylenmemişse yok). POS'a nakit /
  kapıda kart gitmiş sipariş sonradan online ödenirse bildirim telefonlarına
  tek «Sipariş #N ONLINE ÖDENDİ — POS'ta tahsil etmeyin» (söylenmiş ücret
  varsa «Kurye ücreti (Y TL) online ödemeye dahil değil.» satırıyla).
- (29.11 üçüncü inceleme, A) «Patron burger istiyorum» gibi menü adları,
  «görüşürüz» vedası ve «personel menü istemiyorum» artık yetkili isteğini
  açmaz / kapatmaz; «bir insan lazım», «müdüre bağlar mısınız», «beni arar
  mısınız», «aloo kimse yok mu», «Yanlış adres yazdım, beni arayın» istek
  sayılır. Siparişi onaylama adımında «evet, yetkiliyle görüşmek istiyorum»
  isteği iletir VE siparişi onaylar.

## 12. Yerel doğrulama

- `node scripts/test-api.mjs`: taban 196 → `3ab8dca` 246 → `1ab5959` 276 →
  `-a` ucu (`07f2777`) 282 → `-b` kod ucu (`a05af18`) 302; hepsi yeşil
- `node scripts/test-web.mjs`: 6 / 6 (iki dalda)
- `npx tsc --noEmit -p apps/api/tsconfig.json`, `-p apps/web/tsconfig.app.json`,
  `-p apps/worker/tsconfig.json`: iki dalın ucunda temiz (her dalda `prisma
  generate` sonrası); `ngc -p apps/web/tsconfig.app.json --noEmit`: hata yok.
  Üçüncü inceleme turu: tsc üçü de iki uçta temiz (`07f2777`, `a05af18`); bu
  çalışma ağacının Prisma istemcisi B şemasıyla üretilmiş (A kodu B sütunlarını
  okumaz, üst küme); web değişmediği için ngc koşulmadı
- `nx run api:build:production`, `web:build:production`, `worker:build`
  (`--skip-nx-cache`): eski dal ucunda başarılı (içerik = `-b` ucu eksi ikinci
  inceleme düzeltmeleri); `-a` / `-b` uçlarında derleme koşulmadı, tsc + ngc
- Mutasyon: birinci inceleme 1–9 ve ikinci inceleme A1 (3 ayrı), A2, A3, A8,
  A9 (2 ayrı), A10, A11; üçüncü inceleme ORTA-1, DÜŞÜK-6 (4 ayrı), 7, 8 (2
  ayrı), 9, 10, 11 (2 ayrı) — düzeltme geri alınınca kendi testi kırmızı
- `git diff 7a1b436 07f2777 -- apps/api/src/services/nlu/`: yalnız
  `flow-text-signals.ts` (insan isteği bölümü: isHumanRequest,
  isExplicitHumanRequest, humanRequestRemainder, isHumanRequestWithdrawn);
  başka `nlu/` dosyasında 0 fark. `apps/api/src/services/ai/` ve
  `whatsapp.service.ts`: 0 fark.
