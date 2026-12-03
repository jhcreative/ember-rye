// The Video block's timeline in the editor (BACKLOG-0498): what each field says while the author
// works, and what reaches the save. The ONE rule for both: `timelineIssues` names a problem on the
// field that has it, and `pruneVideoTimeline` leaves out exactly the values it names, so a flag in
// red and a value left unsaved can't disagree (PQ-21; the backend re-validates and is the authority).

import type { VideoBlock } from "./video";
import { asSeconds, formatClock } from "../video-timeline";

/** A moment while it is being made: its time may not parse yet. */
export type EditorMoment = { label: string; seconds: number | null };

/** A Section on this page that carries an anchor: a Transcript choice. */
export type SectionAnchorOption = { anchor: string; label: string };

type SectionLike = { type: string; anchor?: string | null; headline?: { inlines?: { text?: string }[] } };

/** The page's Sections with an author-set anchor (BACKLOG-0416), first one per anchor, in order. */
export function sectionAnchorOptions(blocks: readonly { type: string }[]): SectionAnchorOption[] {
  const out: SectionAnchorOption[] = [];
  const seen = new Set<string>();
  for (const b of blocks) {
    if (b.type !== "section") continue;
    const s = b as SectionLike;
    const anchor = (s.anchor ?? "").trim();
    if (!anchor || seen.has(anchor)) continue;
    seen.add(anchor);
    const heading = (s.headline?.inlines ?? []).map((i) => i.text ?? "").join("").trim();
    out.push({ anchor, label: heading ? `${heading} (#${anchor})` : `#${anchor}` });
  }
  return out;
}

export type TimelineIssues = {
  start: string | null;
  duration: string | null;
  moments: { time: string | null; label: string | null }[];
  transcript: string | null;
};

const AFTER_END = "After the film's end: not saved.";

/** What is wrong with the timeline, field by field, in the author's words (no dashes, PQ-34). */
export function timelineIssues(block: VideoBlock, anchors: readonly SectionAnchorOption[]): TimelineIssues {
  const duration = asSeconds(block.duration);
  const start = asSeconds(block.start);
  const moments = (block.moments ?? []) as EditorMoment[];
  const taken = new Map<number, number>();
  const issues: TimelineIssues = {
    start: start !== null && duration !== null && start >= duration ? AFTER_END : null,
    duration: block.duration === 0 ? "A film runs at least one second." : null,
    moments: moments.map((m, i) => {
      const label = (m.label ?? "").trim();
      const seconds = asSeconds(m.seconds);
      if (seconds === null) return { time: label ? "Add when it starts to save this moment." : null, label: null };
      if (!label) return { time: null, label: "Name this moment to save it." };
      if (duration !== null && seconds >= duration) return { time: AFTER_END, label: null };
      const first = taken.get(seconds);
      if (first !== undefined && first !== i) {
        return { time: `Moment ${first + 1} starts at ${formatClock(seconds)} too: only that one is saved.`, label: null };
      }
      taken.set(seconds, i);
      return { time: null, label: null };
    }),
    transcript: null,
  };
  const anchor = (block.transcript_anchor ?? "").trim();
  if (anchor && !anchors.some((a) => a.anchor === anchor)) {
    issues.transcript = "No Section on this page has that anchor: search won't read a transcript.";
  }
  return issues;
}

/** The block as the save sends it: the timeline's complete, in-range values only, moments in time
 *  order, one per second, and every empty field absent (T-1). Untouched keys stay untouched. */
export function pruneVideoTimeline(block: VideoBlock): VideoBlock {
  if (!("start" in block) && !("duration" in block) && !("moments" in block) && !("transcript_anchor" in block)) {
    return block;
  }
  const out = { ...block } as VideoBlock & Record<string, unknown>;
  const duration = asSeconds(block.duration);
  const start = asSeconds(block.start);
  if (duration === null || duration === 0) delete out.duration;
  else out.duration = duration;
  if (start === null || start === 0 || (duration && start >= duration)) delete out.start;
  else out.start = start;

  const kept: { label: string; seconds: number }[] = [];
  const seen = new Set<number>();
  for (const m of (block.moments ?? []) as EditorMoment[]) {
    const label = (m.label ?? "").trim();
    const seconds = asSeconds(m.seconds);
    if (!label || seconds === null || seen.has(seconds) || (duration && seconds >= duration)) continue;
    seen.add(seconds);
    kept.push({ label, seconds });
  }
  kept.sort((a, b) => a.seconds - b.seconds);
  if (kept.length > 0) out.moments = kept;
  else delete out.moments;

  const anchor = (block.transcript_anchor ?? "").trim();
  if (anchor) out.transcript_anchor = anchor;
  else delete out.transcript_anchor;
  return out;
}
