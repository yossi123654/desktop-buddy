// Ask-before-acting. Every tool that touches the computer goes through here,
// and the answer always comes from a button the user clicks in the chat bubble.
import { randomUUID } from 'node:crypto';
import type { ChatEvent, PermissionDecision } from '../shared/types';

export interface PermissionRequest {
  /** Tool name; "Always allow" is remembered per tool for this session. */
  tool: string;
  title: string;
  detail: string;
  /** Whether "Always allow this session" is offered for this kind of action. */
  canAlways: boolean;
}

export class Permissions {
  private readonly pending = new Map<string, (decision: PermissionDecision) => void>();
  private readonly always = new Set<string>();

  constructor(
    private readonly emit: (event: ChatEvent) => void,
    private readonly onPendingChange: (pendingCount: number) => void,
  ) {}

  /** Resolves true if the user allowed the action. */
  async ask(req: PermissionRequest): Promise<boolean> {
    if (req.canAlways && this.always.has(req.tool)) return true;

    const id = randomUUID();
    const decision = await new Promise<PermissionDecision>((resolve) => {
      this.pending.set(id, resolve);
      this.onPendingChange(this.pending.size);
      this.emit({
        type: 'permission',
        id,
        title: req.title,
        detail: req.detail,
        canAlways: req.canAlways,
      });
    });

    if (decision === 'always' && req.canAlways) this.always.add(req.tool);
    return decision !== 'deny';
  }

  answer(id: string, decision: PermissionDecision): void {
    const resolve = this.pending.get(id);
    if (!resolve) return;
    this.pending.delete(id);
    this.emit({ type: 'permission-done', id, decision });
    this.onPendingChange(this.pending.size);
    resolve(decision);
  }

  /** Used when the user presses Stop or starts a new chat. */
  denyAll(): void {
    for (const id of Array.from(this.pending.keys())) this.answer(id, 'deny');
  }

  /** Forget "Always allow" choices. */
  resetSession(): void {
    this.always.clear();
  }
}
