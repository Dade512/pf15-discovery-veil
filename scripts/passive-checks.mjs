/**
 * pf15-discovery-veil — passive tier wiring (0.8.0 "Beneath Notice", TD-48).
 *
 * The ruling (register §A0 0.5 / 0.7, §C CONFLICT-2): a passive score is
 * 10 + the skill modifier, a floor per watcher. A DC at or below it resolves
 * with no roll; above it the player is prompted (the existing brokers).
 *
 *  - Perception: "Mark Undetected" rolls the hider's Stealth on the active GM
 *    with NO chat message (probe P1: a gmroll card's roll data reaches every
 *    client), stores it as the hidden DC, and spots every watcher whose best PC
 *    on the scene has passive >= DC (source "passive").
 *  - Spellcraft: once a cast is masked, every trained watcher on the caster's
 *    scene whose passive >= 15 + level is identified (source "passive") and
 *    whispered the spell, unless the caster is undetected and that player has
 *    not spotted it.
 *  - Affected: when an undetected creature's action targets PCs, their players
 *    spot it (source "affected"); nobody else does.
 *
 * The decisions are the pure functions in passive-rules.mjs; this file reads
 * the documents and does the writes. Every write is active-GM only.
 */

import { MODULE_ID, SETTINGS } from "./module-constants.mjs";
import {
  isActiveGMClient, getPerceptionGate, getHiddenPerceptionDC, setHiddenPerceptionDC, markSpotted,
  getSpellGate, getHiddenSpellIdentity, markIdentified
} from "./state.mjs";
import { syncPerceptionTokens } from "./rendering.mjs";
import {
  stealthTotal, sceneWatchers, passivePass, passiveSummary, perceivesCaster, affectedWatchers,
  isAffectingAction
} from "./passive-rules.mjs";
// Cycle with spell-identification.mjs (it imports runSpellcraftPassive): safe,
// both sides use the import only at call time.
import { revealSpellToUser } from "./spell-identification.mjs";

/** A world/client setting, or `fallback` when it cannot be read. */
function setting(key, fallback = false) {
  try { return game.settings.get(MODULE_ID, key) ?? fallback; }
  catch ( _ ) { return fallback; }
}

/** A scene's token by id (an EmbeddedCollection or a plain array). */
function sceneToken(scene, tokenId) {
  const tokens = scene?.tokens;
  if ( !tokens ) return null;
  return tokens.get?.(tokenId) ?? Array.from(tokens).find(t => t?.id === tokenId) ?? null;
}

/**
 * Roll an actor's Stealth with no chat message and return the total (or null).
 * @param {object|null} actor
 * @returns {Promise<number|null>}
 */
export async function rollHiddenStealth(actor) {
  if ( !actor?.rollSkill ) return null;
  try {
    return stealthTotal(await actor.rollSkill("ste", { skipDialog: true, chatMessage: false }));
  } catch ( err ) {
    console.error(`${MODULE_ID} | hidden Stealth roll failed`, err);
    return null;
  }
}

/**
 * Ask the GM to type a hidden Stealth DC (Shift-click on Mark Undetected).
 * @returns {Promise<number|null>}  null when blank or cancelled
 */
