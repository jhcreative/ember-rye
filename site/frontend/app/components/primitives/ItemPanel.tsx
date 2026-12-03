import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "./Button";
import { DeleteButton } from "./DeleteButton";
import { Pointer } from "./Pointer";
import { SidePanel } from "./SidePanel";
import styles from "./ItemPanel.module.scss";

// ItemPanel — the ONE side panel for a gallery item, an image or a film (BACKLOG-0434; John
// 2026-10-16 chose "one film/image panel layout"). Every item edits the same way:
//
//   PINNED (SidePanel's toolbar, PQ-28) — the item as it publishes, then its action row: Change
//     (and Clear, where the picture is optional), Move to top / up / down, Delete. Pinned, so the
//     author reads the result of every keystroke without scrolling back up to see it, which is
//     what the single-column video editor made them do (John: "scrolling down and back up is
//     annoying").
//   SCROLLING — the item's fields, each the panel's full width (PQ-15: TextInput's 300px cap is
//     for a lone field; here a field is a row of the panel).
//
// Move up / down is the keyboard's way to reorder (PQ-10), beside the grid's drag; each move says
// the new place in a live region, as the drag does. The single Video block has no order and no
// delete of its own (the block stack owns both), so `order` and `remove` are optional.

export interface ItemPanelProps {
  open: boolean;
  onClose: () => void;
  /** The panel's title: "Gallery image", "Film", "Video". */
  title: string;
  /** The item as it publishes, drawn by the host. */
  preview: ReactNode;
  /** "Change image", "Change cover", "Add a cover". */
  change: { label: string; onClick: () => void };
  /** "Clear cover" — only where the picture is optional and set. */
  clear?: { label: string; onClick: () => void } | null;
  /** The item's place in its gallery. Absent for a lone item. */
  order?: { position: number; count: number; onMove: (to: number) => void };
  /** "Remove image" — the item's own delete. Absent where the host owns it. */
  remove?: { label: string; onClick: () => void };
  /** The item's fields, in reading order. */
  children: ReactNode;
}

export function ItemPanel({ open, onClose, title, preview, change, clear, order, remove, children }: ItemPanelProps) {
  // The live region speaks only when the place CHANGES under an open panel, never on open.
  const [said, setSaid] = useState("");
  const last = useRef<number | null>(null);
  const position = order?.position ?? null;
  const count = order?.count ?? 0;
  useEffect(() => {
    if (!open) {
      last.current = null;
      setSaid("");
      return;
    }
    if (last.current !== null && position !== null && position !== last.current) {
      setSaid(`Position ${position + 1} of ${count}.`);
    }
    last.current = position;
  }, [open, position, count]);

  const toolbar = (
    <div className={styles.bar}>
      <div className={styles.preview}>{preview}</div>
      <div className={styles.actions}>
        <button type="button" className={styles.link} onClick={change.onClick}>
          {change.label}
        </button>
        {clear ? (
          <button type="button" className={styles.link} onClick={clear.onClick}>
            {clear.label}
          </button>
        ) : null}
        {order || remove ? (
          <span className={styles.tools}>
            {order ? (
              <span className={styles.order} role="group" aria-label="Order">
                {/* At a bound a move is unavailable but keeps the focus it holds (aria-disabled, a
                    no-op click): a native `disabled` dropped focus to the page (review M-2). */}
                <button
                  type="button"
                  className={styles.link}
                  aria-disabled={order.position === 0 || undefined}
                  onClick={() => order.position > 0 && order.onMove(0)}
                >
                  Move to top
                </button>
                <Button
                  variant="icon"
                  type="button"
                  label="Move up"
                  icon={<Pointer direction="up" />}
                  ariaDisabled={order.position === 0}
                  onClick={() => order.onMove(order.position - 1)}
                />
                <Button
                  variant="icon"
                  type="button"
                  label="Move down"
                  icon={<Pointer direction="down" />}
                  ariaDisabled={order.position >= order.count - 1}
                  onClick={() => order.onMove(order.position + 1)}
                />
              </span>
            ) : null}
            {remove ? <DeleteButton label={remove.label} onClick={remove.onClick} /> : null}
          </span>
        ) : null}
      </div>
      <p className={styles.live} role="status">
        {said}
      </p>
    </div>
  );

  return (
    // 520px, not the drawer's 440 (the phone still gets 100vw): a film's link field must read a
    // whole pasted youtube.com/watch URL back (BACKLOG-0379: 405px of text in the value voice), and
    // at 440 the field's content box is 374px. One width for every item, image or film.
    <SidePanel open={open} onClose={onClose} title={title} toolbar={toolbar} panelWidthPx={520}>
      <div className={styles.fields}>{children}</div>
    </SidePanel>
  );
}
