import { useState } from "react";

import { NumberInput, Segmented, SidePanel, TextInput } from "../primitives";
import type { MediaBlock } from "../../lib/section/media-block";
import {
  isUnresolvedBinding,
  unresolvedBindingMessage,
} from "../../lib/section/unresolved-binding";

// MediaBlockEditor (FEEDS-02c / 03) — the in-place authoring body for a Feed block. Mirrors
// the Image block's gallery preview: a CENTERED headline (the feed binding's own `title`,
// the way a gallery shows its title) over a centered control row — the feed NAME (read-only,
// bold, the identifier — not a dropdown), a small branded count input ("Show"), and a
// "Replace" link that opens a feed picker (the same SidePanel + list an Image block uses to
// replace a gallery). The single-item template + CSS come from the binding's composer; this
// block only chooses WHICH feed and HOW MANY (D-4).

/** One feed binding as the block config sees it: name + optional headline + default window. */
export type FeedMeta = { name: string; title: string; count: number | null };

interface MediaBlockEditorProps {
  block: MediaBlock;
  onChange: (block: MediaBlock) => void;
  /** Feeds offered in the Replace picker — this page's own bindings AND the site-level
   *  registry, merged by the caller (workbench.$slug.code.tsx, 2026-08-18). */
  feeds: FeedMeta[];
  /** BACKLOG-0057 — the SITE registry's names alone: what `render-page.server.ts` resolves.
   *  A strict subset of `feeds` above, and the difference is the whole point: a page-level
   *  feed is offerable here and renders as nothing, so `feeds` cannot answer "will this
   *  resolve?" and this can. */
  resolvableFeedNames?: string[];
}

export function MediaBlockEditor({
  block,
  onChange,
  feeds,
  resolvableFeedNames = [],
}: MediaBlockEditorProps) {
  const [replacing, setReplacing] = useState(false);
  const selected = feeds.find((f) => f.name === block.feed_name);
  // BACKLOG-0057 — the lookup that would fail was ALREADY being performed one line up; its
  // `undefined` result simply was not surfaced. This is the honest version of it, asked of
  // the registry the renderer reads rather than the one the picker offers.
  const unresolved = isUnresolvedBinding(block.feed_name, resolvableFeedNames)
    ? unresolvedBindingMessage("feed", block.feed_name ?? "", "panel")
    : null;

  // Every update SPREADS the current block. Rebuilding it field-by-field was survivable
  // while a media block had two fields; with placement + panel on it, a rebuild silently
  // discards the author's panel labels the next time they nudge the count. Spread once,
  // here and below, so adding a field later cannot reintroduce that.
  const update = (patch: Partial<MediaBlock>) => onChange({ ...block, ...patch });

  const pick = (name: string) => {
    update({ feed_name: name });
    setReplacing(false);
  };

  // Switching placement carries the labels across rather than dropping them, so a toggle
  // to inline and back is not a retype. The schema forbids labels on an inline block
  // (422), so they are cleared on the way out and defaulted on the way in.
  const setPlacement = (next: "inline" | "panel") => {
    if (next === "panel") {
      update({
        placement: "panel",
        panel: block.panel ?? {
          title: selected?.title || "More",
          trigger_label: "Open",
          intro: null,
        },
      });
    } else {
      update({ placement: "inline", panel: null });
    }
  };

  const panelFields =
    block.placement === "panel" && block.panel ? (
      <div className="tlr-media-block-panel-fields">
        <TextInput
          label="Panel title"
          value={block.panel.title}
          onChange={(v) => update({ panel: { ...block.panel!, title: v } })}
        />
        <TextInput
          label="Button label"
          value={block.panel.trigger_label}
          onChange={(v) => update({ panel: { ...block.panel!, trigger_label: v } })}
        />
        <TextInput
          label="Intro (optional)"
          value={block.panel.intro ?? ""}
          onChange={(v) => update({ panel: { ...block.panel!, intro: v || null } })}
        />
      </div>
    ) : null;

  const picker = (
    <SidePanel open={replacing} onClose={() => setReplacing(false)} title="Replace feed">
      {feeds.length > 0 ? (
        <ul className="tlr-add-list">
          {feeds.map((f) => {
            const isSelected = f.name === block.feed_name;
            return (
              <li key={f.name}>
                <button
                  type="button"
                  className="tlr-add-choice tlr-feed-choice"
                  onClick={() => pick(f.name)}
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
      ) : (
        <p className="tlr-admin-hint">
          No feeds yet. Add and style one in this page's Feeds tab, or in the site-wide
          Feeds settings.
        </p>
      )}
    </SidePanel>
  );

  // No feeds available at all — the honest hint (nothing to reference yet).
  if (feeds.length === 0) {
    return (
      <div className="tlr-media-block-editor" role="group" aria-label="Feed block">
        <p className="tlr-admin-hint">
          No feeds yet. Add and style one in this page's Feeds tab, or in the site-wide
          Feeds settings, then reference it here.
        </p>
      </div>
    );
  }

  // A feed exists but none is chosen for this block yet — a centered call to pick one.
  //
  // BACKLOG-0057: this branch used to swallow a DIFFERENT state. A block naming a feed that
  // has since been deleted also lands here, and rendering only "Choose a feed…" told the
  // author they had never picked one — when in fact they had, and it vanished. Naming it is
  // the whole ask of the ticket: the visitor already sees a section missing, and the author
  // was the only person who could not find out why.
  if (!selected) {
    return (
      <div className="tlr-media-block-editor tlr-media-block-empty" role="group" aria-label="Feed block">
        {unresolved ? <p className="tlr-admin-hint">{unresolved}</p> : null}
        <button
          type="button"
          className="tlr-image-block-replace"
          onClick={() => setReplacing(true)}
        >
          {unresolved ? "Choose another feed…" : "Choose a feed…"}
        </button>
        {picker}
      </div>
    );
  }

  return (
    <div className="tlr-media-block-editor" role="group" aria-label="Feed block">
      {/* BACKLOG-0057, the QUIET half. `selected` is truthy here, so this block looks fully
          configured — but the picker offers a merged site ∪ page list while the renderer
          resolves the SITE registry alone (BIND-01). A page-level feed is therefore choosable
          and renders as nothing, and nothing said so. */}
      {unresolved ? <p className="tlr-admin-hint">{unresolved}</p> : null}

      {/* The feed's optional headline, WYSIWYG-parity with the public gallery title. In a
          panel the public page shows the PANEL's title instead, so the preview drops it
          too rather than showing a heading the visitor will never see. */}
      {selected.title && block.placement !== "panel" ? (
        <h2 className="tlr-gallery-title tlr-media-block-title">{selected.title}</h2>
      ) : null}

      {/* Centered control row: read-only bold name · Show <count> · Replace. */}
      <div className="tlr-media-block-controls">
        <span className="tlr-media-block-name">{selected.name}</span>
        <NumberInput
          label="Show"
          labelPlacement="floating"
          min={1}
          max={100}
          value={block.count ?? null}
          placeholder={selected.count != null ? String(selected.count) : undefined}
          onChange={(n) => update({ count: n })}
        />
        <Segmented
          label="Placement"
          hideLabel
          options={[
            { value: "inline", label: "On the page" },
            { value: "panel", label: "In a panel" },
          ]}
          value={block.placement}
          onChange={setPlacement}
        />
        <button
          type="button"
          className="tlr-image-block-replace"
          onClick={() => setReplacing(true)}
        >
          Replace
        </button>
      </div>

      {panelFields}
      {picker}
    </div>
  );
}
