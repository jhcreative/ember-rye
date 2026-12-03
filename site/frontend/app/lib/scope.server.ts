// Scope CSS output to a per-page [data-page="slug"] wrapper.
// Called server-side on every page render — no caching in v0 (ADR-0005 §Cache key).
//
// Pipeline: compile SCSS with sass.compileString() FIRST, then pass the flat CSS
// output to scopeCss(). SCSS nesting is resolved before this function sees the CSS.
//
// PEDAGOGY — why a real AST tool and not string operations:
//   Selectors can contain commas inside :is(), :not(), :where(), and
//   [attr="val, other"]. A regex or naive split(",") breaks on those.
//   postcss-selector-parser understands the selector grammar, so comma-splits
//   happen only at the top-level selector-list boundary.

import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';

// At-rules whose *child rules* must NOT be scoped. @keyframes percentage selectors
// (from {}, to {}, 0% {}) are syntactically rules but they are not CSS selectors —
// prepending [data-page] would produce invalid CSS. @font-face has no child rules
// but guard it anyway for clarity.
const UNSCOPED_ATRULES = new Set(['keyframes', '-webkit-keyframes', 'font-face']);

function isInsideUnscopedAtrule(node: postcss.Node): boolean {
  let parent = node.parent;
  while (parent) {
    if (parent.type === 'atrule' && UNSCOPED_ATRULES.has((parent as postcss.AtRule).name)) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

// The default scope anchor — the page body wrapper (page-view.tsx). HERO-02 introduced a
// SECOND scoped region on the same document (the Text Hero's code slot), and it cannot
// share this attribute: `buildIife` resolves its root with `querySelector`, which returns
// the FIRST match in document order, and the hero renders before the body. Worse,
// slider-enhance.ts queries the BARE `[data-page]`, so any value on an earlier element
// captures it. Both are silent wrong-element bugs, not errors.
//
// So the anchor is a parameter. One scoping mechanism, one IIFE contract, two regions
// that cannot be mistaken for one another.
// The client-safe half — constants and the pure IIFE builders — lives in `scope-client.ts`
// so a component can import it WITHOUT dragging postcss into the browser bundle
// (BACKLOG-0129). Re-exported here so server callers keep one import site.
export { DEFAULT_SCOPE_ATTR, HERO_CODE_SCOPE_ATTR, buildIife, buildSiteIife, isolateBlockJs } from "./scope-client";
import { DEFAULT_SCOPE_ATTR } from "./scope-client";


/**
 * BACKLOG-0424 AC-2 (Cesar): the last node of a selector's DOCUMENT prefix, or null.
 *
 * Prefixing `:root { --ink: red }` gives `[data-page="x"] :root`, which matches nothing, with
 * no error: the author's custom properties silently never apply. The same holds for `html`
 * and `body`, which are ancestors of every region and so can never be its descendants.
 *
 * The rewrite keeps the document part and scopes after it: `:root` becomes
 * `:root [data-page="x"]`, `html.dark .card` becomes `html.dark [data-page="x"] .card`,
 * `html > body .card` becomes `html > body [data-page="x"] .card`. That is sound, not a
 * guess: the document part still has to match the real `html`/`body` (a theme class on
 * `html` keeps working), and the rule's subject is always the region or something inside it,
 * so authored CSS still cannot escape its region (ADR-0037 unchanged). The one thing it
 * cannot do is reach the document itself: `html { font-size }` sets the region's size, not
 * the `rem` base, and `body { background }` paints the region, not the canvas.
 *
 * A leading compound is "document" when its first node is `:root` or the type `html`; a
 * `body` compound counts first or straight after it. A compound with a pseudo-element
 * (`html::before`) is left alone — it is not the element. A document part followed by a
 * sibling combinator (`html ~ .x`, `body + .x`, `:root + *`) is left alone too: scoped after
 * it, `~`/`+` would select the region's SIBLINGS, outside the region (Cesar/Orly, PR #266).
 * Those keep the old front prefix, which matches nothing, as before v1.1.0.
 */
type SelectorPart = selectorParser.Selector['nodes'][number];
function documentPrefixEnd(selector: selectorParser.Selector): SelectorPart | null {
  const compounds: SelectorPart[][] = [[]];
  for (const node of selector.nodes) {
    if (node.type === 'combinator') compounds.push([]);
    else compounds[compounds.length - 1].push(node);
  }
  const isDoc = (compound: SelectorPart[], allowed: string[]): boolean => {
    const head = compound[0];
    if (!head || compound.some((n) => n.type === 'pseudo' && n.value.startsWith('::'))) return false;
    if (head.type === 'pseudo') return allowed.includes(':root') && head.value === ':root';
    return head.type === 'tag' && allowed.includes(head.value.toLowerCase());
  };
  let end: SelectorPart | null = null;
  if (isDoc(compounds[0], [':root', 'html', 'body'])) {
    end = compounds[0][compounds[0].length - 1];
    const firstIsBody =
      compounds[0][0].type === 'tag' && compounds[0][0].value.toLowerCase() === 'body';
    if (!firstIsBody && compounds.length > 1 && isDoc(compounds[1], ['body'])) {
      end = compounds[1][compounds[1].length - 1];
    }
  }
  if (end) {
    const next = selector.nodes[selector.nodes.indexOf(end) + 1];
    if (next && next.type === 'combinator' && ['~', '+'].includes(next.value.trim())) return null;
  }
  return end;
}

function prefixSelectors(selectors: string, prefix: string, attr: string): string {
  const transform = selectorParser((root) => {
    root.each((selectorNode) => {
      // The first child of comma-separated selectors after the first may carry
      // a leading space (e.g., " .bar" in ".foo, .bar"). We must:
      //   1. Transfer that leading space to the new prefix node (so the comma
      //      separator still has " " after it in the output).
      //   2. Strip it from the original first child (to avoid double-space).
      const firstChild = selectorNode.first;
      const leadingSpace =
        firstChild && firstChild.spaces ? firstChild.spaces.before : '';
      if (firstChild && firstChild.spaces) {
        firstChild.spaces = { before: '', after: firstChild.spaces.after };
      }

      // Prepend the prefix as a new first node in each comma-separated selector.
      // We set spaces.before after construction to transfer the leading space from
      // the original first child (preserves comma-separator whitespace in the output).
      const prefixNode = selectorParser.attribute({
        attribute: `${attr}="${prefix}"`,
        value: undefined,
        raws: {},
      });
      // BACKLOG-0424 AC-2: a selector that starts at the document (`:root`, `html`, `body`)
      // keeps that start and is scoped AFTER it, so the rule lands on the region itself.
      const docEnd = documentPrefixEnd(selectorNode);
      if (docEnd) {
        if (firstChild && firstChild.spaces) {
          firstChild.spaces = { before: leadingSpace, after: firstChild.spaces.after };
        }
        selectorNode.insertAfter(docEnd, prefixNode);
        selectorNode.insertAfter(docEnd, selectorParser.combinator({ value: ' ' }));
        return;
      }
      prefixNode.spaces = { before: leadingSpace, after: '' };
      const space = selectorParser.combinator({ value: ' ' });
      selectorNode.prepend(space);
      selectorNode.prepend(prefixNode);
    });
  });
  return transform.processSync(selectors);
}

/**
 * Prefix every rule with the scope anchor, so authored CSS cannot escape its region.
 *
 * `attr` names the anchor attribute — `data-page` (the page body) by default, or
 * `data-hero-code` for the Text Hero's code slot (HERO-02). See DEFAULT_SCOPE_ATTR.
 */
export function scopeCss(css: string, slug: string, attr: string = DEFAULT_SCOPE_ATTR): string {
  const root = postcss.parse(css);

  root.walkRules((rule) => {
    if (isInsideUnscopedAtrule(rule)) return;
    rule.selector = prefixSelectors(rule.selector, slug, attr);
  });

  return root.toResult().css;
}


