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
  tokens.get = id => tokens.find(t => t.id === id) ?? null;   // EmbeddedCollection#get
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

const sage = pc("aS", "Sage", "u1", { spl: { mod: 8, rank: 5 } });
const settle = () => new Promise(r => setTimeout(r, 5));

async function maskedCast(extra = {}) {
  await state.markMasked("c1");
  await state.setHiddenSpellIdentity("c1", { spellName: "Magic Missile", school: "evo", dc: 16, casterSceneId: "S", casterTokenId: "C", ...extra });
}

test("spellcraft passive identifies and whispers the trained watcher", async () => {
  const s = fresh([{ id: "C", actor: npc("aC", "Cultist") }, { id: "G", actor: sage }]);
  await maskedCast();
  await checks.runSpellcraftPassive("c1");
  assert.equal(s.registry().spellcasting.c1.identifiedBy.u1.source, "passive");
  const reveal = s.created.find(m => m.flags?.["pf15-discovery-veil"]?.kind === "spellReveal");
  assert.deepEqual(reveal?.whisper, ["u1"]);
  assert.ok(s.notes.some(n => n.key === "PF15DV.Spell.PassiveSpellcraft"));
});

test("spellcraft passive skips a watcher who hasn't spotted an undetected caster", async () => {
  const s = fresh([{ id: "C", actor: npc("aC", "Cultist") }, { id: "G", actor: sage }]);
  await maskedCast();
  await state.markUndetected("S", "C");
  await checks.runSpellcraftPassive("c1");
  assert.deepEqual(s.registry().spellcasting.c1.identifiedBy, {});
  assert.equal(s.created.filter(m => m.flags?.["pf15-discovery-veil"]?.kind === "spellReveal").length, 0);
});

/** An undetected creature's action use: its token document, the action, its targets and statuses. */
function attack(targets, action = { hasAttack: true }, { invisible = false } = {}) {
  const updates = [];
  const doc = { id: "H", name: "Goblin", parent: { id: "S" }, hidden: true, updates, update: async d => { updates.push(d); } };
  return { token: { document: doc }, actor: { statuses: new Set(invisible ? ["invisible"] : []) }, action, shared: { targets }, doc };
}

test("an attack reveals an undetected creature to everyone", async () => {
  const s = fresh([{ id: "H", actor: npc("aH", "Goblin") }, { id: "O", actor: oswald }, { id: "P", actor: pants }]);
  await state.markUndetected("S", "H");
  const a = attack([{ document: { actor: oswald } }]);
  checks.onPostActionUse(a);
  await settle();
  assert.equal(s.registry().perception["S:H"].state, "globallyRevealed");
  assert.deepEqual(a.doc.updates, [{ hidden: false }]);
  assert.ok(s.notes.some(n => n.key === "PF15DV.Notify.AttackRevealed"));
});

test("an attack with no target still reveals", async () => {
  const s = fresh([{ id: "H", actor: npc("aH", "Goblin") }]);
  await state.markUndetected("S", "H");
  checks.onPostActionUse(attack([]));
  await settle();
  assert.equal(s.registry().perception["S:H"].state, "globallyRevealed");
});

test("an invisible attacker is not revealed; the GM is told", async () => {
  const s = fresh([{ id: "H", actor: npc("aH", "Goblin") }, { id: "O", actor: oswald }]);
  await state.markUndetected("S", "H");
  const a = attack([{ document: { actor: oswald } }], { hasAttack: true }, { invisible: true });
  checks.onPostActionUse(a);
  await settle();
  const gate = s.registry().perception["S:H"];
  assert.equal(gate.state, "undetected");
  assert.deepEqual(gate.spottedBy, {});
  assert.deepEqual(a.doc.updates, []);
  assert.ok(s.notes.some(n => n.key === "PF15DV.Notify.InvisibleAttack"));
});

