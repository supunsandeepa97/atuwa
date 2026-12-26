// The Atuwa mark: a round store with one grain kept inside.
// Drawn in the current text colour, so it follows the theme like any icon.
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="64 64 384 384" aria-hidden="true" className="shrink-0">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M256 84 A172 172 0 0 1 428 256 L428 396 Q428 428 396 428 L256 428 A172 172 0 0 1 256 84 Z M190.9 321.1 A92 40 -45 0 1 321.1 190.9 A92 40 -45 0 1 190.9 321.1 Z"
      />
    </svg>
  );
}

/**
 * The app icon (indigo tile, gold mark) as drawn in the tab strip's corner. The brand colours are the
 * logo's own; like any logo they stay the same in light and dark.
 */
export function BrandIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" className="shrink-0" data-testid="brand-icon">
      <rect width="512" height="512" rx="112" fill="#14213D" />
      <path
        transform="translate(-4 -4)"
        fill="#FFB23E"
        fillRule="evenodd"
        d="M256 84 A172 172 0 0 1 428 256 L428 396 Q428 428 396 428 L256 428 A172 172 0 0 1 256 84 Z M199.4 312.6 A80 54 -45 0 1 312.6 199.4 A80 54 -45 0 1 199.4 312.6 Z"
      />
    </svg>
  );
}
