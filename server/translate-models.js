// Orata — the language files for translating without any outside service: the open-source models made for Firefox's own translator (Mozilla, MPL-2.0), about 15 to 40 MB for a
// language. The translating happens in people's browsers (public/js/translate-engine.js); this hands them the files. Nobody has to fetch those: the first time a language is
// needed they are downloaded from Mozilla's public storage and kept in data/translate, with no key, no account and no limit. Every model goes to or from English, so
// Spanish → French takes two (Spanish → English → French). TRANSLATE_ENGINE=off switches this off.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { DATA_DIR, ENV } from './core.js';

const OFF = [ENV.TRANSLATE, ENV.TRANSLATE_ENGINE].some((v) => /^(off|0|false|no)$/i.test(v || ''));
/** Whether browsers may translate with these files. */
export const engineOn = () => !OFF;
const HOST = String(ENV.TRANSLATE_MODELS_URL || 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data').replace(/\/+$/, '');
const DIR = path.join(DATA_DIR, 'translate'); const LIST = path.join(DIR, 'models.json');
const WEEK = 7 * 24 * 3600_000; const KEEP = Number(ENV.TRANSLATE_MODELS_KEEP) || 12;   // at most this many languages stay on the disk; the ones not used for longest go first
const SAFE = /^models\/[\w.-]+(?:\/[\w.-]+)+\.gz$/; const unzip = promisify(gunzip);

async function download(url, max, ms) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: 'error' }); if (!res.ok) throw new Error(`${res.status} for ${url}`);
  const parts = []; let size = 0; for await (const c of res.body) { if ((size += c.length) > max) throw new Error(`too big: ${url}`); parts.push(c); }
  return Buffer.concat(parts);
}
/** Written aside and then renamed, so a download that is cut off never leaves half a file behind. */
function put(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); }

/* ------------------------------------------------------------ which languages there are */
let list = null; let listAt = 0; let listing = null;
/** "es-en" → its files, for every model that is finished. Refreshed once a week; when that fails the list from before is used. */
export async function models() {
  if (list && Date.now() - listAt < WEEK) return list;
  listing ||= (async () => {
    let raw = null; let at = Date.now();
    try { const st = fs.statSync(LIST); if (Date.now() - st.mtimeMs < WEEK) { raw = JSON.parse(fs.readFileSync(LIST, 'utf8')); at = st.mtimeMs; } } catch { /* not here yet */ }
    if (!raw) {
      try { const data = await download(`${HOST}/db/models.json`, 5e6, 15_000); raw = JSON.parse(data.toString('utf8')); put(LIST, data); } catch (e) {
        if (!list) try { raw = JSON.parse(fs.readFileSync(LIST, 'utf8')); } catch { throw e; }
        at = Date.now() - WEEK + 3600_000;   // (tried again in an hour)
      }
    }
    if (raw) { const m = read(raw); if (m.size || !list) list = m; } listAt = at; return list;
  })().finally(() => { listing = null; });
  return listing;
}
function read(raw) {
  const out = new Map();
  for (const [pair, all] of Object.entries(raw?.models || {})) {
    if (!/^[a-z_]{2,8}-[a-z_]{2,8}$/.test(pair) || !Array.isArray(all)) continue;
    // of the finished ones the fuller "base-memory", else the small one; the desktop-only ones need far more memory for little
    const done = all.filter((x) => /^Release/.test(x.releaseStatus || '') && !/Desktop/.test(x.releaseStatus)); const best = done.find((x) => x.architecture === 'base-memory') || done[0]; if (!best) continue;
    const f = best.files || {}; const vocabs = f.vocab ? [f.vocab] : [f.srcVocab, f.trgVocab]; const files = [f.model, f.lexicalShortlist, ...vocabs];
    if (files.every((x) => SAFE.test(x?.path || '') && !x.path.includes('..'))) out.set(pair, files.map((x) => ({ path: x.path, hash: x.uncompressedHash || null })));
  }
  return out;
}
const NAMES = { 'zh-Hant': ['zh_hant'], no: ['no', 'nb'], hr: ['hr', 'hbs'], sr: ['sr', 'hbs'], bs: ['bs', 'hbs'] };   // (Croatian, Serbian and Bosnian share one model into English)
/** The models it takes from one language to another: ["es-en", "en-fr"], or null when there is none for it. */
export async function route(from, to) {
  if (from === to) return null; const have = await models(); const find = (code, pair) => (NAMES[code] || [code]).map(pair).find((p) => have.has(p));
  const steps = [...(from === 'en' ? [] : [find(from, (c) => `${c}-en`)]), ...(to === 'en' ? [] : [find(to, (c) => `en-${c}`)])];
  return steps.length && steps.every(Boolean) ? steps : null;
}

