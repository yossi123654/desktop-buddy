// The messages between the app (local-brain.ts) and the process that runs the built-in
// model (llm-worker.ts). Types only.

/** A function the model may call, with its parameters as a JSON schema the model's grammar can follow. */
export interface FunctionSpec {
  name: string;
  description: string;
  /** Undefined for a function without parameters. */
  params?: Record<string, unknown>;
}

export type WorkerIn =
  | { type: 'load'; modelPath: string; gpu: boolean; contextSize: number }
  /** Reads the instructions ahead of time, so the first answer starts sooner. */
  | { type: 'preload'; system: string; functions: FunctionSpec[] }
  | {
      type: 'prompt';
      id: number;
      system: string;
      text: string;
      functions: FunctionSpec[];
      maxTokens: number;
      /** Added to the end of the answer in the model's history when the user stops it. */
      stoppedNote: string;
    }
  | { type: 'call-result'; callId: number; result: string }
  | { type: 'abort'; id: number }
  /** Forget the conversation (the instructions that were read stay ready). */
  | { type: 'reset' };

export type WorkerOut =
  | { type: 'loaded'; device: string; gpu: boolean; seconds: number; contextSize: number }
  | { type: 'load-failed'; message: string }
  | { type: 'preloaded'; seconds: number; tokens: number }
  | { type: 'text'; id: number; delta: string }
  | { type: 'call'; id: number; callId: number; name: string; params: Record<string, unknown> }
  | { type: 'done'; id: number; stopReason: string }
  | { type: 'failed'; id: number; message: string };
