// BACKLOG-0462 — the drafts in this tab belong to the person signed in, and to no one else.
//
// The login form claims them for the email it submits (session-expired.ts `claimKeptDrafts`),
// which covers the same tab. This hook covers the rest: a person who signed in in ANOTHER tab
// shares the cookie but not this tab's sessionStorage, and walking into the Workbench here
// would otherwise restore the last person's drafts. The Workbench layout and the page editor
// read the viewer's email in their loaders and claim with it here.
//
// It runs in a state initializer, during render, on purpose: a form restores its draft in a
// mount effect (useForm's persistKey), and React runs a child's effects before its parent's, so
// an effect here would run after the draft was already on screen. Render comes first. The claim
// is idempotent, so a second render (StrictMode, a re-mount) changes nothing.
import { useState } from "react";

import { claimKeptDrafts } from "./session-expired";

export function useClaimKeptDrafts(email: string | null | undefined): void {
  useState(() => {
    if (email && typeof window !== "undefined") claimKeptDrafts(email);
    return null;
  });
}
