import type { ComponentType, LazyExoticComponent } from 'react';

/** Widget width on the board (12-column grid on wide screens).
 * S = number tile: a run of 4+ tiles shares one row, split evenly (so a
 *     4-tile or 5-tile row fills the width, like the old boards); shorter
 *     runs sit a quarter wide each so other widgets can fill beside them.
 * Q = a quarter, T = a third, M = a half, W = two-thirds, L = the full width.
 * Narrower screens widen them (see WidgetBoard). */
export type Size = 'S' | 'Q' | 'T' | 'M' | 'W' | 'L';

export const SIZE_LABELS: Record<Size, string> = { S: 'Tile', Q: '¼', T: '⅓', M: '½', W: '⅔', L: 'Full' };
export const SIZE_NAMES: Record<Size, string> = { S: 'Tile', Q: 'Quarter width', T: 'Third width', M: 'Half width', W: 'Two-thirds width', L: 'Full width' };

/** Widget height in board rows: 2 = slim (128px), 3 = short (200px),
 * 4 = medium (272px), 6 = tall (416px). Tiles are always 2. */
export type Height = 2 | 3 | 4 | 6;
export const HEIGHTS: Height[] = [2, 3, 4, 6];
export const HEIGHT_LABELS: Record<Height, string> = { 2: 'Slim', 3: 'Short', 4: 'Medium', 6: 'Tall' };

/** AND of OR-groups of "module:action" strings, e.g.
 * [['billing:view', 'clerk_desk:view'], ['mess_billing:view']] means
 * (billing OR clerk_desk view) AND mess_billing view. Mirrors the backend
 * gate of every endpoint the look reads - the endpoint stays the real guard. */
export type PermRule = string[][];

export type SettingValue = string | number | boolean;

export interface WidgetProps {
  size: Size;
  /** Rows tall (see Height) - widgets show more or less to fit. */
  h: Height;
  settings: Record<string, SettingValue>;
}

/** A per-widget setting shown in edit mode (only numbers so far). */
export interface SettingDef {
  key: string;
  label: string;
  type: 'number';
  min: number;
  max: number;
  default: number;
  suffix?: string;
}

/** What kind of picture a look draws - drives the library's thumbnail. */
export type LookKind = 'number' | 'list' | 'donut' | 'bar' | 'bars' | 'line' | 'meter' | 'gauge' | 'ring' | 'cards' | 'flow' | 'strip' | 'card'
  | 'columns' | 'ranked' | 'diverging' | 'kpis' | 'calendar' | 'map' | 'banner';

export interface LookDef {
  id: string;
  label: string;
  kind: LookKind;
  perm: PermRule;
  sizes: Size[];
  defaultSize: Size;
  /** Heights it can be drawn at (tiles: [2]) and the one it starts at. */
  heights: Height[];
  defaultHeight: Height;
  component: LazyExoticComponent<ComponentType<WidgetProps>>;
  settings?: SettingDef[];
}

export type Category = 'rooms' | 'money' | 'kitchen' | 'stores' | 'manager' | 'security' | 'events';

export interface WidgetDef {
  id: string;
  title: string;
  category: Category;
  description: string;
  looks: LookDef[];
}

export interface LayoutItem {
  id: string;
  widget: string;
  look: string;
  size: Size;
  /** Rows tall; missing/null = the look's default height. */
  h?: Height | null;
  settings?: Record<string, SettingValue>;
}

export interface Layout {
  schema_version: 1;
  items: LayoutItem[];
}

export const MAX_ITEMS = 40;
