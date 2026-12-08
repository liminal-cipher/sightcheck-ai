import test from 'node:test';
import assert from 'node:assert/strict';
import {pickSeat, seatAfterCompare} from '../src/widget-copy.js';

test('a pick while comparing sets B, and picking A clears B', () => {
  assert.deepEqual(pickSeat({selected: null, comparison: null, comparing: false}, 4), {selected: 4, comparison: null});
  assert.deepEqual(pickSeat({selected: 4, comparison: null, comparing: false}, 7), {selected: 7, comparison: null});
  assert.deepEqual(pickSeat({selected: 4, comparison: null, comparing: true}, 7), {selected: 4, comparison: 7});
  assert.deepEqual(pickSeat({selected: 4, comparison: 7, comparing: true}, 9), {selected: 4, comparison: 9});
  assert.deepEqual(pickSeat({selected: 4, comparison: 7, comparing: true}, 4), {selected: 4, comparison: null});
});

test('ending a comparison keeps the booking map\'s last published seat', () => {
  assert.equal(seatAfterCompare({selected: 4, comparison: 7}, 7), 7);
  assert.equal(seatAfterCompare({selected: 4, comparison: null}, 4), 4); // A picked again
  assert.equal(seatAfterCompare({selected: 4, comparison: 7}, null), 7); // no host pick known
  assert.equal(seatAfterCompare({selected: 4, comparison: null}, null), 4);
});
