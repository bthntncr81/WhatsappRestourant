# Yayın planı — yayin-otorder-bot-1129 (OtOrder AI botu)

Bu dal YEREL bir yayın dalıdır: push yok. Canlıya çıkış ancak sahibin kendi
sohbetinde vereceği onayla, yayın kanalı duyurusu ve sunucu kilidiyle yapılır
(bkz. «Yayın öncesi zorunlu adımlar»).

- Canlı taban: `7a1b436` (canlı sunucunun kaynağı olarak bilinen uç)
- Hedef: OtOrder AI sunucusu `91.241.50.211`, dizin `/opt/whatres`
- İki parça (29.11 bağımsız inceleme düzeltmeleriyle, bkz. §1b):
  - **Yayın A** (bot + panel + worker): dal **`yayin-otorder-bot-1129-a`**,
    `7a1b436..382b65b` — 5 commit (`7a1b436..3ab8dca`) + 5 inceleme düzeltmesi
    (`3ab8dca..382b65b`, bu daldaki A düzeltmelerinin cherry-pick'i)
  - **Yayın B** (POS yükü): `382b65b` → `c53b054` (bu dal, içerik farkı) —
    3 commit (b42337c, 5c58ddb, adc9dd6) + 5 inceleme düzeltmesi, **yalnız POS
    (OtOrder) sunucusunun Yayın 1'i canlıya çıktıktan sonra**
- Neden iki dal: inceleme düzeltmeleri bu dalda B commit'lerinin ÜSTÜNE yazıldı.
  A düzeltmeleri B'ye dayanmaz; `3ab8dca` üstüne çakışmasız cherry-pick edildi
  ve orada ayrıca test edildi (§12). Bu dalın geçmişi yeniden yazılmadı.
  `git diff 382b65b c53b054` yalnız A / M (silme yok) ve yalnız B içeriğidir.

## 1. Taşınanlar (madde → commit)

| Madde | Commit | Kaynak (geliştirme dalı) |
|---|---|---|
| 3. Müşteri yetkili istiyor (personel bildirimi, bot susmaz, panel sesli uyarı, tek yoğunluk mesajı, kapalı saatte «açılışta dönülecek») | `133b5c4` | 1f3faba (yalnız insan isteği), 3679c22, 5cd8662, 40a3b43, c388280 (yalnız insan devri), 5d55989'un insan isteği parçaları |
| 4. Müşteriye giden sabit metinler düzgün Türkçe + eski ASCII yazımı tanıyan geçmiş işaretleri | `dc65ff7` | b139deb, 34aca4e |
| 5. Ek satışta «Güncel toplam», «Siparişiniz alındı»da «Sipariş tutarı» | `21e95b2` | dc29fe8 |
| 2. POS'a ulaşmayan sipariş: kalıcı yeniden deneme (1/5/15 dk, worker, 409 = başarı), personel bildirimi, SYSTEM notu, panel rozeti, kabuk bandı, `GET /orders/pos-alerts`, ses kuralı | `a496281` | 711b5f8, 49119bc, 5c5f074 |
| 1. Müşteriye sızan iç hata metni (online ödeme bağlantısı oluşturulamazsa) | `3ab8dca` | 9bf809a |
| 6a. Seçimler POS'a gider (Yayın B) | `b42337c` | 54416de |
| 6b. Ödeme yöntemi POS'a gider (Yayın B) | `5c58ddb` | 354fa26 |
| 6c. Söylenen kurye ücreti siparişe yazılır ve POS'a gider (Yayın B) | `adc9dd6` | 0aa15dd (yalnız 3 `recordToldDeliveryFee` çağrısı + yardımcı) |

## 1b. Bağımsız inceleme düzeltmeleri (29.11)

| Bulgu | Yayın | Bu dalda | A dalında (`-a`) |
|---|---|---|---|
| 1 KRİTİK — online ödenmiş sipariş POS'a `ONLINE` gidiyordu (OtOrder: ödenmemiş + PENDING). Artık `paymentMethod` hiç gönderilmez; notun SONUNA «ONLINE ÖDENDİ (<tutar> TL) — ürün bedelini TAHSİL ETMEYİN». CASH / CREDIT_CARD aynen | B | `fc0bf62` | — |
| 2 YÜKSEK — POS'a nakit / kapıda kart gitmiş sipariş sonradan online ödenirse personele tek «Sipariş #N ONLINE ÖDENDİ — POS'ta tahsil etmeyin» | B | `168b2bd` | — |
| 3 ORTA — kalıcı 4xx (408 / 409 / 429 hariç) yeniden denenmez: hemen failed + «elle girin» | A | `a626638` | `21edecb` |
| 4 ORTA — ilk gönderim kalıcı: `setPendingConfirmation` durumla aynı yazımda `posPushNextAt` = şimdi + 2 dk kiralama | A | `94f24cf` | `f33eea0` |
| 5 ORTA — `listPosFailures` en yeni 20 (desc) | A | `c23189e` | `7965b7c` |
| 6 ORTA — worker POS turu ayrı döngü + kendi «çalışıyor» bayrağı (`singleFlight`); her sipariş kendi `new Date()` | A | `cacc50c` | `8a2c86e` |
| 7a ORTA — nakit / kapıda kart «Siparişiniz alındı»da ücret varsa «Teslimat ücreti» + «Genel toplam» (`order.deliveryFee` B'de gelir) | B | `c53b054` | — |
| 7b ORTA — online ödenmiş teslimatta not «… (X TL, kurye ücreti dahil değil) …»; `deliveryFee` POS'a gitmeye devam | B | `0e8d55e` | — |
| 8 DÜŞÜK — yazılı adreste ücret kuralı yoksa `order.deliveryFee` = null (konumdan kalan ücret POS'a gitmez) | B | `876629a` | — |
| 9 DÜŞÜK — panel POS bandında «Elle girdim» → `posPushAcknowledgedAt`, `POST /orders/:id/pos-ack` (OWNER / ADMIN / AGENT, kiracı süzgeçli), göç 5 | A | `ced1148` | `382b65b` |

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

## 3. Göçler (yalnız ekleyici, sıra)

1. `20261128000000_human_request_tracking` — Yayın A
2. `20261128010000_menu_option_external_id` — Yayın B
3. `20261128020000_pos_push_retry` — Yayın A
4. `20261129000000_order_delivery_fee` — Yayın B
5. `20261129010000_pos_push_ack` — Yayın A (inceleme bulgusu 9:
   `orders."posPushAcknowledgedAt" TIMESTAMP(3)`, null olabilir)

Hepsi `ADD COLUMN` (null olabilir ya da varsayılanlı) ve `CREATE INDEX`; veri
değiştirmez, silmez. 1–4 numaralı göç dosyaları geliştirme dalındakilerle
aynıdır; 5 numara bu dalda yazıldı (geliştirme dalında YOK). `schema.prisma`
dal ucunda geliştirme dalı ucundaki (0aa15dd) şemadan yalnız
`posPushAcknowledgedAt` satırıyla ayrılır.

**Sıra notu:** Yayın A ile Yayın B ayrı yapılırsa 2 ve 4 numaralı göçler, 3 ve 5
numaradan SONRA uygulanmış olur (adları daha eski). `prisma migrate deploy` uygulanmamış
göçleri ada göre sırayla uygular; yine de Yayın B'den önce ve sonra
`npx prisma migrate status` çıktısı okunur. Status bir «sıra / drift» uyarısı
verirse DUR: göçler bağımsızdır (farklı tablolar / sütunlar), sahibin onayıyla
karar verilir. Bunu önlemenin diğer yolu: beş göçün beşi de Yayın A'da
uygulanır (fazladan iki sütun boş kalır, Yayın A kodu onları okumaz) — karar
sahibin.

## 4. Yayın öncesi zorunlu adımlar

1. Ajan merkezinde yayın kanalına duyuru: ne (Yayın A ya da B), hedef
   (91.241.50.211 /opt/whatres), dal ve sha (`yayin-otorder-bot-1129-a` @
   `382b65b` ya da `yayin-otorder-bot-1129` @ `c53b054`), geri
   dönüş etiketi (aşağıda).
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

## 6. Pozitif kimlik (yanlış kap / yanlış DB'ye dokunmamak için)

Hepsi tutmadan yedek de alınmaz, yayın da yapılmaz:

1. Sunucu: `hostname`, `hostname -I` içinde `91.241.50.211`; `ls /opt/whatres/apps/api/prisma/schema.prisma` var.
2. Doğru süreçler: `pm2 list` — `whatres-api`, `whatres-worker`, `whatres-web`
   (adlar farklıysa not al ve onlarla sür); `pm2 describe whatres-api` → `cwd`
   `/opt/whatres`, betik `dist/apps/api/main.js`.
3. Doğru kaynak: sunucudaki dosyalar canlı tabanla (7a1b436) aynı mı? Yerelde
   `git show 7a1b436:<yol> | shasum -a 256`, sunucuda `sha256sum /opt/whatres/<yol>`;
   en az şu dosyalar: `apps/api/src/services/conversation-flow.service.ts`,
   `apps/api/src/services/nlu/flow-text-signals.ts`,
   `apps/api/src/services/pos-integration.service.ts`,
   `apps/api/src/services/message-templates.ts`, `apps/api/prisma/schema.prisma`,
   `apps/worker/src/main.ts`, `apps/web/src/app/layout/shell/shell.component.ts`.
   Fark varsa DUR: sunucuda tabanda olmayan değişiklik var, paket onu ezer.
4. Doğru DB: `.env`'deki `DATABASE_URL` (değeri ekrana / sohbete YAZMA) ile
   `psql "$DATABASE_URL" -c 'select current_database(), inet_server_port(), now();'`
   → beklenen veritabanı adı ve port.
5. Bilinen kiracı: `select id, slug, name from tenants order by "createdAt";` —
   sahibin bildiği OtOrder kiracısı listede.
6. Son sipariş zamanı: `select max("createdAt") from orders;` → paneldeki son
   siparişle aynı.
7. Göç durumu: `select migration_name, finished_at from _prisma_migrations order by finished_at desc limit 3;`
   → son göç `20260710000000_ai_training_sample` (tabanın son göçü); yeni beş
   göçten hiçbiri uygulanmamış.

## 7. DB yedeği + geri dönüş

Yedek (pozitif kimlikten hemen sonra, yayından hemen önce):

```bash
mkdir -p /root/yedek && \
pg_dump "$DATABASE_URL" -Fc -f /root/yedek/whatres-$(date +%Y%m%d-%H%M)-oncesi.dump && \
ls -la /root/yedek/ && pg_restore -l /root/yedek/whatres-*-oncesi.dump | head -5
```

Kod yedeği: `tar czf /root/yedek/whatres-kod-$(date +%Y%m%d-%H%M).tgz -C /opt/whatres apps libs dist scripts package.json`
(`node_modules` hariç; `ecosystem.config.js` ve `.env` dokunulmaz, ayrı yedeklenebilir).
Geri dönüş etiketi: `canli-7a1b436` (bu tar + dump).

Geri dönüş (yayın bozuk çıkarsa):
1. `pm2 stop whatres-worker` (yeniden deneme / yoğunluk mesajı döngüsü dursun)
2. Kod tarını geri aç, `pnpm db:generate`, API + worker + web derle (aşağıdaki
   komutlar), `pm2 restart whatres-api whatres-worker whatres-web`.
3. DB: göçler yalnız sütun / indeks EKLER; eski kod yeni sütunları okumaz, bu
   yüzden çoğu durumda DB geri yüklemesi GEREKMEZ. Yine de gerekirse (sahip
   kararıyla) `pg_restore --clean --if-exists -d "$DATABASE_URL" <dump>` —
   bu, yayından sonra gelen siparişleri siler; önce ayrıca yeni bir dump al.
4. Kilidi kaldır, sonucu yayın kanalına yaz.

## 8. Yayın adımları (paket + sunucuda derleme)

Dağıtım git pull ile DEĞİL, paket + sunucuda derleme ile yapılır.

Yerelde paket (Yayın A için `TABAN=7a1b436 UC=382b65b` — `yayin-otorder-bot-1129-a`
dalının ucu; Yayın B için `TABAN=382b65b UC=c53b054`). Bu belge pakete girmez
(`':!YAYIN-PLANI.md'`):

```bash
cd <yayin-otorder-bot-1129 çalışma ağacı>
TABAN=7a1b436; UC=382b65b
git diff --name-status $TABAN $UC -- . ':!YAYIN-PLANI.md'   # yalnız A / M olmalı (silme yok; paket / kilit dosyası değişmedi)
git diff --name-only --diff-filter=AM $TABAN $UC -- . ':!YAYIN-PLANI.md' > /tmp/yayin-dosyalar.txt
git archive --format=tar.gz -o /tmp/yayin-$UC.tgz $UC $(cat /tmp/yayin-dosyalar.txt)
tar tzf /tmp/yayin-$UC.tgz | wc -l          # dosya sayısı listeyle aynı
shasum -a 256 /tmp/yayin-$UC.tgz
```

Sunucuya kopyala (SSH anahtarı `~/.ssh/horecas_deploy`), sunucuda:

```bash
cd /opt/whatres
sha256sum /root/yayin-<UC>.tgz              # yereldekiyle aynı
tar xzf /root/yayin-<UC>.tgz -C /opt/whatres
npx prisma migrate status --schema apps/api/prisma/schema.prisma
pnpm db:generate
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
npx prisma migrate status --schema apps/api/prisma/schema.prisma   # "up to date"

# API + worker + web BİRLİKTE (worker yeni servisleri api kaynağından alır)
pnpm exec nx run api:build:production --skip-nx-cache;  echo "api=$?"
pnpm exec nx run worker:build --skip-nx-cache;          echo "worker=$?"
pnpm exec nx run web:build:production --skip-nx-cache;  echo "web=$?"
```

Tuzaklar (deploy_gotchas):
- Çıkış kodunu boru ile gizleme: `| tail` KULLANMA ya da `echo $?`'yu borudan
  önce al. Üçü de `0` değilse `pm2 restart` YAPMA.
- `--skip-nx-cache` şart (Nx eski derlemeyi sessizce yeniden kullanır).
- `schema.prisma` değişti: `pnpm db:generate` yapılmazsa tsc ilgisiz görünen
  «property does not exist» hataları verir.
- Sunucuda `git stash` / `git reset --hard` / `git checkout --` YOK; sunucudaki
  yerel değişiklikler korunur (pozitif kimlik 3. adım bunları önceden yakalar).
- Derleme çıktısında `TS2393 Duplicate function implementation` ara.
- Angular dist'te Türkçe metin `\u` kaçışlı olabilir: dist'te ham grep ile
  Türkçe metin bulunamaması derlemenin eski olduğu anlamına gelmez.

Yeniden başlat ve doğrula:

```bash
pm2 restart whatres-api whatres-worker whatres-web --update-env
pm2 list                                    # üçü online, uptime ~0 sn, restart sayacı arttı
pm2 logs whatres-api --lines 50 --nostream  # açılış hatası yok
```

### Worker'ın gerçekten çalıştığının doğrulanması

- `pm2 list` → `whatres-worker` online; 60 sn sonra yeniden bak: uptime arttı,
  restart sayacı sabit.
- `pm2 logs whatres-worker --lines 100 --nostream` → `Human busy notice error`,
  `POS push retry error`, `column ... does not exist` YOK (sütun eksikse 30 sn
  içinde bu satırlar çıkar).
- Worker derlemesinin yeni olduğu: `grep -c retryPosPushes /opt/whatres/dist/apps/worker/main.js` → ≥ 1,
  `grep -c sendBusyNotices /opt/whatres/dist/apps/worker/main.js` → ≥ 1.
- Döngü canlı mı: başarı satırı yalnız bir şey yapınca yazılır. Kanıt için
  duman testindeki insan isteğinden `humanBusyMinutes` (vars. 3) dk sonra:
  `select "humanBusyNoticeAt" from conversations where id = '<test konuşması>';`
  → dolu ve worker günlüğünde `Human busy notice: 1 sent` (mesaj test konsolu
  konuşmasına yazılır; gerçek müşteri yok).

## 9. Duman adımları — YALNIZ panel test konsolunda (Chatbot Test)

Gerçek bir müşteri numarasına mesaj YOK. Önce:
- Test edilen kiracının `orderNotifyPhones` listesi yalnız sahibin kendi test
  numarasını içermeli ya da boş olmalı (insan isteği, POS hatası, online ödeme
  hatası ve sipariş bildirimleri bu numaralara GERÇEK WhatsApp mesajı olarak
  gider). Değilse ya test kiracısı seçilir ya da bu adımlar sahibin kararıyla
  atlanır.
- POS adımı yalnız kiracının POS ayarı bir test lokasyonunu gösteriyorsa;
  değilse «POS'a gidiş» adımı günlük satırıyla doğrulanır, gerçek POS'a sipariş
  açılmaz.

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
6. **İptal:** panelden test siparişini reddet (sohbetten onay sonrası iptal bu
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

`b42337c`, `5c58ddb`, `adc9dd6` **yalnız POS (OtOrder) sunucusunun Yayın 1'i
canlıya çıktıktan sonra** yayınlanır (seçenek kimliği / adedi / fiyatı,
`paymentMethod`, `deliveryFee`, `quotedTotal` alanlarını POS'un tanıması).
Aynı adımlar (4 → 9), paket `TABAN=382b65b UC=c53b054`, göçler 2 ve 4. Ek
duman: seçimli ürünlü test siparişinin POS'a giden yükünde `modifiers` dolu,
nakitte `paymentMethod: CASH`, kapıda kartta `CREDIT_CARD`, paket serviste
`deliveryFee` söylenen ücretle aynı (gel-al'da yok); nakit «Siparişiniz
alındı»da ücret varsa «Teslimat ücreti» + «Genel toplam». Online ödenmiş test
siparişinde (yalnız test iyzico'su varsa) yükte `paymentMethod` YOK ve not
«ONLINE ÖDENDİ (… TL[, kurye ücreti dahil değil]) — ürün bedelini TAHSİL
ETMEYİN» ile BİTER; değer `ONLINE` hiçbir yükte görünmez. Menü eşitlemesi (`externalOptionId` doldurur) Yayın B'den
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
- (29.11 inceleme, B) Online ödenmiş siparişin POS notunun sonunda «ONLINE
  ÖDENDİ (… TL) — ürün bedelini TAHSİL ETMEYİN» (teslimatta ücret varsa «kurye
  ücreti dahil değil»). POS'a nakit / kapıda kart gitmiş sipariş sonradan online
  ödenirse bildirim telefonlarına tek «Sipariş #N ONLINE ÖDENDİ — POS'ta tahsil
  etmeyin».

## 12. Yerel doğrulama (bu dal)

- `node scripts/test-api.mjs`: taban 196 → `3ab8dca` 246 → A dalı ucu
  (`382b65b`) 264; bu dal: `adc9dd6` 256 → ucu (`c53b054`) 283; hepsi yeşil
- `node scripts/test-web.mjs`: 6 / 6 (iki dalda)
- `npx tsc --noEmit -p apps/api/tsconfig.json`, `-p apps/web/tsconfig.app.json`,
  `-p apps/worker/tsconfig.json`: temiz (iki dalda; her dalda `prisma generate`
  sonrası); `ngc -p apps/web/tsconfig.app.json --noEmit`: hata yok (iki dalda)
- İnceleme düzeltmelerinde mutasyon: her düzeltme geri alınınca kendi testi
  kırmızı, geri konunca yeşil (1, 2, 3, 4, 5, 6, 7a, 7b, 8, 9)
- `nx run api:build:production`, `web:build:production`, `worker:build` (`--skip-nx-cache`): başarılı — bu dalın ucunda (`c53b054`); A dalında yalnız tsc + ngc
- `git diff 7a1b436 -- apps/api/src/services/nlu/`: yalnız
  `flow-text-signals.ts`'e 62 satır EKLEME (isHumanRequest,
  isHumanRequestWithdrawn, yardımcı düzenli ifadeler); silinen satır 0; başka
  `nlu/` dosyasında 0 fark. `apps/api/src/services/ai/` ve `whatsapp.service.ts`: 0 fark.
