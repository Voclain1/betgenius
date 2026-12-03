/**
 * Whether readers see a pick's confidence figure.
 *
 * Owner's direction, 3 Dec 2026: hidden. The number was not useful to readers
 * and fought the front-page order (administrator pins and marquee clubs lead
 * whatever their number). Confidence is still computed, stored and used
 * internally (curation floors, ranking ties, admin screens); only its display
 * on public pages, metadata and the public predictions API is switched off.
 * Pure and client-safe.
 */
export const SHOW_PUBLIC_CONFIDENCE = false;
