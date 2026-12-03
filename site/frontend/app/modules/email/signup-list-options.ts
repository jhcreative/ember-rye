// The menu for one Signup block's destination picker (BACKLOG-0429). Pure, so it is testable in
// this package's node-only vitest; the component (SignupListPicker.tsx) only renders it.

import type { SelectOption } from "../../components/primitives/Select";
import type { ProviderList } from "./email-api";

/** The provider's lists, by name. The site default is the Select's placeholder row (value ""),
 *  so it is not repeated here. A stored id the provider no longer lists is kept as its own row,
 *  labelled as missing, so the control shows what is actually saved instead of silently reading
 *  "the site's form" (PQ-5). */
export function signupListOptions(
  lists: ProviderList[],
  value: string | null,
): SelectOption[] {
  const options: SelectOption[] = lists.map((l) => ({
    value: l.id,
    label: l.name,
  }));
  if (value && !lists.some((l) => l.id === value)) {
    options.push({ value, label: value, hint: "not found in the provider" });
  }
  return options;
}
