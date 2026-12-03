// Layout primitives — the composition base for the React variant. Features build
// from these, not from bespoke flex/grid CSS (design language v1).
export { Stack } from "./Stack";
export { Cluster } from "./Cluster";
export { Inline } from "./Inline";
export { Panel } from "./Panel";
export { Label } from "./Label";
export { Value } from "./Value";
// Exported as `Date` per the primitive's name; `DateField` internally so it
// doesn't shadow the global Date. Note: importing `Date` from here shadows the
// global Date in the consuming module — alias on import if you need both.
export { DateField as Date, formatAbsoluteDate } from "./Date";
// Form controls — bind to the useForm engine by spread (`{...form.field("x")}`),
// but declare their props structurally so they stay independent of the engine
// (ADR-0017). Each pairs a <Label> + control + <FieldError>.
export { TextInput } from "./TextInput";
export { NumberInput } from "./NumberInput";
export { ColorInput } from "./ColorInput";
export type { ColorStatus } from "./ColorInput";
export { Select } from "./Select";
export type { SelectOption } from "./Select";
export { StatesSelect } from "./StatesSelect";
// Popover — a small viewport-aware detail panel anchored to its own trigger (top-layer,
// flips to stay visible, branded reveal). Used for on-demand image name/date, etc.
export { Popover } from "./Popover";
export { Textarea } from "./Textarea";
export { Checkbox } from "./Checkbox";
// ImageUpload — labelled file-picker control (styled trigger + preview), keeps a
// real named <input type="file"> for multipart submits. Used by the page-editor
// media upload and the Site-tab logo upload.
export { ImageUpload } from "./ImageUpload";
// SidePanel — right-docked modal drawer (native <dialog>) for add/edit forms that
// pair with the Table primitive's standardized add control (`addLabel`/`onAdd`) and its
// row `onRowActivate`/"Edit" action.
export { SidePanel } from "./SidePanel";
// ConfirmModal — a centred, blocking confirmation dialog (native <dialog>) for
// destructive/irreversible decisions. Replaces the browser's native confirm() so delete
// prompts are branded + accessible (D-04). Host owns `open`; Escape/backdrop = cancel.
export { ConfirmModal } from "./ConfirmModal";
// Toast — the transient, corner-docked status surface (D-04): Undo-Last, "Saved", and
// general status. Host <ToastProvider> once; push via the useToast() hook. The evolution
// of SaveStatus (PQ-14) — same transient contract (never on screen at rest).
export { ToastProvider, useToast } from "./Toast";
export type { ToastOptions, ToastAction } from "./Toast";
// ImagePicker — the ONE image-selection surface (a SidePanel drawer with Upload |
// Choose-existing visual grid). Opened through the promise-based `useImagePicker()`
// hook; one shared instance is hosted by <ImagePickerProvider> at the editor layout.
export {
  ImageControl,
  type ImageControlFrame,
  type ImageControlProps,
} from "./ImageControl";
export { ImagePickerProvider, useImagePicker } from "./ImagePicker";
export type {
  ImagePickResult,
  ImagePickerUpload,
  MetadataMode,
  PickOptions,
  PickerImage,
} from "./ImagePicker";
// MediaCard — the ONE image-card look, shared by the page Images tab (static) and every
// ImagePicker grid (interactive). See MediaCard.module.scss for the full "why" (John/Nathan,
// 2026-09-01).
export { MediaCard } from "./MediaCard";
export type { MediaCardImage } from "./MediaCard";
// MediaTileGrid — the ONE Workbench tile grid for gallery images and films (BACKLOG-0434): a
// cover per tile, a title, a flag for what keeps it from publishing, click to open, drag to
// reorder. ItemPanel — the ONE side panel for an item: as it publishes and its actions pinned,
// full-width fields under them. Reorder maths in `media-tile-math.ts`.
export { MediaTileGrid } from "./MediaTileGrid";
export type { MediaTile, MediaTileGridProps } from "./MediaTileGrid";
export { ItemPanel } from "./ItemPanel";
export type { ItemPanelProps } from "./ItemPanel";
export { FieldError } from "./FieldError";
export { Button } from "./Button";
export { DeleteButton } from "./DeleteButton";
export type { ButtonProps } from "./Button";
export { Badge } from "./Badge";
export type { BadgeStatus } from "./Badge";

