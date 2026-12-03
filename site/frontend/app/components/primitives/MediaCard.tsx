import styles from "./MediaCard.module.scss";

// MediaCard — the shared image-grid card (see MediaCard.module.scss for the full "why" and
// what it replaces). Two modes, one look:
//
//   • Interactive (ImagePicker's "Choose Existing" grid, and anywhere else an image is
//     genuinely being SELECTED): pass `onClick` — renders a real `<button role="option">`,
//     hover/active/selected states all apply. The caller owns the surrounding
//     `<ul role="listbox">`/`<li role="none">` wrapper (BACKLOG-0018's fix stays with the
//     caller, since the listbox semantics are a property of the LIST, not the card).
//   • Static (the page Images tab — pure browsing, nothing to select): omit `onClick` —
//     renders a plain, non-interactive `<div>`. No hover highlight, no cursor change: an
//     honest affordance for a surface where clicking does nothing (John, 2026-09-01).
export interface MediaCardImage {
  id: string;
  url: string;
  filename: string;
}

interface MediaCardProps {
  image: MediaCardImage;
  selected?: boolean;
  onClick?: () => void;
  /** Overrides the default `image.filename` tooltip — e.g. ImagePicker's collapsed
   *  single-image view wants "Selected — click to choose a different image" instead. */
  title?: string;
}

export function MediaCard({ image, selected, onClick, title }: MediaCardProps) {
  const className = [styles.card, onClick ? styles.interactive : "", selected ? styles.selected : ""]
    .filter(Boolean)
    .join(" ");

  const content = (
    <>
      <img className={styles.thumb} src={image.url} alt="" />
      <span className={styles.name}>{image.filename}</span>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        role="option"
        aria-selected={selected}
        className={className}
        onClick={onClick}
        title={title ?? image.filename}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={className} title={title ?? image.filename}>
      {content}
    </div>
  );
}
