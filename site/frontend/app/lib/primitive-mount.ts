// The alteration → primitive contract (ALT-03, ADR-0079).
//
// Authored HTML names a primitive and supplies JSON props; core mounts the real component.
// There is no `window.tailor.*` — ADR-0079 refused an imperative surface because the
// primitives are OURS, and handing out our internals means every future change to them is a
// compatibility question against arbitrary per-instance code. That is ADR-0076's argument, one
// layer in.
//
//     <button data-tlr-opens="sizing">Sizing guide</button>
//     <div data-tlr-primitive="side-panel" data-tlr-id="sizing"
//          data-tlr-props='{"title":"Sizing"}'>…content, and the JS-off fallback…</div>
//
// ## THE PUBLIC CONTRACT IS NOT `SidePanelProps`, and that is the point
//
// It is the four keys below, hand-written and deliberately NOT derived from the component. A
// `Pick<SidePanelProps, …>` would look tidier and would silently widen the contract every time
// somebody adds a prop to `SidePanel` — and the contract is the thing we promise not to break
// across a rebuild (ADR-0079). The component's markup, classes and styling stay freely
// upgradeable precisely because they were never in here.
//
// Three of `SidePanel`'s real props cannot come from an author at all:
//
//   open        the mount owns it — `data-tlr-opens` toggles it, and an author-set `open`
//               would fight the trigger
//   onClose     a function; not expressible in JSON
//   children    comes from the HTML INSIDE the mount element, not from props — which is also
//               what makes the JS-off fallback free (see the story's implementation finding:
//               a <dialog> is display:none until showModal(), so the authored div has to
//               survive into the SSR output untouched)
//
// ## Everything here is pure
//
// No DOM, no React. `frontend-react` has no component-test tooling — vitest is node-only — so
// logic that is not extracted to `app/lib/*` can only be tested through Docker. The mount host
// and the enhancer are the parts that genuinely need a browser; parsing and validation are not,
// and keeping them here is what makes AC-2.3, AC-2.4 and AC-3.1/3.2 cheap to assert.

/** Every primitive an alteration may mount. ONE, and the one is the product (ALT-03 D1). */
export const MOUNTABLE_PRIMITIVES = ["side-panel"] as const;
export type MountablePrimitive = (typeof MOUNTABLE_PRIMITIVES)[number];

/** The author-supplied half of a side-panel mount. The whole public contract. */
export interface SidePanelMountProps {
  title: string;
  wide?: boolean;
  xwide?: boolean;
  titleTransform?: "capitalize" | "none";
}

export type MountFailure =
  | { kind: "unknown-primitive"; primitive: string }
  | { kind: "bad-json"; detail: string }
  | { kind: "bad-props"; detail: string };

export type MountParse =
  | { ok: true; primitive: MountablePrimitive; props: SidePanelMountProps }
  | { ok: false; failure: MountFailure };

function isPrimitive(name: string): name is MountablePrimitive {
  return (MOUNTABLE_PRIMITIVES as readonly string[]).includes(name);
}

/**
 * Validate the author's props for `side-panel` (AC-3.1).
 *
 * Unknown keys are REJECTED rather than ignored. A silently-dropped key is an author who wrote
 * something reasonable, saw nothing happen, and has no way to find out why — and it would also
 * let a typo of a real key (`widee`) look like it worked. Rejecting names the key.
 */
function parseSidePanelProps(raw: unknown): SidePanelMountProps | string {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return "props must be a JSON object";
  }
  const o = raw as Record<string, unknown>;

  const allowed = ["title", "wide", "xwide", "titleTransform"];
  const unknown = Object.keys(o).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    return `unknown prop(s): ${unknown.join(", ")}. side-panel accepts ${allowed.join(", ")}`;
  }

  if (typeof o.title !== "string" || o.title.trim() === "") {
    return "`title` is required and must be a non-empty string";
  }
  for (const flag of ["wide", "xwide"] as const) {
    if (o[flag] !== undefined && typeof o[flag] !== "boolean") {
      return `\`${flag}\` must be true or false`;
    }
  }
  if (
    o.titleTransform !== undefined &&
    o.titleTransform !== "capitalize" &&
    o.titleTransform !== "none"
  ) {
    return '`titleTransform` must be "capitalize" or "none"';
  }

  const props: SidePanelMountProps = { title: o.title };
  if (o.wide !== undefined) props.wide = o.wide as boolean;
  if (o.xwide !== undefined) props.xwide = o.xwide as boolean;
  if (o.titleTransform !== undefined) {
    props.titleTransform = o.titleTransform as "capitalize" | "none";
  }
  return props;
}

/**
 * Parse one mount point's attributes (AC-3.1, AC-3.2).
 *
 * Returns a FAILURE rather than throwing, and the three failure kinds are distinct on purpose:
 * they arise at different layers, and a caller that collapsed them would report "bad props" for
 * a misspelled primitive name. Every failure means the same thing at the render site — show the
 * authored fallback, warn once — but the operator reading the console needs to know which.
 *
 * `rawProps` absent is legal only if the primitive needs nothing; `side-panel` needs `title`,
 * so it fails, and it fails as bad-props rather than bad-json because there is no malformed
 * JSON involved. Getting that boundary right is why this is a function and not an inline try.
 */
export function parseMount(primitive: string, rawProps: string | null | undefined): MountParse {
  if (!isPrimitive(primitive)) {
    return { ok: false, failure: { kind: "unknown-primitive", primitive } };
  }

  let decoded: unknown = {};
  if (rawProps !== null && rawProps !== undefined && rawProps.trim() !== "") {
    try {
      decoded = JSON.parse(rawProps);
    } catch (e) {
      return {
        ok: false,
        failure: { kind: "bad-json", detail: e instanceof Error ? e.message : String(e) },
      };
    }
  }

  const props = parseSidePanelProps(decoded);
  if (typeof props === "string") {
    return { ok: false, failure: { kind: "bad-props", detail: props } };
  }
  return { ok: true, primitive, props };
}

/** One line an operator can act on, for any failure. Never thrown, always logged. */
export function describeFailure(failure: MountFailure): string {
  switch (failure.kind) {
    case "unknown-primitive":
      return (
        `[ALT-03] unknown data-tlr-primitive "${failure.primitive}" — ` +
        `this Tailor mounts: ${MOUNTABLE_PRIMITIVES.join(", ")}. Showing the authored content.`
      );
    case "bad-json":
      return `[ALT-03] data-tlr-props is not valid JSON: ${failure.detail}. Showing the authored content.`;
    case "bad-props":
      return `[ALT-03] data-tlr-props rejected: ${failure.detail}. Showing the authored content.`;
  }
}

/**
 * Which mount point a trigger opens, given the ids present on the page (AC-2.3, AC-2.4).
 *
 * Split out from the DOM so both rules are testable without a browser:
 *
 *   - a trigger naming an id that is not on the page resolves to `null` and the caller warns.
 *     It must not throw, and it must not be a dead button with no explanation for whoever
 *     typed it (PQ-5).
 *   - **the FIRST mount point in document order wins** when an id is duplicated. Specified
 *     rather than left to `querySelector`'s behaviour, so it cannot change under us — and the
 *     duplicate is reported, because two panels answering one button is an authoring mistake
 *     that is invisible until the wrong one opens.
 */
export function resolveTrigger(
  wanted: string,
  idsInDocumentOrder: readonly string[],
): { id: string; duplicated: boolean } | null {
  const matches = idsInDocumentOrder.filter((id) => id === wanted);
  if (matches.length === 0) return null;
  return { id: wanted, duplicated: matches.length > 1 };
}
