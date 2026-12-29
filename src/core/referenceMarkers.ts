import { looksLikeAuthorStart, VANCOUVER_AUTHOR } from "./referenceAuthors";

// PDF.js can put a superscript in a separate span or join it to the author.
// A bare number needs author context to distinguish it from a year or a page.
const author = String.raw`(?:\p{Lu}(?:\.|\s+\p{Lu}[\p{L}'’-]+)|Technical\b|${VANCOUVER_AUTHOR})`;
const number = String.raw`(?!(?:18|19|20|21)\d{2}\b)\d{1,4}`;
const plain = String.raw`(${number})(?:[ \t]*[.)](?=\s|\p{Lu})|(?=\s*${author}))`;
const key = String.raw`\[\s*((?=[^\]\n]{0,24}\d)[A-Za-z0-9][A-Za-z0-9+.:/_\-\s]{0,23}|\p{Lu}[\p{L}.,'’&\-\s]{1,60},\s*(?:18|19|20)\d{2}[a-z]?)\s*\]`;
// An issue number such as 12 (1), 55–68 is not a reference marker.
const parenthesized = String.raw`\(\s*(${number})\s*\)(?=\s*(?:\p{Lu}|de\b|van\b|von\b))`;
const label = `(?:${key}|${plain}|${parenthesized})`;

export const CITATION_MARKER = new RegExp(`^\\s*${label}\\s*`, "u");
const labeledStart = new RegExp(`(?:^|\\n)[ \\t]*${label}`, "gu");
const indexedMarker = new RegExp(String.raw`\[\s*(\d{1,4})\s*\]|(?<!\S)(?:${plain}|${parenthesized})`, "gu");

export function markerLabel(match: RegExpMatchArray | null): string | undefined {
  return match?.[1] || match?.[2] || match?.[3];
}

interface Marker {
  start: number;
  index?: number;
}

// Prefer one repeated numbering convention across the section. In particular,
// a wrapped (2) must not steal [2] from the next reference. Bare and dotted
// numbers share a sequence because PDF extraction can drop the punctuation.
export function referenceMarkers(text: string): { markers: Marker[]; end: number } {
  const groups = new Map<string, Marker[]>();
  for (const match of text.matchAll(labeledStart)) {
    const value = markerLabel(match)!;
    const index = /^\d+$/.test(value) ? Number(value) : undefined;
    if (match[2] && /\b(?:vol(?:ume)?|no|pp?)\.?\s*$/i.test(text.slice(Math.max(0, match.index! - 12), match.index))) continue;
    const group = index == null ? "key" : match[1] ? "bracket" : match[3] ? "parenthesis" : "number";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({ start: match.index!, index });
  }
  let markers: Marker[] = [];
  let end = text.length;
  for (const candidates of groups.values()) {
    const run: Marker[] = [];
    for (const [i, marker] of candidates.entries()) {
      const expected = (run.at(-1)?.index ?? 0) + 1;
      // A damaged label should not swallow the rest of the bibliography.
      // Require a bounded jump and a second label confirming the new sequence.
      if (marker.index == null || marker.index === expected ||
        (run.length > 0 && marker.index > expected && marker.index <= expected + 3
          && candidates[i + 1]?.index === marker.index + 1)) run.push(marker);
    }
    if (run.length <= markers.length) continue;
    if (run.length === 1) {
      // A single labeled paper has no sequence to validate. Require an
      // explicit first label at the start, author syntax and a publication date.
      if (groups.size !== 1 || candidates.length !== 1 || run[0]!.start !== 0
        || !looksLikeAuthorStart(text.replace(CITATION_MARKER, ""))
        || !/\b(?:18|19|20|21)\d{2}[a-z]?\b/u.test(text)) continue;
    }
    markers = run;
    const last = run.at(-1)!;
    end = candidates.find(marker => marker.start > last.start && marker.index != null
      && last.index != null && marker.index <= last.index)?.start ?? text.length;
  }
  return { markers, end };
}

export function normalizeSuperscripts(text: string): string {
  return text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, digit => digit.normalize("NFKC"));
}

export function findIndexedReferenceMarkers(text: string): Array<{ index: number; start: number }> {
  return [...normalizeSuperscripts(text).matchAll(indexedMarker)].map(match => ({
    index: Number(markerLabel(match)),
    start: match.index!
  }));
}
