// The character's body: where it stands, when it walks, sleeps, gets dragged
// and falls back to the "floor" (the top edge of the taskbar).
import { screen } from 'electron';
import type { Motion } from '../shared/types';

export const PET_W = 140;
export const PET_H = 150;

const WALK_SPEED = 55; // pixels per second
const GRAVITY = 2600; // pixels per second squared
const SLEEP_AFTER_MS = 4 * 60 * 1000;
const TICK_MS = 16;

/** wander = stroll at random; left/right = go to that edge and stay; still = stand where it is. */
export type WalkMode = 'wander' | 'left' | 'right' | 'still';

export interface MotionCallbacks {
  move(x: number, y: number): void;
  view(motion: Motion, facing: 1 | -1): void;
  landed(): void;
}

interface Floor {
  floorY: number;
  minX: number;
  maxX: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const between = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

export class PetMotion {
  x = 0;
  y = 0;
  facing: 1 | -1 = 1;
  mode: Motion = 'idle';
  walkMode: WalkMode = 'wander';

  private vy = 0;
  private targetX = 0;
  private nextDecisionAt = 0;
  private lastActiveAt = Date.now();
  private held = false;
  private grab = { dx: 0, dy: 0 };
  private timer: NodeJS.Timeout | null = null;
  private lastTick = Date.now();
  private sentX = NaN;
  private sentY = NaN;
  private tickCount = 0;

  constructor(private readonly cb: MotionCallbacks) {}

