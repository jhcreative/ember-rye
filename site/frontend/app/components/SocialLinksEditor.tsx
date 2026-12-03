import { useId, useState } from "react";

import { Button, DeleteButton, Select, Stack, TextInput, type SelectOption } from "./primitives";
import type { UseForm } from "./forms/useForm";
import type { ContactForm } from "../lib/site-settings-form";
import { safeHrefClient } from "../lib/section/href-client";

// SocialLinksEditor — the footer's social-profile list, folded into the Site tab
// (FOOTERNAV Phase 3). `social_links` is a first-class field ARRAY on the master
// `useForm<ContactForm>` (mirroring GalleriesEditor / GALLERY-01): each row binds via
// `form.fieldArray("social_links")`, and because a row edit produces a NEW array
// reference the master form goes dirty and the existing debounced autosave PUTs the
// WHOLE desired set as part of SiteSettingsUpdate — no separate save path. The
// backend re-validates each link (supported platform, absolute https://, no duplicate
// platform) and 422s a bad set verbatim (C-3); everything below is the CLIENT MIRROR
// so the author learns at the field, instantly (ADR-0017 §5, FORMS-02).
//
// TWO in-UI constraints, enforced two different (complementary) ways:
//   • AT MOST TWO PER PLATFORM (BACKLOG-0522; 0191 had lifted the old one-per-platform rule
//     with no ceiling) — enforced STRUCTURALLY: a row's <Select> only offers platforms that
//     fewer than two OTHER rows hold (its own stays, so it can display + re-pick it), a new
//     row seeds to the first platform with room, and "+Social" disables once every platform
//     holds two. A third row is therefore unreachable through the UI — no error message
//     needed (the SelectOption primitive has no per-option `disabled`, so FILTERING the
//     option list is how we "disable" a full platform).
//   • URL MUST BE ABSOLUTE https:// — surfaced as a per-row own-UI FieldError on COMMIT
//     (blur), never on keystroke (do not block typing). The SAME rule also feeds the
//     master form's validity gate (see `validateSocialLinks`), so an invalid/blank row
//     holds the form INVALID and the autosave simply doesn't fire until it's fixed.

// The supported set (matches the backend allow-list; it will extend later — add a row
// here and the backend enum in lockstep, one rule per side). Order = display order.
export type SocialPlatform = "facebook" | "instagram" | "linkedin" | "youtube";
export interface SocialLink {
  platform: SocialPlatform;
  url: string;
  /** The profile's own name (BACKLOG-0191) — the icon's accessible name and title. Optional
   *  while a platform appears once; REQUIRED on every row of a platform linked more than
   *  once, so two icons never share one name. "" = none (the platform name serves). */
  label: string;
}
// Alphabetical (John, 2026-11-29: "alpha is fine").
export const SOCIAL_PLATFORMS: { value: SocialPlatform; label: string }[] = [
  { value: "facebook", label: "Facebook" },
  { value: "instagram", label: "Instagram" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "youtube", label: "YouTube" },
];

/** BACKLOG-0522 (John, 2026-11-29: "1 cap 2"): the most profiles one platform carries. Mirrors
 *  the backend's MAX_LINKS_PER_PLATFORM. */
export const MAX_LINKS_PER_PLATFORM = 2;

// The strict per-URL rule, mirroring the backend: an ABSOLUTE https:// web address.
// safeHrefClient (core/href.py's mirror) rejects the unsafe schemes verbatim; we then
// TIGHTEN past it because a social link is not a page link — a site-relative path
// ('/…') or fragment ('#…') is a valid href but NOT a valid public profile URL. `blank`
// distinguishes the two callers: the display path treats an untouched-then-blurred
// empty field as "add the URL", and the form-gate path treats blank as incomplete
// (invalid) so a half-added row never autosaves.
function socialUrlError(url: string): string | undefined {
  const trimmed = url.trim();
  if (trimmed === "") return "Add the profile URL (starts with https://).";
  const res = safeHrefClient(trimmed);
  if (!res.ok) return res.message; // unsafe scheme — the verbatim server message
  if (!trimmed.toLowerCase().startsWith("https://")) {
    return "Enter a full web address starting with https://";
  }
  return undefined;
}

