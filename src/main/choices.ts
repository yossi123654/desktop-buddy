// Choices made from the right-click menu (the look, how it walks, the morning
// briefing, listening for the name), kept between runs in a small JSON file in
// the app's data folder. No Electron imports.
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface Choices {
  look?: string;
  walk?: string;
  /** The morning briefing; on unless turned off. */
  briefing?: boolean;
  /** The local date (YYYY-MM-DD) of the last briefing, so there is one a day. */
  lastBriefing?: string;
  /** Listening for the buddy's name; off unless turned on. */
  wake?: boolean;
}

export class ChoiceStore {
  constructor(private readonly dir: string) {}

  private get file(): string {
    return path.join(this.dir, 'choices.json');
  }

  read(): Choices {
    // look.json is where the look was kept before there were other choices.
    for (const file of [this.file, path.join(this.dir, 'look.json')]) {
      try {
        const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (value && typeof value === 'object') return value as Choices;
      } catch {
        // Missing or unreadable; try the next one.
      }
    }
    return {};
  }

  save(patch: Choices): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ ...this.read(), ...patch }, null, 2));
    } catch {
      // Not saved; the choice still applies until the app quits.
    }
  }
}
