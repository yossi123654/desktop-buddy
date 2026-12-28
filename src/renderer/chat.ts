// The chat bubble: shows the conversation, the steps the character takes,
// the "may I?" cards, and handles typing, the microphone and reading aloud.
import type { BrainSetup, ChatEvent, PermissionDecision } from '../shared/types';

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const log = byId<HTMLElement>('log');
const input = byId<HTMLTextAreaElement>('input');
const note = byId<HTMLElement>('note');
const nameEl = byId<HTMLElement>('name');
const hintEl = byId<HTMLElement>('hint');
const btnSend = byId<HTMLButtonElement>('btn-send');
const btnMic = byId<HTMLButtonElement>('btn-mic');
const btnVoice = byId<HTMLButtonElement>('btn-voice');
const btnNew = byId<HTMLButtonElement>('btn-new');
const btnSettings = byId<HTMLButtonElement>('btn-settings');
const btnClose = byId<HTMLButtonElement>('btn-close');
const clipBox = byId<HTMLElement>('clip');

let botName = 'Buddy';
let busy = false;
/** What the chosen brain still needs (a download or a key), or null when it can answer. */
let setup: BrainSetup | null = null;
/** The shortcuts last reported as taken, so the note about them is shown once. */
let failedHotkeys = '';
let clipHotkey: string | null = null;
/** The language "Translate" turns English into; null = ask. */
let translateTo: string | null = null;

// ---------- small markdown renderer (builds DOM nodes, never raw HTML) ----------

const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])|(\*[^*\s][^*\n]*\*)/g;

function link(url: string, label: string): HTMLAnchorElement {
  const a = make('a', undefined, label);
  a.href = url;
  a.title = url;
  a.addEventListener('click', (e) => {
    e.preventDefault();
    window.buddy.openExternal(url);
  });
  return a;
}

function inline(text: string, parent: HTMLElement): void {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const start = m.index ?? 0;
    if (start > last) parent.append(text.slice(last, start));
    const token = m[0];
    if (m[1]) parent.append(make('code', undefined, token.slice(1, -1)));
    else if (m[2]) parent.append(make('strong', undefined, token.slice(2, -2)));
    else if (m[3]) {
      const split = token.lastIndexOf('](');
      parent.append(link(token.slice(split + 2, -1), token.slice(1, split)));
    } else if (m[4]) parent.append(link(token, token.replace(/^https?:\/\/(www\.)?/, '')));
    else parent.append(make('em', undefined, token.slice(1, -1)));
    last = start + token.length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

function renderBlocks(src: string, into: HTMLElement): void {
  let paragraph: HTMLParagraphElement | null = null;
  let list: HTMLUListElement | HTMLOListElement | null = null;

  for (const line of src.split('\n')) {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);

    if (!line.trim()) {
      paragraph = null;
      list = null;
    } else if (bullet || numbered) {
      const wanted = bullet ? 'UL' : 'OL';
      if (!list || list.tagName !== wanted) {
        list = make(bullet ? 'ul' : 'ol');
        into.append(list);
      }
      const item = make('li');
      inline((bullet ?? numbered)![1], item);
      list.append(item);
      paragraph = null;
    } else if (heading) {
      const p = make('p');
      const strong = make('strong');
      inline(heading[1], strong);
      p.append(strong);
      into.append(p);
      paragraph = null;
      list = null;
    } else {
      if (!paragraph) {
        paragraph = make('p');
        into.append(paragraph);
      } else {
        paragraph.append(make('br'));
      }
      inline(line, paragraph);
      list = null;
    }
  }
}

function renderMarkdown(src: string, into: HTMLElement): void {
  into.replaceChildren();
  src.split('```').forEach((part, i) => {
    if (i % 2 === 1) {
      const pre = make('pre');
      // Drop the language tag on the opening line.
      pre.append(make('code', undefined, part.replace(/^[^\n]*\n/, '').replace(/\n+$/, '')));
      into.append(pre);
    } else {
      renderBlocks(part, into);
    }
  });
}

// ---------- the conversation log ----------

interface Turn {
  el: HTMLElement;
  textEl: HTMLElement | null;
  raw: string;
  all: string;
  typing: HTMLElement | null;
  steps: Map<string, HTMLElement>;
  sources: Map<string, string>;
}

let turn: Turn | null = null;
const cards = new Map<string, HTMLElement>();
let renderQueued = false;

function nearBottom(): boolean {
  return log.scrollHeight - log.scrollTop - log.clientHeight < 80;
}
function scrollDown(force = false): void {
  if (force || nearBottom()) log.scrollTop = log.scrollHeight;
}
/** Runs a change that makes the log shorter (a note, the copied-text strip) without hiding its last lines. */
function keepBottom(change: () => void): void {
  const stick = nearBottom();
  change();
  if (stick) scrollDown(true);
}

function addUser(text: string, clipChars = 0): void {
  const el = make('div', 'msg user', text);
  el.dir = 'auto';
  if (clipChars > 0) {
    el.append(make('span', 'with-clip', `with the copied text (${clipChars.toLocaleString()} characters)`));
  }
  log.append(el);
  scrollDown(true);
}

/** Draw the current piece of text right now (it is normally drawn once per frame). */
function flushText(): void {
  if (turn?.textEl) renderMarkdown(turn.raw.trim(), turn.textEl);
}

