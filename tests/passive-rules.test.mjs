import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPOT_SOURCES, IDENTIFY_SOURCES, cleanSource, sourceLabelKey, passiveScore, passiveBeats, stealthTotal,
  sceneWatchers, passivePass, perceivesCaster, affectedWatchers, passiveSummary, isAffectingAction
} from "../scripts/passive-rules.mjs";

const pc = (id, name, owner, skills, hasPlayerOwner = true) => ({
  id, name, hasPlayerOwner, system: { skills },
  testUserPermission: (u, lvl) => (lvl === "OWNER") && (u.id === owner)
});
const users = [{ id: "gm", isGM: true }, { id: "u1", isGM: false }, { id: "u2", isGM: false }];

test("passive boundary", () => {
  assert.equal(passiveBeats(4, 14), true);
  assert.equal(passiveBeats(4, 15), false);
  assert.equal(passiveScore(null), null);
  assert.equal(passiveBeats(4, null), false);
});

test("stealthTotal reads a JSON-string roll and an object roll", () => {
  assert.equal(stealthTotal({ rolls: [JSON.stringify({ total: 14 })] }), 14);
  assert.equal(stealthTotal({ rolls: [{ total: 22 }] }), 22);
  assert.equal(stealthTotal({ rolls: ["not json"] }), null);
  assert.equal(stealthTotal(undefined), null);
});

test("sceneWatchers judges a player on their best PC on the scene", () => {
  const tokens = [
    { id: "O", actor: pc("aO", "Oswald", "u1", { per: { mod: 4 } }) },
    { id: "P", actor: pc("aP", "Pants", "u1", { per: { mod: 6 } }) },
    { id: "H", actor: pc("aH", "Hider", "gm", { per: { mod: 9 } }, false) }
  ];
  const w = sceneWatchers({ users, tokens, skillKey: "per", trained: false });
  assert.deepEqual(w, [{ userId: "u1", actorId: "aP", actorName: "Pants", mod: 6 }]);
  const excl = sceneWatchers({ users, tokens, skillKey: "per", trained: false, excludeTokenId: "P" });
  assert.deepEqual(excl, [{ userId: "u1", actorId: "aO", actorName: "Oswald", mod: 4 }]);
});

test("sceneWatchers trained needs rank 1", () => {
  const tokens = [{ id: "S", actor: pc("aS", "Sage", "u2", { spl: { mod: 3, rank: 0 } }) }];
  assert.deepEqual(sceneWatchers({ users, tokens, skillKey: "spl", trained: true }), []);
  assert.equal(sceneWatchers({ users, tokens, skillKey: "spl", trained: false }).length, 1);
});

test("passivePass skips resolved users", () => {
  const u1 = { userId: "u1", mod: 4 };
  const u2 = { userId: "u2", mod: 1 };
  assert.deepEqual(passivePass({ watchers: [u1, u2], dc: 14, resolved: ["u1"] }), { hits: [], misses: [u2] });
});

test("perceivesCaster", () => {
  assert.equal(perceivesCaster(null, "u1"), true);
  assert.equal(perceivesCaster({ state: "globallyRevealed", spottedBy: {} }, "u1"), true);
  assert.equal(perceivesCaster({ state: "undetected", spottedBy: { u1: {} } }, "u1"), true);
  assert.equal(perceivesCaster({ state: "undetected", spottedBy: {} }, "u1"), false);
});

test("affectedWatchers ignores NPC targets and empty targets", () => {
  const npc = pc("aN", "Wolf", "gm", {}, false);
  assert.deepEqual(affectedWatchers({ users, targetActors: [npc] }), []);
  assert.deepEqual(affectedWatchers({ users, targetActors: [] }), []);
  const two = [pc("a1", "Oswald", "u1", {}), pc("a2", "Pants", "u1", {})];
  assert.deepEqual(affectedWatchers({ users, targetActors: two }), [{ userId: "u1", actorId: "a1", actorName: "Oswald" }]);
});

test("cleanSource and sourceLabelKey", () => {
  assert.equal(cleanSource("affected", SPOT_SOURCES), "affected");
  assert.equal(cleanSource("affected", IDENTIFY_SOURCES), "manual");
  assert.equal(sourceLabelKey("passive"), "PF15DV.Source.passive");
  assert.equal(sourceLabelKey("bogus"), "PF15DV.Source.manual");
});

test("passiveSummary formats names and scores", () => {
  assert.deepEqual(passiveSummary({ hits: [{ actorName: "Oswald", mod: 4 }], misses: [] }), { spots: "Oswald (14)", misses: "—" });
});

test("isAffectingAction needs an attack, save or damage, and not personal range", () => {
  assert.equal(isAffectingAction({ hasAttack: true }), true);
  assert.equal(isAffectingAction({ hasSave: true }), true);
  assert.equal(isAffectingAction({ hasDamage: true }), true);
  assert.equal(isAffectingAction({ hasAttack: false, hasSave: false, hasDamage: false }), false);
  assert.equal(isAffectingAction({ hasDamage: true, range: { units: "personal" } }), false);
  assert.equal(isAffectingAction(null), false);
});
