// BACKLOG-0385 (DEMO-03 F-15): closing the cart drawer threw the reader from scrollY 400 to 0.
//
// `closeDrawer` returns focus to the cart button, which sits in the header. A plain `focus()`
// scrolls its target into view — the browser's rule, not ours — so a reader halfway down a
// product page landed back at the header. Focus must still go back to the button (PQ-6: the
// keyboard user's way back), WITHOUT the scroll: `focus({ preventScroll: true })`.
//
// `frontend-react` has no jsdom, so the two DOM nodes are stubbed, and the stub button models
// the browser's rule: a focus without `preventScroll` scrolls the page to the header (0). The
// instance-level proof, in a real browser, is e2e/cart-scroll-restore.spec.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./cart-drawer", () => ({
  drawerBody: vi.fn(),
  drawerEl: vi.fn(),
  drawerHead: vi.fn(),
  lineRow: vi.fn(),
  renderDrawer: vi.fn(),
}));
vi.mock("./cart-button", () => ({ syncButton: vi.fn() }));
vi.mock("./cart-payment", () => ({
  bindPaymentListener: vi.fn(),
  buildPaymentMount: vi.fn(),
  PAYMENT_FRAME_ID: "x",
  releasePaymentMount: vi.fn(),
  startPayment: vi.fn(),
}));
vi.mock("../../lib/pageview-beacon", () => ({ sendEvent: vi.fn() }));

import { closeDrawer } from "./cart-checkout";
import { BUTTON_ID, DRAWER_ID } from "./cart-shared";

const page = { scrollY: 400 };
let focused: string | null = null;

function node(id: string) {
  return {
    id,
    hidden: false,
    focus: vi.fn((opts?: FocusOptions) => {
      focused = id;
      // The browser's default: a focused element is scrolled into view. The cart button is in
      // the header, at the top of the page.
      if (!opts?.preventScroll) page.scrollY = 0;
    }),
  };
}

let drawer: ReturnType<typeof node>;
let button: ReturnType<typeof node>;

beforeEach(() => {
  page.scrollY = 400;
  focused = null;
  drawer = node(DRAWER_ID);
  button = node(BUTTON_ID);
  vi.stubGlobal("document", {
    getElementById: (id: string) => (id === DRAWER_ID ? drawer : id === BUTTON_ID ? button : null),
    body: { classList: { add: vi.fn(), remove: vi.fn() } },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("closing the cart drawer keeps the reader's place (F-15)", () => {
  it("leaves the page where it was: scrollY 400 before, 400 after", () => {
    closeDrawer();
    expect(drawer.hidden).toBe(true);
    expect(page.scrollY).toBe(400);
  });

  it("still returns focus to the cart button, without scrolling to it", () => {
    closeDrawer();
    expect(focused).toBe(BUTTON_ID);
    expect(button.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
