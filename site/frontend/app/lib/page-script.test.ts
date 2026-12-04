import { afterEach, describe, expect, it, vi } from "vitest";

import { isAdminSurface } from "./alterations";
import { GATED_PREFIXES } from "./auth";
import {
  barrierLoad,
  installTraverseGuard,
  traversePop,
  PAGE_SCRIPT_MARK,
  SCRIPT_BARRED_PREFIXES,
  bootNonce,
  isScriptBarredPath,
  markPageScript,
  mustLoadDocument,
  reloadsOnArrival,
  pageScriptAction,
  pageScriptKey,
  runPageScript,
  unmarkPageScript,
} from "./page-script";

// Henry, 2026-12-01: a code page reached by a client-side navigation (after /blog) never ran
// its script, so the House Band page kept its skeleton. These pin the decision and the runner.

describe("markPageScript / unmarkPageScript", () => {
  it("prefixes the mark and the read-back strips it, so hydration renders the same bytes", () => {
    const iife =
      '(function(root){console.log("x")})(document.querySelector(\'[data-page="a"]\'));';
    const rendered = markPageScript(iife);
    expect(rendered.startsWith(PAGE_SCRIPT_MARK)).toBe(true);
    expect(unmarkPageScript(rendered)).toBe(iife);
    expect(markPageScript(unmarkPageScript(rendered))).toBe(rendered);
  });
  it("an empty script stays empty, and an unmarked text is returned unchanged", () => {
    expect(markPageScript("")).toBe("");
    expect(unmarkPageScript("plain();")).toBe("plain();");
  });
  it("the mark stamps only the script element that is running", () => {
    expect(PAGE_SCRIPT_MARK).toContain("document.currentScript");
    expect(PAGE_SCRIPT_MARK).toContain("data-tlr-ran");
  });
});

describe("pageScriptAction", () => {
  it("a full document load: the parser ran it, so record and do not run it twice", () => {
    expect(pageScriptAction("k1", null, true, true)).toBe("record");
  });
  it("a client-side navigation: never parser-run, so run it once", () => {
    expect(pageScriptAction("k1", null, false, true)).toBe("run");
  });
  it("a re-render of the same content (or StrictMode's second effect) runs nothing", () => {
    expect(pageScriptAction("k1", "k1", false, true)).toBe("skip");
  });
  it("a new page in the same component runs the new script", () => {
    expect(pageScriptAction("k2", "k1", true, true)).toBe("run");
  });
  it("a page with no script runs nothing", () => {
    expect(pageScriptAction("k1", null, false, false)).toBe("record");
  });
});

// A minimal stand-in for the DOM: frontend-react runs vitest in node (no jsdom).
function fakeDoc(nonce?: string) {
  const ran: { text: string; nonce: string }[] = [];
  const head = {
    appendChild(el: { textContent: string; nonce: string }) {
      ran.push({ text: el.textContent, nonce: el.nonce });
      return el;
    },
  };
  const doc = {
    head,
    documentElement: head,
    querySelector: (sel: string) =>
      nonce && sel === "script[data-tlr-boot]"
        ? ({ nonce } as HTMLScriptElement)
        : null,
    createElement: () => ({ textContent: "", nonce: "", remove() {} }),
  } as unknown as Document;
  return { doc, ran };
}

describe("runPageScript", () => {
  it("runs the code as a fresh script carrying this document's own nonce", () => {
    const { doc, ran } = fakeDoc("abc123");
    runPageScript(doc, "go();");
    expect(ran).toEqual([{ text: "go();", nonce: "abc123" }]);
    expect(bootNonce(doc)).toBe("abc123");
  });
  it("without a nonce on the page it still runs, with none", () => {
    const { doc, ran } = fakeDoc();
    runPageScript(doc, "go();");
    expect(ran).toEqual([{ text: "go();", nonce: "" }]);
  });
});

