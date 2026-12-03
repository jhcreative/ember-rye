// Providers directory — end-user search/filter surface (MOD-01, ADR-0029 §5).
//
// Renders THROUGH Tailor's design DNA: chips and layout are Tailor primitives
// (Stack, Cluster) inside the pillar-page frame — no visual island (AC-01.16). Facets are
// module-local, not the core Badge — see `.facet` in the stylesheet (BACKLOG-0075).
// The two filter axes are plain buttons rather than the Select primitive: with a handful
// of options each, all of which return results, there is nothing to search. Jony owns the three data-surface states, all
// designed here, not just the populated grid (AC-01.17):
//   • resting   — loaded, no filter applied: the full directory.
//   • empty     — the author has added no providers yet: an honest empty state,
//                 never a spinner-forever.
//   • no-match  — a valid filter returned zero: distinct from empty, offers Clear.
// Plus loading (aria-busy) and an honest error state.
//
// Client-side data (the filter is inherently interactive). The filter rows stay put as
// results swap below them (no reflow — PQ-12), which is also why nothing in them appears
// or disappears with the filter state.
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";

import { Cluster } from "../../components/primitives/Cluster";
import { SidePanel } from "../../components/primitives/SidePanel";
import { Stack } from "../../components/primitives/Stack";
import { CROP_WIDTHS, croppedSrc } from "../../lib/media-url";
import {
  fetchProviders,
  fetchRegions,
  fetchServices,
  type ProviderRead,
  type Region,
  type ServiceRead,
} from "./providers-api";
import styles from "./ProviderSearch.module.scss";
import { CountBadge, ProviderSkeleton } from "./ProviderSkeleton";
import { MQ_DESKTOP_UP, MQ_WIDE } from "../../lib/breakpoints";

type Status = "loading" | "ready" | "error";

/**
 * Commit a list change inside a View Transition, so cards that stop matching fade out
 * where they stand and the survivors glide to their new positions instead of snapping.
 *
 * The house already speaks this API for page navigation (app.scss), so this is the same
 * vocabulary rather than a second one — but deliberately a QUIETER sentence. Navigation is
 * directional and says so with a 40px slide; a filter is not going anywhere, so items only
 * fade and move. No slide, no scale, no stagger.
 *
 * Stagger is the specific thing left out. A cascading list is the effect everyone reaches
 * for and the one that hurts most: it drags the eye across the screen N times for one
 * action, which is exactly the involuntary-attention cost readers with ADHD or a vestibular
 * disorder are asking us not to impose. Everything moves at once, once.
 *
 * THREE ways this degrades, all silent and all fine:
 *   · `prefers-reduced-motion: reduce` — we never open a transition at all. Not a shortened
 *     animation: an instant cut, matching what app.scss does for navigation.
 *   · no View Transitions API (Firefox today) — plain state update, instant swap.
 *   · `flushSync` is required because the API snapshots the DOM when the callback returns,
 *     and React would otherwise still be holding the update in a batch.
 */
function commitWithTransition(update: () => void): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => unknown;
  };
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  if (reduced || typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  doc.startViewTransition(() => flushSync(update));
}

/** A `view-transition-name` must be a valid custom-ident: no leading digit, no punctuation. */
function transitionName(slug: string): string {
  return `tlr-provider-${slug.replace(/[^a-zA-Z0-9-]/g, "-")}`;
}

/**
 * One filter axis as a row of options.
 *
 * Both axes are now the same control, so they are the same component — the alternative is
 * two nearly-identical blocks of JSX that drift the first time one of them is touched.
 *
 * MULTI-SELECT, OR within the axis (John, 2026-08-10): "kitchen or band" and "New York or
 * Massachusetts", with the two axes ANDing. Picking two services has to mean OR — nobody is
 * a chef AND a bass player, so AND would always return nothing.
 *
 * This REVERSES the earlier "not dismissable" rule for the options themselves, and it has
 * to: with multi-select you must be able to drop one of several without clearing the axis
 * and starting over. Selected options are toggles, marked with `aria-pressed` rather than
 * disabled so they stay clickable.
 *
 * "All …" keeps the old behaviour exactly — it clears the axis, and it is `disabled` while
 * the axis is already unfiltered, because it is the one thing here that cannot be toggled
 * off. It sits at the END because it is the way BACK, not the first thing anyone reaches
 * for, and on load it is already true.
 *
 * Rendered only when there is a REAL CHOICE to make. Two cases collapse to the same rule:
 * an instance with no services (or no served regions) at all shows no row rather than a
 * lone "All Services" that filters nothing, and a single option is no better — clicking it
 * returns exactly what "All" already returns. Below two, the row is not a filter, it is a
 * label pretending to be one.
 */
