// The free brain that runs on this computer: the model file (downloaded once into
// userData/ai-models), the process that runs it (llm-worker.ts) and the engine that talks to
// it. Nothing leaves the computer. The model runs on the graphics chip when that works and
// on the processor otherwise; what worked is remembered in ai-models/device.json.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { net, utilityProcess, type UtilityProcess } from 'electron';
import type Anthropic from '@anthropic-ai/sdk';
import type { Config } from './config';
import { buildCompactPrompt, CUT_OFF_NOTE, MAX_STEPS, STOPPED_NOTE, TOO_MANY_STEPS, toolText, withTime } from './brain';
import type { Engine, Turn } from './brain';
import type { LocalTool } from './tools';
import type { FunctionSpec, WorkerIn, WorkerOut } from './llm-protocol';

export interface LocalModelInfo {
  id: string;
  label: string;
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  /** Shown in Settings. */
  about: string;
}

export const LOCAL_MODELS: readonly LocalModelInfo[] = [
  {
    id: 'qwen3-4b',
    label: 'Qwen3 4B',
    file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    bytes: 2_497_281_120,
    sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
    about: "Alibaba's Qwen3 4B Instruct (Apache 2.0). It needs about 4 GB of free memory while it runs.",
  },
];

export function localModelInfo(id: string): LocalModelInfo {
  return LOCAL_MODELS.find((m) => m.id === id) ?? LOCAL_MODELS[0];
}

/** "2.5 GB", or "340 MB" below a gigabyte. */
export function formatGB(bytes: number): string {
  return bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

// ---------- the model files ----------

export interface DownloadState {
  id: string;
  received: number;
  total: number;
}

export class LocalModels {
  private active: (DownloadState & { controller: AbortController }) | null = null;

  constructor(readonly dir: string) {}

  pathOf(info: LocalModelInfo): string {
    return path.join(this.dir, info.file);
  }

  isDownloaded(info: LocalModelInfo): boolean {
    try {
      return fs.statSync(this.pathOf(info)).size === info.bytes;
    } catch {
      return false;
    }
  }

  get downloading(): DownloadState | null {
    return this.active ? { id: this.active.id, received: this.active.received, total: this.active.total } : null;
  }

  cancel(): void {
    this.active?.controller.abort();
  }

  /**
   * Deletes the model file and any part of a download. Windows keeps a file locked for a moment
   * after the process that used it has ended, so a locked file is tried again for a few seconds.
   */
  async remove(info: LocalModelInfo): Promise<void> {
    if (this.active?.id === info.id) this.cancel();
    for (const file of [this.pathOf(info), `${this.pathOf(info)}.part`]) {
      for (let attempt = 0; ; attempt++) {
        try {
          fs.rmSync(file, { force: true });
          break;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (attempt >= 15 || (code !== 'EBUSY' && code !== 'EPERM')) throw err;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
    }
  }

  /**
   * Downloads a model, carrying on from a part left by an earlier try. The file is checked
   * against its known size and SHA-256 before it is used. Throws on failure or when cancelled.
   */
  async download(info: LocalModelInfo, onProgress: (state: DownloadState) => void): Promise<void> {
    if (this.active) throw new Error('A download is already running.');
    if (this.isDownloaded(info)) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.pathOf(info);
    const part = `${file}.part`;
    let have = 0;
    try {
      have = fs.statSync(part).size;
    } catch {
      have = 0;
    }
    if (have > info.bytes) {
      fs.rmSync(part, { force: true });
      have = 0;
    }

    const stats = fs.statfsSync(this.dir);
    const free = Number(stats.bavail) * Number(stats.bsize);
    const needed = info.bytes - have + 200e6;
    if (free < needed) {
      throw new Error(`There is not enough free disk space: the model needs ${formatGB(needed)} and ${formatGB(free)} is free.`);
    }

    const controller = new AbortController();
    const state = { id: info.id, received: have, total: info.bytes, controller };
    this.active = state;
    try {
      if (have < info.bytes) {
        // Electron's own network stack, so a system proxy is used as it is in the browser.
        const res = await net.fetch(info.url, {
          headers: have ? { Range: `bytes=${have}-` } : {},
          signal: controller.signal,
        });
        if (have && res.status === 200) {
          // The server sent the whole file again: start over.
          have = 0;
          state.received = 0;
        } else if (!res.ok) {
          throw new Error(`The download server answered ${res.status}. Try again later.`);
        }
        if (!res.body) throw new Error('The download server sent nothing. Try again later.');

        let last = 0;
        const counter = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            state.received += chunk.length;
            const now = Date.now();
            if (now - last > 400) {
              last = now;
              onProgress({ id: info.id, received: state.received, total: state.total });
            }
            done(null, chunk);
          },
        });
        await pipeline(
          Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
          counter,
          fs.createWriteStream(part, { flags: have ? 'a' : 'w' }),
          { signal: controller.signal },
        );
      }

      const size = fs.statSync(part).size;
      if (size !== info.bytes) throw new Error('The download stopped before the end. Try again to carry on.');
      onProgress({ id: info.id, received: size, total: info.bytes });
      const hash = crypto.createHash('sha256');
      await pipeline(fs.createReadStream(part), hash);
      if (hash.digest('hex') !== info.sha256) {
        fs.rmSync(part, { force: true });
        throw new Error('The downloaded file was damaged, so I deleted it. Try again.');
      }
      fs.renameSync(part, file);
    } finally {
      this.active = null;
    }
  }
}

