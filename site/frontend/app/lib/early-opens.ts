/**
 * A panel trigger tapped before its panel exists is not lost (BACKLOG-0248).
 *
 * THE DEAD WINDOW. A feed-panel trigger is server-rendered as a plain
 * `<button data-tlr-opens="…">`, and the `<dialog>` it opens is created on the client by
 * `side-panel-enhance`, once its chunk loads. Between first paint and that moment the button
 * is visible and does nothing, and the click is simply gone. On a slow phone that window is
 * long enough to tap into (0248 AC-1 measures it). The suite's feed-panel AC-2 kept hitting
 * it, which is how it was found.
 *
 * WHY NOT A NATIVE PATH. Invoker commands (`commandfor` + `show-modal`) need the `<dialog>` in
 * the server HTML, and it is not there: the panel is built on the client over the authored
 * content (see side-panel-enhance's header). So the click is QUEUED instead: this
 * inline script, parser-blocking in <head> like `NAV_DIRECTION_INLINE`, records which panel
 * was asked for on the root element, and the enhancer opens it the moment it mounts. With
 * JavaScript off nothing changes: the authored content is inline on the page, as before.
 *
 * Once the enhancer has mounted it sets `data-tlr-mounted` and this listener stands aside,
 * so a click is never handled twice.
 */
export const PENDING_OPEN_ATTR = "data-tlr-pending-open";
export const MOUNTED_ATTR = "data-tlr-mounted";

/** BACKLOG-0517: the root's "this page runs script" stamp, set by the head's first inline script
 *  so CSS knows before first paint. The cart's buy controls lay out invisible under it rather
 *  than reserving a guessed height; without it (JavaScript off) they stay `display: none`. */
export const SCRIPTING_ATTR = "data-tlr-js";

// Root imports this module, so re-exporting from lib/page-script makes that module evaluate at
// hydration, before any client navigation: the moment it reads the document's own nonce (Orly L1).
export { documentNonce } from "./page-script";

export const SCRIPTING_INLINE = 'document.documentElement.setAttribute("' + SCRIPTING_ATTR + '","");';

export const EARLY_OPENS_INLINE =
  'document.addEventListener("click",function(e){' +
  "var r=document.documentElement;if(r.hasAttribute(\"" + MOUNTED_ATTR + "\"))return;" +
  "var t=e.target&&e.target.closest&&e.target.closest(\"[data-tlr-opens]\");if(!t)return;" +
  "r.setAttribute(\"" + PENDING_OPEN_ATTR + "\",t.getAttribute(\"data-tlr-opens\")||\"\")},true);";

/** The panel id a visitor asked for before the panels existed, or null. Reading clears it. */
export function takePendingOpen(root: Pick<Document, "documentElement">): string | null {
  const el = root.documentElement;
  const id = el.getAttribute(PENDING_OPEN_ATTR);
  el.removeAttribute(PENDING_OPEN_ATTR);
  return id;
}