export function OptionRow({
  label,
  allLabel,
  options,
  selected,
  onToggle,
  onClear,
}: {
  label: string;
  allLabel: string;
  options: { value: string; label: string }[];
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
}) {
  if (options.length < 2) return null; // 0 = nothing to filter, 1 = nothing to choose
  return (
    <div className={styles.optionRow} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={styles.option}
          aria-pressed={selected.includes(o.value)}
          onClick={() => onToggle(o.value)}
        >
          {o.label}
        </button>
      ))}
      <button
        type="button"
        className={`${styles.option} ${styles.optionAll}`}
        aria-pressed={selected.length === 0}
        disabled={selected.length === 0}
        onClick={onClear}
      >
        {allLabel}
      </button>
    </div>
  );
}

// Below the hero's own docked band ($hero-bar-min, hero-shell.scss) — the sticky header
// pins directly under it, never over it. Literal here (not @use-d) for the same reason
// every other px value in this module's stylesheet is literal: a module carries no
// compile-time dependency on core's SCSS, only runtime CSS custom properties.
const STICKY_TOP = 50;
// How much ADDITIONAL scroll (px) the fade completes over, once the trigger point is
// crossed — a beat, not a snap, matching the hero settle's own "continuous, not discrete"
// character without borrowing its actual scroll distance (that one times a full hero
// collapse; this one times a small bar fading in).
const STICKY_FADE_PX = 60;

// The sticky secondary header's scroll-linked fade (John, 2026-08-15) — SAME architecture
// core's hero settle uses (`useHeroSettle.ts`): a RAF-throttled passive scroll listener
// writes a continuous 0–1 progress to a CSS custom property every frame, and CSS derives
// opacity/transform directly from it — no discrete `transition`, because the value is
// already arriving smoothly at scroll rate. "Feel like the hero transitions" (John's own
// framing for this ask) means reusing THIS technique, not a borrowed easing curve; this
// bar's own trigger (the filter row scrolling out from under the hero's docked band) is
// unrelated to the hero's own settle distance, so the two never share a number, only a
// method.
//
// `filtersRef` — not the page title — is what's measured. The module has no access to
// core's own title/hero markup (page_mode is core's concern, ADR-0029's own boundary), so
// "once title is scrolled out of sight" is read here as "once the filter row — the top of
// what this module actually owns — has scrolled out from under the docked band", which
// lands at essentially the same scroll position on a real page (the title sits directly
// above the filters) without reaching into a sibling system for it.
function useStickyHeaderProgress(filtersRef: RefObject<HTMLElement | null>) {
  const headerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const filters = filtersRef.current;
    const header = headerRef.current;
    if (!filters || !header) return;

    // prefers-reduced-motion: an instant show/hide keyed off the SAME threshold, once per
    // crossing, rather than the continuous value motion exists to smooth (PQ-6 — motion is
    // character, never a barrier; the hero settle takes the identical stance).
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const update = () => {
        const past = filters.getBoundingClientRect().bottom < STICKY_TOP;
        header.style.setProperty("--providers-sticky-p", past ? "1" : "0");
        if (past) header.dataset.stickyVisible = "";
        else delete header.dataset.stickyVisible;
      };
      update();
      window.addEventListener("scroll", update, { passive: true });
      window.addEventListener("resize", update, { passive: true });
      return () => {
        window.removeEventListener("scroll", update);
        window.removeEventListener("resize", update);
      };
    }

    let raf = 0;
    const update = () => {
      raf = 0;
      const bottom = filters.getBoundingClientRect().bottom;
      const p = Math.min(1, Math.max(0, (STICKY_TOP - bottom) / STICKY_FADE_PX));
      header.style.setProperty("--providers-sticky-p", p.toFixed(4));
      // A discrete threshold for interactivity, alongside the continuous fade — the same
      // pairing `useHeroSettle` uses (`--hero-p` for the smooth opacity, `dataset.heroDocked`
      // for the binary "is it actually clickable now"). Half-visible-and-clickable would be
      // a worse trap than fully-invisible-and-inert.
      if (p > 0.5) header.dataset.stickyVisible = "";
      else delete header.dataset.stickyVisible;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [filtersRef]);

  return headerRef;
}

