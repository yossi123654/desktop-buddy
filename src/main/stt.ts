// Voice input: turns a recording into text with a Whisper model that runs on
// this computer. Nothing is uploaded. The model is downloaded once, the first
// time the microphone is used, and the library is loaded only then, so the rest
// of the app works even if this optional part is missing.

type AsrOutput = { text: string } | Array<{ text: string }>;
type AsrPipeline = (audio: Float32Array, options?: Record<string, unknown>) => Promise<AsrOutput>;

interface ProgressInfo {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
}

export class Transcriber {
  private pipeline: Promise<AsrPipeline> | null = null;
  private loadedModel = '';
  /** One recording at a time: the microphone and listening for the name share the model. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly cacheDir: string,
    private readonly onStatus: (text: string | null) => void,
  ) {}

  /** Loads the model now (downloading it the first time), with progress notes. */
  async prepare(model: string): Promise<void> {
    await this.load(model);
  }

  private load(model: string): Promise<AsrPipeline> {
    if (this.pipeline && this.loadedModel === model) return this.pipeline;
    this.loadedModel = model;

    const loading = (async (): Promise<AsrPipeline> => {
      // A variable keeps TypeScript from requiring the optional package at build time.
      const packageName = '@huggingface/transformers';
      let lib: {
        env: { cacheDir: string | null };
        pipeline: (task: string, model: string, options: Record<string, unknown>) => Promise<unknown>;
      };
      try {
        lib = await import(packageName);
      } catch {
        throw new Error('Voice input needs the optional speech package. Run "npm install" again in the project folder.');
      }

      lib.env.cacheDir = this.cacheDir;
      const files = new Map<string, { loaded: number; total: number }>();
      let lastPercent = -1;
      this.onStatus('Getting the speech model ready…');

      const pipe = await lib.pipeline('automatic-speech-recognition', model, {
        dtype: 'q8',
        progress_callback: (info: ProgressInfo) => {
          if (info.status !== 'progress' || !info.file || !info.total) return;
          files.set(info.file, { loaded: info.loaded ?? 0, total: info.total });
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) {
            loaded += f.loaded;
            total += f.total;
          }
          const percent = total > 0 ? Math.floor((loaded / total) * 100) : 0;
          if (percent !== lastPercent) {
            lastPercent = percent;
            this.onStatus(`Getting the speech model ready (first time only)… ${percent}%`);
          }
        },
      });
      return pipe as AsrPipeline;
    })();

    this.pipeline = loading;
    loading
      .catch(() => {
        // Let the next attempt start fresh, for example after the network comes back.
        if (this.pipeline === loading) {
          this.pipeline = null;
          this.loadedModel = '';
        }
      })
      .finally(() => this.onStatus(null));
    return loading;
  }

  /**
   * `pcm` is mono audio at 16 kHz. `quiet` leaves the bubble's status line alone
   * (used when listening for the name in the background).
   */
  transcribe(pcm: Float32Array, model: string, language: string | null, quiet = false): Promise<string> {
    const job = this.queue.then(() => this.run(pcm, model, language, quiet));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async run(pcm: Float32Array, model: string, language: string | null, quiet: boolean): Promise<string> {
    let asr: AsrPipeline;
    try {
      asr = await this.load(model);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/fetch failed|ENOTFOUND|ECONN|network/i.test(message)) {
        throw new Error('The speech model could not be downloaded. Check the internet connection and try the microphone again.');
      }
      throw err;
    }

    const options: Record<string, unknown> = { chunk_length_s: 30, stride_length_s: 5 };
    if (!model.endsWith('.en')) {
      options.task = 'transcribe';
      if (language) options.language = language;
    }

    if (!quiet) this.onStatus('Listening to what you said…');
    try {
      const output = await asr(pcm, options);
      const text = Array.isArray(output) ? output.map((o) => o.text).join(' ') : output.text;
      // Whisper marks silence and noise with bracketed tags; they are not speech.
      return text
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    } finally {
      if (!quiet) this.onStatus(null);
    }
  }
}
