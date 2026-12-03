import { Button, TextInput, Pointer } from "../primitives";
import { CloseIcon } from "../icons/CloseIcon";
import {
  addRow,
  addValue,
  moveRow,
  removeRow,
  removeValue,
  updateRow,
  updateValue,
  valueHrefError,
  type FactsBlock,
} from "../../lib/section/facts-block";
import { useRowFocus } from "./use-row-focus";

// FactsBlockEditor (BACKLOG-0506): label and value rows, each row a card. The label sits beside
// the row's arrange controls (the FAQ editor's up, down and remove, PQ-24); under it, one line per
// value: its text and an optional link, checked as the author types by the shared href rule
// (safeHrefClient, core/href.py's mirror), so a refused link says why under its own field.
export function FactsBlockEditor({
  block,
  onChange,
}: {
  block: FactsBlock;
  onChange: (block: FactsBlock) => void;
}) {
  const rows = block.rows ?? [];
  // Rows keyed by a stable id, and focus kept on the row a move or remove acted on (m-2).
  const focus = useRowFocus(rows.length, ":scope > .tlr-add-item");
  return (
    <div className="tlr-facts-editor" ref={focus.listRef}>
      {rows.map((row, i) => (
        <div
          key={focus.keys[i]}
          ref={focus.rowRef(focus.keys[i])}
          className="tlr-facts-editor-row"
          role="group"
          aria-label={`Row ${i + 1}`}
        >
          <div className="tlr-facts-editor-row-head">
            <TextInput
              label="Label"
              value={row.label}
              maxLength={80}
              onChange={(next) =>
                onChange(updateRow(block, i, { ...row, label: next }))
              }
              placeholder="Metals"
            />
            <div
              className="tlr-facts-editor-arrange"
              role="group"
              aria-label="Arrange row"
            >
              <Button
                variant="icon"
                label="Move row up"
                disabled={i === 0}
                icon={<Pointer direction="up" />}
                onClick={() => {
                  focus.moved(i, "up");
                  onChange(moveRow(block, i, "up"));
                }}
              />
              <Button
                variant="icon"
                label="Move row down"
                disabled={i === rows.length - 1}
                icon={<Pointer direction="down" />}
                onClick={() => {
                  focus.moved(i, "down");
                  onChange(moveRow(block, i, "down"));
                }}
              />
              <Button
                variant="icon"
                label="Remove row"
                icon={<CloseIcon />}
                onClick={() => {
                  focus.removed(i);
                  onChange(removeRow(block, i));
                }}
                className="tlr-facts-editor-remove"
              />
            </div>
          </div>
          {row.values.map((value, j) => (
            <div key={j} className="tlr-facts-editor-value">
              <TextInput
                label="Value"
                value={value.text}
                maxLength={200}
                onChange={(next) =>
                  onChange(
                    updateRow(
                      block,
                      i,
                      updateValue(row, j, { ...value, text: next }),
                    ),
                  )
                }
                placeholder="18k yellow gold"
              />
              <TextInput
                label="Link"
                value={value.href ?? ""}
                error={valueHrefError(value)}
                onChange={(next) =>
                  onChange(
                    updateRow(
                      block,
                      i,
                      updateValue(row, j, { ...value, href: next || null }),
                    ),
                  )
                }
                placeholder="/tags/gold or https://…"
              />
              <Button
                variant="icon"
                label="Remove value"
                disabled={row.values.length <= 1}
                icon={<CloseIcon />}
                onClick={() =>
                  onChange(updateRow(block, i, removeValue(row, j)))
                }
                className="tlr-facts-editor-remove"
              />
            </div>
          ))}
          <Button
            variant="text"
            className="tlr-add-item"
            onClick={() => onChange(updateRow(block, i, addValue(row)))}
          >
            Add value
          </Button>
        </div>
      ))}
      <Button
        variant="text"
        className="tlr-add-item"
        onClick={() => onChange(addRow(block))}
      >
        Add row
      </Button>
    </div>
  );
}
