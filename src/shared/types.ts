// Types shared by the main process, the preload script and both windows.

/** What the character's body is doing. */
export type Motion = 'idle' | 'walk' | 'sleep' | 'busy' | 'drag' | 'fall';

/** What the character's "mind" is doing. Shown by the face and the signs beside the head. */
export type Activity = 'none' | 'listening' | 'thinking' | 'talking' | 'asking' | 'done';

export interface PetView {
  motion: Motion;
  activity: Activity;
  /** 1 = facing right, -1 = facing left. */
  facing: 1 | -1;
}

export type PetCue = 'hop' | 'land';

export type PermissionDecision = 'allow' | 'always' | 'deny';

/** The brains that take a key; the built-in one does not. */
export type KeyBrain = 'claude' | 'openai' | 'groq';

/** What the bubble's setup card asks for before the chosen brain can answer. */
export type BrainSetup =
  /** The built-in model is not on this computer yet. */
  | { kind: 'download'; size: string; downloading: boolean }
  /** The chosen brain needs a key: `brain` is its name, `where` the site that gives keys. */
  | { kind: 'key'; brain: string; where: string; url: string; free: boolean };

/** Everything the main process tells the chat bubble. */
export type ChatEvent =
  | {
      type: 'hello';
      name: string;
      model: string;
      hotkey: string | null;
      /** The hotkey that opens the bubble with the copied text, if it is registered. */
      clipHotkey: string | null;
      /** Hotkeys from settings that could not be registered, e.g. another app holds them. */
      hotkeysFailed: string[];
      /** Null when the chosen brain can answer. */
      setup: BrainSetup | null;
      /** English replies are read by the local neural voice (Kokoro) rather than a Windows voice. */
      neuralVoice: boolean;
      /** False in Lite, which has no speech recognition: the microphone button is hidden. */
      mic: boolean;
      /** The language "Translate" turns English text into; null = ask. */
      translateTo: string | null;
    }
  /** A reminder came due. `when` is ready to show, e.g. "16:30". */
  | { type: 'reminder'; id: string; text: string; when: string; late: boolean }
  /** The user pressed the hotkey for copied text. */
  | { type: 'clipboard'; text: string; cut: boolean }
  /** A short message that goes away by itself. */
  | { type: 'notice'; text: string }
  /** Stop reading aloud (the buddy is being hidden). */
  | { type: 'hush' }
  /** Time for the morning briefing: send `prompt`, shown in the log as "Morning briefing". */
  | { type: 'briefing'; prompt: string }
  /** Start or stop listening for the buddy's name in the background. */
  | { type: 'wake'; on: boolean; name: string }
  /** Turn reading replies aloud on or off (the switch in the settings window). */
  | { type: 'voice'; on: boolean }
  | { type: 'focus' }
  | { type: 'tail'; x: number; below: boolean }
  | { type: 'reset' }
  | { type: 'assistant-start' }
  | { type: 'text'; delta: string }
  | { type: 'source'; url: string; title: string }
  | { type: 'tool-start'; id: string; label: string }
  | { type: 'tool-end'; id: string; ok: boolean; note?: string }
  | { type: 'permission'; id: string; title: string; detail: string; canAlways: boolean }
  | { type: 'permission-done'; id: string; decision: PermissionDecision }
  | { type: 'assistant-end'; reason: 'done' | 'stopped' | 'error' }
  | { type: 'error'; message: string }
  | { type: 'status'; text: string | null };

// ---------- the settings window ----------

export type SettingsSection = 'general' | 'character' | 'voice' | 'daily' | 'shortcuts' | 'memory' | 'about';

/** One option in a list, e.g. a model or a voice. */
export interface Choice {
  id: string;
  label: string;
  note?: string;
  /** Options with the same group are listed together under it. */
  group?: string;
}

export interface LookChoice extends Choice {
  kind: 'theme' | 'character' | 'picture';
}

/** Everything the settings window shows. The API key itself never leaves the main process. */
export interface SettingsState {
  name: string;
  /** Which brain answers: local, groq, claude or openai. */
  brain: string;
  brains: Choice[];
  /** Whether a key is saved for each brain that takes one. The keys themselves never leave the main process. */
  keys: Record<KeyBrain, boolean>;
  /** The Claude model. */
  model: string;
  models: Choice[];
  openaiModel: string;
  openaiModels: Choice[];
  groqModel: string;
  groqModels: Choice[];
  localModel: string;
  localModels: Choice[];
  /** The built-in model on this computer. */
  local: {
    downloaded: boolean;
    /** e.g. "2.5 GB". */
    size: string;
    about: string;
    /** While it downloads. */
    download: { percent: number; text: string } | null;
    /** What it runs on once loaded: a graphics device or "processor"; null before. */
    device: string | null;
  };
  look: string;
  looks: LookChoice[];
  /** Changes when the user's picture is replaced, so its preview is fetched again. */
  pictureVersion: number;
  walk: string;
  walkModes: Choice[];
  /** The speaker button in the bubble. */
  readAloud: boolean;
  voice: string;
  voices: Choice[];
  sttModel: string;
  sttModels: Choice[];
  /** '' = detect the language. */
  sttLanguage: string;
  sttLanguages: Choice[];
  wake: boolean;
  briefing: boolean;
  lastBriefing: string | null;
  /** null where starting with the system is not offered. */
  startWithWindows: boolean | null;
  /** As in the settings file; "none" = off. */
  hotkey: string;
  /** False when the shortcut is set but could not be registered (another app holds it). */
  hotkeyWorks: boolean;
  clipHotkey: string;
  clipHotkeyWorks: boolean;
  /** '' = automatic. */
  translateTo: string;
  /** What automatic means on this computer, if anything. */
  translateAuto: string | null;
  translateLanguages: Choice[];
  memory: string[];
  reminders: Array<{ id: string; when: string; text: string; repeat: string }>;
  settingsFile: string;
  dataFolder: string;
  /** "Desktop Buddy" or "Desktop Buddy Lite". */
  title: string;
  /** The Lite build: no built-in brain, natural voice or speech recognition. */
  lite: boolean;
  version: string;
  /** The installed app, rather than a copy run from the project folder. */
  installed: boolean;
}

