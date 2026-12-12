// Orata — translated messages. Right-click a message → Translate (into the site's language) and Undo translation; Settings → Translate does it for everything you read.
// The translating happens on the device: by the browser itself (Chrome and Edge, once they have the two languages) or by the translator Orata brings along (translate-engine.js),
// so nothing is sent anywhere and there is no limit. Only for a language neither of them has, or has yet, the server asks a translation service (server/translate.js).
// Links, code, @mentions, #channels and emoji are swapped for [[0]], [[1]] … and put back afterwards.
import { useState, useEffect, useRef } from '/js/lib.js';
import { state, set, useSel, toast } from '/js/store.js';
import { api } from '/js/api.js';
import { t, LANGUAGES } from '/js/i18n.js';
import { detect, baseLang, bareText, worthIt } from '/js/lang-detect.js';
import { byEngine, engineOn } from '/js/translate-engine.js';

/* ------------------------------------------------------------------ languages */
/** Every language offered to translate into. */
export const TARGETS = 'en es fr de pt it nl ja ko zh zh-Hant ru tr ar bn bg ca hr cs da et fa fi tl gl el gu he hi hu is id ga kn kk lv lt mk ms ml mr mn ne no pl pa ro sr sk sl so sw sv ta te th uk ur uz vi cy af sq hy az eu ka'.split(' ');
const names = new Map();
/** A language's name in another language: langName('es', 'en') → "Spanish", langName('es', 'es') → "español". */
export function langName(code, into = siteLang()) {
  if (!code) return ''; const k = `${into}|${code}`;
  if (!names.has(k)) { let n = code; try { n = new Intl.DisplayNames([into], { type: 'language' }).of(code) || code; } catch { /* an old browser: the code */ } names.set(k, n.charAt(0).toLocaleUpperCase(into) + n.slice(1)); }
  return names.get(k);
}
// names browsers often don't have in the language itself
const NATIVE = { sq: 'Shqip', hy: 'Հայերեն', eu: 'Euskara', gl: 'Galego', ka: 'ქართული', cy: 'Cymraeg', is: 'Íslenska', ga: 'Gaeilge', kk: 'Қазақ тілі', mk: 'Македонски', mn: 'Монгол', ne: 'नेपाली', so: 'Soomaali', az: 'Azərbaycanca', uz: 'O‘zbekcha', tl: 'Filipino', 'zh-Hant': '繁體中文' };
export const nativeName = (code) => LANGUAGES.find((l) => l.code === code)?.native || NATIVE[code] || langName(code, code);
export const siteLang = (s = state) => s.settings.lang || 'en';
/** The language everything is translated into by itself: the site's, unless another one was picked. */
export const readLang = (s = state) => { const to = s.settings.translate?.to; return to && to !== 'site' ? to : siteLang(s); };

/* ------------------------------------------------------------------ on the device (Chrome, Edge) */
const soon = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, Math.max(0, ms), null))]);
/** Whether this browser really translates by itself. Some have the feature but never answer, so it only counts once it did; until then the server translates. */
export let onDevice = false;
if (typeof self !== 'undefined' && 'Translator' in self) soon(Promise.resolve().then(() => self.Translator.availability({ sourceLanguage: 'es', targetLanguage: 'en' })), 5000).then((is) => { onDevice = !!is && is !== 'unavailable'; }, () => {});
const made = new Map();   // "es>en" → { tr: the browser's translator once it is there, p: the promise of it, until: how long it is worth waiting for }
function deviceTranslator(from, to) {
  const k = `${from}>${to}`; let e = made.get(k);
  if (!e) {
    e = { tr: null, until: Date.now() + 900 }; made.set(k, e);
    e.p = (async () => {
      const pair = { sourceLanguage: from, targetLanguage: to }; const is = await self.Translator.availability(pair);
      if (is === 'unavailable' || (is !== 'available' && navigator.connection?.saveData)) return null;
      return (e.tr = await self.Translator.create(pair));   // the first time the browser downloads the languages, which takes a while: the server translates until it has them
    })().catch(() => { made.delete(k); return null; });
  }
  return e.tr || soon(e.p, e.until - Date.now());
}
let detector = null;
const deviceDetector = () => (detector ||= (async () => ('LanguageDetector' in self && await self.LanguageDetector.availability() === 'available' ? self.LanguageDetector.create() : null))().catch(() => null));
async function byDevice(text, to) {
  if (!onDevice) return null;
  try {
    let from = detect(text);
    if (!from) { const best = (await (await soon(deviceDetector(), 900))?.detect(text.replace(/\[\[\d+\]\]/g, ' ')))?.[0]; if (best?.confidence > 0.6) from = best.detectedLanguage; }
    if (!from || from === 'und' || baseLang(from) === baseLang(to)) return null;
    const tr = await deviceTranslator(from, to); if (!tr) return null;
    const out = await soon(tr.translate(text), 8000); return out ? { text: out, from: baseLang(from) } : null;
  } catch { return null; }
}

