// A stand-in for music-service/service.py in the self-tests: the same line protocol, canned answers, and a log of what it was asked (FAKE_MUSIC_LOG).
// The server starts it through MUSIC_HELPER, so the tests need neither Python, ytmusicapi nor the internet.
import fs from 'node:fs';
import readline from 'node:readline';

const log = (o) => { if (process.env.FAKE_MUSIC_LOG) fs.appendFileSync(process.env.FAKE_MUSIC_LOG, `${JSON.stringify(o)}\n`); };
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const ARTIST = 'UCtestartist000000001'; const ALBUM = 'MPREbtestalbum01';
const song = (id, title, extra = {}) => ({ id, title, artist: 'Test Artist', artists: [{ name: 'Test Artist', id: ARTIST }], album: 'Test Album', albumId: ALBUM, artwork: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, duration: 215000, explicit: false, ...extra });

const CATEGORIES = [
  { key: 'top', name: 'Top Songs', group: 'chart' }, { key: 'trending', name: 'Trending', group: 'chart' },
  { key: 'g-pop', name: 'Pop', group: 'genre' }, { key: 'g-hip-hop', name: 'Hip-hop', group: 'genre' }, { key: 'm-chill', name: 'Chill', group: 'mood' },
  { key: 'BAD KEY!', name: 'Not a usable key', group: 'genre' },
];

if (process.env.FAKE_MUSIC_SLOW) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_MUSIC_SLOW)));   // a helper that takes its time to start
out({ ready: true, version: 'test' });
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let req; try { req = JSON.parse(line); } catch { return; }
  const reply = (result) => out({ id: req.id, ok: true, result });
  const refuse = (error, code) => out({ id: req.id, ok: false, error, code });
  log({ op: req.op, q: req.q, key: req.key, videoId: req.videoId, limit: req.limit, page: req.page });
  const many = (prefix, from, n) => Array.from({ length: n }, (_, i) => song(`${prefix}${String(from + i).padStart(11 - prefix.length, '0')}`, `${prefix} song ${from + i}`, { duration: 150000 + i * 1000 }));
  if (req.op === 'search') {
    if (req.q === 'crash') process.exit(1);                                   // the helper dying must not take Orata down
    if (req.q === 'broken') return refuse('YTMusicServerError: boom', 'upstream');
    if (req.q === 'empty') return reply([]);
    if (req.q === 'many') return reply(many('m', 0, Math.min(150, req.limit || 24)));   // a search with 150 results in all
    return reply([
      song('nightdrive1', 'Night Drive'),
      song('rainsounds2', 'Rain Sounds', { duration: 187000, explicit: true, artwork: 'https://yt3.googleusercontent.com/abc=w400-h400-l90-rj' }),
      song('short', 'Id too short'),
      song('evilartwork', 'Evil Artwork', { artwork: 'https://evil.example/pixel.gif' }),
      song('nospaces!!!', 'Bad characters in the id'),
    ]);
  }
  if (req.op === 'playlist_songs') return reply(req.q === 'Phonk 2020s' ? many('k', 0, 30).map((s, i) => ({ ...s, title: `Phonk track ${i}`, artist: 'Kordhell' })) : []);   // a playlist only for that mix
  if (req.op === 'categories') return reply(CATEGORIES);
  if (req.op === 'category' && req.key === 'trending') return reply(req.page ? { tracks: many('w', 10, 40), more: false } : { tracks: many('w', 0, 20), more: true });   // 20 first, then the trending playlist behind them (10 of them again)
  if (req.op === 'category' && req.key === 'g-hip-hop') {   // four pages of 50 (the last song of a page comes again at the start of the next)
    const p = req.page || 0; return reply({ tracks: [...(p ? many('h', p * 50 - 1, 1) : []), ...many('h', p * 50, 50)], more: p < 3 });
  }
  if (req.op === 'category' && req.key === 'm-chill') return req.page ? refuse('YTMusicServerError: boom', 'upstream') : reply({ tracks: many('c', 0, 50), more: true });   // its later pages don't load
  if (req.op === 'category' && req.key === 'top') setTimeout(() => out({ covers: { overallhit0: 'https://yt3.googleusercontent.com/real=w400-h400-l90-rj', evilcover01: 'https://evil.example/x.png' } }), 150);   // an album cover that was found after the list was sent
  if (req.op === 'category') return reply(req.key === 'g-pop' ? [song('popsong0001', 'Pop Hit')] : req.key === 'top' ? [song('overallhit0', 'Overall Hit')] : []);
  if (req.op === 'song') return req.videoId === 'deepcut0001' ? reply(song('deepcut0001', 'Deep Cut', { duration: 187000 })) : refuse('YouTube Music has no such track.', 'unavailable');
  if (req.op === 'artist') {
    if (req.browseId !== ARTIST) return refuse('That artist isn’t available.', 'unavailable');
    return reply({ id: ARTIST, name: 'Test Artist', description: 'Makes test songs.', subscribers: '1.2M', listeners: '3M', avatar: 'https://yt3.googleusercontent.com/avatar=w400-h400-l90-rj', banner: 'https://lh3.googleusercontent.com/banner=w1920-h800',
      songs: [song('nightdrive1', 'Night Drive'), song('rainsounds2', 'Rain Sounds')],
      albums: [{ id: ALBUM, title: 'Test Album', year: '2024', type: 'Album', artwork: 'https://yt3.googleusercontent.com/cover=w400-h400-l90-rj' }, { id: 'no', title: 'Unusable id' }],
      singles: [{ id: 'MPREbtestsingle1', title: 'Lone Single', year: '2025', type: 'Single', artwork: 'https://evil.example/x.png' }] });
  }
  if (req.op === 'artists') return reply(req.q === 'empty' ? [] : [{ id: ARTIST, name: 'Test Artist', avatar: 'https://yt3.googleusercontent.com/avatar=w400-h400-l90-rj' }, { id: 'bad', name: 'Unusable id' }]);
  if (req.op === 'album') {
    if (req.browseId !== ALBUM) return refuse('That album isn’t available.', 'unavailable');
    return reply({ id: ALBUM, title: 'Test Album', type: 'Album', year: '2024', artists: [{ name: 'Test Artist', id: ARTIST }], artwork: 'https://yt3.googleusercontent.com/cover=w400-h400-l90-rj', duration: 400000,
      tracks: [song('nightdrive1', 'Night Drive'), song('albumtrack2', 'Album Track Two')] });
  }
  if (req.op === 'ping') return reply('pong');
  return refuse('Unknown operation', 'bad_request');
});
