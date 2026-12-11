// Chart colours for the dashboard, taken from the approved widget design.
// Categorical hues in fixed order (checked for colour-blind separation on
// adjacent segments, light and dark) - assigned to an entity, never to its
// rank. Orange/amber are reserved for "needs attention" and always come with
// a label or icon, never colour alone.
export const SERIES = ['#257de0', '#00b894', '#6a4ce2', '#ee7fac'] as const;
export const [BLUE, AQUA, VIOLET, MAGENTA] = SERIES;
/** Grey for "the rest" (vacant rooms, earlier periods). A CSS variable so it
 * steps darker in dark mode instead of glaring off a black card. */
export const NEUTRAL = 'var(--viz-neutral)';
/** Light tint of a colour, for the track behind a meter bar (works on light
 * and dark cards alike). */
export const track = (hex: string) => (hex.startsWith('#') ? `${hex}2E` : 'var(--viz-track)');

export const STATUS = {
  act: '#D9480F', actText: 'text-[#B23A0A] dark:text-orange-400',
  watch: '#E8A317', watchText: 'text-[#8A5200] dark:text-amber-300',
  goodText: 'text-[#1E6B34] dark:text-emerald-400',
  /** "Cheaper" / falling in a good direction - blue, not green, per the design. */
  downText: 'text-[#1F4FB8] dark:text-blue-400',
} as const;

/** Against a target where higher is worse (food cost): fine up to the target,
 * "watch" (amber) above it, "act now" (orange) more than 15 points above.
 * The same rule drives the gauge's bands, the colour of the figure and the
 * note under it, so they never disagree. */
export const WATCH_BAND = 15;
export function statusLevel(value: number, target: number): 'act' | 'watch' | 'ok' {
  return value > target + WATCH_BAND ? 'act' : value > target ? 'watch' : 'ok';
}

/** Fill for a value read against a target: the neutral series blue when
 * there's no target or higher isn't worse; amber / orange past it. */
export function statusFill(value: number, target: number | undefined, higherIsWorse: boolean): string {
  if (!higherIsWorse || target === undefined) return BLUE;
  const level = statusLevel(value, target);
  return level === 'act' ? STATUS.act : level === 'watch' ? STATUS.watch : BLUE;
}

// Room states and meals keep one colour each in every look (donut, segmented
// bar, room map). Same values as ROOM_STATE_COLORS in
// src/components/RoomStatusDonut.tsx - copied rather than imported so the
// segmented bar doesn't pull recharts in.
export const ROOM_COLORS = { occupied: BLUE, reserved: AQUA, vacant: NEUTRAL, maintenance: VIOLET } as const;
export const OVERSTAY_COLOR = STATUS.act;
export const MEAL_COLORS: Record<string, string> = { breakfast: BLUE, lunch: AQUA, hitea: VIOLET, dinner: MAGENTA };

/** Payment methods keep one colour each, whatever order they arrive in. */
export function methodColor(method: string): string {
  const m = method.toLowerCase();
  if (m.includes('cash')) return BLUE;
  if (m.includes('online') || m.includes('ag')) return AQUA;
  if (m.includes('bank')) return VIOLET;
  return MAGENTA;
}

/** Text on a filled segment: white on the darker hues, ink on the light ones. */
export const inkOn = (fill: string) => (fill === AQUA || fill === MAGENTA || fill === NEUTRAL ? '#111827' : '#FFFFFF');

/** Level of a figure against a higher-is-worse target, for colouring text. */
export function levelText(value: number, target: number): string {
  const l = statusLevel(value, target);
  return l === 'act' ? STATUS.actText : l === 'watch' ? STATUS.watchText : '';
}
