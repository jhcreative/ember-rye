// The breakpoints, for code that has to say them in TypeScript (BACKLOG-0056).
//
// The source of truth is SCSS — `styles/tokens/_layout.scss`, read by the mixins in
// `styles/mixins/_breakpoints.scss`, whose header explains the TWO systems and which one a
// surface should use. TypeScript needs the same numbers wherever it writes a media query a
// browser evaluates without CSS: `matchMedia`, a `<link media>` preload, an `<img sizes>`.
// Those strings used to carry the numbers by hand; now they interpolate these, and
// `breakpoint-literals.test.ts` fails if a number here and its token ever disagree, or if a
// media string anywhere writes a width as a literal again.
//
// Unitless px, so arithmetic at a call site stays arithmetic: `${BREAKPOINT_DESKTOP - 1}px`.

// ── System 1: CHROME — the window's questions (nav, editor chrome, card grids) ──────────
/** Touch-sized screen: `max-width` this is mobile. `$tlr-breakpoint-mobile`. */
export const BREAKPOINT_MOBILE = 640;
/** Room to set things side by side: `min-width` this is desktop. `$tlr-breakpoint-desktop`. */
export const BREAKPOINT_DESKTOP = 1024;
/** Room to do that twice, nested. `$tlr-breakpoint-wide`. */
export const BREAKPOINT_WIDE = 1600;

// ── System 2: COMPOSITION — how a page's content sets around a float or a hero ──────────
/** The phone/tablet line: phone is below it. `$tlr-compose-phone`. */
export const COMPOSE_PHONE = 600;
/** The tablet/desktop line: tablet runs up to and including it. `$tlr-compose-tablet`. */
export const COMPOSE_TABLET = 900;

// The queries the mixins emit, for TS call sites that ask the same question.
/** `@include tlr-mobile` */
export const MQ_MOBILE = `(max-width: ${BREAKPOINT_MOBILE}px)`;
/** `@include tlr-below-desktop` */
export const MQ_BELOW_DESKTOP = `(max-width: ${BREAKPOINT_DESKTOP - 1}px)`;
/** `@media (min-width: $tlr-breakpoint-desktop)` */
export const MQ_DESKTOP_UP = `(min-width: ${BREAKPOINT_DESKTOP}px)`;
/** `@include tlr-wide` */
export const MQ_WIDE = `(min-width: ${BREAKPOINT_WIDE}px)`;
/** `@include tlr-compose-phone` */
export const MQ_COMPOSE_PHONE = `(max-width: ${COMPOSE_PHONE - 1}px)`;
/** `@include tlr-compose-below-desktop` */
export const MQ_COMPOSE_BELOW_DESKTOP = `(max-width: ${COMPOSE_TABLET}px)`;
