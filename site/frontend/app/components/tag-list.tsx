import { Link } from "react-router";

import "./tag-list.scss";

// Component 1 — TagList. A reusable panel of all tags with a usage count, each
// linking to that tag's dynamic page (/tag/{slug}). Decoupled from the API
// shape: the caller maps its data to TagListItem[], so the component is reusable
// anywhere (home side panel today; could be a footer cloud, etc.).
export interface TagListItem {
  slug: string;
  name: string;
  color?: string | null;
  usage_count: number;
}

export function TagList({
  tags,
  heading = "Browse by tag",
}: {
  tags: TagListItem[];
  heading?: string;
}) {
  if (tags.length === 0) return null;

  return (
    <aside className="tlr-tag-list" aria-labelledby="tag-list-heading">
      <h2 id="tag-list-heading" className="tlr-tag-list__heading">
        {heading}
      </h2>
      <ul className="tlr-tag-list__items">
        {tags.map((tag) => (
          <li key={tag.slug}>
            <Link className="tlr-tag-list__tag" to={`/tag/${tag.slug}`}>
              <span
                className="tlr-tag-list__swatch"
                aria-hidden="true"
                // Per-tag color overrides the brand accent default (color is
                // operator-set; inline style is permitted by CSP style-src).
                style={tag.color ? { background: tag.color } : undefined}
              />
              <span className="tlr-tag-list__name">{tag.name}</span>
              <span className="tlr-tag-list__count">{tag.usage_count}</span>
            </Link>
          </li>
        ))}
      </ul>
    </aside>
  );
}
