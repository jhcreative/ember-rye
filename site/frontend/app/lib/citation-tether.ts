// Client-side citation tether (BLOCKS-10 / Jony's "live tether").
//
// PROGRESSIVE ENHANCEMENT: inline citation markers (`<sup class="tlr-cite-ref">[n]</sup>`)
// and their sources (`<li class="tlr-cite-item" id="cite-{cid}">`) are fully server-rendered
// and work with NO JS — the marker's `<a href="#cite-{cid}">` jumps to the source, and the
// source's `↩` jumps back. This module adds the *live tether*: hovering/focusing a marker
// softly highlights its source in place (and every sibling marker for the same source), and
// hovering/focusing a source highlights its markers — so the reader sees the relationship
// WITHOUT leaving their place. It only decorates; it never changes the jump behavior.
//
// Loaded lazily from PageView (mirroring the gallery/disclosure enhancers) only when the page
// actually contains a `tlr-cite-ref`, so it adds zero weight to citation-less pages (BP-3).
//
// `enhanceCitationTether(root)` returns a cleanup that removes every listener and class it
// added, so PageView can re-run it per client navigation without leaking.

const LINKED = "tlr-cite-linked";
const HREF_PREFIX = "#cite-";

// A cid → its source <li> (may be null if the source list isn't on the page) + every inline
// marker <sup> that references it. One group is highlighted together (the tether).
interface CiteGroup {
  item: HTMLElement | null;
  refs: HTMLElement[];
}

// Escape a cid for use in a `#id` selector. `CSS.escape` is the standard; fall back to a
// conservative manual escape when it's unavailable (older engines / non-DOM test shims).
function escapeId(cid: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(cid);
  return cid.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

export function enhanceCitationTether(root: ParentNode = document): () => void {
  const refAnchors = Array.from(
    root.querySelectorAll<HTMLAnchorElement>(`.tlr-cite-ref a[href^="${HREF_PREFIX}"]`),
  );
  if (refAnchors.length === 0) return () => {};

  const cleanups: Array<() => void> = [];
  const byCid = new Map<string, CiteGroup>();

  // Group the markers by cid, resolving each cid's source <li> once.
  for (const a of refAnchors) {
    const href = a.getAttribute("href") ?? "";
    if (!href.startsWith(HREF_PREFIX)) continue;
    const cid = href.slice(HREF_PREFIX.length);
    if (!cid) continue;
    // The <sup> is the element we highlight (its <a> is the child that carries the href).
    const sup = (a.closest(".tlr-cite-ref") as HTMLElement | null) ?? a;
    let group = byCid.get(cid);
    if (!group) {
      group = { item: root.querySelector<HTMLElement>(`#cite-${escapeId(cid)}`), refs: [] };
      byCid.set(cid, group);
    }
    group.refs.push(sup);
  }

  const setLinked = (cid: string, on: boolean) => {
    const group = byCid.get(cid);
    if (!group) return;
    group.item?.classList.toggle(LINKED, on);
    for (const r of group.refs) r.classList.toggle(LINKED, on);
  };

  // Bind mouse + keyboard (focus) enter/leave on a host element to toggle its cid's tether.
  // `focusin`/`focusout` bubble, so binding on the <sup>/<li> catches focus on the inner <a>.
  const bind = (host: HTMLElement, cid: string) => {
    const on = () => setLinked(cid, true);
    const off = () => setLinked(cid, false);
    host.addEventListener("mouseenter", on);
    host.addEventListener("mouseleave", off);
    host.addEventListener("focusin", on);
    host.addEventListener("focusout", off);
    cleanups.push(() => {
      host.removeEventListener("mouseenter", on);
      host.removeEventListener("mouseleave", off);
      host.removeEventListener("focusin", on);
      host.removeEventListener("focusout", off);
    });
  };

  for (const [cid, group] of byCid) {
    for (const sup of group.refs) bind(sup, cid);
    if (group.item) bind(group.item, cid); // symmetric: hovering the source highlights its refs
  }

  return () => {
    for (const fn of cleanups) fn();
    // Safety: clear any class we may have left applied mid-hover.
    for (const group of byCid.values()) {
      group.item?.classList.remove(LINKED);
      for (const r of group.refs) r.classList.remove(LINKED);
    }
  };
}
