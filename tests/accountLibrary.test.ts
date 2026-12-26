import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareBond,
  matchesOwnership,
  materialInfo,
  type OwnedServant,
} from '../src/utils/accountLibrary';

const row = (bond_level: number | null, bond_limit: number | null) =>
  ({ bond_level, bond_limit }) as OwnedServant;

test('picker: ownership and current cap are independent, unknown limits stay visible', () => {
  assert.equal(matchesOwnership(undefined, true, false), false);
  assert.equal(matchesOwnership(undefined, false, true), true);
  assert.equal(matchesOwnership(row(5, 5), true, true), false);
  assert.equal(matchesOwnership(row(10, 11), true, true), true);
  assert.equal(matchesOwnership(row(12, 11), true, true), false);
  assert.equal(matchesOwnership(row(10, null), true, true), true);
});

test('bond sort keeps zero distinct from missing in both directions', () => {
  const list = [row(null, null), row(0, 10), row(8, 10)];
  for (const asc of [true, false]) {
    const sorted = [...list].sort((a, b) => compareBond(a, b, asc));
    assert.deepEqual(
      sorted.map((x) => x.bond_level),
      asc ? [0, 8, null] : [8, 0, null],
    );
    assert.ok(compareBond(undefined, list[1], asc) > 0);
  }
});

test('materials prefer installed names and classify offline', () => {
  assert.deepEqual(materialInfo(6503), { label: '英雄之证', group: 'bronze' });
  assert.deepEqual(materialInfo(6506, '龍の逆鱗'), { label: '龍の逆鱗', group: 'gold' });
  assert.equal(materialInfo(6201).group, 'secret');
  assert.equal(materialInfo(7101).group, 'piece');
  assert.equal(materialInfo(1000).group, 'special');
  assert.equal(materialInfo(123456789).label, '#123456789');
});
