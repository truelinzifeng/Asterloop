import { materials, type MaterialGroup } from './accountMaterials';

export interface OwnedServant {
  id: number;
  name: string;
  class: string;
  collection_no: number | null;
  rarity: number | null;
  bond_level: number | null;
  bond_limit: number | null;
  level: number | null;
  np: number | null;
  skills: (number | null)[];
}

export interface AccountSnapshot {
  region: 'CN' | 'JP';
  importedAt: string;
  servants: OwnedServant[];
  items: { id: number; count: number }[];
}

export function matchesOwnership(
  row: OwnedServant | undefined,
  onlyOwned: boolean,
  hideFull: boolean,
) {
  if (!row) return !onlyOwned;
  return !(
    hideFull &&
    row.bond_limit != null &&
    row.bond_limit > 0 &&
    row.bond_level != null &&
    row.bond_level >= row.bond_limit
  );
}

// Missing data always sorts last, including when sorting ascending.
export function compareBond(
  a: OwnedServant | undefined,
  b: OwnedServant | undefined,
  ascending: boolean,
) {
  const x = a?.bond_level;
  const y = b?.bond_level;
  if (x == null || y == null) return Number(x == null) - Number(y == null);
  return ascending ? x - y : y - x;
}

export function materialInfo(id: number, name?: string) {
  const fallback = materials[id];
  const label = name || fallback?.[0] || '#' + id;
  let group: MaterialGroup = fallback?.[1] ?? 'other';
  if (!fallback) {
    if (/梦火|夢火|圣杯|聖杯|传承结晶|伝承結晶/.test(label)) group = 'special';
    else if (/银棋|金像|ピース|モニュメント/.test(label)) group = 'piece';
    else if (/秘石$/.test(label)) group = 'secret';
    else if (/魔石$/.test(label)) group = 'magic';
    else if (/[辉輝]石$/.test(label)) group = 'gem';
  }
  return { label, group };
}
