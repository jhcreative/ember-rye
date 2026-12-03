// Signup progressive enhancement (ECOM-FRESH-M1b). The server emits a real <form> with a real
// action, so the block WORKS WITH JS OFF — the browser posts and follows the response. This
// upgrades that to an in-place confirmation so the reader never loses the page they were on.
//
// Marker-gated and lazily imported (BP-3), exactly like the gallery/disclosure enhancers: the
// bundle only pays for this on a page that actually has a signup.
//
// HONEST STATUS (PQ-5 / ADR-0056 §9). The success line says "check your inbox to confirm", never
// "subscribed", because the subscriber genuinely is NOT subscribed until they click the provider's
// confirmation. Every failure is distinguished honestly rather than collapsed into one message:
//   429 → too fast (a retry will work)
//   409 → the site has no list configured yet (nothing the visitor can fix — say so plainly)
//   422 → the address itself was refused
//   404 → the form is out of date (its block moved or went) — reload (BACKLOG-0429)
//   else → couldn't complete, try again
// It never paints a failed submit as success.

const STATUS_CLASS = "tlr-signup-status";
// Marks the status line as a SUCCESS so it can be styled apart from a failure. Success is the
// only state that changes voice; every failure keeps the quiet default.
const STATUS_OK_CLASS = "tlr-signup-status-ok";

function messageFor(status: number): string {
  if (status === 429) return "That was quick — give it a minute and try again.";
  // The block this form came from is no longer a signup on a published page (BACKLOG-0429):
  // the page changed under the visitor. Reloading fetches the form as it is now.
  if (status === 404) return "This form has changed — reload the page and try again.";
  if (status === 409) return "Signups aren't set up on this site yet.";
  if (status === 422) return "That doesn't look like a valid email address.";
  return "Something went wrong — please try again.";
}

/** Gate the submit on a VALID address, not merely a non-empty one (John, 2026-07-31).
 *
 * `checkValidity()` is the browser's own judgement on `type="email"` + `required` — the same rule
 * the native form uses with JS off, so the gate and the fallback can never disagree, and there is
 * no second hand-rolled address pattern to drift from the backend's.
 *
 * The button is NOT disabled in the server HTML: with JS off nothing would ever re-enable it and
 * the form would be dead (BP-3). It renders enabled and this takes over on first input. */
// What the visitor has typed, surviving the container swap. Module scope on purpose: the
// swap causes `enhanceSignups` to be CALLED AGAIN with a fresh closure (page-view's
// MutationObserver → apply()), so anything remembered inside an invocation dies with it.
//
// Keyed by pathname + the signup's index on the page: both are stable across the swap (the
// same markup is regenerated in the same order) and the pathname keeps one page's field from
// being restored into a different page's signup after a client-side navigation.
const typedValues = new Map<string, string>();

function signupKey(index: number): string {
  return `${window.location.pathname}#${index}`;
}

function signupForms(root: Document): HTMLFormElement[] {
  return Array.from(
    root.querySelectorAll<HTMLFormElement>("[data-tlr-signup] form.tlr-signup-form"),
  );
}

/** Should a remembered value be written back into this field, and what is it?
 *
 * Exported and pure because it is the only part of this repair that can be tested at all:
 * this package's vitest is node-only with no DOM, so anything touching an element is
 * reachable only through a browser (see the e2e note on `enhanceSignups`).
 *
 * Only an EMPTY field is ever restored. A field the visitor is already holding text in is
 * theirs, and a re-apply that overwrote it would be a worse bug than the one being fixed. */
export function valueToRestore(
  current: string,
  remembered: string | undefined,
): string | null {
  if (current !== "") return null;
  if (remembered == null || remembered === "") return null;
  return remembered;
}

/** The JSON the route takes: the address, plus WHICH BLOCK the form is (BACKLOG-0429) when the
 *  render stamped one, with the title the form showed so the server can tell a page that moved
 *  under an open tab (a missing title is sent empty, and the server answers "reload"). Never a
 *  list id: the server reads the destination off the stored block, and refuses a body that names
 *  a list. Pure over its inputs so it can be tested without a DOM. */
export function signupPayload(
  email: string,
  pageId: string | null | undefined,
  block: string | null | undefined,
  formTitle?: string | null,
): { email: string; page_id?: string; block?: number; form_title?: string } {
  const index = block == null || block === "" ? NaN : Number(block);
  if (!pageId || !Number.isInteger(index) || index < 0) return { email };
  return { email, page_id: pageId, block: index, form_title: formTitle ?? "" };
}

function signupBody(form: HTMLFormElement, email: string) {
  const hidden = (name: string) =>
    form.querySelector<HTMLInputElement>(`input[type=hidden][name=${name}]`)?.value;
  return signupPayload(email, hidden("page_id"), hidden("block"), hidden("form_title"));
}

function syncSubmitState(form: HTMLFormElement): void {
  const input = form.querySelector<HTMLInputElement>("input[name=email]");
  const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
  if (!input || !submit) return;
  submit.disabled = !input.checkValidity();
}

