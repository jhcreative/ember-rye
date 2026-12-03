import { useEffect } from "react";
import {
  isRouteErrorResponse,
  Link,
  Links,
  Meta,
  NavLink,
  Outlet,
  redirect,
  Scripts,
  ScrollRestoration,
  useLoaderData,
  useLocation,
  useMatches,
  useRouteLoaderData,
} from "react-router";

// Deep paths, NOT the `primitives` barrel (BACKLOG-0129). The barrel re-exports 57
// components; with no `sideEffects` field and a `.scss` import inside each one, nothing
// could be tree-shaken, so `manualChunks` swept every workbench-only primitive
// (ImagePicker, Table, Select, DragHandle, …) into the chunk every public visitor
// downloads. Import what the document shell actually renders.
import { SignOutForm } from "./components/SignOutForm";
import { CookieConsent } from "./components/primitives/CookieConsent";
import { CookieConsentLink } from "./components/primitives/CookieConsentLink";
import { Pointer } from "./components/primitives/Pointer";
import { SiteNameLockup } from "./components/primitives/SiteNameLockup";
import { TailorMark } from "./components/primitives/TailorMark";
import { ToastProvider } from "./components/primitives/Toast";
import { PageviewBeacon } from "./components/PageviewBeacon";
import { SiteNav } from "./components/SiteNav";
import { displayTailorVersion } from "./lib/tailor-version";
import { faviconLinks } from "./lib/favicon-links";
import { CRITICAL_FONTS, WORKBENCH_FONTS } from "./lib/critical-fonts.generated";
import { markSrc } from "./lib/icon-mark";
import { joinWordmark, titleTail } from "./lib/site-name";
import { chromeStyle } from "./lib/chrome-style";

import type { Route } from "./+types/root";
import type { loader as editorSlugLoader } from "./routes/workbench.$slug";
import "./app.scss";
import { isGatedPath } from "./lib/auth";
import { MAIN_ID, SkipLink } from "./components/primitives/SkipLink";
import { NAV_DIRECTION_INLINE } from "./lib/nav-direction";
import { EARLY_OPENS_INLINE, SCRIPTING_INLINE } from "./lib/early-opens";
import { useAuthoredCodeBarrier, useNavDirection } from "./lib/root-hooks";
import { useSuppressBenignViewTransitionRejections } from "./lib/view-transition-rejections";
import { buildMenuTree, buildFooterMenu, type MenuPage } from "./lib/menu";
import { SOCIAL_ICONS } from "./components/icons/social";
import { finePrintOf } from "./lib/footer-fine-print";
import { alterationsMayRender } from "./lib/alterations";
import { documentHasHero, documentPageSlug } from "./lib/hero-mode";
import { documentHydrates } from "./lib/hydration";
import {
  PAGE_FIELDS,
  SITE_LAYER_FIELDS,
  resolveInDocument,
  withholdInDocument,
} from "./lib/in-document";
import { moduleRegistry } from "./modules/index";
import { enhanceChrome } from "./lib/public-enhance";
import { buildSiteIife } from "./lib/scope-client";
import { guardInlineScript, guardInlineStyle } from "./lib/inline-guard";
import { parseEnv } from "./lib/env.server";
import { loadSiteChrome } from "./lib/site-chrome.server";
import { brandTheme, TAILOR_BRAND_DEFAULTS, type BrandPalette } from "./lib/contrast";
import { serializeJsonLd } from "./lib/jsonld/serialize";
import { formatAddress, orgJsonLd } from "./lib/jsonld/organization";
import { websiteJsonLd } from "./lib/jsonld/site-nodes";
import { siteShareImageOf } from "./lib/social-meta";
import { SessionTimeout } from "./components/SessionTimeout";

// The React variant's design-system fonts (the display face, the body face, Roboto
// Condensed) are SELF-HOSTED: the @font-face rules live in app/styles/_fonts.scss
// (compiled into our CSS) and the woff2 are served same-origin from /public/fonts.
// No external font request — see that file to add a subset/weight.

