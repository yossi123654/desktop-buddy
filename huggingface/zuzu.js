// Zuzu on the page: it walks across the studio, can be picked up and dropped, changes its look,
// and plays a few written-out sample chats. No AI runs here and nothing is sent anywhere.

const $ = (id) => document.getElementById(id);
const desk = $('desk');
const place = $('zuzu');
const pet = $('pet');
const char = $('char');
const bubble = $('bubble');
const tail = $('tail');
const log = $('log');
const chips = $('chips');
const nudge = $('nudge');
const light = $('light');
const pool = $('pool');
// The style sheet puts them behind Zuzu for a page without scripts; from here draw() moves them.
light.style.left = pool.style.left = '0';

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const between = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ---------- how it looks ----------

const THEMES = [
  ['sunset', 'Sunset'],
  ['sky', 'Sky blue'],
  ['purple', 'Purple'],
  ['mint', 'Mint'],
  ['bubblegum', 'Bubblegum'],
  ['sunny', 'Sunny'],
];
/** The ready-made characters, each with the room that suits it. */
const CHARACTERS = [
  ['Cat', 'sunny'],
  ['Robot', 'sky'],
  ['Ghost', 'purple'],
  ['Penguin', 'sunset'],
  ['Frog', 'mint'],
];

function setClass(prefix, name, node = pet) {
  for (const cls of [...node.classList]) if (cls.startsWith(prefix)) node.classList.remove(cls);
  node.classList.add(prefix + name);
}

/** The colour of the glass, and of the room it is lit in. */
function paint(colour) {
  setClass('theme-', colour);
  setClass('room-', colour, document.body);
}

function cue(name) {
  if (calm.matches) return;
  const cls = `cue-${name}`;
  pet.classList.remove(cls);
  void pet.getBoundingClientRect(); // starts the animation again when the same cue plays twice
  pet.classList.add(cls);
  setTimeout(() => pet.classList.remove(cls), 650);
}

function addLook(label, picture, choose) {
  const box = document.createElement('label');
  box.className = 'look';
  box.title = label;
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'look';
  input.setAttribute('aria-label', label);
  input.addEventListener('change', () => {
    choose();
    $('look-name').textContent = label;
    wake();
    if (motion === 'idle') cue('hop');
  });
  box.append(input, picture);
  $('looks').append(box);
  return input;
}

const picture = $('custom-img');
for (const [id, label] of THEMES) {
  const ball = document.createElement('span');
  ball.className = `ball theme-${id}`;
  const input = addLook(label, ball, () => {
    pet.classList.remove('custom');
    paint(id);
  });
  input.checked = id === 'sunset';
}
for (const [label, room] of CHARACTERS) {
  const src = `characters/${label.toLowerCase()}.svg`;
  const img = document.createElement('img');
  img.src = src;
  img.alt = '';
  addLook(label, img, () => {
    picture.setAttribute('href', src);
    pet.classList.add('custom');
    paint(room);
  });
}

// ---------- where it is and what its body does ----------

let motion = 'idle';
let x = 0; // the middle of the figure, from the left edge of the desk
let y = 0; // how far above the floor
let facing = 1;
let target = null;
let speed = 0;
let frame = 0;
let last = 0;
let nextMove = 0;
let touched = performance.now();
let seen = true;

const margin = () => Math.min(place.offsetWidth * 0.42, desk.clientWidth / 2);

function draw() {
  place.style.left = `${x}px`;
  place.style.transform = y ? `translateY(${-y}px)` : '';
  light.style.transform = `translate(${x}px, ${-y * 0.6}px)`;
  pool.style.transform = `translateX(${x}px)`;
  if (bubble.hidden) return;
  const width = bubble.offsetWidth;
  const left = clamp(x - width / 2, 12, desk.clientWidth - width - 12);
  bubble.style.left = `${left}px`;
  tail.style.left = `${clamp(x, left + 26, left + width - 26) - 9}px`;
}

function setMotion(next) {
  motion = next;
  setClass('m-', next);
}

function face(dir) {
  facing = dir;
  pet.style.setProperty('--facing', String(dir));
}

