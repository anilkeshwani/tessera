const SMALL = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['thousand', 'million', 'billion', 'trillion'];
const ORDINALS: Readonly<Record<string, string>> = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth',
};
const TRILLION_LIMIT = 1e15;

function digitsToWords(digits: string): string {
  return Array.from(digits, (digit) => SMALL[Number(digit)]).join(' ');
}

export function numberToWords(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (n < 0) return `minus ${numberToWords(-n)}`;
  if (n >= TRILLION_LIMIT || !Number.isInteger(n)) {
    const [whole, decimal] = n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 }).split('.');
    const base = n >= TRILLION_LIMIT ? digitsToWords(whole) : numberToWords(Number(whole));
    return decimal ? `${base} point ${digitsToWords(decimal)}` : base;
  }
  if (n < 20) return SMALL[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${SMALL[n % 10]}` : '');
  if (n < 1000) return `${SMALL[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberToWords(n % 100)}` : ''}`;

  const groups: string[] = [];
  for (const scale of SCALES) {
    const group = n % 1000;
    n = Math.floor(n / 1000);
    if (group) groups.unshift(numberToWords(group));
    if (!n) break;
    if (n % 1000) groups.unshift(scale);
  }
  if (n) groups.unshift(numberToWords(n));
  return groups.join(' ');
}

export function ordinalWords(n: number): string {
  return numberToWords(n).replace(/[a-z]+$/, (word) => ORDINALS[word] ?? (word.endsWith('y') ? `${word.slice(0, -1)}ieth` : `${word}th`));
}

export const SAY_AS_WORD: ReadonlySet<string> = new Set([
  'NASA', 'NATO', 'SaaS', 'OPEC', 'UNESCO', 'FIFA', 'GIF', 'JPEG', 'LAN', 'RAM', 'ROM', 'SIM',
]);

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
];
function asciiCasePattern(pattern: string): string {
  return pattern.replace(/[a-z]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);
}

