// The ONE site-settings form (ContactForm) and its autosave, shared by the Site layout (Brand ·
// Contact) and Audience → Settings (Email · Analytics · Social). Moved out of workbench.site.tsx
// when Audience became its own section (ADR-0105): both surfaces edit the same `site_settings`
// row through the same validators, the same 900 ms debounce and the same Saved/Undo toast, so
// a field behaves identically wherever it lives. Only one of the two is ever mounted.

import { useEffect, useRef } from "react";
import { useFetcher, type SubmitTarget } from "react-router";

import type { SiteSettingsRead, SiteSettingsUpdate } from "./api.server";
import { contrastRatio, TAILOR_BRAND_DEFAULTS } from "./contrast";
import { useForm, type UseForm } from "../components/forms/useForm";
import { email, gaMeasurementId } from "../components/forms/validators";
import { useToast } from "../components/primitives";
import { validateSocialLinks, type SocialLink } from "../components/SocialLinksEditor";
import type { SiteSettingsSaveResult } from "./site-settings.server";

// The form shape: SiteSettingsUpdate's keys, but every field a plain string ("" for empty) so
// the controls stay simple — the backend trims "" back to null on save, so no null-juggling on
// the client. Derived from the generated type so the form can't drift from the API (DOD-2).
//
// social_links is excluded from the string map and re-added as its own array member (FOOTERNAV
// Phase 3) — a list of {platform, url} objects, not a string.
//
// feeds/galleries (BIND-01) are excluded TOO, for a different reason: this form doesn't manage
// them at all. Their editors are Content → Feeds / Galleries. footer_text is Fine Print's own
// PATCH route. Excluding-without-re-adding is the correct shape for "this form is not the one
// that touches this field".
export type ContactStringKey = Exclude<
  keyof Required<SiteSettingsUpdate>,
  "social_links" | "feeds" | "galleries" | "footer_text"
>;
export type ContactForm = { [K in ContactStringKey]: string } & { social_links: SocialLink[] };

export const AA_MIN = 4.5;
export const HEX_RE = /^#[0-9a-fA-F]{6}$/;

// Strict 6-hex check, shared by every colour field (mirrors the edge regex, AC-3).
export const hex = (value: string): string | undefined =>
  HEX_RE.test(value) ? undefined : "Enter a 6-digit hex colour, e.g. #1E2A38.";

// Null → "" for the form; the backend re-nulls blanks on save.
export function toForm(s: SiteSettingsRead | null): ContactForm {
  const get = (v: string | null | undefined) => v ?? "";
  // social_links arrives as an ordered list (default []). We copy to our own {platform, url}
  // shape so the form owns plain data.
  const social = ((s as { social_links?: SocialLink[] | null } | null)?.social_links ?? []).map((l) => ({
    platform: l.platform,
    url: l.url,
    label: l.label ?? "",
  }));
  return {
    social_links: social,
    site_title: get(s?.site_title),
    site_subtitle: get(s?.site_subtitle),
    // BACKLOG-0270 — the <title> tail; "" round-trips to null (the name ends every title).
    title_suffix: get(s?.title_suffix),
    contact_email: get(s?.contact_email),
    contact_phone: get(s?.contact_phone),
    address_line1: get(s?.address_line1),
    address_line2: get(s?.address_line2),
    address_city: get(s?.address_city),
    address_region: get(s?.address_region),
    address_postal_code: get(s?.address_postal_code),
    address_country: get(s?.address_country),
    area_served: get(s?.area_served), // BACKLOG-0500 — the Organization's areaServed
    // BACKLOG-0511 — the footer photograph's media id, chosen on Brand; "" = the brand band.
    footer_image_media_id: get(s?.footer_image_media_id),
    // BACKLOG-0559 — the 404 page's picture, chosen on Brand; "" = a brand band.
    not_found_media_id: get(s?.not_found_media_id),
    site_timezone: get(s?.site_timezone),
    // BACKLOG-0209 — the byline operator-owned posts resolve to.
    default_byline: get(s?.default_byline),
    // BACKLOG-0101 — the wordmark on every route. "" = as typed / the face's own tracking; the
    // tracking travels as a string here and is a number again in `toPayload`.
    wordmark_case: get(s?.wordmark_case),
    wordmark_tracking_em:
      s?.wordmark_tracking_em === null || s?.wordmark_tracking_em === undefined
        ? ""
        : String(s.wordmark_tracking_em),
    // BACKLOG-0546 — the image hero's scrim. "" = today's full 70% wash; the strength travels as a
    // string here and is a number again in `toPayload`.
    hero_scrim_shape: get(s?.hero_scrim_shape),
    // BACKLOG-0546 — "" = the in-column title shown (null), "hidden" = false.
    hero_column_title: s?.hero_column_title === false ? "hidden" : "",
    // BACKLOG-0549 — "" = the drop cap on (null), "off" = false.
    drop_cap: s?.drop_cap === false ? "off" : "",
    // BACKLOG-0554 — "" = centred (null), "left" = left.
    heading_align: get(s?.heading_align),
    // BACKLOG-0577 — "" = the accessible blue (null), "brand" = the brand colour.
    link_color: get(s?.link_color),
    // BACKLOG-0577 — "" = no lead card (null), "on" = true.
    blog_lead_card: s?.blog_lead_card === true ? "on" : "",
    hero_scrim_strength:
      s?.hero_scrim_strength === null || s?.hero_scrim_strength === undefined
        ? ""
        : String(s.hero_scrim_strength),
    // GA4 measurement ID (GA-01), edited on Audience → Settings; round-trips here like every
    // other string field of the shared form.
    ga_measurement_id: get(s?.ga_measurement_id),
    // Brand colours are NOT NULL on the backend, so they always arrive — but fall back to the
    // named defaults if a read ever omits them, so the inputs are never blank (an empty colour
    // would 422 on save).
    brand_primary: s?.brand_primary ?? TAILOR_BRAND_DEFAULTS.primary,
    brand_secondary: s?.brand_secondary ?? TAILOR_BRAND_DEFAULTS.secondary,
    brand_background: s?.brand_background ?? TAILOR_BRAND_DEFAULTS.background,
    brand_text: s?.brand_text ?? TAILOR_BRAND_DEFAULTS.text,
  };
}

