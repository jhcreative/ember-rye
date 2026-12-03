import { useId, type ReactNode } from "react";

import "./workbench-section.scss";

// WorkbenchSection — a Workbench view's title, its actions right after it, then its body
// (ADR-0105 canon rule 4, John 2026-10-01: "move the +Coupon control to the header inline after
// Coupons title … NEVER put these kinds of controls at bottom where user may not see at first
// load"; "same with save button - put at top with other controls and keep visible when page
// scrolls").
//
// THE HEAD PINS WHOLE (canon rule 6, John 2026-10-01: "never let wayfinding (titles) and actions
// (buttons) scroll out of sight and leave user without context"): the title and the actions are
// one sticky band, a direct child of the section, so its sticky range is the whole section. It
// pins directly under the section row (its measured height, `--tlr-site-tabs-bar-h`, set by
// SectionTabs; 0 where there is no section row, as on a module pillar's tabs).
//
// `actions` is the add control first, then the Save, in reading order. A positional insert (a
// "+Panel" between blocks) is not an action here: the place you click is where the thing goes.

interface WorkbenchSectionProps {
  title: string;
  /** The view's add control and explicit Save, in that order. Pinned on scroll. */
  actions?: ReactNode;
  /** One short line under the title row (a hint, ≤ 60 characters, BACKLOG-0294). */
  note?: ReactNode;
  children: ReactNode;
}

export function WorkbenchSection({
  title,
  actions,
  note,
  children,
}: WorkbenchSectionProps) {
  const headingId = useId();
  return (
    <section className="tlr-wb-section" aria-labelledby={headingId}>
      <div className="tlr-wb-section-head">
        <h2 id={headingId} className="tlr-wb-section-title">
          {title}
        </h2>
        {actions ? (
          <div className="tlr-wb-section-actions">{actions}</div>
        ) : null}
      </div>
      {note ? (
        <p className="tlr-admin-hint tlr-wb-section-note">{note}</p>
      ) : null}
      <div className="tlr-wb-section-body">{children}</div>
    </section>
  );
}
