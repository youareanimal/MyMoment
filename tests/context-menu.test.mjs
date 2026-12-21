import assert from "node:assert/strict";
import { test } from "node:test";
import { canPlayRecording, menuFocusIndex, menuPosition, recordingActions } from "../ui/context-menu-model.ts";

const recording = { online: true, hidden: false, issue: "", star: false };

test("recording menus do not offer file, playback, or state changes outside their existing limits", () => {
  assert.deepEqual(recordingActions(recording, true, false), ["play", "show", "star", "organize"]);
  assert.deepEqual(recordingActions({ ...recording, star: true }, true, false), ["play", "show", "unstar", "organize"]);
  assert.deepEqual(recordingActions(recording, false, false), ["play"]);
  assert.deepEqual(recordingActions({ ...recording, online: false }, true, false), ["star", "organize"]);
  assert.deepEqual(recordingActions({ ...recording, issue: "invalid" }, true, false), ["show", "star", "organize"]);
  assert.deepEqual(recordingActions({ ...recording, hidden: true }, true, false), []);
  assert.deepEqual(recordingActions(recording, true, true), ["show", "star", "organize"]);
  assert.deepEqual(recordingActions(recording, false, true), []);
  assert.equal(canPlayRecording({ ...recording, issue: "invalid" }), false);
  assert.equal(canPlayRecording({ ...recording, hidden: true }), false);
});

test("context menus flip at the lower right and clamp even on a small screen", () => {
  const viewport = { left: 0, top: 0, right: 800, bottom: 600 };
  assert.deepEqual(menuPosition(30, 50, 170, 90, viewport), { left: 30, top: 50 });
  assert.deepEqual(menuPosition(795, 595, 170, 90, viewport), { left: 622, top: 502 });
  assert.deepEqual(menuPosition(-4, -5, 170, 90, viewport), { left: 8, top: 8 });
  const tiny = { left: 0, top: 0, right: 92, bottom: 90 };
  assert.deepEqual(menuPosition(91, 86, 76, 74, tiny), { left: 8, top: 8 });
});

test("menu focus wraps and supports Home/End without claiming unrelated keys", () => {
  assert.equal(menuFocusIndex("ArrowDown", 2, 3), 0);
  assert.equal(menuFocusIndex("ArrowUp", 0, 3), 2);
  assert.equal(menuFocusIndex("ArrowUp", -1, 3), 2);
  assert.equal(menuFocusIndex("ArrowDown", -1, 3), 0);
  assert.equal(menuFocusIndex("Home", 2, 3), 0);
  assert.equal(menuFocusIndex("End", 0, 3), 2);
  assert.equal(menuFocusIndex("Escape", 1, 3), undefined);
  assert.equal(menuFocusIndex("ArrowDown", 1, 0), undefined);
});
