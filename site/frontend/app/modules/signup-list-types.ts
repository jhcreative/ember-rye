// BACKLOG-0429 — the Signup block's DESTINATION PICKER seam, kept beside the module contract
// (types.ts) rather than inside it: that file is past the source-length review limit
// (BACKLOG-0233) and may not grow, so a new seam lands in its own file and `ModuleEntry` extends
// it (the listen-row-types.ts precedent).
import type { ComponentType } from "react";

/** A Signup block's own destination. `null` = the site's signup list. */
export interface SignupListPickerProps {
  value: string | null;
  onChange: (next: string | null) => void;
}

export interface ModuleSignupListSeam {
  /**
   * Optional picker for ONE Signup block's destination list, rendered in the Signup block's
   * editor. Core's Signup block may name its own list (`list_ref`); only the module that holds
   * the provider key can list the provider's forms by name, so the module supplies the control
   * and core names no module (ADR-0047). Absent → the editor falls back to a plain id field.
   * Lazy, like `SiteConfig`: it is workbench-only.
   */
  SignupListPicker?: ComponentType<SignupListPickerProps>;
  /**
   * BACKLOG-0431 — optional line beside the Signup block's "Email me when someone signs up" box,
   * naming the address the notice will go to (or saying none is set). The address is a server
   * setting only the email module reads, behind an editor-gated route, so the module supplies the
   * line. Absent → the box shows alone. Lazy, like the picker: it is workbench-only.
   */
  SignupNotifyAddress?: ComponentType;
}
