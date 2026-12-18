// Categorical hues for things with no order (teams, indicator types), so each one is
// recognisable at a glance. These are not status colours: the palette in index.css
// (--c1..--c4) leaves out green, amber and red until water-quality thresholds exist.
const TONES = 4;

// Ids are UUIDs, so the tone comes from the id's rank among all ids of the same kind,
// sorted: the colour stays put whatever order a list arrives in, and the first four
// get distinct hues. An id missing from the list falls back to tone 1.
export function toneIndex(id, allIds = []) {
  const rank = allIds.map(String).sort().indexOf(String(id));
  return rank < 0 ? 1 : (rank % TONES) + 1;
}

// CSS class that sets --tone, --tone-tint and --tone-ink for the element and its children
export const toneClass = (id, allIds) => `tone-${toneIndex(id, allIds)}`;

// the hue itself, for SVG stroke/fill props
export const toneColor = (id, allIds) => `var(--c${toneIndex(id, allIds)})`;
