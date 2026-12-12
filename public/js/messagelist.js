// Orata — scrolling message list with date dividers, NEW marker, infinite history and jump-to-present.
import { html, useState, useEffect, useRef, useLayoutEffect, useMemo, cx, sameDay, formatDay, cmpId, formatStamp } from '/js/lib.js';
import { state, useSel, set, getChannel, dmName, dmUserId } from '/js/store.js';
import { Icon, Logo } from '/js/icons.js';
import { Avatar, Spinner, Faces } from '/js/ui.js';
import { Message } from '/js/message.js';
import { loadMessages, loadOlder, loadNewer, jumpToLatest, ackChannel, getEntry } from '/js/actions.js';
import { t } from '/js/i18n.js';
import { perfOf } from '/js/perf-data.js';

function buildRows(list, lastRead, meId) {
  const rows = []; let prev = null; let newPlaced = !lastRead;
  for (const m of list) {
    if (!newPlaced && cmpId(m.id, lastRead) > 0 && !m.id.startsWith('n:')) {
      newPlaced = true;
      if (m.authorId !== meId) { rows.push({ type: 'new', key: 'new', ts: m.createdAt }); prev = null; }
    }
    if (!prev || !sameDay(prev.createdAt, m.createdAt)) { rows.push({ type: 'date', key: 'd' + m.id, ts: m.createdAt }); prev = null; }
    const sys = m.type && m.type !== 'default';
    const head = !prev || sys || prev.type !== 'default' && prev.type !== undefined || prev.authorId !== m.authorId || prev.bridge?.id !== m.bridge?.id || m.createdAt - prev.createdAt > 7 * 60_000 || !!m.reply || !!m.command;
    rows.push({ type: 'msg', key: m.id.startsWith('n:') ? m.id : m.id, m, head });
    prev = m;
  }
  return rows;
}

/** DMs and groups: the newest loaded message each other member has seen → their ids. Never you, and never on their own message (writing it says enough). */
function seenBy(list, reads, meId) {
  if (!reads) return null; const out = {};
  for (const [uid, last] of Object.entries(reads)) {
    if (uid === meId || !last || state.relationships[uid] === 'blocked') continue;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]; if (m.id.startsWith('n:') || cmpId(m.id, last) > 0) continue;
      if (m.authorId !== uid) (out[m.id] ||= []).push(uid);
      break;
    }
  }
  return out;
}

function ChannelIntro({ ch }) {
  const server = ch.serverId ? state.servers[ch.serverId] : null;
  const other = ch.type === 'dm' ? state.users[dmUserId(ch)] : null;
  if (ch.type === 'dm') return html`<div class="intro"><${Avatar} user=${other} size=${88} /><h2>${other?.displayName}</h2><div class="intro-sub">@${other?.username}</div><p>This is the beginning of your direct message history with <b>${other?.displayName}</b>.</p></div>`;
  if (ch.type === 'group') return html`<div class="intro"><span class="group-av big"><${Icon} name="users" size=${42} /></span><h2>${dmName(ch)}</h2><p>Welcome to the beginning of the <b>${dmName(ch)}</b> group.</p></div>`;
  if (ch.type === 'post') return html`<div class="intro"><span class="intro-hash"><${Icon} name="forum" size=${38} sw=${2} /></span><h2>${ch.name}</h2></div>`;
  return html`<div class="intro"><span class="intro-hash">${ch.emoji ? html`<span class="intro-emoji">${ch.emoji}</span>` : html`<${Icon} name="hash" size=${40} sw=${2.2} />`}</span><h2>${t('Welcome to #{name}!', { name: ch.name })}</h2><p>${t("This is the start of the #{name} channel.", { name: ch.name })}${ch.topic ? ' ' + ch.topic : ''}</p>${server ? '' : ''}</div>`;
}

let jumped = null;   // the last jump that was carried out: coming back to a channel doesn't repeat it

