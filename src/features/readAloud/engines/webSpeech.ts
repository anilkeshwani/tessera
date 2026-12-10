import type { EngineInfo, SpeakerEngine, SpeakRequest, VoiceInfo } from './types';

/**
 * The system voices through the Web Speech API. On macOS these are the voices installed in
 * System Settings, including Enhanced and Premium ones. Web Speech plays its own audio, so this is
 * a `speaker` engine: the player cannot stretch or schedule its output, and rate is the voice's own.
 * Only voices that run on the device are offered: browsers also list network voices, which would
 * send the note's text to a server.
 */

export const SYSTEM_ENGINE_INFO: EngineInfo = {
  id: 'system',
  name: 'System voices',
  description: 'The voices installed on this device. Nothing to download.',
  runtime: 'renderer',
  output: 'speaker',
  voices: [],
  files: [],
  license: { id: 'System', summary: 'Provided by the operating system under its own terms.' },
  chunking: { kind: 'sentence' },
  usesContext: false,
  normalize: true,
};

export function hasWebSpeech(): boolean {
  return typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
}

const QUALITY = /\((enhanced|premium)\)/i;

function describe(v: SpeechSynthesisVoice): string {
  const q = QUALITY.exec(v.name)?.[1];
  return q ? `${q[0].toUpperCase()}${q.slice(1).toLowerCase()} quality` : v.default ? 'System default' : '';
}

/** Local voices, English first, higher quality first, then by name. */
export function systemVoices(list: SpeechSynthesisVoice[], preferLang = 'en'): VoiceInfo[] {
  const local = list.filter((v) => v.localService);
  const rank = (v: SpeechSynthesisVoice) => (v.lang.toLowerCase().startsWith(preferLang) ? 0 : 2) + (QUALITY.test(v.name) ? 0 : 1);
  return local
    .slice()
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map((v) => ({ id: v.voiceURI, name: v.name, lang: v.lang, description: describe(v) || undefined }));
}

function loadVoices(timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> {
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      speechSynthesis.removeEventListener('voiceschanged', done);
      clearTimeout(timer);
      resolve(speechSynthesis.getVoices());
    };
    const timer = setTimeout(done, timeoutMs);
    speechSynthesis.addEventListener('voiceschanged', done);
  });
}

export function createSystemEngine(): SpeakerEngine {
  let cache: SpeechSynthesisVoice[] = [];
  const find = (id: string) => cache.find((v) => v.voiceURI === id && v.localService) ?? cache.find((v) => v.localService && v.default) ?? cache.find((v) => v.localService);
  return {
    kind: 'speaker',
    info: SYSTEM_ENGINE_INFO,
    async load() {
      if (!hasWebSpeech()) throw new Error('This browser has no speech synthesis.');
      cache = await loadVoices();
      if (!cache.some((v) => v.localService)) throw new Error('No on-device voices are installed.');
    },
    async unload() {
      if (hasWebSpeech()) speechSynthesis.cancel();
    },
    async voices() {
      if (!hasWebSpeech()) return [];
      cache = await loadVoices();
      return systemVoices(cache);
    },
    speak(req: SpeakRequest): Promise<void> {
      return new Promise((resolve, reject) => {
        if (req.signal.aborted) return resolve();
        const voice = find(req.voice);
        if (!voice) return reject(new Error('No on-device voice is available.'));
        const u = new SpeechSynthesisUtterance(req.text);
        u.voice = voice;
        u.lang = voice.lang;
        u.rate = req.rate;
        u.volume = req.volume;
        let settled = false;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          req.signal.removeEventListener('abort', onAbort);
          if (err) reject(err);
          else resolve();
        };
        const onAbort = () => {
          speechSynthesis.cancel();
          finish();
        };
        u.onend = () => finish();
        u.onerror = (e) => finish(e.error === 'interrupted' || e.error === 'canceled' ? undefined : new Error(`The system voice failed: ${e.error}`));
        u.onboundary = (e) => {
          if (e.name === 'word') req.onWord?.(e.charIndex, e.charIndex + (e.charLength || 0));
        };
        req.signal.addEventListener('abort', onAbort);
        // A cancelled utterance can linger in the queue on macOS; start from an empty queue.
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
      });
    },
  };
}
