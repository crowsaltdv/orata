// Orata — user-facing actions (messages, read state, navigation helpers).
import { state, set, getChannel, toast, updateSettings, goDm, goChannel, addUsers, unreadInfo } from '/js/store.js';
import { api } from '/js/api.js';
import { cmpId, debounce, uid } from '/js/lib.js';
import { playSound } from '/js/sound.js';
import { t } from '/js/i18n.js';

export function errMsg(e) { return e?.message || 'Something went wrong'; }
export async function act(promise, { success, silent } = {}) {
  try { const r = await promise; if (success) toast(success, 'success'); return r; } catch (e) { if (!silent) toast(errMsg(e), 'error'); return undefined; }
}

/* ------------------------------------------------------------ message cache */
const emptyEntry = () => ({ list: [], loaded: false, loading: false, hasMore: false, hasNewer: false });
export const getEntry = (chId) => state.msgs[chId] || emptyEntry();
export function patchEntry(chId, fn) {
  const cur = getEntry(chId); const next = typeof fn === 'function' ? fn(cur) : { ...cur, ...fn };
  set({ msgs: { ...state.msgs, [chId]: next } });
}
export function mapMessage(chId, id, fn) {
  const e = state.msgs[chId]; if (!e) return;
  let hit = false;
  const list = e.list.map((m) => { if (m.id === id) { hit = true; return fn(m); } return m; });
  if (hit) set({ msgs: { ...state.msgs, [chId]: { ...e, list } } });
}

const turn = {};     // channel → counts every change of the window of messages it shows, so an answer that comes late never overwrites a newer one
const newest = {};   // channel → its newest messages, kept while an older part of it is on screen (the way back is instant)
const bump = (chId) => (turn[chId] = (turn[chId] || 0) + 1);

/** Loads a channel's newest messages when they aren't here yet. When they are only out of date (`stale`: the connection dropped, or we were reading older ones) they are brought up to
 *  date without anything blinking: what is on screen stays. `force` loads them whatever is there. */
export async function loadMessages(chId, { force } = {}) {
  const e = getEntry(chId); const quiet = e.loaded && e.stale && !e.hasNewer;
  if (!force && ((e.loaded && !quiet) || e.loading)) return;
  const my = bump(chId); const had = new Set(e.list.map((m) => m.id));
  patchEntry(chId, { loading: !quiet, stale: false, error: null });
  try {
    const r = await api.get(`/channels/${chId}/messages?limit=50`);
    if (my !== turn[chId]) return;
    addUsers(r.users);
    patchEntry(chId, (cur) => {
      const got = new Set(r.messages.map((m) => m.id)); const end = r.messages[r.messages.length - 1]?.id || '0';
      const older = cur.hasNewer ? -1 : cur.list.findIndex((m) => m.id === r.messages[0]?.id);   // more had been loaded above: that stays
      const extra = cur.hasNewer ? [] : cur.list.filter((m) => (m.id.startsWith('n:') ? true : !got.has(m.id) && !had.has(m.id) && cmpId(m.id, end) > 0));   // still sending, or it arrived meanwhile
      return { list: [...(older > 0 ? cur.list.slice(0, older) : []), ...r.messages, ...extra], loaded: true, loading: false, hasMore: older > 0 ? cur.hasMore : r.hasMore, hasNewer: false };
    });
    delete newest[chId];
  } catch (err) {
    if (my === turn[chId]) patchEntry(chId, quiet ? { loading: false } : { loading: false, error: errMsg(err) });
  }
}
export async function loadOlder(chId) {
  const e = getEntry(chId); if (e.loading || !e.hasMore || !e.list.length) return;
  const my = turn[chId]; patchEntry(chId, { loading: true });
  try {
    const r = await api.get(`/channels/${chId}/messages?before=${e.list[0].id}&limit=50`);
    if (my !== turn[chId]) return;
    addUsers(r.users);
    patchEntry(chId, (cur) => ({ ...cur, list: [...r.messages.filter((m) => !cur.list.some((x) => x.id === m.id)), ...cur.list], hasMore: r.hasMore, loading: false, prepended: Date.now() }));
  } catch { if (my === turn[chId]) patchEntry(chId, { loading: false }); }
}
export async function loadNewer(chId) {
  const e = getEntry(chId); if (e.loading || !e.hasNewer || !e.list.length) return;
  const my = turn[chId]; patchEntry(chId, { loading: true });
  try {
    const r = await api.get(`/channels/${chId}/messages?after=${e.list[e.list.length - 1].id}&limit=50`);
    if (my !== turn[chId]) return;
    addUsers(r.users);
    const last = state.lastMsg[chId];
    patchEntry(chId, (cur) => {
      const list = [...cur.list, ...r.messages.filter((m) => !cur.list.some((x) => x.id === m.id))];
      return { ...cur, list, loading: false, hasNewer: !(last && cmpId(list[list.length - 1].id, last) >= 0) };
    });
  } catch { if (my === turn[chId]) patchEntry(chId, { loading: false }); }
}

