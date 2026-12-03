import { describe, expect, it } from "vitest";

import type { MenuNode } from "./menu";
import { notFoundView } from "./not-found";

const node = (slug: string, title: string): MenuNode => ({
  slug,
  title,
  children: [],
});

describe("the 404 page's view (BACKLOG-0559)", () => {
  it("offers the header's last item as the primary action, and the picture when it is a uuid", () => {
    const view = notFoundView(
      [
        node("our-story", "Our Story"),
        node("menu", "Menu"),
        node("shop", "Book a Night"),
      ],
      "3F7C1B52-0000-4000-8000-000000000001",
    );
    expect(view.primary).toEqual({ label: "Book a Night", href: "/shop" });
    expect(view.imageId).toBe("3f7c1b52-0000-4000-8000-000000000001");
  });

  it("offers no primary action with no header, and no picture that is not a uuid", () => {
    expect(notFoundView([], 'x");}body{')).toEqual({
      imageId: null,
      primary: null,
    });
    expect(notFoundView(null, null)).toEqual({ imageId: null, primary: null });
  });
});
