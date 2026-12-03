// Email module — one Signup block's destination list (BACKLOG-0429).
//
// The same `/lists` read the Site tab's signup picker uses, so the author picks a form BY NAME and
// never types an opaque id; the key stays server-side (ADR-0056 §7). The placeholder row IS the
// default: "the site's signup form" is something the author picks and sees picked, and it writes
// null, which the block stores as no `list_ref` at all.
//
// When the lists cannot be read (no provider, no key, provider unreachable) the picker would be an
// empty menu that reads as "you have no forms" (PQ-5). It becomes a plain id field instead, so a
// stored id stays visible and editable rather than disappearing behind a dead control.

import { useEffect, useState } from "react";

import { Select } from "../../components/primitives/Select";
import { TextInput } from "../../components/primitives/TextInput";
import type { SignupListPickerProps } from "../signup-list-types";

import {
  fetchConfig,
  fetchLists,
  fetchProviders,
  type ProviderList,
  type ProviderOption,
} from "./email-api";
import { signupListOptions } from "./signup-list-options";

export function SignupListPicker({ value, onChange }: SignupListPickerProps) {
  const [lists, setLists] = useState<ProviderList[] | null>(null);
  const [active, setActive] = useState<ProviderOption | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([fetchConfig(), fetchProviders()])
      .then(async ([config, providers]) => {
        const provider =
          providers.find((p) => p.name === config.provider) ?? null;
        if (!provider) throw new Error("no provider");
        const found = await fetchLists();
        if (!live) return;
        setActive(provider);
        setLists(found);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  if (failed) {
    return (
      <TextInput
        label="Form or list id"
        name="list_ref"
        placeholder="Site's signup form"
        value={value ?? ""}
        onChange={(v: string) => onChange(v.trim() || null)}
      />
    );
  }
  if (!lists || !active)
    return <p className="tlr-admin-hint">Loading forms…</p>;

  return (
    <Select
      label={`${active.display_name} ${active.target_noun}`}
      mode="select"
      placeholder={`— the site's signup ${active.target_noun.toLowerCase()} —`}
      options={signupListOptions(lists, value)}
      value={value ?? ""}
      onChange={(v) => onChange(v || null)}
    />
  );
}
