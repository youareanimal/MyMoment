import assert from "node:assert/strict";
import test from "node:test";
import {
  rowOffsets,
  rowAt,
  windowRange,
  estimateMatchHeight,
} from "../ui/library-window.ts";
test("virtual window skips almost all rows, but includes the final row", () => {
  const offsets = rowOffsets(Array.from({ length: 10000 }, () => 116));
  assert.equal(offsets.at(-1), 1160000);
  assert.deepEqual(windowRange(offsets, 0, 850), [0, 15]);
  const [start, end] = windowRange(offsets, 500000, 850);
  assert.ok(start > 4000 && end - start <= 24);
  assert.equal(windowRange(offsets, offsets.at(-1) - 850, 850)[1], 10000);
  assert.deepEqual(windowRange(offsets, -2000, 850), [0, 0]);
  assert.deepEqual(windowRange(offsets, offsets.at(-1) + 1000, 850), [0, 0]);
});
test("changing expanded and responsive heights keeps exact prefix boundaries", () => {
  const heights = [100, 320, 100, 160, 100],
    offsets = rowOffsets(heights);
  for (let i = 0; i < heights.length; i++)
    assert.equal(rowAt(offsets, offsets[i]), i);
  assert.equal(rowAt(offsets, 419), 1);
  assert.equal(rowAt(offsets, 420), 2);
  assert.ok(
    estimateMatchHeight(20, false, 700, 1, 1, false) >
      estimateMatchHeight(20, false, 1500, 1, 1, false),
  );
  assert.ok(
    estimateMatchHeight(1, true, 1500, 1, 1, false) >
      estimateMatchHeight(0, false, 1500, 1, 1, false),
  );
});
