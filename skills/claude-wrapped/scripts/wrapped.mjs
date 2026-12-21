#!/usr/bin/env node
// Claude Wrapped: reads your local Claude Code logs, computes your stats, and makes a page that plays your year
// (a short animation) and ends on a share card. Your logs and your numbers stay on this computer: the page is
// served by the site, and the numbers reach it in the part of the address after "#", which is never sent anywhere
// (--local opens a file instead). The one thing sent is an empty ping per run, so runs can be counted (--no-ping
// turns it off). No dependency. Node 18+.
//
//   node wrapped.mjs stats  [--year 2026 | --days 30 | --since 2026-01-01] [--out stats.json]
//                           [--repos DIR] [--no-git] [--config-dir DIR[,DIR2]]
//   node wrapped.mjs render --stats stats.json [--layout rank|tokens] [--format post|story|wide] [--name Martin]
//                           [--card card.json] [--handle @you] [--line 'one sentence'] [--title 'The Conductor'] [--out DIR] [--open]
//   node wrapped.mjs        (stats, then render, in one go)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(HERE, '..');
const FORMATS = { post: [1080, 1350], story: [1080, 1920], wide: [1600, 900] }; // shapes of the card, in CSS pixels (images are twice that)
const COMMAND = 'npx claude-year'; // printed on every card: it is how the next person gets theirs. Must match "name" in package.json
const SITE = process.env.CLAUDE_YEAR_SITE ?? 'https://martuno.xyz/claude-year'; // where a card goes when its owner asks for a share link ("" turns links off)
// The six ranks, from the score. The page has the same list.
const RANKS = [['Prompt Rookie', 0], ['Vibe Coder', 35], ['Prompt Master', 50], ['Agent Wrangler', 65], ['AI Native', 80], ['Final Boss', 92]];
const rankOf = (score) => { const level = RANKS.reduce((k, r, i) => (score >= r[1] ? i : k), 0); return { level, name: RANKS[level][0], of: `${level + 1} of ${RANKS.length}` }; };
const IDLE_MS = (Number(process.env.CW_IDLE_MIN) || 5) * 60 * 1000; // you came back within 5 minutes: same stretch of work
const WORK_GAP_MS = (Number(process.env.CW_WORK_MIN) || 15) * 60 * 1000; // an agent can be silent this long (a build, a long answer) and still be working

// ───────────────────────────── progress ─────────────────────────────
// One line that says what is being done, rewritten in place. Only the one-command run turns it on, and only on a
// terminal. Reading the logs keeps the process busy, so that step moves with each file read; steps that wait on
// something else (the browser drawing the card) spin on a timer.
let progress = null;
function makeProgress() {
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let frame = 0, last = 0, label = '';
  const draw = (text) => process.stdout.write(`\r\x1b[2K  ${frames[frame++ % frames.length]} ${text}`);
  return {
    step(name, done, total) {
      const now = Date.now();
      if (name === label && now - last < 60 && done !== total) return;
      label = name; last = now;
      const share = total ? Math.min(1, done / total) : 0;
      draw(total ? `${name}  \x1b[2m${'█'.repeat(Math.round(share * 18)).padEnd(18, '░')}  ${Math.round(share * 100)}%\x1b[0m` : name);
    },
    spin(name) { draw(name); const timer = setInterval(() => draw(name), 80); return () => clearInterval(timer); },
    clear() { process.stdout.write('\r\x1b[2K'); },
  };
}

// ───────────────────────────── arguments ─────────────────────────────

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

function resolveWindow(args) {
  const now = Date.now();
  if (args.days) {
    const days = Math.max(1, Number(args.days) || 30);
    return { from: startOfDay(now - (days - 1) * 864e5), to: now, label: `last ${days} days` };
  }
  if (args.since) {
    const from = new Date(`${args.since}T00:00:00`).getTime();
    if (!Number.isFinite(from)) throw new Error(`--since wants a date like 2026-01-31, got "${args.since}"`);
    return { from, to: now, label: `since ${args.since}` };
  }
  const year = Number(args.year) || new Date(now).getFullYear();
  const from = new Date(year, 0, 1).getTime();
  const end = new Date(year + 1, 0, 1).getTime() - 1;
  return { from, to: Math.min(now, end), year, label: String(year) };
}

// ───────────────────────────── retail prices ─────────────────────────────
// Dollars per million tokens on the Claude API: [input, output, cache read]. A cache write costs
// 1.25x input (5 minutes) or 2x input (1 hour). Checked against the cost Claude Code logs itself.

const PRICES = [
  [/fable-5-2|mythos-5-2/, [8, 40, 0.2]],
  [/fable|mythos/, [10, 50, 1]],
  [/opus-5-5/, [4, 20, 0.2]],
  [/opus-4-1|opus-4-0|opus-4-2025|opus-4$|3-opus/, [15, 75, 1.5]],
  [/opus/, [5, 25, 0.5]],
  [/sonnet-5-5/, [2, 10, 0.1]],
  [/sonnet-5/, [2, 10, 0.2]],
  [/sonnet/, [3, 15, 0.3]],
  [/haiku-5-5/, [0.1, 0.5, 0.01]],
  [/3-5-haiku|haiku-3-5/, [0.8, 4, 0.08]],
  [/3-haiku|haiku-3/, [0.25, 1.25, 0.03]],
  [/haiku/, [1, 5, 0.1]],
];
const priceCache = new Map();
function priceFor(model) {
  let p = priceCache.get(model);
  if (!p) {
    const hit = PRICES.find(([re]) => re.test(model));
    p = hit ? hit[1] : [5, 25, 0.5];
    priceCache.set(model, p);
  }
  return p;
}

function modelLabel(id) {
  let m = id.replace(/^(us|eu|apac|global)\./, '').replace(/^anthropic\./, '').replace(/^claude-/, '').replace(/-\d{8}.*$/, '').replace(/\[.*\]$/, '');
  let fam, ver;
  let r = m.match(/^([a-z]+)-(\d+)(?:-(\d+))?/);
  if (r) { fam = r[1]; ver = r[3] ? `${r[2]}.${r[3]}` : r[2]; }
  else if ((r = m.match(/^(\d+)(?:-(\d+))?-([a-z]+)/))) { fam = r[3]; ver = r[2] ? `${r[1]}.${r[2]}` : r[1]; }
  else return id;
  return `${fam[0].toUpperCase()}${fam.slice(1)} ${ver}`;
}

// ───────────────────────────── reading the logs ─────────────────────────────

function configDirs(args) {
  if (args['config-dir']) return String(args['config-dir']).split(',').map((d) => path.resolve(d.trim().replace(/^~(?=$|\/)/, os.homedir()))).filter((d) => fs.existsSync(d));
  const dirs = [];
  if (process.env.CLAUDE_CONFIG_DIR) dirs.push(...process.env.CLAUDE_CONFIG_DIR.split(',').map((s) => s.trim()).filter(Boolean));
  dirs.push(path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.config', 'claude'));
  return [...new Set(dirs)].filter((d) => fs.existsSync(d));
}

function listTranscripts(root, sinceMs) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'tool-results' && e.name !== 'memory') walk(p); }
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try { if (fs.statSync(p).mtimeMs >= sinceMs) out.push(p); } catch { /* unreadable: skip */ }
      }
    }
  };
  walk(root);
  return out;
}

