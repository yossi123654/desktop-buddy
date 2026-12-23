// Runs the built-in model in a process of its own (an Electron utility process), so a crash
// in the model or a graphics driver cannot take the app down, and all of its memory is given
// back when the process ends. It talks to local-brain.ts in the main process by messages:
// see llm-protocol.ts. node-llama-cpp is an ES module, so it is loaded with import().
import type {
  ChatSessionModelFunction,
  GbnfJsonSchema,
  Llama,
  LlamaChatSession,
  LlamaContext,
  LlamaContextSequence,
  LlamaModel,
} from 'node-llama-cpp' with { 'resolution-mode': 'import' };
import type { FunctionSpec, WorkerIn, WorkerOut } from './llm-protocol';

type Lib = typeof import('node-llama-cpp', { with: { 'resolution-mode': 'import' } });

let lib: Lib | null = null;
let llama: Llama | null = null;
let model: LlamaModel | null = null;
let context: LlamaContext | null = null;
let sequence: LlamaContextSequence | null = null;
let session: LlamaChatSession | null = null;
let sessionKey = '';
let current: { id: number; controller: AbortController } | null = null;
const pendingCalls = new Map<number, (result: string) => void>();
let nextCallId = 1;
/** The last lines llama.cpp logged, to explain a failure. */
const recentLog: string[] = [];

const port = process.parentPort;

function send(message: WorkerOut): void {
  port.postMessage(message);
}

function errorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const detail = recentLog.slice(-3).join(' | ');
  return detail ? `${message} (${detail})` : message;
}

// Work happens one task at a time; stopping and tool results are handled at once.
let queue: Promise<void> = Promise.resolve();
/** Requests stopped before their turn came. Requests begin in the order they were sent. */
const stoppedEarly = new Set<number>();
let lastBegun = 0;
function enqueue(task: () => Promise<void>): void {
  queue = queue.then(task, task);
}

port.on('message', (event: { data: unknown }) => {
  const message = event.data as WorkerIn;
  switch (message.type) {
    case 'load':
      enqueue(() => load(message));
      break;
    case 'preload':
      enqueue(() => preload(message));
      break;
    case 'prompt':
      enqueue(() => prompt(message));
      break;
    case 'call-result': {
      const resolve = pendingCalls.get(message.callId);
      pendingCalls.delete(message.callId);
      resolve?.(message.result);
      break;
    }
    case 'abort':
      if (current?.id === message.id) {
        current.controller.abort();
        for (const resolve of pendingCalls.values()) resolve('Stopped: the user stopped this request.');
        pendingCalls.clear();
      } else if (message.id > lastBegun) {
        // Still waiting behind other work, such as reading the instructions: skip it when its turn comes.
        stoppedEarly.add(message.id);
      }
      break;
    case 'reset':
      enqueue(async () => {
        session?.dispose({ disposeSequence: false });
        session = null;
        sessionKey = '';
      });
      break;
  }
});

async function load(message: Extract<WorkerIn, { type: 'load' }>): Promise<void> {
  const start = Date.now();
  try {
    lib ??= await import('node-llama-cpp');
    llama = await lib.getLlama({
      // CUDA's files are not shipped (they are very large); Vulkan covers NVIDIA, AMD and Intel.
      gpu: message.gpu ? { type: 'auto', exclude: ['cuda'] } : false,
      build: 'never',
      progressLogs: false,
      logLevel: lib.LlamaLogLevel.warn,
      logger(_level, text) {
        const line = text.trim();
        if (!line) return;
        recentLog.push(line.slice(0, 300));
        if (recentLog.length > 20) recentLog.shift();
      },
    });
    model = await llama.loadModel({ modelPath: message.modelPath });
    context = await model.createContext({ contextSize: { min: 2048, max: message.contextSize } });
    sequence = context.getSequence();
    const names = llama.gpu ? await llama.getGpuDeviceNames() : [];
    send({
      type: 'loaded',
      device: llama.gpu ? names.join(', ') || String(llama.gpu) : 'processor',
      gpu: Boolean(llama.gpu) && model.gpuLayers > 0,
      seconds: (Date.now() - start) / 1000,
      contextSize: context.contextSize,
    });
  } catch (err) {
    send({ type: 'load-failed', message: errorText(err) });
  }
}

