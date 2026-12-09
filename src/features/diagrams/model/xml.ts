export interface XmlAttr {
  name: string;
  value: string;
  raw: string;
  quote: '"' | "'";
  valueStart: number;
  valueEnd: number;
}

export interface XmlElement {
  name: string;
  attrs: XmlAttr[];
  children: XmlNode[];
  start: number;
  end: number;
  innerStart: number;
  innerEnd: number;
}

export type XmlNode = XmlElement | { text: string };

export class XmlError extends Error {
  constructor(message: string, readonly offset: number) {
    super(`${message} at offset ${offset}`);
    this.name = 'XmlError';
  }
}

const entities: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
};

const nameStart = ':A-Z_a-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02ff\u0370-\u037d\u037f-\u1fff\u200c-\u200d\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd\u{10000}-\u{effff}';
const nameChar = `${nameStart}.0-9\u00b7\u0300-\u036f\u203f-\u2040-`;
const invalidChar = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;

function checkCharacters(value: string, offset: number): void {
  const invalid = value.search(invalidChar);
  if (invalid !== -1) throw new XmlError('Invalid XML character', offset + invalid);
}

function decodeEntities(raw: string, offset: number): string {
  checkCharacters(raw, offset);
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(?:([A-Za-z]+|#[0-9]+|#x[0-9a-fA-F]+);)?/g, (_match, entity: string | undefined, index: number) => {
    if (entity?.startsWith('#')) {
      const hex = entity[1] === 'x';
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (code <= 0x10ffff) {
        const char = String.fromCodePoint(code);
        if (!invalidChar.test(char)) return char;
      }
    } else if (entity && Object.hasOwn(entities, entity)) {
      return entities[entity];
    }
    throw new XmlError('Invalid XML entity', offset + index);
  });
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function delimitedEnd(xml: string, from: number, suffix: string, start: number): number {
  const end = xml.indexOf(suffix, from);
  if (end === -1) throw new XmlError('Unclosed XML markup', start);
  return end + suffix.length;
}

function commentEnd(xml: string, start: number): number {
  const end = delimitedEnd(xml, start + 4, '--', start);
  if (xml[end] !== '>') throw new XmlError('Invalid XML comment', end - 2);
  return end + 1;
}

function doctypeEnd(xml: string, start: number): number {
  let inSubset = false;
  let pos = start + 9;
  while (pos < xml.length) {
    const char = xml[pos];
    if (char === '"' || char === "'") {
      pos = delimitedEnd(xml, pos + 1, char, pos);
      continue;
    }
    if (xml.startsWith('<!--', pos)) {
      pos = commentEnd(xml, pos);
      continue;
    }
    if (xml.startsWith('<?', pos)) {
      pos = delimitedEnd(xml, pos + 2, '?>', pos);
      continue;
    }
    if (char === '[') inSubset = true;
    if (char === ']') inSubset = false;
    if (char === '>' && !inSubset) return pos + 1;
    pos++;
  }
  throw new XmlError('Unclosed doctype', start);
}

export function parseXml(xml: string): XmlElement {
  const namePattern = new RegExp(`[${nameStart}][${nameChar}]*`, 'uy');
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let sawDoctype = false;
  let pos = xml.charCodeAt(0) === 0xfeff ? 1 : 0;

  function skipSpace(): void {
    while (isSpace(xml.charCodeAt(pos))) pos++;
  }

  function readName(): string {
    namePattern.lastIndex = pos;
    const match = namePattern.exec(xml);
    if (!match) throw new XmlError('Expected XML name', pos);
    pos = namePattern.lastIndex;
    return match[0];
  }

  while (pos < xml.length) {
    const parent = stack[stack.length - 1];
    const start = pos;
    if (xml[pos] !== '<') {
      const next = xml.indexOf('<', pos);
      pos = next === -1 ? xml.length : next;
      const raw = xml.slice(start, pos);
      if (parent) {
        const cdataEnd = raw.indexOf(']]>');
        if (cdataEnd !== -1) throw new XmlError('Unexpected CDATA end', start + cdataEnd);
        parent.children.push({ text: decodeEntities(raw, start) });
      } else {
        const content = raw.search(/[^ \t\r\n]/);
        if (content !== -1) throw new XmlError('Unexpected text outside the root element', start + content);
      }
      continue;
    }

    if (xml.startsWith('</', pos)) {
      pos += 2;
      const name = readName();
      if (!parent || parent.name !== name) throw new XmlError('Mismatched closing tag', start);
      skipSpace();
      if (xml[pos] !== '>') throw new XmlError('Expected closing angle bracket', pos);
      parent.innerEnd = start;
      parent.end = ++pos;
      stack.pop();
      continue;
    }
    if (xml.startsWith('<!--', pos)) {
      pos = commentEnd(xml, start);
      continue;
    }
    if (xml.startsWith('<![CDATA[', pos)) {
      if (!parent) throw new XmlError('CDATA outside the root element', start);
      pos = delimitedEnd(xml, pos + 9, ']]>', start);
      continue;
    }
    if (xml.startsWith('<?', pos)) {
      pos += 2;
      readName();
      if (!xml.startsWith('?>', pos) && !isSpace(xml.charCodeAt(pos))) {
        throw new XmlError('Invalid processing instruction', pos);
      }
      pos = delimitedEnd(xml, pos, '?>', start);
      continue;
    }
    if (xml.startsWith('<!DOCTYPE', pos)) {
      if (root || sawDoctype || !isSpace(xml.charCodeAt(pos + 9))) {
        throw new XmlError('Invalid doctype', start);
      }
      sawDoctype = true;
      pos = doctypeEnd(xml, start);
      continue;
    }

    if (!parent && root) throw new XmlError('Multiple root elements', start);
    pos++;
    const name = readName();
    const attrs: XmlAttr[] = [];
    const attrNames = new Set<string>();
    let empty: boolean;
    while (true) {
      const beforeSpace = pos;
      skipSpace();
      empty = xml.startsWith('/>', pos);
      if (empty || xml[pos] === '>') break;
      if (pos === xml.length) throw new XmlError('Unclosed opening tag', start);
      if (pos === beforeSpace) throw new XmlError('Expected space before attribute', pos);

      const attrStart = pos;
      const attrName = readName();
      if (attrNames.has(attrName)) throw new XmlError('Duplicate XML attribute', attrStart);
      attrNames.add(attrName);
      skipSpace();
      if (xml[pos] !== '=') throw new XmlError('Expected equals sign after attribute name', pos);
      pos++;
      skipSpace();
      const quote = xml[pos];
      if (quote !== '"' && quote !== "'") throw new XmlError('Expected quoted attribute value', pos);
      const valueStart = pos + 1;
      const valueEnd = xml.indexOf(quote, valueStart);
      if (valueEnd === -1) throw new XmlError('Unclosed attribute value', pos);
      const raw = xml.slice(valueStart, valueEnd);
      const angle = raw.indexOf('<');
      if (angle !== -1) throw new XmlError('Unexpected angle bracket in attribute value', valueStart + angle);
      attrs.push({ name: attrName, value: decodeEntities(raw, valueStart), raw, quote, valueStart, valueEnd });
      pos = valueEnd + 1;
    }

    const innerEnd = empty ? pos : 0;
    pos += empty ? 2 : 1;
    const element: XmlElement = {
      name, attrs, children: [], start, end: empty ? pos : 0,
      innerStart: empty ? innerEnd : pos, innerEnd,
    };
    if (parent) parent.children.push(element);
    else root = element;
    if (!empty) stack.push(element);
  }

  const unclosed = stack[stack.length - 1];
  if (unclosed) throw new XmlError('Unclosed element', unclosed.start);
  if (!root) throw new XmlError('Missing root element', pos);
  return root;
}

export function attr(el: XmlElement, name: string): string | undefined {
  return el.attrs.find((attribute) => attribute.name === name)?.value;
}

const attrEscapes: Readonly<Record<string, string>> = {
  '&': '&amp;', '<': '&lt;', '"': '&quot;', "'": '&apos;', '\n': '&#10;', '\r': '&#13;', '\t': '&#9;',
};

export function encodeAttrValue(value: string, quote: XmlAttr['quote']): string {
  return value.replace(quote === '"' ? /[&<"\n\r\t]/g : /[&<'\n\r\t]/g, (char) => attrEscapes[char]);
}

export function serialize(node: XmlNode): string {
  const chunks: string[] = [];
  const stack: (XmlNode | string)[] = [node];
  while (stack.length) {
    const next = stack.pop()!;
    if (typeof next === 'string') {
      chunks.push(next);
    } else if ('text' in next) {
      chunks.push(next.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    } else {
      chunks.push(`<${next.name}`);
      for (const { name, value, quote } of next.attrs) {
        chunks.push(` ${name}=${quote}${encodeAttrValue(value, quote)}${quote}`);
      }
      if (next.children.length === 0) {
        chunks.push('/>');
        continue;
      }
      chunks.push('>');
      stack.push(`</${next.name}>`);
      for (let i = next.children.length - 1; i >= 0; i--) stack.push(next.children[i]);
    }
  }
  return chunks.join('');
}
