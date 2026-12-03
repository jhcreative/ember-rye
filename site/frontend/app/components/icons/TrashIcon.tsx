// TrashIcon — the first glyph for an icon Button (the block "Remove"). Hand-rolled line
// art on a 16×16 grid, `currentColor` stroke so the Button's tone (danger → red) drives
// it. Decorative (aria-hidden); the host Button carries the accessible name via `label`.
export function TrashIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* lid */}
      <path d="M2.5 4h11" />
      {/* handle */}
      <path d="M6 4V2.8a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8V4" />
      {/* can body */}
      <path d="M4 4l.6 8.5a1.2 1.2 0 0 0 1.2 1.1h4.4a1.2 1.2 0 0 0 1.2-1.1L12 4" />
      {/* ribs */}
      <path d="M6.6 6.6v4.4M9.4 6.6v4.4" />
    </svg>
  );
}
