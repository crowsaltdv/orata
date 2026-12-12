// Orata — the page's side of the translator Orata brings along (translate-worker.js): it works in every browser, has no limit and needs no account, and no message leaves the
// device. A language is downloaded the first time it is needed (about 15 to 40 MB) and stays in the browser; until it is there the server's translation service helps out.
import { ls } from '/js/lib.js';
import { state } from '/js/store.js';
import { api } from '/js/api.js';

const PHONE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
const DAY = 24 * 3600_000; const soon = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, Math.max(0, ms), null))]);
let broken = false; let deaths = 0;
/** A device without the memory for it can lose the whole tab while a language loads. That is noted before and crossed out after, so it is left alone there after the second time. */
const crashed = () => { const c = ls('trCrash', null); return !!c && c.n >= 2 && Date.now() - c.at < 7 * DAY; };
let risky = false;
const risk = (on, fine) => { if (on === risky) return; risky = on; const c = ls('trCrash', null) || { n: 0 }; ls('trCrash', null, { n: fine ? 0 : Math.max(0, c.n + (on ? 1 : -1)), at: Date.now() }); };   // fine: it loaded, so what happened before doesn't count anymore
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => risk(false));
/** Whether this device can translate with it. */
export const engineOn = () => !broken && state.translateOwn && typeof Worker === 'function' && typeof WebAssembly === 'object' && !(navigator.deviceMemory < 3) && !crashed();

/* ------------------------------------------------------------------ the worker */
let worker = null; let seq = 0; let idle = 0; const asked = new Map();   // asked: id → { resolve, reject, timer }
function stop(why) { worker?.terminate(); worker = null; clearTimeout(idle); for (const a of asked.values()) { clearTimeout(a.timer); a.reject(new Error(why)); } asked.clear(); risk(false); }
function died() { stop('the translator stopped'); if (++deaths >= 2) broken = true; }
function ask(msg, ms) {
  if (!worker) {
    worker = new Worker('/js/translate-worker.js');
    worker.onerror = () => died();
    worker.onmessage = ({ data: m }) => {
      const a = asked.get(m.id); if (!a) return; if (m.here) { risk(true); return; }
      asked.delete(m.id); clearTimeout(a.timer); risk(false, m.ok); if (m.ok) { a.resolve(m.result ?? true); deaths = 0; } else a.reject(new Error(m.error));
      if (m.dead) died();
    };
  }
  clearTimeout(idle); idle = setTimeout(function rest() { if (asked.size) idle = setTimeout(rest, 60_000); else stop('idle'); }, PHONE ? 60_000 : 5 * 60_000);   // it holds a few hundred MB: not used for a while, it goes (and is back in a second)
  return new Promise((resolve, reject) => { const id = ++seq; asked.set(id, { resolve, reject, timer: setTimeout(() => { if (asked.has(id)) died(); }, ms) }); worker.postMessage({ id, models: PHONE ? 2 : 4, ...msg }); });
}

/* ------------------------------------------------------------------ languages */
const routes = new Map();   // "es>en" → a promise of the files for it, or of null when there is no model
function routeOf(k, from, to) {
  if (!routes.has(k)) routes.set(k, api.get(`/translate/route?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).then((r) => r.steps, () => { setTimeout(() => routes.delete(k), 30_000); return null; }));
  return routes.get(k);
}
const loads = new Map();   // "es>en" → { p: a promise of whether it is ready, done, until: how long a text may wait for it before the service is asked instead }
function load(k, steps) {
  let l = loads.get(k);
  if (!l) {
    l = { done: false, until: Date.now() + 1800 }; loads.set(k, l);
    l.p = ask({ steps }, 10 * 60_000).then(() => { l.done = true; return true; }, () => { setTimeout(() => loads.delete(k), 60_000); return false; });   // (didn't work: tried again in a minute)
  }
  return l;
}
let batch = new Map(); let timer = 0;   // texts of the same moment go together: that is much quicker than one by one
function run(k, steps, text) {
  return new Promise((resolve, reject) => {
    if (!batch.has(k)) batch.set(k, { steps, list: [] }); batch.get(k).list.push({ text, resolve, reject });
    timer ||= setTimeout(() => {
      timer = 0; const all = batch; batch = new Map();
      for (const { steps: st, list } of all.values()) for (let i = 0; i < list.length; i += 16) { const part = list.slice(i, i + 16); ask({ steps: st, texts: part.map((x) => x.text) }, 60_000).then((r) => part.forEach((x, n) => x.resolve(r[n])), (e) => part.forEach((x) => x.reject(e))); }
    }, 15);
  });
}
/** → { text, from }, or null when it can't (no such language, not here yet). With `wait` it waits for the download, however long that takes. */
export async function byEngine(text, from, to, wait = false) {
  if (!engineOn() || (navigator.connection?.saveData && !wait)) return null;
  try {
    const k = `${from}>${to}`; const steps = await routeOf(k, from, to); if (!steps) return null;
    const l = load(k, steps); if (!l.done && !(await (wait ? l.p : soon(l.p, l.until - Date.now())))) return null;
    const out = await run(k, steps, text); return out ? { text: out, from } : null;
  } catch { return null; }
}