export function ProviderSearch() {
  const [status, setStatus] = useState<Status>("loading");
  const [regions, setRegions] = useState<Region[]>([]);
  const [services, setServices] = useState<ServiceRead[]>([]);
  const [providers, setProviders] = useState<ProviderRead[]>([]);
  // The card's excerpt clamps by regime; the sidebar shows the full record it was opened with, so
  // "which provider" is the whole state a reveal needs (John, 2026-08-15).
  const [activeProvider, setActiveProvider] = useState<ProviderRead | null>(null);
  const firstLoad = status === "loading" && providers.length === 0; // holds a chip row (0567)
  const [service, setService] = useState<string[]>([]);
  const [region, setRegion] = useState<string[]>([]);
  const filtersRef = useRef<HTMLDivElement | null>(null);
  const stickyHeaderRef = useStickyHeaderProgress(filtersRef);

  // The page's own <h1> (John, 2026-08-15: "count... inline after the 'Providers' title")
  // is core chrome — `routes/page.tsx` renders it server-side from the page's static
  // `title` field, outside this island entirely. A portal is how an island speaks into
  // core chrome it does not own without reaching for raw DOM mutation; the same technique
  // `Popover`/`Select`/`Toast` already use for their own out-of-tree mounts. Resolved once
  // on mount — the h1 is already in the document by the time this island hydrates.
  const [titleHost, setTitleHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setTitleHost(document.querySelector<HTMLElement>(".tlr-page-title-display"));
  }, []);

  // Toggle one value on an axis. Selecting is additive and de-selecting is the same
  // click again — an axis with nothing selected means "no constraint", which is exactly
  // what "All …" produces, so clearing needs no special case.
  const toggle = (setter: typeof setService) => (value: string) =>
    setter((cur) =>
      cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value],
    );

  // Load the filter vocabularies once.
  useEffect(() => {
    let live = true;
    Promise.all([fetchRegions(), fetchServices()])
      .then(([rs, ss]) => {
        if (!live) return;
        setRegions(rs);
        setServices(ss);
      })
      .catch(() => live && setStatus("error"));
    return () => {
      live = false;
    };
  }, []);

  // Load providers on mount and whenever a filter changes (the initial run with
  // empty filters is the unfiltered directory).
  useEffect(() => {
    let live = true;
    setStatus("loading");
    fetchProviders(service, region)
      .then((ps) => {
        if (!live) return;
        // One transition around BOTH state changes: the cards and the status swap
        // together, so the old list is snapshotted as a list rather than mid-swap.
        commitWithTransition(() => {
          setProviders(ps);
          setStatus("ready");
        });
      })
      .catch(() => live && setStatus("error"));
    return () => {
      live = false;
    };
    // Keyed on the arrays themselves: they are state, so their identity changes only when a
    // toggle builds a new one — exactly when the filter changed. (This used to key on
    // `.join(",")`, which no linter could check and which rested on a mistaken premise.)
  }, [service, region]);

  const filterActive = service.length > 0 || region.length > 0;
  // Both axes narrow to what actually returns results, for the same reason: an option that
  // matches nobody is a dead end wearing a control's clothes (John, 2026-08-10). Services
  // are author-created so they are usually populated, but a service nobody offers is just
  // as dead as an unserved state.
  const serviceOptions = services
    .filter((x) => x.provider_count > 0)
    .map((x) => ({ value: x.slug, label: x.name }));
  // ONLY the regions somebody actually serves. The endpoint returns every seeded region
  // (the author form needs all of them to assign a new one), so the public filter is where
  // the narrowing belongs — a directory in three states must not offer fifty-one, forty-
  // eight of which return nothing. An empty option is a dead end wearing a control's
  // clothes (John, 2026-08-10).
  const regionOptions = regions
    .filter((r) => r.provider_count > 0)
    .map((r) => ({ value: r.code, label: r.name }));
  // What the sticky header echoes — a read of the SAME selection state the filter row
  // itself owns, not a second source of truth (John, 2026-08-15).
  const selectedServiceChips = serviceOptions.filter((o) => service.includes(o.value));
  const selectedRegionChips = regionOptions.filter((o) => region.includes(o.value));

  // "Currently showing" (John, 2026-08-15) — the same `providers` the grid renders, so
  // there is no second count to drift out of sync with it. Withheld before the first
  // successful load so the badge cannot flash "0" while the initial fetch is in flight.
  const countBadge =
    status === "ready" ? <CountBadge count={providers.length} /> : null;

  return (
    <section className={styles.directory} aria-label="Provider directory">
      {titleHost && countBadge ? createPortal(countBadge, titleHost) : null}
      {/* The sticky secondary header (John, 2026-08-15) — invisible and inert at rest
          (opacity/pointer-events both driven by --providers-sticky-p, written in
          useStickyHeaderProgress above), fading in once the filter row scrolls out from
          under the hero's own docked band. aria-hidden: everything in it is a read-only
          echo of state the filter row below already exposes to assistive tech — a
          screen reader does not need "Providers, Trauma EMDR, Florida" announced twice. */}
      <div ref={stickyHeaderRef} className={styles.stickyHeader} aria-hidden="true">
        <div className={styles.stickyHeaderInner}>
          <span className={styles.stickyHeaderTitle}>Providers</span>
          {countBadge}
          {/* "All Services"/"All Locations" when nothing is picked (John, 2026-08-15) — the
              echo must state the FULL current filter, not just the non-default half of it.
              Gated on the same options.length >= 2 the row itself uses: an axis with no real
              choice never shows a filter row below, so it gets no chip up here either. */}
          {selectedServiceChips.length > 0 ? (
            selectedServiceChips.map((o) => (
              <span key={`sticky-svc-${o.value}`} className={styles.stickyChip}>
                {o.label}
              </span>
            ))
          ) : serviceOptions.length >= 2 ? (
            <span className={styles.stickyChip}>Everyone</span>
          ) : null}
          {selectedRegionChips.length > 0 ? (
            selectedRegionChips.map((o) => (
              <span key={`sticky-rgn-${o.value}`} className={styles.stickyChip}>
                {o.label}
              </span>
            ))
          ) : regionOptions.length >= 2 ? (
            <span className={styles.stickyChip}>All Locations</span>
          ) : null}
        </div>
      </div>
      {/* TWO ROWS, one per axis, never merged. Merging them would make a service and a
          location look like alternatives in one list when they are independent narrowings
          that AND together.

          There is no "Clear Filters" (removed 2026-08-10): each row carries its own
          "All …" at the end, so clearing is where setting is, and a separate control that
          appears and disappears as a filter is applied was one more moving part on a bar
          whose whole job is to stay still (PQ-12). */}
      <div ref={filtersRef} className={styles.filters} role="search" data-pending={firstLoad || undefined}>
        <OptionRow
          label="Filter by service"
          allLabel="Everyone" // BACKLOG-0563 (PE1): a directory of people, so the way back is "Everyone"
          options={serviceOptions}
          selected={service}
          onToggle={toggle(setService)}
          onClear={() => setService([])}
        />
        <OptionRow
          label="Filter by location"
          allLabel="All Locations"
          options={regionOptions}
          selected={region}
          onToggle={toggle(setRegion)}
          onClear={() => setRegion([])}
        />
      </div>

      <Results
        status={status}
        providers={providers}
        filterActive={filterActive}
        onReveal={setActiveProvider}
      />
      <ProviderDetailPanel provider={activeProvider} onClose={() => setActiveProvider(null)} />
    </section>
  );
}

