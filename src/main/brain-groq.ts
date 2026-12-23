// Groq, through its OpenAI-compatible Chat Completions API: a free account runs large open
// models (gpt-oss) fast. It streams text and calls the local tools in a loop. There is no web
// search and no pictures here. The free plan limits tokens per minute, so a request it turns
// away for that is retried after the wait Groq asks for, with a note in the bubble.
import OpenAI from 'openai';
import type { Config } from './config';
import { buildSystemPrompt, CUT_OFF_NOTE, MAX_STEPS, STOPPED_NOTE, TOO_MANY_STEPS, toolText, withTime } from './brain';
import type { Engine, Turn } from './brain';

type Message = OpenAI.Chat.ChatCompletionMessageParam;

const MAX_OUTPUT_TOKENS = 4096;
const MAX_HISTORY_MESSAGES = 60;
const KEEP_HISTORY_MESSAGES = 40;
/** Tool results are cut to this size: the free plan allows about 8,000 tokens a minute. */
const MAX_TOOL_CHARS = 8000;
/** Waits for the free plan's per-minute limit; longer ones (the daily limit) are reported instead. */
const MAX_WAIT_SECONDS = 70;
const MAX_WAITS = 3;
/** Tools whose results the model cannot use: it cannot see pictures. */
const LEFT_OUT = new Set(['look_at_screen']);

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new OpenAI.APIUserAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new OpenAI.APIUserAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Seconds Groq asks to wait before trying again, if it said. */
function retryAfter(err: InstanceType<typeof OpenAI.APIError>): number | null {
  const header = err.headers?.get('retry-after');
  const seconds = header ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const match = /try again in (?:(\d+)m)?([\d.]+)s/i.exec(err.message);
  if (match) return Number(match[1] ?? 0) * 60 + Number(match[2]);
  return null;
}

interface PendingCall {
  id: string;
  name: string;
  args: string;
}

export class GroqEngine implements Engine {
  private history: Message[] = [];
  private client: OpenAI | null = null;
  private clientKey = '';

  reset(): void {
    this.history = [];
  }

  missing(cfg: Config): string | null {
    return cfg.groqKey ? null : 'No Groq key yet. Make a free one and add it in Settings first.';
  }

  private clientFor(cfg: Config): OpenAI {
    const key = `${cfg.groqKey ?? ''}|${cfg.groqBaseUrl}`;
    if (!this.client || this.clientKey !== key) {
      // Retries are done here, so the bubble can say why it is waiting.
      this.client = new OpenAI({ apiKey: cfg.groqKey ?? '', baseURL: cfg.groqBaseUrl, maxRetries: 0 });
      this.clientKey = key;
    }
    return this.client;
  }

  /** Keep long conversations from growing without limit. */
  private trimHistory(): void {
    if (this.history.length <= MAX_HISTORY_MESSAGES) return;
    for (let i = this.history.length - KEEP_HISTORY_MESSAGES; i < this.history.length; i++) {
      // Only cut at the start of a request the user typed, never between a tool call and its result.
      if (this.history[i].role === 'user') {
        this.history = this.history.slice(i);
        return;
      }
    }
  }

  /** Opens the stream, waiting out the free plan's per-minute limit when Groq asks to. */
  private async open(
    turn: Turn,
    body: OpenAI.Chat.ChatCompletionCreateParamsStreaming,
  ): Promise<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>> {
    const client = this.clientFor(turn.cfg);
    for (let attempt = 0; ; attempt++) {
      try {
        return await client.chat.completions.create(body, { signal: turn.signal });
      } catch (err) {
        if (!(err instanceof OpenAI.RateLimitError) || attempt >= MAX_WAITS) throw err;
        const wait = retryAfter(err);
        if (wait === null || wait > MAX_WAIT_SECONDS) throw err;
        const seconds = Math.max(1, Math.ceil(wait));
        turn.status(`Groq's free plan asks me to wait ${seconds} s…`);
        await sleep(seconds * 1000, turn.signal);
        turn.status(null);
      }
    }
  }

