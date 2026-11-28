#!/usr/bin/env node
/**
 * POS'a giden yükün kanıtı — YALNIZ yerel kopya DB, ağ YOK, yazma YOK.
 *
 *   node scripts/senaryo/pos-yuk-kanit.mjs [adet=3]
 *
 * Gerçek pushOrder kodu, kopyadaki seçimli siparişlerle çalışır. fetch yakalanır (hiçbir yere
 * istek gitmez), POS ayarı ve externalItemId bellekte taklit edilir, order.update yutulur.
 * Müşteri adı / telefonu / adresi basılmaz.
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DB = process.env.KOPYA_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:55432/hfkopya?schema=public';
if (!/@(127\.0\.0\.1|localhost):/.test(DB)) {
  console.error('DUR: KOPYA_DATABASE_URL yerel değil.');
  process.exit(2);
}
const tmp = mkdtempSync(path.join(tmpdir(), 'otorder-pos-'));
const real = path.join(root, 'apps/api/src/db/prisma.ts');
const sarma = path.join(tmp, 'prisma-sarma.ts');
writeFileSync(
  sarma,
  `import real from ${JSON.stringify(real)};
const over: any = {
  tenant: { findUnique: async () => ({ posApiUrl: 'http://pos.invalid', posApiKey: 'yok' }) },
  menuItem: { findFirst: async (a: any) => { const m = await (real as any).menuItem.findFirst(a); return m ? { ...m, externalItemId: 'pos-' + m.id.slice(-6) } : m; },
              findMany: async (a: any) => (await (real as any).menuItem.findMany(a)).map((m: any) => ({ ...m, externalItemId: 'pos-' + m.id.slice(-6) })) },
  order: { findFirst: (a: any) => (real as any).order.findFirst(a), update: async () => ({}) },
};
export const gercek = real;
export default new Proxy(real as any, { get: (t, k) => (k in over ? over[k as string] : t[k]) });
`,
);
const giris = path.join(tmp, 'giris.ts');
writeFileSync(
  giris,
  `import { gercek } from ${JSON.stringify(sarma)};
import { posIntegrationService } from ${JSON.stringify(path.join(root, 'apps/api/src/services/pos-integration.service.ts'))};
(async () => {
  const n = Number(process.argv[2] || 3);
  const yuk: any[] = [];
  (globalThis as any).fetch = async (_u: string, o: any) => { yuk.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ orderId: 'x', orderNumber: 1 }) }; };
  const orders = await (gercek as any).order.findMany({ where: { tenantId: 'hf-kopya', status: 'PENDING_CONFIRMATION' }, orderBy: { createdAt: 'desc' }, take: 400, include: { items: true } });
  const secimli = orders.filter((o: any) => o.items.some((i: any) => Array.isArray(i.optionsJson) && i.optionsJson.length));
  const ucretli = secimli.filter((o: any) => o.items.some((i: any) => (i.optionsJson || []).some?.((x: any) => Number(x.priceDelta) > 0)));
  for (const o of [...ucretli.slice(0, 1), ...secimli.filter((x: any) => !ucretli.includes(x)).slice(0, n - 1)]) {
    yuk.length = 0;
    await posIntegrationService.pushOrder('hf-kopya', o.id);
    const p = yuk[0] || {};
    for (const k of ['customerName', 'customerPhone', 'customerAddress']) delete p[k];
    console.log('--- BOT KAYDI  toplam=' + Number(o.totalPrice));
    for (const i of o.items) console.log('   ', i.qty + 'x', i.menuItemName, Number(i.unitPrice), JSON.stringify((i.optionsJson || []).map((x: any) => x.optionName + (Number(x.priceDelta) ? ' +' + x.priceDelta : ''))), i.notes || '');
    console.log('--- POS YUKU  ' + JSON.stringify(p, null, 1));
  }
  process.exit(0);
})();
`,
);
try {
  const outfile = path.join(tmp, 'kanit.cjs');
  await build({
    entryPoints: [giris], bundle: true, platform: 'node', format: 'cjs', outfile, packages: 'external', absWorkingDir: root, logLevel: 'warning',
    alias: { '@whatres/config': path.join(root, 'libs/config/src/index.ts'), '@whatres/shared': path.join(root, 'libs/shared/src/index.ts') },
    plugins: [{ name: 'sarma', setup(b) { b.onResolve({ filter: /db\/prisma$/ }, (a) => (a.importer.endsWith('pos-integration.service.ts') ? { path: sarma } : undefined)); } }],
  });
  const r = spawnSync(process.execPath, [outfile, process.argv[2] || '3'], {
    cwd: root, stdio: 'inherit',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_PATH: path.join(root, 'node_modules'), NODE_ENV: 'development', LOG_LEVEL: 'fatal', DATABASE_URL: DB,
      REDIS_HOST: '127.0.0.1', REDIS_PORT: process.env.KOPYA_REDIS_PORT || '56379', JWT_SECRET: 'yerel-sinama-jwt-gizli-degil-0123456789abcdef', ENCRYPTION_KEY: '0'.repeat(64) },
  });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