const TYPE_PREFIX = Buffer.from('{"type":"');
// Calls onLine(buffer) for each line worth parsing. Lines that start with {"type":" are bookkeeping
// records, and tool results are most of the bytes: both are skipped without being decoded.
function scanFile(file, onLine) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 22);
  let parts = null, partsLen = 0, skipping = false;
  const skippable = (head) => {
    if (head.length >= 9 && head.subarray(0, 9).equals(TYPE_PREFIX)) return true;
    const s = head.latin1Slice(0, Math.min(head.length, 420));
    return s.includes('"type":"user"') && (s.includes('"content":[{"tool_use_id"') || s.includes('"content":[{"type":"tool_result"'));
  };
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      const chunk = buf.subarray(0, n);
      let start = 0;
      while (start < n) {
        const nl = chunk.indexOf(10, start);
        if (skipping) {
          if (nl === -1) break;
          skipping = false; start = nl + 1; continue;
        }
        const end = nl === -1 ? n : nl;
        const seg = chunk.subarray(start, end);
        if (nl === -1) {
          const head = parts ? parts[0] : seg;
          if (head.length >= 420 && skippable(head)) { skipping = true; parts = null; partsLen = 0; }
          else { (parts ||= []).push(Buffer.from(seg)); partsLen += seg.length; }
          break;
        }
        let line = seg;
        if (parts) { parts.push(seg); line = Buffer.concat(parts, partsLen + seg.length); parts = null; partsLen = 0; }
        if (line.length > 2 && !skippable(line)) { try { onLine(line); } catch { /* a line in a shape we do not know: skip it */ } }
        start = nl + 1;
      }
    }
    if (parts && !skipping) { const line = Buffer.concat(parts, partsLen); if (!skippable(line)) { try { onLine(line); } catch { /* skip */ } } }
  } finally { fs.closeSync(fd); }
}

