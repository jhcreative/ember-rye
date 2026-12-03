// A Video block's timeline (BACKLOG-0498): its start, its key moments, its length, and the `?t=`
// links that name a moment. ONE module, read by the render (the moments row), the JSON-LD (Clip,
// duration), the enhancer (where a press starts the player) and the editor (the clock fields), so
// the link a reader presses, the Clip an engine reads and the second the player starts at are the
// same number from the same function.
//
// Framework-free and DOM-free: the public enhancer imports it (public-enhance.ts's rule).
//
// THE `?t=` CONTRACT. Google's key moments need each Clip's `url` to open the watch page with the
// player at the moment's start. A moment's link is that url: `?t=<seconds>` on the page's own path,
// so without JavaScript it is a plain link that reloads the page at that address, and with it the
// press starts the player in place. `?t=` names the page's FIRST Video block; a later Video block's
// links add `v=<id>`, so two films on one page never answer the same link.

import { MAX_VIDEO_SECONDS } from "./section/video";
import { YOUTUBE_ID_RE } from "./youtube";

export type VideoMomentView = { label?: string | null; seconds?: number | null };

/** A whole number of seconds the edge would take, or null. */
export function asSeconds(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_VIDEO_SECONDS ? v : null;
}

/** 77 → "1:17", 3723 → "1:02:03": the clock a reader sees on a moment and an author types. */
export function formatClock(total: number): string {
  const s = Math.max(0, Math.floor(total));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "1:17", "01:17", "1:02:03" or a bare "77" → seconds; anything else (or past the cap) → null. */
export function parseClock(text: string | null | undefined): number | null {
  const t = (text ?? "").trim();
  if (!/^\d{1,5}(:\d{2}){0,2}$/.test(t)) return null;
  const parts = t.split(":").map(Number);
  if (parts.slice(1).some((p) => p > 59)) return null;
  const total = parts.reduce((acc, p) => acc * 60 + p, 0);
  return total <= MAX_VIDEO_SECONDS ? total : null;
}

/** 272 → "PT4M32S": the VideoObject's ISO 8601 duration. */
export function isoDuration(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}${s || (!h && !m) ? `${s}S` : ""}`;
}

/** The moments a page states: complete (a label and a second), in time order, one per second.
 *  The edge already refuses anything else; this is the render's backstop for a value that
 *  arrived another way, so a page never links a moment the JSON-LD would not state. */
export function publishedMoments(moments: readonly VideoMomentView[] | null | undefined): { label: string; seconds: number }[] {
  const out: { label: string; seconds: number }[] = [];
  for (const m of Array.isArray(moments) ? moments : []) {
    const label = (m?.label ?? "").trim();
    const seconds = asSeconds(m?.seconds);
    if (!label || seconds === null) continue;
    if (out.length > 0 && seconds <= out[out.length - 1].seconds) continue;
    out.push({ label, seconds });
  }
  return out;
}

/** A moment's link: `?t=77` for the page's first Video block, `?v=<id>&t=77` for a later one. */
export function momentQuery(seconds: number, id: string, first: boolean): string {
  return first ? `?t=${seconds}` : `?v=${id}&t=${seconds}`;
}

/** Where the page's own address asks a film to start: `?t=77` (or `77s`, YouTube's own spelling)
 *  for the first Video block, or for the block whose id `v` names. Null when it names none. */
export function requestedStart(search: string, id: string, first: boolean): number | null {
  const q = new URLSearchParams(search);
  const v = q.get("v");
  if (v !== null ? v !== id || !YOUTUBE_ID_RE.test(v) : !first) return null;
  const m = /^(\d{1,5})s?$/.exec(q.get("t") ?? "");
  return m ? asSeconds(Number(m[1])) : null;
}

type TextRun = { text?: unknown };
type SectionNode = { type?: unknown; inlines?: TextRun[]; items?: { inlines?: TextRun[] }[] };

const runsText = (inlines: TextRun[] | undefined): string =>
  (Array.isArray(inlines) ? inlines : [])
    .map((i) => (typeof i?.text === "string" ? i.text : "")) // a citation marker carries no text
    .join("")
    .trim();

/** A Section's text as a transcript: its subheadings, paragraphs and list items, one per line, in
 *  order (the headline names the Section, "Transcript", and is not part of what was said). */
export function sectionTranscript(section: object): string {
  const content = (section as { content?: unknown }).content;
  const lines: string[] = [];
  for (const node of (Array.isArray(content) ? content : []) as SectionNode[]) {
    if (node?.type === "ul" || node?.type === "ol") {
      for (const item of Array.isArray(node.items) ? node.items : []) lines.push(runsText(item?.inlines));
    } else if (node?.type === "p" || node?.type === "h3") {
      lines.push(runsText(node.inlines));
    }
  }
  return lines.filter(Boolean).join("\n");
}
