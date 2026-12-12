// Orata — pictures, quickly. Two addresses hand out small copies instead of full-size files:
//   /thumbs/<width>/<upload>      an uploaded picture (profile pictures, server icons, pictures in chat), as a light WebP. Animated GIFs keep moving.
//   /ext/<width>?u=<address>      a picture that lives on Discord, KLIPY, Tenor or YouTube, fetched and kept by this server. That way it also loads where those sites are
//                                 blocked (school, work), and a Discord profile picture that was changed since (its old address is gone) comes back as the current one.
// Every copy is made once and kept in the temp folder; browsers keep theirs for 30 days. Only the sites listed here are ever fetched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ENV, UPLOAD_DIR, db, remoteFiles, restoreUpload, sha } from './core.js';
import { currentAvatar } from './discord.js';

const QUALITY = { 96: 80, 256: 80, 480: 55, 960: 80 };   // width → WebP quality (480: the lighter pictures of Lite mode and Settings → Performance)
const DIR = path.join(os.tmpdir(), 'orata-thumbs');
const NAME = /^[A-Za-z0-9_.-]{1,120}\.(png|jpe?g|gif|webp|avif)$/i;
const MAX_PIXELS = 50_000_000;
const KEEP_BYTES = 500 * 1024 * 1024;   // past this the copies used longest ago go
const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref());
const exists = (f) => fs.existsSync(f);
fs.mkdirSync(DIR, { recursive: true });

/* ---------------------------------------------------------------- making a copy */
// Two at a time: resizing works on the same few threads that read files from disk, and everything else must keep flowing. A copy someone is waiting for goes before one made ahead of time.
const urgent = []; const idle = []; let running = 0;
function pump() {
  while (running < 2) {
    const job = urgent.shift() || idle.shift(); if (!job) return;
    running++; job().finally(() => { running--; pump(); });
  }
}
const queued = (fn, ahead) => new Promise((resolve, reject) => { (ahead ? idle : urgent).push(() => fn().then(resolve, reject)); pump(); });

const making = new Map();   // copies being made right now: everyone who asks for one meanwhile waits for the same work
function once(key, fn) {
  let p = making.get(key);
  if (!p) { p = fn().finally(() => making.delete(key)); making.set(key, p); }
  return p;
}
let seq = 0;
/** Writes the small copy of `src` to `out`. It is written aside and then renamed, so nobody is ever sent half a picture. */
async function shrink(src, out, w) {
  const tmp = `${out}.${process.pid}.${++seq}.tmp`;
  const data = await fs.promises.readFile(src);   // (read first: given the path, sharp keeps the file open, and on Windows an open upload can't be deleted)
  const make = (animated) => {
    const img = sharp(data, { animated, limitInputPixels: MAX_PIXELS, sequentialRead: animated });
    return (animated ? img : img.rotate()).resize({ width: w, withoutEnlargement: true }).webp({ quality: QUALITY[w], effort: animated ? 2 : 4 }).toFile(tmp);
  };
  try {
    const moving = ((await sharp(data).metadata()).pages || 1) > 1;
    let kept = false;
    if (!moving) await make(false);
    else await make(true).catch(async () => { if (w === 480) await make(false); else kept = true; });   // too many frames to redo: Lite mode gets a still, everyone else the GIF itself
    if (!kept && (w === 480 || fs.statSync(tmp).size < data.length)) fs.renameSync(tmp, out);
    else { fs.writeFileSync(tmp, data); fs.renameSync(tmp, out); }   // it was light already: the picture as it is
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* never written */ } throw e; }
}