describe("documentNonce (Orly L1: a closure, read once, never a window global)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("keeps the nonce the document had when the module first evaluated", async () => {
    const script = { nonce: "document-nonce" };
    vi.stubGlobal("document", {
      querySelector: (sel: string) => (sel === "script[nonce]" ? script : null),
    });
    vi.resetModules();
    const mod = await import("./page-script");
    // A client-side navigation re-renders the scripts with the next response's nonce.
    script.nonce = "loader-nonce-after-navigation";
    expect(mod.documentNonce(document)).toBe("document-nonce");
    expect(
      (globalThis as Record<string, unknown>).__tlrDocNonce,
    ).toBeUndefined();
  });

  it("with nothing read at evaluation, falls back to the page's current nonce", async () => {
    vi.resetModules();
    const mod = await import("./page-script");
    const { doc } = fakeDoc("abc");
    expect(mod.documentNonce(doc)).toBe("abc");
  });
});

// BACKLOG-0575: the hook's decisions across a session of navigations, the way usePageScript
// drives them: one key per arrival (the router's location key), a ref that survives while the
// component stays mounted, and a fresh ref when it remounts.
function drive(
  arrivals: {
    loc: string;
    slug: string;
    parserRan?: boolean;
    path?: string;
    remount?: boolean;
  }[],
) {
  let last: string | null = null;
  let runs = 0;
  for (const a of arrivals) {
    if (a.remount) last = null;
    const key = pageScriptKey(a.loc, a.slug);
    const action = pageScriptAction(
      key,
      last,
      !!a.parserRan,
      true,
      isScriptBarredPath(a.path ?? `/${a.slug}`),
    );
    if (action === "skip") continue;
    last = key;
    if (action === "run") runs += 1;
  }
  return runs;
}

describe("once per arrival (BACKLOG-0575, rule 4)", () => {
  it("a revalidation of the same arrival runs nothing, even when the body changed", () => {
    // The key carries no body: same location key, same slug, same key.
    expect(pageScriptKey("loc1", "band")).toBe(pageScriptKey("loc1", "band"));
    expect(
      drive([
        { loc: "loc1", slug: "band" },
        { loc: "loc1", slug: "band" },
        { loc: "loc1", slug: "band" },
      ]),
    ).toBe(1);
  });
  it("navigate away and back: runs once on each arrival, never twice for one", () => {
    // Component stays mounted (page → page in the same route): band, blog, back to band (POP to
    // the first entry's key), and a revalidation there.
    expect(
      drive([
        { loc: "a", slug: "band" },
        { loc: "b", slug: "blog" },
        { loc: "a", slug: "band" },
        { loc: "a", slug: "band" },
      ]),
    ).toBe(3);
    // Component remounts on the way back: still exactly one run for the return.
    expect(
      drive([
        { loc: "a", slug: "band" },
        { loc: "c", slug: "band", remount: true },
        { loc: "c", slug: "band" },
      ]),
    ).toBe(2);
  });
  it("a full document load the parser ran is recorded, then a revalidation runs nothing", () => {
    expect(
      drive([
        { loc: "d", slug: "band", parserRan: true },
        { loc: "d", slug: "band" },
      ]),
    ).toBe(0);
  });
});

describe("never on a barred path (BACKLOG-0575, rule 5)", () => {
  it("skips on every admin, tool and credential path, whatever rendered there", () => {
    for (const path of [
      "/workbench",
      "/workbench/content",
      "/login",
      "/ops",
      "/ops/design",
      "/forgot-password",
      "/reset-password",
    ]) {
      expect(
        pageScriptAction("k", null, false, true, isScriptBarredPath(path)),
        path,
      ).toBe("skip");
    }
    expect(drive([{ loc: "e", slug: "band", path: "/workbench/band" }])).toBe(
      0,
    );
  });
  it("covers every prefix ADR-0076 and the auth gate already name", () => {
    for (const p of ["/workbench", "/login"])
      expect(isAdminSurface(p) && isScriptBarredPath(p)).toBe(true);
    for (const p of GATED_PREFIXES) expect(isScriptBarredPath(p)).toBe(true);
    expect(SCRIPT_BARRED_PREFIXES).not.toContain("/logout");
  });
  it("a lookalike public slug is not barred", () => {
    expect(isScriptBarredPath("/workbench-tools")).toBe(false);
    expect(isScriptBarredPath("/logins")).toBe(false);
    expect(isScriptBarredPath("/")).toBe(false);
  });
});