function setTyping(on: boolean): void {
  if (!turn) return;
  turn.typing?.remove();
  turn.typing = null;
  if (on) {
    const dots = make('div', 'typing');
    dots.append(make('i'), make('i'), make('i'));
    turn.el.append(dots);
    turn.typing = dots;
  }
}

function startTurn(): Turn {
  const el = make('div', 'msg bot');
  log.append(el);
  turn = { el, textEl: null, raw: '', all: '', typing: null, steps: new Map(), sources: new Map() };
  return turn;
}

function currentTurn(): Turn {
  return turn ?? startTurn();
}

function appendText(delta: string): void {
  const t = currentTurn();
  const stick = nearBottom();
  setTyping(false);
  if (!t.textEl || t.el.lastElementChild !== t.textEl) {
    // Something (a step, a question) came after the previous text: finish that
    // piece before starting a new one below it.
    flushText();
    t.textEl = make('div', 'text');
    t.textEl.dir = 'auto';
    t.raw = '';
    t.el.append(t.textEl);
  }
  t.raw += delta;
  t.all += delta;
  if (!renderQueued) {
    renderQueued = true;
    // A timer, not requestAnimationFrame: this also has to run while the bubble is hidden.
    window.setTimeout(() => {
      renderQueued = false;
      flushText();
      if (stick) scrollDown(true);
    }, 40);
  }
}

function addStep(id: string, label: string): void {
  const t = currentTurn();
  setTyping(false);
  const row = make('div', 'step');
  row.append(make('span', 'mark'), make('span', 'label', label));
  t.el.append(row);
  t.steps.set(id, row);
  scrollDown();
}

function endStep(id: string, ok: boolean, extra?: string): void {
  const row = turn?.steps.get(id);
  if (row) {
    row.classList.add(ok ? 'ok' : 'bad');
    const mark = row.querySelector('.mark');
    if (mark) mark.textContent = ok ? '✓' : '✕';
    if (extra) row.append(make('span', 'extra', `· ${extra}`));
  }
  if (busy) setTyping(true);
  scrollDown();
}

function addPermission(id: string, title: string, detail: string, canAlways: boolean): void {
  const t = currentTurn();
  setTyping(false);
  const card = make('div', 'ask');
  card.append(make('div', 'title', title));
  const pre = make('pre', undefined, detail);
  pre.dir = 'auto';
  card.append(pre);

  const buttons = make('div', 'buttons');
  const answer = (decision: PermissionDecision) => () => window.buddy.answerPermission(id, decision);
  const allow = make('button', 'btn primary', 'Allow');
  allow.type = 'button';
  allow.addEventListener('click', answer('allow'));
  buttons.append(allow);
  if (canAlways) {
    const always = make('button', 'btn', 'Always allow this session');
    always.type = 'button';
    always.addEventListener('click', answer('always'));
    buttons.append(always);
  }
  const deny = make('button', 'btn', "Don't allow");
  deny.type = 'button';
  deny.addEventListener('click', answer('deny'));
  buttons.append(deny);
  card.append(buttons);

  t.el.append(card);
  cards.set(id, card);
  scrollDown(true);
  allow.focus();
}

function resolvePermission(id: string, decision: PermissionDecision): void {
  const card = cards.get(id);
  if (!card) return;
  cards.delete(id);
  const title = card.querySelector('.title');
  const what = (title?.textContent ?? '').replace(/\?$/, '');
  if (title) {
    title.textContent =
      decision === 'deny' ? `Not allowed: ${what}` : decision === 'always' ? `Always allowed: ${what}` : `Allowed: ${what}`;
  }
  card.classList.add('resolved');
  input.focus();
}

function endTurn(reason: 'done' | 'stopped' | 'error'): void {
  const t = turn;
  turn = null;
  if (!t) return;
  t.typing?.remove();
  if (t.textEl) renderMarkdown(t.raw.trim(), t.textEl);
  for (const row of t.steps.values()) {
    // Anything still spinning did not finish.
    if (!row.classList.contains('ok') && !row.classList.contains('bad')) {
      row.classList.add('bad');
      const mark = row.querySelector('.mark');
      if (mark) mark.textContent = '✕';
    }
  }
  if (t.sources.size > 0) {
    const row = make('div', 'sources');
    let shown = 0;
    for (const [url, title] of t.sources) {
      if (shown++ >= 6) break;
      row.append(link(url, title));
    }
    t.el.append(row);
  }
  if (reason === 'stopped') t.el.append(make('div', 'stopped', 'Stopped.'));
  if (reason === 'done' && t.all.trim()) t.el.append(copyButton(t.all));
  if (!t.el.childElementCount) t.el.remove();
  scrollDown();
  if (reason === 'done') speak(t.all);
}