/* ------------------------------------------------------------ the files */
const coming = new Map();   // "es-en" → its download, so two people who need it at once cause one
const nameOf = (f) => `${crypto.createHash('sha256').update(f.path).digest('hex').slice(0, 10)}-${path.basename(f.path)}`;   // (the name changes with the address: a newer model is a new file)
/** A model's files on the disk, fetched first when they aren't there: [model, short list, word list (or the source's and the target's)], packed (.gz) as they came. */
export function files(pair) {
  if (!coming.has(pair)) coming.set(pair, fetchFiles(pair).finally(() => coming.delete(pair)));
  return coming.get(pair);
}
async function fetchFiles(pair) {
  const want = (await models()).get(pair); if (!want) throw new Error(`no model for ${pair}`);
  const dir = path.join(DIR, pair); const places = want.map((f) => path.join(dir, nameOf(f)));
  await Promise.all(want.map(async (f, i) => {
    if (fs.existsSync(places[i])) return;
    const data = await download(`${HOST}/${f.path}`, 120e6, 180_000); const inside = await unzip(data, { maxOutputLength: 200e6 });   // (unpacked only to see that it arrived whole)
    if (f.hash && crypto.createHash('sha256').update(inside).digest('hex') !== f.hash) throw new Error(`${f.path} arrived damaged`);
    put(places[i], data);
  }));
  for (const n of fs.readdirSync(dir)) if (!places.includes(path.join(dir, n)) && !n.endsWith('.tmp')) fs.rmSync(path.join(dir, n), { force: true });   // an older version
  const now = new Date(); fs.utimesSync(places[0], now, now); tidy(pair);
  return places;
}
function tidy(keep) {
  const dirs = fs.readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== keep && !coming.has(d.name)).map((d) => ({ dir: path.join(DIR, d.name), at: Math.max(0, ...fs.readdirSync(path.join(DIR, d.name)).map((n) => fs.statSync(path.join(DIR, d.name, n)).mtimeMs)) }));
  for (const d of dirs.sort((a, b) => b.at - a.at).slice(KEEP - 1)) fs.rmSync(d.dir, { recursive: true, force: true });
}

/* ------------------------------------------------------------ handing them out */
/** What a browser needs to translate `from` → `to`: [{ pair, files: [address, …] }, …], null when there are no models for it. Starts fetching them too, so they are here by the time they are asked for. */
export async function plan(from, to) {
  if (OFF) return null; const steps = await route(from, to); if (!steps) return null; const all = await models();
  for (const p of steps) files(p).catch((e) => console.error(`[orata] the translator's files for ${p} could not be fetched: ${e.message}`));
  return steps.map((pair) => ({ pair, files: all.get(pair).map((f) => `/translator/${pair}/${nameOf(f)}`) }));
}
const taken = new Map();   // address → { n, reset }: these are big files, so nobody gets them over and over
export function mountModels(app) {
  app.get('/translator/:pair/:name', async (req, res) => {
    const gone = (code) => res.status(code).set('Cache-Control', 'no-store').end(); if (OFF) return gone(404);
    const now = Date.now(); let b = taken.get(req.ip); if (!b || b.reset < now) { if (taken.size > 5000) for (const [k, v] of taken) if (v.reset < now) taken.delete(k); b = { n: 0, reset: now + 3600_000 }; taken.set(req.ip, b); }
    if (++b.n > 300) return gone(429);
    try {
      const { pair, name } = req.params; const want = (await models()).get(pair); if (!want?.some((f) => nameOf(f) === name)) return gone(404);
      const file = (await files(pair)).find((f) => path.basename(f) === name);
      res.set({ 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Content-Security-Policy': "sandbox; default-src 'none'" }).sendFile(file, (e) => { if (e && !res.headersSent) gone(404); });
    } catch { gone(502); }
  });
}