const SHORT_MONTH = asciiCasePattern('(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)');
const MONTH = `(?:${asciiCasePattern(MONTHS.join('|'))}|${SHORT_MONTH}\\.?)`;
const NUMBER = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`;
const SIGN = String.raw`(?:(?<!\S)-)?`;
const RANGE_MARK = String.raw`[-\u2013]`;
const WORD = String.raw`[\p{L}\p{N}_]`;
const START = `(?<!${WORD})`;
const END = `(?!${WORD})`;
const UNITS: Readonly<Record<string, [string, string]>> = {
  km: ['kilometer', 'kilometers'], kg: ['kilogram', 'kilograms'], GB: ['gigabyte', 'gigabytes'],
  MB: ['megabyte', 'megabytes'], TB: ['terabyte', 'terabytes'], GHz: ['gigahertz', 'gigahertz'],
  ms: ['millisecond', 'milliseconds'], s: ['second', 'seconds'], fps: ['frame per second', 'frames per second'],
  mph: ['mile per hour', 'miles per hour'], '°C': ['degree Celsius', 'degrees Celsius'],
  '°F': ['degree Fahrenheit', 'degrees Fahrenheit'], kWh: ['kilowatt-hour', 'kilowatt-hours'],
  MW: ['megawatt', 'megawatts'], Hz: ['hertz', 'hertz'], cm: ['centimeter', 'centimeters'],
  mm: ['millimeter', 'millimeters'], m: ['meter', 'meters'], x: ['times', 'times'],
  '%': ['percent', 'percent'], bps: ['basis points', 'basis points'],
};
const MEASURE = `(?:${Object.keys(UNITS).join('|')})`;
const CURRENCIES: Readonly<Record<string, [string, string, string?, string?]>> = {
  '$': ['dollar', 'dollars', 'cent', 'cents'], '€': ['euro', 'euros', 'cent', 'cents'],
  '£': ['pound', 'pounds', 'penny', 'pence'], USD: ['US dollar', 'US dollars', 'cent', 'cents'],
  EUR: ['euro', 'euros', 'cent', 'cents'], GBP: ['British pound', 'British pounds', 'penny', 'pence'],
  '¥': ['yen', 'yen'], JPY: ['yen', 'yen'],
};
const CURRENCY = String.raw`(?:[$€£¥]|USD|EUR|GBP|JPY)`;
const MAGNITUDES: Readonly<Record<string, string>> = {
  k: 'thousand', m: 'million', mn: 'million', b: 'billion', bn: 'billion', t: 'trillion', tn: 'trillion',
};
const MAGNITUDE = `(?:${asciiCasePattern(SCALES.join('|'))}|mn|bn|tn|[kKmMBbT])`;
const FISCAL_YEAR = String.raw`FY\s*(?:\d{4}|\d{2})`;
const ABBREVIATIONS: Readonly<Record<string, string>> = {
  'e.g.': 'for example', 'i.e.': 'that is', 'etc.': 'et cetera', vs: 'versus', 'vs.': 'versus',
  'approx.': 'approximately', 'dr.': 'Doctor', 'mr.': 'Mister', 'mrs.': 'Missus', 'ms.': 'Mizz',
  'prof.': 'Professor', 'st.': 'Saint', 'inc.': 'Incorporated', 'ltd.': 'Limited', 'corp.': 'Corporation',
  'co.': 'Company', 'no.': 'number', 'pp.': 'pages', 'p.': 'page', yoy: 'year over year', qoq: 'quarter over quarter',
  mom: 'month over month', ytd: 'year to date', 'm&a': 'M and A', 'r&d': 'R and D', 'p&l': 'P and L', 'q&a': 'Q and A',
};
const SYMBOLS: Readonly<Record<string, string>> = {
  '&': 'and', '/': 'slash', '~': 'about', '→': 'to', '->': 'to', '←': 'from', '≥': 'at least', '>=': 'at least',
  '≤': 'at most', '<=': 'at most', '>': 'greater than', '<': 'less than', '=': 'equals', '+': 'plus', '±': 'plus or minus',
  '×': 'times', '#': 'number', '@': 'at', '§': 'section',
};
const FILE_EXTENSIONS = asciiCasePattern('md|txt|json|ya?ml|toml|csv|tsv|pdf|docx?|xlsx?|pptx?|html?|css|(?:c|m)?(?:j|t)sx?|py|rs|go|java|cpp|png|jpe?g|gif|webp|svg|mp[34]|wav|zip|sh|sql|xml|log|ini|conf|env');
const PATH_CHAR = String.raw`[\p{L}\p{N}_.~-]`;
const PATH_SEGMENT = `${PATH_CHAR}+`;
const PATH_START = `(?<!${PATH_CHAR})${WORD}${PATH_CHAR}*`;

function writtenNumber(text: string): string {
  const [whole, decimal] = text.replace(/,/g, '').split('.');
  const sign = whole.startsWith('-') ? 'minus ' : '';
  const digits = whole.replace(/^-/, '');
  const amount = digits.length > 15 || (digits.length > 1 && digits.startsWith('0'))
    ? digitsToWords(digits)
    : numberToWords(Number(digits));
  return `${sign}${amount}${decimal === undefined ? '' : ` point ${digitsToWords(decimal)}`}`;
}

function isYear(year: number): boolean {
  return year >= 1100 && year <= 2099;
}

function yearWords(year: number): string {
  const century = Math.floor(year / 100);
  const rest = year % 100;
  if (!isYear(year) || (century === 20 && rest < 10)) return numberToWords(year);
  const ending = rest === 0 ? 'hundred' : rest < 10 ? `oh ${SMALL[rest]}` : numberToWords(rest);
  return `${numberToWords(century)} ${ending}`;
}

const YEAR_CONTEXT = new RegExp(`\\b(?:in|since|by|fiscal|calendar|${MONTH})\\s+$`, 'i');

function monthIndex(month: string): number {
  return MONTHS.findIndex((name) => name.toLowerCase().startsWith(month.slice(0, 3).toLowerCase()));
}

function dateWords(text: string): string {
  let year: number | undefined;
  let month: number;
  let day: number;
  if (/^\d{4}-/.test(text)) {
    [year, month, day] = text.split('-').map(Number);
  } else if (text.includes('/')) {
    [month, day, year] = text.split('/').map(Number);
  } else {
    const [first, second, third] = text.replace(/[,\.]/g, '').split(/\s+/);
    const monthFirst = /^[a-z]/i.test(first);
    month = monthIndex(monthFirst ? first : second) + 1;
    day = Number(monthFirst ? second : first);
    if (third !== undefined) year = Number(third);
  }
  const leap = year === undefined || (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0));
  const lastDay = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  if (month < 1 || month > 12 || day < 1 || day > lastDay) return text;
  const date = `${MONTHS[month - 1]} ${ordinalWords(day)}`;
  return year === undefined ? date : `${date}, ${yearWords(year)}`;
}

function rangeWords(first: string, last: string, useYears = false): string {
  if (/^\d+$/.test(first) && /^\d+$/.test(last) && (/^0\d/.test(first) || /^0\d/.test(last))) {
    return `${digitsToWords(first)} ${digitsToWords(last)}`;
  }
  if (useYears && [first, last].every((value) => /^\d{4}$/.test(value) && isYear(Number(value)))) {
    return `${yearWords(Number(first))} to ${yearWords(Number(last))}`;
  }
  return `${writtenNumber(first)} to ${writtenNumber(last)}`;
}

const CURRENCY_PARTS = new RegExp(String.raw`^(-?)(${CURRENCY})\s*(-?${NUMBER})(?:${RANGE_MARK}(${NUMBER}))?\s*(${MAGNITUDE})?$`, 'u');
const RANGE_PARTS = new RegExp(`^(-?${NUMBER})${RANGE_MARK}(${NUMBER})(?:\\s*(${MEASURE}))?$`, 'u');
const MEASURE_PARTS = new RegExp(`^(-?${NUMBER})\\s*(${MEASURE})$`, 'u');

function currencyWords(text: string): string {
  const [, sign, currency, first, last, magnitude] = CURRENCY_PARTS.exec(text)!;
  const [singular, plural, cent, cents] = CURRENCIES[currency];
  const negative = sign || first.startsWith('-') ? 'minus ' : '';
  const amount = first.replace(/^-/, '');
  const scale = magnitude?.toLowerCase();
  const scaled = scale ? ` ${MAGNITUDES[scale] ?? scale}` : '';
  if (last) {
    return `${negative}${rangeWords(amount, last)}${scaled} ${plural}`;
  }
  if (scaled) return `${negative}${writtenNumber(amount)}${scaled} ${plural}`;
  const [whole, decimal = ''] = amount.split('.');
  const major = `${writtenNumber(whole)} ${Number(whole) === 1 ? singular : plural}`;
  if (decimal.length > 2 || (!cents && decimal)) return `${negative}${writtenNumber(amount)} ${plural}`;
  const minor = Number(decimal.padEnd(2, '0'));
  if (!minor) return `${negative}${major}`;
  const fraction = `${numberToWords(minor)} ${minor === 1 ? cent : cents}`;
  return `${negative}${Number(whole) === 0 ? fraction : `${major} and ${fraction}`}`;
}

function timeWords(token: string, at: number, text: string): string {
  const [, hour, minute, meridiem] = /^(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i.exec(token)!;
  const hours = numberToWords(Number(hour));
  const minutes = Number(minute ?? 0);
  const period = meridiem ? finalPeriod(meridiem, text.slice(at + token.length)) : '';
  const ending = meridiem ? ` ${meridiem[0].toLowerCase()} m${period}` : '';
  if (minutes === 0) return `${hours}${ending || " o'clock"}`;
  return `${hours} ${minutes < 10 ? 'oh ' : ''}${numberToWords(minutes)}${ending}`;
}

function finalPeriod(token: string, tail: string): string {
  return token.endsWith('.') && /^[\p{Pe}"'”’]*\s*$/u.test(tail) ? '.' : '';
}

function fractionWords(text: string): string {
  const [numerator, denominator] = text.split('/');
  const words = writtenNumber(numerator);
  if (numerator === '1' && denominator === '2') return 'one half';
  if (denominator === '3' && /^[12]$/.test(numerator)) return `${words} ${numerator === '1' ? 'third' : 'thirds'}`;
  if (denominator === '4' && /^[13]$/.test(numerator)) return `${words} ${numerator === '1' ? 'quarter' : 'quarters'}`;
  return `${words} over ${writtenNumber(denominator)}`;
}

function pathWords(text: string): string {
  return text.replace(/^~(?=\/)/, 'home').replace(/\//g, ' slash ').replace(/\./g, ' dot ').trim();
}

function fiscalYearWords(token: string): string {
  const year = token.slice(2).trim();
  return `fiscal ${yearWords(year.length === 2 ? 2000 + Number(year) : Number(year))}`;
}

function quarterWords(token: string, at: number, text: string): string {
  const quarter = Number(token[1]);
  const year = token.slice(2).trim();
  if (!year && !/^\s+FY\b/.test(text.slice(at + token.length))) return `Q ${SMALL[quarter]}`;
  const article = /\bthe\s+$/i.test(text.slice(0, at)) ? '' : 'the ';
  const spokenQuarter = `${article}${ordinalWords(quarter)} quarter`;
  if (!year) return spokenQuarter;
  const period = year.startsWith('FY') ? fiscalYearWords(year) : yearWords(Number(year));
  return `${spokenQuarter} of ${period}`;
}

function dropRepeatedAbbreviations(text: string): string {
  return text.replace(/\s+\(([\p{L}&]{2,})\)/gu, (token, abbreviation: string, at: number) => {
    const letters = abbreviation.toLowerCase().replace(/&/g, 'a');
    const word = String.raw`\p{L}[\p{L}\p{M}'’]*`;
    const suffix = new RegExp(String.raw`${START}(?:${word}[\s-]+){${[...letters].length - 1}}${word}$`, 'u');
    const phrase = suffix.exec(text.slice(0, at))?.[0];
    const initials = phrase?.split(/[\s-]+/).map((word) => [...word][0].toLowerCase()).join('');
    return initials === letters ? '' : token;
  });
}

