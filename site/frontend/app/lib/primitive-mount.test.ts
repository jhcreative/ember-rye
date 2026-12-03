import { describe, expect, it } from "vitest";

import {
  MOUNTABLE_PRIMITIVES,
  describeFailure,
  parseMount,
  resolveTrigger,
} from "./primitive-mount";

// ALT-03's contract, tested where it can be tested. The mount host and the enhancer need a
// browser and are e2e's; parsing and resolution do not, and `frontend-react` has no
// component-test tooling, so anything left in a .tsx is Docker-only.
//
// Every test here states the AUTHORING MISTAKE it protects against. A test named "returns
// ok:false for bad input" would keep passing if the guard narrowed to the wrong shape.

describe("the allow-list", () => {
  it("is one primitive, and that is the product not a placeholder (ALT-03 D1)", () => {
    // If this ever fails because someone added a name, that addition needed its own decision
    // under ADR-0079 — evidence a client wanted it, not an array that looked lonely.
    expect(MOUNTABLE_PRIMITIVES).toEqual(["side-panel"]);
  });
});

describe("parseMount — AC-3.1 / AC-3.2", () => {
  it("accepts the four public keys and nothing else", () => {
    const r = parseMount(
      "side-panel",
      '{"title":"Sizing","wide":true,"titleTransform":"none"}',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.props).toEqual({ title: "Sizing", wide: true, titleTransform: "none" });
  });

  it("takes a title-only mount, because the other three are optional", () => {
    const r = parseMount("side-panel", '{"title":"Sizing"}');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.props).toEqual({ title: "Sizing" });
  });

  it("REFUSES props the component has but the contract does not expose", () => {
    // `open`, `onClose`, `children` and `headerExtra` are real SidePanelProps. Accepting any
    // of them would widen the public contract to the component's shape — the exact thing
    // ADR-0079's versioning promise depends on not happening. `open` is the dangerous one: it
    // would fight the trigger and look like a bug in the panel.
    for (const bad of ["open", "onClose", "children", "headerExtra"]) {
      const r = parseMount("side-panel", `{"title":"T","${bad}":true}`);
      expect(r.ok, `${bad} was accepted into the contract`).toBe(false);
      if (r.ok) continue;
      expect(r.failure.kind).toBe("bad-props");
      expect(describeFailure(r.failure)).toContain(bad);
    }
  });

  it("names a mistyped key instead of ignoring it", () => {
    // Silently dropping `widee` gives an author who wrote something reasonable no way to find
    // out why nothing happened.
    const r = parseMount("side-panel", '{"title":"T","widee":true}');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(describeFailure(r.failure)).toContain("widee");
  });

  it("requires a non-empty title, since the panel's heading is not optional", () => {
    for (const raw of ['{"title":""}', '{"title":"   "}', '{"title":42}', "{}", null]) {
      const r = parseMount("side-panel", raw);
      expect(r.ok, `${String(raw)} was accepted`).toBe(false);
      if (r.ok) continue;
      expect(r.failure.kind).toBe("bad-props");
    }
  });

  it("rejects a wrong-typed flag rather than coercing it", () => {
    // "true" as a string is the likeliest authoring slip in a JSON attribute, and coercing it
    // would make the one case that IS a mistake indistinguishable from the one that is not.
    const r = parseMount("side-panel", '{"title":"T","wide":"true"}');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(describeFailure(r.failure)).toContain("wide");
  });

  it("rejects a titleTransform outside the enum", () => {
    expect(parseMount("side-panel", '{"title":"T","titleTransform":"upper"}').ok).toBe(false);
    expect(parseMount("side-panel", '{"title":"T","titleTransform":"none"}').ok).toBe(true);
  });

  it("distinguishes the three failure kinds, which arise at three different layers", () => {
    // Collapsing them would report "bad props" for a misspelled primitive name — the operator
    // then goes looking at their JSON, which is fine.
    const unknown = parseMount("side-drawer", '{"title":"T"}');
    const badJson = parseMount("side-panel", "{title: 'T'}");
    const badProps = parseMount("side-panel", '{"title":""}');

    expect(unknown.ok).toBe(false);
    expect(badJson.ok).toBe(false);
    expect(badProps.ok).toBe(false);
    if (unknown.ok || badJson.ok || badProps.ok) return;

    expect(unknown.failure.kind).toBe("unknown-primitive");
    expect(badJson.failure.kind).toBe("bad-json");
    expect(badProps.failure.kind).toBe("bad-props");
  });

  it("every failure message names the primitive or the problem, and says what happens next", () => {
    for (const r of [
      parseMount("side-drawer", "{}"),
      parseMount("side-panel", "not json"),
      parseMount("side-panel", '{"title":""}'),
    ]) {
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      const msg = describeFailure(r.failure);
      expect(msg).toContain("[ALT-03]");
      expect(msg, "the operator is not told the content still shows").toContain(
        "Showing the authored content",
      );
    }
  });
});

describe("resolveTrigger — AC-2.3 / AC-2.4", () => {
  it("resolves a trigger to its mount point", () => {
    expect(resolveTrigger("sizing", ["care", "sizing"])).toEqual({
      id: "sizing",
      duplicated: false,
    });
  });

  it("returns null for an id that is not on the page, rather than throwing", () => {
    // A dead button is bad; a dead button that took the page down with it is worse. The caller
    // warns — see AC-2.3.
    expect(resolveTrigger("nope", ["sizing"])).toBeNull();
    expect(resolveTrigger("sizing", [])).toBeNull();
  });

  it("takes the FIRST in document order when an id is duplicated, and reports it", () => {
    // Specified rather than inherited from querySelector, so it cannot change under us. The
    // duplicate is reported because two panels answering one button is invisible until the
    // wrong one opens.
    const r = resolveTrigger("sizing", ["sizing", "care", "sizing"]);
    expect(r).toEqual({ id: "sizing", duplicated: true });
  });
});