function Results({
  status,
  providers,
  filterActive,
  onReveal,
}: {
  status: Status;
  providers: ProviderRead[];
  filterActive: boolean;
  onReveal: (provider: ProviderRead) => void;
}) {
  // The loading slot (the directory's own shape, PQ-33, BACKLOG-0550) is for the FIRST load only.
  // On a refilter the previous cards stay on screen until the new set arrives, which is both better
  // (no flash for a local query) and load-bearing for the transition: the View Transition snapshots
  // the old DOM, so a placeholder first would leave nothing to morph FROM.
  if (status === "loading" && providers.length === 0) {
    return <ProviderSkeleton />;
  }
  if (status === "error") {
    return (
      <p className={styles.state} role="alert">
        The directory could not be loaded. Please try again.
      </p>
    );
  }
  if (providers.length === 0) {
    // empty (no filter) vs no-match (filter active) — deliberately distinct copy.
    return filterActive ? (
      // No "clear" affordance here on purpose: both rows are still on screen directly
      // above, each with its own "All …" already enabled, so the way back is where the
      // way in was. Repeating it would be a third place to reset from.
      <p className={styles.state}>No providers match those filters.</p>
    ) : (
      <p className={styles.state}>No providers have been added to this directory yet.</p>
    );
  }
  return (
    <ul className={styles.list}>
      {providers.map((p) => (
        // The name must be UNIQUE per element and stable across the swap — that pairing is
        // what lets the browser recognise a card as the same card and move it rather than
        // cross-fade it. Slug, not id: it reads in devtools.
        <li key={p.id} style={{ viewTransitionName: transitionName(p.slug) }}>
          <ProviderCard provider={p} onReveal={onReveal} />
        </li>
      ))}
    </ul>
  );
}

