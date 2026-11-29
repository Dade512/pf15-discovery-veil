import { test } from "node:test";
import assert from "node:assert/strict";
import { installStub } from "./_stub.mjs";

const SETTINGS = { perceptionEnabled: true, spellcraftEnabled: true, debugLogging: false };
let stub = installStub({ settings: SETTINGS });
globalThis.foundry.applications.api.ApplicationV2 = class {};
const checks = await import("../scripts/passive-checks.mjs");
const state = await import("../scripts/state.mjs");

const pc = (id, name, owner, skills) => ({
  id, name, hasPlayerOwner: true, system: { skills },
  testUserPermission: (u, lvl) => (lvl === "OWNER") && (u.id === owner)
});
const npc = (id, name, rollSkill) => ({
  id, name, hasPlayerOwner: false, system: { skills: {} }, testUserPermission: () => false, rollSkill
});

/** A fresh stub with scene S holding the given tokens. */
function fresh(tokens, opts = {}) {
  stub = installStub({ settings: SETTINGS, ...opts });
  globalThis.foundry.applications.api.ApplicationV2 = class {};
  globalThis.canvas = { tokens: { placeables: [] }, scene: { id: "S" } };
  const scenes = { S: { id: "S", tokens } };
  game.scenes = { get: id => scenes[id] ?? null };
  return stub;
}

const oswald = pc("aO", "Oswald", "u1", { per: { mod: 4 } });
const pants = pc("aP", "Pants", "u2", { per: { mod: 3 } });

test("seedPerceptionDC on a non-active GM rolls nothing and stores nothing", async () => {
  let calls = 0;
  const hider = npc("aH", "Goblin", async () => { calls++; return { rolls: [JSON.stringify({ total: 14 })] }; });
  fresh([{ id: "H", actor: hider }], { activeGMId: "gm2" });
  const before = JSON.stringify(game.settings.get("pf15-discovery-veil", "privateStore"));
  const dc = await checks.seedPerceptionDC({ sceneId: "S", tokenId: "H" }, { id: "H", name: "Goblin", actor: hider }, { typeDC: false });
  assert.equal(dc, null);
  assert.equal(calls, 0);
  assert.equal(JSON.stringify(game.settings.get("pf15-discovery-veil", "privateStore")), before);
  assert.ok(stub.notes.some(n => n.level === "info" && n.key === "PF15DV.Notify.PassiveNotActiveGM"));
});

test("seedPerceptionDC stores the rolled Stealth and spots the passive watcher", async () => {
  let opts = null;
  const hider = npc("aH", "Goblin", async (key, o) => { opts = [key, o]; return { rolls: [JSON.stringify({ total: 14 })] }; });
  fresh([{ id: "H", actor: hider }, { id: "O", actor: oswald }, { id: "P", actor: pants }]);
  await state.markUndetected("S", "H");
  const dc = await checks.seedPerceptionDC({ sceneId: "S", tokenId: "H" }, { id: "H", name: "Goblin", actor: hider }, { typeDC: false });
  assert.deepEqual(opts, ["ste", { skipDialog: true, chatMessage: false }]);
  assert.equal(dc, 14);
  assert.equal(state.getHiddenPerceptionDC("S", "H"), 14);
  const by = stub.registry().perception["S:H"].spottedBy;
  assert.equal(by.u1.source, "passive");
  assert.equal(by.u2, undefined);
  assert.ok(stub.notes.some(n => n.key === "PF15DV.Notify.PassivePerception"));
});

test("seedPerceptionDC with no Stealth total stores no DC", async () => {
  const hider = npc("aH", "Goblin", async () => undefined);
  fresh([{ id: "H", actor: hider }, { id: "O", actor: oswald }]);
  await state.markUndetected("S", "H");
  const dc = await checks.seedPerceptionDC({ sceneId: "S", tokenId: "H" }, { id: "H", name: "Goblin", actor: hider }, { typeDC: false });
  assert.equal(dc, null);
  assert.equal(state.getHiddenPerceptionDC("S", "H"), null);
  assert.ok(stub.notes.some(n => n.level === "info" && n.key === "PF15DV.Notify.NoStealthDC"));
});

test("runPerceptionPassive skips an already-spotted user", async () => {
  fresh([{ id: "H", actor: npc("aH", "Goblin") }, { id: "O", actor: oswald }]);
  await state.markUndetected("S", "H");
  await state.markSpotted("S", "H", "u1", { source: "perception" });
  await state.setHiddenPerceptionDC("S", "H", 14);
  await checks.runPerceptionPassive({ sceneId: "S", tokenId: "H" });
  assert.equal(stub.registry().perception["S:H"].spottedBy.u1.source, "perception");
});
