import { Form } from "react-router";

import { Button } from "./primitives/Button";
import { clearKeptDrafts } from "../lib/session-expired";

// The Workbench's Sign out (root.tsx's editor header). BACKLOG-0462: a chosen sign-out forgets
// this tab's kept drafts before the logout POST, so the next person signed in here is never
// offered the last person's unsaved change. The 401 bounce keeps them for the same person
// (session-expired.ts); a sign-out does not.
export function SignOutForm() {
  return (
    <Form
      method="post"
      action="/logout"
      className="tlr-site-signout"
      onSubmit={clearKeptDrafts}
    >
      <Button variant="text" type="submit">
        Sign out
      </Button>
    </Form>
  );
}
