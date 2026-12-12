// Orata — a guess at the language of a short text, without asking anybody. Used by the page (so a message that is already in your language isn't sent off to be
// translated) and by the server (server/translate.js). It goes by the script first and then by small words that give a language away ("the", "que", "und").
const SCRIPTS = [
  ['ja', /[぀-ヿ]/g], ['ko', /[가-힯ᄀ-ᇿ]/g], ['zh', /[一-鿿㐀-䶿]/g], ['cyr', /[Ѐ-ӿ]/g], ['arab', /[؀-ۿݐ-ݿ]/g],
  ['he', /[֐-׿]/g], ['el', /[Ͱ-Ͽ]/g], ['th', /[฀-๿]/g], ['hi', /[ऀ-ॿ]/g], ['bn', /[ঀ-৿]/g], ['pa', /[਀-੿]/g], ['gu', /[઀-૿]/g],
  ['ta', /[஀-௿]/g], ['te', /[ఀ-౿]/g], ['kn', /[ಀ-೿]/g], ['ml', /[ഀ-ൿ]/g], ['ka', /[Ⴀ-ჿ]/g], ['hy', /[԰-֏]/g], ['km', /[ក-៿]/g], ['my', /[က-႟]/g],
];
const W = (s) => new Set(s.split(' '));
const WORDS = {
  en: W('the and you that is it of to in was for are this with have not but what they just your from its im dont cant thats be on at so if my we me do can will would there their when how who why where which about out up all get got like know good nice yes yeah no ok okay lol lmao bro please thanks thank hello hi hey sorry really think want need did does has had been some one time now here then than very much more people right going see make love day today tomorrow anyone someone something because work new'),
  es: W('el la los las un una unos unas de del que y en es por con para no se lo le su al como más pero sí si mi tu te me yo él ella esto esta este eso ese está están estoy estás hay muy ya todo todos también cuando donde dónde qué cómo quién porque hola gracias bueno buenos buenas días noches amigo amigos tengo tiene quiero puedo puede hacer vamos nos ser fue son mañana hoy ahora bien jaja jajaja nada algo alguien claro vale favor gusta gustan gusto'),
  fr: W('le la les un une des de du et en est que qui dans pour pas sur avec ne se ce cette ces au aux il elle je tu nous vous ils elles on mais ou où mon ma mes ton ta tes son sa ses leur plus tout tous très bien été être avoir fait suis es sont ai as avez ont ça c\'est j\'ai d\'accord bonjour salut merci oui non demain aujourd\'hui maintenant quand comment pourquoi quoi rien aussi faire peut veux va vais mdr ouais comme si chez'),
  de: W('der die das und ist ich nicht ein eine einen einem einer zu den dem des mit von auf für im in es sie er wir ihr du mich mir dich dir sich auch aber oder wenn wie was wer wo warum weil dass noch nur schon mehr sehr gut ja nein danke bitte hallo heute morgen jetzt kann kannst muss habe hast hat haben bin bist sind war wird werden mein dein kein keine doch mal hier dann nach bei aus über vor immer alles geht mach machen'),
  pt: W('o a os as um uma uns umas de do da dos das que e em no na nos nas por com para não se eu você vocês ele ela eles isso isto este esta esse essa está estão estou tá mais mas muito também já como quando onde quem porque obrigado obrigada olá oi bom boa dia noite sim meu minha seu sua tenho tem quero pode fazer vamos foi ser são hoje amanhã agora bem tudo nada alguém kkk kkkk pra pro até aqui'),
  it: W('il lo la i gli le un uno una di del della dei delle e è che in a al alla per con non si mi ti ci vi io tu lui lei noi voi loro questo questa quello ma se come più anche sono sei siamo ho hai ha hanno fatto molto bene grazie ciao buongiorno buonasera sì no oggi domani ora adesso quando dove chi perché cosa tutto tutti niente qualcuno voglio posso può fare andiamo dal nel nella sul'),
  nl: W('de het een en van ik je jij hij zij ze wij we jullie is dat die dit niet op te in met voor zijn was er maar om ook als dan naar aan bij nog wel geen mijn jouw wat wie waar hoe waarom wanneer heb hebt heeft hebben kan kun moet wil goed ja nee hallo hoi dank bedankt vandaag morgen nu heel veel meer alles iets niemand iemand gaat doen maken uit over'),
  tr: W('bir ve bu da de için ile çok ne var yok ben sen biz siz o onlar mi mı mu mü değil ama daha gibi kadar sonra önce şimdi bugün yarın nasıl neden niye kim nerede evet hayır merhaba selam teşekkürler teşekkür sağol tamam iyi güzel benim senin bana sana beni seni olarak oldu olur var mı şey her hiç bence lütfen abi kanka'),
  pl: W('i w na z do nie się to jest że o jak ale co za po od tak ja ty on ona my wy oni mnie mi ci cię mam masz ma są był była będzie czy już tylko jeszcze bardzo dobrze dobry dzień cześć hej dzięki dziękuję proszę dzisiaj jutro teraz kiedy gdzie kto dlaczego wszystko nic coś ktoś może chcę mój twój ten ta te dla przez'),
  sv: W('och att det är jag du han hon vi ni de en ett som på i inte med för av till har den om men var så kan ska vill mig dig min din hej tack ja nej idag imorgon nu hur vad vem när varför bra mycket också bara från eller alla något'),
  da: W('og at det er jeg du han hun vi i de en et som på ikke med for af til har den om men var så kan skal vil mig dig min din hej tak ja nej dag morgen nu hvordan hvad hvem hvornår hvorfor godt meget også kun fra eller alle noget'),
  no: W('og at det er jeg du han hun vi dere de en et som på ikke med for av til har den om men var så kan skal vil meg deg min din hei takk ja nei dag morgen nå hvordan hva hvem når hvorfor bra veldig også bare fra eller alle noe'),
  fi: W('ja on ei se että en olen oli mutta niin kun kuin minä sinä hän me te he mitä missä miksi miten kuka nyt tänään huomenna kiitos moi hei joo kyllä hyvä hyvin tämä ole vain myös jos tai sitten kaikki'),
  cs: W('a je to se že na v s z do ne jsem jsi jsme ale jak co kde kdo proč když už jen ještě taky velmi dobře dobrý den ahoj čau díky děkuji prosím dnes zítra teď ano nebo pro být mám máš má můj tvůj by tak všechno nic něco'),
  ro: W('și în de la cu pe nu este e sunt ești un o ce care că mai dar sau pentru din am ai are eu tu el ea noi voi cum unde când cine bună salut mulțumesc mersi da azi mâine acum foarte bine tot ceva să mă te'),
  hu: W('a az és nem is hogy egy van volt ez azt de ha mint csak már még én te ő mi ti ők meg igen szia helló köszönöm köszi jó jól nagyon ma holnap most hol ki miért hogyan mit kell lehet minden semmi'),
  id: W('yang dan di ini itu dengan untuk tidak dari ke ada saya aku kamu dia kami kita mereka adalah akan sudah belum bisa juga atau tapi apa siapa mana kapan kenapa bagaimana halo terima kasih ya iya nggak gak banget lagi sangat baik hari besok sekarang'),
  vi: W('là và của có không tôi bạn anh em chúng ta này đó cho với được một những các trong để người rất nhưng đã sẽ đang gì ai đâu khi sao thế nào xin chào cảm ơn vâng dạ hôm nay mai bây giờ tốt lắm'),
};
const MARKS = { es: /[ñ¿¡]/gi, fr: /[çœêèùîûë]/gi, de: /[ßäöü]/gi, pt: /[ãõ]/gi, tr: /[ğışİ]/g, pl: /[łąęśźżćń]/gi, cs: /[řěůčšžď]/gi, ro: /[șțăâ]/gi, hu: /[őűéáö]/gi, sv: /[åäö]/gi, da: /[åæø]/gi, no: /[åæø]/gi, fi: /[äö]/gi, vi: /[ơưđạảấầậẩẫếềệểễịỉọỏốồộổỗớờợởỡụủứừựửữỳỵỷỹắằặẳẵ]/gi };
const CYR = { uk: /[іїєґ]/gi, be: /ў/gi, sr: /[ђћљњџј]/gi };
const BG = W('съм си това не на да се за от ще много как какво къде защо здравей благодаря мога имам няма аз ти той тя ние вие моля добре днес утре сега');