/** Plain text for pasting elsewhere: no code fences, bold markers or backticks. */
function forCopy(markdown: string): string {
  return markdown
    .replace(/^```[^\n]*\n?/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .trim();
}

function copyButton(markdown: string): HTMLButtonElement {
  const button = make('button', 'copy', 'Copy');
  button.type = 'button';
  button.title = 'Copy this reply';
  let timer = 0;
  button.addEventListener('click', () => {
    window.buddy.copyText(forCopy(markdown));
    button.textContent = 'Copied';
    window.clearTimeout(timer);
    timer = window.setTimeout(() => (button.textContent = 'Copy'), 1500);
  });
  return button;
}

// ---------- reminders ----------

function addReminder(id: string, text: string, when: string, late: boolean): void {
  const card = make('div', 'reminder');
  const head = make('div', 'head', late ? `⏰ Missed while I was off · ${when}` : `⏰ Reminder · ${when}`);
  const body = make('div', 'body', text);
  body.dir = 'auto';

  const buttons = make('div', 'buttons');
  const finish = (label: string): void => {
    head.textContent = `⏰ ${label}`;
    card.classList.add('resolved');
    input.focus();
  };
  const snooze = make('button', 'btn', 'Snooze 10 min');
  snooze.type = 'button';
  snooze.addEventListener('click', () => {
    window.buddy.reminderAction(id, 'snooze');
    finish('Snoozed for 10 minutes');
  });
  const done = make('button', 'btn primary', 'Done');
  done.type = 'button';
  done.addEventListener('click', () => {
    window.buddy.reminderAction(id, 'done');
    finish('Done');
  });
  buttons.append(snooze, done);
  card.append(head, body, buttons);
  log.append(card);
  scrollDown(true);

  chime();
  window.setTimeout(() => speak(text), 900);
}

/** Two soft notes, made on the spot (no sound files). */
function chime(): void {
  try {
    audioCtx ??= new AudioContext();
    const ctx = audioCtx;
    const start = ctx.currentTime + 0.03;
    [880, 1318.5].forEach((frequency, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      const t = start + i * 0.2;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.75);
    });
  } catch {
    // No sound; the card is still there.
  }
}

// ---------- copied text ----------

let attached: { text: string; cut: boolean } | null = null;

function translateInstruction(): string {
  return translateTo
    ? `Translate the copied text into English. If it is already in English, translate it into ${translateTo}. Reply with only the translation.`
    : 'Translate the copied text into English. If it is already in English, ask me which language I want.';
}

const QUICK_ACTIONS: Array<[string, () => string]> = [
  ['Translate', translateInstruction],
  [
    'Fix',
    () =>
      'Fix the spelling, grammar and punctuation of the copied text. Keep its language, meaning and tone. Reply with only the corrected text.',
  ],
  ['Summarize', () => 'Summarize the copied text in a few short points, in the language it is written in.'],
  [
    'Reply',
    () =>
      'Write a short, friendly reply to the copied message, in the language it is written in. Reply with only the reply.',
  ],
];

function attach(text: string, cut: boolean): void {
  attached = { text, cut };
  clipBox.replaceChildren();

  const top = make('div', 'clip-top');
  top.append(make('span', 'clip-title', cut ? 'Copied text (the first part)' : 'Copied text'));
  const remove = make('button', 'clip-x', '✕');
  remove.type = 'button';
  remove.title = 'Leave the copied text out';
  remove.addEventListener('click', () => {
    detach();
    input.focus();
  });
  top.append(remove);

  const preview = make('div', 'clip-text', text.slice(0, 400));
  preview.dir = 'auto';

  const actions = make('div', 'clip-actions');
  for (const [label, instruction] of QUICK_ACTIONS) {
    const button = make('button', 'btn', label);
    button.type = 'button';
    button.addEventListener('click', () => {
      if (!busy) send(instruction(), label);
    });
    actions.append(button);
  }

  clipBox.append(top, preview, actions);
  keepBottom(() => (clipBox.hidden = false));
  input.placeholder = 'Ask about the copied text…';
  input.focus();
}

function detach(): void {
  attached = null;
  clipBox.hidden = true;
  clipBox.replaceChildren();
  input.placeholder = `Ask ${botName} anything…`;
}

function withCopiedText(instruction: string, clip: { text: string; cut: boolean }): string {
  return (
    `${instruction}\n\n<copied_text>\n${clip.text}\n</copied_text>` +
    (clip.cut ? '\n(The copied text was longer; this is the first part.)' : '')
  );
}

function showError(message: string): void {
  const el = make('div', 'msg error', message);
  el.dir = 'auto';
  log.append(el);
  if (setup) showSetup();
  scrollDown(true);
}

function showSetup(): void {
  document.querySelector('.setup')?.remove();
  if (!setup) return;
  const card = make('div', 'setup');
  card.append(make('strong', undefined, 'One thing before I can think'));
  const buttons = make('div', 'buttons');
  const button = (label: string, primary: boolean, onClick: (b: HTMLButtonElement) => void): void => {
    const b = make('button', primary ? 'btn primary' : 'btn', label);
    b.type = 'button';
    b.addEventListener('click', () => onClick(b));
    buttons.append(b);
  };

  if (setup.kind === 'download') {
    card.append(
      make(
        'p',
        undefined,
        `My free brain runs right here on this computer, so what you tell me stays on it. It needs a one-time download of ${setup.size}.`,
      ),
    );
    if (setup.downloading) {
      card.append(make('p', 'note', 'Downloading now. The progress shows below, and you can keep working.'));
    } else {
      button(`Download (${setup.size})`, true, (b) => {
        b.disabled = true;
        b.textContent = 'Starting…';
        window.buddy.downloadBrain();
      });
    }
    button('Other brains…', false, () => window.buddy.openSettings());
  } else {
    const steps = make('ol');
    const first = make('li');
    first.append(setup.free ? 'Make a free key at ' : 'Create an API key at ', link(setup.url, setup.where), '.');
    const second = make('li', undefined, `Press Settings, paste the key under "${setup.brain}" and press Save.`);
    steps.append(first, second);
    card.append(steps);
    button('Settings', true, () => window.buddy.openSettings());
  }
  card.append(buttons);
  log.append(card);
}

function greet(): void {
  if (log.childElementCount > 0) return;
  log.append(
    make('div', 'msg bot hello', `Hi, I'm ${botName}. Ask me anything, or tell me what to do on this computer.`),
  );
  if (clipHotkey) {
    log.append(
      make(
        'div',
        'msg bot hello tip',
        `Tip: copy some text and press ${prettyHotkey(clipHotkey)} to translate, fix or summarize it.`,
      ),
    );
  }
}

