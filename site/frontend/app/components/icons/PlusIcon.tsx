// PlusIcon — the single "add a block" affordance (BLOCKS-09 add-panel). Hand-rolled line
// art on a 16×16 grid, `currentColor` stroke. Decorative (aria-hidden); the host Button
// carries the accessible name via `label`.
export function PlusIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    >
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}