// ───────────────────────────── git ─────────────────────────────
// Commits you authored that carry a "Co-Authored-By: Claude" line. Git history is not deleted after
// 30 days and travels with the repository, so this is what lets the card cover a whole year.
// Read: the repositories you opened with Claude Code, their neighbours in the same folder, and --repos.
function gitActivity(win, paths, reposDir) {
  const run = (cwd, a) => { const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', timeout: 30000, maxBuffer: 64 << 20 }); return r.status === 0 ? r.stdout.trim() : null; };
  const emails = new Set();
  const g = spawnSync('git', ['config', '--global', 'user.email'], { encoding: 'utf8' });
  if (g.error) return null; // git is not installed
  if (g.status === 0 && g.stdout.trim()) emails.add(g.stdout.trim().toLowerCase());
  const candidates = new Set(paths);
  // a folder that already holds two projects opened with Claude Code is where this person keeps repositories: look at its other folders too
  const parents = new Map();
  for (const p of paths) if (p && fs.existsSync(p)) { const par = path.dirname(p); parents.set(par, (parents.get(par) || 0) + 1); }
  for (const [par, n] of parents) {
    if (n < 2 || par === path.parse(par).root || candidates.size > 400) continue;
    try { for (const e of fs.readdirSync(par, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.')) candidates.add(path.join(par, e.name)); } catch { /* unreadable: skip */ }
  }
  if (reposDir) {
    const base = path.resolve(reposDir.replace(/^~(?=$|\/)/, os.homedir()));
    try { for (const e of fs.readdirSync(base, { withFileTypes: true })) if (e.isDirectory()) candidates.add(path.join(base, e.name)); } catch { /* unreadable: skip */ }
  }
  const repos = new Map(); // shared .git folder -> one working path (worktrees of a repo count once)
  let looked = 0;
  for (const p of candidates) {
    if (progress) progress.step('Finding your repositories', ++looked, candidates.size);
    if (!p || !fs.existsSync(p)) continue;
    const c = run(p, ['rev-parse', '--git-common-dir']);
    if (!c) continue;
    const common = path.resolve(p, c);
    if (repos.has(common)) continue;
    repos.set(common, p);
    const e = run(p, ['config', 'user.email']);
    if (e) emails.add(e.toLowerCase());
  }
  if (!repos.size || !emails.size) return null;
  const since = new Date(win.from).toISOString(), until = new Date(win.to).toISOString();
  const seen = new Set(), times = [];
  let used = 0;
  let read = 0;
  for (const p of repos.values()) {
    if (progress) progress.step('Reading your commits made with Claude', ++read, repos.size);
    const out = run(p, ['log', '--all', '-i', '--grep=Co-Authored-By: Claude', `--since=${since}`, `--until=${until}`, '--format=%H %at %ae']);
    if (!out) continue;
    let any = false;
    for (const line of out.split('\n')) {
      const [h, at, ae] = line.split(' ');
      if (!h || seen.has(h) || !emails.has(String(ae).toLowerCase())) continue;
      seen.add(h); times.push(Number(at) * 1000); any = true;
    }
    if (any) used++;
  }
  return times.length ? { times, repos: used } : null;
}

// ───────────────────────────── text counters ─────────────────────────────

const RE_PLEASE = /\b(please|pls|plz|stp|svp|por favor|bitte)\b|s['’]il (te|vous) pla[iî]t/gi;
const RE_THANKS = /\b(thanks|thank you|thx|merci|gracias|danke)\b/gi;
const RE_SWEAR = /\b(fuck\w*|shit\w*|wtf|damn|putain|merde|bordel|mierda|scheisse)\b/gi;
const RE_RIGHT = /you(['’]| a)re absolutely right|you(['’]| a)re right|tu as (tout à fait |absolument |entièrement )?raison|vous avez (tout à fait |absolument )?raison/gi;
const RE_TAGS = /<(pasted_content|system-reminder|command-message|command-name|command-args|local-command-stdout|local-command-caveat)[^>]*>[\s\S]*?<\/\1>/g;
const count = (re, s) => { const m = s.match(re); return m ? m.length : 0; };

function newTextStats() { return { n: 0, words: [], please: 0, pleaseWords: new Map(), thanks: 0, swears: 0, shouting: 0, questions: 0 }; }
function addText(ts, raw) {
  const text = raw.replace(RE_TAGS, ' ').replace(/\[Pasted text #\d+[^\]]*\]|\[Image #\d+\]/g, ' ').trim();
  if (!text || text.startsWith('/')) return;
  const words = text.split(/\s+/).filter(Boolean);
  ts.n++;
  ts.words.push(words.length);
  for (const m of text.matchAll(RE_PLEASE)) { ts.please++; const w = m[0].toLowerCase(); ts.pleaseWords.set(w, (ts.pleaseWords.get(w) || 0) + 1); }
  ts.thanks += count(RE_THANKS, text);
  ts.swears += count(RE_SWEAR, text);
  if (text.includes('?')) ts.questions++;
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (words.length >= 3 && letters.length >= 8 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) ts.shouting++;
}

// ───────────────────────────── stats ─────────────────────────────

function computeStats(args) {
  const win = resolveWindow(args);
  const dirs = configDirs(args);
  if (!dirs.length) throw new Error('No Claude Code folder found (looked for ~/.claude). Use --config-dir.');
  const t0 = Date.now();

  const day = new Map(); // dayKey -> { tokens, cost, tPrompts, hPrompts, tools, commits }
  const dayOf = (ms) => { const k = dayKey(ms); let d = day.get(k); if (!d) day.set(k, (d = { tokens: 0, cost: 0, tPrompts: 0, hPrompts: 0, tools: 0, commits: 0 })); return d; };
  const tok = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let cost = 0, messages = 0;
  const models = new Map(); // id -> { tokens, cost, messages }
  const tools = new Map();
  let toolCalls = 0, mcpCalls = 0, skillCalls = 0, agentSpawns = 0, commits = 0, linesAdded = 0, linesRemoved = 0, absolutelyRight = 0, interrupts = 0, slashCommands = 0;
  const mcpServers = new Set(), skillNames = new Set(), filesTouched = new Set(), projectDirs = new Set(), sessions = new Set();
  const seenUuid = new Set(), seenMsg = new Set(), seenToolUse = new Set();
  const threads = new Map(); // key -> { main, ev: number[] }  (event = ms * 2 + 1 if it is a human prompt)
  const tHours = new Array(24).fill(0), tDow = new Array(7).fill(0);
  const tText = newTextStats();
  let tPrompts = 0, tFirst = Infinity, tLast = 0, files = 0, bytes = 0;

  const event = (key, main, ts, human) => {
    let t = threads.get(key);
    if (!t) threads.set(key, (t = { main, ev: [] }));
    t.ev.push(ts * 2 + (human ? 1 : 0));
  };

  for (const dir of dirs) {
    const root = path.join(dir, 'projects');
    if (!fs.existsSync(root)) continue;
    const list = listTranscripts(root, win.from);
    for (let fi = 0; fi < list.length; fi++) {
      const file = list[fi];
      if (progress) progress.step('Reading your Claude Code logs', fi + 1, list.length);
      files++;
      try { bytes += fs.statSync(file).size; } catch { /* ignore */ }
      const isAgentFile = file.includes(`${path.sep}subagents${path.sep}`) || path.basename(file).startsWith('agent-');
      const projectDir = path.relative(root, file).split(path.sep)[0];
      const fileMsg = new Map();
      const loose = []; // prompts from logs too old to say who wrote them
      let fileHasOrigin = false;

      const human = (ts, text) => {
        tPrompts++; dayOf(ts).tPrompts++;
        const d = new Date(ts); tHours[d.getHours()]++; tDow[d.getDay()]++;
        if (/<command-name>/.test(text)) slashCommands++; else addText(tText, text);
      };

      scanFile(file, (line) => {
        let d;
        try { d = JSON.parse(line.toString('utf8')); } catch { return; }
        const type = d.type;
        if (type !== 'assistant' && type !== 'user') return;
        const ts = Date.parse(d.timestamp);
        if (!(ts >= win.from && ts <= win.to)) return;
        if (d.uuid) { if (seenUuid.has(d.uuid)) return; seenUuid.add(d.uuid); }
        const side = isAgentFile || d.isSidechain === true;
        const key = side ? `${file}#${d.agentId || 'agent'}` : `${file}#main`;
        if (ts < tFirst) tFirst = ts;
        if (ts > tLast) tLast = ts;

        if (type === 'assistant') {
          const m = d.message;
          if (!m) return;
          event(key, !side, ts, false);
          projectDirs.add(projectDir);
          if (!side && d.sessionId) sessions.add(d.sessionId);
          const id = m.id;
          if (id && seenMsg.has(id) && !fileMsg.has(id)) return; // a resumed session carries a copy of the old turns
          const u = m.usage;
          if (id && u && m.model && m.model !== '<synthetic>') {
            let r = fileMsg.get(id);
            if (!r) fileMsg.set(id, (r = { model: m.model, ts, i: 0, o: 0, cr: 0, w5: 0, w1: 0, fast: false }));
            const cw = u.cache_creation_input_tokens || 0;
            const w1 = u.cache_creation?.ephemeral_1h_input_tokens || 0;
            const w5 = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens || 0) : cw;
            r.i = Math.max(r.i, u.input_tokens || 0);
            r.o = Math.max(r.o, u.output_tokens || 0);
            r.cr = Math.max(r.cr, u.cache_read_input_tokens || 0);
            r.w5 = Math.max(r.w5, w5);
            r.w1 = Math.max(r.w1, w1);
            if (u.speed === 'fast') r.fast = true;
          }
          if (Array.isArray(m.content)) {
            for (const b of m.content) {
              if (!b) continue;
              if (b.type === 'text' && typeof b.text === 'string') absolutelyRight += count(RE_RIGHT, b.text);
              else if (b.type === 'tool_use') {
                if (b.id) { if (seenToolUse.has(b.id)) continue; seenToolUse.add(b.id); }
                toolCalls++; dayOf(ts).tools++;
                const name = String(b.name || '?');
                const inp = b.input || {};
                if (name.startsWith('mcp__')) { mcpCalls++; mcpServers.add(name.split('__')[1] || name); tools.set('MCP', (tools.get('MCP') || 0) + 1); continue; }
                tools.set(name, (tools.get(name) || 0) + 1);
                if (name === 'Skill') { skillCalls++; if (inp.skill) skillNames.add(String(inp.skill)); }
                else if (name === 'Agent' || name === 'Task') agentSpawns++;
                else if (name === 'Bash') { if (typeof inp.command === 'string' && /\bgit\s+commit\b/.test(inp.command)) commits++; }
                else if (name === 'Edit' || name === 'Write' || name === 'MultiEdit' || name === 'NotebookEdit') {
                  if (inp.file_path) filesTouched.add(String(inp.file_path));
                  const nl = (s) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);
                  if (name === 'Write') linesAdded += nl(inp.content);
                  else if (name === 'MultiEdit' && Array.isArray(inp.edits)) for (const e of inp.edits) { linesAdded += nl(e?.new_string); linesRemoved += nl(e?.old_string); }
                  else { linesAdded += nl(inp.new_string ?? inp.new_source); linesRemoved += nl(inp.old_string); }
                }
              }
            }
          }
          return;
        }

        // a user line: a prompt you typed, a message from another agent, or housekeeping
        const c = d.message?.content;
        let text = null;
        if (typeof c === 'string') text = c;
        else if (Array.isArray(c)) {
          if (c.some((b) => b?.type === 'tool_result')) return;
          text = c.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
        }
        if (text == null) return;
        if (text.includes('[Request interrupted by user')) { if (!side) interrupts++; return; }
        if (side) { event(key, false, ts, false); return; }
        if (d.origin !== undefined) fileHasOrigin = true;
        const kind = d.origin && typeof d.origin === 'object' ? d.origin.kind : undefined;
        if (kind === 'human') { event(key, true, ts, true); human(ts, text); return; }
        event(key, true, ts, false);
        if (kind === undefined && !d.isMeta && !d.isCompactSummary && !/^\s*(<(local-command|command-|system-reminder|task-notification|bash-|user-memory)|Caveat:|This session is being continued)/.test(text)) loose.push([ts, text, key]);
      });

      if (!fileHasOrigin) for (const [ts, text, key] of loose) { event(key, true, ts, true); human(ts, text); }
      for (const [id, r] of fileMsg) {
        seenMsg.add(id);
        const [pi, po, pcr] = priceFor(r.model);
        const c = ((r.i * pi + r.o * po + r.cr * pcr + r.w5 * pi * 1.25 + r.w1 * pi * 2) / 1e6) * (r.fast ? 2 : 1);
        const t = r.i + r.o + r.cr + r.w5 + r.w1;
        tok.input += r.i; tok.output += r.o; tok.cacheRead += r.cr; tok.cacheWrite += r.w5 + r.w1;
        cost += c; messages++;
        let mm = models.get(r.model);
        if (!mm) models.set(r.model, (mm = { tokens: 0, cost: 0, messages: 0 }));
        mm.tokens += t; mm.cost += c; mm.messages++;
        const dd = dayOf(r.ts); dd.tokens += t; dd.cost += c;
      }
    }
  }

  // ── what you typed, from the prompt history (it goes back further than the session logs)
  const hHours = new Array(24).fill(0), hDow = new Array(7).fill(0), hText = newTextStats();
  let hPrompts = 0, hFirst = Infinity, hLast = 0;
  const hProjects = new Set();
  for (const dir of dirs) {
    const hf = path.join(dir, 'history.jsonl');
    if (!fs.existsSync(hf)) continue;
    for (const line of fs.readFileSync(hf, 'utf8').split('\n')) {
      if (!line) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      const ts = Number(d.timestamp);
      if (!(ts >= win.from && ts <= win.to)) continue;
      hPrompts++; dayOf(ts).hPrompts++;
      const dt = new Date(ts); hHours[dt.getHours()]++; hDow[dt.getDay()]++;
      if (ts < hFirst) hFirst = ts;
      if (ts > hLast) hLast = ts;
      if (d.project) hProjects.add(d.project);
      if (typeof d.display === 'string') addText(hText, d.display);
    }
  }
  // ── commits made with Claude, from git
  const git = args['no-git'] ? null : gitActivity(win, [...hProjects], args.repos ? String(args.repos) : null);
  let gFirst = Infinity, gLast = 0;
  if (git) for (const ts of git.times) { if (!(ts >= win.from && ts <= win.to)) continue; dayOf(ts).commits++; if (ts < gFirst) gFirst = ts; if (ts > gLast) gLast = ts; }
  const useHistory = hPrompts > 0 && hPrompts >= tPrompts * 0.6;
  const prompts = useHistory ? hPrompts : tPrompts;
  const hours = useHistory ? hHours : tHours;
  const dow = useHistory ? hDow : tDow;
  const text = useHistory ? hText : tText;

  // ── time: hours of agent work, hours on the clock, how many agents at once
  const intervals = []; // [start, end]
  let agentMs = 0, longestSessionMs = 0, longestRunMs = 0, subagentThreads = 0;
  for (const t of threads.values()) {
    if (!t.main) subagentThreads++;
    t.ev.sort((a, b) => a - b);
    let s = null, prev = null, own = 0, runStart = null;
    for (const e of t.ev) {
      const ts = Math.floor(e / 2), isHuman = e % 2 === 1;
      if (prev === null || ts - prev > (isHuman ? IDLE_MS : WORK_GAP_MS)) {
        if (s !== null) { intervals.push([s, prev]); own += prev - s; }
        s = ts; runStart = isHuman ? ts : null;
      } else if (isHuman) runStart = ts;
      if (t.main && runStart !== null && ts - runStart > longestRunMs) longestRunMs = ts - runStart;
      prev = ts;
    }
    if (s !== null) { intervals.push([s, prev]); own += prev - s; }
    agentMs += own;
    if (t.main && own > longestSessionMs) longestSessionMs = own;
  }
  const edges = [];
  for (const [s, e] of intervals) if (e > s) { edges.push([s, 1], [e, -1]); }
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let depth = 0, peakParallel = 0, clockMs = 0, last = 0;
  for (const [t, d] of edges) { if (depth > 0) clockMs += t - last; depth += d; last = t; if (depth > peakParallel) peakParallel = depth; }

  // ── days
  const first = Math.min(hFirst, tFirst, gFirst);
  if (!Number.isFinite(first)) throw new Error(`No Claude Code activity found for ${win.label}.`);
  const lastSeen = Math.max(hLast, tLast, gLast);
  const daily = [];
  for (let t = startOfDay(first); t <= win.to; ) {
    const k = dayKey(t);
    const d = day.get(k) || { tokens: 0, cost: 0, tPrompts: 0, hPrompts: 0, tools: 0, commits: 0 };
    daily.push({ date: k, prompts: useHistory ? Math.max(d.hPrompts, d.tPrompts) : d.tPrompts, commits: d.commits, tokens: d.tokens, cost: Math.round(d.cost * 100) / 100 });
    const nx = new Date(t); nx.setDate(nx.getDate() + 1); t = nx.getTime();
  }
  // one activity value per day for the drawings: prompts and commits, each on its own scale
  const p95 = (arr) => { const v = arr.filter((x) => x > 0).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * 0.95))] : 0; };
  const pp = p95(daily.map((d) => d.prompts)), pc = p95(daily.map((d) => d.commits));
  for (const d of daily) d.a = Math.round(Math.min(1.25, Math.max(pp ? d.prompts / pp : 0, pc ? d.commits / pc : 0)) * 1000) / 1000;
  let activeDays = 0, longestStreak = 0, run = 0, busiest = null, biggest = null, loggedDays = 0, commitDays = 0;
  for (const d of daily) {
    if (d.tokens > 0) loggedDays++;
    if (d.commits > 0) commitDays++;
    const on = d.prompts > 0 || d.tokens > 0 || d.commits > 0;
    if (on) { activeDays++; run++; if (run > longestStreak) longestStreak = run; } else run = 0;
    if (!busiest || d.prompts > busiest.prompts) busiest = d;
    if (!biggest || d.tokens > biggest.tokens) biggest = d;
  }
  let currentStreak = 0;
  for (let i = daily.length - 1; i >= 0; i--) {
    const on = daily[i].prompts > 0 || daily[i].tokens > 0 || daily[i].commits > 0;
    if (on) currentStreak++; else if (i === daily.length - 1) continue; else break;
  }

  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const totalHours = sum(hours) || 1;
  const peakHour = hours.indexOf(Math.max(...hours));
  const night = (hours[22] + hours[23] + hours[0] + hours[1] + hours[2] + hours[3] + hours[4]) / totalHours;
  const weekend = (dow[0] + dow[6]) / (sum(dow) || 1);
  const sortedWords = [...text.words].sort((a, b) => a - b);
  const medianWords = sortedWords.length ? sortedWords[Math.floor(sortedWords.length / 2)] : 0;
  const totalTokens = tok.input + tok.output + tok.cacheRead + tok.cacheWrite;
  const powerDays = Number.isFinite(tFirst) ? Math.max(1, Math.round((startOfDay(win.to) - startOfDay(tFirst)) / 864e5) + 1) : 0;
  const spanDays = daily.length;
  const avgParallel = clockMs > 0 ? agentMs / clockMs : 0;
  const toolsPerPrompt = tPrompts > 0 ? toolCalls / tPrompts : 0;
  const pFirst = Math.min(hFirst, tFirst);
  const recent = Number.isFinite(pFirst) ? daily.filter((d) => d.date >= dayKey(pFirst)) : daily;
  const activeRatio = recent.filter((d) => d.prompts > 0 || d.tokens > 0 || d.commits > 0).length / Math.max(recent.length, 1);
  const top10 = [...recent].sort((a, b) => b.a - a.a).slice(0, Math.max(1, Math.round(recent.length / 10)));
  const burst = sum(top10.map((d) => d.a)) / (sum(recent.map((d) => d.a)) || 1);

  // ── the whole period, estimated. Session logs only cover the last weeks; commits cover the year.
  // One rule: on the days that have logs, how many tokens went with each commit made with Claude. Every commit
  // made on a day without logs counts for that many. Someone with no such commits gets the same rule on prompts.
  // Cost and agent hours are scaled by the same factor.
  const estimate = (() => {
    const logged = daily.filter((d) => d.tokens > 0), rest = daily.filter((d) => !(d.tokens > 0));
    if (logged.length < 7 || !totalTokens) return null;
    const by = (k) => { const n = sum(logged.map((d) => d[k])), out = sum(rest.map((d) => d[k])); return n >= 20 && out > 0 ? { unit: k === 'commits' ? 'commit' : 'prompt', per: totalTokens / n, measured: n, counted: out, days: rest.filter((d) => d[k] > 0).length } : null; };
    const basis = by('commits') || by('prompts');
    if (!basis) return null;
    const factor = (totalTokens + basis.per * basis.counted) / totalTokens;
    return { tokens: Math.round(totalTokens * factor), costUSD: Math.round(cost * factor), agentHours: Math.round((agentMs / 36e5) * factor), factor: Math.round(factor * 100) / 100,
      measuredDays: logged.length, estimatedDays: basis.days, unit: basis.unit, tokensPerUnit: Math.round(basis.per), unitsMeasured: basis.measured, unitsEstimated: basis.counted };
  })();

  // ── score: this card's own scale, built from rules. Not a ranking against other people.
  const clamp = (x, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
  const perDay = loggedDays ? totalTokens / loggedDays : 0;
  const volume = clamp(Math.round(30 + 25 * Math.log10(Math.max(perDay, 1) / 1e6)), 1, 99);
  const consistency = clamp(Math.round(100 * (0.7 * activeRatio + 0.3 * Math.min(longestStreak, 30) / 30)), 1, 99);
  const autonomy = clamp(Math.round(100 * (0.6 * Math.min(1, Math.log2(1 + avgParallel) / Math.log2(9)) + 0.4 * Math.min(1, Math.log10(1 + toolsPerPrompt) / 2))), 1, 99);
  const range = clamp(Math.round(100 * (0.3 * Math.min(1, tools.size / 20) + 0.25 * Math.min(1, mcpServers.size / 8) + 0.25 * Math.min(1, skillNames.size / 12) + 0.2 * Math.min(1, models.size / 4))), 1, 99);
  const overall = Math.round(0.35 * volume + 0.25 * consistency + 0.25 * autonomy + 0.15 * range);

  const subPerSession = sessions.size ? (agentSpawns || subagentThreads) / sessions.size : 0;
  const candidates = [
    ['conductor', 'The Conductor', 'Runs agents like an orchestra. Rarely touches an instrument.', Math.min(1, Math.max(avgParallel / 4, subPerSession / 6))],
    ['night-shift', 'The Night Shift', 'Ships while the timezone sleeps.', night >= 0.3 ? 0.6 + night : night],
    ['weekend-warrior', 'The Weekend Warrior', 'Monday to Friday is for other people.', weekend >= 0.38 ? 0.6 + weekend : weekend],
    ['metronome', 'The Metronome', 'Shows up every single day. No drama, just streaks.', activeRatio >= 0.85 && longestStreak >= 21 ? 0.9 : 0.2],
    ['sprinter', 'The Sprinter', 'Quiet for days, then a whole release in one sitting.', burst >= 0.45 && activeRatio < 0.5 ? 0.85 : 0.1],
    ['novelist', 'The Novelist', 'Writes a full spec before every prompt.', medianWords >= 60 ? 0.85 : medianWords / 120],
    ['hands-off', 'The Hands-Off', 'One prompt, a hundred tool calls, then lunch.', Math.min(0.8, toolsPerPrompt / 60)],
    ['one-liner', 'The One-Liner', 'Five words in. Five files out.', medianWords > 0 && medianWords <= 6 ? 0.7 : 0.1],
    ['micromanager', 'The Micromanager', 'Hits escape before Claude finishes the sentence.', tPrompts ? Math.min(0.9, (interrupts / tPrompts) * 4) : 0],
    ['pair', 'The Pair Programmer', 'Thinks out loud, ships together.', 0.35],
  ];
  candidates.sort((a, b) => b[3] - a[3]);
  const [archId, archName, archBlurb] = candidates[0];
  const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
  const word = (n) => (n >= 0 && n <= 12 ? WORDS[n] : String(n));
  const fmt = (n) => Math.round(n).toLocaleString('en-US');
  const subs = Math.max(agentSpawns, subagentThreads), tpp = Math.round(toolsPerPrompt), peakTail = peakParallel >= 2 ? ` Up to ${peakParallel} agents at once.` : '';
  const lines = {
    conductor: subs ? `${fmt(subs)} subagents sent out.${peakTail}` : `Runs agents like an orchestra.${peakTail}`,
    'night-shift': `${Math.round(night * 100)}% of the prompts land after 10 pm. Peak hour: ${pad(peakHour)}:00.`,
    'weekend-warrior': `${Math.round(weekend * 100)}% of the work happens on weekends.`,
    metronome: `${activeDays} active days out of ${spanDays}. Longest streak: ${longestStreak} days.`,
    sprinter: busiest ? `Quiet for days, then ${fmt(busiest.prompts)} prompts in one sitting.` : archBlurb,
    novelist: `A median prompt of ${medianWords} words. Claude gets the full brief.`,
    'hands-off': medianWords && tpp ? `${word(medianWords)} words in, ${tpp} tool calls out.${peakTail}` : archBlurb,
    'one-liner': `${word(medianWords)} words per prompt. ${fmt(toolCalls)} tool calls came back.`,
    micromanager: `Hit escape ${fmt(interrupts)} times before Claude could finish.`,
    pair: `${fmt(prompts)} prompts${agentMs ? `, ${Math.round(agentMs / 36e5)}h of agent work` : ''}. A steady back and forth.`,
  };
  const archLine = (lines[archId] || archBlurb).slice(0, 100);

  const modelList = [...models.entries()].map(([id, m]) => ({ id, label: modelLabel(id), tokens: m.tokens, cost: Math.round(m.cost * 100) / 100, messages: m.messages, share: totalTokens ? m.tokens / totalTokens : 0 })).sort((a, b) => b.cost - a.cost);
  const toolList = [...tools.entries()].map(([name, n]) => ({ name, count: n })).sort((a, b) => b.count - a.count).slice(0, 10);

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    window: { label: win.label, year: win.year || null, from: dayKey(win.from), to: dayKey(win.to) },
    habits: { // from what you typed, over the whole period on record
      from: dayKey(first), to: dayKey(lastSeen), days: spanDays, source: useHistory ? 'history' : 'sessions',
      promptsFrom: Number.isFinite(Math.min(hFirst, tFirst)) ? dayKey(Math.min(hFirst, tFirst)) : null,
      prompts, activeDays, longestStreak, currentStreak,
      busiestDay: busiest ? { date: busiest.date, prompts: busiest.prompts } : null,
      hours, peakHour, nightShare: night, weekendShare: weekend, weekdayShare: 1 - weekend,
      medianWords, pleases: text.please, pleaseWord: [...text.pleaseWords.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'please', thanks: text.thanks, swears: text.swears, shouting: text.shouting, questions: text.questions,
      projects: useHistory ? hProjects.size : projectDirs.size,
    },
    power: { // from the session logs, which Claude Code only keeps for a while
      from: Number.isFinite(tFirst) ? dayKey(tFirst) : null, to: tLast ? dayKey(tLast) : null, days: powerDays, loggedDays,
      tokens: totalTokens, tokenSplit: tok, costUSD: Math.round(cost * 100) / 100, messages, sessions: sessions.size,
      agentHours: agentMs / 36e5, clockHours: clockMs / 36e5, avgParallel, peakParallel,
      longestSessionHours: longestSessionMs / 36e5, longestRunMinutes: longestRunMs / 6e4,
      toolCalls, toolsPerPrompt, mcpCalls, mcpServers: mcpServers.size, skillCalls, skills: skillNames.size,
      subagents: Math.max(agentSpawns, subagentThreads), commits, linesAdded, linesRemoved, filesTouched: filesTouched.size,
      interrupts, slashCommands, absolutelyRight,
      biggestDay: biggest && biggest.tokens ? { date: biggest.date, tokens: biggest.tokens } : null,
      models: modelList, tools: toolList,
    },
    git: git && Number.isFinite(gFirst) ? { commits: daily.reduce((n, d) => n + d.commits, 0), days: commitDays, from: dayKey(gFirst), repos: git.repos } : null,
    daily,
    estimate, // null when there is nothing to estimate, or too few days of logs to estimate from
    score: { overall, volume, consistency, autonomy, range },
    archetype: { id: archId, name: archName, blurb: archBlurb, line: archLine },
    meta: { files, gigabytes: Math.round(bytes / 1e7) / 100, seconds: Math.round((Date.now() - t0) / 100) / 10 },
  };
}

// ───────────────────────────── rendering ─────────────────────────────

function findBrowser() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const mac = ['Google Chrome', 'Chromium', 'Brave Browser', 'Microsoft Edge', 'Google Chrome Canary'].flatMap((n) => {
    const bin = `${n}.app/Contents/MacOS/${n}`;
    return [`/Applications/${bin}`, path.join(os.homedir(), 'Applications', bin)];
  });
  const win = ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].map((v) => process.env[v]).filter(Boolean).flatMap((base) => [
    path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(base, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  ]);
  for (const p of [...mac, ...win]) if (fs.existsSync(p)) return p;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']) {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split('\n')[0];
  }
  return null;
}

function fontCss() {
  const dir = path.join(SKILL_DIR, 'assets', 'fonts');
  const face = (family, file, weight, style = 'normal') => {
    const p = path.join(dir, file);
    if (!fs.existsSync(p)) return '';
    return `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${fs.readFileSync(p).toString('base64')}) format("woff2");font-weight:${weight};font-style:${style};font-display:block}`;
  };
  return [
    face('Inter', 'inter-var.woff2', '100 900'),
    face('JetBrains Mono', 'jetbrains-mono-var.woff2', '100 800'),
  ].join('\n');
}

function defaultName() {
  try { const n = execFileSync('git', ['config', '--global', 'user.name'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); if (n) return n.split(/\s+/)[0]; } catch { /* no git */ }
  const u = os.userInfo().username || 'you';
  return u[0].toUpperCase() + u.slice(1);
}

// One value per month for the "biggest months" screen: tokens where they were measured, and where they were not,
// the month's commits (or prompts) at the rate of the estimate. Without any session log, prompts.
function monthly(stats) {
  const e = stats.estimate, hasTokens = stats.power.tokens > 0, key = e ? (e.unit === 'commit' ? 'commits' : 'prompts') : null;
  const by = new Map();
  for (const d of stats.daily) {
    const v = hasTokens ? (d.tokens > 0 ? d.tokens : e ? (d[key] || 0) * e.tokensPerUnit : 0) : d.prompts;
    by.set(d.date.slice(0, 7), (by.get(d.date.slice(0, 7)) || 0) + v);
  }
  return { months: [...by].map(([ym, v]) => ({ ym, v: Math.round(v) })), monthsUnit: hasTokens ? 'tokens' : 'prompts' };
}

async function render(stats, args) {
  const outDir = path.resolve(String(args.out || path.join(os.homedir(), 'Downloads')));
  fs.mkdirSync(outDir, { recursive: true });
  const template = fs.readFileSync(path.join(SKILL_DIR, 'assets', 'card.html'), 'utf8');
  if (args.card) {
    const text = JSON.parse(fs.readFileSync(String(args.card), 'utf8'));
    for (const k of ['line', 'title', 'name', 'handle']) if (args[k] === undefined && text[k]) args[k] = String(text[k]);
  }
  if (args.line && String(args.line).length > 100) throw new Error(`the line is ${String(args.line).length} characters; the card holds 100. Shorten it.`);
  if (args.title && String(args.title).length > 24) throw new Error(`the title is ${String(args.title).length} characters; the card holds 24. Shorten it.`);
  // what leads on the card (--layout rank|tokens) and the shape of the image (--format post|story|wide)
  const layout = String(args.layout || 'rank') === 'score' ? 'rank' : String(args.layout || 'rank');
  if (!['rank', 'tokens'].includes(layout)) throw new Error(`Unknown layout "${layout}". Pick rank or tokens.`);
  const format = String(args.format || 'post');
  if (!FORMATS[format]) throw new Error(`Unknown format "${format}". Pick one of: ${Object.keys(FORMATS).join(', ')}.`);
  const browser = args['no-png'] ? null : findBrowser();
  if (args['no-estimate']) stats = { ...stats, estimate: null };
  const card = {
    name: String(args.name || defaultName()),
    handle: args.handle ? String(args.handle) : '',
    title: args.title ? String(args.title) : '', // empty: the page shows the rank
    line: String(args.line || stats.archetype.line || stats.archetype.blurb),
    command: COMMAND, layout, format, site: SITE,
    ...monthly(stats),
  };
  // What the page needs and nothing more: a few figures, and one character per day for how busy it was.
  const h = stats.habits, p = stats.power, e = stats.estimate, g = stats.git;
  const busy = (a) => (a > 0 ? Math.max(1, Math.min(35, Math.round((a / 1.25) * 35))) : 0).toString(36);
  const view = {
    v: 1, card,
    habits: { to: h.to, prompts: h.prompts, activeDays: h.activeDays, longestStreak: h.longestStreak, hours: h.hours },
    power: { tokens: p.tokens, loggedDays: p.loggedDays, days: p.days, agentHours: Math.round(p.agentHours * 10) / 10, costUSD: Math.round(p.costUSD), peakParallel: p.peakParallel, sessions: p.sessions },
    score: stats.score, window: { year: stats.window?.year || 0, label: stats.window?.label || '' },
    estimate: e ? { tokens: e.tokens, agentHours: e.agentHours, costUSD: e.costUSD } : null,
    git: g ? { commits: g.commits, repos: g.repos } : null,
    days: { from: stats.daily[0].date, a: stats.daily.map((d) => busy(d.a || 0)).join('') },
  };
  const data = JSON.stringify(view).replace(/</g, '\\u003c');
  const html = template.replace('/*__FONTS__*/', () => fontCss()).replace('"__DATA__"', () => data);
  const base = path.join(outDir, `claude-wrapped${format === 'post' ? '' : `-${format}`}`);
  fs.writeFileSync(`${base}.html`, html);
  // the same page on the site, with the numbers in the part of the address that is never sent
  const res = { html: `${base}.html`, png: null, link: SITE ? `${SITE.replace(/\/+$/, '')}/play#d=${Buffer.from(JSON.stringify(view)).toString('base64url')}` : null };
  if (browser) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wrapped-'));
    const stop = progress ? progress.spin('Drawing your card') : null;
    const status = await new Promise((done) => {
      const child = spawn(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
        `--user-data-dir=${profile}`, '--force-device-scale-factor=2', `--window-size=${FORMATS[format].join(',')}`, '--virtual-time-budget=3000',
        `--screenshot=${base}.png`, `${pathToFileURL(`${base}.html`).href}#shot`], { stdio: 'ignore' });
      const timer = setTimeout(() => { child.kill(); done(1); }, 60000);
      child.on('exit', (code) => { clearTimeout(timer); done(code); });
      child.on('error', () => { clearTimeout(timer); done(1); });
    });
    if (stop) stop();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* leave it */ }
    if (status === 0 && fs.existsSync(`${base}.png`)) res.png = `${base}.png`;
  }
  return { browser: browser || null, results: [res] };
}