function prettyHotkey(accelerator: string | null): string {
  if (!accelerator) return '';
  return accelerator
    .replace(/CommandOrControl|CmdOrCtrl|Control/gi, 'Ctrl')
    .split('+')
    .join(' + ');
}

// ---------- reading replies aloud ----------

let voiceOn = true;
try {
  voiceOn = localStorage.getItem('voice') !== 'off';
} catch {
  // Storage unavailable; keep the default.
}
let speechRun = 0;
let warnedNoVoice = false;
/** Set by the main process: English is read by the local neural voice. */
let neuralVoice = false;
/** The neural voice failed once this session; use the Windows voices from now on. */
let neuralBroken = false;
let audioCtx: AudioContext | null = null;
let playing: AudioBufferSourceNode[] = [];
/** Whether a reply is being read aloud, and when the last one ended (listening for the name pauses meanwhile). */
let speakingNow = false;
let spokeAt = 0;

function markSpeaking(on: boolean): void {
  if (speakingNow && !on) spokeAt = Date.now();
  speakingNow = on;
  window.buddy.setSpeaking(on);
}

function setVoice(on: boolean): void {
  voiceOn = on;
  btnVoice.setAttribute('aria-pressed', String(on));
  btnVoice.title = on ? 'Reading replies aloud (click to mute)' : 'Muted (click to read replies aloud)';
  try {
    localStorage.setItem('voice', on ? 'on' : 'off');
  } catch {
    // Not saved; fine.
  }
  if (!on) stopSpeaking();
  // The settings window shows this switch too.
  window.buddy.voiceState(on);
}

function stopSpeaking(): void {
  speechRun++;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  for (const source of playing) {
    try {
      source.stop();
    } catch {
      // Not started yet or already finished.
    }
  }
  playing = [];
  markSpeaking(false);
}

function forSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_#>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The script with the most letters wins, so an English reply that quotes a Hebrew word is still English. */
function guessLanguage(text: string): string {
  const count = (re: RegExp): number => text.match(re)?.length ?? 0;
  const scores: Array<[string, number]> = [
    ['en', count(/[A-Za-z]/g)],
    ['he', count(/[֐-׿]/g)],
    ['ar', count(/[؀-ۿ]/g)],
    ['ru', count(/[Ѐ-ӿ]/g)],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  if (scores[0][1] === 0) return 'en';
  if (scores[0][0] === 'en' && looksFrench(text)) return 'fr';
  return scores[0][0];
}

const FRENCH_WORDS = new Set(
  'le la les des une un est et je tu il elle nous vous ils sont pas que qui dans pour avec sur du au aux ce cette mais ou très bien merci bonjour oui non être avoir fait peut aussi comme plus'.split(' '),
);
const ENGLISH_WORDS = new Set(
  'the and is are you i it of to in that for with this be not have on was what your can do will a an my at as but'.split(' '),
);

/** French and English share an alphabet, so compare common short words and French accents. */
function looksFrench(text: string): boolean {
  const words = text.toLowerCase().match(/[a-zà-ÿœ]+/g) ?? [];
  let french = (text.match(/[éèêëàâçùûîïôœ]/gi) ?? []).length * 0.5;
  let english = 0;
  for (const word of words) {
    if (FRENCH_WORDS.has(word)) french++;
    else if (ENGLISH_WORDS.has(word)) english++;
  }
  // "c'est", "l'ordinateur", "j'ai": elisions are a strong French sign.
  french += (text.match(/\b[cdjlmnst]['’][a-zà-ÿ]/gi) ?? []).length;
  return french > english && french >= 2;
}

// Male Windows voices, preferred when several voices fit a language (Zuzu has a male voice).
const MALE_VOICE_NAMES = /\b(Paul|David|Mark|George|Asaf|Pavel|Naayf|Stefan|Pablo|Cosimo)\b/i;

function pickVoice(language: string): SpeechSynthesisVoice | null {
  const voices = speechSynthesis.getVoices();
  const matches = voices.filter((v) => v.lang.toLowerCase().startsWith(language));
  const local = matches.filter((v) => v.localService);
  const pool = local.length > 0 ? local : matches;
  return pool.find((v) => MALE_VOICE_NAMES.test(v.name)) ?? pool[0] ?? null;
}

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?…\n]+[.!?…]*\s*/g) ?? [text]).map((s) => s.trim()).filter(Boolean);
}

function speak(markdown: string): void {
  if (!voiceOn) return;
  const text = forSpeech(markdown).slice(0, 1400);
  if (!text) return;

  const language = guessLanguage(text);
  if (language === 'en' && neuralVoice && !neuralBroken) {
    stopSpeaking();
    void speakNeural(splitSentences(text), speechRun);
    return;
  }
  speakSystem(text, language);
}

/**
 * Reads sentences with the neural voice. Each sentence is made in the main
 * process while the one before it plays, so speech starts after the first one.
 */
