import { forwardRef, useId, type CSSProperties } from 'react';

import styles from './BusyMark.module.css';

// Copied from design-system/react by design-system/sync.mjs. Edit it there.

type BusyMarkProps = {
  /** Size and colour come from classes, as with an icon: "h-4 w-4 text-amber-400". */
  className?: string;
  /** Pixel size, for places that do not use size classes. */
  size?: number | string;
  style?: CSSProperties;
  /** Only when no visible text says what is loading. */
  'aria-label'?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
};

/** Below this the eyes would be specks, so a button shows the plain shape. */
const EYES_FROM_PX = 24;

function pixelSize(className: string, size?: number | string): number {
  if (size !== undefined) return parseFloat(String(size)) || EYES_FROM_PX;
  const match = /(?:^|\s)(?:h|size)-(\d+(?:\.\d+)?)(?=\s|$)/.exec(className);
  return match ? Number(match[1]) * 4 : EYES_FROM_PX;
}

/**
 * The one "working on it" mark in Seemplify: a soft shape that slowly changes
 * outline. It takes the text colour around it, has no dependencies, animates
 * only transforms, and holds still when the person prefers reduced motion.
 */
export const BusyMark = forwardRef<SVGSVGElement, BusyMarkProps>(function BusyMark({ className = '', size, style, 'aria-label': label }, ref) {
  const maskId = `busy-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const eyes = pixelSize(className, size) >= EYES_FROM_PX;
  const sized = size !== undefined || !/(?:^|\s)(?:h|size)-/.test(className);
  const dimension = size ?? EYES_FROM_PX;
  return (
    <svg
      ref={ref}
      viewBox="0 0 48 48"
      fill="currentColor"
      className={`${styles.mark} ${className}`}
      style={sized ? { width: dimension, height: dimension, ...style } : style}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {eyes ? (
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
          <rect width="48" height="48" fill="#fff" />
          <g className={styles.eyes} fill="#000">
            <rect x="17" y="18" width="4" height="9" rx="2" />
            <rect x="27" y="18" width="4" height="9" rx="2" />
          </g>
        </mask>
      ) : null}
      <g mask={eyes ? `url(#${maskId})` : undefined}>
        <ellipse className={styles.turn} cx="24.5" cy="24" rx="21" ry="16.5" />
        <ellipse className={styles.turnBack} cx="23.5" cy="24" rx="20" ry="17" />
      </g>
    </svg>
  );
});

export default BusyMark;
