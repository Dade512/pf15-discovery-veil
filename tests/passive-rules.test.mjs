import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPOT_SOURCES, IDENTIFY_SOURCES, cleanSource, sourceLabelKey, passiveScore, passiveBeats, stealthTotal,
  sceneWatchers, passivePass, perceivesCaster, passiveSummary, isAffectingAction,
  castPerceivers, perceivedCasting, attackOutcome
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

test("castPerceivers: everyone for a visible caster, only spotters for an undetected one", () => {
  assert.equal(castPerceivers(null), null);
  assert.equal(castPerceivers({ state: "globallyRevealed", spottedBy: { u1: {} } }), null);
  assert.deepEqual(castPerceivers({ state: "undetected", spottedBy: {} }), []);
  assert.deepEqual(castPerceivers({ state: "undetected", spottedBy: { u2: {}, u1: {} } }).sort(), ["u1", "u2"]);
});

test("perceivedCasting uses the cast-time list, else the caster's gate now", () => {
  const hidden = { state: "undetected", spottedBy: {} };
  assert.equal(perceivedCasting([], null, "u1"), false);                // frozen: nobody saw it
  assert.equal(perceivedCasting(["u1"], hidden, "u1"), true);
  assert.equal(perceivedCasting(["u1"], hidden, "u2"), false);
  assert.equal(perceivedCasting(null, hidden, "u1"), true);             // frozen: caster was visible
  assert.equal(perceivedCasting(undefined, hidden, "u1"), false);       // pre-0.8.2 cast: gate now
  assert.equal(perceivedCasting(undefined, null, "u1"), true);
});

test("attackOutcome: reveal, invisible, or nothing", () => {
  assert.equal(attackOutcome({ action: { hasAttack: true }, invisible: false }), "reveal");
  assert.equal(attackOutcome({ action: { hasSave: true }, invisible: false }), "reveal");
  assert.equal(attackOutcome({ action: { hasAttack: true }, invisible: true }), "invisible");
  assert.equal(attackOutcome({ action: { hasAttack: false }, invisible: false }), "none");
  assert.equal(attackOutcome({ action: { hasDamage: true, range: { units: "personal" } }, invisible: false }), "none");
  assert.equal(attackOutcome({ action: null, invisible: true }), "none");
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