// ---------- the process that runs the model ----------

/** All graphics devices, then only the first (a small second card can fail), then the processor. */
type Mode = 'gpu' | 'gpu0' | 'cpu';
const MODES: readonly Mode[] = ['gpu', 'gpu0', 'cpu'];
const CONTEXT_SIZE = 8192;
const LOAD_TIMEOUT_MS = 180_000;
/** The model is unloaded after this long without a request, to give its memory back. */
const IDLE_MS = 20 * 60_000;

interface ActivePrompt {
  id: number;
  onText(delta: string): void;
  onCall(name: string, params: Record<string, unknown>): Promise<string>;
  resolve(stopReason: string): void;
  reject(err: Error): void;
}

export interface PromptRequest {
  system: string;
  text: string;
  functions: FunctionSpec[];
  maxTokens: number;
}

export class LlmHost {
  private child: UtilityProcess | null = null;
  private loadedPath: string | null = null;
  private mode: Mode | null = null;
  private starting: Promise<void> | null = null;
  /** Counts stop() calls, so a start that is under way can tell it was called off. */
  private generation = 0;
  /** The count when `starting` began. */
  private startingFor = -1;
  private idleTimer: NodeJS.Timeout | null = null;
  private nextId = 1;
  private active: ActivePrompt | null = null;
  private loadWaiter: { resolve(info: Extract<WorkerOut, { type: 'loaded' }>): void; reject(err: Error): void } | null =
    null;
  private preloadWaiters: Array<() => void> = [];
  /** What the model runs on, for Settings: a device name or "processor". */
  device: string | null = null;

  constructor(
    private readonly workerPath: string,
    private readonly modelsDir: string,
    private readonly log: (text: string) => void = () => undefined,
  ) {}

  isReady(modelPath: string): boolean {
    return this.child !== null && this.loadedPath === modelPath && !this.starting;
  }

  private get deviceFile(): string {
    return path.join(this.modelsDir, 'device.json');
  }

  private savedMode(): Mode {
    try {
      const saved = (JSON.parse(fs.readFileSync(this.deviceFile, 'utf8')) as { mode?: unknown }).mode;
      return MODES.includes(saved as Mode) ? (saved as Mode) : 'gpu';
    } catch {
      return 'gpu';
    }
  }

