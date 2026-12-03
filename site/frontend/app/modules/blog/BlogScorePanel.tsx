// The optimization-score aside (BLOG-11) — the Blog module's `ItemAside`, docked beside the
// Post editor's writing surface. It is a live, DEBOUNCED, ADVISORY read over the working draft:
// it renders the SEO+AEO checklist + the transparent score, and points each failing check at
// the field/tab that fixes it. It NEVER mutates content and NEVER gates publish (AC-11.03) —
// there is no setter or publish call anywhere below; it only reads the `content` prop.
//
// The scoring itself is the pure, node-tested `blog-score.ts`; this component is the thin React
// shell (debounce + a11y + routing to the fix). Same split as BlogIndex ⟶ blog-index.ts.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";

import { Pointer } from "../../components/primitives/Pointer";
import type { ModuleItemAsideProps } from "../types";
import {
  summarize,
  type CheckResult,
  type CheckStatus,
  type ScoreBlock,
  type ScoreInput,
} from "./blog-score";
import styles from "./BlogScorePanel.module.scss";

// Live-draft debounce (AC-11.04): recompute only after the author pauses, not per keystroke.
const DEBOUNCE_MS = 450;

// The block projection core passes (`{ type }`-bearing nodes) satisfies ScoreBlock structurally;
// the pure scorer narrows by discriminator at runtime, so this widening cast is honest.
function toScoreInput(c: ModuleItemAsideProps["content"]): ScoreInput {
  return { ...c, blocks: c.blocks as unknown as ScoreBlock[] };
}

// Where each check's `field` sends the author (AC-11.06). "page" = the Post settings tab (the
// index route); "content" = the body (Panels) tab. Matches core's CORE_TAB_ROUTE.
function fixHref(field: CheckResult["field"], itemSlug: string): string {
  return field === "content" ? `/workbench/${itemSlug}/content` : `/workbench/${itemSlug}`;
}
function fixLabel(field: CheckResult["field"]): string {
  return field === "content" ? "Fix in Content" : "Fix in Post";
}

// The status mark (SHAPE, not just colour — AC-11.07) + the word a screen reader announces.
const MARK: Record<CheckStatus, string> = { pass: "✓", fail: "!", na: "–" };
const STATUS_WORD: Record<CheckStatus, string> = {
  pass: "Passing",
  fail: "Needs work",
  na: "Not applicable",
};

// A plain-language band for the number, so the score is legible without reading colour.
function band(score: number): string {
  if (score >= 80) return "Good";
  if (score >= 50) return "Fair";
  return "Needs work";
}

function CheckRow({ check, itemSlug }: { check: CheckResult; itemSlug: string }) {
  return (
    <li className={`${styles.row} ${styles[check.status]}`}>
      <span className={styles.mark} aria-hidden="true">
        {MARK[check.status]}
      </span>
      <span className={styles.body}>
        <span className={styles.label}>
          {/* SR-only status word so pass/fail is never conveyed by colour alone. */}
          <span className={styles.srOnly}>{STATUS_WORD[check.status]}: </span>
          {check.label}
        </span>
        <span className={styles.message}>{check.message}</span>
        {check.status === "fail" ? (
          <Link className={styles.fix} to={fixHref(check.field, itemSlug)}>
            {fixLabel(check.field)}
            <Pointer direction="right" className={styles.fixArrow} />
          </Link>
        ) : null}
      </span>
    </li>
  );
}

export function BlogScorePanel({ content, itemSlug }: ModuleItemAsideProps) {
  // Debounce: hold the last SETTLED input; a change schedules an update, cleared if another
  // change lands within the window. `sig` (value-stable) is the effect dep so an unchanged
  // draft never re-fires the timer.
  const input = toScoreInput(content);
  const sig = JSON.stringify(input);
  const [snapshot, setSnapshot] = useState<ScoreInput>(input);
  useEffect(() => {
    const t = setTimeout(() => setSnapshot(input), DEBOUNCE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sig is input's value-stable form; input itself is a new object every render and would re-fire the timer
  }, [sig]);

  const summary = useMemo(() => summarize(snapshot), [snapshot]);

  // Open by default. The old default-collapse-on-Content rule (Jony, BLOG-12) is gone with the
  // condition that motivated it: core now mounts this aside on the SETTINGS tab ONLY (John,
  // 2026-07-28), so it no longer rides the Content tab stealing the writing measure. Its advice
  // is about the fields on the tab it now lives on, so open is the useful resting state; the
  // toggle stays a real toggle for an author who wants the number without the checklist.
  const [open, setOpen] = useState(true);

  const seo = summary.results.filter((r) => r.group === "seo");
  const aeo = summary.results.filter((r) => r.group === "aeo");

  return (
    <aside
      className={`${styles.panel} ${open ? "" : styles.collapsed}`}
      aria-label="Optimization score"
    >
      <div className={styles.head}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {/* The Pointer follows the AXIS THIS PANEL MOVES ON (John, 2026-07-28): right to
              open, left to close. ADR-0019 assigns up/down to open/close, but that reads an
              accordion, which grows DOWNWARD. This rail does not — it collapses and expands
              HORIZONTALLY, handing its 300px back to the writing surface (see `.collapsed`),
              so a down caret pointed at motion that never happens. Turning the mark onto the
              axis the panel actually travels keeps ADR-0019's real promise — one mark that
              rotates to face where the thing goes — rather than its letter. Flagged for the
              ADR: this is the first horizontal disclosure in the app. */}
          <Pointer direction={open ? "left" : "right"} className={styles.toggleArrow} />
          <span className={styles.title}>Optimization</span>
        </button>
        {/* aria-live so the number + summary are re-announced after the debounce settles, but
            politely (not per keystroke). The band word + "N of M" carry the meaning without
            relying on the ring colour. */}
        <p className={styles.scoreLine} aria-live="polite">
          <span className={styles.score}>{summary.score}</span>
          <span className={styles.scoreOf}>/100</span>
          <span className={styles.band}>{band(summary.score)}</span>
        </p>
        <p className={styles.summaryLine}>
          {summary.passed} of {summary.passed + summary.failed} checks passing
          {summary.na > 0 ? ` · ${summary.na} n/a` : ""}
        </p>
      </div>

      {open ? (
        <div className={styles.lists}>
          {/* The two group headings are GONE VISUALLY (John, 2026-07-28) — the split now reads
              as the same hairline that already separates every check, nothing louder. They stay
              in the DOM as SR-only text because each <section> is `aria-labelledby` them: delete
              the elements and both regions lose their accessible names, which is a real loss for
              no visual gain. Hidden, not removed. */}
          <section className={styles.group} aria-labelledby={`${itemSlug}-seo-h`}>
            <h3 id={`${itemSlug}-seo-h`} className={styles.srOnly}>
              Search (SEO)
            </h3>
            <ul className={styles.list}>
              {seo.map((c) => (
                <CheckRow key={c.id} check={c} itemSlug={itemSlug} />
              ))}
            </ul>
          </section>
          <section className={styles.group} aria-labelledby={`${itemSlug}-aeo-h`}>
            <h3 id={`${itemSlug}-aeo-h`} className={styles.srOnly}>
              Answer engines (AEO)
            </h3>
            <ul className={styles.list}>
              {aeo.map((c) => (
                <CheckRow key={c.id} check={c} itemSlug={itemSlug} />
              ))}
            </ul>
          </section>
          <p className={styles.foot}>Advisory only — it never blocks publishing.</p>
        </div>
      ) : null}
    </aside>
  );
}