/* ------------------------------------------------------------------ by the server, many texts at once */
let batch = []; let timer = 0; let pausedTill = 0; let paused = null;   // paused: the service has nothing left for now, so reading on doesn't keep asking
function byServer(text, to, force) {
  if (!state.translator) return Promise.reject(new Error(t('Couldn’t translate this.')));
  if (!force && pausedTill > Date.now()) return Promise.reject(paused);
  return new Promise((resolve, reject) => { batch.push({ text, to, force, resolve, reject }); timer ||= setTimeout(flush, 30); });
}
function flush() {
  timer = 0; const all = batch; batch = [];
  while (all.length) {
    const { to, force } = all[0]; const part = []; let size = 0;
    for (let i = 0; i < all.length && part.length < 40;) { const x = all[i]; if (x.to === to && x.force === force && (!part.length || size + x.text.length <= 9000)) { size += x.text.length; part.push(x); all.splice(i, 1); } else i++; }
    api.post('/translate', { to, texts: part.map((x) => x.text), force }).then((r) => {
      const err = r.error && Object.assign(new Error(r.error), { code: r.code }); if (err) hold(err);
      part.forEach((x, i) => (r.items[i] ? x.resolve(r.items[i]) : x.reject(err || new Error(t('Couldn’t translate this.')))));
    }, (e) => { hold(e); for (const x of part) x.reject(e); });
  }
}
function hold(e) {
  if (!['translate_quota', 'translate_off', 'rate_limited'].includes(e.code)) return;
  pausedTill = Date.now() + (e.code === 'rate_limited' ? 60_000 : 10 * 60_000); paused = e;
}

let toldTill = 0;
/** Reading on with nothing left to translate with: said once, not for every message. */
const tell = (e) => { if (e !== paused || toldTill > Date.now() || !state.settings.translate?.auto) return; toldTill = pausedTill; toast(e.message, 'info', 5000); };

