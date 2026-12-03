// Email module — client API types + fetches (ECOM-FRESH-M1b, extended EMAIL-F2d).
//
// The module owns its own types: its endpoints live only in a vendored instance, so they are NOT in
// the core OpenAPI / types.gen.ts. Hand-written here, in lockstep with backend/router.py.
//
// Note what is ABSENT and must stay absent: no type for a credential, because no endpoint returns
// one (ADR-0056 §7). `configured` is a boolean, `key_id` a non-secret rotation label. `/lists`
// exists precisely so the browser never needs the key to name the site's lists.

import { workbenchFetch } from "../../lib/session-expired";

/** One installed key slot — described without the key. `fingerprint` is a truncated SHA-256:
 *  enough to tell two keys apart across a rotation, useless to anyone who steals it. */
export interface CredentialSlot {
  slot: "primary" | "secondary";
  fingerprint: string;
  rotated_at: string;
}

export interface EmailConfig {
  /** The active ESP, or null until the owner chooses. There is no default — picking one would
   *  mean guessing which third party this site's subscribers should be handed to. */
  provider: string | null;
  /** Whether the ACTIVE provider has a usable credential. False when none is selected. */
  configured: boolean;
  key_id: string | null;
  /** The list every Signup-block submit goes to, or null when unset — a real answer, not a gap. */
  default_list_ref: string | null;
  /** The list a checkout consent goes to (EMAIL-F3). Null means the signup list — so a buyer
   *  gets THAT list's confirmation email — which is every site's state until the owner sets it. */
  checkout_list_ref: string | null;
  /** Editor-entered keys by slot. Empty when the key comes from the environment. */
  key_slots: CredentialSlot[];
  /** Where a Signup block's owner notice goes (BACKLOG-0431): SIGNUP_NOTIFY_EMAIL, else
   *  ORDER_NOTIFY_EMAIL; null when neither is set. Editor-gated, like the rest of this read. */
  notify_email: string | null;
}

/** One selectable ESP. Carries its own display strings so no UI hardcodes a brand name. */
export interface ProviderOption {
  name: string;
  display_name: string;
  /** What this provider calls a list — "form", "audience". Labels the picker. */
  target_noun: string;
  /** Whether this deploy carries a key for it. Drives the honest disabled state. */
  configured: boolean;
  key_id: string | null;
  /** False means the provider decides double opt-in at the list and the adapter cannot pin
   *  pending state — which the UI must say plainly rather than imply a guarantee. */
  pins_pending_handoff: boolean;
}

export interface ProviderList {
  id: string;
  name: string;
}

const API = "/api/modules/email";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}

export async function fetchConfig(): Promise<EmailConfig> {
  return json<EmailConfig>(await workbenchFetch(`${API}/config`, { credentials: "same-origin" }));
}

/** The ESPs this build carries, with their connection state. Names and booleans, never a key. */
export async function fetchProviders(): Promise<ProviderOption[]> {
  return json<ProviderOption[]>(await workbenchFetch(`${API}/providers`, { credentials: "same-origin" }));
}

/** The ACTIVE provider's lists, by name. Throws on 409 (no provider / not connected) so the
 *  caller can distinguish "we could not ask" from "there are none". */
export async function fetchLists(): Promise<ProviderList[]> {
  return json<ProviderList[]>(await workbenchFetch(`${API}/lists`, { credentials: "same-origin" }));
}

/** PATCH-shaped: send only what changes. An OMITTED field is left alone; an empty string
 *  clears it. Sending `{default_list_ref}` alone therefore cannot wipe the provider. */
async function putConfig(
  body: Partial<Record<"provider" | "default_list_ref" | "checkout_list_ref", string>>,
): Promise<EmailConfig> {
  return json<EmailConfig>(
    await workbenchFetch(`${API}/config`, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

/** Set or clear ("") the site's ESP. The backend clears the list alongside it — a list id is
 *  meaningful only relative to the provider it was chosen from. */
export async function putProvider(provider: string): Promise<EmailConfig> {
  return putConfig({ provider });
}

/** Store or clear ("") an ESP key for a provider (EMAIL-F2f).
 *
 *  WRITE-ONLY: the key goes up and never comes back — the response is the ordinary config
 *  projection, and no endpoint returns stored key material. The backend verifies the key
 *  against the live provider before the write is allowed to stand, so a rejection here means
 *  the provider refused it, not that we failed to save. */
export async function putCredential(
  provider: string,
  key: string,
  slot: "primary" | "secondary" = "primary",
): Promise<EmailConfig> {
  const res = await workbenchFetch(`${API}/credential`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, key, slot }),
  });
  if (res.status === 422) throw new Error("rejected");
  return json<EmailConfig>(res);
}

/** Set or clear ("") the site's signup list. */
export async function putDefaultList(listRef: string): Promise<EmailConfig> {
  return putConfig({ default_list_ref: listRef });
}

/** Set or clear ("") the site's checkout list (EMAIL-F3). "" is a real write — "same as the
 *  signup form" — not an omission; only ABSENT leaves the stored value alone. */
export async function putCheckoutList(listRef: string): Promise<EmailConfig> {
  return putConfig({ checkout_list_ref: listRef });
}
