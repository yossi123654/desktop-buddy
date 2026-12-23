// Long-term memory: short facts about the user, one per line in a text file the
// user can open and edit. The list is sent with every request, so the buddy
// knows them in every conversation. No Electron imports (see tools.ts).
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LocalTool } from './tools';
import { shorten, str } from './tools';

const HEADER = [
  '# What your desktop buddy remembers about you, one fact per line.',
  '# Change or delete lines as you like; it uses the new list from your next message.',
  '# Lines that start with # are notes for you and are not used.',
  '',
  '',
].join('\n');

const MAX_FACT_CHARS = 300;
const MAX_FACTS = 200;
const MAX_PROMPT_CHARS = 8000;

/** Things that look like passwords, keys or card numbers are never written down. */
export function looksSensitive(text: string): boolean {
  return (
    /\bsk-[A-Za-z0-9_-]{16,}/.test(text) ||
    /\b(?:\d[ -]?){13,19}\b/.test(text) ||
    /\b(password|passcode|passwd|pin code|pin|cvv)\s*(is|:|=)/i.test(text) ||
    /סיסמ[הא]\s*(היא|:|=)/.test(text)
  );
}

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();
const stripBullet = (line: string): string => line.replace(/^[-*•]\s*/, '');

export class Memory {
  constructor(private readonly file: string) {}

  private readText(): string {
    try {
      return fs.readFileSync(this.file, 'utf8').replace(/^﻿/, '');
    } catch {
      return '';
    }
  }

  private write(text: string): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, this.file);
  }

  /** The remembered facts, oldest first. */
  facts(): string[] {
    return this.readText()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map(stripBullet)
      .filter(Boolean);
  }

  /** Makes sure the file exists so it can be opened in an editor, and returns its path. */
  ensureFile(): string {
    if (!fs.existsSync(this.file)) this.write(HEADER);
    return this.file;
  }

  remember(fact: string): { ok: boolean; message: string } {
    const clean = normalize(fact);
    if (!clean) return { ok: false, message: 'Nothing to remember.' };
    if (clean.length > MAX_FACT_CHARS) {
      return { ok: false, message: `Keep each fact under ${MAX_FACT_CHARS} characters; split it into several.` };
    }
    if (looksSensitive(clean)) {
      return {
        ok: false,
        message: 'That looks like a password, a key or a card number, so it was not saved. Tell the user you do not keep those.',
      };
    }
    const existing = this.facts();
    if (existing.some((f) => normalize(f).toLowerCase() === clean.toLowerCase())) {
      return { ok: true, message: `Already remembered: ${clean}` };
    }
    if (existing.length >= MAX_FACTS) {
      return {
        ok: false,
        message: `Memory is full (${MAX_FACTS} facts). Ask the user to remove some: right-click the character › What I remember.`,
      };
    }
    let text = this.readText() || HEADER;
    if (!text.endsWith('\n')) text += '\n';
    this.write(`${text}- ${clean}\n`);
    return { ok: true, message: `Remembered: ${clean}` };
  }

  /** Removes every fact that contains `match` (case does not matter) and returns what was removed. */
  forget(match: string): string[] {
    const needle = normalize(match).toLowerCase();
    if (!needle) return [];
    const removed: string[] = [];
    const kept = this.readText()
      .split(/\r?\n/)
      .filter((line) => {
        const t = line.trim();
        if (!t || t.startsWith('#')) return true;
        if (!normalize(t).toLowerCase().includes(needle)) return true;
        removed.push(stripBullet(t));
        return false;
      });
    if (removed.length) this.write(kept.join('\n'));
    return removed;
  }

  /** Removes one fact exactly as facts() lists it (the settings window's remove button). */
  removeFact(fact: string): boolean {
    const target = normalize(fact);
    if (!target) return false;
    let removed = false;
    const kept = this.readText()
      .split(/\r?\n/)
      .filter((line) => {
        const t = line.trim();
        if (removed || !t || t.startsWith('#')) return true;
        if (normalize(stripBullet(t)) !== target) return true;
        removed = true;
        return false;
      });
    if (removed) this.write(kept.join('\n'));
    return removed;
  }

  /** What the model is told on every request. The newest facts win if the list is very long. */
  forPrompt(): string {
    const facts = this.facts();
    if (facts.length === 0) return 'What you remember about the user: nothing yet.';
    const lines: string[] = [];
    let size = 0;
    for (let i = facts.length - 1; i >= 0; i--) {
      size += facts[i].length + 3;
      if (size > MAX_PROMPT_CHARS) break;
      lines.unshift(`- ${facts[i]}`);
    }
    return [
      'What you remember about the user (kept between conversations; they can see and edit this list):',
      ...lines,
    ].join('\n');
  }
}

export function memoryTools(memory: Memory): LocalTool[] {
  const remember: LocalTool = {
    def: {
      name: 'remember',
      description:
        "Keep a short fact about the user for future conversations: their name, the people in their life, preferences, routines, ongoing projects. " +
        'Use it when they ask you to remember something, or when they tell you something that will clearly help later. ' +
        'One fact per call, as a short sentence in their language. Never store passwords, card numbers, keys or codes. ' +
        'The user can see and edit the whole list.',
      input_schema: {
        type: 'object',
        properties: {
          fact: {
            type: 'string',
            description: 'The fact, for example "Prefers short answers." or "Sister: Dana, lives in Haifa."',
          },
        },
        required: ['fact'],
      },
    },
    label: (input) => `Remembering: ${shorten(str(input.fact), 70)}`,
    async run(input) {
      const result = memory.remember(str(input.fact));
      return { content: result.message, isError: !result.ok, note: result.ok ? undefined : 'not saved' };
    },
  };

  const forget: LocalTool = {
    def: {
      name: 'forget',
      description:
        'Remove remembered facts that contain the given text (case does not matter); use a distinctive part of the fact. ' +
        'Use it when the user asks you to forget something, or when a fact is no longer true (then remember the new one).',
      input_schema: {
        type: 'object',
        properties: { text: { type: 'string', description: 'Text that appears in the fact or facts to remove.' } },
        required: ['text'],
      },
    },
    label: (input) => `Forgetting: ${shorten(str(input.text), 70)}`,
    async run(input) {
      const removed = memory.forget(str(input.text));
      if (removed.length === 0) {
        return { content: `No remembered fact contains that text.\n${memory.forPrompt()}`, isError: true, note: 'not found' };
      }
      return {
        content: `Removed ${removed.length} fact${removed.length === 1 ? '' : 's'}:\n${removed.map((f) => `- ${f}`).join('\n')}`,
        note: `${removed.length} removed`,
      };
    },
  };

  return [remember, forget];
}
