// Entry point. Creates the two windows (the character and its chat bubble),
// the tray icon and the hotkey, and wires them to the brain, tools and voice.
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
} from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { BRAINS, PROJECT_ROOT, ensureEnvFile, loadConfig, saveSettings, settingsPath, useSettingsFolder } from './config';
import type { Config } from './config';
import { Brain } from './brain';
import type { BrainPhase, Engine } from './brain';
import { ClaudeEngine } from './brain-claude';
import { GroqEngine } from './brain-groq';
import { OpenAIEngine } from './brain-openai';
import { APP_ID, APP_TITLE, LITE, NOT_IN_LITE } from './edition';
import { LOCAL_MODELS, LlmHost, LocalEngine, LocalModels, formatGB, localModelInfo } from './local-brain';
import { ChoiceStore } from './choices';
import { Memory, looksSensitive, memoryTools } from './memory';
import { Permissions } from './permissions';
import { Reminders, formatTime, formatWhen, reminderTools } from './reminders';
import type { Delivered } from './reminders';
import { PET_H, PET_W, PetMotion } from './pet-motion';
import type { WalkMode } from './pet-motion';
import { Transcriber } from './stt';
import { Speaker } from './tts';
import { createTools } from './tools';
import type { ToolHost } from './tools';
import { findName, wordCount } from './wake';
import type {
  Activity,
  BrainSetup,
  ChatEvent,
  Choice,
  KeyBrain,
  LookChoice,
  LookPreviews,
  PermissionDecision,
  PetCue,
  PetView,
  SettingChange,
  SettingsEvent,
  SettingsReply,
  SettingsSection,
  SettingsState,
} from '../shared/types';

const CHAT_W = 392;
const CHAT_H = 520;
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
// Letting clicks fall through the transparent part of a window is supported on Windows and macOS.
const CLICK_THROUGH = process.platform === 'win32' || process.platform === 'darwin';
const DEBUG = Boolean(process.env.BUDDY_DEBUG);

let petWin: BrowserWindow | null = null;
let chatWin: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
let tray: Tray | null = null;
/** While a new shortcut is typed in the settings window, the shortcuts are let go. */
let capturingKeys = false;
/** Whether the bubble reads replies aloud. The bubble keeps this choice and reports it. */
let readAloud = false;
let chatLoaded = false;
let activeHotkey: string | null = null;
let activeClipHotkey: string | null = null;
/** Hotkeys from settings that could not be registered (taken by another app, or invalid). */
let hotkeysFailed: string[] = [];
const chatQueue: ChatEvent[] = [];

// Kept in the app's data folder, %APPDATA%\desktop-buddy on Windows. The copy run from the
// project folder and the installed app share it (memory, reminders, the speech models), and
// only one of them runs at a time, because the single-instance lock goes by this folder.
// BUDDY_HOME=<folder> uses another folder, with its own settings file and lock: for trying a
// build beside the everyday copy without touching its settings or data.
const home = process.env.BUDDY_HOME?.trim();
app.setPath('userData', home ? path.resolve(home) : path.join(app.getPath('appData'), 'desktop-buddy'));
const dataDir = app.getPath('userData');
// The installed app's own folder is read-only, so its settings file lives with the data.
if (app.isPackaged || home) useSettingsFolder(dataDir);
const choices = new ChoiceStore(dataDir);
const memory = new Memory(path.join(dataDir, 'memory.txt'));
const reminders = new Reminders(path.join(dataDir, 'reminders.json'), deliverReminder);
// The built-in brain: its model file, and the process that runs it (started when needed).
const localModels = new LocalModels(path.join(dataDir, 'ai-models'));
const llmHost = new LlmHost(path.join(__dirname, 'llm-worker.js'), localModels.dir, (text) => {
  if (process.env.BUDDY_DEBUG) console.log(`[brain] ${text}`);
});

/** While hidden with "Hide for an hour": when it comes back. */
let quietUntil: number | null = null;
let quietTimer: NodeJS.Timeout | null = null;
/** Checks once a minute whether it is time for the morning briefing. */
let briefingTimer: NodeJS.Timeout | null = null;

const flags = {
  listening: false,
  asking: false,
  speaking: false,
  unread: false,
  phase: 'idle' as BrainPhase,
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

// ---------- the character ----------

const motion = new PetMotion({
  move(x, y) {
    if (!petWin || petWin.isDestroyed()) return;
    // Always pass the size too: on scaled displays, moving alone can make a
    // frameless window slowly change size.
    petWin.setBounds({ x, y, width: PET_W, height: PET_H });
    if (chatVisible()) positionChat();
  },
  view() {
    sendView();
  },
  landed() {
    sendCue('land');
  },
});

function currentActivity(): Activity {
  if (flags.listening) return 'listening';
  if (flags.asking) return 'asking';
  if (flags.phase === 'thinking') return 'thinking';
  if (flags.phase === 'talking' || flags.speaking) return 'talking';
  if (flags.unread) return 'done';
  return 'none';
}

function sendView(): void {
  if (!petWin || petWin.isDestroyed()) return;
  const view: PetView = { motion: motion.mode, activity: currentActivity(), facing: motion.facing };
  petWin.webContents.send('pet:view', view);
}

function sendCue(cue: PetCue): void {
  if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:cue', cue);
}

/** Call after anything changes that affects how the character should look or behave. */
function refreshPet(): void {
  const held = chatVisible() || flags.phase !== 'idle' || flags.asking || flags.speaking || flags.listening;
  motion.setHeld(held);
  sendView();
}

// ---------- the chat bubble ----------

function chatVisible(): boolean {
  return Boolean(chatWin && !chatWin.isDestroyed() && chatWin.isVisible());
}

function emitChat(event: ChatEvent): void {
  if (event.type === 'assistant-end') {
    if (!chatVisible()) {
      flags.unread = true;
      sendView();
    }
    // The reply may have remembered something or set a reminder.
    settingsChanged();
  }
  if (!chatWin || chatWin.isDestroyed()) return;
  if (!chatLoaded) {
    chatQueue.push(event);
    return;
  }
  chatWin.webContents.send('chat:event', event);
}

/** Puts the bubble above the character, with its tail pointing at it. */
function positionChat(): void {
  if (!chatWin || chatWin.isDestroyed()) return;
  const centerX = motion.x + PET_W / 2;
  const display = screen.getDisplayNearestPoint({
    x: Math.round(centerX),
    y: Math.round(motion.y + PET_H / 2),
  });
  const wa = display.workArea;

  const x = clamp(Math.round(centerX - CHAT_W / 2), wa.x + 4, wa.x + wa.width - CHAT_W - 4);
  let y = Math.round(motion.y - CHAT_H + 26);
  let below = false;
  if (y < wa.y + 4) {
    // No room above (the character is being held near the top): go underneath.
    y = Math.round(motion.y + PET_H - 8);
    below = true;
  }
  y = clamp(y, wa.y + 4, Math.max(wa.y + 4, wa.y + wa.height - CHAT_H));

  chatWin.setBounds({ x, y, width: CHAT_W, height: CHAT_H });
  emitChat({ type: 'tail', x: clamp(Math.round(centerX - x), 40, CHAT_W - 40), below });
}

function showChat(takeFocus: boolean): void {
  if (!chatWin || chatWin.isDestroyed()) return;
  // Anything that needs the bubble (the hotkey, a reminder, a question) brings the buddy back.
  endQuiet();
  const wasAsleep = motion.asleep;
  motion.wake();
  motion.noteInteraction();
  flags.unread = false;
  positionChat();
  if (!chatVisible()) {
    if (takeFocus) chatWin.show();
    else chatWin.showInactive();
    sendCue('hop');
  } else if (wasAsleep) {
    sendCue('hop');
  }
  if (takeFocus) {
    chatWin.focus();
    emitChat({ type: 'focus' });
  }
  refreshPet();
  // The built-in brain takes a few seconds to load: start while the user types.
  brain.warm();
}

function hideChat(): void {
  if (chatWin && !chatWin.isDestroyed()) chatWin.hide();
  refreshPet();
}

function toggleChat(): void {
  if (chatVisible()) hideChat();
  else showChat(true);
}

function sendHello(): void {
  const cfg = loadConfig();
  emitChat({
    type: 'hello',
    name: cfg.name,
    model: cfg.model,
    hotkey: activeHotkey,
    clipHotkey: activeClipHotkey,
    hotkeysFailed,
    setup: brainSetup(cfg),
    neuralVoice: cfg.voice !== 'windows',
    mic: !LITE,
    translateTo: otherLanguage(cfg.translateTo),
  });
  updateTrayTip();
}

/** The language "Translate" turns English into: the setting, else the first non-English Windows language. */
function otherLanguage(configured: string | null): string | null {
  if (configured) return configured;
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    for (const tag of app.getPreferredSystemLanguages()) {
      const base = tag.split('-')[0].toLowerCase();
      if (base && base !== 'en') return names.of(base) ?? null;
    }
  } catch {
    // Unknown; the chat asks which language instead.
  }
  return null;
}