async function speakNeural(sentences: string[], run: number): Promise<void> {
  if (sentences.length === 0) return;
  audioCtx ??= new AudioContext();
  const ctx = audioCtx;
  let playAt = 0;
  let last: AudioBufferSourceNode | null = null;
  let next = window.buddy.speakNeural(sentences[0]);

  for (let i = 0; i < sentences.length; i++) {
    const result = await next;
    if (run !== speechRun) return;
    if (i + 1 < sentences.length) next = window.buddy.speakNeural(sentences[i + 1]);
    if (!result.ok) {
      if (i === 0) {
        // Nothing said yet: fall back to the Windows voices for the whole reply.
        neuralBroken = true;
        showNote(`${result.error} Using the Windows voice for now.`, 9000);
        speakSystem(sentences.join(' '), 'en');
        return;
      }
      break; // Keep what is already playing; stop after it.
    }

    const buffer = ctx.createBuffer(1, result.pcm.length, result.sampleRate);
    buffer.copyToChannel(new Float32Array(result.pcm), 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    // A short pause between sentences sounds more natural than none.
    playAt = Math.max(playAt + 0.12, ctx.currentTime + 0.02);
    source.start(playAt);
    playAt += buffer.duration;
    playing.push(source);
    if (!last) markSpeaking(true);
    last = source;
  }

  if (last) {
    last.onended = () => {
      if (run !== speechRun) return;
      playing = [];
      markSpeaking(false);
    };
  }
}

/** Reads text with the voices built into Windows. */
function speakSystem(text: string, language: string): void {
  if (!('speechSynthesis' in window)) return;
  const voice = pickVoice(language);
  if (!voice && language !== 'en') {
    // An English voice cannot pronounce this script, so say nothing rather than noise.
    if (!warnedNoVoice) {
      warnedNoVoice = true;
      showNote('To hear replies in this language, add its voice in Windows Settings › Time & language › Speech.', 9000);
    }
    return;
  }

  // Short pieces start sooner and are more reliable than one long utterance.
  const pieces = splitSentences(text);
  speechSynthesis.cancel();
  const run = ++speechRun;
  let remaining = pieces.length;
  for (const piece of pieces) {
    const utterance = new SpeechSynthesisUtterance(piece.trim());
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
    utterance.rate = 1.05;
    utterance.onstart = () => {
      if (run === speechRun) markSpeaking(true);
    };
    const finished = (): void => {
      remaining--;
      if (run === speechRun && remaining <= 0) markSpeaking(false);
    };
    utterance.onend = finished;
    utterance.onerror = finished;
    speechSynthesis.speak(utterance);
  }
}

// ---------- the status line ----------

let noteTimer = 0;
function showNote(text: string | null, autoHideMs = 0): void {
  window.clearTimeout(noteTimer);
  if (!text) {
    note.hidden = true;
    note.textContent = '';
    return;
  }
  keepBottom(() => {
    note.textContent = text;
    note.hidden = false;
  });
  if (autoHideMs > 0) noteTimer = window.setTimeout(() => showNote(null), autoHideMs);
}

// ---------- typing and sending ----------

function resizeInput(): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight + 2, 110)}px`;
}

/**
 * Sends a message; copied text, if any, goes with it unless `withClip` is false.
 * `shown` replaces the text in the log (quick actions, the briefing).
 */
function send(text: string, shown?: string, withClip = true): void {
  const trimmed = text.trim();
  if (!trimmed || busy) return;
  stopSpeaking();
  // Load the voice while the reply is being written.
  if (voiceOn && neuralVoice) window.buddy.prepareVoice();
  const clip = withClip ? attached : null;
  addUser(shown ?? trimmed, clip ? clip.text.length : 0);
  window.buddy.send(clip ? withCopiedText(trimmed, clip) : trimmed);
  if (clip) detach();
}

function sendFromInput(): void {
  if (busy || !input.value.trim()) return;
  send(input.value);
  input.value = '';
  resizeInput();
}

input.addEventListener('input', resizeInput);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendFromInput();
  }
});
btnSend.addEventListener('click', () => {
  if (busy) window.buddy.stop();
  else sendFromInput();
});
btnNew.addEventListener('click', () => {
  stopSpeaking();
  window.buddy.newChat();
});
btnClose.addEventListener('click', () => window.buddy.hideChat());
btnSettings.addEventListener('click', () => window.buddy.openSettings());
btnVoice.addEventListener('click', () => setVoice(!voiceOn));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (recorder) stopRecording();
  else window.buddy.hideChat();
});

// ---------- the microphone ----------

const MAX_RECORDING_MS = 60_000;
let recorder: MediaRecorder | null = null;
let micStream: MediaStream | null = null;
let recordTimer = 0;

function micError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'The microphone is blocked. Allow desktop apps to use it in Windows Settings › Privacy & security › Microphone.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'I could not find a microphone.';
  if (name === 'NotReadableError') return 'The microphone is being used by another app.';
  return `The microphone did not start: ${err instanceof Error ? err.message : String(err)}`;
}

async function startRecording(): Promise<void> {
  if (recorder || busy) return;
  stopSpeaking();
  // The button takes over from "Yes? I'm listening…" after the name.
  endQuestion();
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (err) {
    showNote(micError(err), 9000);
    return;
  }

  const chunks: Blob[] = [];
  const rec = new MediaRecorder(micStream);
  recorder = rec;
  rec.addEventListener('dataavailable', (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  });
  rec.addEventListener('stop', () => {
    void finishRecording(new Blob(chunks, { type: rec.mimeType }));
  });
  rec.start();

  btnMic.classList.add('recording');
  btnMic.title = 'Stop and send';
  showNote('Listening… click the microphone again when you are done.');
  window.buddy.setListening(true);
  recordTimer = window.setTimeout(stopRecording, MAX_RECORDING_MS);
}

function stopRecording(): void {
  window.clearTimeout(recordTimer);
  if (recorder && recorder.state !== 'inactive') recorder.stop();
}

async function finishRecording(blob: Blob): Promise<void> {
  recorder = null;
  micStream?.getTracks().forEach((track) => track.stop());
  micStream = null;
  btnMic.classList.remove('recording');
  setWakeIndicator();
  window.buddy.setListening(false);

  btnMic.classList.add('working');
  btnMic.disabled = true;
  showNote('Working out what you said…');
  try {
    // Whisper wants mono audio at 16 kHz; decoding in a 16 kHz context resamples it.
    const context = new AudioContext({ sampleRate: 16_000 });
    let pcm: Float32Array;
    try {
      const audio = await context.decodeAudioData(await blob.arrayBuffer());
      pcm = new Float32Array(audio.length);
      for (let c = 0; c < audio.numberOfChannels; c++) {
        const channel = audio.getChannelData(c);
        for (let i = 0; i < channel.length; i++) pcm[i] += channel[i] / audio.numberOfChannels;
      }
    } finally {
      void context.close();
    }

    let energy = 0;
    for (let i = 0; i < pcm.length; i++) energy += pcm[i] * pcm[i];
    const loudness = Math.sqrt(energy / Math.max(1, pcm.length));
    if (pcm.length < 16_000 * 0.4 || loudness < 0.003) {
      showNote("I didn't hear anything. Try again a little closer to the microphone.", 6000);
      return;
    }

    const result = await window.buddy.transcribe(pcm);
    if (!result.ok) {
      showNote(result.error, 10_000);
    } else if (!result.text) {
      showNote("I couldn't make out any words. Try again.", 6000);
    } else {
      showNote(null);
      send(result.text);
    }
  } catch (err) {
    showNote(`That recording could not be used: ${err instanceof Error ? err.message : String(err)}`, 9000);
  } finally {
    btnMic.classList.remove('working');
    btnMic.disabled = false;
  }
}

btnMic.addEventListener('click', () => {
  if (recorder) stopRecording();
  else void startRecording();
});

// ---------- the morning briefing ----------

/** A briefing that arrived while a reply was being written; sent when it is done. */
let pendingBriefing: string | null = null;

function startBriefing(prompt: string): void {
  if (busy) {
    pendingBriefing = prompt;
    return;
  }
  pendingBriefing = null;
  // The briefing is its own request: copied text waiting in the strip stays there.
  send(prompt, '☀️ Morning briefing', false);
}

// ---------- listening for the name ----------
//
// Opt-in. The microphone stays open; a simple loudness check cuts what it hears
// into phrases, and each phrase goes to the local speech model in the main
// process, which looks for the name at the start. Nothing leaves the computer
// unless the name was said. Paused while a reply is written or read aloud and
// while the microphone button is recording.

/** Louder than this (RMS, 0–1) may be a voice, however quiet the room. */
const WAKE_MIN_LEVEL = 0.01;
/** A voice is this many times louder than the background. */
const WAKE_OVER_NOISE = 3;
/** The background is the quietest moment in this much recent sound. */
const WAKE_NOISE_WINDOW_MS = 3000;
/** This much loud sound in a row starts a phrase (shorter is a click or a bump). */
const WAKE_START_MS = 90;
/** Sound from just before the voice started, kept so the first syllable is not cut off. */
const WAKE_PREROLL_MS = 350;
/** A pause this long ends a phrase. */
const WAKE_END_SILENCE_MS = 700;
/** Phrases are cut at this length; a name and a short question fit. */
const WAKE_MAX_PHRASE_MS = 8000;
/** A phrase needs this much voice in it to be worth checking. */
const WAKE_MIN_VOICE_MS = 250;
/** After the name alone, a phrase starting within this time is the question. */
const WAKE_FOLLOW_UP_MS = 8000;
/** Not listening for this long after a reply was read aloud (the room still echoes it). */
const WAKE_AFTER_SPEECH_MS = 800;

interface Listener {
  stream: MediaStream;
  ctx: AudioContext;
  node: ScriptProcessorNode;
}

interface Heard {
  pcm: Float32Array;
  startedAt: number;
  endedAt: number;
}

let wakeOn = false;
let listener: Listener | null = null;
/** Bumped on every start and stop, so a start that finishes late can tell it is stale. */
let listenerRun = 0;

/** Loudness of the recent blocks, for the background level. */
let recentLevels: number[] = [];
let preroll: Float32Array[] = [];
let prerollMs = 0;
let loudMs = 0;
let phrase: Float32Array[] | null = null;
let phraseStartedAt = 0;
let phraseMs = 0;
let voiceMs = 0;
let silenceMs = 0;

/** Phrases waiting for the speech model, oldest first; at most two are kept. */
const heardQueue: Heard[] = [];
let checking = false;
/** After the name alone: a phrase that starts before this time is the question. */
let questionUntil = 0;
let questionTimer = 0;

function wakePaused(): boolean {
  return busy || recorder !== null || speakingNow || Date.now() - spokeAt < WAKE_AFTER_SPEECH_MS;
}

function resetPhrase(): void {
  phrase = null;
  phraseMs = voiceMs = silenceMs = loudMs = 0;
  preroll = [];
  prerollMs = 0;
}

function setWakeIndicator(): void {
  const on = listener !== null;
  btnMic.classList.toggle('wake', on);
  if (!recorder) btnMic.title = on ? `Speak (also listening for “${botName}”)` : 'Speak';
}

async function startListener(): Promise<void> {
  if (listener) return;
  const run = ++listenerRun;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    if (run === listenerRun) showNote(`I can't listen for my name. ${micError(err)}`, 12_000);
    return;
  }
  if (run !== listenerRun || !wakeOn) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }

  // No speakers needed: the audio is only measured and passed on, never played.
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sinkId: { type: 'none' } } as AudioContextOptions);
  } catch {
    ctx = new AudioContext();
  }
  const source = ctx.createMediaStreamSource(stream);
  // ScriptProcessorNode is old, but it needs no separate worklet file under the page's strict CSP.
  const node = ctx.createScriptProcessor(2048, 1, 1);
  node.addEventListener('audioprocess', (e) => hear(e.inputBuffer.getChannelData(0), ctx.sampleRate));
  source.connect(node);
  node.connect(ctx.destination);
  void ctx.resume();

  listener = { stream, ctx, node };
  recentLevels = [];
  resetPhrase();
  setWakeIndicator();
  stream.getAudioTracks()[0]?.addEventListener('ended', () => {
    // The microphone was unplugged or taken away; try again shortly.
    stopListener();
    window.setTimeout(() => {
      if (wakeOn) void startListener();
    }, 5000);
  });
}

