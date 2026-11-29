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
 *    whispered the spell, if they perceived the casting when it was cast
 *    (0.8.2: the list is frozen at cast time; being targeted doesn't count).
 *  - Attack reveal (0.8.2, Rules C3): an undetected creature that attacks, hit
 *    or miss, is revealed to everyone (the HUD's Reveal to all), unless it is
 *    invisible — then the GM is told and nothing is revealed.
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
  stealthTotal, sceneWatchers, passivePass, passiveSummary, perceivedCasting, attackOutcome
} from "./passive-rules.mjs";
// Cycle with perception-gate.mjs (it imports seedPerceptionDC): safe, both
// sides use the import only at call time.
import { revealGloballyAction } from "./perception-gate.mjs";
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
 * identified (source "passive") and whispered the spell. Only watchers who
 * perceived the casting count: the cast-time list (0.8.2), else, for a cast
 * masked before 0.8.2, whether they have spotted the caster now. Active GM only.
 * @param {string} castId
 * @returns {Promise<{hits:object[], misses:object[]}|null>}
 */
export async function runSpellcraftPassive(castId) {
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
  const watchers = sceneWatchers({
    users: game.users, tokens: scene.tokens, skillKey: "spl", trained: true, excludeTokenId: casterTokenId
  }).filter(w => perceivedCasting(identity.perceivers, casterGate, w.userId));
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
 * True when the acting actor has PF1's Invisible condition.
 * @param {object|null} actor
 * @returns {boolean}
 */
function isInvisible(actor) {
  try { return !!(actor?.statuses?.has?.("invisible") || actor?.system?.conditions?.invisible); }
  catch ( _ ) { return false; }
}

/**
 * pf1PostActionUse handler (0.8.2, Rules C3): an undetected creature that
 * attacks — an action with an attack, save or damage, not personal, hit or
 * miss, with or without a target — is revealed to everyone, exactly as the
 * HUD's "Reveal to all" (token and tracker row un-hidden; Foundry's vision then
 * decides who sees it). An invisible attacker stays unseen: the GM is told and
 * narrates its square. Masked casts count (message is null for them). Any GM
 * client acts (an assistant GM's creature counts). Not cancellable; returns
 * undefined.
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
    const outcome = attackOutcome({ action: actionUse?.action ?? null, invisible: isInvisible(actionUse?.actor) });
    if ( outcome === "none" ) return;
    if ( outcome === "invisible" ) {
      ui.notifications?.info(game.i18n.format("PF15DV.Notify.InvisibleAttack", { name: doc.name ?? "?" }));
      return;
    }
    revealGloballyAction(doc)
      .then(() => ui.notifications?.info(game.i18n.format("PF15DV.Notify.AttackRevealed", { name: doc.name ?? "?" })))
      .catch(err => console.error(`${MODULE_ID} | attack reveal failed`, err));
  } catch ( err ) {
    console.error(`${MODULE_ID} | onPostActionUse error`, err);
  }
}
