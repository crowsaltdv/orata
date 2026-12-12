// Orata self-test for the language files of the built-in translator (server/translate-models.js): which model is picked, the way through English, downloading once, and what
// happens when a download is cut off, damaged or not available. Uses a stand-in for Mozilla's storage.  Runs with the other suites:  npm test
import './selftest-env.js';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

let pass = 0; let fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗', name, extra); } };
const fails = (p) => p.then(() => false, () => true);

const body = (p) => Buffer.from(`contents of ${p}`); const sum = (p) => crypto.createHash('sha256').update(body(p)).digest('hex');
const entry = (pair, v, over = {}) => { const f = (n) => `models/${pair}/${v}/exported/${n}.gz`; return { architecture: 'base-memory', releaseStatus: 'Release', files: { model: { path: f('model.bin'), uncompressedHash: sum(f('model.bin')) }, lexicalShortlist: { path: f('lex.bin') }, vocab: { path: f('vocab.spm') } }, ...over }; };
const split = entry('en-ja', 'v1'); split.files.srcVocab = { path: 'models/en-ja/v1/exported/srcvocab.spm.gz' }; split.files.trgVocab = { path: 'models/en-ja/v1/exported/trgvocab.spm.gz' }; delete split.files.vocab;
const evil = entry('xx-en', 'v1'); evil.files.vocab.path = 'models/../../secrets/x.gz';
const damaged = entry('it-en', 'v1'); damaged.files.model.uncompressedHash = '0'.repeat(64);
const LIST = { models: { 'es-en': [entry('es-en', 'small', { architecture: 'tiny' }), entry('es-en', 'big')], 'en-fr': [entry('en-fr', 'v1')], 'en-ja': [split], 'hbs-en': [entry('hbs-en', 'v1')], 'zh_hant-en': [entry('zh_hant-en', 'v1')],
  'ru-en': [entry('ru-en', 'desk', { architecture: 'base', releaseStatus: 'Release Desktop' }), entry('ru-en', 'phone', { releaseStatus: 'Release Android' })], 'az-en': [entry('az-en', 'v1', { releaseStatus: 'Nightly' })], 'xx-en': [evil], 'it-en': [damaged] } };
let asked = []; let down = false;
const host = http.createServer((req, res) => { asked.push(req.url); if (down) return res.writeHead(503).end(); if (req.url === '/db/models.json') return res.end(JSON.stringify(LIST)); setTimeout(() => res.end(gzipSync(body(req.url.slice(1)))), 20); });
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orata-translate-test-')); process.env.ORATE_DATA = dir; process.env.TRANSLATE_MODELS_URL = `http://127.0.0.1:${host.address().port}/`; process.env.TRANSLATE_MODELS_KEEP = '2';
const { models, route, files, plan, mountModels } = await import('./translate-models.js'); const express = (await import('express')).default; const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  console.log('Which languages there are');
  down = true; ok(await fails(models()), 'without the list and without a connection it says so'); down = false;
  const all = await models(); ok(all.has('es-en') && !all.has('az-en') && !all.has('xx-en'), 'only finished models count, and none with a strange address');
  ok(all.get('es-en')[0].path.includes('/big/') && all.get('ru-en')[0].path.includes('/phone/'), 'the fuller model is picked, but not the one that is for desktops only');
  ok(same(await route('es', 'en'), ['es-en']) && same(await route('en', 'fr'), ['en-fr']) && same(await route('es', 'fr'), ['es-en', 'en-fr']), 'other pairs go through English');
  ok(same(await route('zh-Hant', 'en'), ['zh_hant-en']) && same(await route('sr', 'fr'), ['hbs-en', 'en-fr']), 'languages with another name there are found too');
  ok(await route('es', 'xx') === null && await route('az', 'en') === null && await route('en', 'en') === null, 'a language that isn’t covered gives nothing');

  console.log('\nFetching the files');
  asked = []; const [a, b] = await Promise.all([files('es-en'), files('es-en')]);
  ok(asked.length === 3 && same(a, b), 'two people who need a language at once cause one download', `${asked.length}`);
  ok(gunzipSync(fs.readFileSync(a[0])).equals(body('models/es-en/big/exported/model.bin.gz')) && a.length === 3, 'they are in place, the model first');
  asked = []; await files('es-en'); ok(asked.length === 0, 'after that nothing is downloaded again');
  down = true; ok((await files('es-en')).length === 3 && await fails(files('en-fr')), 'with the host away the languages that are here keep working'); down = false;
  ok((await files('en-ja')).length === 4, 'a model with two word lists has both');
  const list = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  ok(await fails(files('it-en')) && !list(path.join(dir, 'translate', 'it-en')).some((n) => n.includes('model')), 'a damaged file is thrown away, not kept');
  ok(await fails(files('../..')), 'nonsense is refused');

  console.log('\nHanding them to browsers');
  const app = express(); mountModels(app); const web = app.listen(0, '127.0.0.1'); await new Promise((r) => web.once('listening', r)); const at = `http://127.0.0.1:${web.address().port}`;
  const p = await plan('es', 'ja'); ok(p.length === 2 && p[0].pair === 'es-en' && p[1].files.length === 4 && p[0].files.every((f) => f.startsWith('/translator/es-en/')), 'a browser is told which files it needs, in order'); ok(await plan('es', 'xx') === null, '… and that a language isn’t covered');
  let r = await fetch(at + p[0].files[0]); ok(r.status === 200 && Buffer.from(await r.arrayBuffer()).equals(body('models/es-en/big/exported/model.bin.gz')) && /immutable/.test(r.headers.get('cache-control')), 'it gets them unpacked, to keep for good');
  r = await fetch(`${at}/translator/es-en/${'0'.repeat(10)}-model.bin.gz`); const r2 = await fetch(`${at}/translator/es-en/..%2f..%2fdb.json`); const r3 = await fetch(`${at}/translator/it-en/${path.basename((await plan('it', 'en'))[0].files[0])}`);
  ok(r.status === 404 && r2.status === 404, 'nothing else can be fetched that way'); ok(r3.status === 502 && r3.headers.get('cache-control') === 'no-store', 'a file that can’t be had right now isn’t remembered as missing', `${r3.status}`);
  web.close(); web.closeAllConnections?.();

  const old = new Date(Date.now() - 3600_000); for (const n of fs.readdirSync(path.join(dir, 'translate', 'es-en'))) fs.utimesSync(path.join(dir, 'translate', 'es-en', n), old, old);
  await files('en-fr'); ok(!fs.existsSync(path.join(dir, 'translate', 'es-en')) && fs.existsSync(path.join(dir, 'translate', 'en-fr')), 'the disk doesn’t fill up: the language not used for longest goes');
  ok(!fs.readdirSync(path.join(dir, 'translate'), { recursive: true }).some((n) => String(n).endsWith('.tmp')), 'no half files are left lying around');
} finally { host.close(); host.closeAllConnections?.(); process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a temp folder */ } }); }   // (last: core.js saves its database there on the way out)
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
