import { Link } from "react-router";

import "./tagged-pages.scss";

// Component 2 — TaggedPages. A reusable, configurable menu of pages. Given a
// heading and a list of pages, it renders links. Used by the /tag/{slug} hub
// today (all pages with one tag); reusable for a "related pages" block or any
// other curated list, since it takes plain props rather than a fixed API shape.
export interface TaggedPage {
  slug: string;
  title: string;
  url: string;
}

export function TaggedPages({
  heading,
  pages,
  emptyMessage = "No pages yet.",
}: {
  heading: string;
  pages: TaggedPage[];
  emptyMessage?: string;
}) {
  return (
    <section className="tlr-tagged-pages" aria-labelledby="tagged-pages-heading">
      <h1 id="tagged-pages-heading" className="tlr-page-title-display">
        {heading}
      </h1>
      {pages.length === 0 ? (
        <p className="tlr-tagged-pages__empty">{emptyMessage}</p>
      ) : (
        <ul className="tlr-tagged-pages__items">
          {pages.map((page) => (
            <li key={page.url}>
              <Link className="tlr-tagged-pages__link" to={page.url}>
                {page.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
