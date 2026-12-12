// Orata — the translator itself, in a worker of its own so the page never stutters: Mozilla's Bergamot engine (public/vendor/bergamot-translator.*), the one Firefox uses.
// It gets its language files from this server (server/translate-models.js), keeps them in the browser's storage, and can talk to nothing else: the server sends this
// file with rules that only allow that. A classic worker, because the engine's own script has to be loaded with importScripts.
/* global Module, importScripts */
var Module = {};   // (the engine's script looks for a global by this name)
const BOX = 'orata-translator'; const FILES = 40;   // FILES: at most this many stay in the browser's storage (three or four to a language)
// the engine asks for these by one name and brings them along under another (Firefox has faster ones built in)
const MATH = { int8_prepare_a: 'int8PrepareAFallback', int8_prepare_b: 'int8PrepareBFallback', int8_prepare_b_from_transposed: 'int8PrepareBFromTransposedFallback', int8_prepare_b_from_quantized_transposed: 'int8PrepareBFromQuantizedTransposedFallback',
  int8_prepare_bias: 'int8PrepareBiasFallback', int8_multiply_and_add_bias: 'int8MultiplyAndAddBiasFallback', int8_select_columns_of_b: 'int8SelectColumnsOfBFallback' };

let service = null; let dead = null; let keep = 2;   // dead: why the engine can't be used anymore; keep: how many models stay in memory
const start = () => (service ||= new Promise((resolve, reject) => {
  const stop = (e) => { dead = String(e?.message || e || 'stopped'); reject(new Error(dead)); };
  Module = self.Module = {
    print() {}, printErr() {}, onAbort: stop, onRuntimeInitialized: resolve,
    instantiateWasm(info, accept) {
      const math = Object.fromEntries(Object.entries(MATH).map(([k, n]) => [k, (...a) => Module.asm[n](...a)]));
      WebAssembly.instantiateStreaming(fetch('/vendor/bergamot-translator.wasm'), { ...info, wasm_gemm: math }).then(({ instance }) => accept(instance)).catch(stop); return {};
    },
  };
  try { importScripts('/vendor/bergamot-translator.js'); } catch (e) { stop(e); }
}).then(() => ({ run: new Module.BlockingService({ cacheSize: 0 }) })));

async function file(url) {
  let box = null; try { box = await caches.open(BOX); } catch { /* no storage here (a plain http address): the browser's own cache has to do */ }
  const hit = await box?.match(url); if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url); if (!res.ok) throw new Error(`files ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  try { await box?.put(url, new Response(data, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch { /* full: it is downloaded again next time */ }
  return data;
}
/** Takes away what isn't needed anymore: older versions of these files, and the oldest ones when there are many. */
async function tidy(steps) {
  try {
    const box = await caches.open(BOX); const paths = (await box.keys()).map((r) => new URL(r.url).pathname);
    const old = paths.filter((p) => steps.some((s) => p.startsWith(`/translator/${s.pair}/`) && !s.files.includes(p))); const rest = paths.filter((p) => !old.includes(p));
    for (const p of [...old, ...rest.filter((x) => !steps.some((s) => s.files.includes(x))).slice(0, Math.max(0, rest.length - FILES))]) await box.delete(p);
  } catch { /* no storage */ }
}

const models = new Map();   // "es-en" → the model in memory, the one used last at the end
const memory = (data, align) => { const m = new Module.AlignedMemory(data.length, align); m.getByteArrayView().set(data); return m; };
async function model({ pair, files }) {
  const have = models.get(pair); if (have) { models.delete(pair); models.set(pair, have); return have; }
  const [net, short, ...words] = await Promise.all(files.map(file));
  const vocabs = new Module.AlignedMemoryList(); for (const w of words) vocabs.push_back(memory(w, 64));
  const m = new Module.TranslationModel(['beam-size: 1', 'normalize: 1.0', 'word-penalty: 0', 'cpu-threads: 0', `gemm-precision: ${/intgemm8\.bin/.test(files[0]) ? 'int8shiftAll' : 'int8shiftAlphaAll'}`, 'skip-cost: true', 'alignment: soft', 'quiet: true', 'quiet-translation: true',
    'max-length-break: 128', 'mini-batch-words: 1024', 'workspace: 24', 'max-length-factor: 2.0', ''].join('\n'), memory(net, 256), memory(short, 64), vocabs, null);
  models.set(pair, m); return m;
}
async function ready(steps) {
  const s = await start(); const out = []; for (const st of steps) out.push(await model(st));
  for (const [pair, m] of models) { if (models.size <= Math.max(keep, steps.length)) break; if (!steps.some((x) => x.pair === pair)) { models.delete(pair); m.delete(); } }
  return [s.run, out];
}
async function translate(steps, texts) {
  const [run, use] = await ready(steps); const input = new Module.VectorString(); const options = new Module.VectorResponseOptions();
  for (const x of texts) { input.push_back(x); options.push_back({ qualityScores: false, alignment: false, html: false }); }
  const r = use.length > 1 ? run.translateViaPivoting(use[0], use[1], input, options) : run.translate(use[0], input, options);
  const out = texts.map((_, i) => r.get(i).getTranslatedText()); r.delete(); input.delete(); options.delete(); return out;
}

let last = Promise.resolve();   // one thing at a time
self.onmessage = ({ data: { id, steps, texts, models: n } }) => {
  if (n) keep = n;
  last = last.then(async () => {
    try {
      if (texts) self.postMessage({ id, ok: true, result: await translate(steps, texts) });
      else { await start(); await Promise.all(steps.flatMap((s) => s.files.map(file))); self.postMessage({ id, here: true }); await ready(steps); self.postMessage({ id, ok: true }); tidy(steps); }   // here: the download is done, now the part that takes memory
    } catch (e) { self.postMessage({ id, ok: false, error: String(e?.message || e), dead: !!dead || e instanceof WebAssembly.RuntimeError || e instanceof RangeError }); }
  });
};
