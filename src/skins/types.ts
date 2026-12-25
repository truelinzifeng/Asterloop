/** Reviewed skins bundled with MXU; configuration cannot name external content. */
export const BUILTIN_SKIN_IDS = [
  'default',
  'deepseek',
  'naiwa',
  'gugugaga',
  'bb-dubai',
  'bb-dubai-purple',
] as const;

export type BuiltinSkinId = (typeof BUILTIN_SKIN_IDS)[number];

export const DEFAULT_BUILTIN_SKIN_ID: BuiltinSkinId = 'bb-dubai-purple';

// The blue theme keeps its original saved ID when its display name changes.
export const lunarSkinNames = {
  'bb-dubai': 'settings.skinChaldeaCommand',
  'bb-dubai-purple': 'settings.skinBbDubai',
} as const;

export type LunarSkinId = keyof typeof lunarSkinNames;

export function isLunarSkin(value: unknown): value is LunarSkinId {
  return value === 'bb-dubai' || value === 'bb-dubai-purple';
}

/**
 * Settings labels per skin. Kept as an explicit map because two layouts share
 * saved IDs whose display names changed; a `skin${Id}` formula cannot express that.
 */
export const SKIN_LABEL_KEYS: Record<BuiltinSkinId, string> = {
  default: 'settings.skinDefault',
  deepseek: 'settings.skinDeepseek',
  naiwa: 'settings.skinNaiwa',
  gugugaga: 'settings.skinGugugaga',
  'bb-dubai': 'settings.skinChaldeaCommand',
  'bb-dubai-purple': 'settings.skinBbDubai',
};

/** Missing selections use the configured default, while unknown IDs fall back to the standard interface. */
export function normalizeBuiltinSkinId(value: unknown): BuiltinSkinId {
  if (value === undefined || value === null) return DEFAULT_BUILTIN_SKIN_ID;
  return BUILTIN_SKIN_IDS.find((id) => id === value) ?? 'default';
}

export type SkinDecorSlot = 'tasks' | 'screenshot' | 'logs';