  private saveMode(mode: Mode): void {
    try {
      fs.mkdirSync(this.modelsDir, { recursive: true });
      fs.writeFileSync(this.deviceFile, `${JSON.stringify({ mode })}\n`);
    } catch {
      // Only a shortcut for the next start.
    }
  }

  /** Starts the process and loads the model, unless that is done already. */
  ensure(modelPath: string): Promise<void> {
    this.touch();
    if (this.starting && this.startingFor === this.generation) return this.starting;
    if (!this.starting && this.child && this.loadedPath === modelPath) return Promise.resolve();
    // A start that was called off may still be winding down: begin the new one after it.
    const previous = this.starting ?? Promise.resolve();
    const generation = this.generation;
    const run = previous.then(
      () => this.start(modelPath, generation),
      () => this.start(modelPath, generation),
    );
    this.starting = run;
    this.startingFor = generation;
    const settle = (): void => {
      if (this.starting !== run) return;
      this.starting = null;
      this.armIdle();
    };
    run.then(settle, settle);
    return run;
  }

  private async start(modelPath: string, generation: number): Promise<void> {
    const calledOff = (): Error => new Error('My built-in brain was turned off.');
    if (generation !== this.generation) throw calledOff();
    await this.end();
    if (generation !== this.generation) throw calledOff();
    const errors: string[] = [];
    for (let i = MODES.indexOf(this.savedMode()); i < MODES.length; i++) {
      const mode = MODES[i];
      try {
        const loaded = await this.spawn(mode, modelPath);
        this.loadedPath = modelPath;
        this.mode = mode;
        this.device = loaded.gpu ? loaded.device : 'processor';
        this.saveMode(mode);
        this.log(`model loaded on ${this.device} (${mode}) in ${loaded.seconds.toFixed(1)} s, context ${loaded.contextSize}`);
        return;
      } catch (err) {
        await this.end();
        // Stopped on purpose (another brain chosen, the app closing): not the device's fault,
        // so the saved way stays as it is and nothing else is tried.
        if (generation !== this.generation) throw calledOff();
        const message = err instanceof Error ? err.message : String(err);
        errors.push(message);
        this.log(`model failed to load (${mode}): ${message}`);
      }
    }
    throw new Error(errors[errors.length - 1] ?? 'The model could not be loaded.');
  }

