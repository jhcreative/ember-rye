// A page's OWN schema.org entity (BACKLOG-0149) — the `Person` on a speaker page, the
// `ProfilePage` of an About page and the `Service` a page sells (BACKLOG-0500); the named next
// members are `Event` / `Article` — as a JSON-LD node beside Tailor's `WebPage`.
//
// The backend's `structured_data` is a small ALLOW-LIST (schemas/structured_data.py — closed
// `type` enum, https-only sameAs, a media POINTER for the image), and this is its one emitter.
// A Code-mode page never writes `<script type="application/ld+json">` itself: JSON-LD is
// core's, through the ONE serializer with the `<`-escape (ADR-0041), so an author value
// containing `</script>` cannot close the element — exactly the guard faq-jsonld,
// gallery-jsonld and pillar-jsonld share.
//
// `type` is read first and an unknown member emits NOTHING (never a best-effort node): the
// backend gate is the contract, and a value that somehow slipped past it is not something to
// improvise structured data for.

import type { components } from "./api/types.gen";
import { serializeJsonLd } from "./jsonld/serialize";
import { mediaSrc } from "./media-url";

type PersonData = components["schemas"]["PersonStructuredData"];
type ProfilePageData = components["schemas"]["ProfilePageStructuredData"];
type ServiceData = components["schemas"]["ServiceStructuredData"];

/** The page's own entity, as the backend's discriminated union (BACKLOG-0500). */
export type PageStructuredData = PersonData | ProfilePageData | ServiceData;

function abs(path: string, origin: string | null): string {
  return origin ? `${origin}${path}` : path;
}

/** Does the page's own entity stand in for its WebPage node? A ProfilePage with a Person to
 *  describe does; one with a blank name serializes to nothing, so the WebPage stays (m-4). */
export function profilePageDescribesPage(
  data: PageStructuredData | null | undefined,
): boolean {
  return data?.type === "ProfilePage" && data.name.trim() !== "";
}

/** The Person a `Person` or `ProfilePage` describes, without `@context` (it may nest). Null
 *  without a name. */
function personNode(
  data: PersonData | ProfilePageData,
  origin: string | null,
): Record<string, unknown> | null {
  const name = data.name.trim();
  if (!name) return null;
  const sameAs = (data.same_as ?? []).map((u) => u.trim()).filter((u) => u.length > 0);
  return {
    "@type": "Person",
    name,
    ...(data.job_title ? { jobTitle: data.job_title } : {}),
    ...(sameAs.length > 0 ? { sameAs } : {}),
    // The library's own serve URL, absolute when the origin is known (Rich Results prefers
    // absolute); the bare original, not a crop — a crawler wants the best available.
    ...(data.image_media_id ? { image: abs(mediaSrc(data.image_media_id), origin) } : {}),
  };
}

/** A Service, its provider the SITE (its name and origin) as the kind the page chose. No
 *  provider at all when the site name is unknown: an empty provider is a false statement. */
function serviceNode(data: ServiceData, origin: string | null, siteName: string): Record<string, unknown> | null {
  const name = data.name.trim();
  if (!name) return null;
  const description = (data.description ?? "").trim();
  const areaServed = (data.area_served ?? "").trim();
  const provider = siteName.trim();
  return {
    "@type": "Service",
    name,
    ...(description ? { description } : {}),
    ...(areaServed ? { areaServed } : {}),
    ...(provider
      ? {
          provider: {
            "@type": data.provider ?? "Organization",
            name: provider,
            ...(origin ? { url: `${origin}/` } : {}),
          },
        }
      : {}),
  };
}

/**
 * The page's own entity as a serialized JSON-LD document, or `null` when the page declares
 * none (or declares a type this emitter does not know).
 *
 *   Person       the Person (BACKLOG-0149).
 *   ProfilePage  the page itself, its `mainEntity` the Person (BACKLOG-0500). It stands in for
 *                the plain WebPage node (render-page.server.ts), so it carries the page's
 *                `description` when one is passed.
 *   Service      the Service, `provider` the site (`siteName`) as an Organization or a Person.
 */
export function pageStructuredDataJsonLd(
  data: PageStructuredData | null | undefined,
  origin: string | null,
  siteName = "",
  description?: string | null,
  // The page's visible h1 when it differs from the title (a Text Hero's headline; the caller
  // compares): the ProfilePage states it as the WebPage it stands in for did (m-4).
  headline?: string,
): string | null {
  if (!data) return null;
  const context = { "@context": "https://schema.org" };
  if (data.type === "Person") {
    const person = personNode(data, origin);
    return person ? serializeJsonLd({ ...context, ...person }) : null;
  }
  if (data.type === "ProfilePage") {
    const person = personNode(data, origin);
    const about = (description ?? "").trim();
    return person
      ? serializeJsonLd({
          ...context,
          "@type": "ProfilePage",
          ...(about ? { description: about } : {}),
          ...(headline ? { headline } : {}),
          mainEntity: person,
        })
      : null;
  }
  if (data.type === "Service") {
    const service = serviceNode(data, origin, siteName);
    return service ? serializeJsonLd({ ...context, ...service }) : null;
  }
  return null;
}