/** How many rows link a platform — the rule that decides whether a label is required. */
function platformCounts(list: readonly SocialLink[]): Map<SocialPlatform, number> {
  const counts = new Map<SocialPlatform, number>();
  for (const row of list) counts.set(row.platform, (counts.get(row.platform) ?? 0) + 1);
  return counts;
}

/** The row's own label error (BACKLOG-0191): only when its platform appears more than once. */
function labelError(row: SocialLink, counts: Map<SocialPlatform, number>): string | undefined {
  if ((counts.get(row.platform) ?? 0) > 1 && row.label.trim() === "") {
    const name = SOCIAL_PLATFORMS.find((p) => p.value === row.platform)?.label ?? row.platform;
    return `Two ${name} links — give each a name.`;
  }
  return undefined;
}

/** The Platform options for row `index`: every platform fewer than two OTHER rows hold, so the
 *  row's own platform always stays (it can display and re-pick it). */
export function platformOptionsFor(list: readonly SocialLink[], index: number): SelectOption[] {
  const others = platformCounts(list.filter((_, i) => i !== index));
  return SOCIAL_PLATFORMS.filter((p) => (others.get(p.value) ?? 0) < MAX_LINKS_PER_PLATFORM).map((p) => ({
    value: p.value,
    label: p.label,
  }));
}

/** The first platform with room for another row, or undefined when every platform holds two. */
function firstPlatformWithRoom(list: readonly SocialLink[]): SocialPlatform | undefined {
  const counts = platformCounts(list);
  return SOCIAL_PLATFORMS.find((p) => (counts.get(p.value) ?? 0) < MAX_LINKS_PER_PLATFORM)?.value;
}

/** Whether "+Social" can add a row. */
export function canAddSocial(list: readonly SocialLink[]): boolean {
  return firstPlatformWithRoom(list) !== undefined;
}

// The master-form validator for the whole `social_links` array (array-element
// validation is NOT provided by the engine — we validate the set here). Returning a
// string makes `form.isValid` false, which is exactly what stops the debounced
// autosave from PUTting an incomplete/invalid set. No display slot consumes this
// string (the rows own their own messages); it exists purely to gate the save.
//
// ONE LINK PER URL, not per platform (BACKLOG-0191, John 2026-09-21: "allow multiple
// profiles from a single channel"). A platform linked twice is a brand with two accounts;
// a URL linked twice is a mistake; two icons with one accessible name is the 0158 defect,
// so every row of a repeated platform must carry a label. Mirrors the backend rule.
export function validateSocialLinks(list: SocialLink[]): string | undefined {
  const seenUrls = new Set<string>();
  const counts = platformCounts(list);
  for (const row of list) {
    if (!row.platform) return "Choose a platform for each social link.";
    if ((counts.get(row.platform) ?? 0) > MAX_LINKS_PER_PLATFORM) {
      const name = SOCIAL_PLATFORMS.find((p) => p.value === row.platform)?.label ?? row.platform;
      return `${name} can be linked at most two times.`;
    }
    const urlErr = socialUrlError(row.url);
    if (urlErr) return urlErr;
    const key = row.url.trim();
    if (seenUrls.has(key)) return "Each profile URL can be linked once.";
    seenUrls.add(key);
    const lab = labelError(row, counts);
    if (lab) return lab;
  }
  return undefined;
}

interface SocialLinksEditorProps {
  // The master Site-tab form — this editor owns only its `social_links` array member,
  // so a row edit dirties the master form and rides its existing debounced autosave.
  form: UseForm<ContactForm>;
}