function stopListener(): void {
  listenerRun++;
  if (listener) {
    listener.node.disconnect();
    listener.stream.getTracks().forEach((track) => track.stop());
    void listener.ctx.close();
    listener = null;
  }
  resetPhrase();
  heardQueue.length = 0;
  endQuestion();
  setWakeIndicator();
}

/** One block of microphone audio (about 40 ms). */
function hear(samples: Float32Array, rate: number): void {
  if (wakePaused()) {
    if (phrase || preroll.length) resetPhrase();
    return;
  }
  const ms = (samples.length / rate) * 1000;
  let energy = 0;
  for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
  const level = Math.sqrt(energy / samples.length);
  recentLevels.push(level);
  if (recentLevels.length > Math.ceil(WAKE_NOISE_WINDOW_MS / ms)) recentLevels.shift();
  // Even steady talking has short gaps, so the quietest recent block is the background;
  // a steady noise (a fan, a hum) is never louder than itself and so never counts as a voice.
  const threshold = Math.max(WAKE_MIN_LEVEL, Math.min(...recentLevels) * WAKE_OVER_NOISE);
  // The audio system reuses this buffer.
  const block = samples.slice();

  if (!phrase) {
    preroll.push(block);
    prerollMs += ms;
    while (prerollMs > WAKE_PREROLL_MS && preroll.length > 1) {
      prerollMs -= (preroll.shift()!.length / rate) * 1000;
    }
    loudMs = level > threshold ? loudMs + ms : 0;
    if (loudMs >= WAKE_START_MS) {
      phrase = preroll;
      phraseMs = prerollMs;
      phraseStartedAt = Date.now() - prerollMs;
      voiceMs = loudMs;
      silenceMs = 0;
      preroll = [];
      prerollMs = 0;
    }
    return;
  }

  phrase.push(block);
  phraseMs += ms;
  // A little softer than the start still counts as voice, so quiet syllables don't end the phrase.
  if (level > threshold * 0.6) {
    voiceMs += ms;
    silenceMs = 0;
  } else {
    silenceMs += ms;
  }
  if (silenceMs >= WAKE_END_SILENCE_MS || phraseMs >= WAKE_MAX_PHRASE_MS) {
    const blocks = phrase;
    const startedAt = phraseStartedAt;
    const enough = voiceMs >= WAKE_MIN_VOICE_MS;
    resetPhrase();
    if (enough) void phraseHeard(blocks, rate, startedAt);
  }
}

