// The settings window: every choice in one place. The page never sees the API key, and the
// main process checks each change before saving it (in the settings file or choices.json).
import type {
  Choice,
  KeyBrain,
  LookChoice,
  LookPreviews,
  SettingChange,
  SettingsReply,
  SettingsRequest,
  SettingsSection,
  SettingsState,
} from '../shared/types';

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const SVG_NS = 'http://www.w3.org/2000/svg';
function icon(...paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
const CROSS = 'M6 6l12 12M18 6L6 18';
const PLUS = 'M12 5v14M5 12h14';

function button(label: string, kind = ''): HTMLButtonElement {
  const b = make('button', `btn ${kind}`.trim(), label);
  b.type = 'button';
  return b;
}

/** Same rule as the main process, so a mis-paste is caught before anything is sent. */
const looksLikeKey = (key: string): boolean => /^[A-Za-z0-9._-]{20,400}$/.test(key);

// ---------- state ----------

let state: SettingsState | null = null;
const updaters: Array<(s: SettingsState) => void> = [];

/** Runs now (if the settings are known) and whenever they change. */
function onState(update: (s: SettingsState) => void): void {
  updaters.push(update);
  if (state) update(state);
}

function apply(next: SettingsState): void {
  state = next;
  document.title = `${next.name} settings`;
  for (const update of updaters) update(next);
  if (next.pictureVersion !== previewsFor) void loadPreviews(next.pictureVersion);
}

/** Sends a request; the answer always carries the settings as they now are. */
async function ask(request: SettingsRequest, quiet = false): Promise<SettingsReply | null> {
  try {
    const reply = await window.buddy.settings(request);
    apply(reply.state);
    if (reply.message && (!reply.ok || !quiet)) toast(reply.message, reply.ok ? 'ok' : 'bad');
    return reply;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'bad');
    return null;
  }
}

const change = (c: SettingChange): Promise<SettingsReply | null> => ask({ type: 'set', change: c });

let refreshTimer = 0;
function refreshSoon(): void {
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => void ask({ type: 'get' }, true), 120);
}

/** Disables the buttons (and can relabel the first) while something slow runs. */
async function busy<T>(buttons: HTMLButtonElement[], work: () => Promise<T>, label?: string): Promise<T> {
  const first = buttons[0];
  const before = first?.textContent ?? '';
  for (const b of buttons) b.disabled = true;
  if (label && first) first.textContent = label;
  try {
    return await work();
  } finally {
    for (const b of buttons) b.disabled = false;
    if (label && first) first.textContent = before;
  }
}

// ---------- messages ----------

const toastEl = byId<HTMLElement>('toast');
let toastTimer = 0;

function toast(text: string, kind: 'ok' | 'bad' = 'ok'): void {
  toastEl.textContent = text;
  toastEl.className = `toast ${kind}`;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), kind === 'bad' ? 8000 : 4000);
}

const statusEl = byId<HTMLElement>('status');
function setStatus(text: string | null): void {
  statusEl.textContent = text ?? '';
  statusEl.hidden = !text;
}

// ---------- building blocks ----------

interface Row {
  el: HTMLElement;
  title: HTMLElement;
  desc: HTMLElement;
  control: HTMLElement;
  /** Full width, under the title and the controls. */
  body: HTMLElement;
}

function card(parent: HTMLElement, title: string, desc = ''): Row {
  const el = make('div', 'card row');
  const text = make('div', 'text');
  const h = make('h3', undefined, title);
  const p = make('p', undefined, desc);
  p.hidden = !desc;
  text.append(h, p);
  const control = make('div', 'control');
  const body = make('div', 'body');
  el.append(text, control, body);
  parent.append(el);
  return { el, title: h, desc: p, control, body };
}

function setDesc(row: Row, text: string): void {
  row.desc.textContent = text;
  row.desc.hidden = !text;
}

function toggle(row: Row, label: string, get: (s: SettingsState) => boolean, set: (on: boolean) => void): HTMLInputElement {
  const wrap = make('label', 'switch');
  const stateText = make('span', 'state');
  const input = make('input');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', label);
  wrap.append(stateText, input, make('span', 'track'));
  const show = (): void => {
    stateText.textContent = input.checked ? 'On' : 'Off';
  };
  input.addEventListener('change', () => {
    show();
    set(input.checked);
  });
  onState((s) => {
    input.checked = get(s);
    show();
  });
  row.control.append(wrap);
  return input;
}