// ---------- quiet mode: hidden for a while ----------

function hideForAWhile(minutes: number): void {
  if (!petWin || petWin.isDestroyed()) return;
  quietUntil = Date.now() + minutes * 60_000;
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = setTimeout(endQuiet, minutes * 60_000);
  emitChat({ type: 'hush' });
  hideChat();
  motion.stop();
  petWin.hide();
  // Hidden means not listening either.
  sendWakeState();
  updateTrayTip();
}

function endQuiet(): void {
  if (quietUntil === null) return;
  quietUntil = null;
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = null;
  updateTrayTip();
  if (!petWin || petWin.isDestroyed()) return;
  motion.resume();
  // The pointer may have left while it was hidden; start out letting clicks through again.
  if (CLICK_THROUGH) petWin.setIgnoreMouseEvents(true, { forward: true });
  petWin.showInactive();
  petWin.setAlwaysOnTop(true, 'screen-saver');
  sendCue('hop');
  refreshPet();
  sendWakeState();
}

function updateTrayTip(): void {
  const name = loadConfig().name;
  let tip = quietUntil ? `${name} (hidden until ${formatTime(quietUntil)})` : name;
  if (listeningNow()) tip += ` · listening for “${name}”`;
  tray?.setToolTip(tip);
}

// ---------- the morning briefing ----------

/** The briefing comes the first time someone is at the computer in this window of the day. */
const BRIEFING_FROM_HOUR = 5;
const BRIEFING_UNTIL_HOUR = 12;
/** Someone is there if the mouse or keyboard was used this recently. */
const PRESENT_WITHIN_S = 120;

const pad2 = (n: number): string => String(n).padStart(2, '0');
function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function briefingOn(): boolean {
  return choices.read().briefing !== false;
}

/** Checked every minute, at start and when the computer wakes up. */
function maybeBrief(): void {
  if (!chatLoaded || quietUntil || !briefingOn()) return;
  const hour = new Date().getHours();
  if (hour < BRIEFING_FROM_HOUR || hour >= BRIEFING_UNTIL_HOUR) return;
  if (choices.read().lastBriefing === localDate()) return;
  if (brain.missing()) return;
  if (flags.phase !== 'idle' || flags.asking || flags.listening) return;
  if (powerMonitor.getSystemIdleTime() > PRESENT_WITHIN_S) return;
  brief();
}

function brief(): void {
  choices.save({ lastBriefing: localDate() });
  showChat(false);
  emitChat({ type: 'briefing', prompt: briefingPrompt() });
}

function briefingPrompt(): string {
  // Only Claude and GPT can search the web; the others give a thought for the day instead.
  const searches = ['claude', 'openai'].includes(loadConfig().brain);
  return [
    'Good morning! Give me my morning briefing. It will be read aloud, so keep it short and warm, with no headings, tables or links:',
    "- A one-line greeting with today's day and date.",
    '- My reminders for today from your list, or that there are none.',
    ...(searches
      ? [
          "- Today's weather where I live, from a web search. If you don't know where I live, leave the weather out and ask me at the end, then remember my answer.",
          '- Three top news headlines for where I live, one short line each, from a web search.',
        ]
      : ['- One short, friendly thought for the day. No news or weather: you cannot look them up.']),
    'If you remember how I like my briefing (what to include or leave out, or which language), follow that.',
  ].join('\n');
}

// ---------- listening for the name ----------

/** Not listening while the screen is locked: no one can call it from a locked computer. */
let screenLocked = false;

function wakeWanted(): boolean {
  // The full app shares this choice, so Lite leaves it saved and does not act on it.
  return !LITE && choices.read().wake === true;
}

function listeningNow(): boolean {
  return wakeWanted() && !quietUntil && !screenLocked;
}

/** Tells the bubble whether to listen. Never while hidden or locked. */
function sendWakeState(): void {
  emitChat({ type: 'wake', on: listeningNow(), name: loadConfig().name });
}

function setWake(on: boolean): void {
  choices.save({ wake: on });
  const cfg = loadConfig();
  if (on) {
    showChat(false);
    // Load the speech model now, with its progress note, rather than on the first phrase.
    getTranscriber()
      .prepare(cfg.sttModel)
      .then(() =>
        emitChat({
          type: 'notice',
          text: `Listening for “${cfg.name}”. Say my name, then your question. What I hear stays on this computer unless it starts with my name.`,
        }),
      )
      .catch((err: unknown) =>
        emitChat({ type: 'notice', text: err instanceof Error ? err.message : String(err) }),
      );
  }
  sendWakeState();
  updateTrayTip();
  settingsChanged();
}

/** Checks a phrase heard in the background for the name. */
async function checkForName(pcm: Float32Array): Promise<{ heard: false } | { heard: true; request: string | null }> {
  if (!listeningNow()) return { heard: false };
  const cfg = loadConfig();
  // Whisper spells a Latin name most steadily when told the speech is English; the request
  // after the name is then written again in the user's own language.
  const latinName = /[a-z]/i.test(cfg.name);
  const nameLanguage = latinName ? 'english' : cfg.sttLanguage;
  const transcriber = getTranscriber();
  const text = await transcriber.transcribe(pcm, cfg.sttModel, nameLanguage, true);
  const found = findName(text, cfg.name);
  if (DEBUG) console.log(`[wake] "${text}" -> ${found ? 'name' : 'no name'}`);
  if (!found) return { heard: false };

  let request: string | null = null;
  if (wordCount(found.after) >= 2) {
    const same = nameLanguage === cfg.sttLanguage || cfg.sttModel.endsWith('.en');
    request = same ? text : await transcriber.transcribe(pcm, cfg.sttModel, cfg.sttLanguage, true);
  }
  showChat(false);
  sendCue('hop');
  return { heard: true, request };
}

// ---------- reminders ----------

function deliverReminder(r: Delivered): void {
  emitChat({
    type: 'reminder',
    id: r.id,
    text: r.text,
    when: r.late ? formatWhen(r.at) : formatTime(r.at),
    late: r.late,
  });
  showChat(false);
  sendCue('hop');
}

// ---------- copied text ----------

const CLIP_MAX_CHARS = 15_000;

async function askAboutClipboard(): Promise<void> {
  // Electron 45's clipboard is asynchronous, like the browser's navigator.clipboard.
  let text = '';
  try {
    text = (await clipboard.readText()).replace(/\r\n?/g, '\n').trim();
  } catch {
    // Nothing readable; treated as empty.
  }
  showChat(true);
  if (!text) {
    let picture = false;
    try {
      picture = await clipboard.has('image/png');
    } catch {
      // Unknown; say the general thing.
    }
    emitChat({
      type: 'notice',
      text: picture
        ? 'I can only use copied text for now, not pictures.'
        : 'Copy some text first (Ctrl + C), then press the hotkey again.',
    });
    return;
  }
  emitChat({ type: 'clipboard', text: text.slice(0, CLIP_MAX_CHARS), cut: text.length > CLIP_MAX_CHARS });
}

// ---------- brain, tools, voice ----------

const permissions = new Permissions(emitChat, (pendingCount) => {
  flags.asking = pendingCount > 0;
  // A question nobody can see would hang forever, so bring the bubble up.
  if (pendingCount > 0 && !chatVisible()) showChat(false);
  refreshPet();
});

const host: ToolHost = {
  async openExternal(url) {
    await shell.openExternal(url);
  },
  openPath(target) {
    return shell.openPath(target);
  },
  async captureScreen() {
    const display = screen.getDisplayNearestPoint({
      x: Math.round(motion.x + PET_W / 2),
      y: Math.round(motion.y + PET_H / 2),
    });
    const scale = display.scaleFactor || 1;
    const fullW = display.size.width * scale;
    const fullH = display.size.height * scale;
    const shrink = Math.min(1, 1568 / Math.max(fullW, fullH));
    const thumbnailSize = { width: Math.round(fullW * shrink), height: Math.round(fullH * shrink) };

    // Step out of the picture.
    petWin?.setOpacity(0);
    chatWin?.setOpacity(0);
    await delay(200);
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
      const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
      if (!source || source.thumbnail.isEmpty()) throw new Error('No screen image was returned.');
      const size = source.thumbnail.getSize();
      return {
        jpegBase64: source.thumbnail.toJPEG(82).toString('base64'),
        width: size.width,
        height: size.height,
      };
    } finally {
      petWin?.setOpacity(1);
      chatWin?.setOpacity(1);
    }
  },
};

