import { describe, expect, it } from 'vitest';
import { judgeTranscript } from '../../src/features/readAloud/player/recognitionCheck';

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