  private spawn(mode: Mode, modelPath: string): Promise<Extract<WorkerOut, { type: 'loaded' }>> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (typeof value === 'string') env[key] = value;
    // Read by llama.cpp when the process starts, so it has to be set here.
    if (mode === 'gpu0') env.GGML_VK_VISIBLE_DEVICES = '0';
    const child = utilityProcess.fork(this.workerPath, [], { serviceName: 'Desktop Buddy brain', env });
    this.child = child;
    child.on('message', (message: WorkerOut) => this.onMessage(child, message));
    child.on('exit', (code) => this.onExit(child, code));

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.loadWaiter = null;
        reject(new Error('Loading took too long.'));
      }, LOAD_TIMEOUT_MS);
      this.loadWaiter = {
        resolve(info) {
          clearTimeout(timer);
          resolve(info);
        },
        reject(err) {
          clearTimeout(timer);
          reject(err);
        },
      };
      const load: WorkerIn = { type: 'load', modelPath, gpu: mode !== 'cpu', contextSize: CONTEXT_SIZE };
      child.once('spawn', () => child.postMessage(load));
    });
  }

  private onMessage(child: UtilityProcess, message: WorkerOut): void {
    if (child !== this.child) return;
    switch (message.type) {
      case 'loaded':
        this.loadWaiter?.resolve(message);
        this.loadWaiter = null;
        break;
      case 'load-failed':
        this.loadWaiter?.reject(new Error(message.message));
        this.loadWaiter = null;
        break;
      case 'preloaded':
        this.log(`instructions read in ${message.seconds.toFixed(1)} s (${message.tokens} tokens)`);
        for (const done of this.preloadWaiters.splice(0)) done();
        break;
      case 'text':
        if (this.active?.id === message.id) this.active.onText(message.delta);
        break;
      case 'call': {
        const reply = (result: string): void => {
          if (this.child === child) child.postMessage({ type: 'call-result', callId: message.callId, result } satisfies WorkerIn);
        };
        if (this.active?.id === message.id) {
          this.active.onCall(message.name, message.params).then(reply, (err: unknown) =>
            reply(`The tool failed: ${err instanceof Error ? err.message : String(err)}`),
          );
        } else {
          reply('Stopped.');
        }
        break;
      }
      case 'done':
        if (this.active?.id === message.id) this.active.resolve(message.stopReason);
        break;
      case 'failed':
        if (this.active?.id === message.id) this.active.reject(new Error(message.message));
        break;
    }
  }

  /** Only for a process that ended by itself: stop() lets go of a process before ending it. */
  private onExit(child: UtilityProcess, code: number): void {
    if (child !== this.child) return;
    const wasLoaded = this.loadedPath !== null;
    this.child = null;
    this.loadedPath = null;
    this.loadWaiter?.reject(new Error(`The model's process ended (exit code ${code}).`));
    this.loadWaiter = null;
    for (const done of this.preloadWaiters.splice(0)) done();
    this.active?.reject(new Error('My built-in brain stopped unexpectedly.'));
    if (wasLoaded && this.mode && this.mode !== 'cpu') {
      // It loaded but then fell over: the graphics driver is the likely cause, so use the next way from now on.
      this.saveMode(MODES[MODES.indexOf(this.mode) + 1]);
      this.log(`model process crashed on ${this.mode}; trying the next way next time`);
    }
  }

  /** Reads the instructions ahead of time. Resolves when done, or at once if nothing is running. */
  preload(system: string, functions: FunctionSpec[]): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      this.preloadWaiters.push(resolve);
      child.postMessage({ type: 'preload', system, functions } satisfies WorkerIn);
    });
  }

  /** Runs one request. Resolves with why the model stopped ('abort' when stopped). */
  prompt(
    request: PromptRequest,
    handlers: Pick<ActivePrompt, 'onText' | 'onCall'>,
    signal: AbortSignal,
  ): Promise<string> {
    const child = this.child;
    if (!child) return Promise.reject(new Error('My built-in brain is not running.'));
    this.touch();
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      // Stopping ends the request here at once. The model's process stops on its own (it may still be
      // reading, or waiting for its turn), and its late messages for this request are ignored.
      const onAbort = (): void => {
        this.abort(id);
        if (this.active?.id === id) this.active.resolve('abort');
      };
      const finish = (): void => {
        signal.removeEventListener('abort', onAbort);
        if (this.active?.id === id) this.active = null;
        this.armIdle();
      };
      this.active = {
        id,
        ...handlers,
        resolve(stopReason) {
          finish();
          resolve(stopReason);
        },
        reject(err) {
          finish();
          reject(err);
        },
      };
      child.postMessage({ type: 'prompt', id, ...request, stoppedNote: STOPPED_NOTE } satisfies WorkerIn);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  }

  /** Stops the answer being written. */
  abort(id = this.active?.id): void {
    if (id !== undefined) this.child?.postMessage({ type: 'abort', id } satisfies WorkerIn);
  }

  /** Forgets the conversation; the instructions stay read. */
  reset(): void {
    this.child?.postMessage({ type: 'reset' } satisfies WorkerIn);
  }

  /**
   * Ends the process, which unloads the model and gives its memory back, and calls off a start
   * that is under way. Resolves once the process has exited (so its file can be deleted), or after 5 s.
   */
  stop(): Promise<void> {
    this.generation++;
    return this.end();
  }

  /** Ends the process, if there is one. */
  private end(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const child = this.child;
    if (!child) return Promise.resolve();
    this.child = null;
    this.loadedPath = null;
    this.loadWaiter?.reject(new Error('Stopped.'));
    this.loadWaiter = null;
    for (const done of this.preloadWaiters.splice(0)) done();
    this.active?.reject(new Error('My built-in brain was turned off.'));
    if (child.pid === undefined) return Promise.resolve();
    const exited = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    child.kill();
    return exited;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private armIdle(): void {
    this.touch();
    if (!this.child) return;
    this.idleTimer = setTimeout(() => {
      if (!this.active && !this.starting) {
        this.log('unloading the model after being idle');
        void this.stop();
      }
    }, IDLE_MS);
  }
}