/** Fills a list box, grouping options that share a group; rebuilt only when the options change. */
function fillSelect(select: HTMLSelectElement, choices: Choice[], value: string): void {
  const signature = JSON.stringify(choices);
  if (select.dataset.options !== signature) {
    select.replaceChildren();
    let group: HTMLOptGroupElement | null = null;
    for (const choice of choices) {
      const option = make('option', undefined, choice.label);
      option.value = choice.id;
      if (choice.group) {
        if (!group || group.label !== choice.group) {
          group = make('optgroup');
          group.label = choice.group;
          select.append(group);
        }
        group.append(option);
      } else {
        group = null;
        select.append(option);
      }
    }
    select.dataset.options = signature;
  }
  select.value = value;
}

function dropdown(
  row: Row,
  label: string,
  list: (s: SettingsState) => Choice[],
  get: (s: SettingsState) => string,
  set: (value: string) => void,
): HTMLSelectElement {
  const select = make('select');
  select.setAttribute('aria-label', label);
  select.addEventListener('change', () => set(select.value));
  onState((s) => fillSelect(select, list(s), get(s)));
  row.control.append(select);
  return select;
}

/** The note for whichever option is chosen. */
function choiceNote(row: Row, list: (s: SettingsState) => Choice[], get: (s: SettingsState) => string): void {
  const note = make('div', 'note');
  row.body.append(note);
  onState((s) => {
    note.textContent = list(s).find((c) => c.id === get(s))?.note ?? '';
    note.hidden = !note.textContent;
  });
}

// ---------- General ----------

interface KeyInfo {
  title: string;
  /** How the key starts, for the hint when a paste looks wrong. */
  starts: string;
  where: string;
  open: 'console' | 'openai-console' | 'groq-console';
  link: string;
  desc(name: string): string;
  modelKey: 'model' | 'openaiModel' | 'groqModel';
  models(s: SettingsState): Choice[];
  model(s: SettingsState): string;
  modelDesc: string;
}

const KEY_INFO: Record<KeyBrain, KeyInfo> = {
  groq: {
    title: 'Groq key',
    starts: 'gsk_',
    where: 'console.groq.com',
    open: 'groq-console',
    link: 'Get a free key at console.groq.com',
    desc: (name) =>
      `${name} thinks with Groq. A key is free: sign up at console.groq.com and press Create API Key. ` +
      `The free plan allows a set amount each minute and each day; when Groq asks ${name} to wait, it does. ` +
      'The key is kept in the settings file on this computer and is only sent to Groq.',
    modelKey: 'groqModel',
    models: (s) => s.groqModels,
    model: (s) => s.groqModel,
    modelDesc: 'Which model Groq runs for you. You can change it at any time.',
  },
  claude: {
    title: 'Claude API key',
    starts: 'sk-ant-',
    where: 'the Claude Console',
    open: 'console',
    link: 'Get a key in the Claude Console',
    desc: (name) =>
      `${name} thinks with Claude. The key is kept in the settings file on this computer and is only sent to the Claude API. ` +
      'What it uses is billed to that Claude Console account.',
    modelKey: 'model',
    models: (s) => s.models,
    model: (s) => s.model,
    modelDesc: 'Which Claude model answers. You can change it at any time.',
  },
  openai: {
    title: 'OpenAI API key',
    starts: 'sk-',
    where: 'platform.openai.com',
    open: 'openai-console',
    link: 'Get a key at platform.openai.com',
    desc: (name) =>
      `${name} thinks with GPT. The key is kept in the settings file on this computer and is only sent to OpenAI. ` +
      'What it uses is billed to that OpenAI account.',
    modelKey: 'openaiModel',
    models: (s) => s.openaiModels,
    model: (s) => s.openaiModel,
    modelDesc: 'Which GPT model answers. You can change it at any time.',
  },
};

