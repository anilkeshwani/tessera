import { describe, expect, it } from 'vitest';
import { Duration, Env, FileValue, LinkValue, Scope, compileExpression, createRows, runExpression, toStr, type Value } from '@/features/bases/engine';
import { makeSource, type TestNote } from './bases_testkit';

const NOW = new Date(2024, 5, 15, 12, 30, 0);
const notes: TestNote[] = [
  {
    path: 'Projects/Alpha.md',
    fm: { price: 12.5, age: 5, status: 'Open', done: false, tags: ['x', 'y'], due: '2024-06-01', owner: '[[People/Ann]]', nested: { a: 1, b: [1, 2] }, empty: '', hours: 3 },
    tags: ['#project/web', '#book'],
    links: ['Textbook', 'People/Ann'],
  },
  { path: 'People/Ann.md', fm: { role: 'dev', hours: 2 } },
  { path: 'Textbook.md', fm: { hours: 4 } },
  { path: 'note.txt' },
];

function setup(thisPath?: string) {
  const source = makeSource(notes, { due: 'date' });
  const scope = new Scope(source, NOW);
  if (thisPath) {
    scope.thisPath = thisPath;
    scope.thisValue = new FileValue(source, source.record(thisPath)!);
  }
  const row = createRows(source).find((r) => r.rec.path === 'Projects/Alpha.md')!;
  const env = new Env(row, scope);
  return { env, scope, source };
}

function ev(src: string, env = setup().env): Value {
  const c = compileExpression(src);
  if (c.error) throw new Error(c.error);
  return c.fn(env);
}

describe('literals and operators', () => {
  it('does arithmetic', () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('(1 + 2) * 3')).toBe(9);
    expect(ev('10 / 4')).toBe(2.5);
    expect(ev('10 % 4')).toBe(2);
    expect(ev('-3 + 1')).toBe(-2);
    expect(ev('price * 2')).toBe(25);
    expect(ev('missing + 1')).toBeNull();
  });
  it('concatenates strings', () => {
    expect(ev('"a" + "b"')).toBe('ab');
    expect(ev('"n=" + 5')).toBe('n=5');
    expect(ev("'it' + \" ok\"")).toBe('it ok');
  });
  it('compares', () => {
    expect(ev('price > 2.1')).toBe(true);
    expect(ev('price <= 12.5')).toBe(true);
    expect(ev('age < 5')).toBe(false);
    expect(ev('"a" < "b"')).toBe(true);
    expect(ev('status == "Open"')).toBe(true);
    expect(ev('status != "Open"')).toBe(false);
    expect(ev('missing > 1')).toBe(false);
    expect(ev('missing == null')).toBe(true);
    expect(ev('1 == "1"')).toBe(false);
  });
  it('does boolean logic with JavaScript semantics', () => {
    expect(ev('true && false')).toBe(false);
    expect(ev('false || 3')).toBe(3);
    expect(ev('!missing')).toBe(true);
    expect(ev('!!status')).toBe(true);
    expect(ev('price > 1 && status == "Open"')).toBe(true);
  });
  it('builds lists and objects and indexes them', () => {
    expect(ev('[1, 2, 3][1]')).toBe(2);
    expect(ev('[1, 2, 3][-1]')).toBe(3);
    expect(ev('[1,2][5]')).toBeNull();
    expect(ev('{"a": 1}.a')).toBe(1);
    expect(ev('{"a": 1}["a"]')).toBe(1);
    expect(ev('nested.b[1]')).toBe(2);
    expect(ev('nested["a"]')).toBe(1);
    expect(ev('"hello"[1]')).toBe('e');
  });
  it('compares lists and objects by value', () => {
    expect(ev('[1, 2] == [1, 2]')).toBe(true);
    expect(ev('{"a": 1} == {"a": 1}')).toBe(true);
    expect(ev('[1] == [2]')).toBe(false);
  });
});

