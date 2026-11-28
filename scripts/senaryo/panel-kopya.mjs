#!/usr/bin/env node
/**
 * Panel sınaması — YALNIZ yerel kopya ortam (docker otorder-haiku-pg / -redis).
 *
 *   node scripts/senaryo/panel-kopya.mjs sema       # şemayı yerel kopya DB'ye uygular (db push)
 *   node scripts/senaryo/panel-kopya.mjs kullanici  # hf-kopya'ya sınama kullanıcısı; bilgiler
 *                                                    # ~/.horecas-calisma/otorder-haiku-1128/panel-sinama.txt (600)
 *   node scripts/senaryo/panel-kopya.mjs api        # API'yi kopya DB ile 3000'de çalıştırır
 *   node scripts/senaryo/panel-kopya.mjs mesgul     # yoğunluk mesajı zamanlayıcısını bir kez çalıştırır
 *
 * Gerçek WhatsApp yok: kopya kiracıda WhatsApp ayarı yok, test konsolu (chatbot-*) gönderimi taklit eder.
 * LLM anahtarı verilmez (insan isteği yolu deterministik). DB yerel değilse DURUR.
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DB = process.env.KOPYA_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:55432/hfkopya?schema=public';
if (!/@(127\.0\.0\.1|localhost):/.test(DB)) {
  console.error('DUR: KOPYA_DATABASE_URL yerel değil.');
  process.exit(2);
}
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_PATH: path.join(root, 'node_modules'),
  NODE_ENV: 'development',
  LOG_LEVEL: 'info',
  PORT: '3000',
  DATABASE_URL: DB,
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: process.env.KOPYA_REDIS_PORT || '56379',
  JWT_SECRET: 'yerel-sinama-jwt-gizli-degil-0123456789abcdef',
  ENCRYPTION_KEY: '0'.repeat(64),
  CORS_ORIGIN: 'http://localhost:4200',
};
const cmd = process.argv[2];

if (cmd === 'sema') {
  const r = spawnSync('npx', ['prisma', 'db', 'push', '--schema', 'apps/api/prisma/schema.prisma', '--url', DB], {
    cwd: root,
    env: { ...env },
    stdio: 'inherit',
  });
  process.exit(r.status ?? 1);
}

const entries = {
  api: 'apps/api/src/main.ts',
  kullanici: 'scripts/senaryo/panel-kopya-kullanici.ts',
  mesgul: 'scripts/senaryo/panel-kopya-mesgul.ts',
};
if (!entries[cmd]) {
  console.error('Kullanım: panel-kopya.mjs sema | kullanici | api | mesgul');
  process.exit(1);
}
const extra = {};
if (cmd === 'kullanici') {
  extra.SINAMA_SIFRE = randomBytes(9).toString('base64url');
  extra.SINAMA_DOSYA = path.join(homedir(), '.horecas-calisma/otorder-haiku-1128/panel-sinama.txt');
}
const tmp = mkdtempSync(path.join(tmpdir(), 'otorder-panel-'));
try {
  const outfile = path.join(tmp, `${cmd}.cjs`);
  await build({
    entryPoints: [path.join(root, entries[cmd])],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    packages: 'external',
    absWorkingDir: root,
    logLevel: 'warning',
    alias: {
      '@whatres/config': path.join(root, 'libs/config/src/index.ts'),
      '@whatres/shared': path.join(root, 'libs/shared/src/index.ts'),
    },
  });
  const r = spawnSync(process.execPath, [outfile], { env: { ...env, ...extra }, cwd: root, stdio: 'inherit' });
  if (cmd === 'kullanici' && r.status === 0) chmodSync(extra.SINAMA_DOSYA, 0o600);
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
void writeFileSync;
