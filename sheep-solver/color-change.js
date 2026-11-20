"use strict";

// Advance the map's XorShift using two 64-bit values split into high/low words.
// The draw uses the high 52 bits of their sum before advancing the state.
function nextRandom(state) {
  const [firstHigh, firstLow, secondHigh, secondLow] = state;
  const lowSum = (firstLow >>> 0) + (secondLow >>> 0);
  const carry = lowSum >= 0x100000000 ? 1 : 0;
  const highSum = (firstHigh + secondHigh + carry) >>> 0;

  const high = firstHigh ^ (firstHigh << 23) ^ (firstLow >>> 9);
  const low = firstLow ^ (firstLow << 23);
  state[0] = secondHigh;
  state[1] = secondLow;
  state[2] = high ^ (high >>> 18) ^ secondHigh ^ (secondHigh >>> 5);
  state[3] = low ^ (low >>> 18) ^ (high << 14) ^ secondLow ^
    (secondLow >>> 5) ^ (secondHigh << 27);

  return highSum * (2 ** -32) + (lowSum >>> 12) * (2 ** -52);
}

// indices are the remaining color-changing tiles in the board's traversal order.
// A picked tile keeps its type in the tray. Only a match triggers this shuffle.
function shuffleDynamic(types, indices, rngState) {
  const result = types.slice();
  const state = rngState.slice();
  if (indices.length > 1) {
    // The game consumes the last draw even when only one position is available.
    for (let i = indices.length - 1; i >= 0; i--) {
      const j = Math.floor(nextRandom(state) * (i + 1));
      const a = indices[i];
      const b = indices[j];
      [result[a], result[b]] = [result[b], result[a]];
    }
  }
  return { types: result, rngState: state };
}

module.exports = { nextRandom, shuffleDynamic };
