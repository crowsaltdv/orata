// Orata — translating messages. Pages translate by themselves, with the browser's own translator or the one Orata brings along (translate-models.js, public/js/translate-engine.js):
// free, without a limit, and nothing is sent anywhere. What they can't do — a language there is no model for, or one that is still downloading — they ask POST /api/translate for, and
// this hands it to a translation service:
//   MyMemory         the default: free and without a key, but only some 5,000 characters a day per server (50,000 with MYMEMORY_EMAIL)
//   DeepL            with DEEPL_API_KEY (its free plan has 500,000 characters a month)
//   LibreTranslate   with LIBRETRANSLATE_URL: a server of your own, so no message ever leaves your machines
// TRANSLATE=off switches it all off, TRANSLATE=local only the services (then nothing ever leaves people's devices). Only the text goes to the service: not who wrote it, who asked, or from where. Translations are kept in memory, so a text that many
// people read is translated once.
import { ENV, ApiError, bad, sha } from './core.js';
import { plan } from './translate-models.js';
import { baseLang, bareText, detect } from '../public/js/lang-detect.js';

const OFF = /^(off|0|false|no|local)$/i.test(ENV.TRANSLATE || '');
const LIBRE = String(ENV.LIBRETRANSLATE_URL || '').replace(/\/+$/, '');
const DEEPL = ENV.DEEPL_API_KEY ? (ENV.DEEPL_API_URL || (/:fx$/.test(ENV.DEEPL_API_KEY) ? 'https://api-free.deepl.com' : 'https://api.deepl.com')) : '';
const MYMEMORY = ENV.MYMEMORY_URL || 'https://api.mymemory.translated.net';
/** Which service translates: shown in Settings → Translate, so people know where the text goes. */
export const translator = () => (OFF ? null : LIBRE ? 'LibreTranslate' : DEEPL ? 'DeepL' : 'MyMemory');

const CODE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/; const KEEP = 6000;
const cache = new Map();   // "to|text" (hashed) → { text, from }: the most recently used ones
const running = new Map();   // the same key → the request that is on its way
let quiet = 0; let why = '';   // after the service says the day's share is used up it isn't asked again for a while

const trouble = (message, code = 'translate_failed', status = 502) => new ApiError(status, message, code);
const usedUp = (minutes) => { quiet = Date.now() + minutes * 60_000; why = 'Translations are used up for now. Try again later.'; return trouble(why, 'translate_quota', 503); };
const unescape = (s) => String(s).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff))).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function call(url, init = {}) {
  let res; try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }); } catch { throw trouble('The translation service didn’t answer. Try again in a moment.'); }
  const body = await res.json().catch(() => null);
  if (res.status === 429 || res.status === 456) throw usedUp(res.status === 456 ? 360 : 10);
  if (res.status === 401 || (res.status === 403 && !body)) throw trouble('The translation service refused this server’s key.', 'translate_failed');
  if (!res.ok || !body) throw trouble('The translation service couldn’t translate that. Try again in a moment.');
  return body;
}

/* ------------------------------------------------------------ the services: (texts, to) → [{ text, from }] */
/** Pieces of at most `max` bytes, cut between sentences or words. */
function pieces(text, max = 470) {
  const out = []; let cur = ''; const size = (s) => Buffer.byteLength(s);
  for (const part of text.match(/[^.!?。！？…\n]+[.!?。！？…\n]*\s*|[.!?。！？…\n]+\s*/gu) || [text]) {
    for (const bit of size(part) > max ? part.match(/\S+\s*|\s+/gu) : [part]) {
      for (const b of size(bit) > max ? bit.match(/.{1,110}/gsu) : [bit]) { if (cur && size(cur + b) > max) { out.push(cur); cur = ''; } cur += b; }
    }
  }
  if (cur) out.push(cur); return out;
}
async function myMemory(texts, to, force) {
  const target = { zh: 'zh-CN', 'zh-Hant': 'zh-TW', pt: 'pt-BR' }[to] || to;
  return pool(texts, 4, async (text) => {
    if (quiet > Date.now()) throw trouble(why, 'translate_quota', 503);
    let from = detect(text); if (force && baseLang(from) === baseLang(to)) from = null;   // (our guess says it needs no translating, the person says it does: let the service look)
    const pair = `${from === 'zh' ? 'zh-CN' : from || 'Autodetect'}|${target}`; let found = from; const done = [];
    for (const piece of pieces(text)) {
      const q = new URLSearchParams({ q: piece.trim(), langpair: pair }); if (ENV.MYMEMORY_EMAIL) q.set('de', ENV.MYMEMORY_EMAIL);
      const r = await call(`${MYMEMORY}/get?${q}`); const said = String(r.responseDetails || ''); const answer = String(r.responseData?.translatedText || '');
      if (r.quotaFinished || /MYMEMORY WARNING|USED ALL AVAILABLE/i.test(answer + said)) throw usedUp(60);
      if (/DISTINCT LANGUAGES/i.test(answer + said)) return { text, from: to };   // it is in that language already
      if (String(r.responseStatus) !== '200' || !answer) throw trouble(/INVALID|NOT SUPPORTED/i.test(said + answer) ? 'That language isn’t available here.' : 'The translation service couldn’t translate that. Try again in a moment.');
      found ||= r.responseData.detectedLanguage || null; done.push(unescape(answer) + (/\s+$/.exec(piece)?.[0] || ''));
    }
    return { text: done.join('').trim(), from: found };
  });
}
async function deepL(texts, to) {
  const target = { en: 'EN-US', pt: 'PT-BR', zh: 'ZH-HANS', 'zh-Hant': 'ZH-HANT', no: 'NB' }[to] || to.toUpperCase();
  const r = await call(`${DEEPL}/v2/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `DeepL-Auth-Key ${ENV.DEEPL_API_KEY}` }, body: JSON.stringify({ text: texts, target_lang: target }) });
  return (r.translations || []).map((x) => ({ text: x.text, from: x.detected_source_language?.toLowerCase() || null }));
}
async function libre(texts, to) {
  const r = await call(`${LIBRE}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: texts, source: 'auto', target: { 'zh-Hant': 'zt' }[to] || to, format: 'text', ...(ENV.LIBRETRANSLATE_KEY ? { api_key: ENV.LIBRETRANSLATE_KEY } : null) }) });
  return texts.map((_, i) => ({ text: r.translatedText?.[i], from: r.detectedLanguage?.[i]?.language || null }));
}
const service = LIBRE ? libre : DEEPL ? deepL : myMemory;