/* ------------------------------------------------------------ jumping to a message */
// A jump shows the messages around one in the same moment as it scrolls there. They are asked for when the pointer reaches whatever leads to the message (a reply's line, a pin, a
// search result), so by the time it is pressed they are usually here.
const around = new Map();   // "channel:message" → { at, p }
function fetchAround(chId, mid) {
  const key = `${chId}:${mid}`; const hit = around.get(key); if (hit && Date.now() - hit.at < 30_000) return hit.p;
  const p = api.get(`/channels/${chId}/messages?around=${mid}&limit=50`); p.catch(() => around.delete(key));
  if (around.size > 60) around.delete(around.keys().next().value);
  around.set(key, { at: Date.now(), p }); return p;
}
/** Signed out, or in as someone else: nothing fetched before may be seen. */
export function forgetChats() { around.clear(); for (const o of [newest, jumps]) for (const k of Object.keys(o)) delete o[k]; for (const k of Object.keys(turn)) turn[k]++; warming++; }
/** Something in a channel changed: what was fetched ahead of a jump is out of date. */
export function forgetAround(chId) { for (const k of around.keys()) if (k.startsWith(chId + ':')) around.delete(k); }
/** Fetches the messages around one ahead of time (the pointer is on something that jumps to it). */
export function warmMessage(chId, mid) { if (chId && mid && getChannel(chId) && !getEntry(chId).list.some((m) => m.id === mid)) fetchAround(chId, mid).catch(() => {}); }
const jumps = {};
/** Puts the part of a channel around a message on screen, at that message: 'ok', 'gone' (it was deleted), 'error', or 'late' when another jump came after this one. */
async function showAround(chId, mid, then = null) {
  const jump = () => ({ id: mid, ts: Date.now(), chId }); const my = (jumps[chId] = (jumps[chId] || 0) + 1);
  if (getEntry(chId).list.some((m) => m.id === mid)) { then?.(); set({ jump: jump() }); return 'ok'; }
  let r; try { r = await fetchAround(chId, mid); } catch { return 'error'; }
  if (my !== jumps[chId]) return 'late';
  if (!r.messages.some((m) => m.id === mid)) return 'gone';
  addUsers(r.users); bump(chId);
  const cur = getEntry(chId); if (cur.loaded && !cur.hasNewer) newest[chId] = cur;
  const last = state.lastMsg[chId]; const atEnd = !last || cmpId(r.messages[r.messages.length - 1].id, last) >= 0;
  set({ msgs: { ...state.msgs, [chId]: { list: r.messages, loaded: true, loading: false, hasMore: r.hasMore, hasNewer: !atEnd } }, jump: jump() });
  then?.(); return 'ok';
}
/** Back to the newest messages: the ones that were there before show at once, and are then brought up to date. */
export async function jumpToLatest(chId) {
  const kept = newest[chId]; delete newest[chId]; const jump = () => ({ id: null, ts: Date.now(), bottom: true, chId });
  jumps[chId] = (jumps[chId] || 0) + 1;
  if (!kept) { await loadMessages(chId, { force: true }); set({ jump: jump() }); return; }
  bump(chId); set({ msgs: { ...state.msgs, [chId]: { ...kept, list: kept.list.slice(-50), hasMore: kept.hasMore || kept.list.length > 50, loading: false, hasNewer: false, stale: true } }, jump: jump() });
  loadMessages(chId);
}
export async function jumpToMessage(chId, mid) {
  const r = await showAround(chId, mid);
  if (r === 'gone') toast(t('The original message was deleted'), 'info', 3200); else if (r === 'error') toast(t('Couldn’t open the original message. Try again.'), 'error', 3200);
  return r;
}
/** Opens a message in its own channel (a forward's "from" line, a search result, a link to it): goes there with the messages around it loaded, at the message.
 *  Says why not when it can't: 'hidden' (you can't see that channel), 'gone' (the message was deleted) or 'error' (it couldn't be loaded). */
