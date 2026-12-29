import { surname } from "./normalize";

export const CONTINUATION_LINE = "\u0001";
const PARTICLE = String.raw`(?:[Dd]a|[Dd]e|[Dd]el|[Dd]en|[Dd]er|[Dd]i|[Dd]u|[Ll]a|[Ll]e|[Vv]an|[Vv]on)\s+`;
const WORD = String.raw`\p{Lu}[\p{L}'’-]+`;
export const SURNAME = String.raw`(?:${PARTICLE}){0,3}${WORD}(?:\s+${WORD}){0,2}`;
const INITIALS = String.raw`(?:[A-Z](?:\.-[A-Z])?\.(?:\s*[A-Z](?:\.-[A-Z])?\.){0,5}|[A-Z](?:-[A-Z])?(?=\s*[,;]))`;
export const INITIALS_FIRST = String.raw`(?:[A-Z]\.(?:-[A-Z]\.)?\s*){1,5}`;
const COMPACT_INITIALS = String.raw`[A-Z]{1,4}(?:-[A-Z])?(?=\s*(?:[,;.]|\((?:18|19|20)\d{2}|and\s+\p{Lu}|et\s+al\.?\s*\((?:19|20)\d{2}))`;
export const VANCOUVER_AUTHOR = String.raw`${SURNAME}\s+${COMPACT_INITIALS}`;
export const AUTHOR_YEAR = new RegExp(String.raw`^${SURNAME},\s*${INITIALS}[^()]{0,220}\((?:18|19|20)\d{2}[a-z]?\)\.`, "u");
const SURNAME_INITIALS = new RegExp(String.raw`^(${SURNAME})(?:,\s*${INITIALS}|\s+${COMPACT_INITIALS})`, "u");
const TRAILING_PARTICLE = new RegExp(String.raw`^(${WORD})\s+[A-Z]{1,4}\s+(?:de|van|von)(?:\s+(?:der|den))?(?=[,;]|\s+\(\d{4}\))`, "u");
const LEADING_INITIALS = new RegExp(String.raw`^${INITIALS_FIRST}(${SURNAME})(?=\s*[,;]|\s+(?:et\s+al\b|and,|(?:and|&)\s+[A-Z]\.[^\n]{1,60}[.,]))`, "u");
const INVERTED = new RegExp(String.raw`^(${SURNAME}),\s*${WORD}(?=[,.\s])`, "u");
const GIVEN_FIRST = new RegExp(String.raw`^${WORD}(?:\s+[A-Z]\.?){0,2}\s+(${SURNAME})(?=[,.]|\s+(?:and|&)\s)`, "u");
const ORGANIZATION = /^([A-Z][^\n,]{1,80}\b(?:Collaboration|Partnership)\b)[^\n]*\b(?:19|20)\d{2}[a-z]?\b/u;
const DITTO = /^[—–-]\.\s*(?:19|20)\d{2}[a-z]?\b/u;
const YEAR = /\b(?:18|19|20|21)\d{2}[a-z]?\b/u;

// Full given names also look like publishers and title fragments. Require an
// author-to-date or author-to-quoted-title transition before the first locator.
export function fullNameStart(head: string) {
  const inverted = head.match(INVERTED);
  const given = head.match(GIVEN_FIRST);
  if (!inverted && !given) return undefined;
  // A middle initial before a surname is not the end of the author list.
  const names = head.slice(0, 300).replace(/\b([A-Z])\.(?=\s+\p{Lu})/gu, "$1");
  if (inverted && /^[^\d“".]{1,240}[.,]\s*(?:[“"]|\(?(?:18|19|20)\d{2}[a-z]?\)?\.)/u.test(names)) return inverted[1];
  if (given && /^[^\d“".]{1,240}\.\s+(?:18|19|20)\d{2}[a-z]?\.\s/u.test(names)) return given[1];
  return undefined;
}

export function initialAuthor(text: string): string | undefined {
  return text.match(SURNAME_INITIALS)?.[1] || text.match(LEADING_INITIALS)?.[1] || text.match(TRAILING_PARTICLE)?.[1];
}

export function looksLikeAuthorStart(text: string): boolean {
  return Boolean(initialAuthor(text) || fullNameStart(text));
}

interface Start {
  start: number;
  author?: string;
  full: boolean;
}

// A section may mix initial-based, institutional and repeated authors. Only
// enable the less distinctive full-name pattern when it repeats or supplies
// the sole entry. Coauthors often move to the left margin in text-only PDFs.
export function authorStarts(text: string): Start[] {
  const candidates: Start[] = [];
  const lines = text.split("\n");
  const indents = lines.filter(line => line.startsWith(CONTINUATION_LINE)).length;
  const hanging = indents >= 3 && indents >= lines.length * 0.25;
  const visible = text.replaceAll(CONTINUATION_LINE, " ");
  // Some scans place the entire author column to the right of a detached
  // number column. Check initials there when almost every line is indented.
  const detached = indents > lines.length * 0.65 && lines.slice(0, 3).every(s => s.startsWith(CONTINUATION_LINE));
  for (const match of text.matchAll(/^[^\n]+/gm)) {
    const start = match.index!;
    const line = match[0].trimStart();
    if (!detached && line.startsWith(CONTINUATION_LINE)) continue;
    const head = visible.slice(start, start + 300).trimStart().replace(/^\[[\dloI \t]{1,8}\]?\s+/u, "");
    const author = initialAuthor(head) || line.match(ORGANIZATION)?.[1];
    if (author || DITTO.test(line)) candidates.push({ start, author: surname(author), full: false });
    else {
      // In year-last styles the date may be many lines after the first
      // author. A recurring hanging indent distinguishes names from prose.
      const full = fullNameStart(head) || (hanging
        ? head.match(GIVEN_FIRST)?.[1] || head.match(INVERTED)?.[1] : undefined);
      const shortByline = /^(?:\p{Lu}[^,.:]{0,40}|[12]\d{3})[,.:]/u.test(line);
      if (full || (hanging && !detached && shortByline
        && (YEAR.test(line) || text.startsWith("\n" + CONTINUATION_LINE, start + match[0].length)))) {
        candidates.push({ start, author: surname(full), full: true });
      }
    }
  }
  const allowFull = candidates.length === 1 || candidates.filter(c => c.full).length >= 2;
  const accepted: Start[] = [];
  for (const candidate of candidates) {
    if (candidate.full && !allowFull) continue;
    const previous = accepted.at(-1);
    if (previous) {
      const before = text.slice(previous.start, candidate.start).trimEnd();
      if (/(?:\b[Ii]n:?|,|;)$/.test(before) || (!YEAR.test(before) && !/[.!?]$/u.test(before))) continue;
    }
    accepted.push(candidate);
  }
  return accepted;
}
