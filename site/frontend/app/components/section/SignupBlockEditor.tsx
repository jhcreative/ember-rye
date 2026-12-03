// Signup block editor (ECOM-FRESH-M1b).
//
// PQ-23: the body previews as its PUBLISHED composition, not a form-of-a-form — image,
// headline, copy and button all ONE block, left/right by the image's chosen side, exactly
// the CTA Stay's own primary card (PanelBlockEditor, John 2026-08-13) rather than a
// lookalike built separately: same white `.card`, same image-beside-content ROW with the
// image on whichever side it is placed, same left-justified column. What differs is only
// what a signup block actually carries — a field+button row instead of a trigger label,
// and a Redirect setting instead of a drawer. Before this the image sat BELOW the centred
// heading/copy instead of beside them, in a plain unbordered strip — the "this looks like
// shit" report (John, 2026-08-13) was this block never having received the same pass.
//
// The destination (BACKLOG-0429): empty is the site's signup form (the Site tab's setting); a
// block may name its own, as the Rockstar wholesale page does. The module that holds the provider
// key supplies a by-name picker through the registry (core names no module, ADR-0047); without
// one, a plain id field.
//
// The owner's notice (BACKLOG-0431): one box, "Email me when someone signs up". The address it goes
// to is a server setting, so the email module supplies the line that names it, through the same
// registry seam; without the module the box shows alone. Unticked writes null, which the block
// stores as no `notify_owner` at all (T-1).
//
// BACKLOG-0441: an author sees the block's list read-only. Setting or changing it is editor-tier
// on the server; keeping, moving or removing the block is not.

import { useId } from "react";

import { moduleRegistry } from "../../modules";
import { AdminSurface } from "../../modules/AdminSurface";
import { Checkbox, Label, Stack, TextInput, Value } from "../primitives";
import { mayEditEditorFields, useViewerRole } from "../../lib/viewer-role";
import { CtaFrameImageControl } from "./CtaFrameFields";
import { type SignupBlock } from "../../lib/section/signup";

import styles from "./SignupBlockEditor.module.scss";

// The registry is a build-time constant, so the picker is resolved once at module scope.
const ListPicker =
  Object.values(moduleRegistry).find((entry) => entry.SignupListPicker)?.SignupListPicker ?? null;
const NotifyAddress =
  Object.values(moduleRegistry).find((entry) => entry.SignupNotifyAddress)?.SignupNotifyAddress ??
  null;

interface Props {
  block: SignupBlock;
  onChange: (next: SignupBlock) => void;
}

export function SignupBlockEditor({ block, onChange }: Props) {
  const set = (patch: Partial<SignupBlock>) => onChange({ ...block, ...patch });
  const notifyId = useId();
  const role = useViewerRole();

  return (
    <Stack gap="medium">
      <div className={styles.card}>
        {/* Image left/right of the whole content column — mirrors PanelBlockEditor's
            `.preview`/`.content` split, and reads the same `data-side` off the placement
            the shared image control already carries. */}
        <div
          className={styles.preview}
          data-side={block.image?.placement === "float-right" ? "right" : "left"}
        >
          <CtaFrameImageControl
            image={block.image ?? null}
            onChange={(image) => set({ image })}
          />
          <div className={`${styles.content} tlr-wb-preview`}>
            <input
              className={styles.heading}
              value={block.title ?? ""}
              onChange={(e) => set({ title: e.target.value })}
              placeholder="Join the list"
              aria-label="Signup title"
            />
            <input
              className={styles.body}
              value={block.description ?? ""}
              onChange={(e) => set({ description: e.target.value || null })}
              placeholder="One email a month. Unsubscribe any time."
              aria-label="Signup copy"
            />
            {/* Field + button on ONE line — the on-site row, shown disabled because this is a
                preview, not a live form. A working input here would invite the author to sign
                themselves up. */}
            <div className={styles.row}>
              <input
                className={styles.field}
                type="email"
                placeholder="you@example.com"
                disabled
                aria-hidden="true"
                tabIndex={-1}
              />
              <input
                className={styles.submit}
                value={block.submit_label ?? ""}
                onChange={(e) => set({ submit_label: e.target.value })}
                placeholder="Sign up"
                aria-label="Button label"
              />
            </div>
          </div>
        </div>
      </div>

      {/* The optional second link, in its own card — the same family as the primary card
          above rather than a bare labelled field floating under it. Absent → the block
          confirms in place, and that confirmation says "check your inbox", because the
          subscriber genuinely is not subscribed yet (ADR-0056 §9). "Redirect" + a "URL"
          placeholder carry the whole meaning between them, so the explanatory hint that
          used to sit under this field is gone — it restated what the label and placeholder
          already say (John, 2026-07-31, PQ-2). */}
      <div className={styles.card}>
        <TextInput
          label="Redirect"
          name="redirect_url"
          placeholder="URL"
          value={block.redirect_url ?? ""}
          onChange={(v: string) => set({ redirect_url: v || null })}
        />
        {/* Where THIS block's signups go. Empty = the site's signup form. Choosing it is
            editor-tier (BACKLOG-0441: a public form's subscribers go where an editor says), so
            an author sees where it goes and no control the server would refuse. */}
        {!mayEditEditorFields(role) ? (
          <div className="tlr-admin-field-stack">
            <Label>Signup list</Label>
            <Value variant="readonly">{block.list_ref ?? "The site’s signup form"}</Value>
          </div>
        ) : ListPicker ? (
          <AdminSurface>
            <ListPicker
              value={block.list_ref ?? null}
              onChange={(list_ref) => set({ list_ref })}
            />
          </AdminSurface>
        ) : (
          <TextInput
            label="Form or list id"
            name="list_ref"
            placeholder="Site's signup form"
            value={block.list_ref ?? ""}
            onChange={(v: string) => set({ list_ref: v.trim() || null })}
          />
        )}
        {/* Whether the owner hears about each signup here, and where it goes. */}
        <Checkbox
          id={notifyId}
          label="Email me when someone signs up"
          value={block.notify_owner === true}
          onChange={(next) => set({ notify_owner: next || null })}
        />
        {NotifyAddress ? (
          <AdminSurface>
            <NotifyAddress />
          </AdminSurface>
        ) : null}
      </div>
    </Stack>
  );
}