function functionsFor(id: number, specs: FunctionSpec[]): Record<string, ChatSessionModelFunction> {
  const functions: Record<string, ChatSessionModelFunction> = {};
  if (!lib) return functions;
  // The schemas are made at run time, so the helper's compile-time parameter types cannot follow them.
  const define = lib.defineChatSessionFunction as unknown as (options: {
    description?: string;
    params?: GbnfJsonSchema;
    handler(params: unknown): Promise<string>;
  }) => ChatSessionModelFunction;
  for (const spec of specs) {
    functions[spec.name] = define({
      description: spec.description,
      ...(spec.params ? { params: spec.params as GbnfJsonSchema } : {}),
      handler(params: unknown): Promise<string> {
        // The app runs the tool, asking the user first when the tool needs it.
        if (current?.controller.signal.aborted) return Promise.resolve('Stopped: the user stopped this request.');
        const callId = nextCallId++;
        return new Promise((resolve) => {
          pendingCalls.set(callId, resolve);
          send({ type: 'call', id, callId, name: spec.name, params: (params ?? {}) as Record<string, unknown> });
        });
      },
    });
  }
  return functions;
}

/** The session for these instructions: the same one while they stay the same, so its history is kept. */
function sessionFor(system: string, specs: FunctionSpec[]): LlamaChatSession {
  if (!lib || !sequence) throw new Error('The model is not loaded.');
  const key = JSON.stringify([system, specs]);
  if (!session || session.disposed || sessionKey !== key) {
    session?.dispose({ disposeSequence: false });
    session = new lib.LlamaChatSession({ contextSequence: sequence, systemPrompt: system });
    sessionKey = key;
  }
  return session;
}

async function preload(message: Extract<WorkerIn, { type: 'preload' }>): Promise<void> {
  const start = Date.now();
  try {
    const chat = sessionFor(message.system, message.functions);
    await chat.preloadPrompt('', { functions: functionsFor(0, message.functions) });
    send({ type: 'preloaded', seconds: (Date.now() - start) / 1000, tokens: chat.sequence.contextTokens.length });
  } catch {
    // Only a head start; the prompt that follows reads the instructions anyway.
    send({ type: 'preloaded', seconds: (Date.now() - start) / 1000, tokens: 0 });
  }
}

async function prompt(message: Extract<WorkerIn, { type: 'prompt' }>): Promise<void> {
  lastBegun = message.id;
  if (stoppedEarly.delete(message.id)) {
    send({ type: 'done', id: message.id, stopReason: 'abort' });
    return;
  }
  const controller = new AbortController();
  current = { id: message.id, controller };
  try {
    const chat = sessionFor(message.system, message.functions);
    const meta = await chat.promptWithMeta(message.text, {
      functions: functionsFor(message.id, message.functions),
      signal: controller.signal,
      stopOnAbortSignal: true,
      maxTokens: message.maxTokens,
      // The sampling Qwen recommends for its instruct models.
      temperature: 0.7,
      topP: 0.8,
      topK: 20,
      minP: 0,
      onTextChunk(text) {
        send({ type: 'text', id: message.id, delta: text });
      },
    });
    if (meta.stopReason === 'abort') {
      // Keep a note in the model's history that the user stopped this answer.
      const history = chat.getChatHistory();
      const last = history[history.length - 1];
      if (last?.type === 'model') {
        last.response.push(`\n\n${message.stoppedNote}`);
        chat.setChatHistory(history);
      }
    }
    send({ type: 'done', id: message.id, stopReason: meta.stopReason });
  } catch (err) {
    if (controller.signal.aborted) send({ type: 'done', id: message.id, stopReason: 'abort' });
    else send({ type: 'failed', id: message.id, message: errorText(err) });
  } finally {
    current = null;
    for (const resolve of pendingCalls.values()) resolve('Stopped.');
    pendingCalls.clear();
  }
}