// ---------- the engine ----------

/** Tools the model cannot use: it cannot see pictures. */
const LEFT_OUT = new Set(['look_at_screen']);
const MAX_TOKENS = 2048;
/** Tool results are cut to this size, so a long file does not fill the model's memory. */
const MAX_TOOL_CHARS = 6000;

/** Shorter tool descriptions: every word is read on this computer, and small models do better with less. */
const SHORT_DESCRIPTIONS: Record<string, string> = {
  run_command:
    "Run a PowerShell command on the user's computer and get its output. For system information, files, processes and scripts. The user approves it first.",
  open: 'Open a web address, a file or folder, an application by name (notepad, calc, chrome) or a Windows settings link (ms-settings:display).',
  read_file: 'Read a text file, or list a folder.',
  write_file: 'Create a text file, or replace one.',
  set_reminder:
    'Remind the user at a clock time (at), after some minutes (minutes_from_now), or repeatedly (repeat). Give either minutes_from_now or at.',
  list_reminders: 'List the reminders that are set, with their ids.',
  cancel_reminder: 'Cancel a reminder by its id.',
  remember: 'Remember a short fact about the user for later conversations.',
  forget: 'Forget the remembered facts that contain this text.',
};

type JsonSchema = Record<string, unknown>;

/**
 * Our tools' JSON schemas, rewritten for the model's grammar: it fills in every property, so
 * an optional one is written as "this or null".
 */
function grammarSchema(prop: JsonSchema, optional: boolean): JsonSchema {
  const description = typeof prop.description === 'string' ? prop.description : '';
  let out: JsonSchema;
  if (Array.isArray(prop.enum)) {
    out = { enum: optional ? [...(prop.enum as unknown[]), null] : prop.enum };
  } else if (prop.type === 'object') {
    out = objectSchema(prop);
    if (optional) out = { oneOf: [out, { type: 'null' }] };
  } else if (prop.type === 'array') {
    out = { type: 'array', items: grammarSchema((prop.items as JsonSchema | undefined) ?? { type: 'string' }, false) };
    if (optional) out = { oneOf: [out, { type: 'null' }] };
  } else {
    const type = typeof prop.type === 'string' ? prop.type : 'string';
    out = { type: optional ? [type, 'null'] : type };
  }
  if (description) out.description = optional ? `${description} Null to leave it out.` : description;
  return out;
}

function objectSchema(schema: JsonSchema): JsonSchema {
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const properties: Record<string, JsonSchema> = {};
  for (const [name, prop] of Object.entries((schema.properties as Record<string, JsonSchema> | undefined) ?? {})) {
    properties[name] = grammarSchema(prop, !required.has(name));
  }
  return { type: 'object', properties };
}

function functionSpecs(tools: LocalTool[]): FunctionSpec[] {
  return tools
    .filter((t) => !LEFT_OUT.has(t.def.name))
    .map((t) => {
      const schema = t.def.input_schema as Anthropic.Tool.InputSchema & JsonSchema;
      const hasParams = Object.keys((schema.properties as object | undefined) ?? {}).length > 0;
      return {
        name: t.def.name,
        description: SHORT_DESCRIPTIONS[t.def.name] ?? t.def.description ?? '',
        ...(hasParams ? { params: objectSchema(schema) } : {}),
      };
    });
}