// Root loader = the SvelteKit +layout.server.ts analog. Runs server-side every
// navigation: enforces the auth gate (C-7), loads the header menu, and returns
// the env-derived head/footer values (the values svelte bakes into app.html via
// scaffold placeholders — here they flow from .env, so no scaffold placeholders
// land in any .tsx and the template stays buildable standalone).
export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  if (isGatedPath(url.pathname) && !context.authed) {
    // redirect() throws — control does not return; the 302 is sent before any
    // gated HTML. Backend require_admin remains the real authority (C-7).
    const next = encodeURIComponent(url.pathname + url.search);
    throw redirect(`/login?next=${next}`, 302);
  }

  const env = parseEnv();
  // buildMenuTree: top-level non-home pillars, each carrying its children, in
  // deterministic order. The nav renders children as a hover/focus dropdown on
  // desktop and an expanded outline on mobile (UPM-03 / refines C-4).
  // One /api/pages fetch feeds both menus: buildMenuTree = top-level HEADER
  // pillars (each with children, deterministic order); buildFooterMenu = the flat
  // footer set (nav_area === 'footer'). FOOTERNAV: footer/private pages are
  // excluded from the header by buildMenuTree's pillar predicate.
  //
  // BACKLOG-0108: all three chrome reads are made TOGETHER and each is bounded. They were
  // three sequential awaits, none of them bounded, which is why a backend that accepted the
  // connection and never answered hung every page render on the site indefinitely. See
  // `lib/site-chrome.server` for the bound and for why the three run in parallel.
  const { pages, contact, siteLayer } = await loadSiteChrome(context.apiUrl, {
    // ALT-02 — the site-wide authored layer, gated HERE as well as at the emission point.
    //
    // Gating in Layout alone was not enough, and only a real instance showed why: the root
    // loader's return value is serialised into the HTML of EVERY route for hydration, so the
    // authored CSS was riding to /login and /workbench as inert JSON even though no <style>
    // was ever emitted there. Not applied — but shipped, and ADR-0076 says the admin surface
    // must be INCAPABLE of receiving an alteration, not merely uninfluenced by one. Inert
    // data one careless change away from being applied is exactly the seam that ADR argues
    // widens.
    //
    // So the bytes never leave the server for an admin route. Both gates call the same
    // predicate, so there is still one definition of "public" (ADR-0076's one-place rule).
    withSiteLayer: alterationsMayRender(url.pathname),
  });
  const menu = buildMenuTree(pages);
  const footerMenu = buildFooterMenu(pages);
  // Published contact info for the footer + structured data (Site tab). Null when
  // unset/unreachable — the footer simply omits it (it's public chrome, not a gate).

  return {
    // BACKLOG-0205 — on a document request the layer rides in the <style>/<script> Layout
    // renders and NOT a second time in the hydration data; the client reads it back
    // (lib/in-document). A `.data` request (client navigation) still gets it whole.
    siteLayer: withholdInDocument(siteLayer, SITE_LAYER_FIELDS, context.documentRequest),
    // Site name = the COMBINED wordmark — the editable Site Title plus the subtitle, joined
    // once in `lib/site-name` — falling back to the scaffold PUBLIC_SITE_NAME when the title
    // is unset (John, 2026-06-29 — they are the same value). The <title> tail unless a title
    // suffix is set (0270); the Organization JSON-LD name, the footers and the feed titles.
    //
    // REVERSED 2026-08-07 (ADR-0069, BACKLOG-0033). This read `contact?.site_title` alone,
    // per the 2026-08-01 rule that the subtitle was a typographic second line and not part
    // of the name. On the first real client site — "Bloom" + "Integrated Health" — that made
    // the footer and every <title> name a company that does not exist. John: *"all
    // representations of the site name (ie, the footer) should reflect the combined
    // wordmark."* The column is the second HALF of the name, not a tagline.
    siteName: joinWordmark(
      contact?.site_title || env.PUBLIC_SITE_NAME,
      contact?.site_subtitle,
    ),
    // The two halves on their own, for the LOCKUP only. The header and hero set them as a
    // two-line graphic unit, so they need the parts and NOT the joined string — passing
    // `siteName` as the lockup's first line would print the subtitle twice. The line break
    // is presentation and never reaches `siteName`.
    siteTitle: contact?.site_title || env.PUBLIC_SITE_NAME,
    // No PUBLIC_SITE_* fallback here: a site has a name whether or not anyone set one, but a
    // subtitle exists only because an operator wrote it.
    siteSubtitle: contact?.site_subtitle || null,
    titleSuffix: contact?.title_suffix ?? null, // BACKLOG-0270: <title> only — see titleTail
    siteDomain: env.PUBLIC_SITE_DOMAIN ?? "",
    // BACKLOG-0206 — the last rung of every page's og:image fallback (hero → cover → this).
    siteShareImage: siteShareImageOf(contact),
    // Tailor version shown in the editor footer (long-term support), without the scaffold's
    // `-dirty` suffix — that stays on tailor.json and /api/health, where an operator reads it,
    // and never in front of a reader of the site (BACKLOG-0162, John 2026-09-16). Mock
    // fallback for instances scaffolded before stamping existed; the real value lands on
    // the next re-scaffold.
    tailorVersion: displayTailorVersion(env.PUBLIC_TAILOR_VERSION),
    // Nav seam motif — the per-instance theme knob (ADR-0032 §6), already coerced to a
    // known value by env.server.ts (default saddle-stitch). Drives SiteNav's data-nav-motif.
    navSeamMotif: env.PUBLIC_NAV_SEAM_MOTIF,
    currentYear: new Date().getFullYear(),
    authed: context.authed,
    cspNonce: context.cspNonce,
    // ADR-0093 — the public bootstrap script's URL (server.js reads the manifest once at boot;
    // in dev it is the source path the Vite middleware serves). Emitted by Layout on a
    // brochure document in place of <Scripts>.
    publicEnhanceUrl: context.publicEnhanceUrl,
    menu,
    footerMenu,
    contact,
  };
}

// The site's default <title>; leaf routes override it with their own meta (the deepest wins).
// The ONLY source of the title — the head carries no literal <title> — so no duplicate-title
// AEO defect (behavior-contract C-8). Its text is `titleTail`'s, as every page's tail is (0270).
export function meta({ data }: Route.MetaArgs) {
  return [{ title: titleTail(data) }];
}

