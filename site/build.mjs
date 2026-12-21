// Builds the page the site serves at /claude-year/play from the one the command uses: same file, fonts inlined,
// no numbers in it (they arrive in the address, after "#"). Also writes its headers: the page may run its own
// script and nothing else. Runs before every `wrangler dev` and `wrangler deploy`.
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), assets = path.join(here, '..', 'skills', 'claude-wrapped', 'assets');
const face = (family, file, weight) => `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${fs.readFileSync(path.join(assets, 'fonts', file)).toString('base64')}) format("woff2");font-weight:${weight};font-style:normal;font-display:block}`;
const fonts = [face('Inter', 'inter-var.woff2', '100 900'), face('JetBrains Mono', 'jetbrains-mono-var.woff2', '100 800')].join('\n');
const html = fs.readFileSync(path.join(assets, 'card.html'), 'utf8').replace('/*__FONTS__*/', () => fonts).replace('"__DATA__"', () => 'null');
fs.writeFileSync(path.join(here, 'public', 'claude-year', 'play.html'), html);
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
fs.writeFileSync(path.join(here, 'public', '_headers'), `/claude-year/play*
  Content-Security-Policy: default-src 'none'; script-src ${scripts.join(' ')}; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Cache-Control: public, max-age=300
`);
console.log(`play.html: ${Math.round(html.length / 1024)} KB, ${scripts.length} script`);
