// Reminders and timers. They are kept in a small JSON file so they survive a
// restart, checked against the clock at least every 30 seconds, and handed to
// the main process when they come due. No Electron imports (see tools.ts).
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LocalTool } from './tools';
import { shorten, str } from './tools';

export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly';

export interface Reminder {
  id: string;
  /** When it is due, in milliseconds since 1970. */
  at: number;
  text: string;
  repeat: Repeat;
}

/** A reminder that has just been shown to the user. */
export interface Delivered extends Reminder {
  shownAt: number;
  /** It came due while the app was not running (or the computer was asleep). */
  late: boolean;
}

const MAX_TEXT = 300;
const MAX_REMINDERS = 100;
const CHECK_EVERY_MS = 30_000;
const RECENT_MS = 2 * 60 * 60 * 1000;
const LATE_AFTER_MS = 2 * 60 * 1000;
const DAY_MS = 86_400_000;
const REPEATS: Repeat[] = ['none', 'daily', 'weekdays', 'weekly'];
const REPEAT_WORDS: Record<Repeat, string> = {
  none: 'once',
  daily: 'every day',
  weekdays: 'every weekday',
  weekly: 'every week',
};
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------- time helpers ----------

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The clock time in the user's own format, e.g. "16:30" or "4:30 PM". */
export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** "today 16:30", "tomorrow 9:00", "Mon 15 Dec 10:00". */
export function formatWhen(ms: number, now = Date.now()): string {
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY_MS);
  const time = formatTime(ms);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  const d = new Date(ms);
  return `${DAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${time}`;
}

/** "25 minutes", "2 hours 5 minutes", "3 days". */
export function inWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes % 60;
    return `${hours} hour${hours === 1 ? '' : 's'}${rest ? ` ${rest} minute${rest === 1 ? '' : 's'}` : ''}`;
  }
  const days = Math.round(hours / 24);
  return `${days} days`;
}

const isWeekend = (d: Date): boolean => d.getDay() === 0 || d.getDay() === 6;

/** The next time a repeating reminder comes up after `after`, or null if it does not repeat. */
export function nextOccurrence(r: Pick<Reminder, 'at' | 'repeat'>, after: number): number | null {
  if (r.repeat === 'none') return null;
  // Step in calendar days, not in 24-hour blocks, so the clock time stays put across daylight saving.
  const d = new Date(r.at);
  for (let i = 0; i < 800; i++) {
    d.setDate(d.getDate() + (r.repeat === 'weekly' ? 7 : 1));
    if (r.repeat === 'weekdays' && isWeekend(d)) continue;
    if (d.getTime() > after) return d.getTime();
  }
  return null;
}

/**
 * Works out when a reminder is due: minutes from now, or a local clock time
 * ("2026-12-14 16:30", or "16:30" for the next time that time comes).
 * Returns milliseconds since 1970, or an error message for the model.
 */