/**
 * Waits for the model to load, but gives up as soon as the request is stopped, so Stop works while
 * the bubble says "Waking up my brain…". The loading carries on, ready for the next question.
 */
function unlessStopped(loading: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('Stopped.'));
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('Stopped.'));
    signal.addEventListener('abort', onAbort, { once: true });
    loading.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** The grammar writes null for what the model left out; the tools expect it missing. */
function withoutNulls(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params ?? {}).filter(([, value]) => value !== null));
}

export class LocalEngine implements Engine {
  /** This conversation's instructions. They stay the same until a new chat, so the model need not read them again. */
  private system: string | null = null;

  constructor(
    private readonly models: LocalModels,
    private readonly host: LlmHost,
  ) {}

  reset(): void {
    this.system = null;
    this.host.reset();
  }

  missing(cfg: Config): string | null {
    const info = localModelInfo(cfg.localModel);
    if (this.models.isDownloaded(info)) return null;
    if (this.models.downloading) return 'My built-in brain is still downloading. I can answer once it is done.';
    return `My built-in brain is not downloaded yet (${formatGB(info.bytes)}, free). Press Download, or choose another brain in Settings.`;
  }

  private instructions(cfg: Config, memory: () => string, reminders: () => string): string {
    this.system ??= [buildCompactPrompt(cfg.name), memory(), reminders()].join('\n\n');
    return this.system;
  }

  /** Loads the model and reads the instructions ahead of time, so the first answer starts sooner. */
  async warm(cfg: Config, tools: LocalTool[], memory: () => string, reminders: () => string): Promise<void> {
    const info = localModelInfo(cfg.localModel);
    if (!this.models.isDownloaded(info)) return;
    try {
      await this.host.ensure(this.models.pathOf(info));
      await this.host.preload(this.instructions(cfg, memory, reminders), functionSpecs(tools));
    } catch {
      // A request will try again and say what went wrong.
    }
  }

  async run(turn: Turn): Promise<void> {
    const { cfg, signal } = turn;
    const info = localModelInfo(cfg.localModel);
    const modelPath = this.models.pathOf(info);
    const system = this.instructions(cfg, turn.memory, turn.reminders);

    let waking = !this.host.isReady(modelPath);
    if (waking) turn.status('Waking up my brain…');
    const awake = (): void => {
      if (waking) {
        waking = false;
        turn.status(null);
      }
    };
    await unlessStopped(this.host.ensure(modelPath), signal);

    let calls = 0;
    let tooMany = false;
    const stopReason = await this.host.prompt(
      { system, text: withTime(turn.text), functions: functionSpecs(turn.tools), maxTokens: MAX_TOKENS },
      {
        onText(delta) {
          awake();
          turn.say(delta);
        },
        async onCall(name, params) {
          awake();
          calls += 1;
          if (calls > MAX_STEPS) {
            tooMany = true;
            return 'Stop: that is too many steps for one request. Tell the user what you have done so far.';
          }
          const outcome = await turn.runTool(`local-${Date.now()}-${calls}`, name, withoutNulls(params));
          return toolText(outcome.content, MAX_TOOL_CHARS);
        },
      },
      signal,
    );
    awake();
    if (signal.aborted) throw new Error('Stopped.');
    if (tooMany) turn.paragraph(TOO_MANY_STEPS);
    else if (stopReason === 'maxTokens') turn.paragraph(CUT_OFF_NOTE);
  }

  explain(err: unknown): string {
    const message = err instanceof Error ? err.message : String(err);
    if (/stopped unexpectedly/.test(message)) {
      return 'My built-in brain stopped unexpectedly. Try again; if it keeps happening, choose another brain in Settings.';
    }
    return `My built-in brain could not answer: ${message}`;
  }
}
