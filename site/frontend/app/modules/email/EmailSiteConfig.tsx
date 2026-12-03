// Email module — the SITE-LEVEL config surface (ECOM-FRESH-M1b, extended EMAIL-F2d).
//
// WHY IT IS A SITE-LEVEL SURFACE. Every other module surface hangs off a page: Blog and Providers
// both declare `mount.page_key`, so their consoles mount on their own pillar. `email` declares
// none — it is a site-wide integration, not content. Core grew the `SiteConfig` seam for exactly
// this shape and names no module; since 2026-07-31 the COMMERCE tab is what iterates the registry
// and renders this, alongside Social.
//
// TWO SETTINGS, and they are ONE decision: which ESP, and which of its lists. M1b shipped only the
// list, because Kit was the only provider. Now the destination is a PAIR — a list id means nothing
// without the provider it was chosen from — so they sit together, provider first, in the order the
// choice is actually made. Everything else stayed out: the signup COPY lives in the block on the
// page, because a headline is page-specific (Jony). The list chosen here is the site's DEFAULT; a
// Signup block may name its own (BACKLOG-0429, the Rockstar wholesale page — SignupListPicker).
//
// NO EXPLANATORY PROSE (John, 2026-07-31). The helper paragraphs that used to sit under each
// control were restating what the labels and the disabled-option hints already say, and on a
// two-column tab they cost more vertical room than they returned (PQ-2). The one line that
// survives is CONNECTION STATE, because nothing else on screen carries it.
//
// NOTHING HERE NAMES A BRAND. Every label, noun and sentence comes from the provider's own spec
// (`display_name`, `target_noun`) via `/providers`, so a third ESP appears in this UI correctly
// without touching this file.

import { useCallback, useEffect, useState } from "react";

import { Button } from "../../components/primitives/Button";
import { Select } from "../../components/primitives/Select";
import { Stack } from "../../components/primitives/Stack";
import { TextInput } from "../../components/primitives/TextInput";
import type { SelectOption } from "../../components/primitives/Select";

import styles from "./EmailSiteConfig.module.scss";

import {
  fetchConfig,
  fetchLists,
  fetchProviders,
  putCredential,
  putCheckoutList,
  putDefaultList,
  putProvider,
  type EmailConfig,
  type ProviderList,
  type ProviderOption,
} from "./email-api";

const SLOT_OPTIONS: SelectOption[] = [
  { value: "primary", label: "Primary" },
  { value: "secondary", label: "Secondary" },
];

