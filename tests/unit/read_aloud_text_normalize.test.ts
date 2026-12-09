import { describe, expect, it } from 'vitest';
import { normalizeForSpeech, numberToWords, ordinalWords, SAY_AS_WORD } from '@/features/readAloud/text/normalize';

const examples: [string, string][] = [
  ['1,250', 'one thousand two hundred fifty'],
  ['2026', 'twenty twenty-six'],
  ['1999', 'nineteen ninety-nine'],
  ['2000', 'two thousand'],
  ['2005', 'two thousand five'],
  ['in 2026, since 1999, by 2005', 'in twenty twenty-six, since nineteen ninety-nine, by two thousand five'],
  ['May 1905', 'May nineteen oh five'],
  ['There were 2026 tickets.', 'There were two thousand twenty-six tickets.'],
  ['2,000,000,000,005', 'two trillion five'],
  ['1000000000000001', 'one zero zero zero zero zero zero zero zero zero zero zero zero zero zero one'],
  ['3.5 and 0.25', 'three point five and zero point two five'],
  ['-4 and -0.25', 'minus four and minus zero point two five'],
  ['$4.2M or $1.5bn or $12B', 'four point two million dollars or one point five billion dollars or twelve billion dollars'],
  ['$4.6 million, €3.4 billion and ¥6.2 billion', 'four point six million dollars, three point four billion euros and six point two billion yen'],
  ['$5-10 Thousand and $52.0 million', 'five to ten thousand dollars and fifty-two point zero million dollars'],
  ['$0.87 and $1.06', 'eighty-seven cents and one dollar and six cents'],
  ['€300k and £20', 'three hundred thousand euros and twenty pounds'],
  ['$3.99; $1.01; $0.05', 'three dollars and ninety-nine cents; one dollar and one cent; five cents'],
  ['USD 5m and $3mn and €2tn and $4T and £5K and $6b', 'five million US dollars and three million dollars and two trillion euros and four trillion dollars and five thousand pounds and six billion dollars'],
  ['12% and -3.5% and 25 bps', 'twelve percent and minus three point five percent and twenty-five basis points'],
  ['1st 22nd 103rd 40th', 'first twenty-second one hundred third fortieth'],
  ['2019-2021, 2019\u20132021', 'twenty nineteen to twenty twenty-one, twenty nineteen to twenty twenty-one'],
  ['5-10%, pp. 4-7 and $5-10M', 'five to ten percent, pages four to seven and five to ten million dollars'],
  ['010-23, 123-045, 555-123-4567', 'zero one zero two three, one two three zero four five, five five five one two three four five six seven'],
  ['2026-12-09', 'December ninth, twenty twenty-six'],
  ['Dec 9, 2026', 'December ninth, twenty twenty-six'],
  ['dec. 9, 2026', 'December ninth, twenty twenty-six'],
  ['9 December 2026', 'December ninth, twenty twenty-six'],
  ['12/09/2026', 'December ninth, twenty twenty-six'],
  ['2024-02-29', 'February twenty-ninth, twenty twenty-four'],
  ['March 12. Meet March 26, 2026.', 'March twelfth. Meet March twenty-sixth, twenty twenty-six.'],
  ['February 29 and May 2026', 'February twenty-ninth and May twenty twenty-six'],
  ['9:30 UTC, 14:05 CET, 12:00 PT', "nine thirty U T C, fourteen oh five C E T, twelve o'clock P T"],
  ['9:00 am / 9am / 9 a.m.', 'nine a m / nine a m / nine a m.'],
  ['3:42 p.m. and 1:01', 'three forty-two p m and one oh one'],
  ['It starts at 10:30 a.m.', 'It starts at ten thirty a m.'],
  ['It ends at 5:00 p.m.', 'It ends at five p m.'],
  ['Meet at 5:00 p.m. Eastern Time.', 'Meet at five p m Eastern Time.'],
  ['She said "10:30 a.m."', 'She said "ten thirty a m."'],
  ['5 km, 10kg, 3 GB, 500 MB, 2 TB, 16 GHz', 'five kilometers, ten kilograms, three gigabytes, five hundred megabytes, two terabytes, sixteen gigahertz'],
  ['100 ms, 3 s, 60 fps, 5 mph', 'one hundred milliseconds, three seconds, sixty frames per second, five miles per hour'],
  ['20 °C, 20°C, 1°F, -4°F', 'twenty degrees Celsius, twenty degrees Celsius, one degree Fahrenheit, minus four degrees Fahrenheit'],
  ['3x, 10x, 1 kWh, 2 MW, 3 Hz, 4 cm, 5 mm, 6 m', 'three times, ten times, one kilowatt-hour, two megawatts, three hertz, four centimeters, five millimeters, six meters'],
  ['unit s, m, MHz', 'unit s, m, MHz'],
  ['e.g. i.e. etc. vs. vs approx.', 'for example that is et cetera versus versus approximately'],
  ['Dr. Mr. Mrs. Ms. Prof. St. Paul', 'Doctor Mister Missus Mizz Professor Saint Paul'],
  ['Turn at Main St. near the yard.', 'Turn at Main St. near the yard.'],
  ['Inc. Ltd. Corp. Co. No. 5', 'Incorporated Limited Corporation Company number five'],
  ['Jan. 2 and Sept. 5', 'January second and September fifth'],
  ['Q1 Q2 Q3 Q4 Q5 H1 H2 H3 FY25 FY2025', 'Q one Q two Q three Q four Q5 H one H two H3 fiscal twenty twenty-five fiscal twenty twenty-five'],
  ['Q3 FY25, the Q2 FY2024 and Q4 2026', 'the third quarter of fiscal twenty twenty-five, the second quarter of fiscal twenty twenty-four and the fourth quarter of twenty twenty-six'],
  ['fiscal 2025 and calendar 2026', 'fiscal twenty twenty-five and calendar twenty twenty-six'],
  ['Room 4B, grid 12C and label A4B', 'Room four B, grid twelve C and label A4B'],
  ['YoY QoQ MoM YTD M&A R&D P&L Q&A', 'year over year quarter over quarter month over month year to date M and A R and D P and L Q and A'],
  ['Year Over Year (YoY), annual recurring revenue (ARR) and quality assurance (qa).', 'Year Over Year, annual recurring revenue and quality assurance.'],
  ['Revenue (ARR) and mergers and acquisitions (M&A).', 'Revenue (A R R) and mergers and acquisitions.'],
  ['CEO CFO API ARR AI', 'C E O C F O A P I A R R A I'],
  ['U.S. dollar and the U.S.', 'U S dollar and the U S.'],
  ['NASA NATO SaaS OPEC UNESCO FIFA GIF JPEG LAN RAM ROM SIM', 'NASA NATO SaaS OPEC UNESCO FIFA GIF JPEG LAN RAM ROM SIM'],
  ['v0.5.0, v2, 3.10.1', 'version zero point five point zero, version two, three point ten point one'],
  ['a & b, input/output, and/or', 'a and b, input slash output, and or'],
  ['1/2, 3/4, 2/3 and 7/10', 'one half, three quarters, two thirds and seven over ten'],
  ['~5 → 6 -> 7 ← 8', 'about five to six to seven from eight'],
  ['2≥1, 2>=1, 1≤2, 1<=2', 'two at least one, two at least one, one at most two, one at most two'],
  ['4>2 2<4 2=2 3+4 3 ± 4 5×2', 'four greater than two two less than four two equals two three plus four three plus or minus four five times two'],
  ['4 > -2', 'four greater than minus two'],
  ['#5 @okafor §2', 'number five at okafor section two'],
  ['Wait… then wait...', 'Wait... then wait...'],
  ['src/core/app.ts', 'src slash core slash app dot ts'],
  ['~/Documents/report.pdf', 'home slash Documents slash report dot pdf'],
  ['Open src/ or /usr/local/.', 'Open src slash or slash usr slash local slash.'],
  ['README.md, config.yaml.', 'README dot md, config dot yaml.'],
  ['2026-12-09.MD and 1/2.pdf', '2026-12-09 dot MD and 1 slash 2 dot pdf'],
  ['example.com stays.  \t\n Next.', 'example.com stays. Next.'],
  ['Write to support@example.com or visit example.org/help.', 'Write to support at example dot com or visit example dot org slash help.'],
  ['Email first.last+help@example.co.uk.', 'Email first dot last plus help at example dot co dot uk.'],
];

describe('normalizeForSpeech', () => {
  it.each(examples)('reads %s', (input, expected) => {
    expect(normalizeForSpeech(input, { locale: 'en' })).toBe(expected);
  });

  it('exports the exception list for initialisms', () => {
    expect(SAY_AS_WORD.has('NASA')).toBe(true);
    expect(SAY_AS_WORD.has('AI')).toBe(false);
  });
});

describe('English number words', () => {
  it.each([
    [0, 'zero'], [20, 'twenty'], [105, 'one hundred five'], [-42, 'minus forty-two'],
    [1_234_567_890_012, 'one trillion two hundred thirty-four billion five hundred sixty-seven million eight hundred ninety thousand twelve'],
  ])('reads the cardinal %s', (input, expected) => {
    expect(numberToWords(input)).toBe(expected);
  });

  it.each([[1, 'first'], [12, 'twelfth'], [21, 'twenty-first'], [99, 'ninety-ninth'], [103, 'one hundred third'], [1000, 'one thousandth']])(
    'reads the ordinal %s', (input, expected) => expect(ordinalWords(input)).toBe(expected),
  );
});
