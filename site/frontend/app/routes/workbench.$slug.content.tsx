import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useState,
} from "react";
import { useFetcher, useOutletContext, useRouteLoaderData } from "react-router";

import {
  Stack,
  Cluster,
  TextInput,
  Textarea,
  Select,
  Segmented,
  Button,
  Pointer,
  Label,
  Value,
  Badge,
  Checkbox,
  ConfirmModal,
  ImageControl,
  type ImageControlFrame,
  SidePanel,
  Date as DateField,
  useImagePicker,
  type SelectOption,
  type SegmentedOption,
} from "../components/primitives";
import { CodeColumns } from "../components/code/CodeColumns";
import { firstIncompleteSectionIndex } from "../lib/section/section-model";
import { moduleRegistry } from "../modules";
import { AdminSurface } from "../modules/AdminSurface";
import { PLACEMENT_FOOTER, PLACEMENT_PILLAR, PLACEMENT_PRIVATE, placementOptions } from "../lib/page-tree";
import { pageViewUrl } from "../lib/page-view-url";
import {
  clearCover,
  coverPreviewUrl,
  focalFromPoint,
  nudgeFocal,
  FOCAL_CENTRE,
} from "../lib/page-cover";
import { SHARE_NOTE_THUMB_WIDTH, shareImageState, sharePreviewUrl } from "../lib/share-image";
import type { loader as rootLoader } from "../root";
import { addressNote, pageFullPath, renameSlugError } from "../lib/page-rename";
import { useForm } from "../components/forms/useForm";
import { PublishedDateField } from "../components/PublishedDateField"; // BACKLOG-0454
import { AspectToggle } from "../components/AspectToggle"; // BACKLOG-0499
import { StructuredDataFields } from "../components/StructuredDataFields"; // BACKLOG-0500
import type { HeroLayout, TagRead } from "../lib/api.server";
import type { EditorOutletContext } from "./workbench.$slug";
import { COVER_FRAMES, HERO_FRAMES, SHARE_FRAMES, MODE_OPTIONS, TEMPLATE_OPTIONS, authorName, type EditMode } from "../lib/page-settings-options";

type PageStatus = "draft" | "published";

// Page tab (the index tab at /workbench/:slug) — the page's settings, laid out as the
// two-column "Site UI" config pattern: a left FITTING block (the page's identity —
// parent, status, title, meta description, tags) and a right PATTERN block (how it's
// built — Code|Blocks mode + the hero layout), split by the brand's rotated saddle-stitch
// seam (`.tlr-config-grid`, shared with editor.site.tsx). The read-only authorship meta
// runs as a full-width footer beneath both. All fields bind to the master form via
// `{...form.field("x")}`; the parent route owns state + the save-on-navigate PUT.
// The Page tab. Its body is `PageSettingsBody`, which a module PILLAR also renders inside the
// header's "Page settings" SidePanel (BACKLOG-0283a): one form, two places, one component (PQ-4).
export default function EditorContentTab() {
  return <PageSettingsBody ctx={useOutletContext<EditorOutletContext>()} />;
}

/**
 * The page's settings. `inPanel` is the module-pillar SidePanel: the config fields only, in one
 * column (Placement + Status, Title, the words) with the authorship line at the foot. The
 * PATTERN column is left out there because on a module pillar it edits nothing (a disabled
 * Panels|Custom control and the module's name, since the module draws the page). John + Jony,
 * 2026-09-30: "side panel for modules with config part is sufficient and just skip the right
 * hand uneditable side". The View link it carried is kept, beside the panel's heading.
 */
