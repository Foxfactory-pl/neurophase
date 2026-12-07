import type { GameConfig } from './config';
import type { PaletteId } from './blockStyle';

/**
 * Game modes.
 *
 * A mode describes *what* is being played: how many players, how the screen is
 * laid out, the board size and any rule overrides on top of CONFIG. main.ts
 * picks a mode from the menu and builds the session from it; Game itself only
 * ever sees the resolved rules for one board.
 *
 * - crosstalk: battle. Two classic-size Games, one per player, drawn side by side;
 *   rows cleared on one board rain onto the other (see battle.ts).
 * - coop:  one Game on a wider, taller shared board (classic + 4 columns, + 2 rows)
 *   with one spawn point and one active piece per player; each player's pieces use
 *   that player's palette (PlayerSlot.palette). Score, level and overdrive are shared.
 */

export type ModeId = 'classic' | 'crosstalk' | 'coop';

/** single = one player; multi = local multiplayer on one device */
export type ModeCategory = 'single' | 'multi';

/**
 * How players map onto boards and the screen:
 * - solo:   one player, one board
 * - split:  one board per player, screen divided between them
 * - shared: several players on the same board
 */
export type ModeLayout = 'solo' | 'split' | 'shared';

export type { PaletteId };

export interface PlayerSlot {
  /** 0-based; also the index passed with input actions */
  index: number;
  palette: PaletteId;
}

/** Rule overrides a mode may apply. Board size lives on the mode itself. */
export type ModeRules = Partial<Omit<GameConfig, 'boardW' | 'boardH'>>;

export interface GameMode {
  id: ModeId;
  /** menu label */
  name: string;
  category: ModeCategory;
  layout: ModeLayout;
  players: PlayerSlot[];
  /** size of each board in this mode */
  board: { w: number; h: number };
  rules: ModeRules;
  /** whether results go to the (single-player) leaderboard */
  ranked: boolean;
  /** false while a mode is declared but not implemented; hidden from menus */
  available: boolean;
}

const SOLO: PlayerSlot[] = [{ index: 0, palette: 'default' }];
const DUO: PlayerSlot[] = [
  { index: 0, palette: 'player1' },
  { index: 1, palette: 'player2' },
];

export const MODES: Record<ModeId, GameMode> = {
  classic: {
    id: 'classic',
    name: 'CLASSIC',
    category: 'single',
    layout: 'solo',
    players: SOLO,
    board: { w: 10, h: 20 },
    rules: {},
    ranked: true,
    available: true,
  },
  coop: {
    id: 'coop',
    name: 'CO-OP',
    category: 'multi',
    layout: 'shared',
    players: DUO,
    board: { w: 14, h: 22 },
    rules: {},
    ranked: false,
    available: true,
  },
  crosstalk: {
    id: 'crosstalk',
    name: 'CROSSTALK',
    category: 'multi',
    layout: 'split',
    players: DUO,
    board: { w: 10, h: 20 },
    rules: {},
    ranked: false,
    available: true,
  },
};

export const DEFAULT_MODE: ModeId = 'classic';

export function getMode(id: string | undefined): GameMode | undefined {
  return id && id in MODES ? MODES[id as ModeId] : undefined;
}

/** Playable modes in a category, in declaration order (drives future mode-select menus). */
export function modesIn(category: ModeCategory): GameMode[] {
  return Object.values(MODES).filter((m) => m.category === category && m.available);
}