function tick(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  if (motion === 'walk' && target !== null) {
    const left = target.x - x;
    const pace = 82 * dt;
    if (Math.abs(left) <= pace) {
      x = target.x;
      const { then } = target;
      target = null;
      rest();
      if (then) then();
    } else {
      x += Math.sign(left) * pace;
    }
  } else if (motion === 'fall') {
    speed += 2600 * dt;
    y -= speed * dt;
    if (y <= 0) {
      y = 0;
      setMotion('idle');
      cue('land');
      rest();
      if (openAfterDrop) showBubble();
    }
  }
  draw();
  frame = motion === 'walk' || motion === 'fall' ? requestAnimationFrame(tick) : 0;
}

function run() {
  last = performance.now();
  if (!frame) frame = requestAnimationFrame(tick);
}

function rest() {
  target = null;
  setMotion('idle');
  nextMove = performance.now() + between(2600, 7000);
}

function walkTo(to, then) {
  if (calm.matches) {
    x = to;
    draw();
    if (then) then();
    return;
  }
  target = { x: to, then };
  face(to < x ? -1 : 1);
  setMotion('walk');
  run();
}

function wake() {
  touched = performance.now();
  if (motion === 'sleep') rest();
}

// It wanders while the chat is closed, and dozes off when nobody has touched it for a while.
setInterval(() => {
  if (!seen || document.hidden || motion !== 'idle' || !bubble.hidden) return;
  const now = performance.now();
  if (now - touched > 50000) {
    setMotion('sleep');
  } else if (!calm.matches && now > nextMove) {
    const m = margin();
    walkTo(between(m, desk.clientWidth - m));
  }
}, 500);

new IntersectionObserver(([entry]) => {
  seen = entry.isIntersecting;
  desk.classList.toggle('paused', !seen);
}).observe(desk);

window.addEventListener('resize', () => {
  x = clamp(x, margin(), Math.max(margin(), desk.clientWidth - margin()));
  if (target) target.x = clamp(target.x, margin(), Math.max(margin(), desk.clientWidth - margin()));
  draw();
});

// Its eyes follow the pointer.
window.addEventListener('pointermove', (e) => {
  if (!seen || e.pointerType === 'touch') return;
  const box = pet.getBoundingClientRect();
  const dx = clamp((e.clientX - (box.left + box.width / 2)) / 320, -1, 1);
  const dy = clamp((e.clientY - (box.top + box.height * 0.65)) / 320, -1, 1);
  pet.style.setProperty('--ex', String(dx * facing));
  pet.style.setProperty('--ey', String(dy));
});

// ---------- click it, or pick it up ----------

let down = null;
let openAfterDrop = false;

char.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  wake();
  down = { px: e.clientX, py: e.clientY, x, y };
  char.setPointerCapture(e.pointerId);
});
char.addEventListener('pointermove', (e) => {
  if (!down) return;
  const dx = e.clientX - down.px;
  const dy = e.clientY - down.py;
  if (motion !== 'drag') {
    if (Math.hypot(dx, dy) < 6) return;
    target = null;
    openAfterDrop = !bubble.hidden;
    hideBubble();
    nudge.hidden = true;
    setMotion('drag');
  }
  x = clamp(down.x + dx, margin(), desk.clientWidth - margin());
  y = clamp(down.y - dy, 0, desk.clientHeight - place.offsetHeight * 0.8);
  draw();
});
function letGo(clicked) {
  if (!down) return;
  down = null;
  if (motion === 'drag') {
    speed = 0;
    setMotion('fall');
    run();
  } else if (clicked) {
    toggle();
  }
}
char.addEventListener('pointerup', () => letGo(true));
char.addEventListener('pointercancel', () => letGo(false));
char.addEventListener('lostpointercapture', () => letGo(false));
place.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  wake();
  toggle();
});

// ---------- the bubble ----------