export function SocialLinksEditor({ form }: SocialLinksEditorProps) {
  const links = form.fieldArray("social_links");
  const baseId = useId();

  // Which rows have been committed (URL blurred at least once) — the gate for showing
  // a row's own-UI error, so a value in progress never flashes red. Keyed by INDEX (a
  // platform can appear on two rows since BACKLOG-0191, and a URL changes as it is typed —
  // keying on either misattributed the error, Cesar's cold read); a remove shifts the
  // indices above it down so the mark stays with its row.
  const [committed, setCommitted] = useState<Set<number>>(new Set());
  const commit = (i: number) => setCommitted((prev) => new Set(prev).add(i));
  const forget = (removed: number) =>
    setCommitted((prev) => new Set([...prev].filter((i) => i !== removed).map((i) => (i > removed ? i - 1 : i))));
  // A second Instagram is a second profile, not a duplicate (BACKLOG-0191); a third is
  // refused (0522), so each row offers only the platforms with room (platformOptionsFor).
  const counts = platformCounts(links.items);

  return (
    <Stack gap="narrow">
      {links.items.length === 0 ? (
        <span className="tlr-admin-hint">
          No social links yet: add Facebook, Instagram, LinkedIn, or YouTube to show
          icons in your footer.
        </span>
      ) : (
        <Stack gap="narrow">
          {links.items.map((row, i) => {
            // The row's URL error is shown only after a commit (blur) on this row. The
            // label error shows as soon as a platform is doubled — it is the OTHER row's
            // addition that created the need, and a rule that waits for a blur here would
            // let the doubled set autosave (the master validator refuses it anyway).
            const urlError = committed.has(i) ? socialUrlError(row.url) : undefined;
            const labError = labelError(row, counts);
            return (
              <div className="tlr-admin-social-row" key={i}>
                <Select
                  label="Platform"
                  id={`${baseId}-${i}-platform`}
                  options={platformOptionsFor(links.items, i)}
                  value={row.platform}
                  onChange={(v) => {
                    links.field(i, "platform").onChange(v as SocialPlatform);
                  }}
                />
                <TextInput
                  label="Profile URL"
                  id={`${baseId}-${i}-url`}
                  type="url"
                  placeholder="https://…"
                  value={row.url}
                  error={urlError}
                  onChange={(v) => {
                    links.field(i, "url").onChange(v);
                  }}
                  // Commit on blur: reveal this row's URL error (own-UI, on intent). The
                  // TextInput renders the message under its own input from `error`.
                  onBlur={() => commit(i)}
                />
                <TextInput
                  label="Name"
                  id={`${baseId}-${i}-label`}
                  placeholder={(counts.get(row.platform) ?? 0) > 1 ? "@handle or who it is" : "optional"}
                  value={row.label}
                  error={labError}
                  onChange={(v) => {
                    links.field(i, "label").onChange(v);
                  }}
                />
                {/* PQ-24: the one delete affordance. Names its target — a list of identical
                    "Remove" buttons tells a screen reader nothing. */}
                <DeleteButton
                  label={`Remove ${row.label.trim() || SOCIAL_PLATFORMS.find((p) => p.value === row.platform)?.label || row.platform} link`}
                  onClick={() => {
                    links.remove(i);
                    forget(i);
                  }}
                />
              </div>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}

// +Social — the list's add control, rendered by the host in the "Social" heading row, right
// after the title (ADR-0105 canon rule 4: never at the foot of the list, where it sat until
// 2026-10-01). The heading row is the column's pinned head on the settings grid, so the add
// stays in view as the list grows. Same form, same field array: the row it adds is the
// editor's next row.
//
// The new row is APPENDED, not put on top: the footer shows the icons in this order, so the
// list is hand-ordered content (ADR-0105 rule 5's exemption).
export function SocialAddButton({ form }: SocialLinksEditorProps) {
  const links = form.fieldArray("social_links");
  // The new row seeds to the first platform with room; once every platform holds two, the
  // add disables (BACKLOG-0522), so a third row is unreachable. aria-disabled, not native: the
  // last add turns it off under the focus it holds (Button.ariaDisabled, v1.1.1 review M-2).
  const seed = firstPlatformWithRoom(links.items);
  const addLink = () => {
    if (seed) links.add({ platform: seed, url: "", label: "" } satisfies SocialLink);
  };
  // Fixed accessible link-blue, not the adaptive brand-colour Button variant="text" gets by
  // default (John, 2026-09-02 — same distinction drawn for the Alterations trigger,
  // workbench.site.tsx: this is workbench CHROME, an "add a row" action, not a site-identity
  // value). .tlr-social-add-trigger doubles the util-link mixin for the same reason
  // .tlr-alterations-trigger does — see that class's own comment.
  return (
    <Button variant="text" className="tlr-social-add-trigger" onClick={addLink} ariaDisabled={!seed}>
      +Social
    </Button>
  );
}
