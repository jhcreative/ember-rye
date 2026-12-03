import styles from "./ProviderSearch.module.scss";

// THE DIRECTORY'S FIRST LOAD (BACKLOG-0550, PQ-33). Six cards in the real `.list` and `.card` boxes
// (the 4:5 portrait, a name bar, two tag bars), so the cards that replace them land where they
// stood instead of pushing the footer a screen down (CLS 0.78 on Ember & Rye's People before). The
// skeleton is hidden from assistive tech; one visually hidden status line speaks for it. It shows
// only after 150ms and ripples slowly in CSS (ProviderSearch.module.scss), still under reduced
// motion. The count is a guess at the count, never at the shape.

/** How many skeleton cards the first load draws: two rows of the desktop grid. */
export const SKELETON_CARDS = 6;

export function ProviderSkeleton() {
  return (
    <div className={styles.skeletonRegion} aria-busy="true">
      <p className={styles.visuallyHidden} role="status">
        Loading the directory.
      </p>
      <ul className={`${styles.list} ${styles.skeleton}`} aria-hidden="true">
        {Array.from({ length: SKELETON_CARDS }, (_, i) => (
          <li key={i}>
            <div className={styles.card}>
              <div className={styles.portrait} />
              <div className={styles.body}>
                <span className={`${styles.bar} ${styles.barName}`} />
                <span className={`${styles.bar} ${styles.barTag}`} />
                <span className={`${styles.bar} ${styles.barTag}`} />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The directory's count, portaled into the page's h1 and shown in the sticky header. A hidden ", "
 * so the h1 reads "The People, 9" rather than "The People9" to a screen reader, a crawler or a
 * copy-paste (BACKLOG-0553, PE1). The pill itself is unchanged.
 */
export function CountBadge({ count }: { count: number }) {
  return (
    <span className={styles.countBadge}>
      <span className={styles.visuallyHidden}>, </span>
      {count}
    </span>
  );
}