export function MessageList({ chId }) {
  const ch = getChannel(chId);
  const entry = useSel((s) => s.msgs[chId]);
  const editing = useSel((s) => s.editing);
  const replyTo = useSel((s) => (s.replyTo?.channelId === chId ? s.replyTo.id : null));
  const jump = useSel((s) => s.jump);
  const hour12 = useSel((s) => !s.settings.chat.hour24);
  const embeds = useSel((s) => s.settings.chat.linkPreviews && !perfOf(s).previews);
  const compact = useSel((s) => s.settings.chat.compact);
  const focused = useSel((s) => s.focused);
  const lastMsg = useSel((s) => s.lastMsg[chId]);
  const scroller = useRef(null); const atBottom = useRef(true); const prevLen = useRef(0); const prevH = useRef(0); const lastPrepended = useRef(0);
  const hold = useRef(null);   // the message a jump went to: it stays in the middle while pictures around it are still coming in, until you scroll
  const [showJump, setShowJump] = useState(false);
  const [unreadAnchor, setUnreadAnchor] = useState(() => state.reads[chId]?.lastRead || null);   // the read marker as it was when the channel was opened (so the NEW divider stays while we read)
  const initial = useRef(true);

  useLayoutEffect(() => {
    if (entry?.hasNewer && (state.jump?.chId !== chId || state.jump === jumped)) jumpToLatest(chId);   // an old part of the channel was left open here: coming back shows the newest messages
    else loadMessages(chId);
  }, [chId]);
  useEffect(() => { if (entry?.stale && !entry.hasNewer) loadMessages(chId); }, [entry?.stale]);   // the connection was lost for a moment
  const list = entry?.list || [];
  const rows = useMemo(() => buildRows(list, unreadAnchor, state.me.id), [list, unreadAnchor]);
  const reads = useSel((s) => s.dms[chId]?.reads);
  const shown = useMemo(() => {   // the rows with the "seen" faces under the messages they belong to
    const seen = entry?.hasNewer ? null : seenBy(list, reads, state.me.id); if (!seen) return rows;
    return rows.flatMap((r) => (r.type === 'msg' && seen[r.m.id] ? [r, { type: 'seen', key: 'seen' + r.m.id, ids: seen[r.m.id] }] : [r]));
  }, [rows, reads, entry?.hasNewer]);
  const firstNewIndex = rows.findIndex((r) => r.type === 'new');
  const newCount = firstNewIndex >= 0 ? rows.slice(firstNewIndex).filter((r) => r.type === 'msg').length : 0;

  const toBottom = (smooth) => { const el = scroller.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }); };
  useLayoutEffect(() => {
    const el = scroller.current; if (!el || !entry?.loaded) return;
    if (initial.current) { initial.current = false; el.scrollTop = el.scrollHeight; prevLen.current = list.length; prevH.current = el.scrollHeight; return; }
    if (entry.prepended && entry.prepended !== lastPrepended.current) { lastPrepended.current = entry.prepended; el.scrollTop += el.scrollHeight - prevH.current; }
    else if (atBottom.current) toBottom(false);
    else if (list.length > prevLen.current) setShowJump(true);
    prevLen.current = list.length; prevH.current = el.scrollHeight;
  }, [entry?.list, entry?.loaded]);

  // where a jump goes, right away and without gliding past everything in between (reply click, pin, search result, new local message). Before the browser paints, so nothing flashes by.
  const centre = () => { const el = scroller.current?.querySelector(`[data-mid="${hold.current}"]`); el?.scrollIntoView({ block: el.offsetHeight > scroller.current.clientHeight ? 'start' : 'center', behavior: 'instant' }); return el; };
  useLayoutEffect(() => {
    const el = scroller.current; if (!el || !jump || jump === jumped || jump.chId !== chId || !entry?.loaded) return undefined;
    jumped = jump; hold.current = null;
    if (jump.bottom) { toBottom(false); atBottom.current = true; setShowJump(false); return undefined; }
    hold.current = jump.id; const target = centre(); if (!target) { hold.current = null; return undefined; }
    atBottom.current = false; prevH.current = el.scrollHeight;
    target.classList.remove('flash'); void target.offsetWidth; target.classList.add('flash');
    const a = setTimeout(() => { hold.current = null; }, 2500); const b = setTimeout(() => target.classList.remove('flash'), 2200);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [jump, entry?.list, entry?.loaded]);
  const letGo = () => { hold.current = null; };   // you scroll: the list is yours again

  // keep pinned to the bottom (or to the message a jump went to) when images/embeds finish loading
  useEffect(() => {
    const el = scroller.current; if (!el) return undefined;
    const settle = () => { if (hold.current) centre(); else if (atBottom.current && !initial.current) el.scrollTop = el.scrollHeight; };
    const ro = new ResizeObserver(settle);
    for (const c of el.children) ro.observe(c);
    const mo = new MutationObserver((list) => { for (const r of list) if (r.target === el) for (const n of r.addedNodes) if (n.nodeType === 1) ro.observe(n); settle(); });
    mo.observe(el, { childList: true, subtree: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [chId, entry?.loaded]);

  const onScroll = () => {
    const el = scroller.current; if (!el) return;   // a scroll that lands after switching channels
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const ab = dist < 90; if (!hold.current) atBottom.current = ab;
    if (ab && showJump && !entry?.hasNewer) setShowJump(false);
    if (el.scrollTop < 900 && entry?.hasMore && !entry.loading) { prevH.current = el.scrollHeight; loadOlder(chId); }
    if (dist < 900 && entry?.hasNewer && !entry.loading) loadNewer(chId);
    if (ab && state.focused && state.route.channelId === chId && !entry?.hasNewer) ackChannel(chId);
  };

  // mark read while viewing at the bottom
  useEffect(() => { if (focused && atBottom.current && entry?.loaded && !entry.hasNewer && state.route.channelId === chId) ackChannel(chId); }, [lastMsg, focused, entry?.loaded, chId]);

  const jumpToUnread = () => { const el = scroller.current?.querySelector('.new-divider'); if (el) { letGo(); atBottom.current = false; el.scrollIntoView({ block: 'center', behavior: 'instant' }); } };
  const jumpPresent = () => { letGo(); if (entry?.hasNewer) jumpToLatest(chId); else { toBottom(false); atBottom.current = true; } setShowJump(false); };

  if (!ch) return null;
  const grouped = rows;
  const showUnreadBar = unreadAnchor && newCount > 0 && firstNewIndex >= 0;
  return html`<div class="msg-area">
    ${showUnreadBar ? html`<div class="unread-bar slide-down"><button type="button" onClick=${jumpToUnread}>${newCount}${newCount >= 50 ? '+' : ''} ${t('new messages')} ${grouped[firstNewIndex]?.ts ? t('since') + ' ' + formatStamp(grouped[firstNewIndex].ts, hour12) : ''}</button><button type="button" class="mark" onClick=${() => { ackChannel(chId); setUnreadAnchor(null); }}>${t('Mark As Read')} <${Icon} name="check" size=${14} sw=${3} /></button></div>` : null}
    <div class=${cx('msg-scroller', compact && 'compact')} ref=${scroller} onScroll=${onScroll} onWheel=${letGo} onTouchMove=${letGo} onPointerDown=${letGo} onKeyDown=${letGo} role="log" aria-live="polite" aria-label="Messages">
      <div class="msg-pad"></div>
      ${entry?.loading && !list.length ? html`<div class="msg-loading">${[0, 1, 2, 3, 4].map((i) => html`<div class="sk-msg" key=${i}><span class="skeleton sk-av"></span><div><span class="skeleton" style=${{ width: 90 + i * 22 + 'px', height: '12px', display: 'block', marginBottom: '8px' }}></span><span class="skeleton" style=${{ width: 180 + ((i * 53) % 220) + 'px', height: '12px', display: 'block' }}></span></div></div>`)}</div>` : null}
      ${entry?.loaded && !entry.hasMore ? html`<${ChannelIntro} ch=${ch} />` : null}
      ${entry?.loading && list.length ? html`<div class="msg-loading-more"><${Spinner} size=${22} /></div>` : null}
      ${shown.map((r) => r.type === 'date' ? html`<div class="date-divider" key=${r.key}><span>${formatDay(r.ts)}</span></div>`
        : r.type === 'new' ? html`<div class="new-divider" key=${r.key}><span>${t('NEW')}</span></div>`
        : r.type === 'seen' ? html`<${Faces} key=${r.key} ids=${r.ids} max=${8} size=${18} tip=${(n) => `${t('Seen by')} ${n}`} class="seen-row" />`
          : html`<${Message} key=${r.key} m=${r.m} head=${r.head} chId=${chId} editing=${editing === r.m.id} replyingTo=${replyTo === r.m.id} hour12=${hour12} showEmbeds=${embeds} compact=${compact} />`)}
      ${entry?.error ? html`<div class="msg-error"><${Icon} name="alert-circle" size=${18} /> ${entry.error} <button type="button" class="link-btn" onClick=${() => loadMessages(chId, { force: true })}>Retry</button></div>` : null}
      <div class="msg-end"></div>
    </div>
    ${showJump || entry?.hasNewer ? html`<button type="button" class="jump-present slide-up" onClick=${jumpPresent}><span>${entry?.hasNewer ? t("You're viewing older messages") : t('New messages below')}</span><b>${t('Jump to Present')} <${Icon} name="arrow-down" size=${15} sw=${2.6} /></b></button>` : null}
  </div>`;
}
void Logo; void set;
