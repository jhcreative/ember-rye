import styles from "./FieldError.module.scss";

// FieldError — the inline validation message under a control. One place so every
// control surfaces errors identically (PQ-4). `id` ties to the control's
// aria-describedby; role="alert" announces it to screen readers (PQ-6). Renders
// nothing when there is no error, so it adds no layout when silent.
interface FieldErrorProps {
  id: string;
  message?: string;
}

export function FieldError({ id, message }: FieldErrorProps) {
  if (!message) return null;
  return (
    <span id={id} role="alert" className={styles.error}>
      {message}
    </span>
  );
}