describe('property references', () => {
  it('reads bare, note. and indexed properties', () => {
    expect(ev('price')).toBe(12.5);
    expect(ev('note.price')).toBe(12.5);
    expect(ev('note["price"]')).toBe(12.5);
    expect(ev('note.missing')).toBeNull();
  });
  it('reads file properties', () => {
    expect(ev('file.name')).toBe('Alpha.md');
    expect(ev('file.basename')).toBe('Alpha');
    expect(ev('file.path')).toBe('Projects/Alpha.md');
    expect(ev('file.folder')).toBe('Projects');
    expect(ev('file.ext')).toBe('md');
    expect(ev('file.size')).toBe(100);
    expect(ev('file.tags')).toEqual(['#project/web', '#book']);
    expect(ev('file.properties.age')).toBe(5);
    expect((ev('file.ctime') as Date).getTime()).toBe(Date.UTC(2024, 0, 1));
    expect((ev('file.links') as LinkValue[]).map((l) => l.resolved)).toEqual(['Textbook.md', 'People/Ann.md']);
    expect(ev('file.backlinks')).toEqual([]);
  });
  it('evaluates formulas, with references between them', () => {
    const { env, scope } = setup();
    scope.formulas.set('double', compileExpression('price * 2'));
    scope.formulas.set('label', compileExpression('formula.double + " x"'));
    expect(ev('formula.label', env)).toBe('25 x');
    expect(ev('formula.nothing', env)).toBeNull();
  });
  it('reports circular formulas and yields null', () => {
    const { env, scope } = setup();
    scope.formulas.set('a', compileExpression('formula.b'));
    scope.formulas.set('b', compileExpression('formula.a'));
    expect(ev('formula.a', env)).toBeNull();
    expect([...scope.errors].some((e) => /Circular/.test(e))).toBe(true);
  });
  it('turns [[wikilinks]] in frontmatter into links', () => {
    const owner = ev('owner') as LinkValue;
    expect(owner).toBeInstanceOf(LinkValue);
    expect(owner.resolved).toBe('People/Ann.md');
    expect(toStr(owner)).toBe('Ann');
    expect(ev('owner == file("People/Ann")')).toBe(true);
    expect(ev('owner.asFile().properties.role')).toBe('dev');
    expect(ev('owner.linksTo(file("People/Ann"))')).toBe(true);
  });
  it('binds this', () => {
    const { env } = setup('People/Ann.md');
    expect(ev('this.name', env)).toBe('Ann.md');
    expect(ev('this.path', env)).toBe('People/Ann.md');
    expect(ev('this.file.name', env)).toBe('Ann.md');
    expect(ev('this.asLink().linksTo(this)', env)).toBe(true);
    expect(ev('file.hasLink(this)', env)).toBe(true);
    expect(ev('this', setup().env)).toBeNull();
  });
});

