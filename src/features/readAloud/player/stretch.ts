/**
 * Time stretch with WSOLA (waveform-similarity overlap-add): changes speed without changing
 * pitch. Speech is mostly periodic, so overlapping 30 ms Hann-windowed frames, each shifted by up to
 * 10 ms to line up with the waveform already written, keeps voices clear from 1.25x to 2x with no
 * phasiness. Chromium's own `preservesPitch` uses the same family of algorithm, but only for
 * media elements, which cannot play a gapless queue of PCM chunks.
 */

const FRAME_SECONDS = 0.03;
const SEEK_SECONDS = 0.01;
/** Cross-correlation looks at every DECIMATE-th sample, which keeps the search cheap with no audible loss. */
const DECIMATE = 4;

/** Output length in samples for `inputLength` samples played at `rate`. */
export function stretchedLength(inputLength: number, rate: number): number {
  return Math.round(inputLength / rate);
}

/**
 * Returns `input` played `rate` times faster with the pitch kept. `rate` 1 returns a copy. The output
 * holds `stretchedLength(input.length, rate)` samples.
 */
export function timeStretch(input: Float32Array, sampleRate: number, rate: number): Float32Array {
  const outLen = stretchedLength(input.length, rate);
  if (Math.abs(rate - 1) < 1e-3 || input.length === 0) return input.slice(0, outLen);
  const n = Math.max(64, Math.round(sampleRate * FRAME_SECONDS) & ~1);
  const hs = n / 2;
  const seek = Math.round(sampleRate * SEEK_SECONDS);
  const window = hann(n);
  const out = new Float32Array(outLen + n);
  const norm = new Float32Array(outLen + n);

  // `prevEnd` is where the frame written last would continue in the input; the next frame should match it.
  let prevStart = 0;
  for (let k = 0, outPos = 0; outPos < outLen; k++, outPos += hs) {
    const nominal = Math.round(outPos * rate);
    let start = nominal;
    if (k > 0) {
      const natural = prevStart + hs;
      start = bestMatch(input, natural, nominal, seek, n);
    }
    for (let i = 0; i < n; i++) {
      const s = start + i;
      const v = s >= 0 && s < input.length ? input[s] : 0;
      out[outPos + i] += v * window[i];
      norm[outPos + i] += window[i];
    }
    prevStart = start;
  }
  const result = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) result[i] = norm[i] > 1e-6 ? out[i] / norm[i] : 0;
  return result;
}

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** The start within `nominal ± seek` whose frame correlates best with the frame starting at `natural`. */
function bestMatch(x: Float32Array, natural: number, nominal: number, seek: number, n: number): number {
  const len = x.length;
  if (natural + n > len) return Math.min(Math.max(0, nominal), Math.max(0, len - 1));
  let best = nominal;
  let bestScore = -Infinity;
  const lo = Math.max(0, nominal - seek);
  const hi = Math.min(len - n, nominal + seek);
  for (let c = lo; c <= hi; c += 1) {
    let dot = 0;
    let energy = 0;
    for (let i = 0; i < n; i += DECIMATE) {
      const a = x[natural + i];
      const b = x[c + i];
      dot += a * b;
      energy += b * b;
    }
    const score = energy > 0 ? dot / Math.sqrt(energy) : 0;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}