/** Joins the blocks and turns them into mono 16 kHz audio for the speech model. */
async function to16k(blocks: Float32Array[], rate: number): Promise<Float32Array> {
  const length = blocks.reduce((n, b) => n + b.length, 0);
  const joined = new Float32Array(length);
  let at = 0;
  for (const b of blocks) {
    joined.set(b, at);
    at += b.length;
  }
  if (rate === 16_000) return joined;
  const offline = new OfflineAudioContext(1, Math.ceil((length * 16_000) / rate), 16_000);
  const buffer = offline.createBuffer(1, length, rate);
  buffer.copyToChannel(joined, 0);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

async function phraseHeard(blocks: Float32Array[], rate: number, startedAt: number): Promise<void> {
  const endedAt = Date.now();
  const pcm = await to16k(blocks, rate);
  heardQueue.push({ pcm, startedAt, endedAt });
  if (heardQueue.length > 2) heardQueue.shift();
  if (checking) return;
  checking = true;
  try {
    while (heardQueue.length && wakeOn) {
      const next = heardQueue.shift()!;
      if (questionUntil) {
        const inTime = next.startedAt <= questionUntil;
        endQuestion();
        if (inTime) {
          await askAloud(next.pcm);
          continue;
        }
      }
      const result = await window.buddy.wakeCheck(next.pcm);
      if (!result.heard || busy) continue;
      if (result.request) {
        showNote(null);
        send(result.request);
      } else {
        waitForQuestion(next.endedAt + WAKE_FOLLOW_UP_MS);
      }
    }
  } finally {
    checking = false;
  }
}

/** The name was said on its own: the next phrase, if it starts in time, is the question. */
function waitForQuestion(until: number): void {
  questionUntil = until;
  btnMic.classList.add('recording');
  window.buddy.setListening(true);
  showNote('Yes? I’m listening…');
  window.clearTimeout(questionTimer);
  const tick = (): void => {
    if (!questionUntil) return;
    // Still waiting while a phrase that may be the question is being heard or checked.
    if (Date.now() < questionUntil || phrase || heardQueue.length || checking) {
      questionTimer = window.setTimeout(tick, 300);
      return;
    }
    endQuestion();
    showNote(null);
  };
  questionTimer = window.setTimeout(tick, Math.max(0, until - Date.now()));
}

function endQuestion(): void {
  if (!questionUntil) return;
  questionUntil = 0;
  window.clearTimeout(questionTimer);
  btnMic.classList.remove('recording');
  window.buddy.setListening(false);
}

/** The question after the name, written down in the user's own language and sent. */
async function askAloud(pcm: Float32Array): Promise<void> {
  if (busy) return;
  const result = await window.buddy.transcribe(pcm);
  if (!result.ok) showNote(result.error, 10_000);
  else if (!result.text) showNote("I couldn't make out any words. Try again.", 6000);
  else {
    showNote(null);
    send(result.text);
  }
}

function setWake(on: boolean, name: string): void {
  wakeOn = on;
  if (name) botName = name;
  if (on) void startListener();
  else stopListener();
}

// ---------- events from the main process ----------

function setBusy(next: boolean): void {
  busy = next;
  document.body.classList.toggle('busy', next);
  btnSend.title = next ? 'Stop' : 'Send';
  btnMic.disabled = next;
}

function handle(event: ChatEvent): void {
  switch (event.type) {
    case 'hello':
      botName = event.name;
      setup = event.setup;
      nameEl.textContent = event.name;
      hintEl.textContent = prettyHotkey(event.hotkey);
      if (!attached) input.placeholder = `Ask ${event.name} anything…`;
      document.title = event.name;
      neuralVoice = event.neuralVoice;
      btnMic.hidden = !event.mic;
      clipHotkey = event.clipHotkey;
      translateTo = event.translateTo;
      // Said once per problem: hello comes again whenever a setting changes.
      if (event.hotkeysFailed.join() !== failedHotkeys) {
        failedHotkeys = event.hotkeysFailed.join();
        if (event.hotkeysFailed.length) {
          const keys = event.hotkeysFailed.map(prettyHotkey).join(' and ');
          showNote(
            `${keys} ${event.hotkeysFailed.length > 1 ? 'are' : 'is'} taken by another app. ` +
              'Choose another in Settings › Shortcuts.',
            12000,
          );
        }
      }
      if (!setup) document.querySelector('.setup')?.remove();
      greet();
      if (setup) showSetup();
      break;
    case 'focus':
      input.focus();
      break;
    case 'tail':
      document.documentElement.style.setProperty('--tail-x', `${event.x}px`);
      document.body.classList.toggle('below', event.below);
      break;
    case 'reset':
      turn = null;
      cards.clear();
      detach();
      log.replaceChildren();
      setBusy(false);
      showNote(null);
      greet();
      if (setup) showSetup();
      input.focus();
      break;
    case 'assistant-start':
      setBusy(true);
      startTurn();
      setTyping(true);
      scrollDown(true);
      break;
    case 'text':
      appendText(event.delta);
      break;
    case 'source':
      if (turn && !turn.sources.has(event.url)) turn.sources.set(event.url, event.title);
      break;
    case 'tool-start':
      addStep(event.id, event.label);
      break;
    case 'tool-end':
      endStep(event.id, event.ok, event.note);
      break;
    case 'permission':
      addPermission(event.id, event.title, event.detail, event.canAlways);
      break;
    case 'permission-done':
      resolvePermission(event.id, event.decision);
      break;
    case 'assistant-end':
      setBusy(false);
      endTurn(event.reason);
      if (pendingBriefing) {
        const prompt = pendingBriefing;
        window.setTimeout(() => startBriefing(prompt), 800);
      }
      break;
    case 'error':
      showError(event.message);
      break;
    case 'status':
      showNote(event.text);
      break;
    case 'notice':
      showNote(event.text, 8000);
      break;
    case 'reminder':
      addReminder(event.id, event.text, event.when, event.late);
      break;
    case 'clipboard':
      attach(event.text, event.cut);
      break;
    case 'hush':
      stopSpeaking();
      break;
    case 'briefing':
      startBriefing(event.prompt);
      break;
    case 'wake':
      setWake(event.on, event.name);
      break;
    case 'voice':
      setVoice(event.on);
      break;
  }
}

setVoice(voiceOn);
if ('speechSynthesis' in window) {
  // Voices load in the background; asking early makes them ready for the first reply.
  speechSynthesis.getVoices();
  speechSynthesis.addEventListener('voiceschanged', () => speechSynthesis.getVoices());
}
window.buddy.onChatEvent(handle);
window.buddy.chatReady();
resizeInput();