describe("a full load into a barred path (BACKLOG-0575, rule 6)", () => {
  it("once author code ran, entering the Workbench or /login from a public page loads a document", () => {
    expect(mustLoadDocument("/house-band", "/workbench", true)).toBe(true);
    expect(mustLoadDocument("/blog", "/login", true)).toBe(true);
    expect(mustLoadDocument("/blog", "/reset-password", true)).toBe(true);
  });
  it("without author code, or between public pages, or inside the Workbench, it stays a client navigation", () => {
    expect(mustLoadDocument("/blog", "/workbench", false)).toBe(false);
    expect(mustLoadDocument("/house-band", "/blog", true)).toBe(false);
    expect(mustLoadDocument("/workbench", "/workbench/content", true)).toBe(
      false,
    );
  });
});

describe("rule 6's reload fallback (Tier 3, 2026-12-02)", () => {
  it("never reloads a document loaded on a barred path: the first render is a full load", () => {
    // /reset-password carries the site's JS layer, so code has run; reloading here looped.
    expect(reloadsOnArrival(null, "/reset-password", true)).toBe(false);
    expect(reloadsOnArrival(null, "/workbench", true)).toBe(false);
  });

  it("reloads an arrival by client navigation from a public page once code ran", () => {
    expect(reloadsOnArrival("/house-band", "/login", true)).toBe(true);
    expect(reloadsOnArrival("/house-band", "/login", false)).toBe(false);
    expect(reloadsOnArrival("/login", "/workbench", true)).toBe(false); // inside the barred set
    expect(reloadsOnArrival("/login", "/login", true)).toBe(false);
  });
});

describe("the barred paths ignore case, as the router does (Orly's N1, v1.1.10)", () => {
  it("bars /Workbench, /LOGIN, /Reset-Password and /OPS/x, and forces a full load into them", () => {
    for (const p of ["/Workbench", "/LOGIN", "/Reset-Password", "/Forgot-Password", "/OPS/x"]) {
      expect(isScriptBarredPath(p), p).toBe(true);
      expect(mustLoadDocument("/house-band", p, true), p).toBe(true);
    }
    expect(isScriptBarredPath("/Login-help")).toBe(false);
  });
});

// BACKLOG-0586 — the barrier's full load matches the router's own action. A blocked POP (the browser's back or forward)
// that loaded with `assign` added an entry, so history held the barred page twice and the next back seemed to do nothing.
describe("barrierLoad: the full load keeps the history the visitor made (BACKLOG-0586)", () => {
  it("a PUSH adds the entry, a REPLACE takes its place, a POP traverses to the entry that exists", () => {
    expect(barrierLoad("PUSH")).toBe("assign");
    expect(barrierLoad("REPLACE")).toBe("replace");
    expect(barrierLoad("POP")).toBe("traverse");
  });

  it("a POP waits for the router's step back, then steps to the target and loads it before the router hears", () => {
    const listeners: ((e: { stopImmediatePropagation(): void }) => void)[] = [];
    const state = { idx: 1 }; // the target (the Workbench, index 1); the code page the visitor left is index 2
    const calls: string[] = [];
    const win = {
      history: {
        get state() {
          return state;
        },
        go: (d: number) => calls.push(`go(${d})`),
      },
      location: { reload: () => calls.push("reload") },
      addEventListener: (_t: string, fn: never) => listeners.push(fn),
    } as unknown as Window;
    installTraverseGuard(win);
    installTraverseGuard(win); // once per document
    const router = (e: { stopImmediatePropagation(): void }) => calls.push("router");
    const fire = () => {
      let stopped = false;
      for (const fn of [...listeners.slice(0, 1), router, ...listeners.slice(1)]) {
        if (stopped) break;
        fn({ stopImmediatePropagation: () => (stopped = true) });
      }
    };
    vi.useFakeTimers();
    traversePop(win, 1);
    expect(calls).toEqual([]); // the router's step back has not landed
    state.idx = 2;
    fire(); // the step back: the idle guard lets the router hear it
    vi.runAllTimers();
    expect(calls).toEqual(["router", "go(-1)"]);
    state.idx = 1;
    fire(); // the traversal: stopped by the guard, before the router, and loaded fresh
    expect(calls).toEqual(["router", "go(-1)", "reload"]);
    fire(); // idle again: the next popstate is the router's
    expect(calls).toEqual(["router", "go(-1)", "reload", "router"]);
    vi.useRealTimers();
  });
});