/* ------------------------------------------------------------------ a whole message */
const KEEP = /(?:[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}][\u{1F3FB}-\u{1F3FF}\u200D\uFE0F]*)+|```[\s\S]*?```|(`{1,2})(?!`)[\s\S]*?[^`]\1(?!`)|\[[^\]\n]{1,200}\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>]+|<(?:@[!&]?|#|a?:[A-Za-z0-9_]{2,32}:|t:)\d+(?::\w)?>|(?<![\p{L}\p{N}])@(?:everyone|here)\b|\[\[\d+\]\]/gu;
const LEAD = /^\s*(?:(?:>>>|>|#{1,3}|-#|[-*]|\d{1,3}[.)])\s+)*/;
const EDGE_A = /^(?:\[\[\d+\]\]|\s)*/; const EDGE_B = /(?:\[\[\d+\]\]|\s)*$/;
/** Formatting that came back with spaces inside ("** bold **") is pulled together again, or it would show as stars. */
function tidy(out, src) {
  for (const mk of ['***', '**', '__', '~~', '||']) { if (!src.includes(mk)) continue; const q = mk.replace(/[*|]/g, '\\$&'); out = out.replace(new RegExp(`${q}[ \\t]*(\\S(?:[^\\n]*?\\S)?)[ \\t]*${q}`, 'g'), `${mk}$1${mk}`); }
  return out;
}
const lines = new Map(); const whole = new Map(); const going = new Map();   // "to|text" → its translation: line by line, whole messages, and the ones on their way
const remember = (map, k, v, max) => { map.set(k, v); if (map.size > max) map.delete(map.keys().next().value); return v; };
async function line(text, to, force) {
  const k = `${to}|${text}`; if (lines.has(k)) return lines.get(k);
  const from = detect(text); const own = (wait) => (from && baseLang(from) !== baseLang(to) ? byEngine(text, from, to, wait) : null);
  let r = await byDevice(text, to); if (!r && (!state.translator || state.translator === 'MyMemory')) r = await own(false);   // (a service the server's owner set up, such as DeepL, goes first)
  if (!r) try { r = await byServer(text, to, force); } catch (e) { r = await own(true); if (!r) { if (!force) tell(e); throw e; } }
  return remember(lines, k, r, 6000);
}
/** → { text, from, same }: same when it was in that language already. Asked again for the same text it answers from memory. */
export function translateText(src, to, force = false) {
  const k = `${to}|${src}`; if (whole.has(k)) return Promise.resolve(whole.get(k)); if (going.has(k)) return going.get(k);
  const p = (async () => {
    const kept = []; const bare = src.replace(KEEP, (x) => { kept.push(x); return `[[${kept.length - 1}]]`; }); const from = {};
    const out = await Promise.all(bare.split('\n').map(async (row) => {
      const lead = LEAD.exec(row)[0]; const rest = row.slice(lead.length); const a = EDGE_A.exec(rest)[0]; const b = EDGE_B.exec(rest.slice(a.length))[0]; const core = rest.slice(a.length, rest.length - b.length); if (!/\p{L}/u.test(bareText(core))) return row;   // (emoji and links at either end stay where they are)
      const r = await line(core, to, force); const f = r.from || '?'; from[f] = (from[f] || 0) + core.length;
      const had = core.match(/\[\[\d+\]\]/g) || []; let txt = tidy(r.text, core).replace(/\[\s*\[\s*(\d+)\s*\]\s*\]/g, '[[$1]]');
      for (const x of had) if (!txt.includes(x)) txt += ` ${x}`;   // a link or mention the translator lost goes at the end
      return lead + a + txt + b;
    }));
    const seen = new Set(); const text = out.join('\n').replace(/\[\[(\d+)\]\]/g, (x, n) => { if (kept[n] === undefined || seen.has(n)) return ''; seen.add(n); return kept[n]; });
    const main = Object.entries(from).sort((a, b) => b[1] - a[1])[0]?.[0]; const flat = (s) => s.toLowerCase().replace(/[\s\p{P}]+/gu, '');
    return remember(whole, k, { text, from: main && main !== '?' ? main : null, same: !main || baseLang(main) === baseLang(to) && !to.includes('-') || flat(text) === flat(src) }, 2000);
  })().finally(() => going.delete(k));
  going.set(k, p); return p;
}
const worth = new Map();
const worthy = (text, to) => { if (!text) return false; const k = `${to}|${text}`; return worth.has(k) ? worth.get(k) : remember(worth, k, worthIt(text, to), 4000); };

/** Translations of some texts for a component, as they come in: { txt(original) → translated (or the original until it is there), busy, error, again() }. */
function useTexts(texts, { on, to, force = false }) {
  const [, redraw] = useState(0); const [error, setError] = useState(null); const [turn, setTurn] = useState(0);
  const list = on ? texts.filter(Boolean) : []; const missing = list.filter((x) => !whole.has(`${to}|${x}`));
  useEffect(() => {
    setError(null); if (!missing.length) return undefined; let live = true;
    Promise.all(missing.map((x) => translateText(x, to, force))).then(() => live && redraw((n) => n + 1), (e) => live && setError(e));
    return () => { live = false; };
  }, [on ? `${to}|${force}|${turn}|${list.join('\u0001')}` : '']);
  const got = list.map((x) => whole.get(`${to}|${x}`)).filter((x) => x && !x.same);
  return { txt: (s) => { const r = on && s ? whole.get(`${to}|${s}`) : null; return r && !r.same ? r.text : s; }, busy: !!missing.length && !error, error: missing.length ? error : null, again: () => setTurn(turn + 1), changed: got.length > 0, from: got.find((x) => x.from)?.from || null };
}
/** Any text on the page (a topic, a post's title, a bio): translated when Settings → Translate says so, as it is otherwise. */
export function useTranslated(text) {
  const auto = useSel((s) => !!s.settings.translate?.auto); const to = useSel(readLang);
  return useTexts([text], { on: auto && worthy(text, to), to }).txt(text);
}

/* ------------------------------------------------------------------ messages */
/** The words of a message: what was written, what was forwarded with it, a poll's question and answers. */
const partsOf = (m) => (m.type && m.type !== 'default' ? [] : [m.content, m.forward?.content, m.poll?.question, ...(m.poll?.answers || []).map((a) => a.text)].filter((x) => x && /\p{L}/u.test(bareText(x))));
const isAuto = (m, s = state) => !!s.settings.translate?.auto && m.authorId !== s.me?.id && !m.pending && !m.failed;
const setOver = (id, v) => set({ trOver: { ...state.trOver, [id]: v } });   // what was chosen for one message: 'on' (right-click → Translate), 'off' (undone), or nothing: as the settings say
/** The right-click menu's entry, or null when there is nothing in the message to translate. */
export function translateItem(m) {
  const parts = partsOf(m); if (!parts.length || m.pending || (!state.translator && !onDevice && !engineOn())) return null;
  const over = state.trOver?.[m.id]; const to = readLang(); const auto = isAuto(m) && parts.some((x) => worthy(x, to));
  if (over === 'on' || (auto && over !== 'off' && parts.some((x) => { const r = whole.get(`${to}|${x}`); return r && !r.same; }))) return { label: t('Undo Translation'), icon: 'undo', onClick: () => setOver(m.id, auto || over !== 'on' ? 'off' : null) };
  return { label: t('Translate to {lang}', { lang: nativeName(auto ? to : siteLang()) }), icon: 'languages', onClick: () => setOver(m.id, auto ? null : 'on') };
}

let watcher = null; const onSeen = new WeakMap();
const whenSeen = (el, cb) => { watcher ||= new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { watcher.unobserve(e.target); onSeen.get(e.target)?.(); } }, { rootMargin: '250px 0px' }); onSeen.set(el, cb); watcher.observe(el); return () => watcher.unobserve(el); };
/** What a message shows: { ref (for its element), txt(original), note }. note: the line under it ({ busy | error | from, undo, redo, again }), null when there is nothing to say. */
export function useMessageTranslation(m) {
  const ref = useRef(null); const [seen, setSeen] = useState(false);
  const over = useSel((s) => s.trOver?.[m.id]); const site = useSel(siteLang); const mine = useSel(readLang); const auto = useSel((s) => isAuto(m, s));
  const force = over === 'on'; const to = force ? site : mine; const parts = force || auto ? partsOf(m) : [];
  const wanted = force ? parts : auto ? parts.filter((x) => worthy(x, to)) : []; const on = wanted.length > 0 && over !== 'off';
  useEffect(() => (on && !force && !seen && ref.current ? whenSeen(ref.current, () => setSeen(true)) : undefined), [on, force, seen]);   // by itself only what you get to see is translated
  const r = useTexts(wanted, { on: on && (force || seen), to, force });
  useEffect(() => { if (force && !r.busy && !r.error && !r.changed) { setOver(m.id, null); toast(t('This message is already in {lang}.', { lang: nativeName(to) }), 'info'); } }, [force, r.busy, r.error, r.changed]);
  const undo = () => setOver(m.id, auto ? 'off' : null);
  const note = force && r.busy ? { busy: true } : force && r.error ? { error: r.error.message, undo, again: r.again } : on && r.changed ? { from: r.from, undo } : over === 'off' && wanted.length ? { redo: () => setOver(m.id, null) } : null;
  return { ref, txt: r.txt, note };
}