const brain = new Brain({
  getConfig: loadConfig,
  emit: emitChat,
  // Reminders and memory only change the buddy's own files, so they do not ask first;
  // their step in the bubble shows what changed.
  tools: [...createTools(host), ...reminderTools(reminders), ...memoryTools(memory)],
  ask: (req) => permissions.ask(req),
  onPhase(phase) {
    flags.phase = phase;
    refreshPet();
  },
  memory: () => memory.forPrompt(),
  reminders: () => reminders.forPrompt(),
  createEngine(name): Engine {
    switch (name) {
      case 'local':
        return new LocalEngine(localModels, llmHost);
      case 'groq':
        return new GroqEngine();
      case 'openai':
        return new OpenAIEngine();
      default:
        return new ClaudeEngine();
    }
  },
});

// ---------- choosing a brain ----------

const ALL_BRAINS: Choice[] = [
  {
    id: 'local',
    label: 'Built-in (free)',
    note: 'Runs on this computer: free, private, and works offline. Slower, and it cannot search the web or see the screen.',
  },
  {
    id: 'groq',
    label: 'Groq (free account)',
    note: 'Cleverer and quick, with a free key from console.groq.com. Your messages go to Groq. It cannot search the web or see the screen.',
  },
  {
    id: 'claude',
    label: 'Claude',
    note: "Anthropic's Claude, with your own API key (paid for by use). Searches the web and can see the screen.",
  },
  {
    id: 'openai',
    label: 'GPT',
    note: "OpenAI's GPT, with your own API key (paid for by use). Searches the web and can see the screen.",
  },
];

const BRAIN_CHOICES = ALL_BRAINS.filter((c) => (BRAINS as readonly string[]).includes(c.id));

const KEY_SITES: Record<KeyBrain, { label: string; where: string; url: string; env: string; starts: string; free: boolean }> = {
  claude: {
    label: 'Claude',
    where: 'the Claude Console',
    url: 'https://platform.claude.com/',
    env: 'ANTHROPIC_API_KEY',
    starts: 'sk-ant-',
    free: false,
  },
  openai: {
    label: 'GPT',
    where: 'platform.openai.com',
    url: 'https://platform.openai.com/api-keys',
    env: 'OPENAI_API_KEY',
    starts: 'sk-',
    free: false,
  },
  groq: {
    label: 'Groq',
    where: 'console.groq.com',
    url: 'https://console.groq.com/keys',
    env: 'GROQ_API_KEY',
    starts: 'gsk_',
    free: true,
  },
};

const isKeyBrain = (value: unknown): value is KeyBrain => value === 'claude' || value === 'openai' || value === 'groq';

function keyFor(cfg: Config, which: KeyBrain): string | null {
  return which === 'claude' ? cfg.apiKey : which === 'openai' ? cfg.openaiKey : cfg.groqKey;
}

/** What the bubble's setup card asks for, or null when the chosen brain can answer. */
function brainSetup(cfg: Config = loadConfig()): BrainSetup | null {
  if (cfg.brain === 'local') {
    const info = localModelInfo(cfg.localModel);
    if (localModels.isDownloaded(info)) return null;
    return { kind: 'download', size: formatGB(info.bytes), downloading: localModels.downloading !== null };
  }
  if (keyFor(cfg, cfg.brain)) return null;
  const site = KEY_SITES[cfg.brain];
  return { kind: 'key', brain: site.label, where: site.where, url: site.url, free: site.free };
}

/** Starts downloading the built-in model. Progress shows in the bubble's and the settings window's status line. */
function startModelDownload(): Outcome {
  if (LITE) return fail(NOT_IN_LITE);
  const info = localModelInfo(loadConfig().localModel);
  if (localModels.isDownloaded(info)) return done('The built-in brain is already on this computer.');
  if (localModels.downloading) return done('It is downloading already.');
  void (async () => {
    try {
      await localModels.download(info, (p) => {
        const percent = Math.floor((p.received / p.total) * 100);
        emitStatus(`Downloading my brain… ${percent}% (${formatGB(p.received)} of ${formatGB(p.total)})`);
      });
      emitStatus(null);
      emitChat({ type: 'notice', text: 'My brain is ready. Ask me something!' });
      sendSettings({ type: 'notice', text: 'Downloaded. The built-in brain is ready.', ok: true });
      if (loadConfig().brain === 'local') brain.warm();
    } catch (err) {
      emitStatus(null);
      const cancelled = err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message));
      const text = cancelled
        ? 'The download stopped. Press Download again to carry on where it left off.'
        : `The download failed: ${err instanceof Error ? err.message : String(err)}`;
      emitChat({ type: 'notice', text });
      sendSettings({ type: 'notice', text, ok: cancelled });
    } finally {
      sendHello();
      settingsChanged();
    }
  })();
  // Show that it is downloading before the first progress note.
  setTimeout(() => {
    sendHello();
    settingsChanged();
  }, 50);
  return done(`Downloading ${info.label} (${formatGB(info.bytes)}).`);
}

let transcriber: Transcriber | null = null;
let speaker: Speaker | null = null;

// ---------- windows ----------

function harden(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  if (DEBUG) {
    win.webContents.on('console-message', (details) => {
      console.log(`[renderer ${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`);
    });
  }
}

