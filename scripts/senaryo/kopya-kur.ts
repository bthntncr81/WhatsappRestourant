/**
 * KOPYA ORTAM KURULUMU — High Five menüsünün YALNIZ menü kopyasını yerel
 * sınama veritabanına iki kiracı olarak yükler:
 *   hf-kopya         şube açık (normal senaryolar)
 *   hf-kopya-kapali  şube kapalı (çalışma saati dışı senaryoları)
 *
 * Girdi: salt okuma dışa aktarım JSON'u (menü, şube konumu, teslim kuralı).
 * Müşteri / sohbet / sipariş, POS / ödeme / WhatsApp anahtarı, personel
 * telefonu bu dosyada YOKTUR ve kiracıya yazılmaz (posApiUrl, iyzico*,
 * whatsappConfig boş kalır → POS'a / ödemeye / Meta'ya hiçbir şey gidemez).
 *
 * Güvenlik kapısı: DATABASE_URL yalnız 127.0.0.1 / localhost olabilir.
 *
 * Kullanım: node scripts/senaryo/calistir.mjs kopya-kur <menu.json>
 */
import fs from 'node:fs';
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

const url = process.env.DATABASE_URL || '';
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) {
  console.error('DUR: DATABASE_URL yerel değil — kopya kurulumu yalnız yerel sınama veritabanına yazar.');
  process.exit(2);
}

type Row = Record<string, any>;
interface Export {
  tenant: Row;
  version: Row;
  items: Row[];
  groups: Row[];
  options: Row[];
  itemGroups: Row[];
  synonyms: Row[] | null;
  stores: Row[] | null;
  deliveryRules: Row[] | null;
}

async function seedTenant(d: Export, tenantId: string, name: string, storeOpen: boolean): Promise<void> {
  // Yeniden kurulum: kiracıyı (ve cascade ile her şeyini) sil
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  const p = (id: string) => `${tenantId}--${id}`; // kiracıya özgü kimlik (iki kopya çakışmasın)
  const versionId = p(d.version.id);

  await prisma.tenant.create({
    data: {
      id: tenantId,
      name,
      slug: tenantId,
      workingHours: d.tenant.workingHours ?? undefined,
      pickupDiscountPercent: d.tenant.pickupDiscountPercent ?? null,
      isBusy: false,
      onboardingStep: 6,
    },
  });
  await prisma.menuVersion.create({
    data: { id: versionId, tenantId, version: d.version.version, publishedAt: new Date(d.version.publishedAt) },
  });
  await prisma.menuItem.createMany({
    data: d.items.map((i) => ({
      id: p(i.id),
      tenantId,
      versionId,
      name: i.name,
      description: i.description,
      basePrice: i.basePrice,
      category: i.category,
      isActive: i.isActive,
      isReadyFood: i.isReadyFood,
      sortOrder: i.sortOrder,
      discountType: i.discountType,
      discountValue: i.discountValue,
      discountStartAt: i.discountStartAt ? new Date(i.discountStartAt) : null,
      discountEndAt: i.discountEndAt ? new Date(i.discountEndAt) : null,
    })),
  });
  await prisma.menuOptionGroup.createMany({
    data: d.groups.map((g) => ({
      id: p(g.id),
      tenantId,
      versionId,
      name: g.name,
      type: g.type,
      required: g.required,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      sortOrder: g.sortOrder,
    })),
  });
  await prisma.menuOption.createMany({
    data: d.options.map((o) => ({
      id: p(o.id),
      tenantId,
      versionId,
      groupId: p(o.groupId),
      name: o.name,
      priceDelta: o.priceDelta,
      isDefault: o.isDefault,
      isActive: o.isActive,
      sortOrder: o.sortOrder,
    })),
  });
  await prisma.menuItemOptionGroup.createMany({
    data: d.itemGroups.map((x) => ({ itemId: p(x.itemId), groupId: p(x.groupId), sortOrder: x.sortOrder })),
  });
  if (d.synonyms?.length) {
    await prisma.menuSynonym.createMany({
      data: d.synonyms.map((s) => ({
        id: p(s.id),
        tenantId,
        versionId,
        phrase: s.phrase,
        mapsToItemId: s.mapsToItemId ? p(s.mapsToItemId) : null,
        mapsToOptionId: s.mapsToOptionId ? p(s.mapsToOptionId) : null,
        weight: s.weight,
      })),
    });
  }
  for (const s of d.stores ?? []) {
    await prisma.store.create({
      data: { id: p(s.id), tenantId, name: s.name, address: s.address, lat: s.lat, lng: s.lng, isActive: s.isActive, isOpen: storeOpen },
    });
  }
  for (const r of d.deliveryRules ?? []) {
    await prisma.deliveryRule.create({
      data: {
        id: p(r.id),
        tenantId,
        storeId: p(r.storeId),
        radiusKm: r.radiusKm,
        minBasket: r.minBasket,
        deliveryFee: r.deliveryFee,
        isActive: r.isActive,
      },
    });
  }
  await prisma.tenant.update({ where: { id: tenantId }, data: { activeMenuVersionId: versionId } });
  console.log(`${tenantId}: ${d.items.length} ürün, ${d.groups.length} grup, ${d.options.length} seçenek, şube ${storeOpen ? 'açık' : 'KAPALI'}`);
}

async function main(): Promise<void> {
  await yerelKapi();
  const file = process.argv[2];
  if (!file) throw new Error('menü JSON yolu gerekli');
  const d = JSON.parse(fs.readFileSync(file, 'utf8')) as Export;
  await seedTenant(d, 'hf-kopya', 'High Five (KOPYA - sınama)', true);
  await seedTenant(d, 'hf-kopya-kapali', 'High Five (KOPYA - kapalı saat)', false);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
