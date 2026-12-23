// Voice output: reads English replies aloud with Kokoro, a small neural voice
// model that runs on this computer. Nothing is uploaded. The model (about 310 MB)
// is downloaded once, the first time a reply is read aloud, and the library is
// loaded only then, so the rest of the app works even if this optional part is
// missing. Other languages still use the Windows voices in the chat window.

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
// On a CPU the full-precision model is about twice as fast as the 8-bit one.
const DTYPE = 'fp32';

interface RawAudio {
  audio: Float32Array;
  sampling_rate: number;
}

interface KokoroModel {
  voices: Record<string, unknown>;
  generate(text: string, options: { voice: string; speed?: number }): Promise<RawAudio>;
}

interface ProgressInfo {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
}

export interface SpokenAudio {
  pcm: Float32Array;
  sampleRate: number;
}

export class Speaker {
  private model: Promise<KokoroModel> | null = null;
  // One sentence at a time: the model is not safe to run twice at once, and
  // finishing sentences in order lets the first one play while the next is made.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly cacheDir: string,
    private readonly onStatus: (text: string | null) => void,
  ) {}

  /** Start loading the model in the background, so the first reply is not delayed. */
  prepare(): void {
    this.load().catch(() => {
      // Reported when speaking is actually attempted.
    });
  }

  private load(): Promise<KokoroModel> {
    if (this.model) return this.model;

    const loading = (async (): Promise<KokoroModel> => {
      // Variables keep TypeScript from requiring the optional packages at build time.
      const transformersName = '@huggingface/transformers';
      const kokoroName = 'kokoro-js';
      let transformers: { env: { cacheDir: string | null } };
      let kokoro: {
        KokoroTTS: { from_pretrained(id: string, options: Record<string, unknown>): Promise<KokoroModel> };
      };
      try {
        transformers = await import(transformersName);
        kokoro = await import(kokoroName);
      } catch {
        throw new Error('The voice needs the optional speech packages. Run "npm install" again in the project folder.');
      }

      // kokoro-js shares this copy of transformers.js (see "overrides" in package.json).
      transformers.env.cacheDir = this.cacheDir;
      const files = new Map<string, { loaded: number; total: number }>();
      let lastPercent = -1;

      const model = await kokoro.KokoroTTS.from_pretrained(MODEL_ID, {
        dtype: DTYPE,
        device: 'cpu',
        progress_callback: (info: ProgressInfo) => {
          if (info.status !== 'progress' || !info.file || !info.total) return;
          files.set(info.file, { loaded: info.loaded ?? 0, total: info.total });
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) {
            loaded += f.loaded;
            total += f.total;
          }
          // Small files finish fast; only report once the big download is under way.
          if (total < 5_000_000) return;
          const percent = Math.floor((loaded / total) * 100);
          if (percent !== lastPercent) {
            lastPercent = percent;
            this.onStatus(`Getting the voice ready (first time only)… ${percent}%`);
          }
        },
      });
      return model;
    })();

    this.model = loading;
    loading
      .catch(() => {
        // Let the next attempt start fresh, for example after the network comes back.
        if (this.model === loading) this.model = null;
      })
      .finally(() => this.onStatus(null));
    return loading;
  }

  /** Turns one sentence into mono audio. */
  speak(text: string, voice: string): Promise<SpokenAudio> {
    const job = this.queue.then(async () => {
      let model: KokoroModel;
      try {
        model = await this.load();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/fetch failed|ENOTFOUND|ECONN|network/i.test(message)) {
          throw new Error('The voice could not be downloaded. Check the internet connection.');
        }
        throw err;
      }
      const chosen = voice in model.voices ? voice : 'am_michael';
      const out = await model.generate(text, { voice: chosen });
      return { pcm: out.audio, sampleRate: out.sampling_rate };
    });
    this.queue = job.catch(() => undefined);
    return job;
  }
}