/** The key and model cards for a brain that takes a key; shown while that brain is chosen. */
function buildKeyCards(sec: HTMLElement, which: KeyBrain): void {
  const info = KEY_INFO[which];
  const key = card(sec, info.title);
  const pill = make('span', 'pill');
  key.title.append(pill);
  const keyLine = make('div', 'line');
  const keyInput = make('input', 'text grow');
  keyInput.type = 'password';
  keyInput.autocomplete = 'off';
  keyInput.spellcheck = false;
  keyInput.setAttribute('aria-label', info.title);
  const save = button('Save', 'primary');
  keyLine.append(keyInput, save);
  const checkLine = make('div', 'line');
  const check = button('Check the key');
  const getKey = button(info.link, 'quiet');
  checkLine.append(check, getKey);
  key.body.append(keyLine, checkLine);

  const saveKey = async (): Promise<void> => {
    const value = keyInput.value.trim();
    if (!value) {
      toast('Paste the key first.', 'bad');
      keyInput.focus();
      return;
    }
    const bare = value.replace(/^(?:ANTHROPIC_API_KEY|OPENAI_API_KEY|GROQ_API_KEY)\s*=\s*/, '').replace(/^["']|["']$/g, '');
    if (!looksLikeKey(bare)) {
      toast(`That does not look like a key. Copy the whole key from ${info.where}: it starts with ${info.starts} and has no spaces.`, 'bad');
      return;
    }
    // Not kept in the page longer than needed.
    keyInput.value = '';
    await busy([save, check], () => ask({ type: 'set-key', brain: which, key: bare }), 'Saving…');
  };
  save.addEventListener('click', () => void saveKey());
  keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void saveKey();
  });
  check.addEventListener('click', () => void busy([check, save], () => ask({ type: 'check', brain: which }), 'Checking…'));
  getKey.addEventListener('click', () => void ask({ type: 'open', what: info.open }, true));

  const model = card(sec, 'Model', info.modelDesc);
  dropdown(model, 'Model', info.models, info.model, (value) => void change({ key: info.modelKey, value }));
  choiceNote(model, info.models, info.model);

  onState((s) => {
    const chosen = s.brain === which;
    key.el.hidden = !chosen;
    model.el.hidden = !chosen;
    const has = s.keys[which];
    pill.textContent = has ? 'Saved' : 'Missing';
    pill.className = `pill ${has ? 'ok' : 'warn'}`;
    keyInput.placeholder = has ? 'Paste a new key to replace the saved one' : `Paste your key here (${info.starts}…)`;
    setDesc(key, info.desc(s.name));
  });
}

/** The model that runs on this computer: download it, stop the download, or delete it. */
function buildLocalCard(sec: HTMLElement): void {
  const local = card(sec, 'Built-in brain');
  const pill = make('span', 'pill');
  local.title.append(pill);
  const line = make('div', 'line');
  const download = button('Download', 'primary');
  const stop = button('Stop the download');
  const remove = button('Delete from this computer', 'quiet');
  line.append(download, stop, remove);
  local.body.append(line);

  download.addEventListener('click', () => void busy([download], () => ask({ type: 'download-model' }), 'Starting…'));
  stop.addEventListener('click', () => void ask({ type: 'cancel-download' }, true));
  // Deleting means downloading it again to use it, so it takes a second click.
  let armed = 0;
  remove.addEventListener('click', () => {
    if (!armed) {
      remove.textContent = 'Click again to delete it';
      armed = window.setTimeout(() => {
        armed = 0;
        remove.textContent = 'Delete from this computer';
      }, 4000);
      return;
    }
    window.clearTimeout(armed);
    armed = 0;
    remove.textContent = 'Delete from this computer';
    void ask({ type: 'delete-model' });
  });

  onState((s) => {
    local.el.hidden = s.brain !== 'local';
    const l = s.local;
    pill.textContent = l.downloaded ? 'Ready' : l.download ? 'Downloading' : 'Not downloaded';
    pill.className = `pill ${l.downloaded ? 'ok' : 'warn'}`;
    download.hidden = l.downloaded || Boolean(l.download);
    if (!download.disabled) download.textContent = `Download (${l.size})`;
    stop.hidden = !l.download;
    remove.hidden = !l.downloaded;
    const where = l.device ? ` It runs on ${l.device === 'processor' ? 'the processor' : l.device}.` : '';
    setDesc(
      local,
      `${s.name} thinks with a model that runs on this computer: it is free, what you say stays here, and it works without the internet. ` +
        `It is slower than the others and cannot search the web or see the screen. ${l.about}` +
        (l.downloaded ? where : ` It is a one-time download of ${l.size}.`),
    );
  });
}