export function Layout({ children }: { children: React.ReactNode }) {
  // useRouteLoaderData (not useLoaderData) because Layout also wraps the
  // ErrorBoundary, where the root loader data may be absent — hence fallbacks.
  // The CSP nonce flows onto the framework's own inline scripts.
  const data = useRouteLoaderData<typeof loader>("root");
  // Editor mode tints the whole document a neutral tool-gray (scoped to <body>);
  // the header is transparent so it inherits it. Public pages stay untouched.
  const { pathname } = useLocation();
  const editorMode =
    pathname === "/workbench" || pathname.startsWith("/workbench/");
  // ALT-02 / ADR-0076. NOT the same predicate as `editorMode`, which exists to tint the
  // editor chrome and covers /workbench only. This one also covers /login, and it is the one
  // that decides whether an alteration renders. Keeping them separate is deliberate: they
  // answer different questions and merging them would silently widen or narrow one of them
  // the next time the other needs to change.
  const publicRoute = alterationsMayRender(pathname);
  // ADR-0093 / PERF-04 — does this document load React on the client at all? A brochure page
  // does not: it ships no <Scripts>, so no context script, no module entry, no modulepreload
  // and no loader-data stream. Its interactivity is plain-DOM enhancement and it navigates as
  // a multi-page site. The predicate reads the requirement out of the document's own loader
  // data (lib/hydration.ts) — a tool route, a module page or a page placing a primitive
  // hydrates exactly as before.
  const matches = useMatches();
  // The leaf's body is read through `resolveInDocument` (BACKLOG-0205): on a hydrating
  // document its loader data carries the body only in the markup, and this predicate must
  // give the client the same answer it gave the server — or the client renders no <Scripts>
  // where the server did.
  const hydrates = documentHydrates(
    matches.map((m, i) =>
      i === matches.length - 1 ? { ...m, data: resolveInDocument(m.data, PAGE_FIELDS) } : m,
    ),
    moduleIslandMarkers,
  );
  // In hero mode the hero owns the header region (app.scss keys off html[data-hero-mode]).
  // Server-rendered from the same rule page-view uses to render the hero (lib/hero-mode.ts);
  // see HeroShell for why an effect could not do this.
  const heroMode = documentHasHero(matches);
  const siteLayer = resolveInDocument(
    data?.siteLayer ?? { css: "", js: "" },
    SITE_LAYER_FIELDS,
  );
  // The brand palette comes from the Site tab (site_settings, HERO-01); the root
  // loader already fetched it as `contact`. Fall back PER FIELD to the shipped
  // Tailor defaults when site-settings is unreachable, so a cold/edge render is
  // never unstyled. `brandTheme` derives the full token set deterministically,
  // once per render: body text (slate), the adaptive heading (primary-or-#333),
  // and the adaptive action fills (brand-or-link-blue).
  const palette: BrandPalette = {
    primary: data?.contact?.brand_primary ?? TAILOR_BRAND_DEFAULTS.primary,
    secondary:
      data?.contact?.brand_secondary ?? TAILOR_BRAND_DEFAULTS.secondary,
    background:
      data?.contact?.brand_background ?? TAILOR_BRAND_DEFAULTS.background,
    text: data?.contact?.brand_text ?? TAILOR_BRAND_DEFAULTS.text,
  };
  const theme = brandTheme(palette);
  const nonce = data?.cspNonce;
  // Favicon set (ICON-01): the admin's uploaded/generated set when present — a multi-res
  // .ico (universal) + the SVG favicon (crisp on modern browsers) + apple-touch — else the
  // brand-primary dot as an inline SVG. All URLs are same-origin (/api/site-settings/icon/*),
  // so they ride the normal CSP img-src 'self'.
  const iconLinks = faviconLinks({
    workbench: editorMode,
    icons: data?.contact,
    brandPrimary: theme.brandPrimary,
  });

  return (
    <html lang="en" data-hero-mode={heroMode ? "" : undefined}>
      <head>
        <meta charSet="utf-8" />
        {/* FIRST in <head>, before any stylesheet: the cross-document view-transition
            direction stamp (MOTION-01 under ADR-0093 option A). `pagereveal` fires at the
            document's first rendering opportunity, which can come the moment a cached
            stylesheet resolves — before a script placed after the <Links> had been parsed.
            An inline script is parser-blocking, so putting it ahead of everything that can
            end render-blocking is what guarantees its listener exists when the event fires.
            See NAV_DIRECTION_INLINE for the rest of the reasoning. Public documents only. */}
        {!isGatedPath(pathname) ? (
          <script nonce={nonce} dangerouslySetInnerHTML={{ __html: NAV_DIRECTION_INLINE }} />
        ) : null}
        {/* BACKLOG-0248 — a panel trigger tapped before the panels mount is queued, not lost;
            0517 — it stamps `data-tlr-js` first. In <head>: both must exist before first paint. */}
        {!isGatedPath(pathname) ? (
          <script nonce={nonce} dangerouslySetInnerHTML={{ __html: SCRIPTING_INLINE + EARLY_OPENS_INLINE }} />
        ) : null}
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* ABOVE-THE-FOLD FONT PRELOADS. Lighthouse measured a hero page's LCP element as the
            deck — TEXT — with 3,985 ms of RENDER DELAY and effectively no load time. The
            cause is a serial chain: HTML → stylesheet → @font-face discovered → font fetched
            → text repaints. `font-display: swap` (correctly set on every face) means the text
            paints in a fallback immediately, but LCP is recorded at the FINAL paint, so the
            real face landing one round trip later IS the LCP. These start the two faces with
            the stylesheet instead of after it.

            `crossOrigin` IS REQUIRED AND IS NOT COSMETIC, even though the fonts are
            same-origin: font fetches are always CORS-mode, so a preload without it is treated
            as a DIFFERENT request than the one the font engine later makes — the file
            downloads twice and the preload becomes pure cost. This is the single most common
            way font preloading is got wrong.

            The list is generated by tools/fonts/emit-fonts.mjs from the instance's own pair,
            because the filenames are per-instance; hardcoding them here would preload a face
            a client's site does not vendor. */}
        {/* ADR-0106 — a Workbench document paints in the Workbench's own face (IBM Plex Sans),
            not the site's pair, so it preloads THOSE instead; a public document never names
            them. The brand faces still load in the Workbench when the Blocks preview uses them,
            just without a priority claim. */}
        {(editorMode ? WORKBENCH_FONTS : CRITICAL_FONTS).map((href) => (
          <link
            key={href}
            rel="preload"
            as="font"
            type="font/woff2"
            href={href}
            crossOrigin="anonymous"
          />
        ))}
        <meta name="theme-color" content={theme.brandPrimary} />
        {/* The client's set (SVG, .ico, apple-touch) or their brand dot; in the Workbench,
            Tailor's own icon so the editor tab reads apart from the public one (ADR-0010). */}
        {iconLinks.map((l) => (
          <link key={l.href} rel={l.rel} type={l.type} sizes={l.sizes} href={l.href} />
        ))}
        {/* The brand palette → CSS custom properties, set at RUNTIME (NOT in
            app.scss :root, which loads after and would clobber it — same reason
            --tlr-color-focus-ring lives here). The Site tab's colours drive the
            whole token system: page ground, body text, the adaptive heading, and
            the adaptive action fills. Every value is a backend-validated 6-hex or
            a fixed constant, so this interpolation is injection-safe. Nonce'd for CSP. */}
        {/* suppressHydrationWarning (HYDRATE-01): browsers deliberately BLANK the `nonce`
            content attribute after parsing so a page cannot exfiltrate it with a selector
            like style[nonce^="a"] — the live value survives only on the DOM property. React
            compares the attribute, sees "", and treats every nonce'd element as a mismatch,
            which made hydration fail and the whole tree re-render on EVERY page. This does
            not remove or weaken the nonce (the emitted HTML is byte-identical and CSP is
            untouched); it tells React the difference is expected, which is precisely what
            this attribute is for. Do NOT "fix" this by dropping the nonce on the client —
            the nonce, not sanitization, is the XSS control here (T-T1). */}
        <style
          nonce={nonce}
          suppressHydrationWarning
        >{`:root{--tlr-color-bg:${theme.background};--tlr-color-text:${theme.text};--tlr-color-heading:${theme.heading};--tlr-color-brand-primary:${theme.brandPrimary};--tlr-color-brand-secondary:${theme.brandSecondary};--tlr-btn-solid-bg:${theme.solidBg};--tlr-btn-solid-text:${theme.solidText};--tlr-btn-link-color:${theme.linkColor};--tlr-color-site-title:${theme.siteTitle};--tlr-color-focus-ring:${theme.focusRing};--tlr-hero-text:${theme.heroText};--tlr-hero-overlay:${theme.heroOverlay};--tlr-quote-overlay:${theme.quoteOverlay}}${chromeStyle(data?.contact, theme.quoteOverlay, theme)}`}</style>
        {/* ALT-02 — the site-wide authored CSS, on PUBLIC ROUTES ONLY (ADR-0076).
            `alterationsMayRender` is the single emission boundary; a new admin route is
            excluded by adding its prefix there, not by editing this line.

            AFTER <Links>, so the site layer wins the cascade over the shipped stylesheet —
            an alteration that cannot override the house rule it exists to change would be
            decorative. It is emitted under the same nonce as every other inline style: the
            nonce, not sanitisation, is the XSS control here (T-T1).

            PRECEDENCE, and it is a RULE rather than a side effect of where these tags sit
            (ALT-02 AC-4):

                shipped stylesheet  <  SITE layer  <  PAGE layer

            A page's authored SCSS is the most specific statement anyone made about that one
            page, so it must win; the site layer is the house rule for everywhere else. Two
            independent mechanisms currently deliver that and BOTH must hold, which is why it
            is written down here instead of being rediscovered: page CSS is emitted inside
            <body> by page-view.tsx (later in document order) AND is scoped to
            `[data-page="<slug>"]` by scopeCss (higher specificity). Either alone would settle
            it today. Moving this <style> below <body>, or dropping page scoping, would flip
            the order silently — no error, no test failure, just a client's page override
            quietly losing to their site-wide one. e2e asserts both directions. */}
        <Meta />
        <Links />
        {/* MOTION-01 under ADR-0093 option A — the cross-document view-transition opt-in, on
            PUBLIC documents only. A brochure document has no client router, so the branded
            slide rides the browser's cross-document transition instead; both documents must
            opt in, and a /workbench or /ops document deliberately does not (a tool, not an
            experience — PQ-9), so any navigation into or out of a tool is an instant cut.
            `@view-transition` is a document-level rule with no selector, which is why it is
            emitted here rather than living in app.scss. The new document stamps the direction
            in `pagereveal` (lib/nav-direction.ts); the slide keyframes are the same ones the
            client router uses on a hydrated document. */}
        {!isGatedPath(pathname) ? (
          <>
            <style
              nonce={nonce}
              dangerouslySetInnerHTML={{ __html: "@view-transition{navigation:auto}" }}
            />
          </>
        ) : null}
        {publicRoute && siteLayer.css ? (
          <style
            nonce={nonce}
            data-tlr-alteration="css"
            suppressHydrationWarning
            dangerouslySetInnerHTML={{
              __html: guardInlineStyle(siteLayer.css),
            }}
          />
        ) : null}
      </head>
      {/* `data-tlr-ga` — GA-02's measurement id, present ONLY when GA is configured, so a
          brochure site with no GA carries no attribute and `consent-enhance` never registers
          the analytics need (AC-GA-02.04): structurally absent, not internally no-op. The
          same attribute serves both document kinds; the React GoogleAnalytics component that
          used to do this is gone (ADR-0093). */}
      <body
        data-editor={editorMode ? "" : undefined}
        data-tlr-ga={publicRoute && data?.contact?.ga_measurement_id ? data.contact.ga_measurement_id : undefined}
      >
        {children}
        {/* GA-06 on a HYDRATED document: fires a pageview beacon on mount and on every
            client-side route change; see the component for the public-routes-only gating
            rationale. A brochure document fires its one beacon from the bootstrap script
            instead (lib/public-enhance.ts) — it has no client navigation to re-fire on. */}
        <PageviewBeacon />
        {/* CONSENT-01. Server-rendered `hidden`, once, sitewide; `consent-enhance` (from the
            public bootstrap on every public document) shows it only while a consumer has
            registered a need for non-essential storage AND the visitor has not answered. A
            brochure install therefore never shows a bar — see the component's rule 3. */}
        <CookieConsent />
        {/* Both or neither. ScrollRestoration's inline script sets
            history.scrollRestoration = "manual" and restores positions for the client router;
            on a multi-page document the browser's own restoration is the right one and that
            script would only switch it off. */}
        {hydrates ? (
          <>
            <ScrollRestoration nonce={nonce} />
            <Scripts nonce={nonce} />
          </>
        ) : (
          /* The public bootstrap — every plain-DOM enhancer a brochure document can need,
             the nav drawer, consent, and the pageview beacon (lib/public-enhance.ts;
             docs/architecture/public-enhancer-bootstrap-contract.md). A module script is
             deferred by definition, so it runs after the parser and never sees a half-built
             document. `data-tlr-boot` is how the bootstrap finds its own nonce. */
          <script
            type="module"
            src={data?.publicEnhanceUrl}
            nonce={nonce}
            data-tlr-boot=""
          />
        )}
        {/* ALT-02 AC-3 — the site-wide authored JS, on PUBLIC ROUTES ONLY (ADR-0076).
            The SAME predicate as the CSS, at both the loader and here, so there is one
            definition of "public" and a new admin route inherits the guarantee by adding its
            prefix to `alterationsMayRender` rather than by editing this line.

            Until now this half was plumbed and dead: the loader fetched `siteLayer.js`, the
            endpoint served it, the payload carried it, the ledger listed it — and nothing ever
            emitted a <script>. It travelled and did nothing, which is PQ-5 inside a release
            whose whole thesis is that the record is load-bearing.

            AFTER <Scripts> on a hydrated document, so the hydrated tree exists when it runs;
            on a brochure document (no <Scripts>, ADR-0093) it is simply the last thing in
            <body>, which is the same guarantee. Author code that runs against a half-built
            document is a race, not a feature.

            IIFE + nonce, exactly as page scope: the nonce is the XSS control here, not
            sanitisation (T-T1). `buildSiteIife` hands the author `document.documentElement`
            rather than a per-page region — see the note on its own definition. */}
        {publicRoute && siteLayer.js ? (
          <script
            nonce={nonce}
            data-tlr-alteration="js"
            suppressHydrationWarning
            dangerouslySetInnerHTML={{
              __html: guardInlineScript(buildSiteIife(siteLayer.js)),
            }}
          />
        ) : null}
      </body>
    </html>
  );
}

