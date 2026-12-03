import s from "./traffic.module.scss";

// The Audience views' shared small pieces: a section's error line, and the labelled
// placeholders S4 and S5 fill. (The beacon-gap sentence and the period switch are their own
// modules, PeriodHead.tsx: only the views that draw them load them, which is
// what keeps Statements inside its chunk budget.)

/** §2.9 / §9.5: a failed section is one line — icon, words, Try again. Never stale numbers. */
export function SectionError({
  reason,
  onRetry,
  busy,
}: {
  reason: string;
  onRetry: () => void;
  busy: boolean;
}) {
  return (
    <p className={s.error} role="status">
      <span aria-hidden="true">△</span> Couldn&apos;t read traffic right now. {reason}{" "}
      {/* aria-disabled, not disabled (S6): a focused button that turns `disabled` drops focus to
          <body> the moment it's pressed. */}
      <button
        type="button"
        className={s.linkButton}
        onClick={busy ? undefined : onRetry}
        aria-disabled={busy}
      >
        Try again
      </button>
    </p>
  );
}

/**
 * Where a later slice's view goes. Labelled as not built — an empty frame, never sample data
 * dressed as a finding (PQ-5). S4 and S5 replace these components, not their contents.
 */
export function Placeholder({
  eyebrow,
  slice,
  children,
}: {
  eyebrow: string;
  slice: string;
  children: string;
}) {
  return (
    <section className={s.placeholder} aria-label={eyebrow}>
      <h2 className={s.eyebrow}>{eyebrow}</h2>
      <p>
        {children}{" "}
        <span className={s.slice}>Not built yet: arrives with the Traffic Ledger&apos;s {slice}.</span>
      </p>
    </section>
  );
}