export async function openMessage(chId, mid) {
  const ch = getChannel(chId); if (!ch) return 'hidden';
  return showAround(chId, mid, () => { if (state.route.channelId !== chId) { if (ch.serverId) goChannel(ch.serverId, chId); else goDm(chId); } });
}
/** openMessage, saying why when it can't. */
export async function visitMessage(chId, mid) {
  const r = await openMessage(chId, mid);
  if (r === 'gone') toast(t('The original message was deleted'), 'info', 3200);
  else if (r === 'hidden') toast(t('You can’t see the channel it came from'), 'info', 3200);
  else if (r === 'error') toast(t('Couldn’t open the original message. Try again.'), 'error', 3200);
  return r;
}
let warming = 0; let over = 0;
/** The pointer rests on a chat in the list: load it now, so it is there when pressed. */
export const warmSoon = (chId) => { clearTimeout(over); over = setTimeout(() => loadMessages(chId), 50); };
/** Loads the newest messages of chats you may well open next, one after another once things are quiet, so opening one shows it at once. */
export async function warmChannels(ids, wait = 700) {
  const my = ++warming; const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  await pause(wait);
  for (const id of ids) {
    if (my !== warming || document.hidden) return;
    if (!getChannel(id) || getEntry(id).loaded) continue;
    await loadMessages(id); await pause(60);
  }
}

/* ------------------------------------------------------------ sending */
export async function sendMessage(ch, { content = '', attachments = [], gif = null, sticker = null, replyTo = null, replyPing = true, wait = null }) {
  const me = state.me; const nonce = uid() + Date.now().toString(36);
  const ref = replyTo ? getEntry(ch.id).list.find((m) => m.id === replyTo) : null;
  const optimistic = {
    id: 'n:' + nonce, nonce, channelId: ch.id, authorId: me.id, content, createdAt: Date.now(), editedAt: null,
    attachments: attachments.map((a) => ({ ...a })), gif, sticker, reactions: {}, replyTo, mentions: [], mentionRoles: [], pinned: false, type: 'default', pending: true,
    reply: ref ? { id: ref.id, authorId: ref.authorId, content: (ref.content || '').slice(0, 160), attachments: ref.attachments?.length || 0, gif: !!ref.gif, sticker: !!ref.sticker } : (replyTo ? { id: replyTo, deleted: true } : null),
  };
  const entry = getEntry(ch.id);
  if (entry.hasNewer) await jumpToLatest(ch.id);
  patchEntry(ch.id, (cur) => ({ ...cur, list: [...cur.list, optimistic], loaded: true }));
  set({ jump: { id: null, ts: Date.now(), bottom: true, chId: ch.id, soft: true } });
  playSound('send');
  try {
    const finalAtt = wait ? await wait() : attachments;
    const m = await api.post(`/channels/${ch.id}/messages`, { content, attachments: finalAtt, gif, sticker, replyTo, replyPing, nonce });
    patchEntry(ch.id, (cur) => {
      if (cur.list.some((x) => x.id === m.id)) return { ...cur, list: cur.list.filter((x) => x.id !== 'n:' + nonce) };
      return { ...cur, list: cur.list.map((x) => (x.id === 'n:' + nonce ? m : x)) };
    });
    state.lastMsg = { ...state.lastMsg, [ch.id]: cmpId(state.lastMsg[ch.id] || '0', m.id) > 0 ? state.lastMsg[ch.id] : m.id };
    return m;
  } catch (e) {
    patchEntry(ch.id, (cur) => ({ ...cur, list: cur.list.map((x) => (x.id === 'n:' + nonce ? { ...x, pending: false, failed: true, error: errMsg(e) } : x)) }));
    if (e.code === 'rate_limited' || e.code === 'slowmode') toast(errMsg(e), 'error');
    return null;
  }
}
export async function retryMessage(ch, msg) {
  patchEntry(ch.id, (cur) => ({ ...cur, list: cur.list.filter((x) => x.id !== msg.id) }));
  return sendMessage(ch, { content: msg.content, attachments: msg.attachments, gif: msg.gif, sticker: msg.sticker, replyTo: msg.replyTo });
}
export function discardMessage(ch, msg) { patchEntry(ch.id, (cur) => ({ ...cur, list: cur.list.filter((x) => x.id !== msg.id) })); }
export const editMessage = (ch, id, content) => act(api.patch(`/channels/${ch.id}/messages/${id}`, { content }));
export const deleteMessage = (ch, id) => act(api.del(`/channels/${ch.id}/messages/${id}`));
export async function toggleReaction(ch, msg, emoji) {
  const mine = msg.reactions?.[emoji]?.includes(state.me.id);
  const url = `/channels/${ch.id}/messages/${msg.id}/reactions/${encodeURIComponent(emoji)}/@me`;
  // optimistic
  mapMessage(ch.id, msg.id, (m) => applyReaction(m, emoji, state.me.id, !mine));
  try { await (mine ? api.del(url) : api.put(url)); } catch (e) { mapMessage(ch.id, msg.id, (m) => applyReaction(m, emoji, state.me.id, !!mine)); toast(errMsg(e), 'error'); }
}
export function applyReaction(m, emoji, userId, add) {
  const cur = m.reactions?.[emoji] || [];
  const has = cur.includes(userId);
  if (add === has) return m;
  const next = { ...m.reactions };
  const arr = add ? [...cur, userId] : cur.filter((x) => x !== userId);
  if (arr.length) next[emoji] = arr; else delete next[emoji];
  return { ...m, reactions: next };
}
export const pinMessage = (ch, id, on = true) => act(on ? api.put(`/channels/${ch.id}/pins/${id}`) : api.del(`/channels/${ch.id}/pins/${id}`));