const typeOf = (file) => {
  const b = Buffer.alloc(12); const fd = fs.openSync(file, 'r'); try { fs.readSync(fd, b, 0, 12, 0); } finally { fs.closeSync(fd); }
  if (b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 3) === 'GIF') return 'image/gif';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  return b.toString('latin1', 4, 8) === 'ftyp' ? 'image/avif' : 'image/png';
};
function serve(res, file, seconds = 2592000) {
  res.set({ 'Cache-Control': `public, max-age=${seconds}${seconds > 86400 ? ', immutable' : ''}`, 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.type(typeOf(file)).sendFile(file);
}
const missing = (res) => res.status(404).set('Cache-Control', 'public, max-age=30').end();

/* ---------------------------------------------------------------- uploads */
const thumbFile = (w, name) => path.join(DIR, `${w}-${name}.b.webp`);
function thumbOf(w, name, ahead = false) {
  const out = thumbFile(w, name);
  return once(out, async () => {
    if (exists(out)) return out;
    const src = path.join(UPLOAD_DIR, name);
    if (remoteFiles) await restoreUpload(name);   // with Postgres or R2 the disk is only a cache
    if (!exists(src)) return null;
    await queued(() => shrink(src, out, w), ahead);
    return out;
  });
}
/** Makes the copies of a picture that was just uploaded before anyone asks for them: a small square one is a profile picture or an icon, anything else goes in a chat
 *  (where a light file is shown as it is: chatPic in public/js/lite.js). */
export async function warmUpload(name) {
  if (!NAME.test(name)) return;
  try {
    const file = path.join(UPLOAD_DIR, name); const data = await fs.promises.readFile(file); const m = await sharp(data).metadata();
    const widths = m.width <= 512 && m.width === (m.pageHeight || m.height) ? [96, 256] : data.length < 150_000 ? [] : [96, 960];
    for (const w of widths) await thumbOf(w, name, true);
  } catch { /* not a picture after all: it is served as it is */ }
}
/** Once, when the server starts: the profile pictures and server icons, so the first people in don't wait for them. Not from a Postgres database: reading them all back would use up a free plan's traffic. */
async function warmFaces() {
  if (remoteFiles && !ENV.R2_BUCKET) return;
  const urls = [...Object.values(db.servers).map((s) => s.icon), ...Object.values(db.users).filter((u) => !u.deleted).map((u) => u.avatar)];
  const names = [...new Set(urls.filter((u) => typeof u === 'string' && u.startsWith('/uploads/')).map((u) => u.slice(9)))].filter((n) => NAME.test(n)).slice(0, 300);
  for (const n of names) await thumbOf(96, n, true).catch(() => {});
}

/* ---------------------------------------------------------------- pictures from elsewhere */
const HOSTS = /^(cdn\.discordapp\.com|media\.discordapp\.net|images-ext-\d+\.discordapp\.net|([a-z0-9-]+\.)*klipy\.com|(media\d*|c)\.tenor\.com|(lh|yt)\d\.googleusercontent\.com|yt\d\.ggpht\.com|i\d?\.ytimg\.com)$/i;
const FAKE = ENV.DISCORD_API ? new URL(ENV.DISCORD_API).origin : null;   // the self-test's fake Discord
const MAX_BYTES = 20 * 1024 * 1024;
const allowed = (u) => (u.protocol === 'https:' && !u.port && HOSTS.test(u.hostname)) || (!!FAKE && u.origin === FAKE);
const failed = new Map();   // address → when it last failed, so a dead one isn't asked for again and again
let fetching = 0;

async function download(address) {
  let u = new URL(address);
  for (let hop = 0; hop < 3; hop++) {
    if (!allowed(u)) return null;
    const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(12_000), headers: { accept: 'image/webp,image/*;q=0.8' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { u = new URL(res.headers.get('location'), u); continue; }
    if (!res.ok || !/^image\/(png|jpe?g|webp|gif|avif)\b/i.test(res.headers.get('content-type') || '') || Number(res.headers.get('content-length') || 0) > MAX_BYTES) { res.body?.cancel().catch(() => {}); return null; }
    const chunks = []; let total = 0;
    for await (const c of res.body) { total += c.length; if (total > MAX_BYTES) return null; chunks.push(c); }
    return total ? Buffer.concat(chunks) : null;
  }
  return null;
}
const DISCORD_FACE = /^\/(?:avatars|guilds\/\d+\/users)\/(\d{15,22})\//;
/** A picture's bytes. A Discord profile picture whose address is gone (they changed it) comes back as the one they have now, or Discord's default one (`stand`: it stands in for another). */
async function fetchPicture(address) {
  const buf = await download(address).catch(() => null); if (buf) return { buf };
  const u = new URL(address); const id = DISCORD_FACE.exec(u.pathname)?.[1];
  if (!id) return {};
  const now = await currentAvatar(id).catch(() => null);
  const on = (url) => (FAKE ? url.replace('https://cdn.discordapp.com', FAKE) : url);
  const fresh = now && on(now) !== address ? await download(on(now)).catch(() => null) : null;
  return { stand: true, buf: fresh || await download(on(`https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`)).catch(() => null) };
}
const asks = new Map();   // visitor → { n, at }: pictures fetched for them this minute
function tooMany(ip) {
  const now = Date.now(); if (asks.size > 5000) asks.clear();
  const a = asks.get(ip); if (!a || now - a.at > 60_000) { asks.set(ip, { n: 1, at: now }); return false; }
  return ++a.n > 300;
}
const DAY = 86400_000;
function outsideOf(w, address, ip) {
  const out = path.join(DIR, `ext-${w}-${sha(address)}.webp`); const stand = `${out}.day.webp`;   // .day: a stand-in, looked up again tomorrow
  if (exists(out)) return out;
  if (exists(stand) && Date.now() - fs.statSync(stand).mtimeMs < DAY) return stand;
  if (tooMany(ip)) return null;
  return once(out, async () => {
    if (Date.now() - (failed.get(address) || 0) < 120_000) return null;
    for (let i = 0; fetching >= 12 && i < 100; i++) await sleep(100);
    fetching++; let got;
    try { got = await fetchPicture(address); } finally { fetching--; }
    if (!got.buf) { if (failed.size > 2000) failed.clear(); failed.set(address, Date.now()); return null; }
    const src = `${out}.src`; const to = got.stand ? stand : out; fs.writeFileSync(src, got.buf);
    try { await queued(() => shrink(src, to, w)); } finally { try { fs.unlinkSync(src); } catch { /* already gone */ } }
    return to;
  });
}

/* ---------------------------------------------------------------- housekeeping */
function prune() {
  try {
    const files = fs.readdirSync(DIR).map((n) => { const f = path.join(DIR, n); const s = fs.statSync(f); return { f, size: s.size, at: Math.max(s.mtimeMs, s.atimeMs) }; }).sort((a, b) => a.at - b.at);
    let total = files.reduce((n, x) => n + x.size, 0);
    for (const x of files) { if (total <= KEEP_BYTES) break; fs.unlinkSync(x.f); total -= x.size; }
  } catch { /* someone else is tidying the temp folder: next time */ }
}

export function mountMedia(app) {
  app.get('/thumbs/:w/:name', async (req, res) => {
    const w = Number(req.params.w); const name = String(req.params.name);
    if (!QUALITY[w] || !NAME.test(name)) return missing(res);
    try {
      const out = thumbFile(w, name); if (exists(out)) return serve(res, out);
      const made = thumbOf(w, name); made.catch(() => {});
      // redoing a long GIF takes a while: whoever asks first gets the GIF itself, and the light copy is there for the next one
      const file = await Promise.race([made, sleep(/\.gif$/i.test(name) ? 1500 : 10_000).then(() => 'slow')]);
      const src = path.join(UPLOAD_DIR, name);
      if (file === 'slow') return exists(src) ? serve(res, src, 60) : missing(res);
      return file ? serve(res, file) : missing(res);
    } catch { const src = path.join(UPLOAD_DIR, name); return exists(src) ? serve(res, src, 3600) : missing(res); }   // a picture that can't be redone is sent as it is
  });
  app.get('/ext/:w', async (req, res) => {
    const w = Number(req.params.w); const address = String(req.query.u || '');
    let u; try { u = new URL(address); } catch { return missing(res); }
    if (!QUALITY[w] || address.length > 1000 || !allowed(u)) return missing(res);
    try { const file = await outsideOf(w, address, req.ip); return file ? serve(res, file, DISCORD_FACE.test(u.pathname) ? 86400 : undefined) : missing(res); } catch { return missing(res); }
  });
  setTimeout(() => { prune(); warmFaces(); }, 3000).unref();
  setInterval(prune, 6 * 3600_000).unref();
}
