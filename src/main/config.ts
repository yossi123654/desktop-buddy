// Settings come from the .env file in the project folder (and fall back to
// real environment variables). The file is re-read whenever settings are needed,
// so editing it does not require a rebuild; the settings window changes it with
// saveSettings. The installed app cannot write to its own folder, so it keeps
// .env in its data folder instead (useSettingsFolder).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { LITE } from './edition';

export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const ENV_EXAMPLE_PATH = path.join(PROJECT_ROOT, '.env.example');
let envPath = path.join(PROJECT_ROOT, '.env');

/** The installed app keeps its settings file here instead of next to the code. */
export function useSettingsFolder(dir: string): void {
  envPath = path.join(dir, '.env');
}

/** Where the settings file is. */
export function settingsPath(): string {
  return envPath;
}

/**
 * What does the thinking: a free model that runs on this computer, Groq (a free account),
 * Claude or GPT (each with the user's own paid key).
 */
export type Brain = 'local' | 'groq' | 'claude' | 'openai';
/** The brains this build has. */
export const BRAINS: readonly Brain[] = LITE ? ['groq', 'claude', 'openai'] : ['local', 'groq', 'claude', 'openai'];

/** Groq's OpenAI-compatible API. */
export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

export interface Config {
  brain: Brain;
  /** The Claude API key. */
  apiKey: string | null;
  /** Optional override, e.g. for a proxy. Empty = the normal Claude API. */
  baseUrl: string | null;
  /** The Claude model. */
  model: string;
  openaiKey: string | null;
  /** Optional override, e.g. for a proxy. Empty = the normal OpenAI API. */
  openaiBaseUrl: string | null;
  openaiModel: string;
  groqKey: string | null;
  /** Groq's API, or an override, e.g. for a proxy. */
  groqBaseUrl: string;
  groqModel: string;
  /** Which built-in model, by its id in local-model.ts. */
  localModel: string;
  name: string;
  hotkey: string;
  /** Opens the bubble with the copied text, ready to translate, fix, summarize or answer. */
  clipHotkey: string;
  /** The language "Translate" turns English into. null = the first non-English Windows language. */
  translateTo: string | null;
  /** How the character moves at start: on (wander), left, right, or off (stand still). */
  walk: 'wander' | 'left' | 'right' | 'still';
  sttModel: string;
  /** Whisper language name such as "hebrew" or "english". null = auto-detect. */
  sttLanguage: string | null;
  /** Kokoro voice for English replies, e.g. "af_heart"; "windows" = the built-in Windows voices. */
  voice: string;
}

function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^﻿/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/** First run: create .env from the example so there is a file to edit. */
export function ensureEnvFile(): void {
  if (fs.existsSync(envPath)) return;
  try {
    fs.mkdirSync(path.dirname(envPath), { recursive: true });
    // Read and write rather than copy: the example may be inside the installed app's archive.
    fs.writeFileSync(envPath, fs.readFileSync(ENV_EXAMPLE_PATH));
  } catch {
    // No example file either; the app still runs and explains what is missing.
  }
}

function lastIndexWhere(lines: string[], test: (line: string) => boolean): number {
  for (let i = lines.length - 1; i >= 0; i--) if (test(lines[i])) return i;
  return -1;
}

/**
 * Writes settings into the settings file (the settings window uses this) and keeps the rest
 * of the file as it was: comments, other settings, line endings. A setting that is already
 * there is changed in place; one that is only in a comment ("#BUDDY_VOICE=…") is uncommented
 * there; any other is added at the end. An empty value clears it, so its default applies.
 */