test("an attack does nothing for a token with no gate", async () => {
  const s = fresh([{ id: "H", actor: npc("aH", "Goblin") }, { id: "O", actor: oswald }]);
  const before = s.writes();
  const a = attack([{ document: { actor: oswald } }]);
  assert.equal(checks.onPostActionUse(a), undefined);
  await settle();
  assert.equal(s.writes(), before);
  assert.deepEqual(a.doc.updates, []);
});

test("an assistant GM's attack still reveals", async () => {
  const s = fresh([{ id: "H", actor: npc("aH", "Goblin") }]);
  await state.markUndetected("S", "H");
  game.users.activeGM = { id: "gm2", isGM: true };
  checks.onPostActionUse(attack([]));
  await settle();
  assert.equal(s.registry().perception["S:H"].state, "globallyRevealed");
});

test("onPostActionUse on a player's client writes nothing", async () => {
  const s = fresh([{ id: "H", actor: npc("aH", "Goblin") }, { id: "O", actor: oswald }]);
  await state.markUndetected("S", "H");
  const before = s.writes();
  game.user = { id: "u1", isGM: false };
  const a = attack([{ document: { actor: oswald } }]);
  checks.onPostActionUse(a);
  await settle();
  assert.equal(s.writes(), before);
  assert.deepEqual(a.doc.updates, []);
});

test("an action with no attack, save or damage reveals nothing", async () => {
  const s = fresh([{ id: "H", actor: npc("aH", "Goblin") }, { id: "O", actor: oswald }]);
  await state.markUndetected("S", "H");
  const before = s.writes();
  checks.onPostActionUse(attack([{ document: { actor: oswald } }], { hasAttack: false, hasSave: false, hasDamage: false }));
  await settle();
  assert.equal(s.writes(), before);
});

test("a target who did not perceive the casting is not identified, even once the caster is revealed", async () => {
  const s = fresh([{ id: "C", actor: npc("aC", "Cultist") }, { id: "G", actor: sage }]);
  await maskedCast({ perceivers: [] });
  await state.markUndetected("S", "C");
  await state.setGlobalReveal("S", "C");
  await checks.runSpellcraftPassive("c1");
  assert.deepEqual(s.registry().spellcasting.c1.identifiedBy, {});
});

test("a cast everyone perceived stays identifiable after the caster hides", async () => {
  const s = fresh([{ id: "C", actor: npc("aC", "Cultist") }, { id: "G", actor: sage }]);
  await maskedCast({ perceivers: null });
  await state.markUndetected("S", "C");
  await checks.runSpellcraftPassive("c1");
  assert.equal(s.registry().spellcasting.c1.identifiedBy.u1?.source, "passive");
});

const card = castId => ({ flags: { "pf15-discovery-veil": { castId, kind: "maskedSpell" } } });

test("clearResolvedGates deletes no messages", async () => {
  const s = fresh([], { messages: [card("c1")] });
  const panel = await import("../scripts/discovery-panel.mjs");
  await state.markUndetected("S", "B");
  await state.markMasked("c1");
  await state.markMasked("c2");
  await state.setHiddenSpellIdentity("c1", { spellName: "A" });
  await state.setHiddenSpellIdentity("c2", { spellName: "B" });
  foundry.applications.api.DialogV2.confirm = async () => true;
  await panel.clearResolvedGates();
  const reg = s.registry();
  assert.deepEqual(s.deleted, []);
  assert.ok("c1" in reg.spellcasting);
  assert.ok(!("c2" in reg.spellcasting));
  assert.ok(!("S:B" in reg.perception));
  assert.equal(state.getHiddenSpellIdentity("c1")?.spellName, "A");
  assert.equal(state.getHiddenSpellIdentity("c2"), null);
});

test("clearResolvedGates on a non-active GM changes nothing", async () => {
  const s = fresh([], { messages: [] });
  const panel = await import("../scripts/discovery-panel.mjs");
  await state.markMasked("c2");
  const before = s.writes();
  game.users.activeGM = { id: "gm2", isGM: true };
  foundry.applications.api.DialogV2.confirm = async () => true;
  assert.equal(await panel.clearResolvedGates(), null);
  assert.equal(s.writes(), before);
  assert.ok("c2" in s.registry().spellcasting);
});