function buildGeneral(sec: HTMLElement): void {
  const brain = card(sec, 'Brain', 'Who does the thinking. You can switch at any time; a new chat starts when you do.');
  dropdown(brain, 'Brain', (s) => s.brains, (s) => s.brain, (value) => void change({ key: 'brain', value }));
  choiceNote(brain, (s) => s.brains, (s) => s.brain);

  buildLocalCard(sec);
  for (const which of ['groq', 'claude', 'openai'] as const) buildKeyCards(sec, which);

  const name = card(sec, 'Name');

  const nameInput = make('input', 'text name');
  nameInput.maxLength = 24;
  nameInput.dir = 'auto';
  nameInput.setAttribute('aria-label', 'Name');
  const nameSave = button('Save');
  name.control.append(nameInput, nameSave);
  const saveName = (): void => {
    const value = nameInput.value.trim();
    if (!value || value === state?.name) return;
    void change({ key: 'name', value });
  };
  nameSave.addEventListener('click', saveName);
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveName();
  });
  onState((s) => {
    if (document.activeElement !== nameInput) nameInput.value = s.name;
    setDesc(name, `What the character is called.${s.lite ? '' : ' It answers to this name when it listens for it.'}`);
  });
}

// ---------- Character ----------

let previews: LookPreviews = {};
let previewsFor = -1;

async function loadPreviews(version: number): Promise<void> {
  previewsFor = version;
  try {
    previews = await window.buddy.lookPreviews();
  } catch {
    previews = {};
  }
  if (state) for (const update of updaters) update(state);
}

function lookPicture(choice: Pick<LookChoice, 'id' | 'kind'>): HTMLElement {
  const pic = make('span', 'pic');
  if (choice.kind === 'theme') {
    pic.append(make('span', `blob theme-${choice.id.slice('theme:'.length)}`));
  } else if (previews[choice.id]) {
    const img = make('img');
    img.src = previews[choice.id];
    img.alt = '';
    pic.append(img);
  }
  return pic;
}

function renderLooks(body: HTMLElement, s: SettingsState): void {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.look : undefined;
  body.replaceChildren();
  const groups: Array<[string, LookChoice['kind'][]]> = [
    [`${s.name}'s colours`, ['theme']],
    ['Characters', ['character']],
    ['Your own picture', ['picture']],
  ];
  for (const [title, kinds] of groups) {
    const grid = make('div', 'looks');
    for (const choice of s.looks.filter((l) => kinds.includes(l.kind))) {
      const tile = make('button', 'look');
      tile.type = 'button';
      tile.dataset.look = choice.id;
      tile.setAttribute('aria-pressed', String(choice.id === s.look));
      tile.append(lookPicture(choice), make('span', undefined, choice.label));
      tile.addEventListener('click', () => {
        if (choice.id !== state?.look) void change({ key: 'look', value: choice.id });
      });
      grid.append(tile);
    }
    if (kinds.includes('picture')) {
      const add = make('button', 'look');
      add.type = 'button';
      add.dataset.look = 'choose';
      const pic = make('span', 'pic');
      const plus = make('span', 'add');
      plus.append(icon(PLUS));
      pic.append(plus);
      add.append(pic, make('span', undefined, s.looks.some((l) => l.kind === 'picture') ? 'Another picture…' : 'Choose a picture…'));
      add.addEventListener('click', () => void ask({ type: 'choose-picture' }));
      grid.append(add);
    }
    body.append(make('div', 'sub', title), grid);
  }
  if (focused) body.querySelector<HTMLElement>(`[data-look="${CSS.escape(focused)}"]`)?.focus();
}

function segmented(container: HTMLElement, choices: Choice[], value: string, set: (value: string) => void): void {
  const focused = document.activeElement instanceof HTMLElement && container.contains(document.activeElement);
  container.replaceChildren();
  for (const choice of choices) {
    const b = make('button', undefined, choice.label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(choice.id === value));
    b.addEventListener('click', () => {
      if (choice.id !== value) set(choice.id);
    });
    container.append(b);
    if (focused && choice.id === value) b.focus();
  }
}

