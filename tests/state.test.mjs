import { test } from "node:test";
import assert from "node:assert/strict";
import { installStub } from "./_stub.mjs";

const state = await import("../scripts/state.mjs");

test("markUndetected records combatantHides", async () => {
  const stub = installStub();
  assert.equal(await state.markUndetected("S1", "T1", { combatantHides: ["c1"] }), true);
  assert.deepEqual(stub.registry().perception["S1:T1"].combatantHides, ["c1"]);
});

test("assertNoSecrets rejects a spellName", () => {
  installStub();
  assert.throws(() => state.assertNoSecrets({ spellcasting: { x: { spellName: "Fireball" } } }));
});

test("identity keeps a copy of its mechanics", async () => {
  installStub();
  const mechanics = { attacks: [{ attack: { total: 23, natural: 20, isCrit: false }, critConfirm: null, damage: [], critDamage: [] }], save: null };
  assert.equal(await state.setHiddenSpellIdentity("c1", { spellName: "Fireball", mechanics }), true);
  mechanics.attacks[0].attack.total = 1;
  assert.equal(state.getHiddenSpellIdentity("c1").mechanics.attacks[0].attack.total, 23);
});

test("mechanics is a forbidden public key", () => {
  installStub();
  assert.throws(() => state.assertNoSecrets({ spellcasting: { x: { mechanics: {} } } }));
});

test("no active GM: identity is neither stored nor read", async () => {
  installStub({ activeGMId: null });
  assert.equal(await state.setHiddenSpellIdentity("c1", { spellName: "Fireball" }), false);
  assert.equal(state.getHiddenSpellIdentity("c1"), null);
});

test("markSpotted keeps passive and affected, maps unknown to manual", async () => {
  const stub = installStub();
  await state.markUndetected("S1", "T1");
  await state.markSpotted("S1", "T1", "u1", { source: "passive" });
  await state.markSpotted("S1", "T1", "u2", { source: "affected" });
  await state.markSpotted("S1", "T1", "u3", { source: "x" });
  const by = stub.registry().perception["S1:T1"].spottedBy;
  assert.deepEqual([by.u1.source, by.u2.source, by.u3.source], ["passive", "affected", "manual"]);
});

test("markIdentified keeps passive, maps affected to manual", async () => {
  const stub = installStub();
  await state.markMasked("c1");
  await state.markIdentified("c1", "u1", { source: "passive" });
  await state.markIdentified("c1", "u2", { source: "affected" });
  const by = stub.registry().spellcasting.c1.identifiedBy;
  assert.deepEqual([by.u1.source, by.u2.source], ["passive", "manual"]);
});

test("identity keeps the caster ref", async () => {
  installStub();
  await state.setHiddenSpellIdentity("c1", { spellName: "X", casterSceneId: "S", casterTokenId: "T" });
  const id = state.getHiddenSpellIdentity("c1");
  assert.deepEqual([id.casterSceneId, id.casterTokenId], ["S", "T"]);
});

test("identity keeps the cast-time perceivers: a list, null for everyone, absent when unknown", async () => {
  installStub();
  await state.setHiddenSpellIdentity("c1", { spellName: "X", perceivers: ["u2", 7, "u1"] });
  await state.setHiddenSpellIdentity("c2", { spellName: "Y", perceivers: null });
  await state.setHiddenSpellIdentity("c3", { spellName: "Z" });
  assert.deepEqual(state.getHiddenSpellIdentity("c1").perceivers, ["u2", "u1"]);
  assert.equal(state.getHiddenSpellIdentity("c2").perceivers, null);
  assert.equal(state.getHiddenSpellIdentity("c3").perceivers, undefined);
});