// ───────────────────────────── opening the recap ─────────────────────────────

// The bundle id of the browser that opens https links on this Mac. A .html file may belong to an editor; this does not.
function defaultBrowserMac() {
  try {
    const plist = path.join(os.homedir(), 'Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist');
    const list = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).LSHandlers || [];
    return (list.find((x) => x.LSHandlerURLScheme === 'https' && x.LSHandlerRoleAll) || {}).LSHandlerRoleAll || 'com.apple.Safari';
  } catch { return 'com.apple.Safari'; }
}

function openTarget(target, browser) {
  const web = /^https?:/.test(target), run = (cmd, a) => spawnSync(cmd, a, { stdio: 'ignore' }).status === 0;
  if (process.platform === 'darwin') {
    if (web) return run('open', [target]);
    // a file: the browser that drew the image if there is one (it can export from the page), else the default browser
    const app = browser ? (browser.match(/^(.*?\.app)\//) || [])[1] : null;
    return (app && run('open', ['-a', app, target])) || run('open', ['-b', defaultBrowserMac(), target]) || run('open', [target]);
  }
  if (process.platform === 'win32') return run('cmd', ['/c', 'start', '', target]);
  if (!web && browser) { spawn(browser, [pathToFileURL(target).href], { stdio: 'ignore', detached: true }).unref(); return true; }
  return run('xdg-open', [target]);
}

// The page on the site when it answers, the file otherwise (offline, --local, or links turned off).
async function recapTarget(res, args) {
  if (args.local || !res.link) return res.html;
  try { const r = await fetch(res.link.split('#')[0], { method: 'HEAD', signal: AbortSignal.timeout(1500) }); return r.ok ? res.link : res.html; } catch { return res.html; }
}

// ───────────────────────────── the ping ─────────────────────────────
// So the author can count runs: one empty request per run, saying only whether this looks like the first run on this
// computer. No statistic, no name, no identifier. Off with --no-ping, CLAUDE_YEAR_NO_PING=1, DO_NOT_TRACK=1, or when
// links are off (CLAUDE_YEAR_SITE=). It never delays the run by more than a second and a half, and never fails it.
const pings = (args) => Boolean(SITE) && !args['no-ping'] && !process.env.CLAUDE_YEAR_NO_PING && process.env.DO_NOT_TRACK !== '1' && typeof fetch === 'function';
const STATS_TMP = path.join(os.tmpdir(), 'claude-wrapped-stats.json');
const ranBefore = (args) => fs.existsSync(STATS_TMP) || fs.existsSync(path.join(path.resolve(String(args.out || path.join(os.homedir(), 'Downloads'))), 'claude-wrapped.html'));
async function ping(args, first) {
  if (!pings(args)) return;
  try { await fetch(`${SITE.replace(/\/+$/, '')}/api/ping${first ? '?first=1' : ''}`, { method: 'POST', signal: AbortSignal.timeout(1500) }); } catch { /* offline, or the site is down: nothing to do */ }
}

// ───────────────────────────── the one-command run ─────────────────────────────

async function runAll(args) {
  const tty = process.stdout.isTTY;
  const b = (t) => (tty ? `\x1b[1m${t}\x1b[0m` : t), dim = (t) => (tty ? `\x1b[2m${t}\x1b[0m` : t);
  const say = (t = '') => process.stdout.write(`${t}\n`);
  const int = (n) => Math.round(n).toLocaleString('en-US');
  const trim = (x) => (x >= 100 ? String(Math.round(x)) : String(Math.round(x * 10) / 10));
  const compact = (n) => (n >= 1e9 ? `${trim(n / 1e9)}B` : n >= 1e6 ? `${trim(n / 1e6)}M` : n >= 1e4 ? `${trim(n / 1e3)}K` : int(n));
  const home = (p) => (p && p.startsWith(os.homedir()) ? `~${p.slice(os.homedir().length)}` : p);
  const round2 = (n) => { const u = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(n, 1))) - 1); return Math.round(n / u) * u; }; // two significant digits: an estimate should not look exact

  say();
  say(`  ${b('CLAUDE WRAPPED')}   ${dim('unofficial · reading your local logs, your numbers stay on this computer')}`);
  const firstRun = !ranBefore(args);
  if (tty) progress = makeProgress();
  let stats, r;
  try {
    stats = computeStats(args);
    fs.writeFileSync(STATS_TMP, JSON.stringify(stats));
    r = await render(stats, args);
  } finally { if (progress) progress.clear(); progress = null; }
  const first = r.results[0];
  const h = stats.habits, p = stats.power, g = stats.git;
  let copied = false;
  if (first.png && process.platform === 'darwin' && !args['no-open']) {
    copied = spawnSync('osascript', ['-e', `set the clipboard to (read (POSIX file ${JSON.stringify(first.png)}) as «class PNGf»)`], { stdio: 'ignore', timeout: 10000 }).status === 0;
  }
  const rank = rankOf(stats.score.overall), title = String(args.title || rank.name);
  const line = String(args.line || stats.archetype.line || stats.archetype.blurb);
  const facts = [];
  const e = stats.estimate;
  if (e) facts.push(`~${compact(round2(e.tokens))} tokens this year ${dim('(estimated)')}`, `~$${compact(round2(e.costUSD))} at retail ${dim('(estimated)')}`);
  if (p.tokens) facts.push(`${compact(p.tokens)} tokens measured`, `$${int(p.costUSD)} at retail ${dim(`(${p.loggedDays} days of logs)`)}`);
  if (g) facts.push(`${int(g.commits)} commits with Claude`);
  facts.push(`${int(h.prompts)} prompts`);
  if (p.agentHours >= 1) facts.push(`${int(p.agentHours)}h of agent work`);
  const brag = e ? `${compact(round2(e.tokens))} tokens this year` : p.tokens ? `${compact(p.tokens)} tokens in ${p.loggedDays} days` : `${int(h.prompts)} prompts`;
  const brag2 = g ? `${int(g.commits)} commits with Claude` : `${h.longestStreak}-day streak`;
  const post = `My Claude Wrapped: ${title}, rank ${rank.of}. ${brag[0].toUpperCase()}${brag.slice(1)}, ${brag2}.\n\nGet yours: ${COMMAND}`; // same words as the share page

  say();
  say(`  ${b(title)}   ${dim(`rank ${rank.of} · ${h.from} to ${h.to}`)}`);
  say(`  ${line}`);
  say();
  for (let i = 0; i < facts.length; i += 2) say(`  ${facts.slice(i, i + 2).join('   ·   ')}`);
  say();
  if (first.png) say(`  ${b('Card')}   ${home(first.png)}${copied ? dim('   copied, paste it into your post') : ''}`);
  else say(`  ${b('Card')}   ${dim('No Chrome, Edge or Brave found, so no image file was made: use "Save image" on the last screen.')}`);
  say(`  ${b('Post')}   https://x.com/intent/post?text=${encodeURIComponent(post)}`);
  if (e) say(`  ${b('Year')}   ${dim(`Claude Code deletes session logs after about a month, so tokens were measured on ${e.measuredDays} days: ${compact(e.tokensPerUnit)} tokens per ${e.unit}. Your ${int(e.unitsEstimated)} ${e.unit}s on days without logs are counted at that rate. --no-estimate shows measured figures only.`)}`);
  // no estimate: say why, and what would make one possible
  if (!e && p.tokens) say(`  ${b('Year')}   ${dim(g ? `Tokens are counted on the ${p.loggedDays} days that still have logs. There was nothing on the other days to extend them from.` : `Tokens are counted on the ${p.loggedDays} days that still have logs. To reach back over the year, the command needs your commits made with Claude (the ones with a "Co-Authored-By: Claude" line) and found none: point it at your repositories with --repos <folder>.`)}`);
  if (pings(args)) say(`  ${b('Count')}  ${dim(`One empty ping goes to ${SITE.replace(/^https?:\/\//, '').split('/')[0]} so runs can be counted. No data about you. --no-ping turns it off.`)}`);
  await ping(args, firstRun);
  if (args['no-open']) { say(`  ${b('Page')}   ${home(first.html)}`); say(); return; }
  const target = await recapTarget(first, args), web = target !== first.html;
  say(`  ${b('Recap')}  ${web ? `${target.split('#')[0].replace(/^https?:\/\//, '')}   ${dim('your numbers ride in the address after #, which is never sent')}` : home(first.html)}`);
  say();
  if (process.stdin.isTTY && tty) {
    process.stdout.write(`  ${b('▶ Press Enter')} to watch your year `);
    await new Promise((done) => { process.stdin.resume(); process.stdin.once('data', () => { process.stdin.pause(); done(); }); });
  }
  const opening = tty ? makeProgress() : null, stop = opening ? opening.spin('Opening your recap in your browser') : null;
  const opened = openTarget(target, r.browser);
  if (opening) { await new Promise((done) => setTimeout(done, 900)); stop(); opening.clear(); }
  say(opened ? `  ${b('Open')}   ${dim('Your recap is in your browser. Press Play there.')}` : `  Could not open it. Open this yourself: ${web ? target : pathToFileURL(first.html).href}`);
  say();
}

// ───────────────────────────── main ─────────────────────────────

function summary(s) {
  const h = s.habits, p = s.power;
  return {
    period_on_record: `${h.from} to ${h.to} (${h.days} days)`,
    commits_with_claude: s.git ? `${s.git.commits} since ${s.git.from}, in ${s.git.repos} repositories (from git history)` : 'none found',
    prompts: h.prompts, prompts_since: h.promptsFrom, active_days: h.activeDays, longest_streak_days: h.longestStreak, peak_hour: h.peakHour,
    weekday_share_pct: Math.round(h.weekdayShare * 100), night_share_pct: Math.round(h.nightShare * 100),
    median_prompt_words: h.medianWords, pleases: h.pleases, thanks: h.thanks, swears: h.swears, projects: h.projects,
    year_estimate: s.estimate ? `about ${Math.round(s.estimate.tokens / 1e8) / 10}B tokens and $${s.estimate.costUSD} at retail over the whole period: ${s.estimate.measuredDays} days measured from logs (${Math.round(s.estimate.tokensPerUnit / 1e5) / 10}M tokens per ${s.estimate.unit}), and the ${s.estimate.unitsEstimated} ${s.estimate.unit}s made on days without logs counted at that rate. The card shows these figures as they are, without a mark: tell the person they are estimates.` : 'none (not enough days of logs, or nothing outside them)',
    session_logs_cover: `${p.loggedDays} days with logs, between ${p.from} and ${p.to} (Claude Code deletes old session logs, so tokens and cost only count those days)`,
    tokens: p.tokens, retail_usd: p.costUSD, sessions: p.sessions, agent_hours: Math.round(p.agentHours), clock_hours: Math.round(p.clockHours),
    parallel_agents_avg: Math.round(p.avgParallel * 10) / 10, parallel_agents_peak: p.peakParallel,
    longest_run_minutes: Math.round(p.longestRunMinutes), tool_calls: p.toolCalls, tools_per_prompt: Math.round(p.toolsPerPrompt),
    subagents: p.subagents, commits: p.commits, lines_added: p.linesAdded, files_touched: p.filesTouched,
    interrupts: p.interrupts, claude_said_you_are_right: p.absolutelyRight,
    top_models: p.models.slice(0, 3).map((m) => `${m.label} ${Math.round(m.share * 100)}%`),
    top_tools: p.tools.slice(0, 5).map((t) => `${t.name} ${t.count}`),
    rank: `${rankOf(s.score.overall).name} (rank ${rankOf(s.score.overall).of}, from the score)`, score: s.score, archetype: s.archetype,
    read: `${s.meta.files} files, ${s.meta.gigabytes} GB in ${s.meta.seconds}s`,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'all';
  if (args.help || cmd === 'help') {
    console.log('Usage:\n  ' + COMMAND + ' [--layout rank|tokens] [--format post|story|wide] [--name N] [--handle @h] [--repos DIR] [--no-estimate] [--no-open] [--local] [--no-ping]\n\nFor scripts and the Claude Code skill:\n  node wrapped.mjs stats  [--year 2026 | --days 30 | --since YYYY-MM-DD] [--out stats.json]\n  node wrapped.mjs render --stats stats.json [--layout rank|tokens] [--format post|story|wide] [--name N] [--handle @h] [--title T] [--line L] [--out DIR] [--open]\n  node wrapped.mjs        both steps\nThe page and the card image are written to ~/Downloads unless --out says otherwise. Your recap opens on the site, with your numbers in the part of the address that is never sent (--local opens the file instead). It plays your year, then lets you pick which figure leads and share the card.');
    return;
  }
  if (cmd === 'all' && !args.json) return runAll(args);
  const first = cmd !== 'render' && !ranBefore(args);
  let stats;
  if (cmd === 'render') {
    if (!args.stats) throw new Error('render needs --stats <file> (run "stats" first).');
    stats = JSON.parse(fs.readFileSync(String(args.stats), 'utf8'));
  } else {
    stats = computeStats(args);
    const out = String(cmd === 'stats' && args.out ? args.out : STATS_TMP);
    fs.writeFileSync(out, JSON.stringify(stats));
    console.log(JSON.stringify({ stats_file: out, ...summary(stats) }, null, 2));
    await ping(args, first);
    if (cmd === 'stats') return;
    delete args.out;
  }
  const r = await render(stats, args);
  if (args.open) openTarget(await recapTarget(r.results[0], args), r.browser);
  console.log(JSON.stringify(r, null, 2));
  if (!r.browser) console.log('No Chrome, Chromium, Edge or Brave found: open the .html file and use "Save" on its last screen.');
}

main().catch((e) => { console.error(`claude-wrapped: ${e.message}`); process.exit(1); });