function buildCharacter(sec: HTMLElement): void {
  const look = card(sec, 'Look');
  onState((s) => {
    setDesc(
      look,
      `${s.name} in another colour, a different character, or a picture of your own. ` +
        'For your own, a PNG with a see-through background looks best.',
    );
    renderLooks(look.body, s);
  });

  const walk = card(sec, 'Walking', 'How the character moves along the bottom of the screen.');
  const group = make('div', 'segmented');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Walking');
  walk.body.append(group);
  onState((s) => segmented(group, s.walkModes, s.walk, (value) => void change({ key: 'walk', value })));
}

// ---------- Voice and listening ----------

let audioCtx: AudioContext | null = null;

async function tryVoice(voice: string, tryButton: HTMLButtonElement): Promise<void> {
  const sample = `Hi, I'm ${state?.name ?? 'your buddy'}. This is how I sound.`;
  if (voice === 'windows') {
    if (!('speechSynthesis' in window)) {
      toast('There are no Windows voices here.', 'bad');
      return;
    }
    const utterance = new SpeechSynthesisUtterance(sample);
    const english = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith('en'));
    if (english) {
      utterance.voice = english;
      utterance.lang = english.lang;
    }
    speechSynthesis.cancel();
    speechSynthesis.speak(utterance);
    return;
  }
  await busy(
    [tryButton],
    async () => {
      const result = await window.buddy.voiceSample(voice);
      if (!result.ok) {
        toast(result.error, 'bad');
        return;
      }
      audioCtx ??= new AudioContext();
      if (audioCtx.state === 'suspended') await audioCtx.resume();
      const buffer = audioCtx.createBuffer(1, result.pcm.length, result.sampleRate);
      buffer.copyToChannel(new Float32Array(result.pcm), 0);
      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(audioCtx.destination);
      source.start();
    },
    'Getting it ready…',
  );
}

function buildVoice(sec: HTMLElement): void {
  const read = card(sec, 'Read replies aloud', 'The same as the speaker button in the bubble.');
  toggle(read, 'Read replies aloud', (s) => s.readAloud, (value) => void change({ key: 'readAloud', value }));

  const voice = card(
    sec,
    'Voice',
    'English replies are read by a natural voice that runs on this computer; it is downloaded the first time (about 310 MB). ' +
      'Other languages use the voices installed in Windows.',
  );
  const voiceSelect = dropdown(voice, 'Voice', (s) => s.voices, (s) => s.voice, (value) => void change({ key: 'voice', value }));
  const tryIt = button('Try it');
  voice.control.append(tryIt);
  tryIt.addEventListener('click', () => void tryVoice(voiceSelect.value, tryIt));

  const typing = card(
    sec,
    'Speak instead of typing',
    'Click in the message box and press the Windows key and H: Windows types what you say. This is part of Windows, and it uses the internet.',
  );

  const stt = card(sec, 'Speech recognition', 'Turns what you say into text, on this computer: for the microphone button and for listening for the name.');
  dropdown(stt, 'Speech recognition model', (s) => s.sttModels, (s) => s.sttModel, (value) => void change({ key: 'sttModel', value }));
  choiceNote(stt, (s) => s.sttModels, (s) => s.sttModel);

  const language = card(sec, 'The language you speak', 'Telling it which language makes it more accurate.');
  dropdown(
    language,
    'The language you speak',
    (s) => [{ id: '', label: 'Find out each time' }, ...s.sttLanguages],
    (s) => s.sttLanguage,
    (value) => void change({ key: 'sttLanguage', value }),
  );

  const wake = card(sec, 'Listen for the name');
  toggle(wake, 'Listen for the name', (s) => s.wake, (value) => void change({ key: 'wake', value }));
  onState((s) => {
    wake.title.textContent = `Listen for “${s.name}”`;
    setDesc(
      wake,
      `Say “${s.name}” and then your question, from anywhere in the room. What it hears is turned into text on this computer, ` +
        'and only what starts with the name is sent to Claude. Not while the screen is locked or the character is hidden.',
    );
    // Lite has only the Windows voices and no speech recognition.
    byId('nav-voice').textContent = s.lite ? 'Voice' : 'Voice and listening';
    byId('title-voice').textContent = s.lite ? 'Voice' : 'Voice and listening';
    if (s.lite) setDesc(voice, 'Replies are read by the voices installed in Windows.');
    voiceSelect.hidden = s.lite;
    typing.el.hidden = !s.lite;
    for (const row of [stt, language, wake]) row.el.hidden = s.lite;
  });
}

// ---------- Every day ----------

function friendlyDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  const day = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'yesterday';
  return day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

