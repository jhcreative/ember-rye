import { useId, useRef, useState } from "react";
import { Button, DeleteButton, Select, TextInput } from "../primitives";
import { MAX_MOMENT_LABEL_LEN, MAX_VIDEO_MOMENTS, type VideoBlock } from "../../lib/section/video";
import { timelineIssues, type EditorMoment, type SectionAnchorOption } from "../../lib/section/video-timeline";
import { formatClock, parseClock } from "../../lib/video-timeline";

// VideoTimelineFields (BACKLOG-0498): the single Video block's timeline, under VideoFields in its
// panel. A watch page's film, so only the Video block has it; a gallery's films do not (0447's
// "two jobs": a watch page opens with one film).
//
//   Starts at · Length · Key moments (time, name; up to eight) · Transcript
//
// Times are typed as a clock ("1:17", "1:02:03") and stored as whole seconds; each clock field keeps
// the author's own text while it doesn't parse yet, and says so. A moment that is half made, out of
// order, at a second another moment already has, or past the film's end stays here, flagged in
// words, and is left out of the save (PQ-21, `pruneVideoTimeline`); the backend refuses all four.
// The Transcript is picked from this page's Sections that carry an anchor (BACKLOG-0416), never
// typed; its text becomes the VideoObject's transcript.

const CLOCK_HELP = "Write a time like 1:17 or 1:02:03.";

function ClockInput({
  id,
  label,
  seconds,
  onChange,
  error,
  placeholder,
}: {
  id: string;
  label: string;
  seconds: number | null | undefined;
  onChange: (seconds: number | null) => void;
  error?: string;
  placeholder: string;
}) {
  const [draft, setDraft] = useState(seconds == null ? "" : formatClock(seconds));
  // The draft follows a value that changes UNDER it (the save toast's Undo); the author's own
  // typing never trips it, since what they type parses to the value it commits.
  const [seen, setSeen] = useState(seconds ?? null);
  if ((seconds ?? null) !== seen) {
    setSeen(seconds ?? null);
    if (parseClock(draft) !== (seconds ?? null)) setDraft(seconds == null ? "" : formatClock(seconds));
  }
  const unreadable = draft.trim() !== "" && parseClock(draft) === null;
  return (
    <TextInput
      id={id}
      label={label}
      value={draft}
      placeholder={placeholder}
      onChange={(next) => {
        setDraft(next);
        const parsed = parseClock(next);
        setSeen(parsed);
        onChange(parsed);
      }}
      error={unreadable ? CLOCK_HELP : error}
    />
  );
}

export function VideoTimelineFields({
  value,
  onChange,
  anchors,
}: {
  value: VideoBlock;
  onChange: (patch: Partial<VideoBlock>) => void;
  /** This page's Sections that carry an anchor: the Transcript's choices. */
  anchors: readonly SectionAnchorOption[];
}) {
  const uid = useId();
  const moments = (value.moments ?? []) as EditorMoment[];
  // Stable row keys, so a removed row takes its own draft with it.
  const next = useRef(moments.length);
  const [keys, setKeys] = useState(() => moments.map((_, i) => i));
  if (keys.length !== moments.length) {
    const fresh = moments.map(() => next.current++);
    setKeys(fresh);
  }
  const issues = timelineIssues(value, anchors);
  const setMoments = (list: EditorMoment[]) => onChange({ moments: list as VideoBlock["moments"] });

  const transcript = (value.transcript_anchor ?? "").trim();
  const transcriptOptions = [
    ...anchors.map((a) => ({ value: a.anchor, label: a.label })),
    ...(issues.transcript ? [{ value: transcript, label: `#${transcript} (not on this page)` }] : []),
  ];

  return (
    <>
      <ClockInput
        id={`${uid}-start`}
        label="Starts at"
        seconds={value.start}
        placeholder="0:00"
        onChange={(s) => onChange({ start: s })}
        error={issues.start ?? undefined}
      />
      <ClockInput
        id={`${uid}-duration`}
        label="Length"
        seconds={value.duration}
        placeholder="4:32"
        onChange={(s) => onChange({ duration: s })}
        error={issues.duration ?? undefined}
      />
      <fieldset className="tlr-video-moments-editor">
        <legend className="tlr-video-moments-editor-legend">Key moments</legend>
        {moments.map((m, i) => (
          <div key={keys[i] ?? i} className="tlr-video-moments-editor-row" role="group" aria-label={`Moment ${i + 1}`}>
            <ClockInput
              id={`${uid}-m${keys[i] ?? i}-time`}
              label="Starts at"
              seconds={m.seconds}
              placeholder="1:17"
              onChange={(s) => setMoments(moments.map((x, j) => (j === i ? { ...x, seconds: s } : x)))}
              error={issues.moments[i]?.time ?? undefined}
            />
            <TextInput
              id={`${uid}-m${keys[i] ?? i}-label`}
              label="Name"
              value={m.label ?? ""}
              maxLength={MAX_MOMENT_LABEL_LEN}
              placeholder="What happens here"
              onChange={(text) => setMoments(moments.map((x, j) => (j === i ? { ...x, label: text } : x)))}
              error={issues.moments[i]?.label ?? undefined}
            />
            <DeleteButton
              label={`Remove moment ${(m.label ?? "").trim() || i + 1}`}
              onClick={() => {
                setKeys(keys.filter((_, j) => j !== i));
                setMoments(moments.filter((_, j) => j !== i));
              }}
            />
          </div>
        ))}
        {moments.length < MAX_VIDEO_MOMENTS ? (
          <Button
            variant="text"
            className="tlr-add-item"
            onClick={() => {
              setKeys([...keys, next.current++]);
              setMoments([...moments, { label: "", seconds: null }]);
            }}
          >
            Add a moment
          </Button>
        ) : (
          <p className="tlr-admin-hint">A video holds {MAX_VIDEO_MOMENTS} key moments.</p>
        )}
      </fieldset>
      {anchors.length > 0 || transcript ? (
        <Select
          id={`${uid}-transcript`}
          label="Transcript"
          placeholder="None"
          options={transcriptOptions}
          value={transcript}
          onChange={(v) => onChange({ transcript_anchor: v || null })}
          error={issues.transcript ?? undefined}
        />
      ) : (
        <p className="tlr-admin-hint">Give the transcript's Section an anchor to link it here.</p>
      )}
    </>
  );
}
