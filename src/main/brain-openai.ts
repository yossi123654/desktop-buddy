// GPT, through OpenAI's Responses API: streams text, runs the local tools in a loop and
// searches the web on OpenAI's side. Nothing is kept on OpenAI's side (store: false), so the
// whole conversation, the model's own items included, is sent back each time, unaltered.
import OpenAI from 'openai';
import type { Config } from './config';
import { buildSystemPrompt, CUT_OFF_NOTE, MAX_STEPS, STOPPED_NOTE, TOO_MANY_STEPS, withTime } from './brain';
import type { Engine, Turn } from './brain';
import type { ToolOutcome } from './tools';

type InputItem = OpenAI.Responses.ResponseInputItem;
type OutputParts = OpenAI.Responses.ResponseFunctionCallOutputItemList;

const MAX_OUTPUT_TOKENS = 4096;
const MAX_HISTORY_ITEMS = 120;
const KEEP_HISTORY_ITEMS = 80;

const isUserText = (item: InputItem): boolean =>
  'role' in item && item.role === 'user' && typeof (item as { content?: unknown }).content === 'string';

/** A tool's result in the Responses API's shape: plain text, or text and pictures. */
function toOutput(outcome: ToolOutcome): string | OutputParts {
  const content = outcome.content;
  if (typeof content === 'string') return content;
  const parts: OutputParts = [];
  for (const part of content ?? []) {
    if (part.type === 'text') {
      parts.push({ type: 'input_text', text: part.text });
    } else if (part.type === 'image' && part.source.type === 'base64') {
      parts.push({ type: 'input_image', image_url: `data:${part.source.media_type};base64,${part.source.data}`, detail: 'auto' });
    }
  }
  return parts;
}

export class OpenAIEngine implements Engine {
  private history: InputItem[] = [];
  private client: OpenAI | null = null;
  private clientKey = '';

  reset(): void {
    this.history = [];
  }

  missing(cfg: Config): string | null {
    return cfg.openaiKey ? null : 'No OpenAI API key yet. Add one in Settings first.';
  }

  private clientFor(cfg: Config): OpenAI {
    const key = `${cfg.openaiKey ?? ''}|${cfg.openaiBaseUrl ?? ''}`;
    if (!this.client || this.clientKey !== key) {
      this.client = new OpenAI({ apiKey: cfg.openaiKey ?? '', ...(cfg.openaiBaseUrl ? { baseURL: cfg.openaiBaseUrl } : {}) });
      this.clientKey = key;
    }
    return this.client;
  }