/** A change made in the settings window. */
export type SettingChange =
  | {
      key:
        | 'name'
        | 'brain'
        | 'model'
        | 'openaiModel'
        | 'groqModel'
        | 'localModel'
        | 'look'
        | 'walk'
        | 'voice'
        | 'sttModel'
        | 'sttLanguage'
        | 'hotkey'
        | 'clipHotkey'
        | 'translateTo';
      value: string;
    }
  | { key: 'readAloud' | 'wake' | 'briefing' | 'startWithWindows'; value: boolean };

export type SettingsRequest =
  | { type: 'get' }
  | { type: 'set'; change: SettingChange }
  /** A new API key, pasted by the user. It goes to the settings file and is never sent back. */
  | { type: 'set-key'; brain: KeyBrain; key: string }
  /** Checks a brain's key and model with its API. */
  | { type: 'check'; brain: KeyBrain }
  /** Download the built-in model, stop downloading it, or delete it from this computer. */
  | { type: 'download-model' }
  | { type: 'cancel-download' }
  | { type: 'delete-model' }
  | { type: 'remember'; fact: string }
  | { type: 'forget'; fact: string }
  | { type: 'cancel-reminder'; id: string }
  | { type: 'brief-now' }
  | { type: 'choose-picture' }
  | { type: 'open'; what: 'settings-file' | 'data-folder' | 'memory-file' | 'console' | 'openai-console' | 'groq-console' }
  /** While a new shortcut is typed, the current ones are let go, so pressing them is seen here. */
  | { type: 'capture-keys'; on: boolean };

export interface SettingsReply {
  ok: boolean;
  /** What happened or what went wrong, in a sentence. */
  message?: string;
  state: SettingsState;
}

/** Pictures for the Look choices, as data: URLs by look id. Zuzu's colours have none. */
export type LookPreviews = Record<string, string>;

/** What the main process tells the settings window. */
export type SettingsEvent =
  /** Something changed elsewhere (the menu, the bubble); ask for the state again. */
  | { type: 'changed' }
  | { type: 'show'; section: SettingsSection }
  /** Progress while a voice or speech model downloads; null when done. */
  | { type: 'status'; text: string | null }
  /** Something finished or failed by itself (a download): shown for a moment. */
  | { type: 'notice'; text: string; ok: boolean };

/** The API the preload script exposes to the windows as `window.buddy`. */
export interface BuddyApi {
  // Pet window
  petHover(over: boolean): void;
  petClick(): void;
  petDragStart(): void;
  petDragEnd(): void;
  petMenu(): void;
  onPetView(cb: (view: PetView) => void): void;
  onPetEyes(cb: (x: number, y: number) => void): void;
  onPetCue(cb: (cue: PetCue) => void): void;
  /** A data: URL of the user's own picture to show instead of Zuzu, or null for Zuzu. */
  onPetImage(cb: (dataUrl: string | null) => void): void;
  /** Zuzu's colour theme: sunset (the default), sky, purple, mint, bubblegum or sunny. */
  onPetTheme(cb: (theme: string) => void): void;

  // Chat window
  chatReady(): void;
  send(text: string): void;
  stop(): void;
  newChat(): void;
  hideChat(): void;
  answerPermission(id: string, decision: PermissionDecision): void;
  openExternal(url: string): void;
  /** Opens the settings window. */
  openSettings(): void;
  /** Starts downloading the built-in model (the setup card's button). */
  downloadBrain(): void;
  setSpeaking(speaking: boolean): void;
  /** Whether replies are read aloud (the speaker button), so the settings window can show it. */
  voiceState(on: boolean): void;
  setListening(listening: boolean): void;
  /** Snooze a reminder that was shown for 10 minutes, or mark it done. */
  reminderAction(id: string, action: 'snooze' | 'done'): void;
  /** Put text on the clipboard (the Copy button under a reply). */
  copyText(text: string): void;
  transcribe(pcm: Float32Array): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /**
   * A phrase heard while listening for the name (mono, 16 kHz). If it starts with the name,
   * the bubble opens; `request` is what was said after the name, if it was a whole request.
   */
  wakeCheck(pcm: Float32Array): Promise<{ heard: false } | { heard: true; request: string | null }>;
  /** Start loading the neural voice so the first reply is not delayed. */
  prepareVoice(): void;
  /** One sentence in, mono audio out. */
  speakNeural(
    text: string,
  ): Promise<{ ok: true; pcm: Float32Array; sampleRate: number } | { ok: false; error: string }>;
  onChatEvent(cb: (event: ChatEvent) => void): void;

  // Settings window
  settings(request: SettingsRequest): Promise<SettingsReply>;
  lookPreviews(): Promise<LookPreviews>;
  /** A short sample of a voice, for the Try button. */
  voiceSample(
    voice: string,
  ): Promise<{ ok: true; pcm: Float32Array; sampleRate: number } | { ok: false; error: string }>;
  onSettingsEvent(cb: (event: SettingsEvent) => void): void;
}
