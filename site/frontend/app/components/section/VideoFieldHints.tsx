import { charCount } from "../../lib/section/video";

// The video editors' two field hints (0393 cold review), shared by the single player and every
// gallery film, in the editor's hint voice (`.tlr-admin-hint`, as "A gallery holds 12 films.").
//
// CapHint — a field at its bound says what it holds. The field stops there (maxLength), so a
// pasted YouTube description lands cut at the bound; without a word, the cut looks like a fault.
//
// SavedAsHint — the link field holds the whole pasted URL, the block stores only its 11-char id
// (point #4: on a 390 Workbench a Shorts URL scrolls in its field). One line reads back what the
// URL parsed to; a bare id is already its own read-back, so it says nothing then (Tufte).

export function CapHint({ value, max, noun }: { value: string | null | undefined; max: number; noun: string }) {
  return charCount(value) >= max ? (
    <p className="tlr-admin-hint">
      A {noun} holds {max} characters.
    </p>
  ) : null;
}

export function SavedAsHint({ id, draft, parsed }: { id: string; draft: string; parsed: string | null }) {
  return parsed && draft.trim() !== parsed ? (
    <p id={id} className="tlr-admin-hint">
      Saves as {parsed}
    </p>
  ) : null;
}