/** The text without what has no language: links, code, mentions, custom emoji, placeholders. */
export const bareText = (text) => String(text || '').replace(/```[\s\S]*?```|`[^`]*`|https?:\/\/\S+|<[@#&!a-z:][^>\s]*>|\[\[\d+\]\]|(^|\s)[@#][\p{L}\p{N}_.-]+/giu, ' ');
/** The language code of a text ("en", "es", "ja"), or null when it can't be told (too short, a name, a language that isn't listed). */
export function detect(text) {
  const s = bareText(text); const letters = (s.match(/\p{L}/gu) || []).length; if (!letters) return null;
  for (const [code, re] of SCRIPTS) {
    const n = (s.match(re) || []).length; if (!n || (code === 'ja' ? n / letters < 0.1 : n / letters < 0.4)) continue;
    if (code === 'cyr') { for (const [c, r] of Object.entries(CYR)) if (r.test(s)) { r.lastIndex = 0; return c; } const w = s.toLowerCase().match(/\p{L}+/gu) || []; return /ъ/i.test(s) && !/[ыэё]/i.test(s) && w.some((x) => BG.has(x)) ? 'bg' : 'ru'; }
    if (code === 'arab') return /[ٹڈےںھ]/.test(s) ? 'ur' : /[پچژگی]/.test(s) ? 'fa' : 'ar';
    return code;
  }
  const words = s.toLowerCase().replace(/[’`]/g, "'").match(/\p{L}+(?:'\p{L}+)*/gu) || []; let best = null; let top = 0; let second = 0;
  for (const [code, list] of Object.entries(WORDS)) {
    let n = 0; for (const w of words) if (list.has(w) || list.has(w.replace(/'/g, ''))) n += w.length > 3 ? 1.6 : w.length > 1 ? 1 : 0.4;
    const marks = MARKS[code] && s.match(MARKS[code]); if (marks) n += Math.min(2.5, marks.length * 0.8);
    if (n > top) { second = top; top = n; best = code; } else if (n > second) second = n;
  }
  return top >= 0.9 && top > second && top / words.length >= 0.15 ? best : null;
}
/** "pt-BR" → "pt". Chinese and Portuguese variants count as the same language when the question is whether a text needs translating. */
export const baseLang = (code) => (code ? String(code).toLowerCase().split(/[-_]/)[0].replace(/^(nb|nn)$/, 'no').replace(/^iw$/, 'he').replace(/^in$/, 'id').replace(/^(fil)$/, 'tl') : null);
/** Whether a text is worth translating into `to` without being asked: it has words, and they don't look like that language already. */
export function worthIt(text, to) {
  const d = detect(text); if (d) return baseLang(d) !== baseLang(to);
  const words = bareText(text).match(/\p{L}{2,}/gu) || []; return words.length >= 4 && words.join('').length >= 16;   // not recognised: short bits ("gg", names) are left alone
}
