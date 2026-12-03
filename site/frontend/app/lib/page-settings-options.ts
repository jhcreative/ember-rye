// The Page settings form's option tables and its author-name helper. Moved verbatim from
// routes/workbench.$slug.content.tsx on the v0.9.99 lane (BACKLOG-0283a): the form now also renders
// in the module pillar's SidePanel, and the move pays for those lines under BACKLOG-0233's length
// ratchet. The route imports every name back.

import type {
  ImageControlFrame,
  SegmentedOption,
} from "../components/primitives";
import type { HeroLayout } from "./api.server";

// Hero composition (HERO-01 Part B) — the page's hero layout, the REAL `hero_layout`
// field (no longer a placeholder). The Segmented binds to the master form's
// `hero_layout` and persists via save-on-navigate; "Image Hero" pairs with a picked
// `hero_media_id` (the upload drawer below). Switching away from image_hero keeps the
// image so switching back reuses it.
// The "Design" toggle — a Panels page's hero composition (the REAL `hero_layout` field).
// Author-facing labels: Simple | Hero Image | Hero Text. Hero Text shipped visible-but-
// disabled from 2026-07-04 until HERO-02 built it; it is now selectable and reveals the
// composition fields below. Only shown when Style = Panels; Hero Image reveals the image
// UI, Simple shows nothing extra.
//
// SIMPLE LEADS (John, 2026-08-04). The order now runs plainest-first: Simple, then the two
// heroes, so the list reads as increasing commitment rather than starting at the most
// elaborate option. It is also the most common answer for a child page, and the first
// segment is the one an author's eye rests on. The VALUES are untouched — this is display
// order only, and `hero_layout` still round-trips exactly as before.
export const TEMPLATE_OPTIONS: SegmentedOption<HeroLayout>[] = [
  { value: "simple_text", label: "Simple" },
  { value: "image_hero", label: "Hero Image" },
  { value: "text_hero", label: "Hero Text" },
  // BACKLOG-0148 — the same composition, in flow, no arrival.
  { value: "text_banner", label: "Text Banner" },
];

// The "Style" toggle now lives here in the Page tab's "Pattern" column (it was over the
// page title in the Content tab). It sets `content_mode` on the master form — the Content
// tab reads it to render the block editor (Panels) or the code buffers (Custom). Author-
// facing labels: Panels (the primary authoring surface) | Custom (bring-your-own HTML/JS/
// SCSS). The underlying values stay `blocks`/`code` (John, 2026-07-04).
// The frame sets each control shows. TRUE-TO-FINAL, both of them: a hero paints a 16:9
// landscape and a 4:5 portrait (the D-08 mobile rendition), and a card is only ever 4:3 —
// so a cover gets ONE frame, because a widescreen preview would show a crop that never
// ships. The portrait frame is the focal picker in both: the focal point exists to serve
// the crop that actually cuts something off.
//
// HERO stays `tall` (4:5); COVER moved to its own `card` (4:3) variant on 2026-08-16 —
// the two frames looked identical but named two DIFFERENT crops the moment the pillar
// card's own box widened to 4:3 (app.scss, 2026-08-15) while the hero's mobile crop did
// not. Sharing one variant after that would have shown the cover author a 4:5 preview for
// an image the public card serves at 4:3 — the exact "crop that never ships" this
// TRUE-TO-FINAL rule exists to prevent.
export const HERO_FRAMES: ImageControlFrame[] = [
  { label: "Background landscape", variant: "wide" },
  { label: "Portrait", variant: "tall", focal: true },
];
// No caption — the section's own "Cover image" Label already names it.
export const COVER_FRAMES: ImageControlFrame[] = [
  { variant: "card", focal: true },
];

// BACKLOG-0487: a top-level page's image is what it shares, so it previews the share's crop.
export const SHARE_FRAMES: ImageControlFrame[] = [
  { variant: "tall", focal: true },
];

export type EditMode = "code" | "blocks";
export const MODE_OPTIONS: SegmentedOption<EditMode>[] = [
  { value: "blocks", label: "Panels" },
  { value: "code", label: "Custom" },
];

// SEC-04 — the authorship-meta footer shows author identity as a DISPLAY NAME, never a
// login email. The backend no longer sends `page.author` / `page.last_edited_by` (the raw
// emails leaked the operator's PII on the public API); it sends the email-free
// `{first_name, last_name}` projections instead. This joins those parts into a human name,
// degrading to an em dash when no name resolves (the same "—" the footer showed before) —
// there is deliberately no email fallback, because the email is never on the wire.
export function authorName(
  parts:
    | { first_name?: string | null; last_name?: string | null }
    | null
    | undefined,
): string {
  const full = [parts?.first_name, parts?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();
  return full || "—";
}