/** Initials for the no-portrait fallback — at most two, honorifics dropped. */
function initialsOf(name: string): string {
  return name
    .replace(/^(Dr|Mr|Ms|Mrs)\.?\s+/i, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? "")
    .join("")
    .toUpperCase();
}

// "Book with Donna", not "Book with Donna Onjala MT-BC" (John, 2026-08-15) — a call to
// action names the person, not the whole business card. Same title-stripping regex
// `initialsOf` already uses, so "Dr. Angela Fisher" reads as "Angela", not "Dr.".
function firstNameOf(name: string): string {
  return name.replace(/^(Dr|Mr|Ms|Mrs)\.?\s+/i, "").split(/\s+/)[0] ?? name;
}

/**
 * An href we are willing to put a user on.
 *
 * `contact_website` is a free string with NO scheme validation in the backend, so an
 * author who types "example.com" would otherwise produce a RELATIVE link that navigates
 * inside the site and 404s. Bare hosts get https://; anything already carrying a scheme
 * is left alone, except javascript:/data:, which are refused outright rather than
 * rendered as a link (an author-supplied URL is untrusted input, BP-6).
 */
function safeHref(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null; // some other scheme — refuse
  return `https://${url}`;
}

function ProviderCard({
  provider,
  onReveal,
}: {
  provider: ProviderRead;
  onReveal: (provider: ProviderRead) => void;
}) {
  const { contact } = provider;
  const booking = contact.website ? safeHref(contact.website) : null;

  // "If not truncated, don't show the link" (John, 2026-08-15) — `-webkit-line-clamp`
  // gives no CSS-visible signal of whether it actually cut anything, so this is the
  // standard scrollHeight-vs-clientHeight measurement. A ResizeObserver, not a mount-only
  // effect: the excerpt is `display:none` in the vertical regimes (both heights read 0
  // there, correctly resolving to "not truncated") and its wrapping width changes at every
  // regime boundary, so whether IT clamps can flip on any resize, not just first paint.
  const excerptRef = useRef<HTMLParagraphElement | null>(null);
  const [excerptTruncated, setExcerptTruncated] = useState(false);
  useEffect(() => {
    const el = excerptRef.current;
    if (!el) return;
    const measure = () => setExcerptTruncated(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [provider.description]);

  return (
    <article className={styles.card}>
      {/* The portrait imagery is DECORATIVE: img alt="" and the initials fallback is
          aria-hidden directly, because the provider's name is right beside it and a screen
          reader should hear that name once, not twice (the house pattern — BlogIndex
          PostCard, pillar-slot). NOT a wrapper-level aria-hidden any more (Nathan,
          2026-08-19) — the "i" trigger now lives in this same box (moved off the name,
          onto the photo's own corner), and hiding the wrapper would have taken the button
          out of the accessibility tree and off the keyboard-focus order with it. Only the
          two genuinely decorative children are hidden; the button is a normal sibling.

          No portrait is a real state, not an accident: 7 of BIH's 18 have none. It gets
          a typographic initial rather than a blank box or a stretched thumbnail —
          honest about the gap and still recognisably a card (PQ-5). */}
      <div className={styles.portrait}>
        {provider.image ? (
          // croppedSrc, not a hand-built `?w=`: core's CROP_ASPECT is already "4x5", the exact
          // portrait this card is designed around, and the backend serves a crop ONLY for an
          // allowlisted (aspect, width) pair — any other combination returns 200 with an UNCROPPED
          // image, silently, which no unit test can see. Using the helper also means a non-portrait
          // upload still fills the frame correctly instead of breaking the row.
          <img
            src={croppedSrc(provider.image.id, CROP_WIDTHS[0])}
            srcSet={CROP_WIDTHS.map((w) => `${croppedSrc(provider.image!.id, w)} ${w}w`).join(", ")}
            sizes={`${MQ_WIDE} 200px, ${MQ_DESKTOP_UP} 208px, 240px`}
            alt=""
            loading="lazy"
            decoding="async"
          />
        ) : (
          <span className={styles.portraitEmpty} aria-hidden="true">
            {initialsOf(provider.name)}
          </span>
        )}
        {/* Vertical regimes only (Nathan, 2026-08-19 — moved off the name, onto the photo's
            own corner, matching the carousel card's MOD-11 treatment the same day). CSS still
            hides this in the horizontal regimes the same way `.revealMore` below is hidden in
            the vertical ones; the two remain mutually exclusive by regime, never both visible
            at once — only WHERE it sits within the visible regimes changed, not WHEN. */}
        {provider.description ? (
          <button
            type="button"
            className={styles.revealMeet}
            onClick={() => onReveal(provider)}
            aria-label={`View full profile for ${provider.name}`}
          >
            <span aria-hidden="true">i</span>
          </button>
        ) : null}
      </div>
      {/* min-width:0 lives on .body in the stylesheet — without it this flex child
          refuses to shrink and the excerpt's line-clamp silently never fires. */}
      <div className={styles.body}>
        <Stack gap="narrow">
          <h2 className={styles.name}>{provider.name}</h2>
          {provider.description ? (
            <p ref={excerptRef} className={styles.excerpt}>
              {provider.description}
              {/* NESTED, not a sibling (John, 2026-08-15, third pass — a concrete example
                  of the exact effect: "More" trailing the clamped text's own last line, not
                  a row of its own). This only works because it is CONDITIONAL: the
                  truncation measurement above runs on the text alone, and the button is
                  added on the re-render that follows, so it never feeds back into its own
                  measurement. Line-clamp treats a short trailing inline element as part of
                  the last visible line rather than a thing to cut — the opposite of the
                  earlier "arrow that must always render" case this file's `.book` comment
                  still warns about below: that affordance had to survive UNCONDITIONALLY,
                  which a clamp cannot promise; this one only exists because the clamp fired
                  at all, so being subject to the same box is the point, not the risk. */}
              {excerptTruncated ? (
                <button
                  type="button"
                  className={styles.revealMore}
                  onClick={() => onReveal(provider)}
                  aria-label={`View full profile for ${provider.name}`}
                >
                  more
                </button>
              ) : null}
            </p>
          ) : null}
          {/* Wrapped because `Cluster` takes no className — it is a gap-only primitive.
              The wrapper is what the stylesheet aligns, so the badge row can centre with
              the name in the vertical regimes without reaching into a hashed class. */}
          {/* Services THEN locations, in the same row and the same treatment — the same
              order the two filter rows are in above, so a facet on a card and the control
              that selects it read as the same thing in the same sequence.

              `styles.facet`, NOT the `Badge` primitive these used to be (BACKLOG-0075).
              Badge is a STOPLIGHT: green/amber/red carry status meaning, and a service is
              not a status — `status="neutral"` was the card asking a status primitive to
              please not mean anything. It is also CORE, so giving these the body face
              through it would have restyled page status, user roles and the Alterations
              ledger's scope column at the same time. The facet is module-local for exactly
              that reason. */}
          {provider.services.length > 0 || provider.regions.length > 0 ? (
            <div className={styles.tags}>
              <Cluster gap="narrow">
                {provider.services.map((s) => (
                  <span key={`svc-${s.slug}`} className={styles.facet}>
                    {s.name}
                  </span>
                ))}
                {provider.regions.map((r) => (
                  <span key={`rgn-${r.code}`} className={styles.facet}>
                    {r.name}
                  </span>
                ))}
              </Cluster>
            </div>
          ) : null}
        </Stack>
        {/* OUTSIDE the Stack above and outside .excerpt on purpose. A line-clamp
            truncates its own content, so an affordance placed inside one disappears the
            moment the text runs long — the bug that ate the album card's arrow
            (John, 2026-07-27). It needs its own row, not a corner of the clamped box. */}
        {booking ? (
          <p className={styles.book}>
            <a
              href={booking}
              rel="nofollow noopener"
              target="_blank"
              // Full name in the accessible name (a screen reader hears the whole card's
              // subject), first name only in the visible label. "Book with Donna" is a
              // literal prefix of this aria-label, so Label-in-Name (WCAG 2.5.3) still
              // holds for voice-control users referring to the link by what they see.
              aria-label={`Book with ${provider.name} (opens in a new tab)`}
            >
              Book with {firstNameOf(provider.name)}
            </a>
          </p>
        ) : null}
      </div>
    </article>
  );
}

// The reveal target's BODY (John, 2026-08-15) — the SAME card content, untruncated. Facets,
// description, book, reflowed for one column rather than re-composed. The image floats left
// and the facet chips float right of it (rather than the card's own stacked/side-by-side
// layouts) because a ~484px drawer is its own regime, not a fifth breakpoint of the grid
// outside it. The name is NOT repeated in the body (John, second pass) — the dialog's own
// header title already states it.
//
// EXPORTED (MOD-11, 2026-08-18): this is the SAME body a Providers-bound feed card's "i"
// opens, site-wide — not this directory page's own reveal only. `ProviderFeedPanel`
// (`provider-feed-panel-enhance.tsx`) fetches its own `ProviderRead` by slug and renders this
// exact component so the two entry points can never drift into two different bios/facet
// orders/CTA wordings for what is, underneath, the same provider profile.
// THE LINK DECISION, ported (John, 2026-08-19; revised 2026-08-20 — mirrors `feeds.py`'s
// comment of the same name, byte-for-byte the same rule): a feed scoped to a service hands
// out that service's OWN booking link, never the provider's general profile — a scope
// match is the point, without it a service-scoped panel could recommend the wrong
// appointment. `scope` is the raw binding string (`"service:{slug}"` / `"region:{code}"`)
// `_parse_scope` (backend) also consumes; only the `service:` facet is ever relevant here.
//
// SCOPE MISMATCH — falls to the provider's own Initial Consultation link if that IS their
// featured service, before falling all the way to the profile page (John, 2026-08-20: "I
// gave you a wrong decision yesterday" — a scope mismatch used to go straight to the bare
// profile link). "Come talk to us first" is never the wrong appointment the way a
// mismatched specialty booking would be, so it's a strictly better landing than the
// profile page whenever it's available. A region scope, no scope, or a mismatched featured
// service that ISN'T Initial Consultation all still fall through to the profile link.
function featuredBookingUrl(provider: ProviderRead, scope: string | null): string | null {
  if (!scope || !provider.featured_service) return null;
  const [facet, value] = scope.split(":", 2);
  if (facet !== "service" || !value) return null;
  if (provider.featured_service.service_slug === value) return provider.featured_service.url;
  return provider.featured_service.service_slug === "initial-consult"
    ? provider.featured_service.url
    : null;
}

export function ProviderDetailBody({
  provider,
  scope = null,
}: {
  provider: ProviderRead;
  /** The feed binding scope this panel was opened from (`ProviderFeedPanel`'s own `open()`
   *  argument) — `null`/omitted for the directory page's own unscoped reveal
   *  (`ProviderDetailPanel`, below), which has never had a scope and keeps its existing
   *  always-profile-link behaviour unchanged. */
  scope?: string | null;
}) {
  const featuredUrl = featuredBookingUrl(provider, scope);
  const booking = safeHref(featuredUrl ?? provider.contact.website ?? "");
  return (
    <>
      {/* Sticky (John, 2026-08-15: "keep image-name block pinned at top of panel as
          user scrolls") — `top: 0` against the SidePanel body's own scroll container,
          not the viewport. The clearfix is load-bearing: a container holding only
          floated children collapses to zero height, and a zero-height sticky element
          has nothing to pin in view even though it technically "sticks".
          NO name here (John, 2026-08-15, second pass: "remove repeated provider name")
          — the dialog's own header title already carries it; chips float right of the
          image instead, so the head block does one job (image + what they do), not two
          repeats of who they are. */}
      <div className={styles.detailHead}>
        <div className={styles.detailPortrait} aria-hidden="true">
          {provider.image ? (
            <img
              src={croppedSrc(provider.image.id, CROP_WIDTHS[0])}
              srcSet={CROP_WIDTHS.map(
                (w) => `${croppedSrc(provider.image!.id, w)} ${w}w`,
              ).join(", ")}
              sizes="140px"
              alt=""
              loading="lazy"
              decoding="async"
            />
          ) : (
            <span className={styles.portraitEmpty}>{initialsOf(provider.name)}</span>
          )}
        </div>
        {provider.services.length > 0 || provider.regions.length > 0 ? (
          <div className={styles.detailFacets}>
            <Cluster gap="narrow">
              {/* By length, LONGEST first, not the alphabetical order the API returns
                  them in (John, 2026-08-15) — this column is ~320px, narrow enough that
                  only the two or three SHORTEST chips can ever share a row; every wider
                  one is inevitably alone on its own line regardless of order. Longest-
                  first spends the wide chips early and saves the short ones for the
                  end, so the row that runs out LAST is the one most likely to hold two
                  chips rather than strand one — shortest-first tried the opposite and
                  measurably made it worse (found live: 4 lonely rows instead of 1). A
                  packing HEURISTIC, not a guarantee for every chip count, but the best
                  one available without measuring real rendered widths. */}
              {[
                ...provider.services.map((s) => ({ key: `svc-${s.slug}`, name: s.name })),
                ...provider.regions.map((r) => ({ key: `rgn-${r.code}`, name: r.name })),
              ]
                .sort((a, b) => b.name.length - a.name.length)
                .map((f) => (
                  <span key={f.key} className={styles.facet}>
                    {f.name}
                  </span>
                ))}
            </Cluster>
          </div>
        ) : null}
      </div>
      {provider.description ? (
        <p className={styles.detailDescription}>{provider.description}</p>
      ) : null}
      {booking ? (
        // `detailBook` (Nathan, 2026-08-19), ALONGSIDE `.book` not instead of it — `.book`
        // still carries the shared display-face/weight/color voice, but its own text-align
        // is set per grid-card responsive regime (ProviderSearch.module.scss's four `@media`
        // blocks) and this panel is not that grid, so a `.book`-only class would inherit
        // whichever regime's centring happened to be active at the page's current width —
        // exactly the bug John caught live. `.detailBook` overrides size/alignment/spacing
        // with a class no regime query touches.
        <p className={`${styles.book} ${styles.detailBook}`}>
          <a
            href={booking}
            rel="nofollow noopener"
            target="_blank"
            aria-label={`Book with ${provider.name} (opens in a new tab)`}
          >
            Book with {firstNameOf(provider.name)}
          </a>
        </p>
      ) : null}
    </>
  );
}

function ProviderDetailPanel({
  provider,
  onClose,
}: {
  provider: ProviderRead | null;
  onClose: () => void;
}) {
  return (
    <SidePanel
      open={provider !== null}
      onClose={onClose}
      title={provider?.name ?? ""}
      // 10% wider than the 440px default (John, 2026-08-15) — this panel's floated
      // image+chips head wanted more room than the form drawers this primitive was
      // originally sized against.
      panelWidthPx={484}
    >
      {provider ? <ProviderDetailBody provider={provider} /> : null}
    </SidePanel>
  );
}
