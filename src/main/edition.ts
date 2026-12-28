// Which build this is. The Lite installer (build/lite.js) leaves out the packages behind the
// built-in brain, the natural voice and speech recognition, and marks its package.json with
// "lite": true. Lite then hides what needs them: it thinks with Groq, Claude or GPT and reads
// aloud with the Windows voices. BUDDY_LITE=1 makes a copy run from the project folder act
// the same way.
import * as fs from 'node:fs';
import * as path from 'node:path';

function markedLite(): boolean {
  try {
    const file = path.resolve(__dirname, '..', '..', 'package.json');
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as { lite?: unknown }).lite === true;
  } catch {
    return false;
  }
}

export const LITE = process.env.BUDDY_LITE === '1' || markedLite();
export const APP_TITLE = LITE ? 'Desktop Buddy Lite' : 'Desktop Buddy';
/** Windows knows the app by this. The same as appId in package.json and build/lite.js. */
export const APP_ID = LITE ? 'local.desktop-buddy.lite' : 'local.desktop-buddy';
export const NOT_IN_LITE = 'The Lite version does not have this. The full Desktop Buddy does.';