export function saveSettings(changes: Record<string, string>): void {
  ensureEnvFile();
  let text = '';
  try {
    text = fs.readFileSync(envPath, 'utf8');
  } catch {
    // No file and no example to copy: start an empty one.
  }
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.slice(bom.length).split(/\r?\n/);

  for (const [key, raw] of Object.entries(changes)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`Not a setting name: ${key}`);
    const value = raw.trim();
    if (/[\r\n]/.test(value)) throw new Error('A setting has to fit on one line.');
    const line = `${key}=${value}`;
    // The last line wins when a setting appears twice, so that is the one to change.
    const set = lastIndexWhere(lines, (l) => new RegExp(`^\\s*${key}\\s*=`).test(l));
    if (set >= 0) {
      lines[set] = line;
      continue;
    }
    const commented = lastIndexWhere(lines, (l) => new RegExp(`^\\s*#\\s*${key}\\s*=`).test(l));
    if (commented >= 0) {
      lines[commented] = line;
      continue;
    }
    let end = lines.length;
    while (end > 0 && lines[end - 1].trim() === '') end--;
    lines.splice(end, 0, line);
  }

  let out = lines.join(eol);
  if (!out.endsWith(eol)) out += eol;
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  // Write a copy, then swap it in, so the file (and the key in it) is never left half-written.
  const temp = `${envPath}.tmp`;
  fs.writeFileSync(temp, bom + out, 'utf8');
  fs.renameSync(temp, envPath);
}

function parseWalk(value: string): Config['walk'] {
  const v = value.toLowerCase();
  if (v === 'off' || v === 'still' || v === 'stop') return 'still';
  if (v === 'left' || v === 'right') return v;
  return 'wander';
}

/** The brain to use when none is chosen, or the chosen one is not in this build. */
function defaultBrain(keys: { claude: boolean; openai: boolean; groq: boolean }): Brain {
  // Someone who set up a Claude key before there was a choice keeps Claude.
  if (keys.claude) return 'claude';
  if (!LITE) return 'local';
  // Lite has no built-in brain: one with a key, else Groq, whose key is free.
  return keys.openai && !keys.groq ? 'openai' : 'groq';
}

export function loadConfig(): Config {
  const fileVars = parseEnvFile(envPath);
  const get = (key: string): string => (fileVars[key] || process.env[key] || '').trim();

  const apiKey = get('ANTHROPIC_API_KEY') || null;
  const chosen = get('BUDDY_BRAIN').toLowerCase();
  const openaiKey = get('OPENAI_API_KEY') || null;
  const groqKey = get('GROQ_API_KEY') || null;
  const brain = (BRAINS as readonly string[]).includes(chosen)
    ? (chosen as Brain)
    : defaultBrain({ claude: Boolean(apiKey), openai: Boolean(openaiKey), groq: Boolean(groqKey) });

  return {
    brain,
    apiKey,
    baseUrl: get('ANTHROPIC_BASE_URL') || null,
    model: get('BUDDY_MODEL') || 'claude-sonnet-5-5',
    openaiKey,
    openaiBaseUrl: get('OPENAI_BASE_URL') || null,
    openaiModel: get('BUDDY_OPENAI_MODEL') || 'gpt-6.2-sol',
    groqKey,
    groqBaseUrl: get('GROQ_BASE_URL') || GROQ_BASE_URL,
    groqModel: get('BUDDY_GROQ_MODEL') || 'openai/gpt-oss-120b',
    localModel: get('BUDDY_LOCAL_MODEL') || 'qwen3-4b',
    name: get('BUDDY_NAME') || 'Zuzu',
    hotkey: get('BUDDY_HOTKEY') || 'Control+Alt+B',
    clipHotkey: get('BUDDY_CLIP_HOTKEY') || 'Control+Alt+C',
    translateTo: get('BUDDY_TRANSLATE_TO') || null,
    walk: parseWalk(get('BUDDY_WALK')),
    sttModel: get('BUDDY_STT_MODEL') || 'Xenova/whisper-base',
    sttLanguage: get('BUDDY_STT_LANGUAGE').toLowerCase() || null,
    // The setting stays as it is for the full app, which shares the file.
    voice: LITE ? 'windows' : get('BUDDY_VOICE').toLowerCase() || 'am_michael',
  };
}