const REPEATS: Record<string, string> = { daily: 'every day', weekdays: 'weekdays', weekly: 'every week' };

function renderReminders(list: HTMLElement, s: SettingsState): void {
  list.replaceChildren();
  if (s.reminders.length === 0) {
    list.append(make('div', 'empty', 'No reminders right now.'));
    return;
  }
  for (const r of s.reminders) {
    const li = make('li');
    const what = make('span', 'what', r.text);
    what.dir = 'auto';
    li.append(make('span', 'when', r.when.charAt(0).toUpperCase() + r.when.slice(1)), what);
    if (REPEATS[r.repeat]) li.append(make('span', 'repeat', REPEATS[r.repeat]));
    const x = make('button', 'x');
    x.type = 'button';
    x.title = 'Cancel this reminder';
    x.setAttribute('aria-label', `Cancel the reminder: ${r.text}`);
    x.append(icon(CROSS));
    x.addEventListener('click', () => void ask({ type: 'cancel-reminder', id: r.id }));
    li.append(x);
    list.append(li);
  }
}

function buildDaily(sec: HTMLElement): void {
  const brief = card(
    sec,
    'Morning briefing',
    'The first time you are at the computer between 5 in the morning and noon: the date, your reminders for the day, ' +
      'the weather and a few headlines.',
  );
  toggle(brief, 'Morning briefing', (s) => s.briefing, (value) => void change({ key: 'briefing', value }));
  const briefLine = make('div', 'line');
  const now = button('Brief me now');
  const last = make('span', 'note');
  briefLine.append(now, last);
  brief.body.append(briefLine);
  now.addEventListener('click', () => void ask({ type: 'brief-now' }));
  onState((s) => {
    last.textContent = s.lastBriefing ? `Last one: ${friendlyDate(s.lastBriefing)}.` : '';
  });

  const translate = card(sec, 'Translate to', 'The language Translate turns English text into, for text you copy and ask about.');
  dropdown(
    translate,
    'Translate to',
    (s) => [{ id: '', label: s.translateAuto ? `Automatic (${s.translateAuto})` : 'Ask me each time' }, ...s.translateLanguages],
    (s) => s.translateTo,
    (value) => void change({ key: 'translateTo', value }),
  );

  const start = card(sec, 'Start with Windows', 'Starts when you sign in, so the character is there every day.');
  toggle(start, 'Start with Windows', (s) => s.startWithWindows === true, (value) => void change({ key: 'startWithWindows', value }));
  onState((s) => {
    start.el.hidden = s.startWithWindows === null;
  });

  const reminders = card(
    sec,
    'Reminders',
    'To add one, ask in the bubble: “remind me at 4 to call the bank”, or “every weekday at 9 to stretch”.',
  );
  reminders.el.classList.add('gap');
  const list = make('ul', 'list');
  reminders.body.append(list);
  onState((s) => renderReminders(list, s));
}

// ---------- Shortcuts ----------

type HotkeyKey = 'hotkey' | 'clipHotkey';

let capturing: { which: HotkeyKey; keys: HTMLElement; button: HTMLButtonElement } | null = null;

const isOff = (accelerator: string): boolean => !accelerator || accelerator.toLowerCase() === 'none';

function showKeys(keys: HTMLElement, accelerator: string): void {
  keys.className = 'keys';
  keys.replaceChildren();
  if (isOff(accelerator)) {
    keys.append(make('span', 'off', 'Off'));
    return;
  }
  accelerator.split('+').forEach((part, i) => {
    if (i > 0) keys.append(make('span', 'plus', '+'));
    keys.append(make('kbd', undefined, part.replace(/^(CommandOrControl|CmdOrCtrl|Control)$/i, 'Ctrl').replace(/^Super$/, 'Win')));
  });
}

/** The keys pressed, as an Electron accelerator; null while only Ctrl, Alt or Shift are down. */
function acceleratorFrom(e: KeyboardEvent): string | 'needs-modifier' | null {
  const code = e.code;
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1\d|2[0-4])$/.test(code)) key = code;
  else if (code === 'Space') key = 'Space';
  else if (/^Arrow(Up|Down|Left|Right)$/.test(code)) key = code.slice(5);
  else if (['Home', 'End', 'PageUp', 'PageDown', 'Insert'].includes(code)) key = code;
  if (!key) return null;
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return 'needs-modifier';
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Control');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Super');
  return [...parts, key].join('+');
}

