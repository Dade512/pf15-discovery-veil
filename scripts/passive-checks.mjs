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
 *
 * The decisions are the pure functions in passive-rules.mjs; this file reads
 * the documents and does the writes. Every write is active-GM only.
 */

import { MODULE_ID, SETTINGS } from "./module-constants.mjs";
import {
  isActiveGMClient, getPerceptionGate, getHiddenPerceptionDC, setHiddenPerceptionDC, markSpotted
} from "./state.mjs";
import { syncPerceptionTokens } from "./rendering.mjs";
import { stealthTotal, sceneWatchers, passivePass, passiveSummary } from "./passive-rules.mjs";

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
