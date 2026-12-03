import { createElement } from "react";

// The video facade holds a YouTube POSTER from i.ytimg.com at rest (ADR-0035 — no third-party
// iframe until click). The poster is still a cross-origin image, and its DNS + TLS handshake
// happens only when the parser reaches the markup: Lighthouse measured 300 ms of dead time
// waiting for that connection.
//
// Conditional on the page actually carrying a video, so a page without one does not open a
// speculative connection to a third party it never uses — a preconnect on every page would trade
// one page's 300 ms for a pointless handshake (and a DNS leak to Google) on all the others. React
// 19 hoists <link> into <head> from wherever it renders. Keyed on the poster HOST, not on "a video
// is here" (BACKLOG-0393): a covered film and a 9:16 gallery frame show no YouTube poster at all,
// so they open no connection to Google either.
//
// NO `crossorigin` (0393 cold review L-4). The poster is a no-cors <img>, which fetches over the
// credentialed connection pool; a `crossorigin="anonymous"` preconnect warms the OTHER pool (the
// Fetch spec keys connections by credentials mode), so the poster never used the socket it paid
// for. `crossorigin` is for CORS fetches (fonts, `fetch()`), which this host never serves us.
const POSTER_ORIGIN = "https://i.ytimg.com";

export function PosterPreconnect({ html }: { html: string }) {
  return html.includes(`${POSTER_ORIGIN}/`) ? createElement("link", { rel: "preconnect", href: POSTER_ORIGIN }) : null;
}
