export class InflateLimitError extends Error {
  constructor(readonly limit: number) {
    super(`Inflated payload exceeds ${limit} bytes`);
    this.name = 'InflateLimitError';
  }
}

class BitReader {
  private offset = 0;
  private bits = 0;
  private available = 0;

  constructor(private readonly input: Uint8Array) {}

  read(count: number): number {
    while (this.available < count) {
      if (this.offset === this.input.length) throw new Error('Truncated DEFLATE stream');
      this.bits |= this.input[this.offset++] << this.available;
      this.available += 8;
    }
    const value = this.bits & ((1 << count) - 1);
    this.bits >>>= count;
    this.available -= count;
    return value;
  }

  align(): void {
    this.bits = 0;
    this.available = 0;
  }

  readBytes(count: number): Uint8Array {
    const end = this.offset + count;
    if (end > this.input.length) throw new Error('Truncated DEFLATE stored block');
    const bytes = this.input.subarray(this.offset, end);
    this.offset = end;
    return bytes;
  }
}

interface HuffmanTree {
  counts: Uint16Array;
  symbols: Uint16Array;
  maxLength: number;
}

function buildTree(lengths: Uint8Array, kind: 'codes' | 'literals' | 'distances'): HuffmanTree {
  const counts = new Uint16Array(16);
  let maxLength = 0;
  for (const length of lengths) {
    if (length === 0) continue;
    counts[length]++;
    maxLength = Math.max(maxLength, length);
  }
  if (maxLength === 0 && kind !== 'distances') throw new Error('Empty DEFLATE Huffman tree');

  const offsets = new Uint16Array(counts.length);
  let remaining = 1;
  for (let length = 1; length <= maxLength; length++) {
    remaining = 2 * remaining - counts[length];
    if (remaining < 0) throw new Error('Oversubscribed DEFLATE Huffman tree');
    offsets[length] = offsets[length - 1] + counts[length - 1];
  }
  if (remaining > 0 && (kind === 'codes' || maxLength > 1)) {
    throw new Error('Incomplete DEFLATE Huffman tree');
  }

  const symbols = new Uint16Array(lengths.length);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol];
    if (length !== 0) symbols[offsets[length]++] = symbol;
  }
  return { counts, symbols, maxLength };
}

function readSymbol(reader: BitReader, tree: HuffmanTree): number {
  let code = 0;
  let index = 0;
  // Canonical codes of each length are contiguous. Skip the shorter codes at each step.
  for (let length = 1; length <= tree.maxLength; length++) {
    code = (code << 1) | reader.read(1);
    const count = tree.counts[length];
    if (code < count) return tree.symbols[index + code];
    code -= count;
    index += count;
  }
  throw new Error('Invalid DEFLATE Huffman code');
}

interface BlockTrees {
  literals: HuffmanTree;
  distances: HuffmanTree;
}

function fixedTrees(): BlockTrees {
  const lengths = new Uint8Array(288);
  lengths.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280);
  return {
    literals: buildTree(lengths, 'literals'),
    distances: buildTree(new Uint8Array(32).fill(5), 'distances'),
  };
}

const codeLengthOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function dynamicTrees(reader: BitReader): BlockTrees {
  const literalCount = reader.read(5) + 257;
  const distanceCount = reader.read(5) + 1;
  const codeCount = reader.read(4) + 4;
  if (literalCount > 286) throw new Error('Invalid DEFLATE literal code count');

  const codeLengths = new Uint8Array(19);
  for (let i = 0; i < codeCount; i++) codeLengths[codeLengthOrder[i]] = reader.read(3);
  const codes = buildTree(codeLengths, 'codes');
  const lengths = new Uint8Array(literalCount + distanceCount);
  let index = 0;
  while (index < lengths.length) {
    const symbol = readSymbol(reader, codes);
    if (symbol < 16) {
      lengths[index++] = symbol;
      continue;
    }
    let value = 0;
    let count: number;
    if (symbol === 16) {
      if (index === 0) throw new Error('Missing previous DEFLATE code length');
      value = lengths[index - 1];
      count = reader.read(2) + 3;
    } else if (symbol === 17) {
      count = reader.read(3) + 3;
    } else {
      count = reader.read(7) + 11;
    }
    const end = index + count;
    if (end > lengths.length) throw new Error('Too many DEFLATE code lengths');
    lengths.fill(value, index, end);
    index = end;
  }
  if (lengths[256] === 0) throw new Error('Missing DEFLATE end-of-block code');
  return {
    literals: buildTree(lengths.subarray(0, literalCount), 'literals'),
    distances: buildTree(lengths.subarray(literalCount), 'distances'),
  };
}

const lengthBases = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const lengthExtraBits = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const distanceBases = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const distanceExtraBits = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

export function inflateRaw(input: Uint8Array, maxOutput: number): Uint8Array {
  if (!Number.isSafeInteger(maxOutput) || maxOutput < 0) throw new RangeError('Invalid DEFLATE output limit');
  const reader = new BitReader(input);
  let output = new Uint8Array(Math.min(maxOutput, 4096));
  let written = 0;
  let fixed: BlockTrees | undefined;

  function reserve(count: number): void {
    const end = written + count;
    if (end > maxOutput) throw new InflateLimitError(maxOutput);
    if (end <= output.length) return;
    const grown = new Uint8Array(Math.min(maxOutput, Math.max(end, output.length * 2)));
    grown.set(output.subarray(0, written));
    output = grown;
  }

  let final: number;
  do {
    final = reader.read(1);
    const type = reader.read(2);
    if (type === 0) {
      reader.align();
      const length = reader.read(16);
      if (reader.read(16) !== (length ^ 0xffff)) throw new Error('Invalid DEFLATE stored block length');
      reserve(length);
      output.set(reader.readBytes(length), written);
      written += length;
      continue;
    }
    if (type === 3) throw new Error('Reserved DEFLATE block type');
    const { literals, distances } = type === 1 ? (fixed ??= fixedTrees()) : dynamicTrees(reader);

    while (true) {
      const symbol = readSymbol(reader, literals);
      if (symbol === 256) break;
      if (symbol < 256) {
        reserve(1);
        output[written++] = symbol;
        continue;
      }

      const lengthCode = symbol - 257;
      if (lengthCode >= lengthBases.length) throw new Error('Reserved DEFLATE length code');
      const count = lengthBases[lengthCode] + reader.read(lengthExtraBits[lengthCode]);
      const distanceCode = readSymbol(reader, distances);
      if (distanceCode >= distanceBases.length) throw new Error('Reserved DEFLATE distance code');
      const distance = distanceBases[distanceCode] + reader.read(distanceExtraBits[distanceCode]);
      if (distance > written) throw new Error('DEFLATE distance exceeds available output');
      reserve(count);

      // A match can repeat bytes produced by the same match, so copy in order.
      const end = written + count;
      while (written < end) {
        output[written] = output[written - distance];
        written++;
      }
    }
  } while (!final);

  return output.subarray(0, written);
}
