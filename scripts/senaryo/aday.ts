/**
 * Teşhis: bir metin için menü adaylarını ve (isteğe bağlı) Haiku çıkarımını yazar.
 * Kullanım: node scripts/senaryo/calistir.mjs aday "<metin>" [--cikar] [--kiraci hf-kopya]
 */
import prisma from '../../apps/api/src/db/prisma';
import redis from '../../apps/api/src/db/redis';
import { menuCandidateService } from '../../apps/api/src/services/nlu/menu-candidate.service';
import { llmExtractorService } from '../../apps/api/src/services/nlu/llm-extractor.service';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  await redis.connect().catch(() => undefined);
  const text = process.argv[2];
  const tenant = arg('kiraci') || 'hf-kopya';
  const c = await menuCandidateService.findCandidates(tenant, text);
  console.log(`ADAYLAR (${c.length}) «${text}»`);
  for (const x of c.slice(0, 15)) console.log(`  ${x.score.toFixed(2)}  ${x.name}  [${x.category}]  eş:${x.synonymsMatched.join(',')}`);
  if (process.argv.includes('--cikar')) {
    const groups = await menuCandidateService.getOptionGroupsForItems(tenant, c.map((x) => x.menuItemId));
    const r = await llmExtractorService.extractOrder(text, c, groups, [], arg('sepet'));
    const ad = (id: string) => c.find((x) => x.menuItemId === id)?.name ?? id;
    console.log('CIKARIM', JSON.stringify({ ...r, items: r.items.map((i) => ({ ...i, menuItemId: ad(i.menuItemId) })) }, null, 1));
  }
  await prisma.$disconnect();
  redis.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
