import { useState } from "react";

import { SidePanel, Textarea, TextInput } from "../primitives";
import { CtaFrameImageControl } from "./CtaFrameFields";
import type { FeedMeta } from "./MediaBlockEditor";
import styles from "./PanelBlockEditor.module.scss";

// PanelBlockEditor (BACKLOG-0078) — the authoring body for a "CTA Stay" (a placeable
// panel trigger). Named for what it does to the reader: it keeps them on the page, where the
// Section editor's "+ CTA Go" sends them somewhere.
//
// A panel block is a button that opens an already-configured feed in a side panel, placed
// wherever the author wants the button. It is deliberately NOT a feed block with a flag: a
// `MediaBlock(placement="panel")` is *a feed that renders as a panel*, and this is *a trigger
// that opens one*. The distinction is what lets Bloom put "Book a call" in the middle of a
// page without that position also being where the feed lives.
//
// It reads as the Feed block's panel fields do, on purpose — the same three labels in the same
// order, so an author who has configured one recognises the other. What it does NOT carry is
// the placement toggle or the "Show N" count control: a trigger has one placement by
// definition, and the record window belongs to the feed it opens.
//
// The feed name is READ-ONLY text with a "Replace" link, exactly like the Feed block's — the
// identifier, not a dropdown. Same reason: a feed is chosen from what the page actually binds,
// and a select would invite typing a name that does not exist.

export interface PanelBlockShape {
  type: "panel";
  feed_name: string;
  count?: number | null;
  // The PAGE-side frame (ADR-0085) — before the click.
  title?: string | null;
  description?: string | null;
  image?: { media_id: string; alt: string; placement: "float-left" | "float-right" } | null;
  // The DRAWER — after the click.
  panel: { title: string; trigger_label: string; intro: string | null };
}

interface PanelBlockEditorProps {
  block: PanelBlockShape;
  onChange: (block: PanelBlockShape) => void;
  /** Feeds offered in the Replace picker — this page's own bindings AND the site-level
   *  registry, merged by the caller (workbench.$slug.code.tsx, 2026-08-18). */
  feeds: FeedMeta[];
}

export function PanelBlockEditor({ block, onChange, feeds }: PanelBlockEditorProps) {
  const [replacing, setReplacing] = useState(false);

  // SPREAD the current block on every update. Rebuilding it field-by-field is what silently
  // dropped an author's panel labels in the Feed block the moment they nudged another
  // control — the same trap, avoided the same way (MediaBlockEditor's own note).
  const update = (patch: Partial<PanelBlockShape>) => onChange({ ...block, ...patch });
  const setPanel = (patch: Partial<PanelBlockShape["panel"]>) =>
    update({ panel: { ...block.panel, ...patch } });

  if (feeds.length === 0) {
    return (
      <div className="tlr-media-block-editor" role="group" aria-label="CTA Stay">
        <p className="tlr-admin-hint">
          No feeds yet. Add and style one in this page's Feeds tab, or in the site-wide
          Feeds settings, then a panel trigger can open it.
        </p>
      </div>
    );
  }

  return (
    <div className="tlr-media-block-editor" role="group" aria-label="CTA Stay">
      {/* THE FEED BLOCK'S OWN CONTROL ROW, not a lookalike (BACKLOG-0081).
          As first written this row invented four class names that read like the Feed block's
          and were not: `tlr-media-block-head`, `tlr-media-block-feed`, and — worst —
          `tlr-util-link`, which is a MIXIN. A className of "tlr-util-link" has no styling
          behind it at all, so the Replace control rendered as a raw browser button beside an
          unstyled span, on the surface an author uses to configure the block. `app.scss:6441`
          had already written that trap down in prose ("that is a MIXIN … which is the PQ-24
          defect, a class that never painted") one release before this component walked into
          it. These three classes are the ones that actually paint. */}
      <div className="tlr-media-block-controls">
        <span className="tlr-media-block-name">{block.feed_name}</span>
        <button
          type="button"
          className="tlr-image-block-replace"
          onClick={() => setReplacing(true)}
        >
          Replace
        </button>
      </div>

      {/* PRIMARY (floats left, wide screens) / SECONDARY (floats right) — the Section
          editor's own shape (its floated image beside flowing content), applied to this
          block's two halves rather than to one image inside one column (John, 2026-08-13).
          Primary is the PAGE-SIDE FRAME (ADR-0085), previewed as its PUBLISHED
          composition (PQ-23): image beside a left-justified title/description/button,
          image on whichever side is chosen, mirroring `.tlr-cta-panel` in app.scss
          exactly. The trigger's own label lives IN IT — it is the visible button text on
          the page — not in secondary with the fields that describe the drawer. Secondary
          is everything that describes the DRAWER, after the click, not before it. TWO
          separate cards, not one shared box — each half reads as its own group. */}
      <div className={styles.grid}>
        <div
          className={`${styles.card} ${styles.preview}`}
          data-side={block.image?.placement === "float-right" ? "right" : "left"}
        >
          <CtaFrameImageControl
            image={block.image ?? null}
            onChange={(image) => update({ image })}
          />
          <div className={`${styles.content} tlr-wb-preview`}>
            <input
              className={styles.title}
              value={block.title ?? ""}
              onChange={(e) => update({ title: e.target.value })}
              placeholder="Title on the page"
              aria-label="Title on the page"
            />
            <Textarea
              id="panel-description"
              label="Description"
              value={block.description ?? ""}
              onChange={(v) => update({ description: v || null })}
              placeholder="Description"
              rows={3}
            />
            <input
              className={styles.trigger}
              value={block.panel.trigger_label}
              onChange={(e) => setPanel({ trigger_label: e.target.value })}
              placeholder="Button label"
              aria-label="Button label"
            />
          </div>
        </div>

        <div className={`${styles.card} ${styles.secondary}`}>
          <TextInput
            label="Panel title"
            value={block.panel.title}
            onChange={(v) => setPanel({ title: v })}
          />
          <Textarea
            id="panel-intro"
            label="Intro (optional)"
            value={block.panel.intro ?? ""}
            onChange={(v) => setPanel({ intro: v || null })}
            rows={3}
          />
        </div>
      </div>

      <SidePanel
        open={replacing}
        onClose={() => setReplacing(false)}
        title="Replace feed"
      >
        <ul className="tlr-add-list">
          {feeds.map((f) => {
            const isSelected = f.name === block.feed_name;
            return (
              <li key={f.name}>
                <button
                  type="button"
                  className="tlr-add-choice tlr-feed-choice"
                  onClick={() => {
                    update({ feed_name: f.name });
                    setReplacing(false);
                  }}
                  disabled={isSelected}
                  aria-current={isSelected ? "true" : undefined}
                >
                  <span className="tlr-feed-choice-text">
                    <span className="tlr-add-choice-label">{f.title || f.name}</span>
                    <span className="tlr-add-choice-hint">{f.name}</span>
                  </span>
                  {isSelected ? (
                    <span className="tlr-feed-choice-selected">✓ Selected</span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </SidePanel>
    </div>
  );
}
