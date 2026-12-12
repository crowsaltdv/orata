// Orata — Settings → Translate: have what other people write translated by itself, and into which language (translate.js does the work).
import { html, useState, cx } from '/js/lib.js';
import { state, useSel, setSetting } from '/js/store.js';
import { Icon } from '/js/icons.js';
import { Section, SettingRow } from '/js/ui.js';
import { SToggle } from '/js/settings-appearance.js';
import { openSettings } from '/js/actions.js';
import { t } from '/js/i18n.js';
import { TARGETS, langName, nativeName, siteLang, readLang, onDevice } from '/js/translate.js';
import { engineOn } from '/js/translate-engine.js';

const plain = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export function TranslatePage() {
  const on = useSel((s) => !!s.settings.translate?.auto); const to = useSel((s) => s.settings.translate?.to || 'site'); const site = useSel(siteLang); const service = useSel((s) => s.translator);
  const [q, setQ] = useState(''); const own = engineOn() && (!service || service === 'MyMemory');
  const list = TARGETS.map((code) => ({ code, native: nativeName(code), name: langName(code, site) })).sort((a, b) => a.name.localeCompare(b.name, site));
  const find = plain(q.trim()); const shown = list.filter((l) => !find || plain(`${l.native} ${l.name} ${langName(l.code, 'en')} ${l.code}`).includes(find));
  const card = (value, big, small) => html`<button type="button" key=${value} class=${cx('lang-card', to === value && 'sel')} aria-pressed=${to === value} onClick=${() => setSetting('translate.to', value)}><b>${big}</b><small>${small}</small>${to === value ? html`<span class="lang-check"><${Icon} name="check" size=${14} sw=${3.5} /></span>` : null}</button>`;
  return html`<div class="s-page">
    ${!service && !onDevice && !own ? html`<div class="perf-note"><${Icon} name="alert-circle" size=${16} /><span>${t('Translating is turned off on this server.')}</span></div>` : null}
    <${Section} title=${t('Translate')} desc=${t('Read what other people write in your own language.')}>
      <${SettingRow} title=${t('Translate automatically')} desc=${t('Messages, posts and topics in another language show up translated. “Show original” under a message brings back what was written.')}><${SToggle} path="translate.auto" /><//>
      <div class="tr-how"><${Icon} name="languages" size=${18} /><span>${t('You can also translate one message at a time: right-click it and choose “Translate to {lang}”. Right-click it again to undo the translation.', { lang: nativeName(site) })}</span></div>
    <//>
    <${Section} title=${t('Translate to')} desc=${on ? t('Everything you read is translated into {lang}.', { lang: nativeName(readLang(state)) }) : t('Used when “Translate automatically” is on.')}>
      <label class="tr-find"><${Icon} name="search" size=${15} /><input placeholder=${t('Search languages')} aria-label=${t('Search languages')} value=${q} onInput=${(e) => setQ(e.target.value)} /></label>
      <div class="lang-grid tr-grid">${find ? null : card('site', t('Same as the site'), nativeName(site))}${shown.map((l) => card(l.code, l.native, l.name))}</div>
      ${shown.length ? null : html`<p class="tr-none">${t('No language by that name.')}</p>`}
      <${SettingRow} title=${t('Site language')} desc=${t('The language of Orata’s own buttons and menus.')}><button type="button" class="link-btn" onClick=${() => openSettings('language')}>${nativeName(site)}<${Icon} name="chevron-right" size=${14} /></button><//>
    <//>
    <${Section} title=${t('Where your messages go')}><p class="tr-priv">${own ? t('Messages are translated on your own device. The first time you meet a language it is downloaded (about 15 to 40 MB); after that nothing is sent anywhere and there is no limit.') : t('If your browser can translate on your device, as Chrome and Edge can, nothing is sent anywhere.')} ${own ? service ? t('Until a language is here, and for the few that aren’t available, the text is sent to {service}, without your name or anyone else’s. Links, code and @mentions are left out.', { service }) : '' : service ? t('Otherwise the text of the message is sent to {service} to be translated, without your name or anyone else’s. Links, code and @mentions are left out.', { service }) : ''} ${t('Nothing is translated unless you ask for it or turn it on here.')}</p><//>
  </div>`;
}
