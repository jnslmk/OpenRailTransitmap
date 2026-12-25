import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isSheetTallHeight,
  SHEET_COLLAPSE_BELOW,
  sheetDefaultHeight,
  sheetHeightAt,
  sheetMax,
  sheetSettledHeight,
} from './sheet.ts';

test('live drag clamps smoothly between 0 and the sheet ceiling', () => {
  assert.equal(sheetHeightAt(312.6, 696), 313);
  assert.equal(sheetHeightAt(-40, 696), 0);
  assert.equal(sheetHeightAt(900, 696), 696);
});

test('settled height keeps arbitrary positions and collapses only below the floor', () => {
  assert.equal(sheetSettledHeight(217, 696), 217);
  assert.equal(sheetSettledHeight(543, 696), 543);
  assert.equal(sheetSettledHeight(SHEET_COLLAPSE_BELOW, 696), SHEET_COLLAPSE_BELOW);
  assert.equal(sheetSettledHeight(SHEET_COLLAPSE_BELOW - 1, 696), null);
  assert.equal(sheetSettledHeight(0, 696), null);
});

test('sheetMax leaves room for top map controls and never drops below the collapse floor', () => {
  assert.equal(sheetMax(844, 36), 696);
  assert.equal(sheetMax(120, 36), SHEET_COLLAPSE_BELOW);
});

test('default height and tall detection scale with viewport height', () => {
  assert.equal(sheetDefaultHeight(844, 696), 388);
  assert.equal(isSheetTallHeight(520, 844), true);
  assert.equal(isSheetTallHeight(388, 844), false);
});
