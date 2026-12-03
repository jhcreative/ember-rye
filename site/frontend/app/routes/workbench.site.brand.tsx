import { useState } from "react";
import { useOutletContext } from "react-router";
import {
  Button,
  ColorInput,
  ImageControl,
  Label,
  Segmented,
  SidePanel,
  Stack,
  TextInput,
  useImagePicker,
} from "../components/primitives";
import { VerifyPanel } from "./workbench.alterations";
import { AlterationsPanel } from "../components/AlterationsPanel";
import { joinWordmark } from "../lib/site-name";
import { brandTheme, TAILOR_BRAND_DEFAULTS } from "../lib/contrast";
import { footerImageId, footerScrimPercent } from "../lib/footer-image";
import { responsiveSrc } from "../lib/media-url";

// BACKLOG-0511 — the footer image's one preview frame: the footer's own shape, under its scrim.
const FOOTER_FRAMES = [{ variant: "footer" as const }];

// The backend's cap on title_suffix (schemas/site_settings.py TITLE_SUFFIX_MAX), mirrored live.
const TITLE_SUFFIX_MAX = 60;

// BACKLOG-0101 — the wordmark spacing presets, in em. "" = the face's own tracking.
const TRACKING_PRESETS = [
  { value: "", label: "Normal" },
  { value: "-0.02", label: "Tight" },
  { value: "0.05", label: "Wide" },
  { value: "0.1", label: "Wider" },
];
// BACKLOG-0546 — the image hero's scrim. "" = today's full 70% wash. The strength is raised at
// render to the least scrim at which the hero's words pass AA over any photograph
// (lib/hero-scrim.ts), so a light setting is never an unreadable one.
const SCRIM_STRENGTHS = [
  { value: "", label: "Standard" },
  { value: "50", label: "Light" },
  { value: "80", label: "Heavy" },
];
function scrimOptions(current: string) {
  const known = SCRIM_STRENGTHS.some((o) => o.value === current);
  return known ? SCRIM_STRENGTHS : [...SCRIM_STRENGTHS, { value: current, label: `${current}%` }];
}
function trackingOptions(current: string) {
  const known = TRACKING_PRESETS.some((o) => o.value === current);
  return known ? TRACKING_PRESETS : [...TRACKING_PRESETS, { value: current, label: `${current}em` }];
}
import {
  BRAND_FIELDS,
  brandFieldStatus,
  type SiteOutletContext,
} from "./workbench.site";

// Site → Brand (John, 2026-09-18 — the Site tab's secondary row). The site's name and second
// line, the four brand colours with their live contrast readings, and the icon tiles that
// open the shared Site-icon panel — and, behind one saddle-stitch seam to the right, the
// ALTERATIONS LEDGER (John, 2026-09-18 pm: "Brand tab can show alterations as second panel
// on right using vertical seam motif"). The ledger is how this site differs from the house
// cut; brand is where an operator asks that question, so it sits beside the answer rather
// than behind a trigger. The form and its autosave live in the layout (workbench.site.tsx);
// this section only renders fields into it. AlterationsPanel fetches on mount, so the
// ledger loads for a Brand visit and for nothing else.
export function meta() {
  return [{ title: "Workbench · Site · Brand" }];
}

