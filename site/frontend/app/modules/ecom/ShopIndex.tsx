// The /shop storefront pillar surface (ADR-0029 module `Component`, ECOM-FRESH-M2c).
//
// WHY THIS FILE EXISTS AT ALL — the thing that surprised M2c. `/shop` is mounted in MODULE
// mode by M2b's migration, and core's render path short-circuits a module-mode page BEFORE
// pillar composition (`render-page.server.ts:760` — "a module page is a mount point, not a nav
// hub"). So a module-mode pillar does NOT get core's card grid for free; the module renders its
// own index. What core DOES give free is the child DATA, and that is most of the value:
// published-only filtering (unconditional — a draft sellable can never reach the public index,
// even for an authenticated admin) and the resolved `cardMediaId` + focal point from core's
// card-image resolver, carried generically for any module (core's own comment: "a storefront
// index and a future events index light up with no per-module core code").
//
// So this component makes ZERO additional reads. A storefront of 50 sellables issues exactly
// the same requests as one of 5 — the price of the index does not scale with the catalogue.
//
// THE PRICE IS ON THE CARD since ecom09 (story M8), and it costs ONE read, not N: the module's
// `indexData` hook fetches `/api/modules/ecom/sellables` once per render on the server, and core
// hands the result here as `indexData` — in the SSR HTML, so a crawler reads the price with
// JavaScript off. A sold-out sellable says so on its card (the design question M2c deferred);
// variants at different prices read "from". A missing list — the read failed — renders the
// card without a price rather than failing the index.
//
// SSR is the point (Madi's Finding-B): the links and titles are in the server HTML, so an
// answer engine reads the catalogue with JavaScript off. A client-only mount is invisible.

import { useSearchParams } from "react-router";

import { IndexPager } from "../../components/primitives/IndexPager";
import type { ModuleChildPage, ModuleComponentProps } from "../types";
import { CROP_WIDTHS, responsiveSrc } from "../../lib/media-url";
import { asSellableList, type SellableListItem } from "./ecom-api";
import { sellablePath, shopCurrentPage, shopIndexHead, shopPageHref } from "./ecom-index";
import styles from "./ShopIndex.module.scss";
import { escapeHtml } from "../../lib/html-escape";
import { renderSellableCard, sellableCardFromListItem } from "./sellable-card";
import { MQ_BELOW_DESKTOP } from "../../lib/breakpoints";

// The two 4:5 renditions the backend produces (media-url.CROP_WIDTHS): 400 is the 1x cover,
// 900 the retina source. Any OTHER width silently returns an UNCROPPED image — the crop route
// serves only these two — so they are taken from core's constant, never typed by hand.
const [CARD_WIDTH_1X, CARD_WIDTH_2X] = CROP_WIDTHS;
const COVER_SIZES = `${MQ_BELOW_DESKTOP} 25vw, 190px`;

/**
 * One sellable card — THE product card, rendered by the module's own primitive
 * (`sellable-card.ts`), so the storefront grid and the feed rail draw one card (John,
 * 2026-09-14). This component owns only what is storefront-specific: the card chrome (the
 * album-grid card shape the pillar child grid and the blog index share) and the COVER — the
 * 4:5 focal crop via core's `responsiveSrc`, or the typographic name-cover when a sellable
 * resolved no image (PQ-5: never a broken image, never a blank box). The name, the meta line
 * (price · stars · count), and the action are the primitive's.
 *
 * SSR string, not JSX: the primitive is React-free by design (PERF-04), and its markup is the
 * feed card's, so `app.scss`'s M10 block styles both. The card link is a plain <a> — the same
 * link the feed card has always been; `cart-enhance.ts` reveals the buy wrapper on both.
 */
function coverHtml(item: ModuleChildPage): string {
  const cover = item.cardMediaId;
  if (cover) {
    const src1 = responsiveSrc(cover, CARD_WIDTH_1X);
    const src2 = responsiveSrc(cover, CARD_WIDTH_2X);
    return (
      `<img class="tlr-feed-img tlr-feed-img--product ${styles.coverImg}" src="${escapeHtml(src1)}" ` +
      `srcset="${escapeHtml(`${src1} ${CARD_WIDTH_1X}w, ${src2} ${CARD_WIDTH_2X}w`)}" ` +
      `sizes="${escapeHtml(COVER_SIZES)}" alt="" loading="lazy" decoding="async">`
    );
  }
  return `<span class="${styles.coverType}" aria-hidden="true">${escapeHtml(item.title)}</span>`;
}

function SellableCard({
  item,
  pageSlug,
  priced,
}: {
  item: ModuleChildPage;
  pageSlug: string;
  priced: SellableListItem | undefined;
}) {
  const to = sellablePath(pageSlug, item.slug);
  const html = priced
    ? renderSellableCard(
        sellableCardFromListItem(priced, { title: item.title, href: to, thumb: item.cardMediaId ?? null }, coverHtml(item)),
      )
    : // A child page the sellables list does not price (a draft, or a page without the
      // extension) still gets a card — name and cover, no price, no action (PQ-5).
      renderSellableCard({
        title: item.title, href: to, imageHtml: coverHtml(item), priceDisplay: "", fromPrice: false,
        rating: null, availability: "", availabilityNote: "", hasVariants: false, ctaLabel: "", when: null, buy: null,
      });
  return <article className={styles.card} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function ShopIndex({
  pageSlug,
  childPages,
  childPagesTotal,
  childPageSize,
  siteDomain,
  indexData,
}: ModuleComponentProps) {
  const items = childPages ?? [];
  // BACKLOG-0448 — twenty a page (the module's `/index` window, SHOP_INDEX_PAGE_SIZE). The counter
  // derives from the server's echo; with 20 or fewer there is one page and no pager.
  const [params] = useSearchParams();
  const total = childPagesTotal ?? items.length;
  const pageSize = childPageSize && childPageSize > 0 ? childPageSize : Math.max(1, items.length);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = shopCurrentPage(params.get("page"), pageCount);
  const head = shopIndexHead({ pillarSlug: pageSlug, siteDomain: siteDomain ?? "", currentPage, pageCount });
  const list = asSellableList(indexData);
  const pricedBySlug = new Map((list?.items ?? []).map((p) => [p.slug, p]));
  if (items.length === 0) {
    // Honest empty (PQ-5): a real sentence about the real state, not a skeleton or a
    // "coming soon" claim nobody authored.
    return (
      <>
        <link rel="canonical" href={head.canonicalUrl} />
        <p className={styles.state}>Nothing is listed for sale yet.</p>
      </>
    );
  }
  return (
    <>
      {/* The shop owns its canonical (ownsCanonical): React 19 hoists these into <head>. */}
      <link rel="canonical" href={head.canonicalUrl} />
      {head.prevUrl ? <link rel="prev" href={head.prevUrl} /> : null}
      {head.nextUrl ? <link rel="next" href={head.nextUrl} /> : null}
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item.slug}>
            <SellableCard item={item} pageSlug={pageSlug} priced={pricedBySlug.get(item.slug)} />
          </li>
        ))}
      </ul>
      <IndexPager
        label="Shop pages"
        currentPage={currentPage}
        pageCount={pageCount}
        hrefFor={(n) => shopPageHref(pageSlug, n)}
        prev="← Previous"
        next="Next →"
        prevLabel="Previous products"
        nextLabel="Next products"
      />
    </>
  );
}
