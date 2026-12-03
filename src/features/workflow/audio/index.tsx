import { createSignal, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { Icon } from '@/ui/Icon';
import { formatDate } from '../shared/dates';
import { reportError } from '../shared/vaultUtils';

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];

/** The first container this browser can record, with its file extension. */
export function pickRecordingFormat(supports: (mime: string) => boolean): { mime: string; ext: string } | null {
  const mime = MIME_CANDIDATES.find(supports);
  if (!mime) return null;
  return { mime, ext: mime.startsWith('audio/mp4') ? 'm4a' : mime.startsWith('audio/ogg') ? 'ogg' : 'webm' };
}

const fmtElapsed = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export const audioRecorderFeature: Feature = {
  id: 'audio-recorder',
  name: 'Audio recorder',
  description: 'Records audio from the microphone and embeds it in the active note.',
  defaultOn: false,
  setup(app: App) {
    const [recording, setRecording] = createSignal(false);
    const [elapsed, setElapsed] = createSignal(0);
    let recorder: MediaRecorder | null = null;
    let stream: MediaStream | null = null;
    let ticker: ReturnType<typeof setInterval> | undefined;
    let targetNote: string | null = null;

    const release = () => {
      clearInterval(ticker);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      recorder = null;
      setRecording(false);
      setElapsed(0);
    };

    const start = async () => {
      if (recording()) return;
      if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        app.ui.notice('Audio recording is not supported here. This browser has no microphone recording support.', { kind: 'error' });
        return;
      }
      const format = pickRecordingFormat((m) => MediaRecorder.isTypeSupported(m));
      if (!format) {
        app.ui.notice('This browser cannot record in a supported audio format.', { kind: 'error' });
        return;
      }
      const ed = app.workspace.activeEditor();
      const file = app.workspace.activeFile();
      targetNote = ed?.path ?? (file && isMarkdown(file) ? file : null);
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        const denied = err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
        const missing = err instanceof DOMException && err.name === 'NotFoundError';
        app.ui.notice(
          denied ? 'Microphone access was blocked. Allow it in your system or browser settings, then try again.' : missing ? 'No microphone was found.' : `The microphone is unavailable: ${(err as Error).message}`,
          { kind: 'error' },
        );
        return;
      }
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(stream, { mimeType: format.mime });
      recorder = rec;
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onerror = () => {
        app.ui.notice('The recording failed.', { kind: 'error' });
        release();
      };
      rec.onstop = () => {
        const note = targetNote;
        release();
        void save(new Blob(chunks, { type: format.mime }), format.ext, note);
      };
      rec.start(1000);
      setRecording(true);
      const t0 = Date.now();
      ticker = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 500);
      app.ui.notice('Recording started.');
    };

    const save = async (blob: Blob, ext: string, note: string | null) => {
      if (!blob.size) {
        app.ui.notice('Nothing was recorded.', { kind: 'error' });
        return;
      }
      try {
        const name = `Recording ${formatDate(new Date(), 'YYYYMMDDHHmmss')}.${ext}`;
        const source = note ?? '';
        const entry = await app.files.saveAttachment(name, new Uint8Array(await blob.arrayBuffer()), source);
        const ed = app.workspace.activeEditor();
        if (note && ed && ed.path === note) {
          ed.replaceSelection(`!${app.metadata.generateLink(entry.path, note)}\n`);
          app.ui.notice(`Saved ${entry.name} and embedded it.`);
        } else {
          app.ui.notice(`Saved ${entry.path}.`);
        }
      } catch (err) {
        reportError(app, 'Could not save the recording', err);
      }
    };

    const stop = () => {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      else if (recording()) release();
    };
    const toggle = () => (recording() ? stop() : void start());

    const offs = [
      app.commands.register({ id: 'audio-recorder:start', name: 'Audio recorder: Start recording', icon: 'mic', check: (c) => {
        if (recording()) return false;
        if (!c) void start();
        return true;
      } }),
      app.commands.register({ id: 'audio-recorder:stop', name: 'Audio recorder: Stop recording', icon: 'square', check: (c) => {
        if (!recording()) return false;
        if (!c) stop();
        return true;
      } }),
      app.workspace.registerRibbonAction({ id: 'audio-recorder:toggle', title: 'Record audio', icon: 'mic', order: 80, onClick: toggle }),
      app.workspace.registerStatusBarItem({
        id: 'audio-recorder:status',
        order: 5,
        component: () => (
          <Show when={recording()}>
            <button type="button" class="wf-rec-status" onClick={stop} title="Stop recording">
              <Icon name="mic" size={13} /> Recording {fmtElapsed(elapsed())}
            </button>
          </Show>
        ),
      }),
    ];
    return () => {
      offs.forEach((o) => o());
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null;
        recorder.stop();
      }
      release();
    };
  },
};
