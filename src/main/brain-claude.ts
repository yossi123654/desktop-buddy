// Claude, through the Messages API: streams text, runs the local tools in a loop and
// searches the web on Anthropic's side. The conversation is kept in the API's own format.
import Anthropic from '@anthropic-ai/sdk';
import type { Config } from './config';
import { buildSystemPrompt, MAX_STEPS, STOPPED_NOTE, TOO_MANY_STEPS } from './brain';
import type { Engine, Turn } from './brain';

type MessageParam = Anthropic.MessageParam;
type ToolResultBlockParam = Anthropic.ToolResultBlockParam;

const MAX_TOKENS = 4096;
const MAX_HISTORY_MESSAGES = 60;
const KEEP_HISTORY_MESSAGES = 40;

export class ClaudeEngine implements Engine {
  private history: MessageParam[] = [];
  private client: Anthropic | null = null;
  private clientKey = '';

  reset(): void {
    this.history = [];
  }

  missing(cfg: Config): string | null {
    return cfg.apiKey ? null : 'No Claude API key yet. Add one in Settings first.';
  }

  private clientFor(cfg: Config): Anthropic {
    const key = `${cfg.apiKey}|${cfg.baseUrl ?? ''}`;
    if (!this.client || this.clientKey !== key) {
      this.client = new Anthropic({
        apiKey: cfg.apiKey ?? undefined,
        ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}),
      });
      this.clientKey = key;
    }
    return this.client;
  }

  private toolParams(turn: Turn): Anthropic.ToolUnion[] {
    return [
      ...turn.tools.map((t) => t.def),
      // Runs on Anthropic's side; nothing to implement here. The basic version
      // calls search directly and works on every current model.
      { type: 'web_search_20250305', name: 'web_search', max_uses: 5 },
    ];
  }

  /** Screenshots are large. Once a request is over, replace them with a note. */
  private dropOldImages(): void {
    for (const message of this.history) {
      if (message.role !== 'user' || typeof message.content === 'string') continue;
      for (const block of message.content) {
        if (block.type !== 'tool_result' || !Array.isArray(block.content)) continue;
        block.content = block.content.map((part) =>
          part.type === 'image' ? { type: 'text' as const, text: '[screenshot removed to save space]' } : part,
        );
      }
    }
  }

  /** Keep long conversations from growing without limit. */
  private trimHistory(): void {
    if (this.history.length <= MAX_HISTORY_MESSAGES) return;
    const from = this.history.length - KEEP_HISTORY_MESSAGES;
    for (let i = from; i < this.history.length; i++) {
      const m = this.history[i];
      // Only cut at the start of a request the user typed, never between a tool call and its result.
      if (m.role === 'user' && typeof m.content === 'string') {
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
    this.history.push({ role: 'user', content: turn.text });

    try {
      const client = this.clientFor(cfg);
      const tools = this.toolParams(turn);
      // The first block never changes within a session, so it (and the tool list
      // before it) can be cached. The clock goes in a second block after the
      // cache point so it does not spoil that.
      const system: Anthropic.TextBlockParam[] = [
        {
          type: 'text',
          text: buildSystemPrompt(cfg.name, { webSearch: true, screen: true, timeInMessages: false }),
          cache_control: { type: 'ephemeral' },
        },
        {
          type: 'text',
          text: `Current date and time: ${new Date().toString()}\n\n${turn.memory()}\n\n${turn.reminders()}`,
        },
      ];

      let finished = false;
      for (let step = 0; step < MAX_STEPS && !finished; step++) {
        const stream = client.messages.stream(
          { model: cfg.model, max_tokens: MAX_TOKENS, system, tools, messages: this.history },
          { signal },
        );

        stream.on('text', (delta) => turn.say(delta));
        stream.on('citation', (citation) => {
          if (citation.type === 'web_search_result_location') {
            turn.emit({ type: 'source', url: citation.url, title: citation.title || citation.url });
          }
        });
        stream.on('contentBlock', (block) => {
          if (block.type === 'server_tool_use') {
            const query = (block.input as { query?: unknown } | null)?.query;
            turn.thinking();
            turn.emit({
              type: 'tool-start',
              id: block.id,
              label: typeof query === 'string' ? `Searching the web: ${query}` : 'Searching the web',
            });
          } else if (block.type === 'web_search_tool_result') {
            const failed = !Array.isArray(block.content);
            turn.emit({ type: 'tool-end', id: block.tool_use_id, ok: !failed, note: failed ? 'search failed' : undefined });
          }
        });

        const message = await stream.finalMessage();
        // Send the assistant's blocks back exactly as received; search results
        // and thinking blocks must not be altered.
        this.history.push({ role: 'assistant', content: message.content });

        switch (message.stop_reason) {
          case 'pause_turn':
            // A long server-side search paused. Sending the same messages again continues it.
            continue;

          case 'tool_use': {
            turn.thinking();
            const results: ToolResultBlockParam[] = [];
            for (const block of message.content) {
              if (block.type !== 'tool_use') continue;
              const input = (block.input ?? {}) as Record<string, unknown>;
              const outcome = await turn.runTool(block.id, block.name, input);
              if (signal.aborted) throw new Anthropic.APIUserAbortError();
              results.push({
                type: 'tool_result',
                tool_use_id: block.id,
                content: outcome.content,
                ...(outcome.isError ? { is_error: true } : {}),
              });
            }
            // Only tool results in this message: a search the model asked for in the
            // same breath runs on the next request.
            this.history.push({ role: 'user', content: results });
            break;
          }

          case 'max_tokens': {
            // The reply was cut off. A half-written tool call cannot stay in the
            // history, so keep only the words.
            if (message.content.some((b) => b.type === 'tool_use' || b.type === 'server_tool_use')) {
              const words = message.content
                .map((b) => (b.type === 'text' ? b.text : ''))
                .join('')
                .trim();
              this.history[this.history.length - 1] = { role: 'assistant', content: words || '(cut off)' };
            }
            turn.paragraph('(I ran out of room for this reply. Ask me to continue.)');
            finished = true;
            break;
          }

          case 'refusal':
            if (!turn.said()) turn.say("I can't help with that one.");
            finished = true;
            break;

          default:
            finished = true;
        }
      }

      if (!finished) {
        turn.paragraph(TOO_MANY_STEPS);
        if (this.history[this.history.length - 1]?.role === 'user') {
          this.history.push({ role: 'assistant', content: TOO_MANY_STEPS });
        }
      }
    } catch (err) {
      // Put the conversation back in a state the API will accept next time.
      this.history.length = checkpoint;
      if (signal.aborted) {
        const said = turn.said().trim();
        this.history.push({ role: 'user', content: turn.text });
        this.history.push({ role: 'assistant', content: `${said ? `${said}\n\n` : ''}${STOPPED_NOTE}` });
      }
      throw err;
    }
  }

  explain(err: unknown, cfg: Config): string {
    if (err instanceof Anthropic.AuthenticationError) {
      return 'The Claude API key was not accepted. Paste it again in Settings (right-click me › Settings), then try again.';
    }
    if (err instanceof Anthropic.PermissionDeniedError) {
      return 'This API key is not allowed to do that. Check the key and its workspace in the Claude Console.';
    }
    if (err instanceof Anthropic.NotFoundError) {
      return `The model "${cfg.model}" was not found. Choose another one in Settings (right-click me › Settings).`;
    }
    if (err instanceof Anthropic.RateLimitError) {
      return 'Too many requests right now. Wait a moment and try again.';
    }
    if (err instanceof Anthropic.APIConnectionError) {
      return 'I could not reach the Claude API. Check the internet connection and try again.';
    }
    if (err instanceof Anthropic.APIError) {
      if (err.status === 529 || (typeof err.status === 'number' && err.status >= 500)) {
        return 'The Claude API is busy or having trouble right now. Try again in a moment.';
      }
      const body = err.error as { error?: { message?: string } } | undefined;
      const detail = body?.error?.message || err.message;
      return `The Claude API refused the request: ${detail}`;
    }
    return `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
  }
}
