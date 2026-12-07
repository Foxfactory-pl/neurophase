/**
 * Block look: colour + animated texture, picked at random per piece.
 *
 * Normal blocks (tiers 0–2) draw from a cool palette (cyan → blue → violet);
 * special blocks (tier 3, "exotic") use warm shades only, so they read as
 * different at a glance; the shape-shifting anomaly (tier 4) is acid green.
 * Colours are indices into BLOCK_PALETTE.
 */
export const NORMAL_COLORS = [
  '#3fd8e8', // ice cyan
  '#22a8c0', // deep teal
  '#5fe0c4', // aqua mint
  '#7fb2d6', // steel
  '#4a8cff', // electric blue
  '#3a62e0', // cobalt
  '#8fb0ff', // sky
  '#6f7dff', // periwinkle
  '#6655d6', // indigo
  '#8f72ff', // lavender
  '#a77cf0', // orchid
  '#b48ad8', // plum
  '#8fd0b0', // sage
  '#bcc6ea', // silver mist
] as const;

export const SPECIAL_COLORS = [
  '#ff7a1a', // ember
  '#ffaa2a', // amber
  '#ff5236', // coral
  '#ffd84a', // gold
  '#ff3d2a', // blood orange
] as const;

/** Anomaly (tier 4): acid greens, unlike anything else on the board. */
export const ANOMALY_COLORS = [
  '#a6ff1a', // acid
  '#5cff5c', // toxic
  '#d4ff3a', // chartreuse
] as const;

/** Co-op player 1: blues only. */
export const PLAYER1_COLORS = [
  '#1e90ff', // dodger
  '#3a6dff', // royal
  '#5cc8ff', // azure
  '#2b4fd8', // sapphire
  '#7fa8ff', // cornflower
] as const;

/** Co-op player 2: pinks only. */
export const PLAYER2_COLORS = [
  '#ff4fb8', // hot pink
  '#ff7ccf', // bubblegum
  '#e0389a', // raspberry
  '#ff9fe0', // candy
  '#d65cff', // orchid pink
] as const;

/** Which colour set a piece is drawn from: the default solo palette or a co-op player's. */
export type PaletteId = 'default' | 'player1' | 'player2';

const PALETTE_COLORS: Record<PaletteId, readonly string[]> = {
  default: NORMAL_COLORS,
  player1: PLAYER1_COLORS,
  player2: PLAYER2_COLORS,
};

export const BLOCK_PALETTE: readonly string[] = [...NORMAL_COLORS, ...SPECIAL_COLORS, ...PLAYER1_COLORS, ...PLAYER2_COLORS, ...ANOMALY_COLORS];

/** index of each palette's first colour in BLOCK_PALETTE */
const PALETTE_OFFSET: Record<PaletteId, number> = {
  default: 0,
  player1: NORMAL_COLORS.length + SPECIAL_COLORS.length,
  player2: NORMAL_COLORS.length + SPECIAL_COLORS.length + PLAYER1_COLORS.length,
};
const ANOMALY_OFFSET = NORMAL_COLORS.length + SPECIAL_COLORS.length + PLAYER1_COLORS.length + PLAYER2_COLORS.length;

/** BLOCK_PALETTE indices belonging to a palette (normal tiers only) */
export function paletteRange(p: PaletteId): [number, number] {
  return [PALETTE_OFFSET[p], PALETTE_OFFSET[p] + PALETTE_COLORS[p].length];
}

export const TEXTURES = ['diamond', 'scanline', 'circuit', 'ripple', 'static', 'stripes', 'dots'] as const;

export const SPECIAL_TIER = 3;
export const ANOMALY_TIER = 4;

export interface BlockStyle {
  tier: number;
  /** index into BLOCK_PALETTE */
  color: number;
  /** index into TEXTURES */
  texture: number;
}

export function isSpecialTier(tier: number) {
  return tier === SPECIAL_TIER;
}

export function isAnomalyTier(tier: number) {
  return tier === ANOMALY_TIER;
}

/**
 * Exotics (tier 3) keep the warm special colours and the anomaly (tier 4) its acid
 * greens in every palette so they still read as "different"; everything else comes
 * from the given palette.
 */
export function randomStyle(tier: number, rng: () => number, palette: PaletteId = 'default'): BlockStyle {
  const special = isSpecialTier(tier);
  const anomaly = isAnomalyTier(tier);
  const n = special ? SPECIAL_COLORS.length : anomaly ? ANOMALY_COLORS.length : PALETTE_COLORS[palette].length;
  const pick = Math.min(n - 1, Math.floor(rng() * n));
  const color = special ? NORMAL_COLORS.length + pick : anomaly ? ANOMALY_OFFSET + pick : PALETTE_OFFSET[palette] + pick;
  const texture = Math.min(TEXTURES.length - 1, Math.floor(rng() * TEXTURES.length));
  return { tier, color, texture };
}

/**
 * Board cell encoding (0 = empty). Packs tier (3 bits), colour (6 bits) and
 * texture (3 bits), offset by 1 so every block is non-zero.
 */
export function encodeCell(s: BlockStyle): number {
  return ((s.texture << 9) | (s.color << 3) | s.tier) + 1;
}

export function decodeCell(v: number): BlockStyle {
  const b = v - 1;
  return { tier: b & 7, color: (b >> 3) & 63, texture: (b >> 9) & 7 };
}
