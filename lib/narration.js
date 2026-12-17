// Text normalization before TTS (mirrors pipeline/pipeline.py) so the
// per-scene voice preview sounds like the final render.

const MONTHS = {
  en: ['January','February','March','April','May','June','July','August','September','October','November','December'],
  es: ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'],
  fr: ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'],
  pt: ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'],
  de: ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'],
  tr: ['Ocak','Şubat','Mart','Nisan','Mayıs','Haziran','Temmuz','Ağustos','Eylül','Ekim','Kasım','Aralık'],
  id: ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'],
  ru: ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'],
  ar: ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'],
  hi: ['जनवरी','फ़रवरी','मार्च','अप्रैल','मई','जून','जुलाई','अगस्त','सितंबर','अक्टूबर','नवंबर','दिसंबर'],
  sw: ['Januari','Februari','Machi','Aprili','Mei','Juni','Julai','Agosti','Septemba','Oktoba','Novemba','Desemba'],
};
const PERCENT = { en:'percent', es:'por ciento', fr:'pour cent', pt:'por cento', de:'Prozent', tr:'yüzde', id:'persen', ru:'процентов', ar:'بالمئة', hi:'प्रतिशत', sw:'asilimia', ja:'パーセント', ko:'퍼센트', zh:'百分之' };
const AND = { en:'and', es:'y', fr:'et', pt:'e', de:'und', tr:'ve', id:'dan', ru:'и', ar:'و', hi:'और', sw:'na', ja:'と', ko:'그리고', zh:'和' };
const PLUS = { en:'plus', es:'más', fr:'plus', pt:'mais', de:'plus', tr:'artı', id:'ditambah', ru:'плюс', ar:'زائد', hi:'प्लस', sw:'pamoja na', ja:'プラス', ko:'더하기', zh:'加' };
const EQUALS = { en:'equals', es:'igual a', fr:'égale', pt:'igual a', de:'gleich', tr:'eşittir', id:'sama dengan', ru:'равно', ar:'يساوي', hi:'बराबर', sw:'ni sawa na', ja:'イコール', ko:'같다', zh:'等于' };
const AT = { en:'at', es:'arroba', fr:'arobase', pt:'arroba', de:'at', tr:'et', id:'at', ru:'собака', ar:'آت', hi:'एट', sw:'at', ja:'アット', ko:'골뱅이', zh:'艾特' };
const DEGREES = { en:'degrees', es:'grados', fr:'degrés', pt:'graus', de:'Grad', tr:'derece', id:'derajat', ru:'градусов', ar:'درجات', hi:'डिग्री', sw:'digrii', ja:'度', ko:'도', zh:'度' };
const NUMBER_WORD = { en:'number', es:'número', fr:'numéro', pt:'número', de:'Nummer', tr:'numara', id:'nomor', ru:'номер', ar:'رقم', hi:'संख्या', sw:'nambari', ja:'番号', ko:'번호', zh:'号' };
const CURRENCIES = {
  $: { en:['dollars','cents'], es:['dólares','centavos'], fr:['dollars','cents'], pt:['dólares','centavos'], de:['Dollar','Cent'], tr:['dolar','sent'], id:['dolar','sen'], ru:['долларов','центов'], ar:['دولار','سنت'], hi:['डॉलर','सेंट'] },
  '€': { en:['euros','cents'], es:['euros','céntimos'], fr:['euros','centimes'], pt:['euros','cêntimos'], de:['Euro','Cent'], tr:['avro','sent'], id:['euro','sen'], ru:['евро','центов'], ar:['يورو','سنت'], hi:['यूरो','सेंट'] },
  '£': { en:['pounds','pence'], es:['libras','peniques'], fr:['livres','pence'], pt:['libras','pence'], de:['Pfund','Pence'], tr:['sterlin','peni'], id:['pound','pence'], ru:['фунтов','пенсов'], ar:['جنيه','بنس'], hi:['पाउंड','पेंस'] },
  '¥': { en:['yen',''], es:['yenes',''], fr:['yens',''], pt:['ienes',''], de:['Yen',''], tr:['yen',''], id:['yen',''], ru:['иен',''], ar:['ين',''], hi:['येन',''] },
};
const ABBREV_EN = [
  [/\be\.g\./gi, 'for example'], [/\bi\.e\./gi, 'that is'], [/\betc\./gi, 'et cetera'],
  [/\bvs\./gi, 'versus'], [/\bapprox\./gi, 'approximately'], [/\bMr\./gi, 'Mister'],
  [/\bMrs\./gi, 'Missus'], [/\bMs\./gi, 'Miss'], [/\bDr\./gi, 'Doctor'],
  [/\bProf\./gi, 'Professor'], [/\bJr\./gi, 'Junior'], [/\bSr\./gi, 'Senior'],
  [/\bInc\./gi, 'Incorporated'], [/\bLtd\./gi, 'Limited'], [/\bCorp\./gi, 'Corporation'],
  [/\bDept\./gi, 'Department'], [/\bGov\./gi, 'Governor'], [/\bSen\./gi, 'Senator'],
  [/\bRep\./gi, 'Representative'], [/\bAve\./gi, 'Avenue'], [/\bBlvd\./gi, 'Boulevard'],
  [/\bRd\./gi, 'Road'], [/\bJan\./gi, 'January'], [/\bFeb\./gi, 'February'],
  [/\bMar\./gi, 'March'], [/\bApr\./gi, 'April'], [/\bJun\./gi, 'June'],
  [/\bJul\./gi, 'July'], [/\bAug\./gi, 'August'], [/\bSep\./gi, 'September'],
  [/\bSept\./gi, 'September'], [/\bOct\./gi, 'October'], [/\bNov\./gi, 'November'],
  [/\bDec\./gi, 'December'], [/\bMon\./gi, 'Monday'], [/\bTue\./gi, 'Tuesday'],
  [/\bTues\./gi, 'Tuesday'], [/\bWed\./gi, 'Wednesday'], [/\bThu\./gi, 'Thursday'],
  [/\bThur\./gi, 'Thursday'], [/\bFri\./gi, 'Friday'], [/\bSat\./gi, 'Saturday'],
  [/\bSun\./gi, 'Sunday'], [/\bU\.S\.A\./g, 'United States of America'],
  [/\bU\.S\./g, 'United States'], [/\bUSA\b/g, 'United States of America'],
  [/\bUK\b/g, 'United Kingdom'], [/\bOK\b/g, 'okay'],
];
const UNITS_EN = [
  [/(?<=\d)\s?km\/h\b/gi, ' kilometers per hour'], [/(?<=\d)\s?mph\b/gi, ' miles per hour'],
  [/(?<=\d)\s?km\b/gi, ' kilometers'], [/(?<=\d)\s?kg\b/gi, ' kilograms'],
  [/(?<=\d)\s?cm\b/gi, ' centimeters'], [/(?<=\d)\s?mm\b/gi, ' millimeters'],
  [/(?<=\d)\s?ft\b/gi, ' feet'], [/(?<=\d)\s?lbs\b/gi, ' pounds'],
  [/(?<=\d)\s?oz\b/gi, ' ounces'], [/(?<=\d)\s?GB\b/g, ' gigabytes'],
  [/(?<=\d)\s?MB\b/g, ' megabytes'], [/(?<=\d)\s?TB\b/g, ' terabytes'],
  [/(?<=\d)\s?hrs?\b/gi, ' hours'], [/(?<=\d)\s?mins?\b/gi, ' minutes'],
  [/(?<=\d)\s?secs?\b/gi, ' seconds'],
];

