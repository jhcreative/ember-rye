// CloseIcon — a small × glyph for the "remove" affordance on an editable chip (BLOCKS-09
// Tags block). Hand-rolled line art on a 16×16 grid, `currentColor` stroke so the host
// Button's tone drives it. Decorative (aria-hidden); the Button carries the name via `label`.
export function CloseIcon({ className }: { className?: string }) {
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
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}
