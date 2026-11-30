#!/usr/bin/env node
/**
 * Kopya ortam komutları — YALNIZ yerel sınama yığınında çalışır.
 *
 *   node scripts/senaryo/calistir.mjs kopya-kur <menu.json>
 *   node scripts/senaryo/calistir.mjs kos <tr.json,en.json> [--id OT-TR-001,...] [--limit N] [--paralel 4] [--cikti dizin] [--onbellek dizin]
 *
 * Yalıtım (canlıdan ayrı):
 *  - Alt süreç TEMİZ bir ortamla başlar (process.env aktarılmaz): yalnız yerel
 *    DATABASE_URL / REDIS, sahte JWT / şifreleme anahtarı, NLU_PROVIDER=anthropic.
 *  - OPENAI_*, WHATSAPP_*, IYZICO_*, POS anahtarı YOK. Kiracıda posApiUrl /
 *    WhatsApp yapılandırması yok; sohbetler "chatbot-*" alıcısıyla açılır
 *    (whatsapp-provider gerçek Meta çağrısını atlar).
 *  - ANTHROPIC_API_KEY sahibin gösterdiği dosyadan (HAIKU_ANAHTAR_DOSYASI,
 *    varsayılan ~/Desktop/horecas/.env) okunur; değer ekrana / dosyaya yazılmaz.
 *  - cwd geçici dizin: dotenv hiçbir .env'i yükleyemez.
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [cmd, ...argv] = process.argv.slice(2);
// --onbellek <dizin>: model yanıt önbelleği, YALNIZ döngü koşularında (son ölçüm önbelleksiz).
const ob = argv.indexOf('--onbellek');
const onbellek = ob >= 0 ? path.resolve(argv[ob + 1] || '') : null;
const args = ob >= 0 ? argv.filter((_, i) => i !== ob && i !== ob + 1) : argv;
const entries = { 'kopya-kur': 'scripts/senaryo/kopya-kur.ts', kos: 'scripts/senaryo/kosucu.ts', aday: 'scripts/senaryo/aday.ts' };
if (!entries[cmd]) {
  console.error('Kullanım: calistir.mjs kopya-kur <menu.json> | kos <senaryo.json[,..]> [secenekler]');
  process.exit(1);
}

const DB = process.env.KOPYA_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:55432/hfkopya?schema=public';
const REDIS_PORT = process.env.KOPYA_REDIS_PORT || '56379';
if (!/@(127\.0\.0\.1|localhost):/.test(DB)) {
  console.error('DUR: KOPYA_DATABASE_URL yerel değil.');
  process.exit(2);
}

function anthropicKey() {
  // Çağıranın ortamında verilmişse (dosyaya yazılmadan) onu kullan.
  if (process.env.HAIKU_ANTHROPIC_API_KEY) return process.env.HAIKU_ANTHROPIC_API_KEY.trim();
  const file = process.env.HAIKU_ANAHTAR_DOSYASI || path.join(homedir(), 'Desktop/horecas/.env');
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*ANTHROPIC_API_KEY\s*=\s*(.*)\s*$/);
    if (m) return m[1].replace(/^['"]|['"]$/g, '').trim() || null;
  }
  return null;
}

const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_PATH: path.join(root, 'node_modules'),
  NODE_ENV: 'test',
  LOG_LEVEL: process.env.LOG_LEVEL || 'warn',
  DATABASE_URL: DB,
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT,
  JWT_SECRET: 'yerel-sinama-jwt-gizli-degil-0123456789abcdef',
  ENCRYPTION_KEY: '0'.repeat(64),
  NLU_PROVIDER: 'anthropic',
  NLU_ANTHROPIC_MODEL: process.env.NLU_ANTHROPIC_MODEL || 'claude-haiku-5-5',
  // Koşu başına güvenlik tavanı (USD); merkezdeki bütçeden ayrı, son kalkan.
  NLU_ANTHROPIC_DAILY_USD: process.env.NLU_ANTHROPIC_DAILY_USD || '25',
  AI_ROUTER_ENABLED: process.env.AI_ROUTER_ENABLED || 'true',
  // Cart-grounding check (cart-grounding.ts): on only when the caller sets NLU_DAYANAK=1
  NLU_DAYANAK: process.env.NLU_DAYANAK || '',
};
if (onbellek) {
  env.NLU_YANIT_ONBELLEGI_DIZIN = onbellek;
  console.error(`ÖNBELLEK AÇIK: ${onbellek} — bu koşu SON ÖLÇÜM sayılmaz`);
}
if (cmd === 'kos' || cmd === 'aday') {
  const key = anthropicKey();
  if (!key) {
    console.error('DUR: Anthropic anahtarı bulunamadı (HAIKU_ANAHTAR_DOSYASI).');
    process.exit(2);
  }
  env.ANTHROPIC_API_KEY = key;
}

const tmp = mkdtempSync(path.join(tmpdir(), 'otorder-senaryo-'));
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
  // A number ("--tavan-usd 0.75") is a value, never a path (30.11: a decimal cap
// became an absolute path → NaN → the run had NO cap).
const resolved = args.map((a) =>
  a.startsWith('--') || !/[/.]/.test(a) || /^\d+(\.\d+)?$/.test(a) ? a : a.split(',').map((p) => path.resolve(p)).join(','),
);
  const r = spawnSync(process.execPath, [outfile, ...resolved], { env, cwd: tmp, stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