function showBubble() {
  if (motion === 'walk') rest();
  nudge.hidden = true;
  bubble.hidden = false;
  tail.hidden = false;
  place.setAttribute('aria-expanded', 'true');
  draw();
  log.scrollTop = log.scrollHeight;
}
function hideBubble() {
  bubble.hidden = true;
  tail.hidden = true;
  place.setAttribute('aria-expanded', 'false');
}
function toggle() {
  if (motion === 'drag' || motion === 'fall') return;
  if (bubble.hidden) {
    showBubble();
    cue('hop');
  } else {
    hideBubble();
    rest();
  }
}
$('close').addEventListener('click', () => {
  hideBubble();
  rest();
  place.focus({ preventScroll: true });
});
bubble.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('close').click();
});

// ---------- the sample chats ----------

function add(node) {
  log.append(node);
  log.scrollTop = log.scrollHeight;
  return node;
}
function line(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.textContent = text;
  return node;
}

async function think(ms) {
  setClass('a-', 'thinking');
  await wait(ms);
  setClass('a-', 'none');
}

async function say(text) {
  setClass('a-', 'talking');
  const p = add(line('p', '', ''));
  if (calm.matches) {
    p.textContent = text;
  } else {
    for (const word of text.split(/(?<= )/)) {
      p.textContent += word;
      log.scrollTop = log.scrollHeight;
      await wait(45);
    }
  }
  setClass('a-', 'none');
}

function mayI(title, reason, command) {
  setClass('a-', 'asking');
  return new Promise((done) => {
    const card = document.createElement('div');
    card.className = 'may-i';
    const buttons = document.createElement('div');
    const allow = line('button', '', 'Allow');
    const deny = line('button', '', "Don't allow");
    allow.type = deny.type = 'button';
    const answer = (yes) => () => {
      card.remove();
      add(line('p', yes ? 'step' : 'step no', `${yes ? 'Allowed' : 'Not allowed'}: ${command}`));
      setClass('a-', 'none');
      done(yes);
    };
    allow.addEventListener('click', answer(true));
    deny.addEventListener('click', answer(false));
    buttons.append(allow, deny);
    card.append(line('strong', '', title), line('span', '', reason), line('code', '', command), buttons);
    add(card);
  });
}

const CHATS = [
  {
    ask: 'Pasta off in 20 minutes, remind me',
    async answer() {
      const at = new Date(Date.now() + 20 * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      await think(1100);
      add(line('p', 'step', `Setting a reminder: take the pasta off, ${at}`));
      cue('hop');
      await say(`Done! I'll remind you at ${at}. 🍝`);
    },
  },
  {
    ask: 'How much space is left on drive C?',
    async answer() {
      await think(1100);
      const yes = await mayI('Run this command?', 'Checks the free space on drive C.', 'Get-PSDrive C');
      await think(700);
      await say(
        yes
          ? 'You have 142 GB free out of 476 GB, so there is plenty of room. (On your computer I would show the real numbers.)'
          : "Okay, I didn't run it. Nothing on the computer was touched.",
      );
    },
  },
  {
    ask: 'How do I say "see you tomorrow" in French?',
    async answer() {
      await think(900);
      await say('"À demain !" You say it like "ah duh-MAN", with a soft, nasal ending. 👋');
    },
  },
];

for (const chat of CHATS) {
  const button = line('button', '', chat.ask);
  button.type = 'button';
  button.addEventListener('click', async () => {
    const all = [...chips.children];
    all.forEach((b) => (b.disabled = true));
    wake();
    add(line('p', 'mine', chat.ask));
    await chat.answer();
    touched = performance.now();
    all.forEach((b) => (b.disabled = false));
    // In a short window the questions were away and take their room back: keep the answer in view.
    log.scrollTop = log.scrollHeight;
  });
  chips.append(button);
}

// ---------- the way in ----------

const roomy = desk.clientWidth > 980;
const home = roomy ? desk.clientWidth - Math.max(260, desk.clientWidth * 0.2) : desk.clientWidth / 2;
function arrive() {
  face(roomy ? -1 : 1);
  rest();
  if (roomy) showBubble();
  else nudge.hidden = false;
  cue('hop');
}
if (calm.matches) {
  x = home;
  draw();
  arrive();
} else {
  x = desk.clientWidth + place.offsetWidth / 2;
  draw();
  walkTo(home, arrive);
}
