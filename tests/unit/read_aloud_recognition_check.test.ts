import { describe, expect, it } from 'vitest';
import { durationCheck, judgeTranscript, recognitionCheck } from '../../src/features/readAloud/player/recognitionCheck';

describe('recognition check verdict', () => {
  it.each([
    ['She turns the sign on the door.', 'She turns the sign on the door.', null],
    ['She turns the sign on the door.', 'she turns the sign on the door', null],
    ['Dr. Smith paid $40 on 3 May.', 'Doctor Smith paid forty dollars on third May.', null],
    ['She turns the sign on the door.', 'Hehehehe. Hahaha.', 'laughter'],
    ['She turns the sign on the door.', 'She turns the sign on the door. And then she went home and slept for a while.', 'invented'],
    ['She turns the sign on the door from Closed to Open.', 'She the', 'missing'],
  ])('%j heard as %j is %s', (text, heard, verdict) => {
    expect(judgeTranscript(text, heard)).toBe(verdict);
  });
});

describe('duration check', () => {
  const sr = 1000;
  const text = 'A sentence of exactly forty-five characters.';
  it('flags a take more than twice the expected length and passes a normal one', async () => {
    expect(text.length / 15).toBeCloseTo(2.93, 1);
    expect(await durationCheck(new Float32Array(3 * sr), sr, text)).toBeNull();
    expect(await durationCheck(new Float32Array(7 * sr), sr, text)).toBe('long');
  });
});

describe('recognition check deadline', () => {
  it('plays the chunk unchecked when the transcription never answers', async () => {
    const check = recognitionCheck(() => new Promise<string>(() => {}), 20);
    await expect(check(new Float32Array(10), 16000, 'One two three four five.')).resolves.toBeNull();
  });
});