type Rule = [pattern: string, speech: (token: string, at: number, text: string) => string];

// Match written tokens once so that generated speech cannot be mistaken for another token.
const RULES: Rule[] = [
  [`${START}${SIGN}${CURRENCY}\\s*-?${NUMBER}(?:${RANGE_MARK}${NUMBER})?(?:\\s*${MAGNITUDE})?${END}`, currencyWords],
  [String.raw`(?<![\p{L}\p{N}_.%+-])[\p{L}\p{N}_%+-]+(?:\.[\p{L}\p{N}_%+-]+)*@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}${END}`, (token) =>
    token.replace(/@/g, ' at ').replace(/\./g, ' dot ').replace(/\+/g, ' plus ').replace(/_/g, ' underscore ')],
  [String.raw`${PATH_START}(?:/${PATH_SEGMENT})*\.(?:${FILE_EXTENSIONS})${END}`, pathWords],
  [String.raw`${START}(?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4}|${MONTH}\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+${MONTH}\s+\d{4}|${MONTH}\s+(?:0?[1-9]|[12]\d|3[01]))${END}(?![.:]\d)`, dateWords],
  [`${START}[Aa][Nn][Dd]/[Oo][Rr]${END}`, () => 'and or'],
  [String.raw`${START}(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[aApP]\.?[mM]\.?)?${END}|${START}(?:0?[1-9]|1[0-2])\s*[aApP]\.?[mM]\.?${END}`, timeWords],
  [String.raw`${START}(?:[vV]\d+(?:\.\d+)*|\d+(?:\.\d+){2,})${END}`, (token) => {
    const version = /^[vV]/.test(token);
    const parts = token.replace(/^[vV]/, '').split('.').map(writtenNumber);
    return `${version ? 'version ' : ''}${parts.join(' point ')}`;
  }],
  [String.raw`${START}\d+(?:${RANGE_MARK}\d+){2,}${END}`, (token) => token.split(/[-\u2013]/).map(digitsToWords).join(' ')],
  [String.raw`${START}${SIGN}${NUMBER}${RANGE_MARK}${NUMBER}(?:\s*${MEASURE})?${END}`, (token) => {
    const [, first, last, unit] = RANGE_PARTS.exec(token)!;
    return `${rangeWords(first, last, !unit)}${unit ? ` ${UNITS[unit][1]}` : ''}`;
  }],
  [String.raw`${START}\d+/\d+${END}(?!/)`, fractionWords],
  [String.raw`(?:${START}(?:~|\.\.?)?/${PATH_SEGMENT}(?:/${PATH_SEGMENT})*/?|${PATH_START}/(?:${PATH_SEGMENT}(?:/${PATH_SEGMENT})*/?)?|${START}(?:~|\.\.?)/)(?<!\.)${END}`, pathWords],
  [String.raw`${START}Q[1-4]${END}(?:\s+(?:${FISCAL_YEAR}|(?:1[1-9]|20)\d{2})${END}(?![.:]\d))?`, quarterWords],
  [String.raw`${START}${FISCAL_YEAR}${END}`, fiscalYearWords],
  [String.raw`${START}H[12]${END}`, (token) => `H ${SMALL[Number(token[1])]}`],
  [String.raw`${START}\d+(?:st|nd|rd|th)${END}`, (token) => ordinalWords(Number(token.slice(0, -2)))],
  [`${START}${SIGN}${NUMBER}\\s*${MEASURE}${END}`, (token) => {
    const [, amount, unit] = MEASURE_PARTS.exec(token)!;
    return `${writtenNumber(amount)} ${UNITS[unit][Math.abs(Number(amount.replace(/,/g, ''))) === 1 ? 0 : 1]}`;
  }],
  [String.raw`${START}\d+[A-Z]${END}`, (token) => `${writtenNumber(token.slice(0, -1))} ${token.at(-1)}`],
  [`${START}${SIGN}${NUMBER}${END}`, (token, at, text) => {
    const dateContext = YEAR_CONTEXT.test(text.slice(Math.max(0, at - 40), at));
    if (/^\d{4}$/.test(token) && isYear(Number(token)) && (dateContext || /^\s*\d{4}[.!?]?\s*$/.test(text))) {
      return yearWords(Number(token));
    }
    return writtenNumber(token);
  }],
  [`${START}${SHORT_MONTH}\\.?(?=\\s+\\d)`, (token) => MONTHS[monthIndex(token)]],
  [String.raw`${START}(?:[A-Z]\.)+[A-Z]\.?${END}(?!\.[A-Z])`, (token, at, text) => {
    const letters = token.match(/[A-Z]/g)!.join(' ');
    return letters + finalPeriod(token, text.slice(at + token.length));
  }],
  [String.raw`${START}(?:[Ss]t\.(?=\s+\p{Lu})|[Nn]o\.(?=\s+\d)|[Ee]\.g\.|[Ii]\.e\.|[Ee]tc\.|[Vv]s(?:\.|${END})|[Aa]pprox\.|[Dd]r\.|[Mm]r\.|[Mm]rs\.|[Mm]s\.|[Pp]rof\.|[Ii]nc\.|[Ll]td\.|[Cc]orp\.|[Cc]o\.|[Pp]p?\.(?=\s+\d)|(?:YoY|QoQ|MoM|YTD|M&A|R&D|P&L|Q&A)${END})`, (token) => ABBREVIATIONS[token.toLowerCase()]],
  [`${START}[A-Z]{2,5}${END}`, (token) => SAY_AS_WORD.has(token) ? token : token.split('').join(' ')],
  [String.raw`->|[→←≥≤=±&§]|>=|<=|(?<=\d\s*)[<>+×](?=\s*-?\d)|(?<=\p{L}\s*)/(?=\s*\p{L})|[~#](?=\s*[-+]?\d)|${START}@(?=${WORD})`, (token) => ` ${SYMBOLS[token]} `],
  [String.raw`\u2026|\.{3,}`, () => '...'],
];
const TOKENS = new RegExp(RULES.map(([pattern], i) => `(?<rule${i}>${pattern})`).join('|'), 'gu');

export function normalizeForSpeech(text: string, _opts?: { locale?: 'en' }): string {
  text = dropRepeatedAbbreviations(text);
  return text.replace(TOKENS, (token: string, ...args: unknown[]) => {
    const groups = args.at(-1) as Record<string, string | undefined>;
    const rule = RULES.findIndex((_, i) => groups[`rule${i}`] !== undefined);
    return RULES[rule][1](token, args.at(-3) as number, text);
  }).replace(/\s+/g, ' ').trim();
}
