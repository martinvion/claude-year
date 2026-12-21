// martuno.xyz/claude-year: the home of Claude Wrapped, and where a card goes when its owner asks for a share link.
// A card is two JPEGs (a wide one for link previews, the 4:5 one for the page) and three short texts.
// Nothing else is received, nothing is listed, and a card expires on its own.

const BASE = '/claude-year'; // everything lives under this path; the rest of the domain is left free

const DAYS = 120;
const TTL = 60 * 60 * 24 * DAYS;
const SHAPE = { wide: { w: 1600, h: 900, max: 450_000 }, post: { w: 1080, h: 1350, max: 550_000 } };
const REPO = 'https://github.com/martinvion/claude-year';
const COMMAND = 'npx claude-year';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-max-age': '86400' };
const SAFE = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
const html = (body, status = 200, extra = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...SAFE, ...extra } });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no 0/o/1/l: these get read aloud and typed
function randomId(n) {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Width and height of a JPEG, read from its frame header. null if it is not one.
function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xd0 && m <= 0xd9) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [(b[i + 7] << 8) | b[i + 8], (b[i + 5] << 8) | b[i + 6]];
    i += 2 + len;
  }
  return null;
}

async function create(req, env, origin) {
  if (env.UPLOADS) {
    const { success } = await env.UPLOADS.limit({ key: req.headers.get('cf-connecting-ip') || 'local' });
    if (!success) return json({ error: 'Too many cards from this address. Try again in a minute.' }, 429);
  }
  if (Number(req.headers.get('content-length') || 0) > 1_100_000) return json({ error: 'That is too large for a card.' }, 413);
  let form;
  try { form = await req.formData(); } catch { return json({ error: 'A card is expected.' }, 400); }
  const images = {};
  for (const [name, shape] of Object.entries(SHAPE)) {
    const file = form.get(name);
    if (!file || typeof file === 'string') return json({ error: 'A card is expected.' }, 400);
    if (file.size > shape.max) return json({ error: 'That is too large for a card.' }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const size = jpegSize(bytes);
    if (!size || size[0] !== shape.w || size[1] !== shape.h) return json({ error: 'That is not a Claude Wrapped card.' }, 400);
    images[name] = bytes;
  }
  const meta = { title: clean(form.get('title'), 40), line: clean(form.get('line'), 120), who: clean(form.get('who'), 32), year: clean(form.get('year'), 4).replace(/\D/g, '') };
  const id = randomId(8), token = randomId(24);
  meta.del = await sha256(token);
  try {
    await Promise.all([
      env.CARDS.put(`${id}:wide`, images.wide, { expirationTtl: TTL, metadata: meta }),
      env.CARDS.put(`${id}:post`, images.post, { expirationTtl: TTL }),
    ]);
  } catch { return json({ error: 'The share service is full for today.' }, 503); }
  return json({ url: `${origin}${BASE}/${id}`, remove: `${origin}${BASE}/${id}/delete?t=${token}`, days: DAYS }, 201);
}

const RAYS = 'repeating-conic-gradient(from 4deg,rgba(255,255,255,.46) 0 5deg,transparent 5deg 19deg),repeating-conic-gradient(from 0deg,rgba(255,255,255,.3) 0 9deg,transparent 9deg 31deg)';
const FADE = 'radial-gradient(closest-side,transparent 5%,#000 30%,rgba(0,0,0,.5) 60%,transparent 100%)';
const STYLE = `*{box-sizing:border-box;margin:0}
html{background:#a5daf8;color:#0b0b0d;font:17px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
body{min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:26px 22px;overflow-x:hidden;background:radial-gradient(120% 90% at 50% 30%,#f6fcff 0%,#d0ecfc 36%,#a5daf8 74%,#8dcdf4 100%) fixed}
body::before{content:"";position:fixed;left:50%;top:34%;width:240vmax;height:240vmax;margin:-120vmax 0 0 -120vmax;border-radius:50%;pointer-events:none;background:${RAYS};-webkit-mask-image:${FADE};mask-image:${FADE};filter:blur(6px)}
body>*{position:relative}
a{color:inherit}
header{width:100%;max-width:1040px;display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:19px;letter-spacing:-.02em}
header a{font-weight:600;font-size:15px;color:rgba(11,11,13,.62);text-decoration:none}
header a:first-child{font-weight:800;font-size:19px;color:#0b0b0d}
h1{font-size:clamp(40px,6.4vw,76px);line-height:.98;letter-spacing:-.05em;font-weight:900;text-wrap:balance}
.lead{margin-top:20px;font-size:20px;line-height:1.4;font-weight:500;color:rgba(11,11,13,.66);max-width:30em;text-wrap:pretty}
.cmd{display:inline-flex;align-items:center;margin-top:30px;padding:8px 8px 8px 24px;border-radius:999px;background:#0b0b0d;color:#fff}
.cmd code{font:700 18px/1 ui-monospace,"SF Mono",Menlo,monospace;white-space:nowrap}
.cmd code i{font-style:normal;color:rgba(255,255,255,.55);margin-right:12px}
.cmd button{font:800 15px/1 inherit;font-family:inherit;color:#0b0b0d;background:#fff;border:0;border-radius:999px;padding:13px 18px;margin-left:18px;cursor:pointer;transition:transform 160ms cubic-bezier(.23,1,.32,1)}
.cmd button:active{transform:scale(.97)}
.cmd button:focus-visible,form button:focus-visible{outline:3px solid #FF5A2B;outline-offset:2px}
.note{margin-top:16px;font-size:14px;color:rgba(11,11,13,.6);max-width:36em}
.home,.one{width:100%;max-width:1040px;margin:auto 0;padding:40px 0}
.hero,.one{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,410px);gap:60px;align-items:center}
.one{grid-template-columns:minmax(0,430px) minmax(0,1fr)}
.shot{width:100%;height:auto;display:block;border-radius:26px;box-shadow:0 0 0 8px #fff,0 34px 70px rgba(24,74,120,.36)}
figure figcaption{margin-top:18px;font-size:13px;color:rgba(11,11,13,.6);text-align:center}
.how{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-top:64px}
.how div{background:#fff;border-radius:28px;padding:24px 24px 26px;box-shadow:0 14px 34px rgba(24,74,120,.14)}
.how b{display:block;font-weight:800;font-size:18px;letter-spacing:-.02em;margin-bottom:6px}
.how p{font-size:15px;line-height:1.45;color:rgba(11,11,13,.66)}
footer{margin-top:28px;font-size:13px;color:rgba(11,11,13,.6);text-align:center}
form button{font:800 16px/1 inherit;font-family:inherit;color:#fff;background:#0b0b0d;border:0;border-radius:999px;padding:16px 24px;margin-top:24px;cursor:pointer}
@media (max-width:820px){.hero,.one{grid-template-columns:minmax(0,1fr);gap:34px}.how{grid-template-columns:minmax(0,1fr);margin-top:44px}figure{max-width:420px;margin:0 auto}}`;

const COPY = `<div class="cmd"><code><i>$</i>${COMMAND}</code><button type="button" onclick="navigator.clipboard.writeText('${COMMAND}').then(()=>{this.textContent='Copied';setTimeout(()=>{this.textContent='Copy'},1600)})">Copy</button></div>`;
const HEAD = `<header><a href="${BASE}">Claude Wrapped</a><a href="${REPO}">GitHub</a></header>`;
const FOOT = `<footer>Unofficial. Not made or endorsed by Anthropic. <a href="${REPO}">Source on GitHub</a></footer>`;

function shell({ title, description, image, url, body, index }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">${index ? '' : '<meta name="robots" content="noindex">'}
<meta property="og:type" content="website"><meta property="og:site_name" content="Claude Wrapped"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(image)}"><meta property="og:image:width" content="1600"><meta property="og:image:height" content="900">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(description)}"><meta name="twitter:image" content="${esc(image)}">
<link rel="icon" href="${BASE}/icon.svg" type="image/svg+xml"><link rel="icon" href="${BASE}/icon-32.png" sizes="32x32" type="image/png"><link rel="apple-touch-icon" href="${BASE}/apple-touch-icon.png">
<style>${STYLE}</style></head><body>${HEAD}${body}${FOOT}</body></html>`;
}

function home(origin) {
  return shell({
    index: true, url: `${origin}${BASE}`, image: `${origin}${BASE}/og.jpg`,
    title: 'Claude Wrapped: your year with Claude Code',
    description: 'One command plays your year with Claude Code back and ends on a card to share: tokens, commits made with Claude, agent hours, a score. Computed on your computer. Unofficial.',
    body: `<main class="home"><div class="hero"><section>
<h1>Your year with Claude Code, wrapped.</h1>
<p class="lead">One command plays your year back: your tokens, the commits you made with Claude, the hours your agents worked, your score. It ends on a card you can share.</p>
${COPY}
<p class="note">Needs Node 18 or later and Chrome, Edge or Brave.</p>
</section><figure><img class="shot" src="${BASE}/card.jpg" width="1080" height="1350" alt="A sample Claude Wrapped card: the year in four objects, a large token count, the profile and a line of four figures"><figcaption>A sample card, made-up numbers.</figcaption></figure></div>
<div class="how">
<div><b>Computed on your computer</b><p>It reads your Claude Code logs and the git history of your repositories. Nothing is sent anywhere while it runs.</p></div>
<div><b>The year, honestly</b><p>Claude Code only keeps a month of logs. The rest of the year is estimated from your commits, and the command tells you what was measured.</p></div>
<div><b>Shared with a link</b><p>Share on a network and the card image is stored here for ${DAYS} days, with a link to remove it. Save the image instead and nothing is uploaded.</p></div>
</div></main>`,
  });
}

function cardPage(origin, id, meta) {
  const year = meta.year || '2026';
  const who = meta.who ? `${meta.who} · ` : '';
  const title = `${who}Claude Wrapped ${year}${meta.title ? `: ${meta.title}` : ''}`;
  return shell({
    url: `${origin}${BASE}/${id}`, image: `${origin}${BASE}/${id}/card.jpg`, title,
    description: meta.line || 'A year with Claude Code, on one card.',
    body: `<main class="one"><figure><img class="shot" src="${BASE}/${id}/post.jpg" width="1080" height="1350" alt="${esc(title)}"></figure>
<section><h1>${meta.who ? `${esc(meta.who)}’s ${esc(year)} with Claude Code` : `A year with Claude Code`}</h1>
${meta.line ? `<p class="lead">${esc(meta.line)}</p>` : ''}
${COPY}
<p class="note">Get yours with one command. It runs on your computer and reads your own Claude Code logs.</p></section></main>`,
  });
}

const gone = () => html(shell({ url: '', image: '', title: 'Claude Wrapped', description: 'This card is not here.', body: `<main class="home"><h1>This card is not here.</h1><p class="lead">It was removed, or its ${DAYS} days are over.</p>${COPY}</main>` }), 404);

async function image(env, key) {
  const body = await env.CARDS.get(key, { type: 'stream' });
  if (!body) return new Response('Not found', { status: 404 });
  return new Response(body, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } });
}

async function remove(req, env, origin, id, url) {
  const { value, metadata } = await env.CARDS.getWithMetadata(`${id}:wide`, { type: 'stream' });
  if (value) value.cancel();
  if (!metadata) return gone();
  const page = (heading, lead, form = '') => html(shell({ url: '', image: '', title: 'Remove a Claude Wrapped card', description: '', body: `<main class="home"><h1>${heading}</h1><p class="lead">${lead}</p>${form}</main>` }));
  if (req.method === 'GET') {
    const t = url.searchParams.get('t') || '';
    return page('Remove this card?', 'Its page and its image stop working right away. This cannot be undone.', `<form method="post" action="${BASE}/${id}/delete"><input type="hidden" name="t" value="${esc(t)}"><button type="submit">Remove the card</button></form>`);
  }
  const form = await req.formData().catch(() => null);
  const token = form ? String(form.get('t') || '') : '';
  if (!token || (await sha256(token)) !== metadata.del) return html(shell({ url: '', image: '', title: 'Claude Wrapped', description: '', body: '<main class="home"><h1>That link cannot remove this card.</h1><p class="lead">Use the removal link you were given when the card was shared.</p></main>' }), 403);
  await Promise.all([env.CARDS.delete(`${id}:wide`), env.CARDS.delete(`${id}:post`)]);
  return page('The card is removed.', 'Its link no longer shows anything.');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      if (path === '/') return Response.redirect(`${url.origin}${BASE}`, 302); // nothing else lives on the domain yet
      if (path !== BASE && !path.startsWith(`${BASE}/`)) return gone();
      const sub = path.slice(BASE.length) || '/';
      if (sub === '/api/cards') return req.method === 'POST' ? await create(req, env, url.origin) : json({ error: 'POST a card here.' }, 405);
      if (sub === '/' && req.method === 'GET') return html(home(url.origin), 200, { 'cache-control': 'public, max-age=600' });
      const m = sub.match(/^\/([a-z2-9]{8})(?:\/(card\.jpg|post\.jpg|delete))?$/);
      if (m) {
        const [, id, part] = m;
        if (part === 'delete' && (req.method === 'GET' || req.method === 'POST')) return await remove(req, env, url.origin, id, url);
        if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
        if (part === 'card.jpg') return await image(env, `${id}:wide`);
        if (part === 'post.jpg') return await image(env, `${id}:post`);
        const { value, metadata } = await env.CARDS.getWithMetadata(`${id}:wide`, { type: 'stream' });
        if (value) value.cancel();
        return metadata ? html(cardPage(url.origin, id, metadata), 200, { 'cache-control': 'public, max-age=300' }) : gone();
      }
      return gone();
    } catch {
      return json({ error: 'Something went wrong.' }, 500);
    }
  },
};
