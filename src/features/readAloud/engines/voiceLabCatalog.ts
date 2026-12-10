import type { EngineInfo, VoiceInfo } from './types';

/**
 * The voice lab trial engines. They run in the desktop app from a lab folder the user picks in
 * settings, through the helper in `electron/readAloud/voiceLab/`. License lines quote the lab's
 * reading of each license file, or of the model card where the repository has no license file.
 * Figures come from the lab's measurements on an Apple M5 (RESULTS.md in the lab folder).
 */

const en = (id: string, name: string, description?: string, lang = 'en-US'): VoiceInfo => ({ id, name, lang, description });

const base = {
  runtime: 'helper' as const,
  output: 'pcm' as const,
  files: [],
  usesContext: false,
  normalize: true,
  voiceLab: true,
  // The helper runs every lab engine with its English front end and English voices.
  latinOnly: true,
};

export const VOICE_LAB_CATALOG: EngineInfo[] = [
  {
    ...base,
    id: 'lab-ming',
    heavy: true,
    name: 'Ming 3.0 TTS 0.5B',
    maker: 'inclusionAI',
    description: 'Lowest word error rate in the lab once numbers are spelled out. About 2 s before the first sentence plays.',
    speed: '2x real time, first audio about 2 s',
    voices: [
      en('US_Emma', 'Emma', 'US, recommended'),
      en('UK_George', 'George', 'British', 'en-GB'),
      en('US_James', 'James', 'US'),
      en('UK_Charlotte', 'Charlotte', 'British', 'en-GB'),
      en('US_Stella', 'Stella', 'US'),
    ],
    license: { id: 'MIT', summary: 'MIT, Copyright (c) 2025 inclusionAI (license file in the model repository).', url: 'https://huggingface.co/inclusionAI/Ming-3.0-tts-0.5B' },
    // The library cuts every call into fragments of about 24 words, which keeps the prompt under its 512-position limit.
    chunking: { kind: 'sentence' },
    sampleRate: 44100,
    realTimeFactor: 2,
    keepsUpTo: 1.05,
    loudness: -23,
  },
  {
    ...base,
    id: 'lab-breeze',
    heavy: true,
    name: 'Breeze TTS 2',
    maker: 'BreezeBlue',
    description: 'Highest published ranking of the five. A narrator voice designed from a text description. Runs at about real time, so it pauses to catch up at faster speeds.',
    speed: '1.1x real time',
    voices: [
      en('narrator_f', 'Narrator (woman)', 'calm, warm, recommended'),
      en('narrator_m', 'Narrator (man)', 'calm, warm'),
    ],
    license: {
      id: 'BreezeBlue Research and Non-Commercial License',
      summary: 'Research and non-commercial use only: "No Commercial Purpose is permitted under this Agreement", and use in a product or an organization\'s internal operations beyond limited evaluation counts as commercial. You own the audio you make. Voice cloning or imitating a real person is prohibited. Code and audio tokenizer: Apache-2.0.',
      url: 'https://huggingface.co/BreezeBlue/Breeze-TTS-2/blob/main/LICENSE',
    },
    trialOnly: true,
    chunking: { kind: 'sentence' },
    sampleRate: 24000,
    realTimeFactor: 1.1,
    keepsUpTo: 0.85,
    loudness: -21.5,
  },
  {
    ...base,
    id: 'lab-voxtral',
    heavy: true,
    name: 'Voxtral TTS 4B',
    maker: 'Mistral AI',
    description: 'Starts fast with preset voices. About 1 sentence in 100 ends with a few seconds of invented speech; the player synthesizes takes twice their expected length again.',
    speed: '1.5x to 2x real time, first audio about 0.5 s',
    voices: [
      en('neutral_female', 'Neutral (woman)', 'recommended'),
      en('neutral_male', 'Neutral (man)'),
      en('casual_female', 'Casual (woman)'),
      en('casual_male', 'Casual (man)'),
      en('cheerful_female', 'Cheerful (woman)'),
    ],
    license: {
      id: 'CC BY-NC 4.0',
      summary: 'Non-commercial use only, per model card: "These voices are licensed under CC BY-NC 4, which is the license that the model inherits." The repository has no license file.',
      url: 'https://huggingface.co/mistralai/Voxtral-4B-TTS-2603',
    },
    trialOnly: true,
    chunking: { kind: 'sentence' },
    sampleRate: 24000,
    realTimeFactor: 1.5,
    keepsUpTo: 1,
    loudness: -34,
  },
  {
    ...base,
    id: 'lab-qwen3',
    heavy: true,
    name: 'Qwen3 TTS 1.7B CustomVoice',
    maker: 'Alibaba Cloud (Qwen)',
    description: 'Expressive and quick to start. About 2 sentences in 100 come out as laughter or babble; the player synthesizes takes twice their expected length again.',
    speed: '1.2x to 1.8x real time, first audio about 0.5 s',
    voices: [
      en('Ryan', 'Ryan', 'recommended'),
      en('Aiden', 'Aiden'),
    ],
    license: { id: 'Apache-2.0', summary: 'Apache-2.0, per model card. The repository has no license file.', url: 'https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice' },
    chunking: { kind: 'sentence' },
    sampleRate: 24000,
    realTimeFactor: 1.2,
    keepsUpTo: 1.4,
    loudness: -23,
  },
  {
    ...base,
    id: 'lab-phonon',
    name: 'Phonon 31M English',
    maker: 'Gradium',
    description: 'Tiny and very fast, small enough to ship with the app. Reads sentence by sentence, so prosody does not carry across sentences.',
    speed: '15x real time, first audio about 0.1 s',
    voices: [
      en('Hadley', 'Hadley', 'settled, even, recommended'),
      en('Preston', 'Preston', 'trim, low-set'),
      en('Everly', 'Everly', 'rounded, relaxed'),
      en('Hugh', 'Hugh', 'soft, British', 'en-GB'),
    ],
    license: { id: 'Apache-2.0', summary: 'Apache-2.0 (license file in the model repository); the voices are Apache-2.0 per the voices card.', url: 'https://huggingface.co/gradium/phonon-31m-en' },
    chunking: { kind: 'sentence' },
    sampleRate: 24000,
    realTimeFactor: 15,
    keepsUpTo: 3,
    loudness: -23,
  },
  {
    ...base,
    id: 'lab-kokoro',
    name: 'Kokoro 82M (reference)',
    maker: 'hexgrad',
    description: 'A widely used small model, included as a reference point for the other five.',
    speed: '16x real time, first audio about 0.25 s',
    voices: [
      en('af_heart', 'Heart', 'US, recommended'),
      en('bm_george', 'George', 'British', 'en-GB'),
      en('af_bella', 'Bella', 'US'),
      en('am_michael', 'Michael', 'US'),
    ],
    license: { id: 'Apache-2.0', summary: 'Apache-2.0, per model card. The repository has no license file.', url: 'https://huggingface.co/hexgrad/Kokoro-82M' },
    chunking: { kind: 'sentence' },
    sampleRate: 24000,
    realTimeFactor: 16,
    keepsUpTo: 3,
    loudness: -26,
  },
];
