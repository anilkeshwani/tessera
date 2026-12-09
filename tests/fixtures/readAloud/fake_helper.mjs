import net from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SAMPLE_RATE = 16000;
const SAMPLES_PER_WORD = 800;
const voices = [
  { id: 'low', name: 'Low', lang: 'en-US' },
  { id: 'high', name: 'High', lang: 'en-US' },
];

function send(header, payload = Buffer.alloc(0)) {
  const json = Buffer.from(JSON.stringify(header));
  const prefix = Buffer.alloc(8);
  prefix.writeUInt32LE(json.length);
  prefix.writeUInt32LE(payload.length, 4);
  process.stdout.write(Buffer.concat([prefix, json, payload]));
}

function probeNetwork(id) {
  const server = net.createServer();
  server.on('error', (err) => {
    send({ t: 'log', message: `network:denied ${err.code}` });
    done(id);
  });
  server.listen(0, '127.0.0.1', () => {
    send({ t: 'log', message: 'network:ok' });
    server.close(() => done(id));
  });
}

function probeFile(id, mode, path) {
  try {
    const file = path.startsWith('$TMPDIR/') ? join(process.env.TMPDIR, path.slice('$TMPDIR/'.length)) : path;
    if (mode === 'read') readFileSync(file);
    else writeFileSync(file, 'fixture');
    send({ t: 'log', message: `${mode}:ok` });
  } catch (err) {
    send({ t: 'log', message: `${mode}:denied ${err.code}` });
  }
  done(id);
}

const queue = [];
let active;
function synthesize({ id, text, voice }) {
  if (text === 'crash') process.exit(3);
  if (text === 'probe-network') {
    probeNetwork(id);
    return;
  }
  const fileProbe = /^(read|write)-file:(.+)$/.exec(text);
  if (fileProbe) {
    probeFile(id, fileProbe[1], fileProbe[2]);
    return;
  }
  if (text.startsWith('echo-stderr ')) {
    // A library that prints its input, as some TTS front ends do.
    process.stderr.write(`Processing text: ${text}\n`);
    done(id);
    return;
  }
  if (text === 'probe-pid') {
    send({ t: 'log', message: `pid:${process.pid}` });
    done(id);
    return;
  }
  if (text === 'env') {
    send({ t: 'log', message: JSON.stringify(Object.keys(process.env)) });
    done(id);
    return;
  }
  if (text === 'malformed') {
    process.stdout.write(Buffer.from([255, 255, 255, 255, 0, 0, 0, 0]));
    return;
  }
  if (text === 'synthesis-error') {
    send({ t: 'error', id, message: 'Synthesis failed' });
    finish(id);
    return;
  }

  const words = Array.from(text.matchAll(/\S+/g), (match, i) => ({
    from: match.index, to: match.index + match[0].length, start: i / 20, end: (i + 1) / 20,
  }));
  const frequency = voice === 'low' ? 220 : 440;
  let seq = 0;
  const next = () => {
    if (active?.id !== id) return;
    if (seq === words.length) {
      send({ t: 'words', id, words });
      done(id);
      return;
    }
    const audio = Buffer.alloc(SAMPLES_PER_WORD * 4);
    for (let i = 0; i < SAMPLES_PER_WORD; i++) {
      const sample = seq * SAMPLES_PER_WORD + i;
      audio.writeFloatLE(Math.sin(2 * Math.PI * frequency * sample / SAMPLE_RATE), i * 4);
    }
    send({ t: 'audio', id, seq, sampleRate: SAMPLE_RATE }, audio);
    seq++;
    setImmediate(next);
  };
  next();
}

function done(id) {
  send({ t: 'done', id });
  finish(id);
}

function finish(id) {
  if (active?.id === id) active = undefined;
  if (!active && queue.length) {
    active = queue.shift();
    synthesize(active);
  }
}

function receive(header, payload) {
  switch (header.t) {
    case 'check':
      // Reports what arrived, so a test can see the payload made the trip.
      send({ t: 'checked', id: header.id, text: `${payload.length / 4} samples at ${header.sampleRate} Hz, first ${payload.length ? payload.readFloatLE(0) : 0}`, seconds: 0.01 });
      break;
    case 'load':
      if (header.modelDir.includes('missing')) send({ t: 'error', message: 'Model directory is missing' });
      else send({ t: 'loaded' });
      break;
    case 'synth':
      queue.push(header);
      finish();
      break;
    case 'cancel': {
      const index = queue.findIndex(({ id }) => id === header.id);
      if (index !== -1) queue.splice(index, 1);
      done(header.id);
      break;
    }
    case 'shutdown':
      process.exit(0);
  }
}

send({ t: 'ready', protocol: 1, engine: process.argv[2] ?? 'fake', sampleRate: SAMPLE_RATE, voices });
// Voice lab tests find the helper's process by this line.
if (process.argv[2]?.startsWith('lab-') || process.argv[2] === 'whisper-check') send({ t: 'log', message: `pid:${process.pid}` });

let pending = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 8) {
    const headerLength = pending.readUInt32LE();
    const total = 8 + headerLength + pending.readUInt32LE(4);
    if (pending.length < total) break;
    const header = JSON.parse(pending.toString('utf8', 8, 8 + headerLength));
    const payload = pending.subarray(8 + headerLength, total);
    pending = pending.subarray(total);
    receive(header, payload);
  }
});