export function PageSettingsBody({
  ctx,
  inPanel = false,
}: {
  ctx: EditorOutletContext;
  inPanel?: boolean;
}) {
  const { form, parents, allTags, page, allImages, setStatus, itemEditor } = ctx;
  const isPillar = (page.children ?? []).length > 0;
  // ADR-0047 §4 (MOD-ADMIN-02) — when this page is a module ITEM (a product/post), the tab
  // is the item, not the generic page: its "Page …" labels read the item noun (AC-MA2.03),
  // and the inert generic Style/Design LAYOUT options are removed (AC-MA2.04, the PQ-5 fix —
  // the fixed template forbids author layout choice, so the editor must not offer controls
  // `pageBody` ignores). Everything else — status, placement, meta, tags — stays. Scoped by
  // the calibration (the generic predicate), so a NORMAL page keeps all its options.
  const noun = itemEditor?.noun ?? "Page";
  const isItem = itemEditor != null;
  // A module ROOT (the /shop pillar itself, page_mode "module") — not one of its items.
  // Its body is rendered by the module, so two of the identity fields do not apply to it
  // (John, 2026-08-03): a COVER is the card a page shows in its parent's album grid, and a
  // module pillar is never a card in someone else's grid; TAGS syndicate a page into tag
  // hubs and feeds, which a storefront root does not join. Both were controls that wrote
  // values nothing downstream reads. Same predicate core already uses for the "module" badge
  // in the Pages list, so no module name enters core.
  const isModuleRoot = page.page_mode === "module";
  const rootData = useRouteLoaderData<typeof rootLoader>("root");

  // A PILLAR HAS NO COVER, BUT IT HAS A SHARE IMAGE. A cover is the card a page shows in its
  // PARENT's album grid; a pillar has no parent to be carded in (John, 2026-08-04). It still shares
  // a picture, so BACKLOG-0487 (John, 2026-11-04) gives the control back as what it does there.
  //
  // READ FROM THE LIVE FORM VALUE, not the saved page. Placement is chosen in the select a
  // few fields above this one, so choosing Pillar has to take the control away in the same
  // gesture — a page that must be saved before the editor tells the truth about itself is a
  // page the editor is lying about until then (PQ-5). "" decodes to Pillar too
  // (`decodePlacement`), so it is read as one here rather than left as a hole.
  const placementValue = form.values.placement ?? "";
  const isPlacedAsPillar = placementValue === PLACEMENT_PILLAR || placementValue === "";
  // A footer or private page has no parent either: BACKLOG-0487's share image is theirs too. A
  // module ITEM can sit in `private` and still has a real card, so it keeps its cover.
  const isTopLevel =
    !itemEditor &&
    (isPlacedAsPillar || placementValue === PLACEMENT_FOOTER || placementValue === PLACEMENT_PRIVATE);

  // The public View link, on this tab too (John, 2026-08-04) — the SAME rule the Content tab
  // uses, from the one place it is written (`lib/page-view-url`), not a second copy of it.
  const viewUrl = pageViewUrl(page);

  // ── RENAME-01 · the page's editable slug ────────────────────────────────────────
  // A rename is a distinct, consequential action (it relocates the live URL and writes
  // a redirect for every affected path) — never folded into the autosave master form,
  // never fired on blur. It gets its own explicit "Rename" affordance + confirmation
  // panel, matching the New-page create flow's slug field (same `slugError` rule,
  // reused via `renameSlugError`) rather than inventing a second validation story.
  //
  // Home is left off entirely (not merely disabled) — the backend refuses it outright
  // (409 HOME_PAGE_PROTECTED: home renders at "/", so it has no address to redirect
  // from), so offering a control that always fails would be dishonest (PQ-5).
  const currentParent = page._parentForWrite ?? null;
  const currentPath = pageFullPath(currentParent, page.slug);
  const [renamePanelOpen, setRenamePanelOpen] = useState(false);
  const renameForm = useForm<{ new_slug: string }>({
    initial: { new_slug: page.slug },
    validators: {
      new_slug: (v) => renameSlugError(v ?? "", page.slug),
    },
  });
  const renameFetcher = useFetcher<{ error: string | null }>();
  const renaming = renameFetcher.state !== "idle";
  const editorAction = `/workbench/${page.slug}`;
  function openRenamePanel() {
    // Re-seed from the CURRENT slug on every open — a stale draft from a previous
    // (cancelled or completed) rename attempt must never resurface.
    renameForm.reset({ new_slug: page.slug });
    setRenamePanelOpen(true);
  }
  const newPath = pageFullPath(currentParent, renameForm.values.new_slug);

  // A successful rename relocates this route to /workbench/{new slug} (the action
  // redirects — RENAME-01 relocates the page's identity, so staying on the OLD route
  // would strand the author on a now-404 address). This route module is NOT remounted
  // by that navigation (only a page-IDENTITY change remounts it, per EditorLayout's
  // `key={page.id}` — a rename keeps the same id), so the open panel would otherwise
  // sit open over the new page forever. Closing it the moment `page.slug` actually
  // changes is the honest signal that the rename landed.
  useEffect(() => {
    setRenamePanelOpen(false);
  }, [page.slug]);

  // The Code|Blocks mode field (moved here into the Pattern column) — same master-form
  // field the Content tab reads to pick its editing surface.
  const modeField = form.field("content_mode");
  const mode = (modeField.value ?? "blocks") as EditMode;

  // HERO-01 Part B — the hero image, now chosen through the SHARED ImagePicker (the one
  // image-selection surface for the whole editor). The picker owns upload + choose-from-
  // library; here we just take the chosen id → set the master form's hero_media_id +
  // composition and stash the url for an instant preview (the master form holds only the
  // id, and the loader isn't revalidated after our PUT).
  const pickImage = useImagePicker();
  const [uploadedHeroUrl, setUploadedHeroUrl] = useState<string | null>(null);
  const heroLayout = form.values.hero_layout;
  const heroMediaId = form.values.hero_media_id;
  // Resolve the preview URL: the freshly-picked url wins (instant, pre-merge-render),
  // else look the chosen id up in the merged library (an already-attached hero image).
  const heroPreviewUrl =
    uploadedHeroUrl ?? allImages.find((m) => m.id === heroMediaId)?.url ?? null;

  // Hero focal point (D-08) — the author clicks the Mobile preview to mark what must
  // stay framed in the 4:5 crop; null = auto-centre (the default). Stored as 0..1
  // fractions on the master form, persisted with the save-on-navigate PUT, and read
  // back by the public render (?fx=&fy=). Non-hero images always auto-centre.
  const focalX = form.values.hero_focal_x ?? 0.5;
  const focalY = form.values.hero_focal_y ?? 0.5;
  const focalSet = form.values.hero_focal_x != null || form.values.hero_focal_y != null;
  function setFocalFromClick(e: ReactMouseEvent<HTMLButtonElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const fy = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    form.field("hero_focal_x").onChange(Number(fx.toFixed(3)));
    form.field("hero_focal_y").onChange(Number(fy.toFixed(3)));
  }
  function resetFocal() {
    form.field("hero_focal_x").onChange(null);
    form.field("hero_focal_y").onChange(null);
  }

  // Open the shared picker for the hero. On a choice, set the master form's hero image +
  // composition and stash the url for an instant preview; Cancel is a no-op (the layout
  // stays as it was — Hero Image can sit with the gradient placeholder until an image
  // arrives, John 2026-07-04).
  //
  // The layout is only FORCED to image_hero when the author is not already on a hero that
  // uses images deliberately. A Text Hero's background is the same picker and the same
  // hero_media_id (HERO-02), so forcing unconditionally would silently convert a Text Hero
  // page into an Image Hero the moment its author added a background — throwing away the
  // composition they had just written (PP-8).
  async function chooseHeroImage() {
    const r = await pickImage({ metadata: "none", title: "Hero Image" });
    if (!r) return;
    form.field("hero_media_id").onChange(r.media_id);
    if (form.values.hero_layout !== "text_hero" && form.values.hero_layout !== "text_banner") {
      form.field("hero_layout").onChange("image_hero");
    }
    setUploadedHeroUrl(r.url);
  }

  // Drop the chosen hero/background image. Mirrors removeCover below: the reference and
  // its focal point clear TOGETHER, because a focal with no image is invisible in the
  // editor and would silently re-frame the next image the author picks (PQ-21). The
  // LAYOUT is deliberately left alone — clearing the picture is not a request to change
  // the page's design, and an Image Hero with no image is a legitimate state (it sits on
  // the gradient placeholder until one arrives, John 2026-07-04).
  function clearHeroImage() {
    form.field("hero_media_id").onChange("");
    form.field("hero_focal_x").onChange(null);
    form.field("hero_focal_y").onChange(null);
    setUploadedHeroUrl(null);
  }

  // ── ALBUM-04 · the page COVER ─────────────────────────────────────────────────────
  // The card thumbnail this page shows in its parent's album grid. Deliberately NOT gated
  // on `mode`: the hero is a Panels composition, but a cover is page metadata that a
  // Custom (code-mode) page has exactly as much right to — migration 0027 seeds three
  // code-mode children, and ALBUM-07 puts covers on them. Copying the hero's
  // `mode === "blocks"` gate here would hide the control on precisely those pages.
  const coverMediaId = form.values.thumbnail_media_id;
  // The preview is derived from the ID ALONE — no library lookup, no stashed picker url.
  //
  // The crop route resolves a bare media id, so this works identically for an image
  // attached last week and one picked a moment ago. Two things the earlier
  // `allImages`-gated version got wrong (Cesar review):
  //   · it could LIE. The editor loader swallows a failed media fetch and leaves
  //     `allImages` empty, so a page WITH an authored cover would render the "No cover
  //     set" empty state and its fallback hint. A display that contradicts the row is
  //     exactly what PQ-5 forbids, and AC-A4.06's honesty is the whole point of that copy.
  //   · a freshly picked image previewed from the picker's raw url — the FULL-SIZE
  //     original (megabytes) painted into a 101px frame, and not the `?w=400&ar=4x3`
  //     rendition AC-A4.03 requires. The author would have been framing against a crop
  //     the card never requests.
  const coverPreviewSrc = coverMediaId
    ? coverPreviewUrl(coverMediaId, form.values.thumbnail_focal_x, form.values.thumbnail_focal_y)
    : null;
  const coverFocalX = form.values.thumbnail_focal_x ?? FOCAL_CENTRE;
  const coverFocalY = form.values.thumbnail_focal_y ?? FOCAL_CENTRE;
  const coverFocalSet =
    form.values.thumbnail_focal_x != null || form.values.thumbnail_focal_y != null;

  function setCoverFocal(next: { x: number; y: number }) {
    form.field("thumbnail_focal_x").onChange(next.x);
    form.field("thumbnail_focal_y").onChange(next.y);
  }
  function setCoverFocalFromClick(e: ReactMouseEvent<HTMLButtonElement>) {
    setCoverFocal(focalFromPoint(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY));
  }
  // The keyboard's path to a focal point (AC-A4.04). Enter on a click-position handler
  // has no coordinates to give, so without arrow-nudge this control is mouse-only.
  // `Home` returns to auto-centre — the same reset the visible util link performs.
  function onCoverFocalKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = step[e.key];
    if (d) {
      e.preventDefault(); // arrows would otherwise scroll the editor pane
      setCoverFocal(
        nudgeFocal(form.values.thumbnail_focal_x, form.values.thumbnail_focal_y, d[0], d[1]),
      );
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      resetCoverFocal();
    }
  }
  function resetCoverFocal() {
    form.field("thumbnail_focal_x").onChange(null);
    form.field("thumbnail_focal_y").onChange(null);
  }
  async function chooseCoverImage() {
    const r = await pickImage({ metadata: "none", title: "Cover Image" });
    if (!r) return;
    form.field("thumbnail_media_id").onChange(r.media_id);
    // A new image gets its own framing — never the previous one's focal point.
    resetCoverFocal();
  }
  // Remove clears all three fields together (AC-A4.05). An orphan focal is invisible in
  // the browser and re-frames the next image the author picks.
  function removeCover() {
    const cleared = clearCover();
    form.field("thumbnail_media_id").onChange(cleared.thumbnail_media_id);
    form.field("thumbnail_focal_x").onChange(cleared.thumbnail_focal_x);
    form.field("thumbnail_focal_y").onChange(cleared.thumbnail_focal_y);
  }

  // Selecting a Design sets the layout. Hero Image with no image yet opens the picker
  // straight away so the author loads one (John, 2026-07-04). Switching away keeps
  // hero_media_id intact, so returning to Hero Image reuses the image.
  function onSelectLayout(next: HeroLayout) {
    form.field("hero_layout").onChange(next);
    if (next === "image_hero" && !heroMediaId) {
      void chooseHeroImage();
    }
  }

  // First incomplete Section (blocks mode) — drives both the save status (incomplete reads
  // as "Unsaved changes") and the publish gate (the toggle's Published option).
  const incompleteIdx =
    form.values.content_mode === "blocks"
      ? firstIncompleteSectionIndex((form.values.blocks ?? []) as { type: string }[])
      : null;

  // Save feedback is now the floating save Toast (raised centrally by the parent route on
  // every settled save — John, 2026-07-20); the inline SaveStatus caption is retired here.

  // The publish-status toggle — the SAME Segmented atom as the mode toggle, options
  // Draft | Publish (John, 2026-06-25). Optimistic local state (the autosave skips loader
  // revalidation, so server `page.status` doesn't refresh until a navigation; re-seeds on
  // each mount). Two HONEST gates, both expressed by disabling an option (never hiding it):
  //   • an INCOMPLETE page can't be Published — the Published option disables, with a hint.
  //   • the HOME page can't be Drafted — backend forbids it — so its Draft option disables.
  const [status, setStatusLocal] = useState<PageStatus>(page.status as PageStatus);
  const canPublish = incompleteIdx == null;
  // The selected segment names the STATE ("Published"); unselected it names the act
  // ("Publish"). Re-clicking stays a no-op — the global save toast confirms (BACKLOG-0170).
  const publishLabel = status === "published" ? "Published" : "Publish";
  const statusOptions: SegmentedOption<PageStatus>[] = page.is_home
    ? [
        { value: "draft", label: "Draft", disabled: true },
        { value: "published", label: publishLabel },
      ]
    : [
        { value: "draft", label: "Draft" },
        { value: "published", label: publishLabel, disabled: !canPublish },
      ];
  function onToggleStatus(s: PageStatus) {
    if (s === "published" && !canPublish) return; // can't publish an incomplete page
    if (s === "draft" && page.is_home) return; // home is always published
    setStatusLocal(s);
    setStatus(s);
  }

  // FOOTERNAV: the placement select — Pillar / each pillar (a child-of choice) /
  // Footer / Private. Unlike create, the edit view always offers "Pillar" (the page
  // already occupies a slot); the backend re-checks the 5-pillar cap only on a
  // TRANSITION into the header pillar set and 422s (surfaced via saveError) if over.
  const placementSelectOptions: SelectOption[] = placementOptions(parents, false);
  // A module ITEM (product/post) is placed UNDER its pillar and managed in the console —
  // its placement is fixed, not editable here. Moving it off the pillar would STRAND it:
  // the `+Page` picker excludes module pillars (AC-MA1.03), so nothing could re-point it
  // back onto /shop (the backstop 422s a reparent onto a module pillar).
  //
  // It used to render as a DISABLED Select reading "Shop" — honest, but a control the
  // author can never use, occupying the first line of the form. An item now shows no
  // Placement at all (John, 2026-08-03): the value is not editable, and the item's parent
  // is already named by the pillar's own editor around it. The FIELD is untouched —
  // `form.values.placement` still holds the real token and still goes up on save; only the
  // control is gone, so nothing about where the item lives has changed.
  const selectedTags = new Set(form.values.tag_slugs);
  // The page's assigned tags, resolved to full TagRead in the live form order (an unknown
  // slug — a deleted tag not yet reconciled — is skipped). Rendered as removable chips.
  const assignedTags = form.values.tag_slugs
    .map((slug) => allTags.find((t) => t.slug === slug))
    .filter((t): t is TagRead => Boolean(t));
  // The Add-tag SidePanel (John, 2026-07-04) — a branded multi-select table of every tag
  // (name + usage count), replacing the raw checkbox list. Assign/unassign is immediate.
  const [tagPanelOpen, setTagPanelOpen] = useState(false);

  function toggleTag(slug: string, on: boolean) {
    const next = on
      ? [...form.values.tag_slugs, slug]
      : form.values.tag_slugs.filter((s) => s !== slug);
    form.field("tag_slugs").onChange(next);
  }

  // COVER + TAGS — how the page presents ITSELF in a listing. Declared once and placed by
  // layout: a normal page keeps them in Fitting, under the meta description; an ITEM moves
  // them to their own column across the seam (John, 2026-08-03), so the left column is the
  // item's words and the right column is its picture and its labels.
  //
  // ALBUM-04 · Cover — the card this page shows in its parent's album grid.
  // Deliberately NOT gated on `mode`: a Custom page is a legitimate album child (0027 seeds
  // three), so the hero's blocks-mode gate would hide it exactly where ALBUM-07 needs it.
  // One 4:3 frame, not the hero's two — a card is only ever 4:3, so a widescreen preview
  // would show a crop that never ships.
  //
  // ON A PILLAR IT IS THE SHARE IMAGE (BACKLOG-0487). A top-level page is never a card in anyone's
  // album grid, but it still shares a picture, and with no control Tailor picked one by accident.
  // The same `thumbnail_media_id`, labelled for what it does there, at the crop that ships.
  //
  // TWO PLACEMENTS, ONE DECLARATION (John, 2026-08-04). A module ITEM keeps the cover in its
  // own right-hand column at full size with the actions beside it. A PAGE now opens the
  // Pattern column with it — `compact` — where it is the first thing the eye lands on and
  // the actions sit UNDER the picture rather than beside it, because at this size a column
  // of links alongside a 100px-wide frame is wider than the picture it acts on.
  // A div, not a Stack: the block needs its OWN vertical rhythm — room above and below it,
  // and a tight label-to-frame gap — and Stack takes no className.
  // A module root renders no hero, so what it shares starts at the chosen image (render-page).
  const heroShares = isModuleRoot ? null : form.values.hero_media_id;
  const siteShareImage = rootData?.siteShareImage ?? null;
  const share = shareImageState({
    heroMediaId: heroShares,
    chosenMediaId: coverMediaId,
    cardMediaId: page.card_media_id,
    removedUnsaved:
      (Boolean(page.hero_media_id) && !form.values.hero_media_id) ||
      (Boolean(page.thumbnail_media_id) && !coverMediaId),
    siteImage: Boolean(siteShareImage),
  });
  const shareThumb =
    share.source === "site"
      ? siteShareImage
      : share.mediaId && !coverMediaId
        ? sharePreviewUrl(
            share.mediaId,
            share.source === "hero" ? form.values.hero_focal_x : page.card_focal_x,
            share.source === "hero" ? form.values.hero_focal_y : page.card_focal_y,
            SHARE_NOTE_THUMB_WIDTH,
          )
        : null;
  const shareNote = (
    <div className="tlr-share-note">
      {shareThumb ? <img src={shareThumb} alt="" width={48} height={60} loading="lazy" /> : null}
      <p className="tlr-admin-hint">{share.note}</p>
    </div>
  );
  const coverBlock = (compact: boolean, actionsBelow = compact) => (
    <div className={`tlr-cover-block${compact ? " tlr-cover-block--compact" : ""}`}>
      <Label>{isTopLevel ? "Share image" : "Cover image"}</Label>
      <ImageControl
        noun={isTopLevel ? "share image" : "cover image"}
        frames={isTopLevel ? SHARE_FRAMES : COVER_FRAMES}
        actionsPlacement={actionsBelow ? "below" : "beside"}
        previewUrl={
          isTopLevel && coverMediaId
            ? sharePreviewUrl(coverMediaId, form.values.thumbnail_focal_x, form.values.thumbnail_focal_y)
            : coverPreviewSrc
        }
        focalX={coverFocalX}
        focalY={coverFocalY}
        focalSet={coverFocalSet}
        onPick={() => void chooseCoverImage()}
        onFocalClick={setCoverFocalFromClick}
        onFocalKeyDown={onCoverFocalKeyDown}
        onFocalReset={resetCoverFocal}
        onClear={removeCover}
        emptyHint={shareNote}
      />
      {coverMediaId ? shareNote : null}
    </div>
  );

  // Tags — same label treatment as the other fields (the Label primitive, not a
  // fieldset/legend) and no bordered block (John, 2026-07-04). Assigned tags render as
  // removable chips (name + ×, the TagsBlockEditor convention); +Tag opens the branded
  // multi-select picker.
  const tagsBlock = (
            <div className="tlr-admin-field-stack tlr-admin-tags-field">
              <Label>Tags</Label>
              {assignedTags.length > 0 ? (
                <div className="tlr-tags-block-chips" role="list">
                  {assignedTags.map((t) => (
                    <span key={t.slug} className="tlr-tag-chip tlr-tag-chip--editable" role="listitem">
                      <span className="tlr-tag-chip-name">{t.name}</span>
                      <button
                        type="button"
                        className="tlr-tag-chip-count tlr-tag-chip-x"
                        onClick={() => toggleTag(t.slug, false)}
                        aria-label={`Remove tag ${t.name} from this page`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              {allTags.length === 0 ? (
                <p className="tlr-admin-hint">
                  No tags yet. Create tags on the Pages screen to assign them here.
                </p>
              ) : (
                <Button
                  variant="text"
                  className="tlr-view-link tlr-tag-addbtn"
                  onClick={() => setTagPanelOpen(true)}
                >
                  +Tag
                </Button>
              )}
            </div>
  );

  // An ITEM's right column keeps the pair together, in the order it has always had them.
  // The item's FOLD BAND (v0.9.83 item 2): the cover, and beside it whatever the owning module
  // authors next to that picture on the public page (Ecom's pitch). Core mounts the module's
  // `ItemFold` and names nothing; a module without one leaves the cover on its own, as before.
  //
  // The band is a GRID the module fills (John, 2026-09-20, from the first build): the cover
  // top-left with its actions UNDER the picture (more room for the words beside it), the
  // module's copy top-right, and a full-width row beneath for whatever else the module puts
  // in the fold (Ecom: the product gallery and its thumbnails). `.tlr-item-fold-copy` is
  // `display: contents`, so the module's children land in the grid's areas by class —
  // `.tlr-item-fold-beside` and `.tlr-item-fold-below` — without core knowing what they are.
  const ItemFold = itemEditor ? moduleRegistry[itemEditor.moduleKey]?.ItemFold : undefined;
  const coverAndTags = ItemFold ? (
    <div className="tlr-item-fold">
      {coverBlock(false, true)}
      <div className="tlr-item-fold-copy">
        {/* Behind the house boundary every lazy module surface renders behind (BACKLOG-0132):
            the fold editor ships the Section prose tool and is loaded on demand. */}
        <AdminSurface>
          <ItemFold />
        </AdminSurface>
      </div>
    </div>
  ) : (
    <>
      {coverBlock(false)}
      {tagsBlock}
    </>
  );

  // The page's ADDRESS — its live URL — with the explicit Rename affordance (RENAME-01): a
  // read-only display + a link to the confirmation panel, never a field that renames on blur
  // (PQ-10; a rename is rarer and weightier than a save). Omitted for home (see `currentParent`).
  const addressNoteText = addressNote({
    slug: page.slug,
    title: form.values.title,
    publishedAt: page.published_at,
    parentSlug: currentParent,
  });
  const addressBlock = !page.is_home ? (
    <div className="tlr-admin-field-stack">
      <Label>Address</Label>
      <Cluster gap="wide">
        <Value variant="readonly">{currentPath}</Value>
        <Button variant="text" className="tlr-view-link" onClick={openRenamePanel}>
          Rename
        </Button>
      </Cluster>
      {/* BACKLOG-0253 — a new post's placeholder address, said plainly while it is true. */}
      {addressNoteText ? <p className="tlr-admin-hint">{addressNoteText}</p> : null}
    </div>
  ) : null;

  // Subtitle + meta description — the item's WORDS. Declared once so the two layouts place
  // the same two fields: a normal page stacks them under the title, an item puts them in the
  // identity grid where they span the title+status pair (John, 2026-08-03).
  const wordFields = (
    <>
      {addressBlock}
      {itemEditor?.dated ? <PublishedDateField value={form.values.published_on} onChange={(v) => form.field("published_on").onChange(v)} status={status} /> : null}
      {/* Subtitle — the deck under the title, ON the page, so it sits beneath the title field;
          the meta description below is a different job (a search result), so not reused. */}
      <Textarea
        id="page-subtitle"
        label={`${noun} subtitle`}
        rows={2}
        placeholder="One or two sentences shown under the title, for someone already reading the page."
        value={form.values.subtitle}
        onChange={(v) => form.field("subtitle").onChange(v)}
      />

      {/* Meta description (EDITOR-3P) — the public <meta name="description"> + the schema.org
          description (Madi's AEO surface). ~155–160 chars is the SEO sweet spot; the backend
          caps it at 320. Guidance lives in the placeholder (John, 2026-07-04), no hint element. */}
      <Textarea
        id="page-meta-description"
        label={`${noun} meta description`}
        rows={3}
        placeholder="One or two sentences (~155 characters) describing this page for search engines and assistants."
        value={form.values.meta_description}
        onChange={(v) => form.field("meta_description").onChange(v)}
      />

      {/* BACKLOG-0226 — the share title. og:title + twitter:title when set; the page title
          otherwise. The <title> tag and the nav label never read it, so a short nav label
          can carry a descriptive share card. The backend caps it at 70. */}
      <TextInput
        id="page-og-title"
        label={`${noun} share title`}
        placeholder={`Shown when a link to this ${noun.toLowerCase()} is shared. Blank uses the title.`}
        value={form.values.og_title}
        onChange={(v) => form.field("og_title").onChange(v)}
      />
      {isItem ? null : <StructuredDataFields form={form} />}{/* 0500; an item has its own entity */}
    </>
  );

  // Status — one block, two homes. A normal page pairs it with Placement; an item puts it
  // on the title line (John, 2026-08-03). Declared once so the two layouts cannot drift
  // into two different Status controls.
  const statusBlock = (
    <div className="tlr-admin-field-stack tlr-item-status">
      <Label>Status</Label>
      <Segmented
        label="Publish status"
        hideLabel
        options={statusOptions}
        value={status}
        onChange={onToggleStatus}
      />
      {/* The honest "why Publish is unavailable" note for an incomplete page. Home
          needs no note — its disabled Draft segment reads the always-published rule
          on its own (John, 2026-06-25). */}
      {!page.is_home && !canPublish ? (
        <span className="tlr-admin-hint">
          Each section needs a line of text to publish.
        </span>
      ) : null}
    </div>
  );

  return (
    <Stack gap="medium">
      {/* Two-column config layout (the Site UI pattern): FITTING (identity) | seam |
          PATTERN (how it's built). Reuses `.tlr-config-grid` + the rotated vertical
          saddle-stitch, shared with editor.site.tsx. Collapses to one column + a
          horizontal seam below the desktop breakpoint (CSS). */}
      {/* A module ITEM drops the two-column config template (no Pattern column — the fixed
          template owns layout), rendering the identity fields in a single column; a normal
          page keeps the FITTING | seam | PATTERN grid. */}
      <div
        className={
          inPanel
            ? "tlr-config-panel"
            : `tlr-config-grid ${isItem ? "tlr-config-grid--item" : "tlr-config-grid--page"}`
        }
      >
        {/* ── FITTING — the page's identity ───────────────────────────────── */}
        <Stack gap="medium">
          {inPanel ? (
            <p className="tlr-admin-hint">
              <Button variant="text" className="tlr-view-link" href={viewUrl} target="_blank" rel="noreferrer">
                View<Pointer angle={-45} className="tlr-view-pointer" />
              </Button>
            </p>
          ) : !isItem ? (
            <div className="tlr-section-head">
              <h2>Fitting</h2>
            </div>
          ) : null}

          {isItem ? (
            /* An ITEM leads with its TITLE, and Status rides the same line at the right
               (John, 2026-08-03). The title is the field an author came here to read, so it
               takes the first line; Status is one control and needs none of its own. The
               right-hand placement is an EXPLICIT override of the flow-start default
               (PQ-13) — asked for, not assumed. */
            <div className="tlr-item-identity">
              <div className="tlr-item-title-field">
                <TextInput label={`${noun} Title`} {...form.field("title")} />
              </div>
              {statusBlock}
              {wordFields}
            </div>
          ) : (
            <>
              {/* Parent + Status paired on one row (John's snap, 2026-07-04) — density: two
                  short controls flow side by side rather than stacking. Wraps below on narrow. */}
              <Cluster gap="wide">
                <div className="tlr-page-parent">
                  {/* Placement (FOOTERNAV) — the single control for where the page lives:
                      Pillar (top-level header) / a pillar (this page's parent) / Footer /
                      Private. "Pillar" is an explicit option here (no empty placeholder),
                      so the field always shows the page's real placement. */}
                  {/* The home page's placement is fixed — it is always the implicit-first
                      top-level page and can't be reassigned (D-01, mirrors the is_home
                      guard on the status toggle above). Render it static/disabled reading
                      "Home"; the hidden input still carries the real placement token for the
                      save, so the control is honest, not merely visually locked. */}
                  {page.is_home ? (
                    <Select
                      label="Placement"
                      disabled
                      options={[{ value: form.values.placement, label: "Home" }]}
                      {...form.field("placement")}
                    />
                  ) : (
                    <Select
                      label="Placement"
                      options={placementSelectOptions}
                      {...form.field("placement")}
                    />
                  )}
                </div>
                {statusBlock}
              </Cluster>

              {/* Relabelled to the item noun for a module item (AC-MA2.03): "Sellable Title"
                  / "Post Title"; a normal page keeps "Page Title". */}
              {/* The field that sizes the Fitting column: 60 characters, the recommended title
                  length (BACKLOG-0297; workbench.scss). */}
              <div className="tlr-page-title-field">
                <TextInput label={`${noun} Title`} {...form.field("title")} />
              </div>
            </>
          )}

          {!isItem ? wordFields : null}

          {/* FOCUS TERM — surfaced 2026-07-28 (John), reversing the 2026-07-04 "stays hidden
              for now". Nothing about the plumbing changed: `search_phrase` has round-tripped
              since migration 0013 and core already projects it to the advisory aside on every
              keystroke. What was missing was only the control, so the score's focus term always
              fell back to `dominantTitleTerm()` — the LONGEST non-stopword word in the title,
              chosen by character count. That heuristic is fine as a default and poor as a
              verdict ("Fantabulous" beats "Blue bottles"), so the author gets to declare it.

              Scoped structurally, not by name: it appears only when the module owning this item
              declares an advisory `ItemAside` — i.e. only where something actually MEASURES the
              phrase. That is the same predicate core uses to mount the panel itself
              (workbench.$slug.tsx), so no module name enters core and the next module with a
              score gets this field by declaring an aside. A product editor shows nothing.

              Empty is a real answer: the save path already sends `search_phrase.trim() || null`,
              and the scorer falls back to the title term — so clearing it restores today's
              behaviour rather than breaking the check. */}
          {itemEditor && moduleRegistry[itemEditor.moduleKey]?.ItemAside ? (
            // The wrapper exists only to let the input REACH its width. TextInput already caps
            // itself at 300px, but nothing here stretches it, so it was sizing to its content
            // and rendering short (John, 2026-07-28). `width: 100%` inside a wrapper wider than
            // the cap lands it at exactly 300px without the primitive growing a size prop.
            <div className="tlr-focus-phrase-field">
              <TextInput
                label="Focus Phrase"
                placeholder="Search & answer phrase"
                {...form.field("search_phrase")}
              />
            </div>
          ) : null}

          {/* TAGS ONLY. The cover left this column for the top of Pattern (John, 2026-08-04) —
              see the Pattern column below. Tags stay: they are words about the page, and they
              belong with the page's other words. An item WITH a fold band keeps them here too,
              at the bottom (John, 2026-09-20: "move tags to the left column … at the bottom") —
              the right column is the fold now, and tags are not part of the fold. */}
          {(!isItem && !isModuleRoot) || ItemFold ? tagsBlock : null}
        </Stack>

        {/* Saddle-stitch seam — the config template's vertical divider between the two
            blocks (rotated stitch, shared primitive). Decorative, so aria-hidden. Turns
            horizontal on narrow (see .tlr-config-grid), which is what wraps an item's two
            columns onto one on a phone. Rendered for an ITEM too now (John, 2026-08-03):
            the item has a right column again — Cover + Tags — so it has a seam to draw. */}
        {inPanel ? null : <div className="tlr-seam tlr-seam--vertical" aria-hidden="true" />}

        {/* ── An ITEM's right column: Cover + Tags ─────────────────────────── */}
        {isItem ? <Stack gap="medium">{coverAndTags}</Stack> : null}

        {/* ── PATTERN — how the page is built ───────────────────────────────
            Omitted for a module ITEM (AC-MA2.04): the fixed template owns its layout, so an
            item shows no Style/Design options. A normal page (and a module PILLAR) keep it. */}
        {!isItem && !inPanel ? (
          <>
        <Stack gap="medium">
          {/* VIEW, inline after the heading — the same control, the same words, the same
              blue and the same Pointer as the Content tab carries after the page title
              (workbench.$slug.code.tsx). An author on this tab was one tab away from the
              only link that shows them the page; now they are none.
              `.tlr-section-head` is already `align-items: baseline`, so the link sits on the
              heading's baseline without a rule of its own. It does NOT take the Content tab's
              `.tlr-page-title-view`, which centres View under that tab's title. */}
          <div className="tlr-section-head">
            <h2>Pattern</h2>
            <Button
              variant="text"
              className="tlr-view-link"
              href={viewUrl}
              target="_blank"
              rel="noreferrer"
            >
              View<Pointer angle={-45} className="tlr-view-pointer" />
            </Button>
          </div>

          {page.page_mode === "module" ? (
            // A module page has no editable style/design — it MOUNTS an installed module
            // (ADR-0029). Show the same Layout toggle every page has, with "Module" selected
            // and the normal design options disabled (the whole control is read-only), then
            // the module's own read-only name + summary (provided by the module, not core).
            (() => {
              const meta = page.module_key ? moduleRegistry[page.module_key] : undefined;
              const layoutOptions: SegmentedOption<string>[] = [
                { value: "module", label: "Module" },
                ...TEMPLATE_OPTIONS.map((o) => ({
                  value: o.value as string,
                  label: o.label,
                  disabled: true,
                })),
              ];
              return (
                <Stack gap="medium">
                  <div className="tlr-admin-field-stack">
                    <Label>Layout</Label>
                    <Segmented
                      label="Page layout"
                      hideLabel
                      disabled
                      options={layoutOptions}
                      value="module"
                      onChange={() => {}}
                    />
                  </div>
                  <div className="tlr-admin-field-stack">
                    <span className="tlr-page-title">
                      {meta?.title ?? meta?.adminLabel ?? page.module_key}
                    </span>
                    {meta?.summary ? (
                      <p className="tlr-admin-hint">{meta.summary}</p>
                    ) : null}
                  </div>
                </Stack>
              );
            })()
          ) : (
            <>
              {/* Style (Panels|Custom → content_mode) drives what the Content tab renders; Design
                  (the hero composition, HERO-01) applies ONLY to a Panels page, since a Custom
                  page brings its own markup (John, 2026-07-04).
                  THE PATTERN HEAD — the cover, and the toggles BESIDE it (John, 2026-08-04): one
                  top-aligned row, the picture left, Design over Style right. Stacked, it left a
                  hole under the cover and pushed Style below the fold; side by side, "how this
                  page is built" is one glance. A top-level page shows its share image here (0487).
                  DESIGN IS FIRST IN THE SOURCE, not visually reordered: reading and tab order stay
                  one thing (PQ-10), and Style keeps its own row when Design is absent, so nothing shifts.
                  A pillar's Cards follow Style (BACKLOG-0499). */}
              <div className="tlr-pattern-head">
                {coverBlock(true)}
                <div className="tlr-pattern-toggles">
                  {mode === "blocks" ? (
                    <div className="tlr-admin-field-stack">
                      <Label>Design</Label>
                      <Segmented
                        label="Page design"
                        hideLabel
                        options={TEMPLATE_OPTIONS}
                        value={heroLayout}
                        onChange={onSelectLayout}
                      />
                    </div>
                  ) : null}
                  <div className="tlr-admin-field-stack">
                    <Label>Style</Label>
                    <Segmented
                      label="Page style"
                      hideLabel
                      options={MODE_OPTIONS}
                      value={mode}
                      onChange={(m) => modeField.onChange(m)}
                    />
                  </div>
                  {isPillar ? (
                    <AspectToggle label="Cards" name="Child card aspect"
                      value={form.values.card_aspect}
                      onChange={(v) => form.field("card_aspect").onChange(v)}
                    />
                  ) : null}
                </div>
              </div>

              {/* THE COMPOSITION, ruled off from the basics above it (John, 2026-08-04).
                  A hero layout turns the column into two things — what the page IS (cover,
                  Design, Style) and how its hero is COMPOSED — and the rule is what says so.
                  It appears ONLY for a hero layout: Simple adds no fields, so there would be
                  nothing beneath the line to separate, and a rule with nothing under it reads
                  as a section that failed to load (PQ-5).
                  THE RULE IS AS WIDE AS WHAT IT RULES OFF — see .tlr-pattern-composition. It
                  is drawn as this wrapper's own top border and the wrapper is sized to its
                  contents, so the line ends where the fields end: at the Body textarea's right
                  edge for Hero Text, at the previews' for Hero Image. Nothing measures anything
                  and there is no width to keep in sync. */}
              {mode === "blocks" && heroLayout !== "simple_text" ? (
                <div className="tlr-pattern-composition">
              {/* Panels · Hero Image — the hero image UI, always visible while Hero Image is
                  the selected Design (John, 2026-07-04): an enlarged preview + Change image
                  when the page has one, else an Add-hero-image prompt. Both open the upload
                  drawer. Gated on Panels so a Custom page (which may carry a prior hero_layout
                  underneath) hides it; Simple / Hero Text show nothing extra. */}
              {heroLayout === "image_hero" ? (
                <ImageControl
                  noun="hero image"
                  frames={HERO_FRAMES}
                  actionsPlacement="below"
                  previewUrl={heroPreviewUrl}
                  focalX={focalX}
                  focalY={focalY}
                  focalSet={focalSet}
                  onPick={() => void chooseHeroImage()}
                  onFocalClick={setFocalFromClick}
                  onFocalReset={resetFocal}
                  onClear={clearHeroImage}
                />
              ) : null}

              {/* Panels · Hero Text — the composition fields (HERO-02). Five optional
                  slots; the page publishes on at least one, which the backend enforces
                  (HERO_TEXT_INCOMPLETE) rather than this form guessing at it.

                  The BACKGROUND image is optional here and reuses the same picker and the
                  same hero_media_id the Image Hero uses — one media pointer for both
                  layouts, so the two can never disagree about which image a page carries.

                  The raw-code slot is deliberately LAST and unlabelled as "advanced": it
                  is the page's Code mode per hero, role-gated per field on the server
                  (html/scss → editor, js → agency). An author who may not write it will
                  see a 403 on save rather than a hidden control — honest, and the same
                  posture the Custom-mode buffers already take (no client-side role gate
                  exists anywhere in this editor yet; flagged for Orly, not invented here). */}
              {heroLayout === "text_hero" || heroLayout === "text_banner" ? (
                // The wrapper exists for RHYTHM: the three groups inside are separate
                // objects (copy · image+buttons · panel code) and the Stack's medium gap
                // reads as one continuous form rather than three. Stack takes no
                // className, so the spacing lives here (John, 2026-07-29).
                <div className="tlr-hero-text-fields">
                  {/* COPY — the three text slots as ONE group (John, 2026-07-29). Eyebrow and
                      headline stack on the left; the body floats to their right on a wide
                      screen and wraps beneath them on a narrow one. They are one composition
                      on the page, so they are one composition here.

                      The body is capped at 500px: a textarea allowed to run the full column
                      width invites a line length nobody can proofread, and this field holds a
                      standfirst, not an article. Widths live in the stylesheet (PQ-16 — px for
                      container geometry), not in props. */}
                  <div className="tlr-hero-copy-group">
                    <div className="tlr-hero-copy-lines">
                      <TextInput
                        label="Eyebrow"
                        placeholder="From the founder"
                        {...form.field("hero_eyebrow")}
                      />
                      <TextInput
                        label="Headline"
                        placeholder="The line that opens the page"
                        {...form.field("hero_headline")}
                      />
                    </div>
                    <div className="tlr-hero-copy-body">
                      <Textarea
                        label="Body"
                        rows={6}
                        placeholder="Leave a blank line between paragraphs."
                        {...form.field("hero_body")}
                      />
                    </div>
                  </div>

                  {/* Background image — THE SAME control the Image Hero uses, both previews
                      and the focal picker included. A background crops through exactly the
                      same path, so it gets the same true-to-final previews rather than a
                      second, worse version of them (John, 2026-07-28; approved 07-29).

                      The BUTTON pair rides alongside it: one 300px group that floats to the
                      right of the previews on a wide screen and drops beneath them on a
                      narrow one — the same wide-beside / narrow-below rule the copy group
                      above follows, so the tab has one behaviour rather than two. */}
                  <div
                    className={`tlr-hero-image-group${
                      heroPreviewUrl ? "" : " tlr-hero-image-group--noimage"
                    }`}
                  >
                    <div className="tlr-hero-image-group__image">
                      <ImageControl
                        noun="background image"
                        frames={HERO_FRAMES}
                        actionsPlacement="below"
                        previewUrl={heroPreviewUrl}
                        focalX={focalX}
                        focalY={focalY}
                        focalSet={focalSet}
                        onPick={() => void chooseHeroImage()}
                        onFocalClick={setFocalFromClick}
                        onFocalReset={resetFocal}
                        onClear={clearHeroImage}
                      />
                    </div>
                    <HeroCtaGroup
                      label={form.field("hero_cta_label")}
                      href={form.field("hero_cta_href")}
                    />
                  </div>

                  {/* PANEL CODE — the SAME three-column collapsible editor as page Code mode
                      and as a Code block (CodeColumns), not three stacked textareas. It is the
                      same content with the same trust posture, so it gets the same surface:
                      draggable column widths, per-column collapse, the persisted tool-pref,
                      and the sub-tab fallback when the column is genuinely narrow. Wrapped in
                      `tlr-code-block-editor` for the bounded inline height a CodeBlock uses,
                      so it sits in this tab instead of filling the frame. */}
                  <HeroPanelCode
                    html={form.field("hero_code_html")}
                    scss={form.field("hero_code_scss")}
                    js={form.field("hero_code_js")}
                  />
                </div>
              ) : null}
                </div>
              ) : null}
            </>
          )}
        </Stack>
          </>
        ) : null}
      </div>

      {/* Read-only authorship meta — a full-width footer beneath both blocks (John,
          2026-07-04). Created / Last updated / Author / Last edited by, plus the pillar
          badge. The top of the form is the page's own fields, not this chrome (PQ-9). */}
      <div className="tlr-admin-page-meta-footer">
        <DateField label="Created" value={page.created_at} format="datetime" />
        <DateField label="Last updated" value={page.updated_at} format="relative" />
        {/* Byline (BACKLOG-0209) — the name a reader sees, separate from who owns the page.
            Blank resolves on the server: the writer's own name, else the site's Default
            byline (Site → Brand), else the site itself — never the agency/admin account's
            name. Changing it is editor-tier; the save sends it only when it changed
            (bylinePatch), so an author's autosave never trips on it. */}
        <TextInput
          id="page-byline"
          label="Byline"
          placeholder={
            page.author_display_name
              ? `Blank: ${authorName(page.author_display_name)}`
              : "Blank: the site's name"
          }
          value={form.values.byline}
          onChange={(v) => form.field("byline").onChange(v)}
        />
        <div className="tlr-admin-field-stack">
          <Label>Last edited by</Label>
          <Value variant="readonly">{authorName(page.last_edited_by_display_name)}</Value>
        </div>
        {isPillar ? <Badge status="neutral">pillar</Badge> : null}
      </div>

      {/* The Add-tag picker (John, 2026-07-04) — a SidePanel with a vertical table of every
          tag: the branded multi-select Checkbox + the tag name + its usage count. Toggling a
          row assigns/unassigns immediately (writes the master form's tag_slugs, so the chips
          above and the public page stay one truth). Branded checkbox everywhere replaces the
          old raw <input type=checkbox> list. */}
      <SidePanel open={tagPanelOpen} onClose={() => setTagPanelOpen(false)} title="Tags">
        {allTags.length === 0 ? (
          <p className="tlr-admin-hint">No tags yet. Create tags on the Pages screen.</p>
        ) : (
          <div className="tlr-tag-picker" role="group" aria-label="Assign tags to this page">
            {allTags.map((t) => (
              <div key={t.slug} className="tlr-tag-picker-row">
                <Checkbox
                  id={`tagpick-${t.slug}`}
                  label={t.name}
                  value={selectedTags.has(t.slug)}
                  onChange={(on) => toggleTag(t.slug, on)}
                />
                <span className="tlr-tag-picker-count">
                  {t.usage_count} {t.usage_count === 1 ? "page" : "pages"}
                </span>
              </div>
            ))}
          </div>
        )}
      </SidePanel>

      {/* RENAME-01 — the explicit rename confirmation panel. A real <fetcher.Form> posted
          to the LAYOUT route's action (the same cross-route-action pattern the Images tab
          uses for attach/detach) so a rejection re-renders this panel with the backend's
          own message instead of navigating away; a successful rename returns a redirect,
          which the fetcher follows as a real navigation to the new address. */}
      {!page.is_home ? (
        <SidePanel
          open={renamePanelOpen}
          onClose={() => setRenamePanelOpen(false)}
          title={`Rename ${noun}`}
        >
          <renameFetcher.Form method="post" action={editorAction}>
            <input type="hidden" name="intent" value="rename" />
            <input type="hidden" name="current_parent" value={currentParent ?? ""} />
            <Stack gap="wide">
              <p className="tlr-admin-hint">
                Changes the address; old links redirect.
                {isPillar ? " Child pages follow." : ""}
              </p>
              <TextInput
                label="New slug"
                {...renameForm.field("new_slug")}
                required
                placeholder={page.slug}
                title="lowercase letters, numbers, hyphens; cannot start with a hyphen"
              />
              <p className="tlr-admin-hint">
                New address: <code>{newPath}</code>
              </p>
              {form.dirty ? (
                <p className="tlr-admin-hint">
                  Unsaved changes on this {noun.toLowerCase()} are still saving — try again in
                  a moment.
                </p>
              ) : null}
              {renameFetcher.data?.error ? (
                <p role="alert" className="tlr-admin-error">
                  {renameFetcher.data.error}
                </p>
              ) : null}
              <div className="tlr-admin-actions">
                <Button
                  type="submit"
                  disabled={
                    !renameForm.dirty || !renameForm.isValid || renaming || form.dirty
                  }
                >
                  {renaming ? "Renaming…" : "Rename"}
                </Button>
              </div>
            </Stack>
          </renameFetcher.Form>
        </SidePanel>
      ) : null}

    </Stack>
  );
}

// The Panel-code slot, gated behind a link (John, 2026-07-29) — the same empty→filled
// shape the image control uses, so the optional surfaces in this tab are all opened the
// same way. A three-column code editor is a lot of chrome to show an author who has no
// custom code and may not be allowed to write any (the slot is role-gated server-side), so
// at rest it is one link.
//
// OPEN is derived, not remembered across mounts: a slot with content is always open,
// because content the author cannot see is content they cannot edit. `opened` only covers
// the case of a slot they just asked for and have not typed into yet.
function HeroPanelCode({
  html,
  scss,
  js,
}: {
  html: { value: string; onChange: (v: string) => void };
  scss: { value: string; onChange: (v: string) => void };
  js: { value: string; onChange: (v: string) => void };
}) {
  const hasCode = Boolean(html.value.trim() || scss.value.trim() || js.value.trim());
  const [opened, setOpened] = useState(false);
  const [pendingClear, setPendingClear] = useState(false);
  const open = hasCode || opened;

  if (!open) {
    return (
      <Button
        variant="text"
        className="tlr-view-link tlr-hero-cta"
        onClick={() => setOpened(true)}
      >
        Add custom code
      </Button>
    );
  }
  return (
    <div className="tlr-admin-field-stack tlr-hero-panel-code">
      <Label>Panel code</Label>
      <div className="tlr-code-block-editor">
        <CodeColumns buffers={{ html, scss, js }} grow />
      </div>
      <Cluster gap="wide">
        <Button variant="text" className="tlr-view-link" onClick={() => setPendingClear(true)}>
          Clear custom code
        </Button>
      </Cluster>
      {/* Confirmed, because it is the one control here that DESTROYS authored work and
          cannot be undone from the UI — there is no history in this editor (D-04's
          Undo-Last is still unbuilt). Everything else in this tab is a value you can
          retype from what is on screen; three emptied buffers are not. */}
      <ConfirmModal
        open={pendingClear}
        title="Clear the custom code?"
        message="The panel's HTML, SCSS and JavaScript are all removed. This can't be undone."
        destructive
        confirmLabel="Clear"
        onCancel={() => setPendingClear(false)}
        onConfirm={() => {
          html.onChange("");
          scss.onChange("");
          js.onChange("");
          setOpened(false);
          setPendingClear(false);
        }}
      />
    </div>
  );
}

// The CTA slot, gated behind a link (John, 2026-07-29) — the same empty→filled shape the
// image and panel-code controls use, so all three optional surfaces in this tab open the
// same way and an unused one costs a single line.
//
// OPEN is derived exactly as the code panel's is: a slot with either half filled is always
// open, because a value the author cannot see is a value they cannot finish. `opened` only
// covers a slot just asked for and not yet typed into.
function HeroCtaGroup({
  label,
  href,
}: {
  label: { value: string; onChange: (v: string) => void };
  href: { value: string; onChange: (v: string) => void };
}) {
  const hasCta = Boolean(label.value.trim() || href.value.trim());
  const [opened, setOpened] = useState(false);
  if (!(hasCta || opened)) {
    return (
      <div className="tlr-hero-button-group tlr-hero-button-group--empty">
        <Button
          variant="text"
          className="tlr-view-link tlr-hero-cta"
          onClick={() => setOpened(true)}
        >
          Add CTA button
        </Button>
      </div>
    );
  }
  return (
    <div className="tlr-hero-button-group">
      <TextInput label="CTA Text" placeholder="Display" {...label} />
      <TextInput label="CTA Link" placeholder="URL" {...href} />
    </div>
  );
}