export function parseWhen(at: unknown, minutes: unknown, now = Date.now()): number | string {
  if (minutes !== undefined && minutes !== null && minutes !== '') {
    const n = Number(minutes);
    if (!Number.isFinite(n) || n <= 0) return 'minutes_from_now must be a number above 0.';
    return now + Math.round(n * 60_000);
  }
  const text = typeof at === 'string' ? at.trim() : '';
  if (!text) return 'Give either minutes_from_now or at.';

  const clockOk = (h: number, m: number): boolean => h >= 0 && h < 24 && m >= 0 && m < 60;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (m) {
    const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +m[4], +m[5]];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || !clockOk(h, mi)) return `"${text}" is not a real date and time.`;
    return new Date(y, mo - 1, d, h, mi, m[6] ? +m[6] : 0).getTime();
  }
  m = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (m) {
    const [h, mi] = [+m[1], +m[2]];
    if (!clockOk(h, mi)) return `"${text}" is not a real time.`;
    const d = new Date(now);
    d.setHours(h, mi, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  // Anything else with an explicit time zone, e.g. an ISO time ending in Z.
  const parsed = Date.parse(text);
  if (!Number.isNaN(parsed) && /(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return parsed;
  return `"${text}" is not a time I understand. Use "YYYY-MM-DD HH:MM" in the user's local time, or minutes_from_now.`;
}

function isReminder(value: unknown): value is Reminder {
  const r = value as Reminder;
  return (
    Boolean(r) &&
    typeof r.id === 'string' &&
    typeof r.at === 'number' &&
    Number.isFinite(r.at) &&
    typeof r.text === 'string' &&
    REPEATS.includes(r.repeat)
  );
}

// ---------- the store ----------

export class Reminders {
  private items: Reminder[] = [];
  private recent: Delivered[] = [];
  private timer: NodeJS.Timeout | null = null;
  private started = false;

  /** onDue is called once for each reminder as it comes due. */
  constructor(
    private readonly file: string,
    private readonly onDue: (reminder: Delivered) => void,
  ) {
    this.load();
  }

  private load(): void {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.items = Array.isArray(raw) ? raw.filter(isReminder) : [];
    } catch {
      this.items = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(this.items, null, 2));
      fs.renameSync(temp, this.file);
    } catch {
      // Kept in memory only; it is still shown if the app keeps running.
    }
  }

  private newId(): string {
    for (;;) {
      const id = `r${Math.random().toString(36).slice(2, 6)}`;
      if (!this.items.some((r) => r.id === id) && !this.recent.some((r) => r.id === id)) return id;
    }
  }

  get count(): number {
    return this.items.length;
  }

  /** The reminders still to come, soonest first. */
  upcoming(): Reminder[] {
    return [...this.items].sort((a, b) => a.at - b.at);
  }

  add(at: number, text: string, repeat: Repeat = 'none'): Reminder {
    let when = at;
    if (repeat === 'weekdays' && isWeekend(new Date(when))) {
      when = nextOccurrence({ at: when, repeat }, when) ?? when;
    }
    const reminder: Reminder = { id: this.newId(), at: when, text: text.trim().slice(0, MAX_TEXT), repeat };
    this.items.push(reminder);
    this.save();
    this.arm();
    return reminder;
  }

  cancel(id: string): Reminder | null {
    const found = this.items.find((r) => r.id === id) ?? null;
    if (found) {
      this.items = this.items.filter((r) => r !== found);
      this.save();
      this.arm();
    }
    return found;
  }

  /** Shows a reminder that was just shown again in a few minutes. */
  snooze(id: string, minutes: number): Reminder | null {
    const shown = this.recent.find((r) => r.id === id);
    if (!shown) return null;
    this.recent = this.recent.filter((r) => r !== shown);
    return this.add(Date.now() + minutes * 60_000, shown.text);
  }

  /** The user pressed Done on a reminder that was shown. */
  dismiss(id: string): void {
    this.recent = this.recent.filter((r) => r.id !== id);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.check();
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Waits for the next reminder, but never longer than CHECK_EVERY_MS: timers
   * can drift while the computer sleeps, and the wall clock is what counts.
   */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.started || this.items.length === 0) return;
    const next = Math.min(...this.items.map((r) => r.at));
    const wait = Math.max(0, Math.min(CHECK_EVERY_MS, next - Date.now()));
    this.timer = setTimeout(() => this.check(), wait);
  }

  private check(): void {
    const now = Date.now();
    const due = this.items.filter((r) => r.at <= now + 250).sort((a, b) => a.at - b.at);
    if (due.length > 0) {
      const delivered: Delivered[] = [];
      for (const r of due) {
        this.items = this.items.filter((x) => x !== r);
        // A repeating reminder that was missed several times is shown once, then set for its next time.
        const next = nextOccurrence(r, now);
        if (next !== null) this.items.push({ ...r, at: next });
        delivered.push({ ...r, shownAt: now, late: now - r.at > LATE_AFTER_MS });
      }
      this.recent = [
        ...this.recent.filter((x) => now - x.shownAt < RECENT_MS && !delivered.some((d) => d.id === x.id)),
        ...delivered,
      ];
      this.save();
      for (const d of delivered) {
        try {
          this.onDue(d);
        } catch {
          // Showing one reminder failed; the others still go out.
        }
      }
    }
    this.arm();
  }

  /** What the model is told about reminders on every request. */
  forPrompt(now = Date.now()): string {
    const lines: string[] = [];
    const list = this.upcoming();
    lines.push(list.length ? 'Reminders that are set (id, when, text):' : 'No reminders are set.');
    for (const r of list) {
      const repeat = r.repeat === 'none' ? '' : `, repeats ${REPEAT_WORDS[r.repeat]}`;
      lines.push(`- ${r.id}: ${formatWhen(r.at, now)}${repeat} — ${r.text}`);
    }
    const recent = this.recent.filter((r) => now - r.shownAt < RECENT_MS);
    if (recent.length) {
      lines.push('Reminders you showed the user in the last two hours (to snooze one, set a new reminder):');
      for (const r of recent) lines.push(`- shown at ${formatTime(r.shownAt)}: ${r.text}`);
    }
    return lines.join('\n');
  }
}