/* ------------------------------------------------------------ typing + read state */
const lastTyping = {};
export function sendTyping(chId) {
  const now = Date.now(); if (now - (lastTyping[chId] || 0) < 7000) return;
  lastTyping[chId] = now; api.post(`/channels/${chId}/typing`).catch(() => {});
}
const ackQueue = {};
const doAck = debounce(() => { for (const id of Object.keys(ackQueue)) { api.post(`/channels/${id}/ack`, { messageId: ackQueue[id] }).catch(() => {}); delete ackQueue[id]; } }, 400);
export function ackChannel(chId) {
  const last = state.lastMsg[chId]; if (!last) return;
  const cur = state.reads[chId];
  if (cur?.lastRead && cmpId(cur.lastRead, last) >= 0 && !cur.mentions) return;
  set({ reads: { ...state.reads, [chId]: { lastRead: last, mentions: 0 } } });
  ackQueue[chId] = last; doAck();
}
export function markServerRead(serverId) {
  const s = state.servers[serverId]; if (!s) return;
  for (const c of s.channels) if (c.type === 'text' && unreadInfo(c.id).unread) ackChannel(c.id);
}
export function markAllRead() { for (const s of Object.values(state.servers)) markServerRead(s.id); for (const d of Object.values(state.dms)) ackChannel(d.id); }

/* ------------------------------------------------------------ DMs */
export async function openDm(userId) {
  const existing = Object.values(state.dms).find((c) => c.type === 'dm' && c.recipients.includes(userId));
  if (existing) { goDm(existing.id); return existing; }
  const ch = await act(api.post('/dms', { recipientId: userId }));
  if (ch) { if (!state.dms[ch.id]) set({ dms: { ...state.dms, [ch.id]: ch } }); goDm(ch.id); }
  return ch;
}

/* ------------------------------------------------------------ settings overlay */
export const openSettings = (page = 'account') => set({ settingsPage: page, ctx: null, popover: null });
export const closeSettings = () => set({ settingsPage: null });
