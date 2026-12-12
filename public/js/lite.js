// Orata — Lite mode: a lighter Orata for older and low-power computers. No rain, liquid glass, wallpaper picture, blur or downloaded fonts
// (theme.js, the html.lite rules in extras.css); no link previews; smaller pictures and GIFs (chatPic() below, message.js). Chosen per device:
// `mode` is the last pick, `modePref` the mode Orata opens in ('ask' = the launch screen asks, app.js ModeChooser). Only orata_dev sees the
// choice, for now.
import { ls } from '/js/lib.js';
import { state } from '/js/store.js';
import { perfOf } from '/js/perf-data.js';

export const MODE_OWNER = 'orata_dev';   // the only account that sees the launch screen and the Settings switch, for now
export const preferredMode = () => ls('modePref', 'ask');
export const LITE = (preferredMode() === 'ask' ? ls('mode', 'normal') : preferredMode()) === 'lite';
if (LITE) document.documentElement.classList.add('lite');

/** Switches mode (reloading when it changes what loads). `prefer`: also make it the mode Orata opens in ('ask' to be asked again). */
export function setMode(mode, prefer = null) {
  ls('mode', null, mode); if (prefer) ls('modePref', null, prefer);
  try { sessionStorage.setItem('orate:modeChosen', '1'); } catch { /* private mode */ }
  if ((mode === 'lite') !== LITE) location.reload();
}
export const modeChosenThisVisit = () => { try { return !!sessionStorage.getItem('orate:modeChosen'); } catch { return true; } };

const UPLOAD = /^\/uploads\/[A-Za-z0-9_.-]+\.(png|jpe?g|gif|webp|avif)$/i;
const ELSEWHERE = /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net|([a-z0-9-]+\.)*klipy\.com|(media\d*|c)\.tenor\.com|(lh|yt)\d\.googleusercontent\.com|yt\d\.ggpht\.com|i\d?\.ytimg\.com)\//i;   // (the same list as server/media.js)
/** A small, quick copy of a picture, `w` pixels wide (96, 256, 480 or 960; animated GIFs stay animated). An uploaded one comes from /thumbs, one that lives on Discord, KLIPY or YouTube
 *  from /ext, which also finds the current one when someone changed their Discord picture. Any other address comes back as it is. (server/media.js) */
export const small = (url, w) => (UPLOAD.test(url || '') ? `/thumbs/${w}/${url.slice(9)}` : ELSEWHERE.test(url || '') ? `/ext/${w}?u=${encodeURIComponent(url)}` : url);
/** Lite mode, and Settings → Performance → "Load smaller pictures and GIFs". */
export const lighter = () => LITE || perfOf(state).thumbs;
/** A picture in a chat: big enough to look sharp there, lighter still in Lite mode. A small file comes as it is (opening a picture always shows the whole one). */
export const chatPic = (a) => (lighter() ? small(a.url, 480) : a.size && a.size < 150_000 ? a.url : small(a.url, 960));
