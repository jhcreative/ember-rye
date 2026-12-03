import { Link } from "react-router";

import "./page-tags.scss";

// Component 3 — PageTags. Small text links to the dynamic tag page(s) for the
// tags on the current page. Standalone and reusable (takes a plain tags prop):
// it's placed in the header today, but it's not coupled to the header — it can
// sit at the foot of an article, in a card, anywhere. Renders nothing when the
// page is untagged.
export interface PageTagLink {
  slug: string;
  name: string;
}

export function PageTags({
  tags,
  label = "Tagged",
}: {
  tags: PageTagLink[];
  label?: string;
}) {
  if (tags.length === 0) return null;

  return (
    <nav className="tlr-page-tags" aria-label="Tags on this page">
      <span className="tlr-page-tags__label">{label}</span>
      <ul className="tlr-page-tags__items">
        {tags.map((tag) => (
          <li key={tag.slug}>
            <Link className="tlr-page-tags__link" to={`/tag/${tag.slug}`}>
              {tag.name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
