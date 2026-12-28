// The character window. It only draws and reports mouse gestures; the main
// process decides where the window is and what the character is doing.
import type { PetCue, PetView } from '../shared/types';

const pet = document.getElementById('pet') as unknown as SVGSVGElement;
const char = document.getElementById('char') as unknown as SVGGElement;

let view: PetView = { motion: 'idle', activity: 'none', facing: 1 };

function applyView(next: PetView): void {
  view = next;
  for (const cls of Array.from(pet.classList)) {
    if (cls.startsWith('m-') || cls.startsWith('a-')) pet.classList.remove(cls);
  }
  pet.classList.add(`m-${next.motion}`, `a-${next.activity}`);
  pet.style.setProperty('--facing', String(next.facing));
}

function playCue(cue: PetCue): void {
  const cls = `cue-${cue}`;
  pet.classList.remove(cls);
  // Force a reflow so the animation restarts if the same cue plays twice.
  void pet.getBoundingClientRect();
  pet.classList.add(cls);
  window.setTimeout(() => pet.classList.remove(cls), 650);
}

const customImg = document.getElementById('custom-img') as unknown as SVGImageElement;

function showPicture(dataUrl: string | null): void {
  // Only pictures handed over by the main process, never a web address.
  if (dataUrl && dataUrl.startsWith('data:image/')) {
    customImg.setAttribute('href', dataUrl);
    pet.classList.add('custom');
  } else {
    customImg.removeAttribute('href');
    pet.classList.remove('custom');
  }
}

window.buddy.onPetView(applyView);
window.buddy.onPetCue(playCue);
window.buddy.onPetImage(showPicture);
window.buddy.onPetTheme((theme) => {
  for (const cls of Array.from(pet.classList)) {
    if (cls.startsWith('theme-')) pet.classList.remove(cls);
  }
  // Sunset is the default (the colours on the svg itself in pet.css) and needs no class.
  if (/^[a-z]+$/.test(theme) && theme !== 'sunset') pet.classList.add(`theme-${theme}`);
});
window.buddy.onPetEyes((x, y) => {
  // The whole character is mirrored when it faces left, so mirror the look too.
  pet.style.setProperty('--ex', String(x * view.facing));
  pet.style.setProperty('--ey', String(y));
});

// ---------- mouse: hover, click, drag, right-click ----------

const DRAG_THRESHOLD = 5;
let down: { x: number; y: number; id: number } | null = null;
let dragging = false;

char.addEventListener('mouseenter', () => window.buddy.petHover(true));
char.addEventListener('mouseleave', () => {
  if (!down) window.buddy.petHover(false);
});

char.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  down = { x: e.screenX, y: e.screenY, id: e.pointerId };
  dragging = false;
  char.setPointerCapture(e.pointerId);
});

char.addEventListener('pointermove', (e) => {
  if (!down || dragging) return;
  if (Math.hypot(e.screenX - down.x, e.screenY - down.y) > DRAG_THRESHOLD) {
    dragging = true;
    window.buddy.petDragStart();
  }
});

function release(isClick: boolean): void {
  if (!down) return;
  const wasDragging = dragging;
  down = null;
  dragging = false;
  if (wasDragging) window.buddy.petDragEnd();
  else if (isClick) window.buddy.petClick();
  if (!char.matches(':hover')) window.buddy.petHover(false);
}

char.addEventListener('pointerup', (e) => {
  if (e.button === 0) release(true);
});
char.addEventListener('pointercancel', () => release(false));
char.addEventListener('lostpointercapture', () => release(false));
window.addEventListener('blur', () => {
  if (dragging) release(false);
});

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.buddy.petMenu();
});