export function enhanceSignups(root: Document): () => void {
  // DELEGATED, not bound per-form — and that is load-bearing, not a style choice. The block markup
  // lives inside page-view's `dangerouslySetInnerHTML` container, whose nodes React recreates
  // beneath the stable wrapper (see the note at page-view.tsx: "React replaces the innerHTML nodes
  // beneath it, never the wrapper itself"). A listener attached to the <form> itself is therefore
  // attached to a node React may discard, and the enhancer effect does NOT re-run to repair it
  // because its deps (slug, html) never changed — the signup silently reverts to a native POST.
  //
  // That is not a hypothetical: on a COLD load the signup chunk has no further Vite deps, so it
  // resolved and bound BEFORE the replacement and the handler was lost every time. The gallery
  // enhancer has the same per-node shape and only escapes by accident — its chunk waits on five
  // more files, so it happens to bind after. Delegating from the root removes the race entirely:
  // one listener on a node nothing replaces, and every form matched at EVENT time.
  const onSubmit = async (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const form = target.closest<HTMLFormElement>("[data-tlr-signup] form.tlr-signup-form");
    if (!form) return; // some other form on the page — leave it entirely alone

    event.preventDefault();
    const section = form.closest<HTMLElement>("[data-tlr-signup]");
    const status = section?.querySelector<HTMLElement>(`.${STATUS_CLASS}`) ?? null;
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
    // The optional redirect the author configured. Absent → confirm in place.
    const redirect = form.dataset.redirect || null;

    const input = form.querySelector<HTMLInputElement>("input[name=email]");
    const email = (input?.value ?? "").trim();
    if (email === "") return; // the required attribute already told the user

    // Disable while in flight so a double-click cannot spend two of the tenant's five
    // per-minute signup slots on one address.
    if (submit) submit.disabled = true;
    if (status) {
      status.textContent = "";
      status.classList.remove(STATUS_OK_CLASS);
    }

    try {
      const res = await fetch(form.action, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(signupBody(form, email)),
      });
      if (!res.ok) {
        if (status) status.textContent = messageFor(res.status);
        // Re-enable only if the address is still valid — a failure must not hand back a
        // submittable button for input the gate would have refused.
        syncSubmitState(form);
        return;
      }
      if (redirect) {
        // Same-origin or https, validated at BOTH the write edge and render — assigning it here
        // cannot introduce an origin the author did not already pass through safe_href.
        window.location.assign(redirect);
        return;
      }
      // In-place confirmation. The form STAYS VISIBLE but is cleared and gated (John,
      // 2026-07-31): leaving the submitted address sitting in the field invites a second
      // submit of the same value, and hiding the form outright removes the context the
      // confirmation is about. Emptying it also re-runs the gate below, which disables the
      // button — so the control's state comes from the same rule as everywhere else rather
      // than being set by hand here. THIS is the accepted ending (BACKLOG-0139): the e2e
      // spec once asserted the form hidden, a claim only a provider-configured instance
      // could test and none did; the ruling stands and the spec now says the same thing.
      if (input) input.value = "";
      // Forget it too, or the next container swap would helpfully restore the address that
      // was just submitted — re-arming the button for a duplicate send of the same value.
      typedValues.delete(signupKey(signupForms(document).indexOf(form)));
      syncSubmitState(form);
      if (status) {
        status.textContent =
          (res.status === 202 && (await res.json().catch(() => null))?.message) ||
          "Thanks — check your inbox to confirm.";
        // The ONE state that changes voice. Note the copy is still "check your inbox", never
        // "subscribed" — green marks that we accepted the address, not that the subscription
        // is complete, which it is not until they confirm (ADR-0056 §9).
        status.classList.add(STATUS_OK_CLASS);
      }
    } catch {
      // Network failure: the request never got an answer, so we do not claim it landed.
      if (status) status.textContent = messageFor(0);
      syncSubmitState(form);
    }
  };

  // Keep the button honest as the visitor types. `input` covers typing, paste and autofill;
  // `change` catches the browser-completed value some password managers set without an input
  // event. Delegated from the root for the same reason as submit — see above.
  const onInput = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.name !== "email") return;
    const form = target.closest<HTMLFormElement>("[data-tlr-signup] form.tlr-signup-form");
    if (!form) return;
    // Remember before gating: this is the value the container swap is about to discard.
    typedValues.set(signupKey(signupForms(root).indexOf(form)), target.value);
    syncSubmitState(form);
  };

  // Gate every signup on the page at rest, before any interaction: a form that loads with an
  // empty field must not offer a submittable button.
  //
  // AND RESTORE ANYTHING THE SWAP DISCARDED (BACKLOG-0023). This function is re-invoked after
  // React re-syncs the innerHTML container, and the input it finds is a NEW node with an empty
  // value — so a visitor who typed during the pre-hydration window lost their address here,
  // and the gate below then disabled the button with no further `input` event coming to
  // re-enable it. The button stayed dead until they noticed and typed again.
  //
  // That window is longest on exactly the slow phone BP-3 makes first-class, on the one
  // control whose entire job is capturing an address. Restoring before the gate means the
  // gate reads the real value and the button comes back on its own.
  signupForms(root).forEach((form, index) => {
    const input = form.querySelector<HTMLInputElement>("input[name=email]");
    if (input) {
      const restore = valueToRestore(input.value, typedValues.get(signupKey(index)));
      if (restore != null) input.value = restore;
    }
    syncSubmitState(form);
  });

  root.addEventListener("submit", onSubmit);
  root.addEventListener("input", onInput);
  root.addEventListener("change", onInput);
  return () => {
    root.removeEventListener("submit", onSubmit);
    root.removeEventListener("input", onInput);
    root.removeEventListener("change", onInput);
  };
}