// ---------- the tools ----------

export function reminderTools(store: Reminders): LocalTool[] {
  const setReminder: LocalTool = {
    def: {
      name: 'set_reminder',
      description:
        'Set a reminder or a timer for the user. When it comes due you hop, your speech bubble opens with the text and a chime, ' +
        'and it is read aloud if the voice is on. Reminders are kept if the app or the computer restarts; one that came due while ' +
        'the app was closed is shown when it starts. Use minutes_from_now for "in 20 minutes" and for timers, and at for a clock time. ' +
        "Times are the user's local time; see the current date and time. Confirm the day and time in your reply.",
      input_schema: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description:
              'What to remind the user of: short, in their language, as it should appear (e.g. "Call the bank" or "Tea is ready").',
          },
          minutes_from_now: { type: 'number', description: 'How many minutes from now.' },
          at: {
            type: 'string',
            description: 'Local date and time as "YYYY-MM-DD HH:MM" (24-hour clock), or "HH:MM" for the next time that clock time comes.',
          },
          repeat: {
            type: 'string',
            enum: REPEATS,
            description: 'Repeat it every day, every weekday (Monday to Friday) or every week. Default: none.',
          },
        },
        required: ['text'],
      },
    },
    label: (input) => `Setting a reminder: ${shorten(str(input.text), 60)}`,
    async run(input) {
      const text = str(input.text).trim();
      if (!text) return { content: 'The reminder needs a text.', isError: true };
      if (store.count >= MAX_REMINDERS) {
        return { content: `There are already ${MAX_REMINDERS} reminders. Cancel some first.`, isError: true, note: 'too many' };
      }
      const now = Date.now();
      const at = parseWhen(input.at, input.minutes_from_now, now);
      if (typeof at === 'string') return { content: at, isError: true, note: 'unclear time' };
      if (at < now - 60_000) {
        return {
          content: `That time (${formatWhen(at, now)}) has already passed; it is now ${formatWhen(now, now)}. Ask the user what they meant.`,
          isError: true,
          note: 'time has passed',
        };
      }
      if (at > now + 400 * DAY_MS) return { content: 'That is more than a year away. Choose a nearer time.', isError: true };
      const repeat = REPEATS.includes(input.repeat as Repeat) ? (input.repeat as Repeat) : 'none';
      const r = store.add(Math.max(at, now + 1000), text, repeat);
      const repeats = repeat === 'none' ? '' : `, then ${REPEAT_WORDS[repeat]}`;
      return {
        content: `Reminder ${r.id} set for ${formatWhen(r.at, now)} (in ${inWords(r.at - now)})${repeats}: "${r.text}".`,
        note: formatWhen(r.at, now),
      };
    },
  };

  const listReminders: LocalTool = {
    def: {
      name: 'list_reminders',
      description: 'List the reminders that are set, with their ids. (They are also listed in your instructions.)',
      input_schema: { type: 'object', properties: {} },
    },
    label: () => 'Checking the reminders',
    async run() {
      return { content: store.forPrompt(), note: `${store.count} set` };
    },
  };

  const cancelReminder: LocalTool = {
    def: {
      name: 'cancel_reminder',
      description: 'Cancel a reminder by its id (from the list of reminders). Cancelling a repeating reminder stops all of its repeats.',
      input_schema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The reminder id, e.g. "r4k2a".' } },
        required: ['id'],
      },
    },
    label: () => 'Cancelling a reminder',
    async run(input) {
      const found = store.cancel(str(input.id).trim());
      if (!found) {
        return { content: `There is no reminder with that id.\n${store.forPrompt()}`, isError: true, note: 'not found' };
      }
      return { content: `Cancelled the reminder for ${formatWhen(found.at)}: "${found.text}".`, note: shorten(found.text, 40) };
    },
  };

  return [setReminder, listReminders, cancelReminder];
}