  async run(turn: Turn): Promise<void> {
    const { cfg, signal } = turn;
    this.trimHistory();
    const checkpoint = this.history.length;
    const userMessage: Message = { role: 'user', content: withTime(turn.text) };
    this.history.push(userMessage);

    try {
      const tools: OpenAI.Chat.ChatCompletionTool[] = turn.tools
        .filter((t) => !LEFT_OUT.has(t.def.name))
        .map((t) => ({
          type: 'function',
          function: {
            name: t.def.name,
            description: t.def.description,
            parameters: t.def.input_schema as unknown as Record<string, unknown>,
          },
        }));
      const system: Message = {
        role: 'system',
        content: [
          buildSystemPrompt(cfg.name, { webSearch: false, screen: false, timeInMessages: true }),
          turn.memory(),
          turn.reminders(),
        ].join('\n\n'),
      };

      let finished = false;
      for (let step = 0; step < MAX_STEPS && !finished; step++) {
        const body = {
          model: cfg.groqModel,
          messages: [system, ...this.history],
          tools,
          stream: true,
          max_completion_tokens: MAX_OUTPUT_TOKENS,
          // gpt-oss reasons before it answers; a little is enough for a desktop helper.
          reasoning_effort: 'low',
          // Groq only: leave the reasoning out of the stream.
          include_reasoning: false,
        } as OpenAI.Chat.ChatCompletionCreateParamsStreaming;
        const stream = await this.open(turn, body);

        let text = '';
        let finish: string | null = null;
        const calls: PendingCall[] = [];
        for await (const chunk of stream) {
          const choice = chunk.choices[0];
          if (!choice) continue;
          const delta = choice.delta;
          if (delta?.content) {
            text += delta.content;
            turn.say(delta.content);
          }
          for (const call of delta?.tool_calls ?? []) {
            const slot = (calls[call.index] ??= { id: '', name: '', args: '' });
            if (call.id) slot.id = call.id;
            if (call.function?.name) slot.name += call.function.name;
            if (call.function?.arguments) slot.args += call.function.arguments;
          }
          if (choice.finish_reason) finish = choice.finish_reason;
        }
        // The SDK ends a stream quietly when it is stopped, rather than throwing.
        if (signal.aborted) throw new OpenAI.APIUserAbortError();

        const toolCalls = calls.filter((c) => c && c.name);
        if (finish === 'length') {
          // Cut off. A half-written tool call cannot stay in the conversation, so keep the words.
          this.history.push({ role: 'assistant', content: text || '(cut off)' });
          turn.paragraph(CUT_OFF_NOTE);
          finished = true;
          break;
        }
        if (toolCalls.length === 0) {
          this.history.push({ role: 'assistant', content: text });
          if (finish === 'content_filter' && !turn.said()) turn.say("I can't help with that one.");
          finished = true;
          break;
        }

        this.history.push({
          role: 'assistant',
          content: text || null,
          tool_calls: toolCalls.map((c, i) => ({
            id: c.id || `call_${step}_${i}`,
            type: 'function' as const,
            function: { name: c.name, arguments: c.args || '{}' },
          })),
        });
        turn.thinking();
        for (const [i, call] of toolCalls.entries()) {
          const id = call.id || `call_${step}_${i}`;
          let input: Record<string, unknown> | null = null;
          try {
            const parsed: unknown = JSON.parse(call.args || '{}');
            input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
          } catch {
            input = null;
          }
          const content = input
            ? toolText((await turn.runTool(id, call.name, input)).content, MAX_TOOL_CHARS)
            : 'The arguments were not valid JSON. Try again.';
          if (signal.aborted) throw new OpenAI.APIUserAbortError();
          this.history.push({ role: 'tool', tool_call_id: id, content });
        }
      }

      if (!finished) {
        turn.paragraph(TOO_MANY_STEPS);
        this.history.push({ role: 'assistant', content: TOO_MANY_STEPS });
      }
    } catch (err) {
      // Put the conversation back in a state the API will accept next time.
      this.history.length = checkpoint;
      if (signal.aborted) {
        const said = turn.said().trim();
        this.history.push(userMessage, { role: 'assistant', content: `${said ? `${said}\n\n` : ''}${STOPPED_NOTE}` });
      }
      throw err;
    }
  }

  explain(err: unknown, cfg: Config): string {
    if (err instanceof OpenAI.AuthenticationError) {
      return 'The Groq key was not accepted. Paste it again in Settings (right-click me › Settings), then try again.';
    }
    if (err instanceof OpenAI.PermissionDeniedError) {
      return 'This Groq key is not allowed to do that. Check it on console.groq.com.';
    }
    if (err instanceof OpenAI.NotFoundError) {
      return `Groq does not offer the model "${cfg.groqModel}" any more. Choose another one in Settings (right-click me › Settings).`;
    }
    if (err instanceof OpenAI.RateLimitError) {
      const wait = retryAfter(err);
      if (wait !== null && wait > MAX_WAIT_SECONDS) {
        const minutes = Math.ceil(wait / 60);
        return `Groq's free plan has used up its allowance for now. Try again in about ${minutes < 90 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`}, or choose another brain in Settings.`;
      }
      return "Groq's free plan is busy for this key. Wait a minute and try again.";
    }
    if (err instanceof OpenAI.APIError && err.status === 413) {
      return "That was too much text for Groq's free plan in one go. Start a new chat, or ask about less at once.";
    }
    if (err instanceof OpenAI.APIConnectionError) {
      return 'I could not reach Groq. Check the internet connection and try again.';
    }
    if (err instanceof OpenAI.APIError) {
      if (typeof err.status === 'number' && err.status >= 500) {
        return 'Groq is busy or having trouble right now. Try again in a moment.';
      }
      return `Groq refused the request: ${err.message}`;
    }
    return `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
  }
}
