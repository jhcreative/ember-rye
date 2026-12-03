// Master-form fields kept out of `routes/workbench.$slug.tsx`, which sits past its BACKLOG-0233
// length ceiling: the form's type, its seed from the page read and its share of the PUT body,
// one place per field. The route spreads all three, so a field added here costs it no lines.
//
//   card_aspect (BACKLOG-0499) — the crop a pillar's child cards take. Seeded from the page
//   (null seeds "4:3", which renders the same) and sent on every save, like `layout`.
//
//   sd_* (BACKLOG-0500) — the page's own schema.org entity (`structured_data`), FLAT here
//   because the master form is flat, and projected into the nested union at the save boundary
//   (the hero_text idiom). Every field is kept across a type switch, so switching back reuses
//   it. Incomplete never persists (PQ-21): no name means the stored value is left as it is, and
//   a profile line that is not an https:// link is dropped, not sent to 422 the whole save.

import type { PageRead, PageUpdate } from "./api.server";
import { gridAspectOf, type GridAspect } from "./grid-aspect";

export type EntityType = "" | "Person" | "ProfilePage" | "Service";
export type ServiceProvider = "Organization" | "Person";

export type PageFormExtras = {
  card_aspect: GridAspect;
  sd_type: EntityType;
  sd_name: string;
  sd_job_title: string;
  /** One https:// link per line (`same_as`). */
  sd_same_as: string;
  /** Kept, never edited here: the Person's image is set through the API until a picker earns
   *  its place. Seeded so a save does not drop it. */
  sd_image_media_id: string;
  sd_description: string;
  sd_area_served: string;
  sd_provider: ServiceProvider;
};

const HTTPS_LINK = /^https:\/\/[^\s<>"']+$/;

/** The profile lines that are not https:// links, for the field's message. */
export function badProfileLines(sameAs: string): string[] {
  return sameAs
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !HTTPS_LINK.test(l));
}

/** The extras' seed from the page read. */
export function pageFormExtrasOf(
  page: Pick<PageRead, "card_aspect" | "structured_data">,
): PageFormExtras {
  const sd = page.structured_data;
  const person = sd && sd.type !== "Service" ? sd : null;
  const service = sd && sd.type === "Service" ? sd : null;
  return {
    card_aspect: gridAspectOf(page.card_aspect),
    sd_type: sd?.type ?? "",
    sd_name: sd?.name ?? "",
    sd_job_title: person?.job_title ?? "",
    sd_same_as: (person?.same_as ?? []).join("\n"),
    sd_image_media_id: person?.image_media_id ?? "",
    sd_description: service?.description ?? "",
    sd_area_served: service?.area_served ?? "",
    sd_provider: service?.provider ?? "Organization",
  };
}

/** The `structured_data` the extras project to: null for none, absent when incomplete. */
function structuredDataPatch(
  v: PageFormExtras,
): Pick<PageUpdate, "structured_data"> {
  if (v.sd_type === "") return { structured_data: null };
  const name = v.sd_name.trim();
  if (!name) return {}; // PQ-21: incomplete stays in the editor; the stored value is kept
  if (v.sd_type === "Service") {
    return {
      structured_data: {
        type: "Service",
        name,
        description: v.sd_description.trim() || null,
        area_served: v.sd_area_served.trim() || null,
        provider: v.sd_provider,
      },
    };
  }
  return {
    structured_data: {
      type: v.sd_type,
      name,
      job_title: v.sd_job_title.trim() || null,
      same_as: v.sd_same_as
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => HTTPS_LINK.test(l)),
      image_media_id: v.sd_image_media_id || null,
    },
  };
}

/** The extras' share of the PUT body. */
export function pageFormExtrasPatch(
  values: PageFormExtras,
): Pick<PageUpdate, "card_aspect" | "structured_data"> {
  return { card_aspect: values.card_aspect, ...structuredDataPatch(values) };
}
