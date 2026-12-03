// The open-record feed card's parts, moved verbatim out of render-page.server.ts (BACKLOG-0266,
// paying for its own growth under the BACKLOG-0233 shrink-only rule): the record-key reader,
// the facet row, and an article module's title link. Pure string builders, no fetch, no state.
import type { FeedItemView } from "./feed-template";
import { escapeHtml } from "./html-escape";
import { moduleRegistry } from "../modules/index";

// An OPEN-RECORD feed (static, module) carries the keys its source chose — the Providers
// module emits `image_url` / `description` / `published_at`, the well-known feed keys its
// own docstring documents. `FeedItemView` is the RSS shape (`image`, `description_html`),
// and `data.items` is typed as that for every kind, which is a type lie for the open-record
// kinds and is why nobody noticed the mismatch: `title` and `link` collide by luck, so the
// card rendered names and dropped the rest.
//
// Read both spellings. RSS keeps its sanitized raw path; a record's text is ESCAPED here,
// because open records have no server-sanitized html field (`infer_field_kind` deliberately
// never returns "html" for them) and must never reach the raw slot.
export function openRecordAlias(item: FeedItemView, key: string): string {
  const v = (item as unknown as Record<string, unknown>)[key];
  return v == null ? "" : String(v);
}

// THE FACET ROW (BACKLOG-0075, ADR-0084) — one chip per value.
//
// Facets in narrowing order: WHERE, then WHAT. `tags` covers the modules whose facet is neither
// (blog). They are how you NARROW, not what you read, which is why they are quiet metadata
// between the name and the one action.
//
// TWO FORMS PER CATEGORY, and the list wins when it is there. `regions` is the AUTHOR's key — a
// display string the module joined, because only the module knows whether its values are codes
// ("MA · NY") or names ("Pastry"), and because `{{regions}}` is a shipped token on every
// instance. `regions_values` is renderer-owned (hidden from the author's field list) and carries
// the same values unjoined, which is the only way to print one tag each: the joined string
// cannot be split back apart safely, since a service NAME may itself contain the separator.
//
// The fallback is PER CATEGORY, not all-or-nothing, so a module that has adopted the list for
// one facet and not the other renders correctly rather than dropping the un-adopted one.
const FACET_KEYS = ["regions", "services", "tags"] as const;

function openRecordList(item: FeedItemView, key: string): string[] {
  const v = (item as unknown as Record<string, unknown>)[key];
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (x == null ? "" : String(x).trim()))
    .filter((s) => s !== "");
}

// `scope` is a module feed binding's own narrowing ("service:initial-consult",
// "region:FL" — MODULE_FEED_SCOPE_REGEX). A panel scoped this way owes the reader the ONE
// chip that explains why the card is in this list at all, so it leads the row rather than
// landing wherever the join happened to put it. Region scopes match `regions_values`
// directly (both are codes); service scopes cannot (`services_values` holds names, the
// scope a slug) so the provider module resolves that half server-side into the
// renderer-owned `services_lead` key (feeds.py, ADR-0084 family) — this just reads it.
function leadFacetValue(
  item: FeedItemView,
  scope?: string | null,
): string | null {
  if (!scope) return null;
  const [facet, value] = scope.split(":", 2);
  if (facet === "region" && value) {
    const codes = openRecordList(item, "regions_values");
    const hit = codes.find((c) => c.toUpperCase() === value.toUpperCase());
    return hit ?? null;
  }
  if (facet === "service") {
    const lead = (item as unknown as Record<string, unknown>).services_lead;
    return typeof lead === "string" && lead.trim() !== "" ? lead.trim() : null;
  }
  return null;
}

export function facetRowHtml(
  item: FeedItemView,
  opts?: { scope?: string | null; maxChips?: number },
): string {
  const chips: { value: string; key: (typeof FACET_KEYS)[number] }[] = [];
  for (const key of FACET_KEYS) {
    const values = openRecordList(item, `${key}_values`);
    if (values.length > 0) {
      chips.push(...values.map((value) => ({ value, key })));
      continue;
    }
    const joined = openRecordAlias(item, key).trim();
    if (joined !== "") chips.push({ value: joined, key });
  }
  if (chips.length === 0) return "";
  const lead = leadFacetValue(item, opts?.scope);
  const ordered = lead
    ? [
        ...chips.filter((c) => c.value === lead),
        ...chips.filter((c) => c.value !== lead),
      ]
    : chips;
  const capped =
    typeof opts?.maxChips === "number"
      ? ordered.slice(0, opts.maxChips)
      : ordered;
  const spans = capped
    .map(
      ({ value }) => `<span class="tlr-feed-facet">${escapeHtml(value)}</span>`,
    )
    .join("");
  return `<div class="tlr-feed-facets">${spans}</div>`;
}

// Core's own source on the module-feed seam: a pillar's child pages (BACKLOG-0513,
// `core/integrations/page_children.py`). It is not a vendored module, so it has no registry
// entry, and a page is read like an article: its name is its link.
export const CORE_PAGES_FEED_KEY = "pages";

// An article module's card name IS its link (`ModuleEntry.feedTitleIsLink`, BACKLOG-0266), so
// the title prints once and there is no CTA. "" for every other module, or when the record has
// no safe link: the name then stays plain text, never a dead anchor.
export function articleNameLink(
  item: FeedItemView,
  moduleKey: string | null,
  safeLink: string,
): string {
  const titleIsLink =
    moduleKey === CORE_PAGES_FEED_KEY ||
    !!(moduleKey && moduleRegistry[moduleKey]?.feedTitleIsLink);
  if (!safeLink || !titleIsLink) return "";
  return `<a class="tlr-feed-name" href="${escapeHtml(safeLink)}">${escapeHtml(item.title ?? "")}</a>`;
}
