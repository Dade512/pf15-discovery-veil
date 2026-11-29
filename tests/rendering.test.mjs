import { test } from "node:test";
import assert from "node:assert/strict";
import { installStub } from "./_stub.mjs";

const { onDrawToken, onRefreshToken } = await import("../scripts/rendering.mjs");

const gate = (spottedBy = {}) => ({
  state: "undetected", priorHidden: false, hiddenByModule: true, spottedBy, combatantHides: []
});
const asPlayer = (spottedBy) => installStub({
  isGM: false, userId: "u1", registry: { perception: { "S1:T1": gate(spottedBy) } }
});

/** A hidden token as a player client prepares it on Foundry 13.351: derived alpha 0. */
function hiddenToken({ sourceAlpha = 1 } = {}) {
  return {
    alpha: 1,
    visible: false,
    document: { id: "T1", parent: { id: "S1" }, hidden: true, alpha: 0, _source: { alpha: sourceAlpha } },
    mesh: { visible: false, alpha: 0 }
  };
}

const SPOTTED = { u1: { source: "passive" } };

test("spotted hidden token is drawn opaque, not just visible", () => {
  asPlayer(SPOTTED);
  const t = hiddenToken();
  onDrawToken(t);
  assert.equal(t.visible, true);
  assert.equal(t.mesh.visible, true);
  assert.equal(t.mesh.alpha, 1);
});

test("spotted token keeps the token's own alpha", () => {
  asPlayer(SPOTTED);
  const t = hiddenToken({ sourceAlpha: 0.6 });
  onDrawToken(t);
  assert.equal(t.mesh.alpha, 0.6);
});

test("a mesh refresh that zeroes the alpha is undone", () => {
  asPlayer(SPOTTED);
  const t = hiddenToken();
  onRefreshToken(t, { refreshMesh: true });
  assert.equal(t.mesh.alpha, 1);
});

test("a state refresh is reapplied too", () => {
  asPlayer(SPOTTED);
  const t = hiddenToken();
  onRefreshToken(t, { refreshState: true });
  assert.equal(t.mesh.alpha, 1);
});

test("an unrelated refresh is ignored", () => {
  asPlayer(SPOTTED);
  const t = hiddenToken();
  onRefreshToken(t, { refreshBars: true });
  assert.equal(t.mesh.alpha, 0);
  assert.equal(t.visible, false);
});

test("a player who has not spotted it still cannot see it", () => {
  asPlayer({});
  const t = hiddenToken();
  onDrawToken(t);
  onRefreshToken(t, { refreshVisibility: true, refreshMesh: true });
  assert.equal(t.visible, false);
  assert.equal(t.mesh.alpha, 0);
});

test("the GM client never overrides", () => {
  installStub({ isGM: true, userId: "gm", registry: { perception: { "S1:T1": gate(SPOTTED) } } });
  const t = hiddenToken();
  onDrawToken(t);
  assert.equal(t.visible, false);
  assert.equal(t.mesh.alpha, 0);
});