export default function EditorSiteBrand() {
  const { form, settings, onSubmit, openIconPanel } = useOutletContext<SiteOutletContext>();
  const [compareOpen, setCompareOpen] = useState(false);
  const markUrl = settings?.icon_mark ?? null;
  const faviconUrl = settings?.favicon_svg ?? settings?.favicon_ico ?? null;

  // BACKLOG-0511 — the footer photograph (John, 2026-11-24: "user can set footer background image
  // in UI"). Chosen through the shared ImagePicker, stored as a media id on the one settings form,
  // so it saves with the form's autosave like every other Brand field. The preview is the image
  // the footer loads (the 600 rung) under the scrim the footer paints: the strength comes from
  // the SAVED palette, the one the public footer is using.
  const pickImage = useImagePicker();
  const footerBinding = form.field("footer_image_media_id");
  const footerId = footerImageId(footerBinding.value);
  const footerScrim = footerScrimPercent(
    brandTheme({
      primary: settings?.brand_primary ?? TAILOR_BRAND_DEFAULTS.primary,
      secondary: settings?.brand_secondary ?? TAILOR_BRAND_DEFAULTS.secondary,
      background: settings?.brand_background ?? TAILOR_BRAND_DEFAULTS.background,
      text: settings?.brand_text ?? TAILOR_BRAND_DEFAULTS.text,
    }).quoteOverlay,
  );
  async function chooseFooterImage() {
    const r = await pickImage({ metadata: "none", title: "Footer Image" });
    if (r) footerBinding.onChange(r.media_id);
  }
  // BACKLOG-0559 — the 404 page's picture, chosen the same way.
  const notFoundBinding = form.field("not_found_media_id");
  const notFoundId = footerImageId(notFoundBinding.value);
  async function chooseNotFoundImage() {
    const r = await pickImage({ metadata: "none", title: "404 Picture" });
    if (r) notFoundBinding.onChange(r.media_id);
  }

  return (
    <form onSubmit={onSubmit}>
      <div className="tlr-config-grid tlr-config-grid--brand">
      <Stack gap="medium">
        <div className="tlr-section-head">
          <h2>Brand</h2>
        </div>
        {/* THE IDENTITY BOX (John, 2026-10-02): the name's two halves as one 300px group, and the
            wordmark's own settings stacked to its right under one label, "Wordmark Config". One
            unit, because they are one mark: what it says, and how it is set. It wraps to a single
            column on a phone (flex-wrap; no breakpoint needed). */}
        <div className="tlr-brand-identity">
          <div className="tlr-brand-names">
            {/* Site title — the site's name. Drives the header wordmark AND each page's <title>
                tail unless a Title suffix is set (0270). */}
            <TextInput label="Site title" placeholder="Your site name" {...form.field("site_title")} />
            {/* The lockup's second line (John, 2026-08-01) — part of the same mark. Optional:
                left blank, the wordmark is the single line it has always been. */}
            <TextInput
              label="Site subtitle"
              placeholder="Optional second line"
              {...form.field("site_subtitle")}
            />
          </div>
          {/* BACKLOG-0101 — the wordmark's case and spacing. Data, not a site-layer rule, so they
              reach /login and this Workbench header too (ADR-0076) and survive a rebuild. The
              header above re-renders with the saved value: the preview is the real mark. A
              tracking value set through the API outside the presets shows as its own option. */}
          <div className="tlr-wordmark-config">
            {/* Each toggle under its own caption, label-to-control as a text field is, so the two
                captions sit level with Site title and Site subtitle (John, 2026-10-02). */}
            <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-wordmark-case-label">
              <span id="tlr-wordmark-case-label" className="tlr-wordmark-caption">
                <Label>Wordmark Config</Label>
              </span>
              <Segmented
                label="Wordmark case"
                hideLabel
                options={[
                  { value: "", label: "As typed" },
                  { value: "uppercase", label: "UPPERCASE" },
                  { value: "lowercase", label: "lowercase" },
                ]}
                value={form.values.wordmark_case}
                onChange={form.field("wordmark_case").onChange}
              />
            </div>
            <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-wordmark-spacing-label">
              <span id="tlr-wordmark-spacing-label" className="tlr-wordmark-caption">
                <Label>Char Spacing</Label>
              </span>
              <Segmented
                label="Character spacing"
                hideLabel
                options={trackingOptions(form.values.wordmark_tracking_em)}
                value={form.values.wordmark_tracking_em}
                onChange={form.field("wordmark_tracking_em").onChange}
              />
            </div>
          </div>
        </div>
        {/* The next row: the two other names the site goes by, side by side (John, 2026-10-02),
            with no hint line under them ("remove the help text"). BACKLOG-0270 — the <title> tail;
            its placeholder is the name titles end with today, so blank visibly means "keep that". BACKLOG-0209 — whose name a post carries when the
            agency/admin account made it and nobody set a byline. */}
        <div className="tlr-brand-pair">
          <TextInput
            label="Title suffix"
            placeholder={
              joinWordmark(form.values.site_title, form.values.site_subtitle) ||
              "Your site name"
            }
            maxLength={TITLE_SUFFIX_MAX}
            {...form.field("title_suffix")}
          />
          <TextInput
            label="Default byline"
            placeholder="e.g. Heather Reilly Hiemstra"
            {...form.field("default_byline")}
          />
        </div>
        <div className="tlr-brand-row">
          <div className="tlr-brand-colors">
            {BRAND_FIELDS.map(({ key, label }) => {
              const binding = form.field(key);
              return (
                <ColorInput
                  key={key}
                  label={label}
                  value={binding.value}
                  onChange={binding.onChange}
                  status={brandFieldStatus(key, binding.value, form.values) ?? undefined}
                />
              );
            })}
          </div>

          {/* The DISPLAY ICON + FAVICON show the SAVED outcomes; clicking either opens
              the upload SidePanel. type=button so they never submit the settings form. */}
          <div className="tlr-brand-icons">
            <button
              type="button"
              className="tlr-icon-tile"
              onClick={openIconPanel}
              aria-label="Edit the site icon"
            >
              <span className="tlr-icon-tile-cap">Display icon</span>
              <span className="tlr-icon-tile-art">
                {markUrl ? <img src={markUrl} alt="" /> : <span className="tlr-icon-tile-empty">Add icon</span>}
              </span>
              {settings?.icon_alt ? <span className="tlr-admin-hint">{settings.icon_alt}</span> : null}
            </button>
            <button
              type="button"
              className="tlr-icon-tile"
              onClick={openIconPanel}
              aria-label="Edit the favicon"
            >
              <span className="tlr-icon-tile-cap">Favicon</span>
              <span className="tlr-icon-tile-art tlr-icon-tile-art--fav">
                {faviconUrl ? <img src={faviconUrl} alt="" /> : <span className="tlr-icon-tile-empty">—</span>}
              </span>
            </button>
          </div>
        </div>
        {/* BACKLOG-0546 — the image hero's scrim, beside the colours it is drawn in. "Behind the
            words" darkens only where the identity, title and nav sit and leaves the photograph
            its own colours elsewhere. */}
        <div className="tlr-wordmark-config">
          <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-hero-scrim-label">
            <span id="tlr-hero-scrim-label" className="tlr-wordmark-caption">
              <Label>Hero overlay</Label>
            </span>
            <Segmented
              label="Hero overlay shape"
              hideLabel
              options={[
                { value: "", label: "Whole photo" },
                { value: "gradient", label: "Behind the words" },
              ]}
              value={form.values.hero_scrim_shape === "full" ? "" : form.values.hero_scrim_shape}
              onChange={form.field("hero_scrim_shape").onChange}
            />
          </div>
          <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-hero-strength-label">
            <span id="tlr-hero-strength-label" className="tlr-wordmark-caption">
              <Label>Overlay Strength</Label>
            </span>
            <Segmented
              label="Hero overlay strength"
              hideLabel
              options={scrimOptions(form.values.hero_scrim_strength)}
              value={form.values.hero_scrim_strength}
              onChange={form.field("hero_scrim_strength").onChange}
            />
          </div>
          {/* BACKLOG-0546 — the page title again in the column once the hero scrolls away
              (shown, the house default), or not, when the page opens with its own headline. */}
          <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-hero-title-label">
            <span id="tlr-hero-title-label" className="tlr-wordmark-caption">
              <Label>Title Under Hero</Label>
            </span>
            <Segmented
              label="Page title under the hero"
              hideLabel
              options={[
                { value: "", label: "Shown" },
                { value: "hidden", label: "Hidden" },
              ]}
              value={form.values.hero_column_title}
              onChange={form.field("hero_column_title").onChange}
            />
          </div>
          {/* BACKLOG-0549 — the lead paragraph's drop cap (the house default), or a plain opening
              for a site that should not read as a book. */}
          <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-drop-cap-label">
            <span id="tlr-drop-cap-label" className="tlr-wordmark-caption">
              <Label>Drop Cap</Label>
            </span>
            <Segmented
              label="Drop cap on the first paragraph"
              hideLabel
              options={[
                { value: "", label: "On" },
                { value: "off", label: "Off" },
              ]}
              value={form.values.drop_cap}
              onChange={form.field("drop_cap").onChange}
            />
          </div>
          {/* BACKLOG-0554 — section headings and FAQ questions, centred (the house default) or left. */}
          <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-heading-align-label">
            <span id="tlr-heading-align-label" className="tlr-wordmark-caption">
              <Label>Headings</Label>
            </span>
            <Segmented
              label="Section heading alignment"
              hideLabel
              options={[
                { value: "", label: "Centred" },
                { value: "left", label: "Left" },
              ]}
              value={form.values.heading_align}
              onChange={form.field("heading_align").onChange}
            />
          </div>
          {/* BACKLOG-0577 — content links in the accessible blue (the house default) or the brand
              colour, which still falls back to the blue where it fails AA on the ground. */}
          <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-link-color-label">
            <span id="tlr-link-color-label" className="tlr-wordmark-caption">
              <Label>Links</Label>
            </span>
            <Segmented
              label="Link colour"
              hideLabel
              options={[
                { value: "", label: "Blue" },
                { value: "brand", label: "Brand" },
              ]}
              value={form.values.link_color}
              onChange={form.field("link_color").onChange}
            />
          </div>
          {/* BACKLOG-0577 — the blog index's newest post as a wide card at desktop, or the plain
              grid (the house default). */}
          <div className="tlr-wordmark-field" role="group" aria-labelledby="tlr-blog-lead-label">
            <span id="tlr-blog-lead-label" className="tlr-wordmark-caption">
              <Label>Blog Lead Card</Label>
            </span>
            <Segmented
              label="Blog index lead card"
              hideLabel
              options={[
                { value: "", label: "Off" },
                { value: "on", label: "On" },
              ]}
              value={form.values.blog_lead_card}
              onChange={form.field("blog_lead_card").onChange}
            />
          </div>
        </div>
        {/* BACKLOG-0511 — beside the icons in purpose: the other picture the site's chrome
            carries. Empty: "Add footer image". Set: the preview, Change and the trash. */}
        <div
          className="tlr-footer-image-field"
          role="group"
          aria-labelledby="tlr-footer-image-label"
          style={{ "--tlr-footer-scrim": `${footerScrim}%` } as React.CSSProperties}
        >
          <span id="tlr-footer-image-label">
            <Label>Footer image</Label>
          </span>
          <ImageControl
            noun="footer image"
            frames={FOOTER_FRAMES}
            actionsPlacement="below"
            previewUrl={footerId ? responsiveSrc(footerId, 600) : null}
            focalX={0.5}
            focalY={0.5}
            focalSet={false}
            onPick={() => void chooseFooterImage()}
            onClear={() => footerBinding.onChange("")}
          />
          <p className="tlr-admin-hint">
            Behind the footer text, under a dark overlay for legibility.
          </p>
        </div>
        {/* BACKLOG-0559 — the picture a visitor who misses a page sees, behind "Page not found". */}
        <div className="tlr-footer-image-field" role="group" aria-labelledby="tlr-not-found-image-label">
          <span id="tlr-not-found-image-label">
            <Label>404 picture</Label>
          </span>
          <ImageControl
            noun="404 picture"
            frames={FOOTER_FRAMES}
            actionsPlacement="below"
            previewUrl={notFoundId ? responsiveSrc(notFoundId, 600) : null}
            focalX={0.5}
            focalY={0.5}
            focalSet={false}
            onPick={() => void chooseNotFoundImage()}
            onClear={() => notFoundBinding.onChange("")}
          />
        </div>
      </Stack>

      {/* Saddle-stitch seam — decorative chrome (both columns carry their own <h2>). */}
      <div className="tlr-seam tlr-seam--vertical" aria-hidden="true" />

      <Stack gap="medium">
        {/* Compare is a blue link in line with the title, as every view's action is (ADR-0105 canon
            rule 6), and opens the compare UI in a SidePanel at least 600px wide where the screen
            has it (John, 2026-10-02). It used to sit under the ledger, out of sight. */}
        <div className="tlr-section-head">
          <h2>Alterations</h2>
          <Button variant="text" className="tlr-alt-compare-trigger" onClick={() => setCompareOpen(true)}>
            Compare
          </Button>
        </div>
        <AlterationsPanel />
        <SidePanel
          open={compareOpen}
          onClose={() => setCompareOpen(false)}
          title="Compare with another instance"
          titleTransform="none"
          panelWidthPx={600}
        >
          <VerifyPanel headless />
        </SidePanel>
      </Stack>
      </div>
    </form>
  );
}
