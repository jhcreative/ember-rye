// Providers module — client-side API types + fetch helpers (MOD-01, ADR-0029).
//
// The module owns its OWN types: its endpoints (/api/modules/providers/*) live
// only in a vendored instance, so they are NOT in the core OpenAPI / types.gen.ts.
// Hand-written here, kept in lockstep with backend/schemas.py by the module's
// contract. Fetches are same-origin relative URLs (the browser hits caddy, which
// routes /api to the backend) — no apiUrl plumbing needed client-side.

import { workbenchFetch } from "../../lib/session-expired";

export interface Region {
  code: string;
  name: string;
  /**
   * Does THIS SITE serve here? The site's own answer, set through the +Location picker —
   * a different question from `provider_count`, which says whether anyone works here yet.
   * A site can serve Florida before it has hired in Florida.
   */
  served: boolean;
  /**
   * How many providers serve this region — mirrors `ServiceRead.provider_count`.
   *
   * The endpoint returns EVERY seeded region regardless. The public directory filters to
   * the populated ones; the author form must keep offering all of them, or the first
   * provider in a new state could never be assigned it.
   */
  provider_count: number;
}

export interface ServiceLite {
  slug: string;
  name: string;
}

export interface ServiceRead extends ServiceLite {
  id: string;
  provider_count: number;
  /** ISO-8601. The Services panel lists newest first by it (ADR-0105 canon rule 5). */
  created_at: string;
}

export interface MediaRef {
  id: string;
  url: string;
  alt: string | null;
}

/** A core Page Tag a provider is placed in (MOD-03, ADR-0034) — a "placement". */
export interface TagRef {
  id: string;
  slug: string;
  name: string;
}

export interface ProviderContact {
  email: string | null;
  phone: string | null;
  website: string | null;
}

/** A provider's ONE deep-linked service (FEEDS-04). `contact.website` is the PROFILE
 *  link — the provider's whole booking menu; this is one appointment on it.
 *
 *  BOTH HALVES OR NEITHER. The API refuses a half-set pair, and `service_slug` must be one
 *  of the provider's own `service_slugs` — the form makes that unexpressible rather than
 *  relying on the 422. */
export interface FeaturedService {
  service_slug: string;
  url: string;
}

export interface ProviderRead {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  contact: ProviderContact;
  image: MediaRef | null;
  regions: Region[];
  services: ServiceLite[];
  featured_service: FeaturedService | null;
  placements: TagRef[];
  /** ISO-8601. The author list reads newest first by it (ADR-0105 canon rule 5). */
  created_at: string;
  updated_at: string;
}

const BASE = "/api/modules/providers";

async function getJson<T>(path: string): Promise<T> {
  const res = await workbenchFetch(`${BASE}${path}`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`providers API ${path} → ${res.status}`);
  return (await res.json()) as T;
}

export function fetchRegions(): Promise<Region[]> {
  return getJson<Region[]>("/regions");
}

export function fetchServices(): Promise<ServiceRead[]> {
  return getJson<ServiceRead[]>("/services");
}

/** The site's CORE Page Tags (not module vocab) — the vocabulary a provider is PLACED
 *  into (MOD-05, ADR-0034). Read straight from the core tags endpoint; TagRef is a
 *  structural subset of the core tag shape. */
export async function fetchCoreTags(): Promise<TagRef[]> {
  const res = await workbenchFetch("/api/tags", { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`core tags → ${res.status}`);
  return (await res.json()) as TagRef[];
}

/**
 * Filtered list. Each axis is REPEATED in the query string and ORs within itself; the two
 * axes AND with each other — `?service=a&service=b&region=NY` is "(a OR b) AND NY".
 *
 * `append`, not `set`: `set` would keep only the last value of each axis and silently
 * narrow a multi-select to one, which looks like a filtering bug rather than a query-string
 * one.
 */
export function fetchProviders(
  services: string[],
  regions: string[],
): Promise<ProviderRead[]> {
  const q = new URLSearchParams();
  services.forEach((s) => q.append("service", s));
  regions.forEach((r) => q.append("region", r));
  const qs = q.toString();
  return getJson<ProviderRead[]>(qs ? `?${qs}` : "");
}

/**
 * One provider by slug (MOD-11 AC-06) — the existing `GET /{slug}` route
 * (`router.py::get_provider`), not a new endpoint. Used by a Providers-bound feed card's
 * info-click to load the full, untruncated profile for the sidepanel: the feed card's own
 * record only carries the fields the default card renders, and the sidepanel wants the same
 * complete `ProviderRead` the directory page's own reveal already fetches (via the bulk
 * `fetchProviders` list) — this is that same shape, fetched one at a time by slug so a page
 * with a feed card never has to load the whole directory just to answer one click.
 */
export function fetchProvider(slug: string): Promise<ProviderRead> {
  return getJson<ProviderRead>(`/${encodeURIComponent(slug)}`);
}

// ---- Author mutations (require_editor; same-origin cookie carries the session) --

export interface ProviderWrite {
  name: string;
  description: string | null;
  contact: ProviderContact;
  slug?: string | null;
  image_media_id: string | null;
  region_codes: string[];
  service_slugs: string[];
  featured_service: FeaturedService | null;
  tag_ids: string[];
}

async function send<T>(
  method: string,
  path: string,
  body: unknown,
): Promise<T> {
  const res = await workbenchFetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let code = String(res.status);
    try {
      code = (await res.json())?.error?.code ?? code;
    } catch {
      /* non-JSON error */
    }
    throw new Error(code);
  }
  return res.status === 204 ? (null as T) : ((await res.json()) as T);
}

export function createProvider(body: ProviderWrite): Promise<ProviderRead> {
  return send<ProviderRead>("POST", "", body);
}
export function updateProvider(
  slug: string,
  body: ProviderWrite,
): Promise<ProviderRead> {
  return send<ProviderRead>("PUT", `/${slug}`, body);
}
export async function deleteProvider(slug: string): Promise<void> {
  const res = await workbenchFetch(`${BASE}/${slug}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`delete provider → ${res.status}`);
}
/** Claim and release canonical regions. Set-reconciled: the array is the whole desired
 *  set, and a code absent from it is released. Never creates a region — the vocabulary is
 *  seeded and an unknown code is a 422 (BACKLOG-0077; John's picker-not-creator call). */
export function setServedRegions(regionCodes: string[]): Promise<Region[]> {
  return send<Region[]>("PUT", "/regions/served", { region_codes: regionCodes });
}

export function createService(
  slug: string,
  name: string,
): Promise<ServiceRead> {
  return send<ServiceRead>("POST", "/services", { slug, name });
}
export async function deleteService(slug: string): Promise<void> {
  const res = await workbenchFetch(`${BASE}/services/${slug}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`delete service → ${res.status}`);
}

/** Upload a portrait to the core media library (ADR-0009); returns id + served url. */
export async function uploadImage(
  file: File,
): Promise<{ id: string; url: string }> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await workbenchFetch("/api/media", { method: "POST", body: fd });
  if (!res.ok) throw new Error(`portrait upload → ${res.status}`);
  const m = (await res.json()) as { id: string; url: string };
  return { id: m.id, url: m.url };
}

/** Derive a URL-safe slug from a free-text name (client-side; the server also validates). */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "item"
  );
}
