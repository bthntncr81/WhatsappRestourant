/** Yoğunluk mesajı zamanlayıcısını bir kez çalıştırır (worker döngüsünün aynısı). Yalnız yerel kopya DB. */
import prisma from '../../apps/api/src/db/prisma';
import { humanHandoffService } from '../../apps/api/src/services/human-handoff.service';

async function main() {
  const db = await prisma.$queryRawUnsafe<Array<{ d: string }>>('select current_database() as d');
  if (db[0]?.d !== 'hfkopya') throw new Error('DUR: hfkopya değil');
  const n = await humanHandoffService.sendBusyNotices();
  console.log(`Yoğunluk mesajı gönderilen: ${n}`);
  await prisma.$disconnect();
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
