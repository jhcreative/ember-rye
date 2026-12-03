import { useState } from "react";

import { Stack, Cluster, Inline, Panel, Tab, Pointer } from "../components/primitives";
import { StatusNote } from "../components/status-note";
import styles from "./ops.design.module.scss";

// One signifier, four facings (ADR-0019). The disclosure toggle shows the live
// rotation: the SAME pointer turns down→up to mark open/close.
function PointerDemo() {
  const [open, setOpen] = useState(false);
  return (
    <Stack gap="medium">
      <Inline gap="wide">
        {(["up", "right", "down", "left"] as const).map((d) => (
          <span key={d} className={styles.pointerSample}>
            <Pointer direction={d} /> <code>{d}</code>
          </span>
        ))}
      </Inline>
      <button
        type="button"
        className={styles.disclosure}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Pointer direction={open ? "up" : "down"} />
        {open ? "Hide" : "Show"} details
      </button>
      {open ? (
        <p className={styles.note}>
          Disclosed content — the pointer rotated down→up to mark open/close
          (U/D = open/close; L/R = back/forward). aria-expanded lives on the
          button; the glyph is decorative.
        </p>
      ) : null}
    </Stack>
  );
}

// /ops/design — the design-language reference surface (gated under /ops, so
// agency-only; never public surface on a client instance). A living demo of
// design language v1: the type scale, the layout primitives, honest status, the
// single overlay elevation, and motion (with a prefers-reduced-motion path).
// Build features against THIS, not bespoke CSS. See docs/design/base-model-design-language.md.
export default function DesignReference() {
  return (
    <main className={styles.page}>
      <div className={styles.reveal}>
        <Stack gap="wide">
          <header>
            <p className={styles.kicker}>Design language v1</p>
            <h1>A quiet reading surface</h1>
            <p className={styles.lede}>
              Editorial in voice, near-invisible in mechanism. Every primitive and
              token on this page composes from one language.
            </p>
          </header>

          <Panel eyebrow="Type scale" title="Perfect fourth, fluid">
            <Stack gap="narrow">
              <h1>Heading one</h1>
              <h2>Heading two</h2>
              <h3>Heading three</h3>
              <h4>Heading four</h4>
              <h5>Heading five</h5>
              <h6>Heading six</h6>
              <p className={styles.measure}>
                Body copy is set in this site&rsquo;s body face and capped at a
                66-character measure for comfortable reading. The headings above
                are its display face. Both are chosen per site; the labels, help
                text and chrome around them stay in the utility face everywhere.
              </p>
            </Stack>
          </Panel>

          <Panel eyebrow="Primitives" title="Stack · Cluster · Inline">
            <Stack gap="medium">
              <Inline gap="narrow">
                <span className={styles.swatch} aria-hidden="true" />
                <span>Inline — a single row, vertically centred.</span>
              </Inline>
              <Cluster gap="narrow">
                {["events", "studio", "press", "about", "contact"].map((t) => (
                  <span key={t} className={styles.tag}>
                    {t}
                  </span>
                ))}
              </Cluster>
            </Stack>
          </Panel>

          <Panel eyebrow="Wayfinding" title="Pointer — one mark, four facings">
            <PointerDemo />
          </Panel>

          <Panel eyebrow="Complex primitive" title="Tab — physical tabs, router-driven">
            <Stack gap="narrow">
              <Tab
                label="Design reference sections (demo)"
                items={[
                  { id: "design", label: "Design reference", to: "/ops/design" },
                  { id: "ops", label: "Ops home", to: "/ops" },
                ]}
              />
              <p className={styles.note}>
                A <code>&lt;nav&gt;</code> of links styled as physical tabs — it
                looks like tabs but speaks as navigation. The active tab is the one
                matching the current route. In the page editor this bar drives
                lazily-loaded route panels and saves on switch (FORMS-02).
              </p>
            </Stack>
          </Panel>

          <Panel eyebrow="Honest status" title="Failure is spoken">
            <Stack gap="narrow">
              <StatusNote status="stale">
                Showing the last good copy from 14:02.
              </StatusNote>
              <StatusNote status="error">Couldn’t reach the events feed.</StatusNote>
              <StatusNote status="empty" />
            </Stack>
          </Panel>

          <Panel eyebrow="Elevation" title="One level, overlays only">
            <div className={styles.overlayDemo}>
              <div className={styles.overlay}>
                A floating overlay — the only place depth appears. Content surfaces
                stay flat.
              </div>
            </div>
          </Panel>

          <Panel eyebrow="Adaptive composition" title="Distinct per surface">
            <div className={styles.adaptive}>
              <div>Column A</div>
              <div>Column B</div>
            </div>
            <p className={styles.note}>
              Two columns on desktop; one on phone — resize to see the composition
              change.
            </p>
          </Panel>
        </Stack>
      </div>
    </main>
  );
}
