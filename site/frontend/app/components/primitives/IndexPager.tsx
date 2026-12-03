import styles from "./IndexPager.module.scss";
import { Link } from "./router";

// IndexPager — the ONE pager a public module index draws (BACKLOG-0448 AC-4): the blog's
// "Newer · Page X of Y · Older" and the shop's "Previous · Page X of Y · Next" are this, with
// their own words. Real `<a href>` links, so it pages with JS off and a crawler can follow it;
// nothing at all at one page or fewer (no "Page 1 of 1"). The caller builds each page's href,
// because the address is the module's (the blog keeps its `?tag=` filter in it).
//
// Moved out of BlogIndex.tsx, where it was written first (BLOG-04/AC-13.01); its look is unchanged.

export interface IndexPagerProps {
  /** The <nav>'s accessible name, e.g. "Blog pages". */
  label: string;
  currentPage: number;
  pageCount: number;
  hrefFor: (page: number) => string;
  /** Visible words for the two directions, e.g. "← Newer" / "Older →". */
  prev: string;
  next: string;
  /** Their accessible names, e.g. "Newer posts" / "Older posts". */
  prevLabel: string;
  nextLabel: string;
}

export function IndexPager({
  label,
  currentPage,
  pageCount,
  hrefFor,
  prev,
  next,
  prevLabel,
  nextLabel,
}: IndexPagerProps) {
  if (pageCount <= 1) return null;
  return (
    <nav className={styles.pager} aria-label={label}>
      {currentPage > 1 ? (
        <Link
          className={styles.link}
          to={hrefFor(currentPage - 1)}
          preventScrollReset
          aria-label={prevLabel}
        >
          {prev}
        </Link>
      ) : (
        <span />
      )}
      <span className={styles.status} aria-current="page">
        Page {currentPage} of {pageCount}
      </span>
      {currentPage < pageCount ? (
        <Link
          className={styles.link}
          to={hrefFor(currentPage + 1)}
          preventScrollReset
          aria-label={nextLabel}
        >
          {next}
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
