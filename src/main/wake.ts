// Listening for the buddy's name: deciding whether what Whisper wrote down
// starts with the name ("Zuzu, what's the time?", "Hey Zuzu"). Whisper spells
// an unusual name in many ways ("Zoo zoo", "Suzu", "Zouzou"), so the match goes
// by a rough "sounds like" form. No Electron imports.

/** Words allowed before the name: "hey Zuzu", "OK Zuzu". The name later in a sentence does not count. */
const MAX_WORDS_BEFORE = 2;

/** Latin letters only, no accents, z = s, oo / ou / uu = u, ph = f, no doubled letters. */
export function soundKey(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/oo|ou|uu/g, 'u')
    .replace(/z/g, 's')
    .replace(/(.)\1+/g, '$1');
}

/** Letters only, for names not written in Latin letters (e.g. a Hebrew name). */
function plainKey(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-֑ͯ-ׇ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}]/gu, '');
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

export interface NameMatch {
  /** The words before the name ("hey"). */
  before: string;
  /** What was said after the name, without the comma: the request, if any. */
  after: string;
}

/** Finds the name near the start of a transcript, or returns null. */
export function findName(transcript: string, name: string): NameMatch | null {
  const latin = soundKey(name).length >= 2;
  const key = latin ? soundKey : plainKey;
  const target = key(name);
  if (!target) return null;
  // Short names must match exactly; longer ones may be one sound off ("Suzu", "Zuzo").
  const tolerance = target.length >= 4 ? 1 : 0;

  // \p{M}: vowel points and accents written as separate marks belong to their word.
  const words = [...transcript.matchAll(/[\p{L}\p{M}\p{N}'’-]+/gu)].map((m) => ({
    text: m[0],
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));

  for (let i = 0; i < words.length && i <= MAX_WORDS_BEFORE; i++) {
    // The name as one word ("Zuzu"), or written as two ("Zoo zoo", "Zu zu").
    for (const span of [1, 2]) {
      const piece = words.slice(i, i + span);
      if (piece.length < span) continue;
      const heard = key(piece.map((w) => w.text).join(''));
      if (!heard || editDistance(heard, target) > tolerance) continue;
      return {
        before: transcript.slice(0, piece[0].start).trim(),
        after: transcript
          .slice(piece[piece.length - 1].end)
          .replace(/^[\s,.!?;:،—–-]+/, '')
          .trim(),
      };
    }
  }
  return null;
}

/** How many words a piece of text has. */
export function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).length;
}
