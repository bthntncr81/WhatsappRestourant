/** hf-kopya kiracısına panel sınama kullanıcısı (OWNER). Yalnız yerel kopya DB (panel-kopya.mjs denetler). */
import bcrypt from 'bcrypt';
import { writeFileSync } from 'node:fs';
import prisma from '../../apps/api/src/db/prisma';

async function main() {
  const db = await prisma.$queryRawUnsafe<Array<{ d: string }>>('select current_database() as d');
  if (db[0]?.d !== 'hfkopya') throw new Error('DUR: hfkopya değil');
  const email = 'panel-sinama@hf-kopya.test';
  const sifre = process.env.SINAMA_SIFRE!;
  const passwordHash = await bcrypt.hash(sifre, 10);
  const user = await prisma.user.upsert({
    where: { email },
    update: { passwordHash },
    create: { email, passwordHash, name: 'Panel Sınama' },
  });
  const m = await prisma.membership.findFirst({ where: { userId: user.id, tenantId: 'hf-kopya' } });
  if (!m) await prisma.membership.create({ data: { userId: user.id, tenantId: 'hf-kopya', role: 'OWNER' } });
  await prisma.tenant.update({ where: { id: 'hf-kopya' }, data: { humanBusyMinutes: 1 } });
  writeFileSync(process.env.SINAMA_DOSYA!, `YEREL kopya panel (localhost:4200), kiracı hf-kopya\nE-posta: ${email}\nŞifre: ${sifre}\n`, { mode: 0o600 });
  console.log('Sınama kullanıcısı hazır; bilgiler panel-sinama.txt dosyasında (600). humanBusyMinutes=1 (sınama için).');
  await prisma.$disconnect();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
