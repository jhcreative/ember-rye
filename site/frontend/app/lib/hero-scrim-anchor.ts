// The gradient scrim's centre sits on the wordmark (John, 2026-12-02: "move center down from top
// of browser window so center is right behind Ember & Rye text"). BACKLOG-0546.
//
// The oval is a radial-gradient on the hero photograph's ::after, positioned by
// `--tlr-hero-scrim-at` (lib/hero-scrim.ts; a percentage fallback until this runs). The lockup's
// place depends on the width, the mark's size and the title's length, so it is MEASURED: the
// centre of the name-plus-sub-line box, relative to the photograph. Only at rest (--hero-p 0, the
// top of the page): once the settle starts the lockup travels to the bar and the photograph fades,
// so the oval stays where the words were. Measured again on resize and on returning to the top.
// Only on a GRADIENT site (Cesar's review, 2026-12-02): a `full` or unset site's scrim reads no
// centre, so there the enhancer measures nothing and binds no listener.

/** The centre of `word` inside `frame`, as a CSS background position ("612px 198px"). */
export function scrimCentre(frame: DOMRect, word: DOMRect): string | null {
  if (word.width <= 0 || word.height <= 0 || frame.width <= 0) return null;
  const x = word.left + word.width / 2 - frame.left;
  const y = word.top + word.height / 2 - frame.top;
  return `${Math.round(x)}px ${Math.round(y)}px`;
}

/** True when the site's scrim (the computed `--tlr-hero-scrim`) is the gradient's oval. */
export function isGradientScrim(scrim: string): boolean {
  return /\bellipse\b/.test(scrim);
}

export function enhanceHeroScrimAnchor(root: Document): () => void {
  const offs: Array<() => void> = [];
  const view = root.defaultView;
  const scrim = view ? view.getComputedStyle(root.documentElement).getPropertyValue("--tlr-hero-scrim") : "";
  if (!isGradientScrim(scrim)) return () => {};
  root.querySelectorAll<HTMLElement>(".tlr-hero").forEach((hero) => {
    const frame = hero.querySelector<HTMLElement>(".tlr-hero__image");
    const word = hero.querySelector<HTMLElement>(".tlr-hero__name");
    if (!frame || !word) return;
    const atRest = () => {
      const p = parseFloat(hero.style.getPropertyValue("--hero-p") || "0");
      return window.scrollY < 1 && !(p > 0);
    };
    const place = () => {
      if (!atRest()) return;
      const at = scrimCentre(
        frame.getBoundingClientRect(),
        word.getBoundingClientRect(),
      );
      // On the ROOT: --tlr-hero-scrim is declared on :root, and a custom property's var()
      // resolves where it is declared, so a value set on the hero would never reach it.
      if (at) root.documentElement.style.setProperty("--tlr-hero-scrim-at", at);
    };
    place();
    let live = true;
    void root.fonts?.ready.then(() => {
      if (live) place();
    });
    const onScroll = () => {
      if (window.scrollY < 1) place();
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, { passive: true });
    offs.push(() => {
      live = false;
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll);
      root.documentElement.style.removeProperty("--tlr-hero-scrim-at");
    });
  });
  return () => offs.forEach((off) => off());
}