async function startCapture(which: HotkeyKey, keys: HTMLElement, changeButton: HTMLButtonElement): Promise<void> {
  if (capturing) await endCapture();
  capturing = { which, keys, button: changeButton };
  keys.replaceChildren('Press the new keys…');
  keys.className = 'keys capturing';
  changeButton.textContent = 'Cancel';
  // The shortcuts are let go meanwhile, or pressing the current one would open the bubble.
  await window.buddy.settings({ type: 'capture-keys', on: true }).catch(() => undefined);
}

async function endCapture(): Promise<void> {
  if (!capturing) return;
  capturing.button.textContent = 'Change';
  capturing = null;
  await ask({ type: 'capture-keys', on: false }, true);
}

document.addEventListener(
  'keydown',
  (e) => {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      void endCapture();
      return;
    }
    const accelerator = acceleratorFrom(e);
    if (accelerator === 'needs-modifier') {
      capturing.keys.replaceChildren('Hold Ctrl or Alt as well…');
      return;
    }
    if (!accelerator) return;
    const { which, button: changeButton } = capturing;
    changeButton.textContent = 'Change';
    capturing = null;
    // Saving it also takes the shortcuts back up.
    void change({ key: which, value: accelerator });
  },
  true,
);
window.addEventListener('blur', () => void endCapture());

function shortcutRow(sec: HTMLElement, which: HotkeyKey, title: string): Row {
  const row = card(sec, title);
  const keys = make('span', 'keys');
  const changeButton = button('Change');
  const off = button('Turn off', 'quiet');
  row.control.append(keys, changeButton, off);
  const warning = make('div', 'note warn-text');
  row.body.append(warning);
  changeButton.addEventListener('click', () => {
    if (capturing?.which === which) void endCapture();
    else void startCapture(which, keys, changeButton);
  });
  off.addEventListener('click', () => void change({ key: which, value: 'none' }));
  onState((s) => {
    if (capturing?.which === which) return;
    const accelerator = which === 'hotkey' ? s.hotkey : s.clipHotkey;
    const works = which === 'hotkey' ? s.hotkeyWorks : s.clipHotkeyWorks;
    showKeys(keys, accelerator);
    off.hidden = isOff(accelerator);
    warning.textContent = works ? '' : 'Windows or another app already uses these keys, so this shortcut does not work. Choose others.';
    warning.hidden = works;
  });
  return row;
}

function buildShortcuts(sec: HTMLElement): void {
  const intro = make('p', 'note', 'These work from any app. Press Change, then press the new keys together. Esc cancels.');
  sec.append(intro);
  const talk = shortcutRow(sec, 'hotkey', 'Open and close the bubble');
  const clip = shortcutRow(sec, 'clipHotkey', 'Ask about copied text');
  onState((s) => {
    setDesc(talk, `Talk to ${s.name} from anywhere.`);
    setDesc(clip, 'Copy some text first, then press these to translate, fix, summarize or answer it.');
  });
}

// ---------- Memory ----------

function renderFacts(list: HTMLElement, facts: string[]): void {
  list.replaceChildren();
  if (facts.length === 0) {
    list.append(make('div', 'empty', 'Nothing yet. Tell me about yourself in the bubble, or add something above.'));
    return;
  }
  for (const fact of facts) {
    const li = make('li');
    const what = make('span', 'what', fact);
    what.dir = 'auto';
    const x = make('button', 'x');
    x.type = 'button';
    x.title = 'Forget this';
    x.setAttribute('aria-label', `Forget: ${fact}`);
    x.append(icon(CROSS));
    x.addEventListener('click', () => void ask({ type: 'forget', fact }));
    li.append(what, x);
    list.append(li);
  }
}