export async function promptTypedDC() {
  const value = await foundry.applications.api.DialogV2.prompt({
    window: { title: "PF15DV.Dialog.TypeDCTitle", icon: "fa-solid fa-eye-slash" },
    classes: ["pf15dv-dialog"],
    content: `<div class="form-group"><label>${game.i18n.localize("PF15DV.Dialog.TypeDCLabel")}</label>`
      + `<input type="number" name="dc" min="0" step="1" autofocus></div>`,
    ok: { callback: (event, button) => button.form?.elements?.dc?.value ?? "" },
    rejectClose: false
  });
  if ( (value === null) || (value === undefined) || (value === "") ) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Give a freshly marked token its hidden Perception DC and run the passive pass.
 * @param {{sceneId:string, tokenId:string}} ref
 * @param {object} tokenDoc
 * @param {{typeDC?: boolean}} [opts]  typeDC: Shift-click, type the DC instead of rolling
 * @returns {Promise<number|null>}  the DC stored, or null
 */
export async function seedPerceptionDC(ref, tokenDoc, { typeDC = false } = {}) {
  if ( !isActiveGMClient() ) {
    ui.notifications?.info(game.i18n.localize("PF15DV.Notify.PassiveNotActiveGM"));
    return null;
  }
  const dc = typeDC ? await promptTypedDC() : await rollHiddenStealth(tokenDoc?.actor ?? null);
  if ( dc === null ) {
    ui.notifications?.info(game.i18n.format("PF15DV.Notify.NoStealthDC", { name: tokenDoc?.name ?? "?" }));
    return null;
  }
  const stored = await setHiddenPerceptionDC(ref.sceneId, ref.tokenId, dc);
  if ( !stored ) {
    ui.notifications?.warn(game.i18n.localize("PF15DV.Notify.DCStoreFailed"));
    return null;
  }
  await runPerceptionPassive(ref);
  return dc;
}

/**
 * The passive Perception pass for an undetected token: every watcher whose
 * best PC on the scene has 10 + Perception >= the hidden DC is spotted, source
 * "passive". Users already spotted keep their entry. Active GM only.
 * @param {{sceneId:string, tokenId:string}} ref
 * @returns {Promise<{hits:object[], misses:object[]}|null>}
 */
export async function runPerceptionPassive({ sceneId, tokenId }) {
  if ( !isActiveGMClient() || !setting(SETTINGS.perceptionEnabled) ) return null;
  const gate = getPerceptionGate(sceneId, tokenId);
  if ( !gate || (gate.state !== "undetected") ) return null;
  const dc = getHiddenPerceptionDC(sceneId, tokenId);
  if ( dc === null ) return null;
  const scene = game.scenes?.get(sceneId) ?? null;
  if ( !scene ) return null;
  const watchers = sceneWatchers({
    users: game.users, tokens: scene.tokens, skillKey: "per", trained: false, excludeTokenId: tokenId
  });
  const { hits, misses } = passivePass({ watchers, dc, resolved: Object.keys(gate.spottedBy ?? {}) });
  const round = game.combat?.round ?? null;
  for ( const w of hits ) {
    await markSpotted(sceneId, tokenId, w.userId, { actorId: w.actorId, actorName: w.actorName, round, source: "passive" });
  }
  if ( hits.length ) syncPerceptionTokens();
  if ( hits.length || misses.length ) {
    const name = sceneToken(scene, tokenId)?.name ?? "?";
    ui.notifications?.info(game.i18n.format("PF15DV.Notify.PassivePerception",
      { name, dc, ...passiveSummary({ hits, misses }) }));
  }
  return { hits, misses };
}

/**
 * The passive Spellcraft pass for a masked cast: every trained watcher on the
 * caster's scene whose best trained PC has 10 + Spellcraft >= the hidden DC is
 * identified (source "passive") and whispered the spell. A watcher who has not
 * spotted an undetected caster is skipped. Active GM only.
 * @param {string} castId
 * @param {{alsoPerceive?: Iterable<string>}} [opts]  user ids this cast affects (they perceive it)
 * @returns {Promise<{hits:object[], misses:object[]}|null>}
 */
export async function runSpellcraftPassive(castId, { alsoPerceive = [] } = {}) {
  if ( !isActiveGMClient() || !setting(SETTINGS.spellcraftEnabled) ) return null;
  const gate = getSpellGate(castId);
  if ( !gate || (gate.state !== "masked") ) return null;
  const identity = getHiddenSpellIdentity(castId);
  const dc = identity?.dc;
  if ( !Number.isFinite(dc) ) return null;
  const sceneId = identity.casterSceneId ?? globalThis.canvas?.scene?.id ?? null;
  const scene = sceneId ? (game.scenes?.get(sceneId) ?? null) : null;
  if ( !scene ) return null;
  const casterTokenId = identity.casterTokenId ?? null;
  const casterGate = casterTokenId ? getPerceptionGate(sceneId, casterTokenId) : null;
  // Review I-2 ruling: a player this cast affects perceives the casting
  // (canon: awareness arrives the moment you are affected). Taken from the
  // cast itself, so it does not depend on when the affected spot is written.
  const affected = new Set(alsoPerceive);
  const watchers = sceneWatchers({
    users: game.users, tokens: scene.tokens, skillKey: "spl", trained: true, excludeTokenId: casterTokenId
  }).filter(w => affected.has(w.userId) || perceivesCaster(casterGate, w.userId));
  const { hits, misses } = passivePass({ watchers, dc, resolved: Object.keys(gate.identifiedBy ?? {}) });
  const round = game.combat?.round ?? null;
  for ( const w of hits ) {
    await markIdentified(castId, w.userId, { actorId: w.actorId, actorName: w.actorName, round, source: "passive" });
    await revealSpellToUser(castId, w.userId);
  }
  if ( hits.length || misses.length ) {
    ui.notifications?.info(game.i18n.format("PF15DV.Spell.PassiveSpellcraft",
      { name: identity.spellName ?? "?", dc, ...passiveSummary({ hits, misses }) }));
  }
  return { hits, misses };
}

/**
 * The acting token's document for an action use: its token, else the actor's
 * first active token.
 * @param {object} actionUse
 * @returns {object|null}
 */
function actingTokenDoc(actionUse) {
  const token = actionUse?.token ?? null;
  if ( token ) return token.document ?? token;
  try { return actionUse?.actor?.getActiveTokens?.()?.[0]?.document ?? null; }
  catch ( _ ) { return null; }
}

/**
 * The players an action affects: the owners of the PCs it targets, when the
 * action makes an attack, calls for a save or deals damage and is not personal
 * range (review I-1). Empty for anything else.
 * @param {object} actionUse
 * @returns {Array<{userId:string, actorId:string, actorName:string}>}
 */
export function affectedFor(actionUse) {
  if ( !isAffectingAction(actionUse?.action ?? null) ) return [];
  const targetActors = Array.from(actionUse?.shared?.targets ?? [], t => t?.document?.actor ?? t?.actor)
    .filter(Boolean);
  return affectedWatchers({ users: game.users, targetActors });
}

/**
 * pf1PostActionUse handler (0.8.0, TD-48 c): an undetected creature's attack or
 * spell (masked casts included; message is null for them) makes its targeted
 * PCs' players spot it, source "affected". The hook fires only on the acting
 * client, and the spot needs no private data, so any GM client writes it
 * (review I-3: an assistant GM's creature counts too). Not cancellable;
 * returns undefined.
 * @param {object} actionUse
 */
export function onPostActionUse(actionUse) {
  try {
    if ( !game.user?.isGM || !setting(SETTINGS.perceptionEnabled) ) return;
    const doc = actingTokenDoc(actionUse);
    const sceneId = doc?.parent?.id;
    const tokenId = doc?.id;
    if ( !sceneId || !tokenId ) return;
    const gate = getPerceptionGate(sceneId, tokenId);
    if ( !gate || (gate.state !== "undetected") ) return;
    const spotted = gate.spottedBy ?? {};
    const aware = affectedFor(actionUse).filter(w => !spotted[w.userId]);
    if ( !aware.length ) return;
    const round = game.combat?.round ?? null;
    (async () => {
      for ( const w of aware ) {
        await markSpotted(sceneId, tokenId, w.userId, { actorId: w.actorId, actorName: w.actorName, round, source: "affected" });
      }
      syncPerceptionTokens();
      ui.notifications?.info(game.i18n.format("PF15DV.Notify.AffectedSpotted",
        { name: doc.name ?? "?", names: aware.map(w => w.actorName).join(", ") }));
    })().catch(err => console.error(`${MODULE_ID} | affected spot failed`, err));
  } catch ( err ) {
    console.error(`${MODULE_ID} | onPostActionUse error`, err);
  }
}
