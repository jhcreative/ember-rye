// "Add your review" progressive enhancement (ECOM-REV-01). The server emits a real <form> with
// a real action inside the side-panel mount, so the form WORKS WITH JS OFF — the browser posts,
// the backend answers 303 back to the page, and the renderer shows the thank-you in the form's
// place. This upgrades that to an in-panel confirmation, so the reader never leaves the product.
//
// Marker-gated and lazily imported (BP-3), exactly like the signup enhancer: the bundle only
// pays for this on a page that carries the form — a sellable page.
//
// DELEGATED from the root, never bound per-form — the same load-bearing reason as
// `signup-enhance`: the markup lives inside page-view's innerHTML container, whose nodes React
// recreates beneath the stable wrapper, and the mount enhancer moves the form into the panel
// besides. One listener on a node nothing replaces, and every form matched at EVENT time.
//
// HONEST STATUS (PQ-5). The success line says "waiting to be read", never "published": a review
// is pending until a human approves it. Every failure is distinguished, not collapsed:
//   429 → too many from here today (the limiter or the 3-per-page cap)
//   422 → the browser's own checks were bypassed or the server saw something else wrong
//   404 → the page or its feed is gone (a draft, a renamed feed)
//   else → couldn't send, try again
import { REVIEW_SENT_MESSAGE, REVIEW_TEXT_MAX } from "./review-form-contract";

const FORM_SELECTOR = "form[data-tlr-review-form]";

function messageFor(status: number): string {
  if (status === 429) return "That's enough reviews from here for today. Thank you.";
  if (status === 422) return "Please check your name, a star rating, and 10 to 600 characters.";
  if (status === 404) return "This page can't take reviews right now.";
  return "Couldn't send your review. Please try again.";
}

/** The count line's number for a given text length — exported for the node-only test. */
export function countText(length: number): string {
  return String(Math.min(length, REVIEW_TEXT_MAX));
}

function syncCount(form: HTMLFormElement): void {
  const text = form.querySelector<HTMLTextAreaElement>("textarea[name=text]");
  const count = form.querySelector<HTMLElement>("[data-tlr-review-count]");
  if (text && count) count.textContent = countText(text.value.length);
}

export function enhanceReviewForms(root: Document): () => void {
  const onSubmit = async (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const form = target.closest<HTMLFormElement>(FORM_SELECTOR);
    if (!form) return;
    // The browser's own validity is the gate (required, minlength, maxlength, the radio
    // group) — the same rules the JS-off submit runs, so the two paths cannot disagree.
    if (!form.checkValidity()) return;
    event.preventDefault();
    const status = form.querySelector<HTMLElement>(".tlr-review-form-status");
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
    if (submit) submit.disabled = true;
    if (status) status.textContent = "";
    const data = new FormData(form);
    const body: Record<string, string | number> = {};
    for (const [key, value] of data.entries()) {
      if (typeof value !== "string") continue;
      body[key] = key === "rating" ? Number(value) : value;
    }
    try {
      const res = await fetch(form.action, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      // 202 = pending (and the honeypot's answer is the same 202 — indistinguishable on
      // purpose, so a script cannot learn which field gave it away).
      if (res.status !== 202) {
        if (status) status.textContent = messageFor(res.status);
        if (submit) submit.disabled = false;
        return;
      }
      // The form's place becomes the thank-you — the same sentence the JS-off path renders.
      const sent = document.createElement("p");
      sent.className = "tlr-review-form-sent";
      sent.setAttribute("role", "status");
      sent.textContent = REVIEW_SENT_MESSAGE;
      form.replaceWith(sent);
    } catch {
      if (status) status.textContent = messageFor(0);
      if (submit) submit.disabled = false;
    }
  };
  const onInput = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement) || target.name !== "text") return;
    const form = target.closest<HTMLFormElement>(FORM_SELECTOR);
    if (form) syncCount(form);
  };
  root.querySelectorAll<HTMLFormElement>(FORM_SELECTOR).forEach(syncCount);
  root.addEventListener("submit", onSubmit);
  root.addEventListener("input", onInput);
  return () => {
    root.removeEventListener("submit", onSubmit);
    root.removeEventListener("input", onInput);
  };
}