// StarRating — branded star rating (Amazon gold, click-to-rate + hover preview);
// interactive with `onChange`, read-only for display without it. Agnostic + reusable.
export { StarRating } from "./StarRating";
// Tab — the complex-primitive tab bar (router-driven; <nav> landmark). The
// consumer places the lazily-loaded content in an <Outlet/> below it (FORMS-02).
export { Tab } from "./Tab";
export type { TabItem } from "./Tab";
// Segmented — single-select segmented control (visual radio group; up to 5
// options, exactly 1 selected). Sets a VALUE, not navigation — distinct from Tab.
// Arrow-key roving selection, role="radiogroup" (PQ-6). Consumed by the editor's
// Code|Blocks mode toggle (and later the Pillar|Child layout toggle).
export { Segmented } from "./Segmented";
export type { SegmentedOption } from "./Segmented";
// SiteNameLockup — the site's name as a two-line typographic unit: the display line and a
// smaller sub-line tracked to span its exact width. One definition shared by the site
// header and both hero layouts; sized entirely by its host's font-size.
export { SiteNameLockup } from "./SiteNameLockup";
export type { SiteNameLockupProps } from "./SiteNameLockup";
// Pointer — directional wayfinding triangle that rotates to face up/down/left/
// right (ADR-0019). L/R = back/forward, U/D = open/close. Decorative (aria-hidden);
// the host control owns the semantics.
export { Pointer } from "./Pointer";
// IndexPager — the one public index pager (BACKLOG-0448): the blog's and the shop's.
export { IndexPager } from "./IndexPager";
export type { PointerDirection } from "./Pointer";
// NavMenuIcon — the navigation-menu mark: the saddle stitch as one row of three, in place
// of a generic hamburger (John, 2026-07-30). `currentColor` + one viewBox, so the standard,
// reversed and compact variants of the supplied set are all this one file. Decorative
// (aria-hidden); the host <button> carries the name and `aria-expanded`.
export { NavMenuIcon, NAV_MENU_STROKES, NAV_MENU_STROKE_WIDTH } from "./NavMenuIcon";
// TailorMark — the Tailor mark: the saddle-stitch segment, cream on navy via currentColor
// (ADR-0010). The ONE stroke table NavMenuIcon is built from. 3 stitches by default, 5 only
// stand-alone at >= 180 px, 4 unrepresentable. Decorative unless given a `title`.
export { TailorMark, TAILOR_STITCH, tailorStitchStrokes } from "./TailorMark";
export type { TailorMarkCount, TailorMarkProps, TailorStroke } from "./TailorMark";
// StitchCross — the "add" mark: a typographic `+` in the brand display cut (EB Garamond
// 800, the mark-T / stat-numeral pen — ADR-0030). The add sibling to Pointer; one learned
// mark, signifying add at two altitudes. Decorative (aria-hidden); host <button> owns the name.
export { StitchCross } from "./StitchCross";
// GallerySummary — the reusable gallery summary media object (cover + name/caret + count +
// layout badge + optional remove). Borderless; the host owns the box (John, 2026-07-10).
export { GallerySummary } from "./GallerySummary";
export type { GallerySummaryProps } from "./GallerySummary";
// NavButton — the shared directional-nav control (Pointer + button + a11y + variants).
export { NavButton } from "./NavButton";
export type { NavButtonVariant } from "./NavButton";
// DragHandle — the reusable left/right drag affordance (grip + readout pill, pointer
// + keyboard parity). Decoupled from layout: the host passes plain min/max numbers and
// positions it via `className`. Consumed by the Blocks width preview and the Code
// editor column dividers. Pure resize math lives in `drag-handle-math.ts`.
export { DragHandle } from "./DragHandle";
export type { DragHandleProps } from "./DragHandle";
// Table — sortable/filterable/paginated list view over the vendored table-core
// (client mode). Pass `columns` (with optional per-cell renderers) + `rows`; the
// core does the work. Emits a semantic <table> (AEO).
export { Table } from "./Table";
export type { TableColumn } from "./Table";
export type { Gap } from "./models";
// CookieConsent — the site-wide consent bar (CONSENT-01). Core, not commerce: the ecom
// module is its first consumer, but a brochure site adding analytics needs the same one.
// Renders NOTHING until a consumer registers a need (lib/consent.registerConsentNeed).
export { CookieConsent } from "./CookieConsent";
// CookieConsentLink — the footer control that calls lib/consent.reopenConsent()
// (AC-CONSENT-01.04). Renders nothing until the same need CookieConsent itself asks
// about is registered; unlike the banner, it stays visible after an answer too.
export { CookieConsentLink } from "./CookieConsentLink";
// SeamBand — a plane split into a main surface and a secondary one that rides in from the
// right behind the saddle-stitch seam, collapsed to a 30px spine with a rotated label
// (Images/Galleries, John 2026-07-08). A primitive since Export took the same motif on the
// Site tab (2026-08-08): two surfaces, one behaviour, one place to tune it.
export { SeamBand } from "./SeamBand";
export type { SeamBandProps } from "./SeamBand";