/** Runs `job` over a list, `n` at a time. One that fails gives its error instead of a result, so the others still count. */
async function pool(list, n, job) {
  const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const at = i++; try { out[at] = await job(list[at]); } catch (e) { out[at] = { error: e }; } } }));
  return out;
}

/** [texts] → [{ text, from } or { error }], from memory where it can. */
async function translate(texts, to, force) {
  const keys = texts.map((x) => sha(`${to}|${x}`)); const need = new Map(); const done = [];
  keys.forEach((k, i) => {
    if (cache.has(k)) { const hit = cache.get(k); cache.delete(k); cache.set(k, hit); return; }
    const text = texts[i]; const from = detect(text);
    if (!/\p{L}/u.test(bareText(text)) || (!force && from && baseLang(from) === baseLang(to) && !to.includes('-'))) { done[i] = { text, from: from || to }; return; }   // nothing to translate in it
    if (!running.has(k)) need.set(k, text);
  });
  if (need.size) {
    const ks = [...need.keys()];
    const all = quiet > Date.now() ? Promise.reject(trouble(why, 'translate_quota', 503)) : service([...need.values()], to, force);
    ks.forEach((k, i) => {
      const one = all.then((r) => { if (r[i]?.error) throw r[i].error; if (typeof r[i]?.text !== 'string' || !r[i].text) throw trouble('The translation service couldn’t translate that. Try again in a moment.'); const v = { text: r[i].text, from: r[i].from }; cache.set(k, v); if (cache.size > KEEP) cache.delete(cache.keys().next().value); return v; })
        .finally(() => running.delete(k));
      one.catch(() => {}); running.set(k, one);
    });
  }
  return Promise.all(keys.map(async (k, i) => { try { return done[i] || cache.get(k) || await running.get(k); } catch (e) { return { error: e }; } }));
}

const spent = new Map();   // person → { n, reset }: how much text they had translated this hour, so one of them can't use up everybody's share
export function mountTranslate(r, { h, limit }) {
  /** Where the files are for translating in the browser: { steps: [{ pair, files }] }, or { steps: null } when that language isn't covered. */
  r.get('/translate/route', limit('trroute', 120, 60_000, (req) => req.user.id), h(async (req, res) => {
    const { from, to } = req.query; if (!CODE.test(String(from)) || !CODE.test(String(to))) throw bad('Choose a language to translate to');
    res.json({ steps: await plan(String(from), String(to)).catch(() => { throw trouble('The translator’s files can’t be reached right now.'); }) });
  }));
  /** { to: "en", texts: ["hola", …], force: someone asked for this very text } → { items: [{ text, from } | null, …], error, code }: null for a text that couldn't be translated, and `error` then says why. */
  r.post('/translate', limit('translate', 90, 60_000, (req) => req.user.id), h(async (req, res) => {
    if (!translator()) throw new ApiError(503, 'Translating is turned off on this server.', 'translate_off');
    const to = String(req.body?.to || ''); const texts = req.body?.texts;
    if (!CODE.test(to)) throw bad('Choose a language to translate to');
    if (!Array.isArray(texts) || !texts.length || texts.length > 50 || texts.some((x) => typeof x !== 'string' || !x.trim() || x.length > 4000)) throw bad('Nothing to translate');
    const size = texts.reduce((n, x) => n + x.length, 0); if (size > 12_000) throw bad('That is too much text at once');
    const now = Date.now(); let s = spent.get(req.user.id); if (!s || s.reset < now) { s = { n: 0, reset: now + 3600_000 }; spent.set(req.user.id, s); if (spent.size > 5000) for (const [k, v] of spent) if (v.reset < now) spent.delete(k); }
    if ((s.n += size) > 60_000) throw new ApiError(429, 'That’s a lot of translating. Try again in a while.', 'rate_limited');
    const out = await translate(texts, to, req.body.force === true); const err = out.find((x) => x.error)?.error;
    if (err && out.every((x) => x.error)) throw err;
    res.json({ items: out.map((x) => (x.error ? null : { text: x.text, from: x.from ? baseLang(x.from) : null })), ...(err ? { error: err.message, code: err.code } : null) });
  }));
}