describe('global functions', () => {
  it('if is lazy and defaults to null', () => {
    expect(ev('if(true, 1, 2)')).toBe(1);
    expect(ev('if(false, 1, 2)')).toBe(2);
    expect(ev('if(false, 1)')).toBeNull();
    expect(ev('if(true, 1, "a" - 1)')).toBe(1);
    expect(ev('if(missing, "a", "b")')).toBe('b');
  });
  it('now and today', () => {
    expect(ev('now()')).toEqual(NOW);
    expect(ev('today()')).toEqual(new Date(2024, 5, 15));
  });
  it('date and duration', () => {
    expect(ev('date("2024-03-05 10:20:30")')).toEqual(new Date(2024, 2, 5, 10, 20, 30));
    expect(ev('date("2024-03-05")')).toEqual(new Date(2024, 2, 5));
    expect(() => ev('date("nope")')).toThrow(/Invalid date/);
    expect(ev('duration("5h")')).toEqual(new Duration(5 * 3600000));
    expect(ev('duration("1y 2M")')).toEqual(new Duration(0, 14));
    expect(() => ev('duration("5 parsecs")')).toThrow();
  });
  it('number', () => {
    expect(ev('number("3.5")')).toBe(3.5);
    expect(ev('number(true)')).toBe(1);
    expect(ev('number(false)')).toBe(0);
    expect(typeof ev('number(now())')).toBe('number');
    expect(() => ev('number("abc")')).toThrow();
  });
  it('min and max', () => {
    expect(ev('min(3, 1, 2)')).toBe(1);
    expect(ev('max(3, 1, 2)')).toBe(3);
    expect(ev('max([4, 9, 2])')).toBe(9);
    expect(ev('min()')).toBeNull();
  });
  it('random is in range', () => {
    const r = ev('random()') as number;
    expect(r >= 0 && r < 1).toBe(true);
  });
  it('link, file, list, escapeHTML, image, icon, html', () => {
    const l = ev('link("People/Ann", "Anna")') as LinkValue;
    expect(l.resolved).toBe('People/Ann.md');
    expect(toStr(l)).toBe('Anna');
    const u = ev('link("https://example.com")') as LinkValue;
    expect(u.isUrl).toBe(true);
    expect(ev('link("https://example.com").startsWith("https")')).toBe(true);
    expect(ev('link(file("Textbook"))')).toBeInstanceOf(LinkValue);
    expect((ev('file("Textbook")') as FileValue).path).toBe('Textbook.md');
    expect(ev('file("Missing")')).toBeNull();
    expect(ev('list(1)')).toEqual([1]);
    expect(ev('list([1, 2])')).toEqual([1, 2]);
    expect(ev('escapeHTML("<a href=\\"x\\">&")')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;');
    expect(ev('image("a.png")')).toMatchObject({ kind: 'image', value: 'a.png' });
    expect(ev('icon("star")')).toMatchObject({ kind: 'icon' });
    expect(ev('html("<b>x</b>")')).toMatchObject({ kind: 'html' });
  });
  it('rejects unknown functions at compile time', () => {
    expect(compileExpression('bogus(1)').error).toMatch(/Unknown function/);
    expect(compileExpression('1 +').error).toBeDefined();
  });
  it('any: isTruthy, isType, toString', () => {
    expect(ev('price.isTruthy()')).toBe(true);
    expect(ev('empty.isTruthy()')).toBe(false);
    expect(ev('price.isType("number")')).toBe(true);
    expect(ev('status.isType("string")')).toBe(true);
    expect(ev('[1].isType("list")')).toBe(true);
    expect(ev('now().isType("date")')).toBe(true);
    expect(ev('missing.isType("null")')).toBe(true);
    expect(ev('price.toString()')).toBe('12.5');
    expect(ev('missing.toString()')).toBe('');
    expect(ev('missing.isEmpty()')).toBe(true);
  });
});

describe('string functions', () => {
  it('has the documented methods', () => {
    expect(ev('"hello".length')).toBe(5);
    expect(ev('"hello".contains("ell")')).toBe(true);
    expect(ev('"hello".containsAll("h", "o")')).toBe(true);
    expect(ev('"hello".containsAny("z", "o")')).toBe(true);
    expect(ev('"hello".containsAny("z")')).toBe(false);
    expect(ev('"hello".startsWith("he")')).toBe(true);
    expect(ev('"hello".endsWith("lo")')).toBe(true);
    expect(ev('"".isEmpty()')).toBe(true);
    expect(ev('"HeLLo".lower()')).toBe('hello');
    expect(ev('"hello big world".title()')).toBe('Hello Big World');
    expect(ev('"  a b ".trim()')).toBe('a b');
    expect(ev('"ab".repeat(3)')).toBe('ababab');
    expect(ev('"abc".reverse()')).toBe('cba');
    expect(ev('"hello".slice(1, 3)')).toBe('el');
    expect(ev('"hello".slice(2)')).toBe('llo');
    expect(ev('"a,b,c".split(",")')).toEqual(['a', 'b', 'c']);
    expect(ev('"a,b,c".split(",", 2)')).toEqual(['a', 'b']);
    expect(ev('"a1b22c".split(/\\d+/)')).toEqual(['a', 'b', 'c']);
  });
  it('replaces strings (all) and regexes (honoring g and captures)', () => {
    expect(ev('"a.b.c".replace(".", "-")')).toBe('a-b-c');
    expect(ev('"aaa".replace(/a/, "b")')).toBe('baa');
    expect(ev('"aaa".replace(/a/g, "b")')).toBe('bbb');
    expect(ev('"John Smith".replace(/(\\w+) (\\w+)/, "$2, $1")')).toBe('Smith, John');
  });
  it('regexp.matches', () => {
    expect(ev('/^a.c$/.matches("abc")')).toBe(true);
    expect(ev('/^a.c$/g.matches("abc")')).toBe(true);
    expect(ev('/^a.c$/.matches("abd")')).toBe(false);
  });
  it('rejects wrong argument types', () => {
    expect(() => ev('"a".contains(1)')).toThrow();
    expect(() => ev('"a".bogus()')).toThrow(/Unknown method/);
  });
});

describe('number functions', () => {
  it('has the documented methods', () => {
    expect(ev('(-3.7).abs()')).toBe(3.7);
    expect(ev('3.2.ceil()')).toBe(4);
    expect(ev('3.8.floor()')).toBe(3);
    expect(ev('3.5.round()')).toBe(4);
    expect(ev('3.14159.round(2)')).toBe(3.14);
    expect(ev('price.toFixed(2)')).toBe('12.50');
    expect(ev('(5).isEmpty()')).toBe(false);
    expect(ev('(price / age).toFixed(2)')).toBe('2.50');
  });
  it('propagates null through missing properties', () => {
    expect(ev('missing.toFixed(2)')).toBeNull();
    expect(ev('if(missing, missing.toFixed(2), "n/a")')).toBe('n/a');
  });
});

describe('list functions', () => {
  it('has the documented methods', () => {
    expect(ev('[1, 2, 3].length')).toBe(3);
    expect(ev('tags.contains("x")')).toBe(true);
    expect(ev('tags.containsAll("x", "y")')).toBe(true);
    expect(ev('tags.containsAny("q", "y")')).toBe(true);
    expect(ev('tags.containsAny("q")')).toBe(false);
    expect(ev('[3, 1, 2].sort()')).toEqual([1, 2, 3]);
    expect(ev('[1, 2, 3].reverse()')).toEqual([3, 2, 1]);
    expect(ev('[1, 2, 3, 4].slice(1, 3)')).toEqual([2, 3]);
    expect(ev('[1, 1, 2, 2, 3].unique()')).toEqual([1, 2, 3]);
    expect(ev('[[1], [2, [3]]].flat()')).toEqual([1, 2, 3]);
    expect(ev('tags.join("-")')).toBe('x-y');
    expect(ev('tags.join()')).toBe('x,y');
    expect(ev('[].isEmpty()')).toBe(true);
    expect(ev('[1].isEmpty()')).toBe(false);
  });
  it('filter, map and reduce bind value, index and acc', () => {
    expect(ev('[1, 2, 3, 4].filter(value > 2)')).toEqual([3, 4]);
    expect(ev('[1, 2, 3, 4].filter(index % 2 == 0)')).toEqual([1, 3]);
    expect(ev('[1, 2, 3].map(value * 10)')).toEqual([10, 20, 30]);
    expect(ev('[1, 2, 3].map(value + index)')).toEqual([1, 3, 5]);
    expect(ev('[1, 2, 3].reduce(acc + value, 0)')).toBe(6);
    expect(ev('["a", "b"].reduce(acc + value, "")')).toBe('ab');
    expect(ev('[[1, 2], [3]].map(value.map(value * 2))')).toEqual([[2, 4], [6]]);
  });
  it('supports rollups over linked notes', () => {
    const { env } = setup();
    expect(ev('file.links.map(value.asFile().properties.hours).reduce(acc + value, 0)', env)).toBe(6);
  });
  it('treats a property named value as the bound value only inside lambdas', () => {
    expect(ev('[1].map(value)')).toEqual([1]);
  });
  it('mean, sum (unconfirmed extras)', () => {
    expect(ev('[1, 2, 3].mean()')).toBe(2);
    expect(ev('[1, 2, 3].sum()')).toBe(6);
  });
});

describe('object, file and link functions', () => {
  it('object helpers', () => {
    expect(ev('nested.keys()')).toEqual(['a', 'b']);
    expect(ev('nested.values()')).toEqual([1, [1, 2]]);
    expect(ev('nested.isEmpty()')).toBe(false);
    expect(ev('{}.isEmpty()')).toBe(true);
  });
  it('file methods', () => {
    expect(ev('file.hasTag("book")')).toBe(true);
    expect(ev('file.hasTag("#book")')).toBe(true);
    expect(ev('file.hasTag("project")')).toBe(true);
    expect(ev('file.hasTag("project/web")')).toBe(true);
    expect(ev('file.hasTag("proj")')).toBe(false);
    expect(ev('file.hasTag("nope", "book")')).toBe(true);
    expect(ev('file.inFolder("Projects")')).toBe(true);
    expect(ev('file.inFolder("Proj")')).toBe(false);
    expect(ev('file.inFolder("")')).toBe(true);
    expect(ev('file.hasLink("Textbook")')).toBe(true);
    expect(ev('file.hasLink(file("People/Ann"))')).toBe(true);
    expect(ev('file.hasLink("Nope")')).toBe(false);
    expect(ev('file.hasProperty("price")')).toBe(true);
    expect(ev('file.hasProperty("zzz")')).toBe(false);
    expect(toStr(ev('file.asLink()'))).toBe('Alpha');
    expect(toStr(ev('file.asLink("hi")'))).toBe('hi');
  });
});

describe('dates and durations', () => {
  it('adds and subtracts duration strings', () => {
    expect(ev('now() + "1 day"')).toEqual(new Date(2024, 5, 16, 12, 30));
    expect(ev('now() - "1 week"')).toEqual(new Date(2024, 5, 8, 12, 30));
    expect(ev('now() + "2h"')).toEqual(new Date(2024, 5, 15, 14, 30));
    expect(ev('now() + "1 month"')).toEqual(new Date(2024, 6, 15, 12, 30));
    expect(ev('now() + "1y"')).toEqual(new Date(2025, 5, 15, 12, 30));
    expect(ev('now() - "90 minutes"')).toEqual(new Date(2024, 5, 15, 11, 0));
    expect(ev('now() + "30s"')).toEqual(new Date(2024, 5, 15, 12, 30, 30));
    expect(ev('now() + "1 day 2 hours"')).toEqual(new Date(2024, 5, 16, 14, 30));
  });
  it('clamps month arithmetic at month end', () => {
    expect(ev('date("2024-01-31") + "1 month"')).toEqual(new Date(2024, 1, 29));
    expect(ev('date("2024-03-31") - "1M"')).toEqual(new Date(2024, 1, 29));
  });
  it('adds duration values', () => {
    expect(ev('now() + duration("1d")')).toEqual(new Date(2024, 5, 16, 12, 30));
    expect(ev('duration("1d") + duration("12h")')).toEqual(new Duration(36 * 3600000));
    expect(ev('duration("5h") * 2')).toEqual(new Duration(10 * 3600000));
    expect(ev('duration("10h") / 2')).toEqual(new Duration(5 * 3600000));
    expect(ev('duration("5h") - duration("1h")')).toEqual(new Duration(4 * 3600000));
  });
  it('subtracting dates gives a duration', () => {
    const d = ev('date("2024-06-16") - date("2024-06-15")') as Duration;
    expect(d).toBeInstanceOf(Duration);
    expect(d.totalMs).toBe(86400000);
    expect(ev('(date("2024-06-20") - date("2024-06-15")).days')).toBe(5);
    expect(ev('(now() - date("2024-06-15")).hours')).toBe(12.5);
  });
  it('rejects a duration on the right of multiplication', () => {
    expect(() => ev('2 * duration("5h")')).toThrow();
  });
  it('compares dates', () => {
    expect(ev('file.mtime > now() - "1 week"', setup().env)).toBe(false);
    expect(ev('date("2024-06-01") < now()')).toBe(true);
    expect(ev('date("2024-06-15") == date("2024-06-15")')).toBe(true);
    expect(ev('date("2024-06-15") >= date("2024-06-15")')).toBe(true);
  });
  it('reads date-typed and date-looking string properties as dates', () => {
    expect(ev('due')).toEqual(new Date(2024, 5, 1));
    expect(ev('due < now()')).toBe(true);
    expect(ev('due.year')).toBe(2024);
    expect(ev('due + "2 days"')).toEqual(new Date(2024, 5, 3));
  });
  it('has date fields and methods', () => {
    const d = 'date("2024-03-05 10:20:30")';
    expect(ev(`${d}.year`)).toBe(2024);
    expect(ev(`${d}.month`)).toBe(3);
    expect(ev(`${d}.day`)).toBe(5);
    expect(ev(`${d}.hour`)).toBe(10);
    expect(ev(`${d}.minute`)).toBe(20);
    expect(ev(`${d}.second`)).toBe(30);
    expect(ev(`${d}.millisecond`)).toBe(0);
    expect(ev(`${d}.date()`)).toEqual(new Date(2024, 2, 5));
    expect(ev(`${d}.time()`)).toBe('10:20:30');
    expect(ev(`${d}.format("YYYY-MM-DD")`)).toBe('2024-03-05');
    expect(ev(`${d}.format("dddd D MMMM, HH:mm")`)).toBe('Tuesday 5 March, 10:20');
    expect(ev(`${d}.isEmpty()`)).toBe(false);
  });
  it('formats relative dates', () => {
    expect(ev('(now() - "3 days").relative()')).toBe('3 days ago');
    expect(ev('(now() + "2 hours").relative()')).toBe('in 2 hours');
    expect(ev('(now() - "1 day").relative()')).toBe('yesterday');
  });
  it('the reference overdue formula works', () => {
    expect(ev('if(due < now() && status != "Done", "Overdue", "")')).toBe('Overdue');
  });
  it('stringifies dates and durations', () => {
    expect(toStr(new Date(2024, 0, 5))).toBe('2024-01-05');
    expect(toStr(new Date(2024, 0, 5, 3, 4, 5))).toBe('2024-01-05 03:04:05');
    expect(toStr(new Duration(90061000))).toBe('1d 1h 1m 1s');
    expect(toStr(new Duration(0, 14))).toBe('1y 2M');
  });
});

describe('error handling', () => {
  it('runExpression swallows runtime errors and reports them', () => {
    const { env, scope } = setup();
    expect(runExpression(compileExpression('"a" - 1'), env)).toBeNull();
    expect(scope.errors.size).toBe(1);
  });
  it('does not leak prototype members', () => {
    expect(ev('nested.constructor')).toBeNull();
    expect(ev('nested.__proto__')).toBeNull();
    expect(ev('note.constructor')).toBeNull();
  });
});