/**
 * The form's strings → the PUT body. Every field is a string in the form; the one number is
 * BACKLOG-0101's tracking and BACKLOG-0546's scrim strength, which the API types as `number | null`
 * ("" would be a 422).
 */
export function toPayload(values: ContactForm): Record<string, unknown> {
  const tracking = values.wordmark_tracking_em.trim();
  const scrim = values.hero_scrim_strength.trim();
  return {
    ...values,
    wordmark_tracking_em: tracking === "" ? null : Number(tracking),
    hero_scrim_strength: scrim === "" ? null : Number(scrim),
    hero_column_title: values.hero_column_title === "hidden" ? false : null,
    drop_cap: values.drop_cap === "off" ? false : null,
    blog_lead_card: values.blog_lead_card === "on" ? true : null,
  };
}

/**
 * The form, its validators, the debounced autosave to `action`, and the one Saved/Undo toast.
 * Returns the form and an `onSubmit` for Enter-to-save.
 */
export function useSiteSettingsForm(
  settings: SiteSettingsRead | null,
  action: string,
): { form: UseForm<ContactForm>; onSubmit: (event: React.FormEvent<HTMLFormElement>) => void } {
  const fetcher = useFetcher<SiteSettingsSaveResult>();
  const toast = useToast();

  const form = useForm<ContactForm>({
    initial: toForm(settings),
    validators: {
      contact_email: email("Enter a valid email"),
      // Each colour must be a strict 6-hex (the edge enforces this too — AC-3).
      brand_primary: hex,
      brand_secondary: hex,
      brand_background: hex,
      // Body text must clear AA on the background — the one cross-field gate (AC-2).
      brand_text: (value, all) =>
        hex(value) ??
        (contrastRatio(value, all.brand_background) < AA_MIN
          ? "Body text and background must reach 4.5:1 (WCAG AA)."
          : undefined),
      // The social-links array-level gate. A blank/invalid/duplicate row returns a message →
      // form INVALID → the debounced autosave below never PUTs a half-set. The rows render their
      // own per-field errors; this string only holds the gate.
      social_links: (list) => validateSocialLinks(list),
      // GA4 measurement-ID shape (GA-01) — mirrors the backend's edge regex exactly. Blank is
      // valid (clears the field to null on save).
      ga_measurement_id: gaMeasurementId(),
    },
  });

  // Save-on-change, aligned with the Page editor (John, 2026-06-27): a debounced autosave PUTs
  // valid changes ~900ms after the last edit — no manual Save button. A sub-4.5:1 body/background
  // pair makes the form INVALID, so it never autosaves (the field message says why).
  // What the last save SENT (BACKLOG-0285): on success it, not the screen, is the clean
  // baseline, so an edit typed while the PUT was in flight stays dirty and is saved next.
  const sentRef = useRef<ContactForm>(form.values);
  function put(values: ContactForm) {
    sentRef.current = values;
    const payload = toPayload(values);
    // SocialLink lacks the index signature JsonObject wants, so we cast at this JSON-encoded
    // boundary — the value IS json-serialisable; the backend schema is the real contract.
    // Explicit action: the host is a layout with child routes, and a fetcher submit with no
    // action would resolve against the CURRENT match rather than the route that saves.
    fetcher.submit(payload as unknown as SubmitTarget, { method: "put", encType: "application/json", action });
  }
  useEffect(() => {
    if (!form.dirty || !form.isValid) return;
    const t = setTimeout(() => put(form.values), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- put is re-created every render; listing it would restart the 900ms debounce on unrelated renders (a fetcher state change mid-save)
  }, [form.values, form.dirty, form.isValid]);

  // The last CONFIRMED-saved settings — the Undo target (seeded with what loaded).
  const savedSnapshotRef = useRef<ContactForm>(form.values);
  // Set while an Undo's re-save is in flight so its settle raises NO toast (John, 2026-07-20).
  const undoSaveRef = useRef(false);

  // On each settled save, re-baseline + raise the ONE unified save toast (John, 2026-07-20):
  // "Saved" (green) with an Undo that restores the pre-save snapshot, or the backend error (red).
  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.error === null) {
      const previous = savedSnapshotRef.current;
      const wasUndo = undoSaveRef.current;
      undoSaveRef.current = false;
      const saved = sentRef.current;
      form.markSaved(saved);
      savedSnapshotRef.current = saved;
      if (wasUndo) return;
      toast({
        dedupeKey: "site-save",
        tone: "success",
        message: "Saved",
        action: {
          label: "Undo",
          onClick: () => {
            undoSaveRef.current = true;
            savedSnapshotRef.current = previous;
            form.reset(previous);
            put(previous);
          },
        },
      });
    } else {
      toast({ dedupeKey: "site-save", tone: "error", message: fetcher.data.error });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per completed save; form, put and toast change identity every render, and form.reset inside would re-trigger it
  }, [fetcher.state, fetcher.data]);

  // Enter in a field saves immediately (handleSubmit surfaces any errors first).
  const onSubmit = form.handleSubmit((json) => put(json));
  return { form, onSubmit };
}