// The public markup each installed module can only enhance with React (`hydrationMarker`,
// ADR-0093) — computed once from the registry, passed to `documentHydrates`. Core names no
// module; an empty registry contributes nothing.
const moduleIslandMarkers: string[] = Object.values(moduleRegistry)
  .map((entry) => entry.hydrationMarker)
  .filter((m): m is string => typeof m === "string" && m.length > 0);

export default function App() {
  const {
    siteName,
    siteTitle,
    siteSubtitle,
    siteDomain,
    currentYear,
    menu,
    footerMenu,
    authed,
    contact,
    cspNonce,
    tailorVersion,
    navSeamMotif,
  } = useLoaderData<typeof loader>();
  // BACKLOG-0147 — the page slug on the <main> landmark, so a site layer can address one
  // page without walking into its Code body. Same leaf loader data, same reason, as
  // Layout's `data-hero-mode` on <html>.
  const pageSlug = documentPageSlug(useMatches());
  // Footer social links (FOOTERNAV) — validated https + supported-platform at the
  // API edge, so each renders straight into an <a href>. Only platforms we ship a
  // glyph for survive SOCIAL_ICONS lookup; an unknown one is skipped, never a
  // broken icon. Empty → the social row is omitted entirely.
  const finePrint = finePrintOf((contact as { footer_text?: unknown } | null)?.footer_text);
  const socialLinks = (contact?.social_links ?? []).filter(
    (l): l is { platform: keyof typeof SOCIAL_ICONS; url: string; label?: string | null } =>
      l.platform in SOCIAL_ICONS,
  );
  // The contact slot renders only when the client has actually published something for it.
  // Computed once so the wrapper and its children agree — testing the wrapper on one
  // condition and each child on another is how an empty box with a border appears.
  const address = contact ? formatAddress(contact) : "";
  const contactSlot = Boolean(
    address || contact?.contact_phone || contact?.contact_email,
  );
  // Editor mode = any /workbench* route. In this mode the site header becomes the
  // admin chrome: the left Pointer + logo are the "back to view mode" affordance
  // (the logo links to /), and the public nav is replaced by the section label +
  // Sign out. Scoped here so public pages and /ops keep the normal header.
  const { pathname } = useLocation();
  const editorMode =
    pathname === "/workbench" || pathname.startsWith("/workbench/");
  // Branded page transitions animate PUBLIC navigation only — /workbench* and /ops* stay an
  // instant cut (a tool, not an experience — PQ-9, AC-5). isGatedPath is the same
  // public-vs-tool boundary the auth edge uses (segment-aware — a lookalike path
  // that merely shares the prefix's letters is correctly excluded).
  useNavDirection(!isGatedPath(pathname));
  useSuppressBenignViewTransitionRejections();
  useAuthoredCodeBarrier(pathname);
  // ADR-0093 / PERF-04 (contract clause 4) — the chrome enhancer trigger for a HYDRATED
  // document: nav drawer, consent bar, GA on grant. Once per document; the chrome nodes are
  // React-managed and persist across client navigations, so there is nothing to re-apply.
  // A brochure document runs the same `enhanceChrome` from the bootstrap script instead.
  useEffect(() => enhanceChrome(document), []);
  // When editing a specific page, surface its breadcrumb in the header line itself
  // (the page title belongs at the top where attention lands — PQ-9). Read straight
  // from the page editor's loader; absent on /workbench (the list) and public routes.
  const editorSlugData = useRouteLoaderData<typeof editorSlugLoader>(
    "routes/workbench.$slug",
  );
  const crumbTitle = editorMode ? editorSlugData?.page?.title : undefined;
  // ADR-0047 §4 (MOD-ADMIN-02) — when editing a module ITEM (a product/post), the back
  // affordance is the module's console, not "All pages": the item lives in the module. The
  // calibration (from the editor loader) carries the list label + pillar slug; core names no
  // module (AC-MA2.07). Absent on a normal page → the "All pages" default below.
  const crumbItem = editorMode ? editorSlugData?.itemEditor : undefined;
  // Organization node computed ONCE (was built twice — once to test, once to serialize)
  // and serialized through the shared guard. The prior inline `JSON.stringify(...)` here
  // had dropped the `<`-escape every other emitter carries (BLOG-02b — the one node that
  // hand-rolled its own serialization was the one that drifted). serializeJsonLd closes it.
  const orgNode = contact ? orgJsonLd(siteName, siteDomain, contact) : null;
  // BACKLOG-0500 — the WebSite node, once on every page: the site's name and its origin.
  const siteNodes = [websiteJsonLd(siteName, siteDomain), orgNode].filter((n) => n !== null);

  return (
    <>
      {/* Sliding-session machine — only while authed; renders nothing (ADR-0018). */}
      {authed ? <SessionTimeout /> : null}
      {/* BACKLOG-0415 — first focusable element on a public page; the Workbench is a tool (PQ-9). */}
      {!isGatedPath(pathname) ? <SkipLink /> : null}
      <header
        className="tlr-site-header"
        data-editor={editorMode ? "" : undefined}
      >
        <a
          href="/"
          className="tlr-site-name"
          aria-label={
            editorMode ? `${siteName} — back to live site` : undefined
          }
        >
          {/* The whole logo link returns to / (back to the live site). */}
          {/* Brand mark (ICON-01): the admin's uploaded mark when set (SVG or PNG, served
              as-is — an SVG scales crisp at any size, the CSS sizes the header slot), else
              the dot. The link already carries the site name as its text, so the mark is
              decorative for the link — alt still names it for image-off / search. */}
          {contact?.icon_mark ? (
            <img
              className="tlr-site-logo"
              src={markSrc(contact.icon_mark) ?? contact.icon_mark}
              alt={contact.icon_alt ?? siteName}
              width={32}
              height={32}
            />
          ) : (
            <span className="tlr-site-icon" aria-hidden="true" />
          )}
          {/* In the single-page editor the header shows the PAGE title after the icon
              (John, 2026-07-01); elsewhere it's the site title. The link still returns to
              the live site (aria-label names that destination).

              The lockup is for the SITE's name only. A page title is not the site
              identifying itself, so the crumb keeps the plain span — which is also what
              keeps the editor's ellipsis/max-width rules on it working unchanged. */}
          {crumbTitle ? (
            <span className="tlr-site-name-text tlr-site-crumb-title">{crumbTitle}</span>
          ) : (
            // The lockup, in BOTH chromes — public and workbench (John, 2026-08-08: "match
            // workbench header to display").
            //
            // REVERSED, and the argument it replaces is worth keeping: this branch used to
            // read `crumbTitle || editorMode`, on the reasoning that the editor's 50px band
            // is a TOOL's header carrying the name as a route label rather than the site
            // presenting itself. The counter-argument is simpler and wins — the site has ONE
            // name, and a workbench that renders it differently from the site is showing the
            // operator something the visitor will never see. ADR-0069 already settled that
            // the subtitle is the second HALF of the name, not a tagline; a header that drops
            // it is naming a company that does not exist, in the one place we look all day.
            //
            // It costs no new fitting work: the band size is derived arithmetic
            // (--tlr-lockup-band-size), the editor band and the public header are the same
            // 50px by a deliberate 2026-06-27 match, so the same unit lands in both.
            //
            // A PAGE TITLE IS STILL NOT THE SITE'S NAME. The page editor's crumb keeps the
            // plain span above — that is a route label, and it is the case the old comment
            // was actually right about.
            <SiteNameLockup
              className="tlr-site-name-text"
              name={siteTitle}
              sub={siteSubtitle}
            />
          )}
        </a>
        {editorMode ? (
          <>
            {/* "Editor v{version}" moved to the footer (John, 2026-06-30). The LIST editor's tab bar lifts
                into this band at ≥1024 (app.scss); on the PAGE editor the breadcrumb fills it. */}
            {/* Page breadcrumb in the header line, "‹ All pages" (data-ink, no duplicate chrome).
                A module pillar's "Page settings" follows its TABS now, not this crumb
                (BACKLOG-0299; workbench.$slug.tsx). */}
            {crumbTitle ? (
              <nav className="tlr-site-crumb" aria-label="Breadcrumb">
                <Link
                  to={
                    crumbItem
                      ? `/workbench/${crumbItem.pillarSlug}/module`
                      : "/workbench"
                  }
                  className="tlr-site-crumb-back"
                >
                  {/* The shared Pointer glyph (left = back), not a unicode chevron — one
                      pointer vocabulary everywhere (John, 2026-06-26). "‹ All pages" for a
                      normal page; "‹ Products"/"‹ Posts" (the module list) for a module item
                      (ADR-0047 §4) — the item lives in the module, so back is its console. */}
                  <Pointer
                    direction="left"
                    className="tlr-site-crumb-chevron"
                  />
                  {crumbItem ? crumbItem.listLabel : "All pages"}
                </Link>
              </nav>
            ) : null}
            <SignOutForm />
          </>
        ) : menu.length > 0 ? (
          // Front-of-house primary nav — The Unfolding (ADR-0032). Desktop unfold
          // dropdowns + mobile right-docked unfold panel, one language, two
          // compositions. Editor mode (above) keeps its own flat chrome.
          <SiteNav menu={menu} seamMotif={navSeamMotif} />
        ) : null}
      </header>
      {/* id + tabIndex -1: the skip link's target takes focus, not just the scroll (BACKLOG-0415). */}
      <main id={MAIN_ID} tabIndex={-1} data-page-slug={pageSlug ?? undefined}>
        {/* Toast host (D-04) — wraps every route so the editor list + per-page editor
            (sibling route trees) share one corner-docked status surface. The viewport is
            position:fixed, so it floats regardless of this DOM position. */}
        <ToastProvider>
          <Outlet />
        </ToastProvider>
      </main>
      {/* The editor gets a minimal always-visible footer (John, 2026-06-30): content
          scrolls up to its stitched top edge. Carries the Tailor wordmark + version +
          copyright in FIXED Tailor brand fonts (not the client brand), and the Tailor mark
          before the name (ADR-0010). The public site keeps its own footer below. */}
      {editorMode ? (
        <footer className="tlr-workbench-footer">
          {/* The CLIENT's copyright reads first and their name carries the weight (John,
              2026-07-27) — this is their workbench; our credit follows it. */}
          <span className="tlr-workbench-footer-text">
            © <span className="tlr-workbench-footer-site">{siteName}</span>{" "}
            {currentYear} · Made with{" "}
            <span className="tlr-workbench-footer-brand">
              <TailorMark className="tlr-workbench-footer-mark" />
              Tailor
            </span>{" "}
            v{tailorVersion}
          </span>
        </footer>
      ) : (
        // FOOTERNAV: an inverted brand-primary band (John, 2026-07-09). The
        // saddle-stitch seam is its top edge, INTERRUPTED at centre by the
        // copyright + site name (the editor-footer motif carried to the public
        // surface — but the site name, not the "Tailor" wordmark, which stays
        // editor-only). Below the seam the functional regions build out, all
        // centred: a primary row (footer nav + social) then the contact/NAP line.
        // Each region self-omits when empty, so a bare instance is just the seam
        // line (PQ-5, honest chrome).
        <footer className="tlr-site-footer">
          <div className="tlr-site-footer-inner">
            {finePrint ? (
              /* FOOT-01 — the fine print: site-level disclaimer copy, a centred title over an
                 array of columns (side by side ≥ 720px, stacked below) and full-width lines.
                 Every string is author text rendered as TEXT by React — never markup. */
              <section
                className="tlr-footer-fine-print"
                aria-label={finePrint.title ?? "Fine print"}
                style={{ "--tlr-fine-print-columns": finePrint.columns.length || 1 } as React.CSSProperties}
              >
                {finePrint.title ? (
                  <h2 className="tlr-footer-fine-print__title">{finePrint.title}</h2>
                ) : null}
                {finePrint.columns.length > 0 ? (
                  <div className="tlr-footer-fine-print__columns">
                    {finePrint.columns.map((col, i) => (
                      <div className="tlr-footer-fine-print__column" key={i}>
                        {col.map((p, j) => (
                          <p key={j}>{p}</p>
                        ))}
                      </div>
                    ))}
                  </div>
                ) : null}
                {finePrint.lines.map((p, j) => (
                  <p className="tlr-footer-fine-print__line" key={j}>
                    {p}
                  </p>
                ))}
              </section>
            ) : null}
            {/* Regions STACK (John, 2026-07-09): footer nav, then social, then the
                contact/NAP line — each its own centred row. */}
            {footerMenu.length > 0 ? (
              <nav className="tlr-footer-nav" aria-label="Footer">
                <ul>
                  {footerMenu.map((p) => (
                    <li key={p.slug}>
                      {/* viewTransition: the footer set is site navigation like any other,
                          so it speaks the same directional sentence (MOTION-01).

                          onClick: the footer is only reachable by scrolling to the bottom
                          of the page — unlike the primary nav's pillar links (Digital,
                          Analog), which sit at the top and are reachable with no scroll at
                          all, and never show this. The tap that lands here almost always
                          follows directly on a scroll gesture — on a touch device, one
                          whose momentum is very likely still decelerating at the moment of
                          the tap. That momentum belongs to THIS document and does not know
                          a navigation is about to swap its content out from under it; left
                          alone it keeps nudging window.scrollY for a beat into whatever
                          page loads next, regardless of what that page's own arrival
                          expects to see (found live, real iPhone, 2026-09-03 — affected a
                          hero page's arrival AND a plain page's title alike, so the fix
                          belongs here, at the one shared gesture that starts every one of
                          these navigations, not on any one destination page. Confirmed by
                          John, same day: Digital/Analog — top nav, no scroll needed — never
                          show it; About/Privacy — footer-only — do).

                          A soft re-assertion (scrollTo to the current position) was tried
                          first and was NOT reliable enough on its own — confirmed live, same
                          day: clean for the first few navigations in a session, then started
                          reproducing again. hero-settle.ts (this file's neighbor) already
                          has the technique THIS codebase itself found actually stops iOS
                          momentum, the hard way, on a real device (BACKLOG-0085): toggling
                          `overflow: hidden` forces scrollY to 0 immediately, every time — a
                          forceful DOM-level intervention the compositor can't out-fight the
                          way it can a soft scrollTo call. That was a liability THERE (holding
                          a mid-arrival position steady against a live gesture); here the side
                          effect — scrollY snapped to 0 — is exactly what's wanted, on a page
                          we're leaving anyway. Restored on the next tick either way, in case
                          the click doesn't end in a real navigation (modifier-click, a
                          cancelled transition) — `setTimeout`, not `requestAnimationFrame`,
                          same reasoning as `hero-settle`'s own grace correction: this must
                          still fire even if the tab isn't actively painting for a moment
                          around the click, which an animation-frame callback is not
                          guaranteed to do. */}
                      <NavLink
                        to={`/${p.slug}`}
                        viewTransition
                        onClick={() => {
                          const html = document.documentElement;
                          const prevOverflow = html.style.overflow;
                          html.style.overflow = "hidden";
                          window.setTimeout(() => {
                            html.style.overflow = prevOverflow;
                          }, 0);
                        }}
                      >
                        {p.title}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
            {socialLinks.length > 0 ? (
              <ul className="tlr-footer-social">
                {socialLinks.map(({ platform, url, label: own }) => {
                  const { label: platformName, Icon } = SOCIAL_ICONS[platform];
                  // BACKLOG-0191: a platform may appear more than once (a brand's account
                  // and its founder's), so the row is keyed by URL and the icon's name is
                  // the author's label when there is one — two Instagram icons both named
                  // "Instagram" is the 0158 defect. `title` carries the same name for the
                  // pointer's hover, so a sighted user can tell the two apart as well.
                  const name = own?.trim() || platformName;
                  return (
                    <li key={url}>
                      {/* External brand link — new tab, and rel hardens the
                          off-site navigation (no opener, no referrer leak).
                          The glyph is decorative; aria-label names the profile. */}
                      <a
                        href={url}
                        aria-label={name}
                        title={own?.trim() ? name : undefined}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                      >
                        <Icon className="tlr-footer-social-icon" />
                      </a>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {/* Published contact info (Site tab). ALL of it is conditional — a client who
                has published no contact details gets nothing in this slot, not a stub
                (John, 2026-07-27). The old markup always rendered a mailto falling back to
                the ADMIN email under the label "Contact": a button that is present on every
                site whether or not the client has said how to reach them, pointing at an
                address they never chose to publish. That is the same class of default as the
                agency service pages migration 0035 removed — JHC's material standing in for
                the client's. */}
            {contactSlot ? (
              <div className="tlr-site-contact">
                {address ? (
                  <span className="tlr-site-address">{address}</span>
                ) : null}
                {contact?.contact_phone ? (
                  <a
                    className="tlr-contact"
                    href={`tel:${contact.contact_phone.replace(/[^+\d]/g, "")}`}
                  >
                    {contact.contact_phone}
                  </a>
                ) : null}
                {contact?.contact_email ? (
                  <a
                    className="tlr-contact"
                    href={`mailto:${contact.contact_email}`}
                  >
                    {contact.contact_email}
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
          {/* The copyright closes the footer rather than opening it (John, 2026-07-27):
              it is the last, quietest thing on the page, and it was sitting above the
              client's own nav, social and contact. The consent reopen control (AC-
              CONSENT-01.04) sits beside it — same quiet register, self-omits (PQ-5) on a
              brochure install that never registered a consent need in the first place. */}
          <div className="tlr-site-footer-seam">
            <span className="tlr-site-footer-seam-text">
              © {currentYear} {siteName}
            </span>
            <CookieConsentLink />
          </div>
        </footer>
      )}
      {/* schema.org WebSite + the Organization NAP once contact is published; nonce'd (CSP). */}
      {siteNodes.map((node) => (
        <script
          key={String(node["@type"])}
          type="application/ld+json"
          nonce={cspNonce}
          // Blanked-nonce hydration mismatch — HYDRATE-01, see the note above.
          suppressHydrationWarning
          // JSON-LD, escaped by `serializeJsonLd`: the only safe way to emit a <script
          // type="application/ld+json"> body in React. The escaping is the control (no
          // `react/no-danger` rule exists in this tree to disable; BACKLOG-0026).
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(node) }}
        />
      ))}
    </>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let heading = "Something went wrong";
  let detail = "An unexpected error occurred.";

  if (isRouteErrorResponse(error)) {
    heading = error.status === 404 ? "Page not found" : `Error ${error.status}`;
    detail =
      error.status === 404
        ? "The page you’re looking for doesn’t exist."
        : error.statusText || detail;
  } else if (import.meta.env.DEV && error instanceof Error) {
    detail = error.message;
  }

  return (
    // A <main>, and the ONLY one on the document: React Router's root ErrorBoundary REPLACES
    // `App` (which owns the layout's <main>) and renders as Layout's child straight into
    // <body> — so this is the landmark here, not a second one. Contrast PageErrorBoundary,
    // which renders through the <Outlet/> INSIDE App's <main> and is therefore a <div>.
    // (Cesar's DOD-3 on v0.9.77 caught the first draft of this making it a <div> too, which
    // left every root-level error page — a /workbench/* or /login failure — with zero.)
    <main className="tlr-error-page">
      <h1>{heading}</h1>
      <p>{detail}</p>
      <p>
        <a href="/">Back to home</a>
      </p>
    </main>
  );
}