function buildMemory(sec: HTMLElement): void {
  const add = card(sec, 'Remember something');
  const line = make('div', 'line');
  const input = make('input', 'text grow');
  input.maxLength = 300;
  input.dir = 'auto';
  input.placeholder = 'For example: My sister is called Dana';
  input.setAttribute('aria-label', 'Something to remember');
  const remember = button('Remember', 'primary');
  line.append(input, remember);
  add.body.append(line);
  const doAdd = async (): Promise<void> => {
    const fact = input.value.trim();
    if (!fact) {
      input.focus();
      return;
    }
    const reply = await ask({ type: 'remember', fact });
    if (reply?.ok) input.value = '';
  };
  remember.addEventListener('click', () => void doAdd());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void doAdd();
  });

  const known = card(sec, 'What I remember');
  const open = button('Open the file', 'quiet');
  known.control.append(open);
  open.addEventListener('click', () => void ask({ type: 'open', what: 'memory-file' }, true));
  const list = make('ul', 'list');
  known.body.append(list);
  onState((s) => {
    setDesc(
      add,
      `${s.name} sees this list with every message, so it knows these things in every chat. Passwords, keys and card numbers are never kept.`,
    );
    known.title.textContent = s.memory.length ? `What I remember (${s.memory.length})` : 'What I remember';
    setDesc(known, s.memory.length ? 'Oldest first.' : '');
    renderFacts(list, s.memory);
  });
}

// ---------- About ----------

function buildAbout(sec: HTMLElement): void {
  const about = card(sec, 'Desktop Buddy');
  onState((s) => {
    about.title.textContent = s.title;
    setDesc(about, `Version ${s.version}, ${s.installed ? 'the installed app' : 'run from the project folder'}.`);
  });

  const file = card(sec, 'Settings file', 'Most of these pages are saved here. You can also change it by hand.');
  const filePath = make('code', 'path');
  file.body.append(filePath);
  const openFile = button('Open');
  file.control.append(openFile);
  openFile.addEventListener('click', () => void ask({ type: 'open', what: 'settings-file' }, true));

  const data = card(sec, 'Data folder');
  const dataPath = make('code', 'path');
  data.body.append(dataPath);
  const openData = button('Open');
  data.control.append(openData);
  openData.addEventListener('click', () => void ask({ type: 'open', what: 'data-folder' }, true));

  onState((s) => {
    setDesc(
      data,
      s.lite
        ? 'Memory, reminders, your picture and the other choices. The full Desktop Buddy uses the same folder.'
        : 'Memory, reminders, your picture, the other choices, and the downloaded voice and speech models.',
    );
    filePath.textContent = s.settingsFile;
    dataPath.textContent = s.dataFolder;
  });
}

// ---------- the side bar ----------

const SECTIONS: SettingsSection[] = ['general', 'character', 'voice', 'daily', 'shortcuts', 'memory', 'about'];
const isSection = (value: unknown): value is SettingsSection => SECTIONS.includes(value as SettingsSection);

function show(section: SettingsSection): void {
  if (capturing) void endCapture();
  for (const s of SECTIONS) byId(`sec-${s}`).hidden = s !== section;
  for (const nav of document.querySelectorAll<HTMLButtonElement>('.nav')) {
    if (nav.dataset.section === section) nav.setAttribute('aria-current', 'page');
    else nav.removeAttribute('aria-current');
  }
  byId('main').scrollTop = 0;
}

for (const nav of document.querySelectorAll<HTMLButtonElement>('.nav')) {
  nav.addEventListener('click', () => {
    if (isSection(nav.dataset.section)) show(nav.dataset.section);
  });
}

const brandPic = byId<HTMLElement>('brand-pic');
const brandName = byId<HTMLElement>('brand-name');
onState((s) => {
  brandName.textContent = s.name;
  const look = s.looks.find((l) => l.id === s.look);
  brandPic.replaceChildren(...(look ? lookPicture(look).childNodes : []));
});

// ---------- start ----------

buildGeneral(byId('sec-general'));
buildCharacter(byId('sec-character'));
buildVoice(byId('sec-voice'));
buildDaily(byId('sec-daily'));
buildShortcuts(byId('sec-shortcuts'));
buildMemory(byId('sec-memory'));
buildAbout(byId('sec-about'));

window.buddy.onSettingsEvent((event) => {
  switch (event.type) {
    case 'changed':
      refreshSoon();
      break;
    case 'show':
      show(event.section);
      break;
    case 'status':
      setStatus(event.text);
      break;
    case 'notice':
      toast(event.text, event.ok ? 'ok' : 'bad');
      break;
  }
});
// Coming back to the window after using the menu or the bubble: show what changed there.
window.addEventListener('focus', refreshSoon);

const wanted = new URLSearchParams(location.search).get('section');
show(isSection(wanted) ? wanted : 'general');
void ask({ type: 'get' }, true);
