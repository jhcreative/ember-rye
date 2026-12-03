// Signup block model (ECOM-FRESH-M1b). An email signup: a centered title, optional copy and
// image, and one field + one button on the same line.
//
// `title` / `description` were `heading` / `body` until ADR-0085. One vocabulary for a CTA's
// framing copy, shared with the CTA Stay block — an author who learns the words on one should
// not meet different ones on the other.
//
// The copy lives in the BLOCK, not in an authored "signup form" entity — a signup headline is
// page-specific, so it is edited in place exactly like a Blockquote (Jony, 2026-07-29). The
// destination list is the site's (the email module's Site tab) unless the block names its own
// `list_ref` (BACKLOG-0429); a new block is born without one, so it goes where every signup went.
// `notify_owner` (BACKLOG-0431) asks the server to email the site owner per accepted signup; like
// the list it is read off the stored block and never rendered, and a new block is born without it.
//
// `title` is REQUIRED at the backend edge (min_length 1). A just-added signup is born empty and
// kept in client state, but PRUNED from the save payload until it carries a title (PQ-21 — see
// dropIncompleteOuterBlocks in section-model), so autosave never 422s on work in progress.

import type { components } from "../api/types.gen";

export type SignupBlock = components["schemas"]["SignupBlock"];

export function emptySignupBlock(): SignupBlock {
  return {
    type: "signup",
    title: "",
    description: null,
    image: null,
    // A default the author will usually keep, so the button is never born blank.
    submit_label: "Sign up",
    redirect_url: null,
  };
}

export function isSignupBlock(block: { type: string }): block is SignupBlock {
  return block.type === "signup";
}

/** A signup is COMPLETE (persistable) once it has a title. Description, image and redirect are
 *  optional and submit_label is defaulted, so the title alone decides the PQ-21 prune boundary.
 *  (`title`/`description` renamed from `heading`/`body` — ADR-0085.) */
export function isSignupComplete(block: SignupBlock): boolean {
  return (block.title ?? "").trim() !== "";
}