export function EmailSiteConfig() {
  const [config, setConfig] = useState<EmailConfig | null>(null);
  const [providers, setProviders] = useState<ProviderOption[] | null>(null);
  const [lists, setLists] = useState<ProviderList[] | null>(null);
  // Distinct from "no lists": we could not ASK (no provider selected, no credential, or the
  // provider was unreachable). An empty picker in that case would read as "you have no forms",
  // which is a lie (PQ-5).
  const [listsError, setListsError] = useState(false);
  const [saving, setSaving] = useState(false);
  // The key field is WRITE-ONLY: it starts empty on every load, because nothing can read a
  // stored key back — not this component, not any endpoint. What is installed is shown by the
  // fingerprint on the connection line, never by pre-filling the field (ADR-0056 §7).
  const [keyDraft, setKeyDraft] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  // Which slot the next Save writes. Rotation is a SWAP, not a gap: install the new key in
  // secondary, confirm it works, then write it to primary and clear secondary. Both slots stay
  // live throughout, which is the whole reason the two-slot model exists — without this control
  // the editor could only ever overwrite the one key it was using (Orly F-4).
  const [slot, setSlot] = useState<"primary" | "secondary">("primary");
  // A provider CHOSEN but not yet saved, because it has no credential on this site yet
  // (John, 2026-08-04 — he could select neither option, and no key field ever appeared).
  //
  // The flow deadlocked: the server 409s a provider selection with no credential
  // ("this site has no credential for that email provider yet"), so the UI marked every
  // unconnected provider `disabled` — honest about the server's answer. But the key field only
  // rendered once a provider was ACTIVE, so the one screen that installs a credential could
  // only be reached by already having one. On a fresh site the email setup was unreachable.
  //
  // The way out needs no server change and no weakening of that 409: `PUT /credential` names
  // its provider IN THE BODY and has never required it to be the selected one. So a chosen-but-
  // unconnected provider is held HERE, locally, the key field opens for it, and the selection is
  // saved the moment the key lands — at which point the server's precondition is satisfied and
  // the same 409 still guards everything else.
  const [pending, setPending] = useState<string | null>(null);

  // Lists belong to the ACTIVE provider, so they are re-read whenever it changes — never carried
  // over from the previous one, which would offer a Kit form while Mailchimp is selected.
  const loadLists = useCallback((provider: string | null) => {
    setLists(null);
    setListsError(false);
    if (!provider) return;
    fetchLists()
      .then(setLists)
      .catch(() => setListsError(true));
  }, []);

  useEffect(() => {
    let live = true;
    fetchProviders()
      .then((p) => live && setProviders(p))
      .catch(() => undefined);
    fetchConfig()
      .then((c) => {
        if (!live) return;
        setConfig(c);
        loadLists(c.provider);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [loadLists]);

  if (!config || !providers) return <p className="tlr-admin-hint">Loading email settings…</p>;

  const active = providers.find((p) => p.name === config.provider) ?? null;
  // The provider the key field is FOR: the saved one, or the one being connected right now.
  const target = active ?? providers.find((p) => p.name === pending) ?? null;

  // An ESP with no credential is SHOWN with the reason beside it — but it is SELECTABLE, because
  // selecting it is how an operator gets to the field that installs the credential. It was
  // `disabled` before, on the reasoning that the save would be refused; the save is refused, but
  // choosing is not saving, and making the choice inert closed the only door into the setup
  // (John, 2026-08-04). The hint stays: the row still says what is missing, and the connection
  // line below still says whether anything is installed.
  const providerOptions: SelectOption[] = providers.map((p) => ({
    value: p.name,
    label: p.display_name,
    hint: p.configured ? undefined : "needs a key",
  }));

  const listOptions: SelectOption[] = (lists ?? []).map((l) => ({ value: l.id, label: l.name }));

  // Installed slots, named — so an operator mid-rotation can see WHICH key is where rather than
  // one collapsed fingerprint that silently belongs to whichever slot happened to exist (F-3).
  const installed = config.key_slots
    .map((s) => `${s.slot} ${s.fingerprint}`)
    .join(" · ");

  async function pickProvider(name: string) {
    // The component returns early when `providers` is null, so this cannot fire — but a
    // function DECLARATION is hoisted, so the compiler cannot see that narrowing and was
    // reading `providers.find` below as a possible null dereference (BACKLOG-0122: the two
    // errors the gate never ran to find). Stating the invariant is cheaper than casting past
    // it, and if the guard above ever moves this returns instead of throwing at an operator.
    if (!providers) return;
    setKeyError(null);
    // Choosing an ESP this site has no credential for does NOT hit the server — that PUT is the
    // one the server 409s. Hold the choice, open the key field for it, and save the selection
    // once the key is in (see `saveKey`). Choosing a connected one, or clearing, saves as before.
    const chosen = providers.find((p) => p.name === name);
    if (name && chosen && !chosen.configured) {
      setPending(name);
      setKeyDraft("");
      return;
    }
    setPending(null);
    setSaving(true);
    try {
      // The PUT returns the whole config, so this re-renders from the SERVER's view rather than
      // optimistic local state — a save that silently failed can never leave a selection on screen
      // that is not actually stored. The server also clears the list on a provider change, so the
      // cleared state arrives here as fact rather than as a guess.
      const next = await putProvider(name);
      setConfig(next);
      loadLists(next.provider);
    } finally {
      setSaving(false);
    }
  }

  async function saveKey(clear: boolean) {
    if (!target) return;
    // The provider this save is FOR, captured before the await: the catch below names it, and
    // `target` is what the request actually used — the old message read `active`, which is a
    // different value (null while connecting a new provider) and which the compiler rightly
    // flagged as possibly null (BACKLOG-0122). The operator now always gets a name, and the
    // right one.
    const targetLabel = target.display_name;
    setSaving(true);
    setKeyError(null);
    try {
      // The backend verifies the key against the live provider before the write stands, so a
      // rejection here is the PROVIDER saying no — not a failed save. Saying which it is
      // matters: the operator's next move is different for each.
      let next = await putCredential(target.name, clear ? "" : keyDraft.trim(), slot);
      setKeyDraft("");
      // The key just landed for a provider that was only PENDING, so the server's precondition
      // is now satisfied and the selection can be saved — the second half of breaking the
      // deadlock. Only on a real key: clearing one must not select anything.
      if (!clear && pending && !active) {
        next = await putProvider(target.name);
        setPending(null);
      }
      setConfig(next);
      // A new key can see a different set of lists, so they are re-read rather than kept.
      loadLists(next.provider);
      const refreshed = await fetchProviders();
      setProviders(refreshed);
    } catch {
      setKeyError(
        clear
          ? "Could not remove the key — try again."
          : `${targetLabel} did not accept that key.`,
      );
    } finally {
      setSaving(false);
    }
  }

  async function pickList(listRef: string) {
    setSaving(true);
    try {
      setConfig(await putDefaultList(listRef));
    } finally {
      setSaving(false);
    }
  }

  async function pickCheckoutList(listRef: string) {
    setSaving(true);
    try {
      setConfig(await putCheckoutList(listRef));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Stack gap="medium">
      <Select
        label="Email provider"
        mode="select"
        placeholder="— choose —"
        options={providerOptions}
        value={config.provider ?? pending ?? ""}
        disabled={saving}
        onChange={pickProvider}
      />

      {/* The list picker only exists once there is a provider to read lists FROM. Rendering an
          empty, disabled list field beforehand would be chrome that carries no information
          (PQ-2) and invites a click that cannot do anything. */}
      {active ? (
        <>
          <Select
            label={`${active.display_name} ${active.target_noun}`}
            mode="select"
            placeholder="— choose —"
            options={listOptions}
            value={config.default_list_ref ?? ""}
            disabled={listsError || saving}
            onChange={pickList}
          />
          {/* EMAIL-F3 — where a BUYER goes. Null = the signup list above, and the hint under it
              names the one consequence this control cannot show (PQ-26, BACKLOG-0176
              AC-0176.9): the provider's own confirmation email for whichever list buyers
              land in arrives beside their receipt. Its default copy says "Thanks for signing
              up" to someone who just bought something; the launch step in build-a-site.md
              §1.2 is to set that email's copy, in the provider, on the CHECKOUT list. */}
          <Select
            label="Checkout form (buyers)"
            mode="select"
            // The placeholder IS the fallback, as a selectable value="" row: "buyers join the
            // signup form" is something the owner picks and sees picked, and choosing it
            // writes "" (a clear), never an omission.
            placeholder="— same as the signup form —"
            options={listOptions}
            value={config.checkout_list_ref ?? ""}
            disabled={listsError || saving}
            onChange={pickCheckoutList}
          />
          <p className="tlr-admin-hint">
            A buyer who ticks the checkout consent joins{" "}
            {config.checkout_list_ref
              ? `this ${active.target_noun.toLowerCase()}`
              : `the signup ${active.target_noun.toLowerCase()} above`}
            , and {active.display_name}&rsquo;s own confirmation email for it arrives beside
            their receipt &mdash; set that email&rsquo;s copy in {active.display_name} to
            speak to a buyer, not a subscriber.
          </p>
        </>
      ) : null}

      {/* The key field. `type="password"` so it is not shoulder-read or screenshotted, and it is
          never pre-filled — there is nothing to pre-fill it FROM. Save is gated on input so the
          button cannot submit an empty value as if it were a key; Remove appears only when one is
          actually installed. */}
      {target ? (
        <Stack gap="narrow">
          <Select
            label="Key slot"
            mode="select"
            options={SLOT_OPTIONS}
            value={slot}
            disabled={saving}
            onChange={(v) => setSlot(v as "primary" | "secondary")}
          />
          <TextInput
            label={`${target.display_name} API key`}
            type="password"
            name="esp_key"
            autoComplete="off"
            placeholder={
              config.key_slots.some((s) => s.slot === slot)
                ? "Enter a new key to replace"
                : "Paste the key"
            }
            value={keyDraft}
            onChange={setKeyDraft}
            error={keyError ?? undefined}
          />
          <div className={styles.keyActions}>
            <Button
              type="button"
              variant="solid"
              disabled={saving || keyDraft.trim() === ""}
              onClick={() => saveKey(false)}
            >
              Save key
            </Button>
            {config.key_slots.some((s) => s.slot === slot) ? (
              <Button
                type="button"
                variant="text"
                disabled={saving}
                onClick={() => saveKey(true)}
              >
                Remove
              </Button>
            ) : null}
          </div>
        </Stack>
      ) : null}

      {/* Connection. Shows the provider and the NON-SECRET key id — never the key (ADR-0056 §7).
          "Not connected" is stated plainly rather than left blank. */}
      <p className="tlr-admin-hint">
        Connection:{" "}
        {active
          ? active.display_name
          : target
            ? `${target.display_name} — add its key below to finish connecting`
            : "no provider selected"}
        {installed ? ` · ${installed}` : config.key_id ? ` · key ${config.key_id}` : ""}
        {active ? ` · ${config.configured ? "credential present" : "not connected"}` : ""}
        {listsError
          ? ` · could not read your ${active ? active.target_noun : "list"}s — check this site's credential`
          : ""}
      </p>
    </Stack>
  );
}