const ONES = ['', 'one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const TENS = ['', '', 'twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
function enIntWords(n) {
  n = Math.trunc(Number(n));
  if (!Number.isFinite(n)) return String(n);
  if (n < 0) return 'minus ' + enIntWords(-n);
  if (n === 0) return 'zero';
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ', ' + enIntWords(n % 100) : '');
  for (const [size, name] of [[1e12,'trillion'],[1e9,'billion'],[1e6,'million'],[1000,'thousand']]) {
    if (n >= size) return enIntWords(Math.floor(n / size)) + ' ' + name + (n % size ? ', ' + enIntWords(n % size) : '');
  }
  return String(n);
}
function ordinalEnWord(word) {
  const map = { one:'first', two:'second', three:'third', five:'fifth', eight:'eighth', nine:'ninth', twelve:'twelfth' };
  if (map[word]) return map[word];
  if (word.endsWith('y')) return word.slice(0, -1) + 'ieth';
  return word + 'th';
}
function yearEnWords(y) {
  y = Math.trunc(Number(y));
  if (y < 1000) return numberToWords(y, 'en');
  const hi = Math.floor(y / 100); const lo = y % 100;
  if (lo === 0) return numberToWords(hi, 'en') + ' hundred';
  if (lo < 10) return numberToWords(hi, 'en') + ' oh ' + numberToWords(lo, 'en');
  return numberToWords(hi, 'en') + ' ' + numberToWords(lo, 'en');
}
function numberToWords(value, lang = 'en', ordinal = false) {
  if (lang !== 'en') return String(value);
  if (ordinal) {
    const n = Math.trunc(Number(value));
    const special = {1:'first',2:'second',3:'third',4:'fourth',5:'fifth',6:'sixth',7:'seventh',8:'eighth',9:'ninth',10:'tenth',11:'eleventh',12:'twelfth'};
    if (special[n]) return special[n];
    const base = enIntWords(n).replace(/,/g, '');
    if (base.includes('-')) {
      const parts = base.split('-');
      parts[parts.length - 1] = ordinalEnWord(parts[parts.length - 1]);
      return parts.join('-');
    }
    const words = base.split(' ');
    words[words.length - 1] = ordinalEnWord(words[words.length - 1]);
    return words.join(' ');
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  if (Math.abs(num - Math.round(num)) < 1e-9) return enIntWords(Math.round(num)).replace(/,/g, '');
  const [whole, frac] = String(num).split('.');
  return enIntWords(parseInt(whole, 10)).replace(/,/g, '') + ' point ' + frac.split('').map((c) => ONES[Number(c)] || c).join(' ');
}
function heurLang(text) {
  const t = String(text || '');
  if (/[\u0600-\u06FF]/.test(t)) return 'ar';
  if (/[\u0400-\u04FF]/.test(t)) return 'ru';
  if (/[\u0900-\u097F]/.test(t)) return 'hi';
  if (/[\u3040-\u30FF]/.test(t)) return 'ja';
  if (/[\uAC00-\uD7AF]/.test(t)) return 'ko';
  if (/[\u4E00-\u9FFF]/.test(t)) return 'zh';
  return 'en';
}
export function normalizeLang(value) {
  const s = String(value || '').trim().toLowerCase().replace('_', '-');
  if (!s || ['auto','detect','automatic','none','null','unknown'].includes(s)) return null;
  return s.split('-')[0] || null;
}
export function parsePronunciations(raw) {
  const items = [];
  const add = (term, say) => {
    term = String(term || '').trim(); say = String(say || '').trim();
    if (term && say) items.push([term, say]);
  };
  const parseLine = (line) => {
    line = String(line || '').trim();
    if (!line || line.startsWith('#')) return;
    for (const sep of ['=>', '=', ':', '->']) {
      const i = line.indexOf(sep);
      if (i > 0) { add(line.slice(0, i), line.slice(i + sep.length)); return; }
    }
  };
  if (typeof raw === 'string') raw.split(/\r?\n/).forEach(parseLine);
  else if (Array.isArray(raw)) {
    for (const it of raw) {
      if (typeof it === 'string') parseLine(it);
      else if (it && typeof it === 'object') add(it.term || it.from || it.word || it.grapheme, it.say || it.replacement || it.to || it.pronunciation || it.alias);
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) add(k, v);
  }
  items.sort((a, b) => b[0].length - a[0].length);
  return items;
}
export function parsePronunciationLines(text) {
  return parsePronunciations(String(text || '').split(/\r?\n/)).map(([term, say]) => ({ term, say }));
}
export function pronunciationLines(raw) {
  return parsePronunciations(raw).map(([term, say]) => `${term} = ${say}`).join('\n');
}
function applyPronunciations(text, pronunciations) {
  let out = String(text || '');
  for (const [term, say] of parsePronunciations(pronunciations)) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try { out = out.replace(new RegExp(`(?<!\\w)${esc}(?!\\w)`, 'giu'), say); }
    catch { out = out.split(term).join(say); }
  }
  return out;
}
function loc(table, lang, fallback) { return table[lang] || table.en || fallback; }

