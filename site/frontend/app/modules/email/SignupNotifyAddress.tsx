// Email module — where a Signup block's owner notice goes (BACKLOG-0431).
//
// The address is a server setting (SIGNUP_NOTIFY_EMAIL, else ORDER_NOTIFY_EMAIL), read through the
// module's editor-gated `/config`, never a public route: the inbox that answers wholesale enquiries
// is not a visitor's business. The address is not editable here; it is set where the other email
// settings are (the box's .env).
//
// When the config cannot be read (an author's role, a network failure) the line is left out rather
// than guessed: "No notification address set" would be a claim about a setting this user could not
// see.

import { useEffect, useState } from "react";

import { fetchConfig } from "./email-api";
import { notifyAddressLine } from "./signup-notify-address";

export function SignupNotifyAddress() {
  const [line, setLine] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchConfig()
      .then((config) => live && setLine(notifyAddressLine(config.notify_email)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  return line ? <p className="tlr-admin-hint">{line}</p> : null;
}