  start(): void {
    const wa = screen.getPrimaryDisplay().workArea;
    this.x = wa.x + wa.width - PET_W - between(80, 320);
    this.y = wa.y + wa.height - PET_H;
    this.scheduleDecision(1500, 3500);
    this.flush();
    this.cb.view(this.mode, this.facing);
    this.lastTick = Date.now();
    this.timer = setInterval(this.tick, TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Carries on after stop(), from where it was. */
  resume(): void {
    if (this.timer) return;
    this.lastTick = Date.now();
    this.lastActiveAt = Date.now();
    this.timer = setInterval(this.tick, TICK_MS);
  }

  /** Any click, hotkey or message counts as the user paying attention. */
  noteInteraction(): void {
    this.lastActiveAt = Date.now();
  }

  /** While held, the character stands still (chat open, or it is working). */
  setHeld(held: boolean): void {
    this.held = held;
    if (held) {
      this.lastActiveAt = Date.now();
      if (this.mode === 'idle' || this.mode === 'walk' || this.mode === 'sleep') this.setMode('busy');
    } else if (this.mode === 'busy') {
      this.lastActiveAt = Date.now();
      this.setMode('idle');
      this.scheduleDecision(2500, 6000);
    }
  }

  sleep(): void {
    if (this.mode === 'idle' || this.mode === 'walk') this.setMode('sleep');
  }

  wake(): void {
    this.lastActiveAt = Date.now();
    if (this.mode === 'sleep') {
      this.setMode(this.held ? 'busy' : 'idle');
      this.scheduleDecision(2500, 6000);
    }
  }

  get asleep(): boolean {
    return this.mode === 'sleep';
  }

  setWalkMode(walkMode: WalkMode): void {
    this.walkMode = walkMode;
    if (this.mode === 'walk') this.setMode('idle');
    // Left and right start at once, so the choice is visible straight away.
    if (this.mode === 'idle' && (walkMode === 'left' || walkMode === 'right')) this.startWalk();
    else this.scheduleDecision(1500, 4000);
  }

  startDrag(): void {
    const cursor = screen.getCursorScreenPoint();
    this.grab = { dx: cursor.x - this.x, dy: cursor.y - this.y };
    this.lastActiveAt = Date.now();
    this.setMode('drag');
  }

  endDrag(): void {
    if (this.mode !== 'drag') return;
    this.vy = 0;
    this.setMode('fall');
  }

  private floor(): Floor {
    const display = screen.getDisplayNearestPoint({
      x: Math.round(this.x + PET_W / 2),
      y: Math.round(this.y + PET_H / 2),
    });
    const wa = display.workArea;
    return {
      floorY: wa.y + wa.height - PET_H,
      minX: wa.x,
      maxX: wa.x + wa.width - PET_W,
    };
  }

  private scheduleDecision(minMs: number, maxMs: number): void {
    this.nextDecisionAt = Date.now() + between(minMs, maxMs);
  }

  private setMode(mode: Motion, facing: 1 | -1 = this.facing): void {
    if (mode === this.mode && facing === this.facing) return;
    this.mode = mode;
    this.facing = facing;
    this.cb.view(mode, facing);
  }

  /** Returns false when there is nowhere to go. */
  private startWalk(): boolean {
    const f = this.floor();
    let target = this.x;
    if (this.walkMode === 'left' || this.walkMode === 'right') {
      // Head for that edge; once there, stay (and keep facing that way).
      target = this.walkMode === 'left' ? f.minX : f.maxX;
      if (Math.abs(target - this.x) < 2) return false;
    } else {
      if (f.maxX - f.minX < 160) return false;
      for (let i = 0; i < 8; i++) {
        target = between(f.minX, f.maxX);
        if (Math.abs(target - this.x) >= 120) break;
      }
    }
    this.targetX = target;
    this.setMode('walk', target >= this.x ? 1 : -1);
    return true;
  }

  private tick = (): void => {
    const now = Date.now();
    const dt = Math.min(0.05, (now - this.lastTick) / 1000);
    this.lastTick = now;
    this.tickCount++;

    switch (this.mode) {
      case 'drag': {
        const cursor = screen.getCursorScreenPoint();
        this.x = cursor.x - this.grab.dx;
        this.y = cursor.y - this.grab.dy;
        break;
      }
      case 'fall': {
        this.vy += GRAVITY * dt;
        this.y += this.vy * dt;
        const f = this.floor();
        if (this.y >= f.floorY) {
          this.y = f.floorY;
          this.vy = 0;
          this.x = clamp(this.x, f.minX, f.maxX);
          this.setMode(this.held ? 'busy' : 'idle');
          this.scheduleDecision(1500, 4000);
          this.cb.landed();
        }
        break;
      }
      case 'walk': {
        const f = this.floor();
        this.targetX = clamp(this.targetX, f.minX, f.maxX);
        const step = WALK_SPEED * dt;
        const dx = this.targetX - this.x;
        if (Math.abs(dx) <= step) {
          this.x = this.targetX;
          this.setMode('idle');
          this.scheduleDecision(2500, 8000);
        } else {
          this.x += Math.sign(dx) * step;
        }
        this.y = f.floorY;
        break;
      }
      case 'idle': {
        if (now - this.lastActiveAt > SLEEP_AFTER_MS) {
          this.setMode('sleep');
        } else if (now >= this.nextDecisionAt) {
          if (this.walkMode === 'left' || this.walkMode === 'right') {
            // Back to its edge after being dragged away or after the chat closed.
            if (!this.startWalk()) this.scheduleDecision(2000, 4000);
          } else if (this.walkMode === 'wander' && Math.random() < 0.7) this.startWalk();
          else this.scheduleDecision(2000, 6000);
        }
        break;
      }
      case 'sleep':
      case 'busy':
        break;
    }

    // Twice a second, make sure a standing character is still on the floor
    // (the taskbar may have moved, or a monitor was unplugged).
    if (this.tickCount % 30 === 0 && (this.mode === 'idle' || this.mode === 'busy' || this.mode === 'sleep')) {
      const f = this.floor();
      this.x = clamp(this.x, f.minX, f.maxX);
      if (this.y < f.floorY - 1) {
        this.vy = 0;
        this.setMode('fall');
      } else {
        this.y = f.floorY;
      }
    }

    this.flush();
  };

  private flush(): void {
    const rx = Math.round(this.x);
    const ry = Math.round(this.y);
    if (rx === this.sentX && ry === this.sentY) return;
    this.sentX = rx;
    this.sentY = ry;
    this.cb.move(rx, ry);
  }
}