export function normalizeNarrationForTts(text, language, pronunciations) {
  let s = String(text || '').trim();
  if (!s) return '';
  const lang = normalizeLang(language) || heurLang(s);
  const months = MONTHS[lang] || MONTHS.en;

  s = s.replace(/https?:\/\/(\S+)/g, (_, p) => p.replace(/[./_-]+/g, ' '));
  s = s.replace(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+)\.([A-Za-z]{2,})\b/g, (_, a, b, c) => `${a.replace(/\./g, ' ')} at ${b.replace(/\./g, ' ')} dot ${c}`);

  s = s.replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (m, y, mo, d) => {
    y = Number(y); mo = Number(mo); d = Number(d);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return m;
    if (lang === 'en') return `${months[mo - 1]} ${numberToWords(d, lang, true)}, ${yearEnWords(y)}`;
    return `${numberToWords(d, lang)} ${months[mo - 1]} ${numberToWords(y, lang)}`;
  });
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m, a, b, y) => {
    a = Number(a); b = Number(b); y = Number(y);
    const mo = lang === 'en' ? a : b; const d = lang === 'en' ? b : a;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return m;
    if (lang === 'en') return `${months[mo - 1]} ${numberToWords(d, lang, true)}, ${yearEnWords(y)}`;
    return `${numberToWords(d, lang)} ${months[mo - 1]} ${numberToWords(y, lang)}`;
  });
  s = s.replace(/\b(\d{1,2}):(\d{2})\b/g, (m, h, mi) => {
    h = Number(h); mi = Number(mi);
    if (h > 23 || mi > 59) return m;
    if (lang === 'en') {
      const suffix = h < 12 ? ' AM' : ' PM';
      const h12 = h % 12 || 12;
      return mi === 0 ? `${numberToWords(h12, lang)} o'clock${suffix}` : `${numberToWords(h12, lang)} ${numberToWords(mi, lang)}${suffix}`;
    }
    return mi === 0 ? numberToWords(h, lang) : `${numberToWords(h, lang)} ${numberToWords(mi, lang)}`;
  });
  s = s.replace(/([$€£¥])\s?(\d[\d,]*(?:\.\d{1,2})?)/g, (m, sym, raw) => {
    const val = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(val)) return m;
    const names = CURRENCIES[sym]?.[lang] || CURRENCIES[sym]?.en || ['', ''];
    const whole = Math.trunc(val);
    const frac = Math.round((val - whole) * 100);
    if (lang === 'en') {
      let out = `${numberToWords(whole, lang)} ${names[0] || 'units'}`;
      if (frac) out += ` and ${numberToWords(frac, lang)} ${names[1] || 'cents'}`;
      return out;
    }
    return `${numberToWords(whole, lang)} ${names[0]}`.trim();
  });
  const pct = loc(PERCENT, lang, 'percent');
  s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s?%/g, (m, num) => lang === 'en' ? `${numberToWords(Number(num.replace(/,/g, '')))} ${pct}` : `${num} ${pct}`);

  if (lang === 'en') {
    s = s.replace(/\bSt\.\s+(?=[A-Z])/g, 'Saint ').replace(/\bSt\./g, 'Street');
    for (const [re, repl] of ABBREV_EN) s = s.replace(re, repl);
    for (const [re, repl] of UNITS_EN) s = s.replace(re, repl);
  }
  s = s.replace(/&/g, ` ${loc(AND, lang, 'and')} `)
    .replace(/\+/g, ` ${loc(PLUS, lang, 'plus')} `)
    .replace(/=/g, ` ${loc(EQUALS, lang, 'equals')} `)
    .replace(/@/g, ` ${loc(AT, lang, 'at')} `)
    .replace(/°/g, ` ${loc(DEGREES, lang, 'degrees')} `)
    .replace(/#\s?(?=\d)/g, `${loc(NUMBER_WORD, lang, 'number')} `);

  s = s.replace(/\b(\d{1,4})(?:st|nd|rd|th)\b/gi, (_, n) => numberToWords(Number(n), lang, true));
  s = s.replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d+\b/g, (m) => {
    const raw = m.replace(/,/g, '');
    if (lang !== 'en') return m;
    if (raw.includes('.')) return numberToWords(Number(raw), lang);
    const n = parseInt(raw, 10);
    if (raw.length === 4 && n >= 1900 && n <= 2099) {
      const hi = Math.floor(n / 100); const lo = n % 100;
      if (lo === 0) return numberToWords(hi, lang) + ' hundred';
      if (lo < 10) return numberToWords(hi, lang) + ' oh ' + numberToWords(lo, lang);
      return numberToWords(hi, lang) + ' ' + numberToWords(lo, lang);
    }
    return numberToWords(n, lang);
  });
  s = s.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
  s = applyPronunciations(s, pronunciations);
  return s.replace(/\s+/g, ' ').trim();
}