function createPetWindow(): void {
  petWin = new BrowserWindow({
    width: PET_W,
    height: PET_H,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    roundedCorners: false,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  harden(petWin);
  // On Windows (Electron 45), only the 'screen-saver' level actually sets HWND_TOPMOST;
  // the default and 'floating' levels leave the window in the normal z-order.
  petWin.setAlwaysOnTop(true, 'screen-saver');
  if (CLICK_THROUGH) petWin.setIgnoreMouseEvents(true, { forward: true });
  void petWin.loadFile(path.join(RENDERER_DIR, 'pet.html'));
  petWin.webContents.once('did-finish-load', () => {
    motion.start();
    petWin?.showInactive();
    sendView();
    sendPicture();
  });
}

function createChatWindow(): void {
  chatWin = new BrowserWindow({
    width: CHAT_W,
    height: CHAT_H,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    roundedCorners: false,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  harden(chatWin);
  chatWin.setAlwaysOnTop(true, 'screen-saver');
  void chatWin.loadFile(path.join(RENDERER_DIR, 'chat.html'));
}

// ---------- tray and menu ----------

function newChat(): void {
  permissions.denyAll();
  brain.reset();
  permissions.resetSession();
  flags.unread = false;
  emitChat({ type: 'reset' });
  refreshPet();
}

// ---------- the character's look: Zuzu's colours, a ready-made character, or the user's picture ----------

const DEFAULT_THEME = 'sunset';
const THEMES: Array<[string, string]> = [
  ['sunset', 'Sunset'],
  ['sky', 'Sky blue'],
  ['purple', 'Purple'],
  ['mint', 'Mint'],
  ['bubblegum', 'Bubblegum'],
  ['sunny', 'Sunny'],
];
/** Drawn in assets/characters/<id>.svg. */
const READY_MADE: Array<[string, string]> = [
  ['cat', 'Cat'],
  ['robot', 'Robot'],
  ['ghost', 'Ghost'],
  ['penguin', 'Penguin'],
  ['frog', 'Frog'],
];

/** 'theme:<id>', a READY_MADE id, or 'picture'. */
type Look = string;

const PICTURE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const PICTURE_MAX_BYTES = 8 * 1024 * 1024;

/** The chosen picture is copied here, so it survives the original being moved or deleted. */
function pictureFiles(): string[] {
  const dir = app.getPath('userData');
  return Object.keys(PICTURE_TYPES).map((ext) => path.join(dir, `character${ext}`));
}

function currentPicture(): string | null {
  return pictureFiles().find((f) => fs.existsSync(f)) ?? null;
}

function isLook(look: unknown): look is Look {
  if (typeof look !== 'string') return false;
  if (look === 'picture') return true;
  if (look.startsWith('theme:')) return THEMES.some(([id]) => `theme:${id}` === look);
  return READY_MADE.some(([id]) => id === look);
}

function currentLook(): Look {
  const saved = choices.read().look;
  if (isLook(saved) && (saved !== 'picture' || currentPicture())) return saved;
  return currentPicture() ? 'picture' : `theme:${DEFAULT_THEME}`;
}

function setLook(look: Look): void {
  choices.save({ look });
  sendPicture(look);
  sendCue('hop');
  settingsChanged();
}

const WALK_MODES: Array<[WalkMode, string]> = [
  ['wander', 'Wander around'],
  ['left', 'Go left and stay'],
  ['right', 'Go right and stay'],
  ['still', 'Stand still'],
];

/** The Walking choice from the menu, if one was made; it wins over BUDDY_WALK in .env. */
function savedWalkMode(): WalkMode | null {
  const saved = choices.read().walk;
  return WALK_MODES.some(([mode]) => mode === saved) ? (saved as WalkMode) : null;
}

// ---------- start with Windows ----------

/**
 * Run from the project folder (there is no installer yet): start Electron with this app.
 * Electron quotes each argument itself; quoting it here too puts the quote marks in the path.
 */
function loginItem(): { path: string; args: string[] } {
  return app.isPackaged
    ? { path: process.execPath, args: [] }
    : { path: process.execPath, args: [app.getAppPath()] };
}

function startsWithWindows(): boolean {
  return app.getLoginItemSettings(loginItem()).openAtLogin;
}

function setStartWithWindows(on: boolean): void {
  app.setLoginItemSettings({ openAtLogin: on, ...loginItem() });
  settingsChanged();
}

function setWalkMode(mode: WalkMode): void {
  motion.setWalkMode(mode);
  choices.save({ walk: mode });
  settingsChanged();
}

function setBriefing(on: boolean): void {
  choices.save({ briefing: on });
  settingsChanged();
}

// ---------- reminders and memory in the menu ----------

/** Menus treat & as a keyboard-shortcut marker. */
const menuText = (text: string, max = 42): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return (one.length > max ? `${one.slice(0, max - 1)}…` : one).replace(/&/g, '&&');
};

function remindersMenu(): Electron.MenuItemConstructorOptions[] {
  const list = reminders.upcoming();
  if (list.length === 0) {
    return [
      { label: 'No reminders yet', enabled: false },
      { label: 'Ask me: "remind me at 4 to call the bank"', enabled: false },
    ];
  }
  return list.slice(0, 15).map((r) => {
    const when = formatWhen(r.at);
    return {
      label: `${when.charAt(0).toUpperCase()}${when.slice(1)}  ·  ${menuText(r.text)}${r.repeat === 'none' ? '' : '  (repeats)'}`,
      submenu: [
        {
          label: 'Cancel this reminder',
          click: () => {
            reminders.cancel(r.id);
            settingsChanged();
          },
        },
      ],
    };
  });
}

function openMemory(): void {
  let file: string;
  try {
    file = memory.ensureFile();
  } catch (err) {
    dialog.showErrorBox('Could not open the memory file', err instanceof Error ? err.message : String(err));
    return;
  }
  void shell.openPath(file).then((error) => {
    if (error) dialog.showErrorBox('Could not open the memory file', `${error}\n\n${file}`);
  });
}

function sendPicture(look: Look = currentLook()): void {
  let dataUrl: string | null = null;
  let theme = DEFAULT_THEME;
  try {
    if (look.startsWith('theme:')) {
      theme = look.slice('theme:'.length);
    } else if (look === 'picture') {
      const file = currentPicture();
      if (file) {
        const type = PICTURE_TYPES[path.extname(file).toLowerCase()];
        dataUrl = `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
      }
    } else {
      const svg = fs.readFileSync(path.join(PROJECT_ROOT, 'assets', 'characters', `${look}.svg`));
      dataUrl = `data:image/svg+xml;base64,${svg.toString('base64')}`;
    }
  } catch {
    dataUrl = null; // Unreadable; show Zuzu.
  }
  petWin?.webContents.send('pet:theme', theme);
  petWin?.webContents.send('pet:image', dataUrl);
}

/** Asks for a picture and makes it the character. True if one was chosen. */
async function chooseCharacter(parent?: BrowserWindow): Promise<boolean> {
  const options: Electron.OpenDialogOptions = {
    title: 'Choose a picture for your buddy',
    properties: ['openFile'],
    filters: [{ name: 'Pictures', extensions: Object.keys(PICTURE_TYPES).map((e) => e.slice(1)) }],
  };
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  const source = result.filePaths[0];
  if (result.canceled || !source) return false;

  const ext = path.extname(source).toLowerCase();
  try {
    if (!(ext in PICTURE_TYPES)) throw new Error('Choose a PNG, JPG, GIF or WebP picture.');
    if (fs.statSync(source).size > PICTURE_MAX_BYTES) throw new Error('That picture is too big (over 8 MB).');
    for (const old of pictureFiles()) fs.rmSync(old, { force: true });
    fs.copyFileSync(source, path.join(app.getPath('userData'), `character${ext}`));
  } catch (err) {
    dialog.showErrorBox('Could not use that picture', err instanceof Error ? err.message : String(err));
    return false;
  }
  setLook('picture');
  return true;
}

function characterMenu(name: string): Electron.MenuItemConstructorOptions[] {
  const look = currentLook();
  const radio = (id: Look, label: string): Electron.MenuItemConstructorOptions => ({
    label,
    type: 'radio',
    checked: look === id,
    click: () => setLook(id),
  });
  return [
    { label: name, enabled: false },
    ...THEMES.map(([id, label]) => radio(`theme:${id}`, `   ${label}`)),
    { type: 'separator' },
    ...READY_MADE.map(([id, label]) => radio(id, label)),
    { type: 'separator' },
    ...(currentPicture() ? [radio('picture', 'My picture')] : []),
    { label: 'Choose a picture…', click: () => void chooseCharacter() },
  ];
}

/** "Control+Alt+B" as people write it: "Ctrl + Alt + B". */
function prettyKeys(accelerator: string): string {
  return accelerator
    .replace(/CommandOrControl|CmdOrCtrl|Control/gi, 'Ctrl')
    .replace(/Super/g, 'Win')
    .split('+')
    .join(' + ');
}

// ---------- the settings window ----------

const SETTINGS_W = 820;
const SETTINGS_H = 660;

const MODELS: Choice[] = [
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Quick and clever. The default.' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Thinks things through more. Costs about twice as much as Sonnet.' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'The quickest and by far the cheapest. Fine for simple questions.' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', note: 'The most capable. Slower, and costs about four times as much as Sonnet.' },
];

const OPENAI_MODELS: Choice[] = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', note: 'Quick and capable. The default.' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', note: 'The most capable. Costs about four times as much as Sol.' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', note: 'About half the price of Sol, a little less capable.' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', note: 'The quickest and by far the cheapest. Fine for simple questions.' },
];

const GROQ_MODELS: Choice[] = [
  { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', note: "OpenAI's open model, run by Groq. The default." },
  { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B', note: 'Smaller and quicker, a little less clever.' },
];

const LOCAL_MODEL_CHOICES: Choice[] = LOCAL_MODELS.map((m) => ({
  id: m.id,
  label: m.label,
  note: `${formatGB(m.bytes)} download. ${m.about}`,
}));

/** English voices that run on this computer (Kokoro), the better-sounding ones of each kind first. */
const VOICES: Choice[] = [
  { id: 'af_heart', label: 'Heart', group: 'American, woman' },
  { id: 'af_bella', label: 'Bella', group: 'American, woman' },
  { id: 'af_nicole', label: 'Nicole (soft)', group: 'American, woman' },
  { id: 'af_sarah', label: 'Sarah', group: 'American, woman' },
  { id: 'af_aoede', label: 'Aoede', group: 'American, woman' },
  { id: 'af_kore', label: 'Kore', group: 'American, woman' },
  { id: 'am_michael', label: 'Michael', group: 'American, man' },
  { id: 'am_fenrir', label: 'Fenrir', group: 'American, man' },
  { id: 'am_puck', label: 'Puck', group: 'American, man' },
  { id: 'bf_emma', label: 'Emma', group: 'British, woman' },
  { id: 'bf_isabella', label: 'Isabella', group: 'British, woman' },
  { id: 'bm_george', label: 'George', group: 'British, man' },
  { id: 'bm_fable', label: 'Fable', group: 'British, man' },
  { id: 'windows', label: 'The Windows voices only', group: 'Other' },
];
const KOKORO_VOICE = /^[a-z]{2}_[a-z]{2,20}$/;

const STT_MODELS: Choice[] = [
  { id: 'Xenova/whisper-base', label: 'Base', note: 'Quick, about 80 MB. Good for English. The default.' },
  { id: 'Xenova/whisper-small', label: 'Small', note: 'Understands Hebrew and accents better. Slower, and a bigger download.' },
];

const LANGUAGES: Array<[string, string]> = [
  ['english', 'English'],
  ['hebrew', 'Hebrew'],
  ['arabic', 'Arabic'],
  ['russian', 'Russian'],
  ['french', 'French'],
  ['spanish', 'Spanish'],
  ['german', 'German'],
  ['italian', 'Italian'],
  ['portuguese', 'Portuguese'],
  ['dutch', 'Dutch'],
  ['polish', 'Polish'],
  ['ukrainian', 'Ukrainian'],
  ['turkish', 'Turkish'],
  ['chinese', 'Chinese'],
  ['japanese', 'Japanese'],
  ['korean', 'Korean'],
  ['hindi', 'Hindi'],
];

/** A shortcut: Ctrl, Alt or the Windows key (Shift may be added), then one key. */
const ACCELERATOR =
  /^(?:(?:Control|Alt|Shift|Super)\+){1,4}(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert)$/;
const NAME = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} '’.-]{0,23}$/u;
/** API keys are long and have no spaces; anything else is a mis-paste. */
const API_KEY = /^[A-Za-z0-9._-]{20,400}$/;

type Outcome = { ok: boolean; message?: string };
const done = (message?: string): Outcome => ({ ok: true, message });
const fail = (message: string): Outcome => ({ ok: false, message });

function sendSettings(event: SettingsEvent): void {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings:event', event);
}

/** Something the settings window shows has changed elsewhere (the menu, the bubble, a reply). */
function settingsChanged(): void {
  sendSettings({ type: 'changed' });
}

/** Progress notes (a model downloading) go to the bubble and the settings window. */
function emitStatus(text: string | null): void {
  emitChat({ type: 'status', text });
  sendSettings({ type: 'status', text });
}

function openSettings(section: SettingsSection = 'general'): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    settingsWin.focus();
    sendSettings({ type: 'show', section });
    return;
  }
  // On the screen with the mouse, and never bigger than it.
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(SETTINGS_W, wa.width - 40);
  const height = Math.min(SETTINGS_H, wa.height - 40);
  const win = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - width) / 2),
    y: Math.round(wa.y + (wa.height - height) / 2),
    width,
    height,
    minWidth: 600,
    minHeight: 420,
    show: false,
    title: `${loadConfig().name} settings`,
    icon: path.join(PROJECT_ROOT, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17152a' : '#f6f5fb',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWin = win;
  win.setMenu(null);
  harden(win);
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (settingsWin === win) settingsWin = null;
    endKeyCapture();
  });
  void win.loadFile(path.join(RENDERER_DIR, 'settings.html'), { query: { section } });
}

function withCurrent(list: Choice[], id: string): Choice[] {
  return !id || list.some((c) => c.id === id) ? list : [...list, { id, label: id }];
}

const isOff = (accelerator: string): boolean => !accelerator || accelerator.toLowerCase() === 'none';

function lookChoices(): LookChoice[] {
  return [
    ...THEMES.map(([id, label]): LookChoice => ({ id: `theme:${id}`, label, kind: 'theme' })),
    ...READY_MADE.map(([id, label]): LookChoice => ({ id, label, kind: 'character' })),
    ...(currentPicture() ? [{ id: 'picture', label: 'My picture', kind: 'picture' as const }] : []),
  ];
}

function settingsState(): SettingsState {
  const cfg = loadConfig();
  const picture = currentPicture();
  let pictureVersion = 0;
  try {
    if (picture) pictureVersion = fs.statSync(picture).mtimeMs;
  } catch {
    // Gone since; no preview.
  }
  const translateTo = cfg.translateTo ?? '';
  const localInfo = localModelInfo(cfg.localModel);
  const download = localModels.downloading;
  return {
    name: cfg.name,
    brain: cfg.brain,
    brains: BRAIN_CHOICES,
    keys: { claude: Boolean(cfg.apiKey), openai: Boolean(cfg.openaiKey), groq: Boolean(cfg.groqKey) },
    model: cfg.model,
    models: withCurrent(MODELS, cfg.model),
    openaiModel: cfg.openaiModel,
    openaiModels: withCurrent(OPENAI_MODELS, cfg.openaiModel),
    groqModel: cfg.groqModel,
    groqModels: withCurrent(GROQ_MODELS, cfg.groqModel),
    localModel: localInfo.id,
    localModels: LOCAL_MODEL_CHOICES,
    local: {
      downloaded: localModels.isDownloaded(localInfo),
      size: formatGB(localInfo.bytes),
      about: localInfo.about,
      download: download
        ? {
            percent: Math.floor((download.received / download.total) * 100),
            text: `${formatGB(download.received)} of ${formatGB(download.total)}`,
          }
        : null,
      device: llmHost.device,
    },
    look: currentLook(),
    looks: lookChoices(),
    pictureVersion,
    walk: motion.walkMode,
    walkModes: WALK_MODES.map(([id, label]) => ({ id, label })),
    readAloud,
    voice: cfg.voice,
    voices: LITE ? VOICES.filter((v) => v.id === 'windows') : withCurrent(VOICES, cfg.voice),
    sttModel: cfg.sttModel,
    sttModels: withCurrent(STT_MODELS, cfg.sttModel),
    sttLanguage: cfg.sttLanguage ?? '',
    sttLanguages: withCurrent(
      LANGUAGES.map(([id, label]) => ({ id, label })),
      cfg.sttLanguage ?? '',
    ),
    wake: wakeWanted(),
    briefing: briefingOn(),
    lastBriefing: choices.read().lastBriefing ?? null,
    startWithWindows: process.platform === 'win32' ? startsWithWindows() : null,
    hotkey: cfg.hotkey,
    hotkeyWorks: isOff(cfg.hotkey) || activeHotkey !== null,
    clipHotkey: cfg.clipHotkey,
    clipHotkeyWorks: isOff(cfg.clipHotkey) || activeClipHotkey !== null,
    translateTo,
    translateAuto: otherLanguage(null),
    translateLanguages: withCurrent(
      LANGUAGES.map(([, label]) => ({ id: label, label })),
      translateTo,
    ),
    memory: memory.facts(),
    reminders: reminders.upcoming().map((r) => ({ id: r.id, when: formatWhen(r.at), text: r.text, repeat: r.repeat })),
    settingsFile: settingsPath(),
    dataFolder: dataDir,
    title: APP_TITLE,
    lite: LITE,
    version: app.getVersion(),
    installed: app.isPackaged,
  };
}

/** Pictures for the Look choices: the ready-made characters and the user's own picture. */
function lookPreviews(): LookPreviews {
  const out: LookPreviews = {};
  for (const [id] of READY_MADE) {
    try {
      const svg = fs.readFileSync(path.join(PROJECT_ROOT, 'assets', 'characters', `${id}.svg`));
      out[id] = `data:image/svg+xml;base64,${svg.toString('base64')}`;
    } catch {
      // No preview for this one.
    }
  }
  const picture = currentPicture();
  if (picture) {
    try {
      const image = nativeImage.createFromPath(picture);
      if (!image.isEmpty()) {
        const size = image.getSize();
        const small =
          Math.max(size.width, size.height) > 192
            ? image.resize(size.width >= size.height ? { width: 192 } : { height: 192 })
            : image;
        out.picture = small.toDataURL();
      } else if (fs.statSync(picture).size <= 2 * 1024 * 1024) {
        // A kind Electron cannot shrink (GIF, WebP): send it as it is if it is small enough.
        const type = PICTURE_TYPES[path.extname(picture).toLowerCase()];
        out.picture = `data:${type};base64,${fs.readFileSync(picture).toString('base64')}`;
      }
    } catch {
      // No preview.
    }
  }
  return out;
}

/** "Control+Alt+B" and "Alt+Ctrl+b" are the same keys. */
function sameKeys(a: string, b: string): boolean {
  const parts = (s: string): string =>
    s
      .split('+')
      .map((p) => p.trim().toLowerCase().replace(/^(ctrl|commandorcontrol|cmdorctrl)$/, 'control'))
      .sort()
      .join('+');
  return !isOff(a) && !isOff(b) && parts(a) === parts(b);
}

function startKeyCapture(): void {
  capturingKeys = true;
  globalShortcut.unregisterAll();
}

function endKeyCapture(): void {
  if (!capturingKeys) return;
  capturingKeys = false;
  registerHotkeys();
}

function changeHotkey(which: 'hotkey' | 'clipHotkey', value: string): Outcome {
  // Whatever happens next, the shortcuts are taken up again.
  endKeyCapture();
  const cfg = loadConfig();
  const off = isOff(value);
  if (!off) {
    if (!ACCELERATOR.test(value) || !/(?:^|\+)(?:Control|Alt|Super)\+/.test(value)) {
      return fail('Hold Ctrl, Alt or the Windows key and press a letter, a number or an F key.');
    }
    if (sameKeys(value, which === 'hotkey' ? cfg.clipHotkey : cfg.hotkey)) {
      return fail(`${prettyKeys(value)} is already the other shortcut.`);
    }
  }
  const envKey = which === 'hotkey' ? 'BUDDY_HOTKEY' : 'BUDDY_CLIP_HOTKEY';
  const previous = which === 'hotkey' ? cfg.hotkey : cfg.clipHotkey;
  saveSettings({ [envKey]: off ? 'none' : value });
  registerHotkeys();
  const active = which === 'hotkey' ? activeHotkey : activeClipHotkey;
  if (!off && active !== value) {
    // Windows or another app holds it: go back to the one that was set.
    saveSettings({ [envKey]: previous });
    registerHotkeys();
    sendHello();
    return fail(`Windows or another app is already using ${prettyKeys(value)}. Try another.`);
  }
  sendHello();
  return done(off ? 'That shortcut is off now.' : `Saved: ${prettyKeys(value)}.`);
}

function applyChange(change: unknown): Outcome {
  if (!change || typeof change !== 'object') return fail('Unknown setting.');
  const { key, value } = change as { key?: unknown; value?: unknown };
  const cfg = loadConfig();

  if (typeof value === 'boolean') {
    switch (key) {
      case 'readAloud':
        readAloud = value;
        emitChat({ type: 'voice', on: value });
        return done();
      case 'wake':
        if (LITE) return fail(NOT_IN_LITE);
        setWake(value);
        return done(value ? `Listening for “${cfg.name}”.` : undefined);
      case 'briefing':
        setBriefing(value);
        return done();
      case 'startWithWindows':
        if (process.platform !== 'win32') return fail('Not available on this system.');
        setStartWithWindows(value);
        return done();
    }
    return fail('Unknown setting.');
  }
  if (typeof value !== 'string') return fail('Unknown setting.');
  const v = value.replace(/\s+/g, ' ').trim();
  if (LITE && (key === 'localModel' || key === 'voice' || key === 'sttModel' || key === 'sttLanguage')) return fail(NOT_IN_LITE);

  switch (key) {
    case 'name':
      if (!NAME.test(v)) return fail('Give a name of 1 to 24 letters. Spaces, dashes and apostrophes are fine.');
      saveSettings({ BUDDY_NAME: v });
      sendHello();
      sendWakeState();
      return done(`Saved. I'm ${v} now.`);
    case 'brain': {
      if (!(BRAINS as readonly string[]).includes(v)) return fail('Choose a brain from the list.');
      if (v === cfg.brain) return done();
      saveSettings({ BUDDY_BRAIN: v });
      // A brain cannot carry on another's conversation, so the bubble starts afresh.
      newChat();
      if (v !== 'local') void llmHost.stop();
      sendHello();
      const next = loadConfig();
      const setup = brainSetup(next);
      if (!setup) brain.warm();
      const label = BRAIN_CHOICES.find((c) => c.id === v)?.label ?? v;
      if (setup?.kind === 'download') return done(`${label} chosen. Download it below to start.`);
      if (setup?.kind === 'key') return done(`${label} chosen. Paste its key below to start.`);
      return done(`${label} chosen. A new chat has started.`);
    }
    case 'model':
      if (!MODELS.some((m) => m.id === v) && v !== cfg.model) return fail('Choose a model from the list.');
      saveSettings({ BUDDY_MODEL: v });
      sendHello();
      return done('Saved. Your next message uses it.');
    case 'openaiModel':
      if (!OPENAI_MODELS.some((m) => m.id === v) && v !== cfg.openaiModel) return fail('Choose a model from the list.');
      saveSettings({ BUDDY_OPENAI_MODEL: v });
      return done('Saved. Your next message uses it.');
    case 'groqModel':
      if (!GROQ_MODELS.some((m) => m.id === v) && v !== cfg.groqModel) return fail('Choose a model from the list.');
      saveSettings({ BUDDY_GROQ_MODEL: v });
      return done('Saved. Your next message uses it.');
    case 'localModel':
      if (!LOCAL_MODELS.some((m) => m.id === v)) return fail('Choose a model from the list.');
      if (v === localModelInfo(cfg.localModel).id) return done();
      saveSettings({ BUDDY_LOCAL_MODEL: v });
      void llmHost.stop();
      newChat();
      sendHello();
      return done('Saved.');
    case 'look':
      if (!isLook(v) || (v === 'picture' && !currentPicture())) return fail('Choose a look from the list.');
      setLook(v);
      return done();
    case 'walk': {
      const mode = WALK_MODES.find(([id]) => id === v)?.[0];
      if (!mode) return fail('Choose how to walk from the list.');
      setWalkMode(mode);
      return done();
    }
    case 'voice':
      if (v !== 'windows' && !KOKORO_VOICE.test(v)) return fail('Choose a voice from the list.');
      saveSettings({ BUDDY_VOICE: v });
      sendHello();
      return done();
    case 'sttModel':
      if (!STT_MODELS.some((m) => m.id === v) && v !== cfg.sttModel) return fail('Choose a speech model from the list.');
      saveSettings({ BUDDY_STT_MODEL: v });
      // Listening for the name needs it at once; otherwise it loads when the microphone is first used.
      if (wakeWanted()) getTranscriber().prepare(v).catch(() => undefined);
      return done();
    case 'sttLanguage':
      if (v && !/^[a-z]{2,20}$/.test(v)) return fail('Choose a language from the list.');
      saveSettings({ BUDDY_STT_LANGUAGE: v });
      return done();
    case 'translateTo':
      if (v && !/^\p{L}[\p{L} ()'-]{1,30}$/u.test(v)) return fail('Choose a language from the list.');
      saveSettings({ BUDDY_TRANSLATE_TO: v });
      sendHello();
      return done();
    case 'hotkey':
    case 'clipHotkey':
      return changeHotkey(key, v);
  }
  return fail('Unknown setting.');
}

/** Checks a key and its model with the brain's API. Reading the model's details costs nothing. */
async function checkKey(which: KeyBrain): Promise<Outcome> {
  return which === 'claude' ? checkClaudeKey() : checkOpenAIKey(which);
}

async function checkOpenAIKey(which: 'openai' | 'groq'): Promise<Outcome> {
  const cfg = loadConfig();
  const key = keyFor(cfg, which);
  const site = KEY_SITES[which];
  const service = which === 'groq' ? 'Groq' : 'OpenAI';
  if (!key) return fail('There is no key yet. Paste one above and press Save.');
  const model = which === 'groq' ? cfg.groqModel : cfg.openaiModel;
  const client = new OpenAI({
    apiKey: key,
    maxRetries: 1,
    timeout: 20_000,
    ...(which === 'groq' ? { baseURL: cfg.groqBaseUrl } : cfg.openaiBaseUrl ? { baseURL: cfg.openaiBaseUrl } : {}),
  });
  try {
    // Groq's model names have a slash in them, so look in its list rather than ask for one.
    const found =
      which === 'groq'
        ? (await client.models.list()).data.some((m) => m.id === model)
        : (await client.models.retrieve(model)).id === model;
    if (!found) return fail(`The key works, but ${service} does not offer "${model}". Choose another model.`);
    return done(`The key works, and ${model} is ready.`);
  } catch (err) {
    if (err instanceof OpenAI.AuthenticationError) {
      return fail(`The key was not accepted. Copy it again from ${site.where}: it may be cut short or deleted.`);
    }
    if (err instanceof OpenAI.PermissionDeniedError) return fail(`This key is not allowed to do that. Check it on ${site.where}.`);
    if (err instanceof OpenAI.NotFoundError) {
      return fail(`The key works, but the model "${model}" is not available to it. Choose another model.`);
    }
    if (err instanceof OpenAI.RateLimitError) return fail('Too many requests right now. Try again in a minute.');
    if (err instanceof OpenAI.APIConnectionError) return fail(`Could not reach ${service}. Check the internet connection.`);
    if (err instanceof OpenAI.APIError) return fail(`${service} said: ${err.message}`);
    return fail(err instanceof Error ? err.message : String(err));
  }
}

async function checkClaudeKey(): Promise<Outcome> {
  const cfg = loadConfig();
  if (!cfg.apiKey) return fail('There is no API key yet. Paste one above and press Save.');
  const client = new Anthropic({
    apiKey: cfg.apiKey,
    ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}),
    maxRetries: 1,
    timeout: 20_000,
  });
  try {
    const info = await client.models.retrieve(cfg.model);
    return done(`The key works, and ${info.display_name} is ready.`);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return fail('The key was not accepted. Copy it again from the Claude Console: it may be cut short or deleted.');
    }
    if (err instanceof Anthropic.PermissionDeniedError) {
      return fail('This key is not allowed to use Claude. Check its workspace in the Claude Console.');
    }
    if (err instanceof Anthropic.NotFoundError) {
      return fail(`The key works, but the model "${cfg.model}" was not found. Choose another model.`);
    }
    if (err instanceof Anthropic.RateLimitError) return fail('Too many requests right now. Try again in a minute.');
    if (err instanceof Anthropic.APIConnectionError) {
      return fail('Could not reach the Claude API. Check the internet connection.');
    }
    if (err instanceof Anthropic.APIError) return fail(`The Claude API said: ${err.message}`);
    return fail(err instanceof Error ? err.message : String(err));
  }
}

async function setKey(which: unknown, raw: unknown): Promise<Outcome> {
  if (!isKeyBrain(which)) return fail('Unknown brain.');
  if (typeof raw !== 'string') return fail('Paste the key first.');
  const site = KEY_SITES[which];
  // Forgive pasting the whole line from a settings file, or the key in quotes.
  const key = raw
    .trim()
    .replace(/^(?:ANTHROPIC_API_KEY|OPENAI_API_KEY|GROQ_API_KEY)\s*=\s*/, '')
    .replace(/^["']|["']$/g, '');
  if (!API_KEY.test(key)) {
    return fail(`That does not look like a key. Copy the whole key from ${site.where}: it starts with ${site.starts} and has no spaces.`);
  }
  saveSettings({ [site.env]: key });
  sendHello();
  const check = await checkKey(which);
  return check.ok ? done(`Saved. ${check.message}`) : fail(`Saved, but: ${check.message}`);
}

function rememberFact(raw: unknown): Outcome {
  if (typeof raw !== 'string' || !raw.trim()) return fail('Type something to remember first.');
  const fact = raw.replace(/\s+/g, ' ').trim();
  if (looksSensitive(fact)) return fail('That looks like a password, a key or a card number, so I will not keep it.');
  const result = memory.remember(fact);
  if (result.ok) return done(result.message);
  if (fact.length > 300) return fail('Keep it under 300 characters, or split it into a few facts.');
  return fail('My memory is full. Remove a few facts first.');
}

async function openThing(what: unknown): Promise<Outcome> {
  let error = '';
  switch (what) {
    case 'settings-file':
      ensureEnvFile();
      error = await shell.openPath(settingsPath());
      break;
    case 'data-folder':
      error = await shell.openPath(dataDir);
      break;
    case 'memory-file':
      error = await shell.openPath(memory.ensureFile());
      break;
    case 'console':
      await shell.openExternal(KEY_SITES.claude.url);
      break;
    case 'openai-console':
      await shell.openExternal(KEY_SITES.openai.url);
      break;
    case 'groq-console':
      await shell.openExternal(KEY_SITES.groq.url);
      break;
    default:
      return fail('Nothing to open.');
  }
  return error ? fail(error) : done();
}

async function handleSettings(request: unknown): Promise<SettingsReply> {
  let outcome: Outcome;
  try {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    switch (r.type) {
      case 'get':
        outcome = done();
        break;
      case 'set':
        outcome = applyChange(r.change);
        break;
      case 'set-key':
        outcome = await setKey(r.brain, r.key);
        break;
      case 'check':
        outcome = isKeyBrain(r.brain) ? await checkKey(r.brain) : fail('Unknown brain.');
        break;
      case 'download-model':
        outcome = startModelDownload();
        break;
      case 'cancel-download':
        localModels.cancel();
        outcome = done();
        break;
      case 'delete-model': {
        // The full app may be using it: they share the data folder.
        if (LITE) {
          outcome = fail(NOT_IN_LITE);
          break;
        }
        if (localModels.downloading) localModels.cancel();
        if (loadConfig().brain === 'local') brain.stop();
        await llmHost.stop();
        await localModels.remove(localModelInfo(loadConfig().localModel));
        sendHello();
        outcome = done('Deleted. Download it again whenever you like.');
        break;
      }
      case 'remember':
        outcome = rememberFact(r.fact);
        break;
      case 'forget':
        outcome =
          typeof r.fact === 'string' && memory.removeFact(r.fact)
            ? done('Forgotten.')
            : fail('That is not in my memory any more.');
        break;
      case 'cancel-reminder':
        outcome =
          typeof r.id === 'string' && reminders.cancel(r.id)
            ? done('Reminder cancelled.')
            : fail('That reminder is not there any more.');
        break;
      case 'brief-now':
        if (brain.missing()) {
          outcome = fail('Set up a brain first (General).');
        } else {
          brief();
          outcome = done('Your briefing is coming in the bubble.');
        }
        break;
      case 'choose-picture':
        outcome = (await chooseCharacter(settingsWin ?? undefined)) ? done('Your picture is the character now.') : done();
        break;
      case 'open':
        outcome = await openThing(r.what);
        break;
      case 'capture-keys':
        if (r.on === true) startKeyCapture();
        else endKeyCapture();
        outcome = done();
        break;
      default:
        outcome = fail('Unknown request.');
    }
  } catch (err) {
    outcome = fail(err instanceof Error ? err.message : String(err));
  }
  return { ...outcome, state: settingsState() };
}

function buildMenu(): Menu {
  const cfg = loadConfig();
  const quiet: Electron.MenuItemConstructorOptions[] = quietUntil
    ? [{ label: `Show ${cfg.name} again   (hidden until ${formatTime(quietUntil)})`, click: endQuiet }]
    : [{ label: 'Hide for an hour', click: () => hideForAWhile(60) }];
  return Menu.buildFromTemplate([
    { label: `Talk to ${cfg.name}${activeHotkey ? `   (${prettyKeys(activeHotkey)})` : ''}`, click: () => showChat(true) },
    ...(activeClipHotkey
      ? [{ label: `Ask about copied text   (${prettyKeys(activeClipHotkey)})`, click: () => void askAboutClipboard() }]
      : []),
    {
      label: motion.asleep ? 'Wake up' : 'Go to sleep',
      enabled: !quietUntil,
      click: () => {
        if (motion.asleep) {
          motion.wake();
          sendCue('hop');
        } else {
          hideChat();
          motion.sleep();
        }
      },
    },
    ...quiet,
    { type: 'separator' },
    { label: 'Reminders', submenu: remindersMenu() },
    { label: 'What I remember…', click: () => openSettings('memory') },
    {
      label: 'Morning briefing',
      submenu: [
        {
          label: 'Every morning',
          type: 'checkbox',
          checked: briefingOn(),
          click: (item) => setBriefing(item.checked),
        },
        { label: 'Brief me now', click: brief },
      ],
    },
    { type: 'separator' },
    {
      label: 'Walking',
      submenu: WALK_MODES.map(([mode, label]) => ({
        label,
        type: 'radio' as const,
        checked: motion.walkMode === mode,
        click: () => setWalkMode(mode),
      })),
    },
    {
      label: 'Character',
      submenu: characterMenu(cfg.name),
    },
    { type: 'separator' },
    { label: 'New chat', click: newChat },
    { label: 'Settings…', click: () => openSettings() },
    ...(LITE
      ? []
      : [
          {
            label: `Listen for “${cfg.name}”`,
            type: 'checkbox' as const,
            checked: wakeWanted(),
            click: (item: Electron.MenuItem) => setWake(item.checked),
          },
        ]),
    ...(process.platform === 'win32'
      ? [
          {
            label: 'Start with Windows',
            type: 'checkbox' as const,
            checked: startsWithWindows(),
            click: (item: Electron.MenuItem) => setStartWithWindows(item.checked),
          },
        ]
      : []),
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
}

function createTray(): void {
  try {
    const icon = nativeImage.createFromPath(path.join(PROJECT_ROOT, 'assets', 'tray.png'));
    tray = new Tray(icon);
    tray.setToolTip(loadConfig().name);
    tray.on('click', () => showChat(true));
    tray.on('right-click', () => tray?.popUpContextMenu(buildMenu()));
  } catch (err) {
    // No tray on this system; the right-click menu on the character still works.
    if (DEBUG) console.log('Tray unavailable:', err);
  }
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll();
  hotkeysFailed = [];
  const cfg = loadConfig();
  activeHotkey = registerHotkey(cfg.hotkey, toggleChatFromHotkey);
  activeClipHotkey = registerHotkey(cfg.clipHotkey, () => void askAboutClipboard());
}

/** Returns the hotkey if it was registered, or null (and notes the failure). */
function registerHotkey(wanted: string, handler: () => void): string | null {
  if (!wanted || wanted.toLowerCase() === 'none') return null;
  try {
    // register() returns false when another app already holds the combination.
    if (globalShortcut.register(wanted, handler)) return wanted;
  } catch {
    // Not a valid key combination; the app works without it.
  }
  hotkeysFailed.push(wanted);
  if (DEBUG) console.log(`Hotkey ${wanted} could not be registered.`);
  return null;
}

function toggleChatFromHotkey(): void {
  if (chatVisible() && chatWin?.isFocused()) hideChat();
  else showChat(true);
}

// ---------- messages from the windows ----------

function fromPet(event: IpcMainEvent): boolean {
  return Boolean(petWin && !petWin.isDestroyed() && event.sender === petWin.webContents);
}
function fromChat(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(chatWin && !chatWin.isDestroyed() && event.sender === chatWin.webContents);
}
function fromSettings(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(settingsWin && !settingsWin.isDestroyed() && event.sender === settingsWin.webContents);
}

function toFloat32(value: unknown): Float32Array | null {
  if (value instanceof Float32Array) return value;
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    const copy = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
    return new Float32Array(copy as ArrayBuffer);
  }
  if (value instanceof ArrayBuffer) return new Float32Array(value);
  return null;
}

function wireIpc(): void {
  ipcMain.on('pet:hover', (event, over: unknown) => {
    if (!fromPet(event) || !CLICK_THROUGH) return;
    if (over) petWin?.setIgnoreMouseEvents(false);
    else petWin?.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on('pet:click', (event) => {
    if (fromPet(event)) toggleChat();
  });
  ipcMain.on('pet:drag-start', (event) => {
    if (fromPet(event)) motion.startDrag();
  });
  ipcMain.on('pet:drag-end', (event) => {
    if (fromPet(event)) motion.endDrag();
  });
  ipcMain.on('pet:menu', (event) => {
    if (fromPet(event) && petWin) buildMenu().popup({ window: petWin });
  });

  ipcMain.on('chat:ready', (event) => {
    if (!fromChat(event)) return;
    chatLoaded = true;
    sendHello();
    for (const queued of chatQueue.splice(0)) emitChat(queued);
    // Reminders start once the bubble can show them (including any missed while the app was off).
    setTimeout(() => reminders.start(), 1500);
    sendWakeState();
    if (wakeWanted()) getTranscriber().prepare(loadConfig().sttModel).catch(() => undefined);
    // The briefing waits a little, so reminders missed overnight show first.
    if (!briefingTimer) {
      setTimeout(maybeBrief, 8000);
      briefingTimer = setInterval(maybeBrief, 60_000);
    }
  });
  ipcMain.on('chat:send', (event, text: unknown) => {
    if (!fromChat(event) || typeof text !== 'string' || !text.trim()) return;
    motion.noteInteraction();
    void brain.ask(text.trim().slice(0, 20_000));
  });
  ipcMain.on('chat:stop', (event) => {
    if (!fromChat(event)) return;
    permissions.denyAll();
    brain.stop();
  });
  ipcMain.on('chat:new', (event) => {
    if (fromChat(event)) newChat();
  });
  ipcMain.on('chat:hide', (event) => {
    if (fromChat(event)) hideChat();
  });
  ipcMain.on('chat:permission', (event, id: unknown, decision: unknown) => {
    if (!fromChat(event) || typeof id !== 'string') return;
    if (decision === 'allow' || decision === 'always' || decision === 'deny') {
      permissions.answer(id, decision as PermissionDecision);
    }
  });
  ipcMain.on('chat:open-external', (event, url: unknown) => {
    if (!fromChat(event) || typeof url !== 'string') return;
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
  ipcMain.on('chat:download-brain', (event) => {
    if (fromChat(event)) startModelDownload();
  });
  ipcMain.on('chat:open-settings', (event) => {
    if (!fromChat(event)) return;
    // The bubble stays on top of everything, so it would cover the settings window.
    hideChat();
    openSettings('general');
  });
  ipcMain.on('chat:voice-state', (event, on: unknown) => {
    if (!fromChat(event)) return;
    readAloud = Boolean(on);
    settingsChanged();
  });
  ipcMain.on('chat:reminder', (event, id: unknown, action: unknown) => {
    if (!fromChat(event) || typeof id !== 'string') return;
    if (action === 'snooze') {
      const again = reminders.snooze(id, 10);
      emitChat({
        type: 'notice',
        text: again ? `I'll remind you again at ${formatTime(again.at)}.` : 'That reminder is no longer here.',
      });
    } else if (action === 'done') {
      reminders.dismiss(id);
    }
  });
  ipcMain.on('chat:copy', (event, text: unknown) => {
    if (!fromChat(event) || typeof text !== 'string' || !text || text.length > 200_000) return;
    clipboard.writeText(text).catch(() => emitChat({ type: 'notice', text: 'Could not copy that.' }));
  });
  ipcMain.on('chat:speaking', (event, speaking: unknown) => {
    if (!fromChat(event)) return;
    flags.speaking = Boolean(speaking);
    refreshPet();
  });
  ipcMain.on('chat:listening', (event, listening: unknown) => {
    if (!fromChat(event)) return;
    flags.listening = Boolean(listening);
    refreshPet();
  });
  ipcMain.handle('chat:transcribe', async (event, audio: unknown) => {
    if (!fromChat(event)) return { ok: false, error: 'Not allowed.' };
    const pcm = toFloat32(audio);
    if (!pcm || pcm.length < 1600) return { ok: false, error: 'That recording was too short.' };
    const cfg = loadConfig();
    try {
      const text = await getTranscriber().transcribe(pcm, cfg.sttModel, cfg.sttLanguage);
      return { ok: true, text };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle('chat:wake-check', async (event, audio: unknown) => {
    if (!fromChat(event)) return { heard: false };
    const pcm = toFloat32(audio);
    // A name is a short phrase; anything much longer is someone talking, not calling.
    if (!pcm || pcm.length < 16_000 * 0.25 || pcm.length > 16_000 * 12) return { heard: false };
    try {
      return await checkForName(pcm);
    } catch (err) {
      if (DEBUG) console.log('[wake] check failed:', err);
      return { heard: false };
    }
  });
  ipcMain.on('chat:prepare-voice', (event) => {
    if (!fromChat(event) || loadConfig().voice === 'windows') return;
    getSpeaker().prepare();
  });
  ipcMain.handle('chat:speak', async (event, text: unknown) => {
    if (!fromChat(event)) return { ok: false, error: 'Not allowed.' };
    if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
      return { ok: false, error: 'Nothing to read aloud.' };
    }
    try {
      const audio = await getSpeaker().speak(text.trim(), loadConfig().voice);
      return { ok: true, pcm: audio.pcm, sampleRate: audio.sampleRate };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // The settings window. Every request is checked here, whatever the page sends.
  ipcMain.handle('settings:request', (event, request: unknown) => {
    if (!fromSettings(event)) throw new Error('Not allowed.');
    return handleSettings(request);
  });
  ipcMain.handle('settings:previews', (event) => (fromSettings(event) ? lookPreviews() : {}));
  ipcMain.handle('settings:voice-sample', async (event, voice: unknown) => {
    if (!fromSettings(event)) return { ok: false, error: 'Not allowed.' };
    if (typeof voice !== 'string' || !KOKORO_VOICE.test(voice)) {
      return { ok: false, error: 'Choose one of the voices that run on this computer.' };
    }
    try {
      const audio = await getSpeaker().speak(`Hi, I'm ${loadConfig().name}. This is how I sound.`, voice);
      return { ok: true, pcm: audio.pcm, sampleRate: audio.sampleRate };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

function getTranscriber(): Transcriber {
  if (LITE) throw new Error(NOT_IN_LITE);
  transcriber ??= new Transcriber(path.join(app.getPath('userData'), 'speech-models'), emitStatus);
  return transcriber;
}

function getSpeaker(): Speaker {
  if (LITE) throw new Error(NOT_IN_LITE);
  speaker ??= new Speaker(path.join(app.getPath('userData'), 'speech-models'), emitStatus);
  return speaker;
}

// ---------- eyes follow the mouse ----------

function startEyeTracking(): void {
  let lastX = 0;
  let lastY = 0;
  setInterval(() => {
    if (!petWin || petWin.isDestroyed()) return;
    if (motion.mode === 'sleep' || motion.mode === 'walk') return;
    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - (motion.x + PET_W / 2);
    const dy = cursor.y - (motion.y + 97);
    const distance = Math.hypot(dx, dy) || 1;
    const reach = Math.min(1, distance / 160);
    const x = Math.round((dx / distance) * reach * 20) / 20;
    const y = Math.round((dy / distance) * reach * 20) / 20;
    if (x === lastX && y === lastY) return;
    lastX = x;
    lastY = y;
    petWin.webContents.send('pet:eyes', x, y);
  }, 100);
}

// ---------- start ----------

function init(): void {
  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
  ensureEnvFile();

  // Only the chat bubble may use the microphone (in Lite, nothing may); nothing else is granted.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(!LITE && permission === 'media' && webContents === chatWin?.webContents);
  });
  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission) => !LITE && permission === 'media' && webContents === chatWin?.webContents,
  );

  motion.walkMode = savedWalkMode() ?? loadConfig().walk;
  // Coming back to the computer in the morning is a good moment for the briefing.
  powerMonitor.on('resume', () => setTimeout(maybeBrief, 15_000));
  powerMonitor.on('lock-screen', () => {
    screenLocked = true;
    sendWakeState();
  });
  powerMonitor.on('unlock-screen', () => {
    screenLocked = false;
    sendWakeState();
    setTimeout(maybeBrief, 5000);
  });
  wireIpc();
  registerHotkeys();
  createPetWindow();
  createChatWindow();
  createTray();
  startEyeTracking();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showChat(true));
  app.on('window-all-closed', () => {
    // Keep running: the character lives in its own window and the tray.
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    motion.stop();
    reminders.stop();
    localModels.cancel();
    void llmHost.stop();
  });
  void app.whenReady().then(init);
}