  private tools(turn: Turn): OpenAI.Responses.Tool[] {
    let timezone: string | undefined;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      timezone = undefined;
    }
    // Runs on OpenAI's side. The time zone helps it guess the country for local news.
    const search: OpenAI.Responses.WebSearchTool = { type: 'web_search' };
    if (timezone) search.user_location = { type: 'approximate', timezone };
    return [
      ...turn.tools.map(
        (t): OpenAI.Responses.FunctionTool => ({
          type: 'function',
          name: t.def.name,
          description: t.def.description ?? null,
          parameters: t.def.input_schema as unknown as Record<string, unknown>,
          strict: false,
        }),
      ),
      search,
    ];
  }

  /** Screenshots are large. Once a request is over, replace them with a note. */
  private dropOldImages(): void {
    for (const item of this.history) {
      if (!('type' in item) || item.type !== 'function_call_output' || typeof item.output === 'string') continue;
      item.output = item.output.map((part) =>
        part.type === 'input_image' ? { type: 'input_text' as const, text: '[screenshot removed to save space]' } : part,
      );
    }
  }

  /** Keep long conversations from growing without limit. */
  private trimHistory(): void {
    if (this.history.length <= MAX_HISTORY_ITEMS) return;
    for (let i = this.history.length - KEEP_HISTORY_ITEMS; i < this.history.length; i++) {
      // Only cut at the start of a request the user typed, never between a tool call and its result.
      if (isUserText(this.history[i])) {
        this.history = this.history.slice(i);
        return;
      }
    }
  }

  async run(turn: Turn): Promise<void> {
    const { cfg, signal } = turn;
    this.dropOldImages();
    this.trimHistory();
    const checkpoint = this.history.length;
    const userItem: InputItem = { role: 'user', content: withTime(turn.text) };
    this.history.push(userItem);

    try {
      const client = this.clientFor(cfg);
      const tools = this.tools(turn);
      const instructions = [
        buildSystemPrompt(cfg.name, { webSearch: true, screen: true, timeInMessages: true }),
        turn.memory(),
        turn.reminders(),
      ].join('\n\n');

      let finished = false;
      for (let step = 0; step < MAX_STEPS && !finished; step++) {
        const stream = await client.responses.create(
          {
            model: cfg.openaiModel,
            instructions,
            input: this.history,
            tools,
            // Nothing is kept on OpenAI's side, so its reasoning comes back sealed, to be sent back with the history.
            store: false,
            include: ['reasoning.encrypted_content'],
            stream: true,
            max_output_tokens: MAX_OUTPUT_TOKENS,
            reasoning: { effort: 'low' },
          },
          { signal },
        );

        let response: OpenAI.Responses.Response | null = null;
        for await (const event of stream) {
          switch (event.type) {
            case 'response.output_text.delta':
            case 'response.refusal.delta':
              turn.say(event.delta);
              break;
            case 'response.output_text.annotation.added':
              if (event.annotation?.type === 'url_citation') {
                turn.emit({ type: 'source', url: event.annotation.url, title: event.annotation.title || event.annotation.url });
              }
              break;
            case 'response.output_item.added':
              if (event.item.type === 'web_search_call') {
                turn.thinking();
                turn.emit({ type: 'tool-start', id: event.item.id, label: 'Searching the web' });
              }
              break;
            case 'response.output_item.done':
              if (event.item.type === 'web_search_call') {
                const action = event.item.action;
                const query = action?.type === 'search' ? (action.query ?? action.queries?.[0]) : undefined;
                turn.emit({
                  type: 'tool-end',
                  id: event.item.id,
                  ok: event.item.status === 'completed',
                  note: event.item.status === 'failed' ? 'search failed' : query,
                });
              }
              break;
            case 'response.completed':
            case 'response.incomplete':
            case 'response.failed':
              response = event.response;
              break;
            case 'error':
              throw new Error(event.message);
          }
        }
        // The SDK ends a stream quietly when it is stopped, rather than throwing.
        if (signal.aborted) throw new OpenAI.APIUserAbortError();
        if (!response) throw new Error('The answer stopped before it was finished.');
        if (response.status === 'failed') throw new Error(response.error?.message || 'The request failed.');

        const output = response.output as unknown as InputItem[];
        const calls = response.output.filter(
          (item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === 'function_call',
        );

        if (response.status === 'incomplete') {
          // Cut off. A tool call without its result cannot stay in the conversation, so keep the rest.
          this.history.push(...output.filter((item) => !('type' in item) || item.type !== 'function_call'));
          if (response.incomplete_details?.reason === 'content_filter') {
            if (!turn.said()) turn.say("I can't help with that one.");
          } else {
            turn.paragraph(CUT_OFF_NOTE);
          }
          finished = true;
          break;
        }

        // Send the model's items back exactly as received (its reasoning included).
        this.history.push(...output);
        if (calls.length === 0) {
          finished = true;
          break;
        }

        turn.thinking();
        for (const call of calls) {
          let input: Record<string, unknown> | null = null;
          try {
            const parsed: unknown = JSON.parse(call.arguments || '{}');
            input = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
          } catch {
            input = null;
          }
          const outcome: ToolOutcome = input
            ? await turn.runTool(call.call_id, call.name, input)
            : { content: 'The arguments were not valid JSON. Try again.', isError: true };
          if (signal.aborted) throw new OpenAI.APIUserAbortError();
          this.history.push({ type: 'function_call_output', call_id: call.call_id, output: toOutput(outcome) });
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
        this.history.push(userItem, { role: 'assistant', content: `${said ? `${said}\n\n` : ''}${STOPPED_NOTE}` });
      }
      throw err;
    }
  }

  explain(err: unknown, cfg: Config): string {
    if (err instanceof OpenAI.AuthenticationError) {
      return 'The OpenAI API key was not accepted. Paste it again in Settings (right-click me › Settings), then try again.';
    }
    if (err instanceof OpenAI.PermissionDeniedError) {
      return 'This OpenAI key is not allowed to do that. Check the key and its project on platform.openai.com.';
    }
    if (err instanceof OpenAI.NotFoundError) {
      return `The model "${cfg.openaiModel}" is not available to this key. Choose another one in Settings (right-click me › Settings).`;
    }
    if (err instanceof OpenAI.RateLimitError) {
      const code = `${err.code ?? ''} ${(err.error as { type?: string } | undefined)?.type ?? ''}`;
      if (/insufficient_quota|credit_balance/.test(code)) {
        return 'This OpenAI account has no credit left. Add some on platform.openai.com, or choose another brain in Settings.';
      }
      return 'Too many requests right now. Wait a moment and try again.';
    }
    if (err instanceof OpenAI.APIConnectionError) {
      return 'I could not reach OpenAI. Check the internet connection and try again.';
    }
    if (err instanceof OpenAI.APIError) {
      if (typeof err.status === 'number' && err.status >= 500) {
        return 'OpenAI is busy or having trouble right now. Try again in a moment.';
      }
      return `OpenAI refused the request: ${err.message}`;
    }
    return `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
  }
}
