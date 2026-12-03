import { describe, expect, it } from "vitest";

import { renderSignup } from "./signup-render";
import type { components } from "./api/types.gen";

type SignupBlock = components["schemas"]["SignupBlock"];

const PAGE = "6f1c2a9e-3b7d-4c55-9a0e-2f8b1d4c7e10";

function block(over: Partial<SignupBlock> = {}): SignupBlock {
  return {
    type: "signup",
    title: "Get the catalog",
    submit_label: "Send it",
    ...over,
  };
}

// BACKLOG-0429. The public form names WHICH BLOCK it is; the server reads the destination off
// the stored block. The list id itself must never reach the page, or a visitor could read it and
// post it — and the route refuses a body that carries one anyway.
describe("renderSignup — the block reference", () => {
  it("stamps the page id and the block index as hidden fields", () => {
    const html = renderSignup(block(), { pageId: PAGE, blockIndex: 3 });
    expect(html).toContain(
      `<input type="hidden" name="page_id" value="${PAGE}" />`,
    );
    expect(html).toContain('<input type="hidden" name="block" value="3" />');
  });

  it("stamps the block's stored title, escaped, so a page that moved under an open tab is caught", () => {
    const html = renderSignup(block({ title: 'Get the "catalog" <now>' }), {
      pageId: PAGE,
      blockIndex: 0,
    });
    expect(html).toContain(
      '<input type="hidden" name="form_title" value="Get the &quot;catalog&quot; &lt;now&gt;" />',
    );
  });

  it("never writes the block's list id into the page", () => {
    const html = renderSignup(block({ list_ref: "8123456" }), {
      pageId: PAGE,
      blockIndex: 0,
    });
    expect(html).not.toContain("8123456");
    expect(html).not.toContain("list_ref");
  });

  it("stamps nothing without an origin (the address alone → the site's list)", () => {
    const html = renderSignup(block());
    expect(html).not.toContain('name="page_id"');
    expect(html).not.toContain('name="block"');
    expect(html).toContain('name="email"');
  });

  it("escapes the page id like every other value", () => {
    const html = renderSignup(block(), { pageId: '"><script>', blockIndex: 0 });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });
});

// BACKLOG-0431. Whether the owner is emailed is the stored block's business, read server-side
// like the list. The flag never reaches the page, so the form's only hidden fields are the block
// reference — which is all signupPayload (signup-enhance.ts) ever reads off it.
describe("renderSignup — the owner's notice", () => {
  it("never writes notify_owner into the page, and stamps only the block reference", () => {
    const html = renderSignup(block({ notify_owner: true, list_ref: "8123456" }), {
      pageId: PAGE,
      blockIndex: 1,
    });
    expect(html).not.toMatch(/notify/i);
    const hidden = [...html.matchAll(/<input type="hidden" name="([^"]+)"/g)].map((m) => m[1]);
    expect(hidden.sort()).toEqual(["block", "form_title", "page_id"]);
  });

  it("renders a notifying block byte-for-byte like one that is not", () => {
    const ref = { pageId: PAGE, blockIndex: 0 };
    expect(renderSignup(block({ notify_owner: true }), ref)).toBe(renderSignup(block(), ref));
  });
});

