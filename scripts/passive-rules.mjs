/**
 * pf15-discovery-veil — pure passive-tier rules (0.8.0, TD-48).
 *
 * No Foundry globals, so node --test checks them directly. The ruling (register
 * §A0 0.5 / 0.7, §C CONFLICT-2): a passive score is 10 + the skill modifier, a
 * floor per watcher. A DC at or below it resolves with no roll; above it the
 * player is prompted. Callers read the documents and do the writes
 * (passive-checks.mjs).
 */

/** Sources a spotted entry may carry (anything else is stored as "manual"). */
export const SPOT_SOURCES = ["perception", "passive", "affected", "manual"];

/** Sources an identified entry may carry. */
export const IDENTIFY_SOURCES = ["spellcraft", "passive", "manual"];

const ALL_SOURCES = new Set([...SPOT_SOURCES, ...IDENTIFY_SOURCES]);

/**
 * @param {unknown} source
 * @param {string[]} allowed
 * @returns {string}
 */
export function cleanSource(source, allowed) {
  return allowed.includes(source) ? source : "manual";
}

/**
 * Localization key for a source label shown in the GM panel.
 * @param {unknown} source
 * @returns {string}
 */
export function sourceLabelKey(source) {
  return `PF15DV.Source.${ALL_SOURCES.has(source) ? source : "manual"}`;
}

/**
 * Passive score = 10 + modifier, or null for a missing/non-finite modifier.
 * @param {unknown} mod
 * @returns {number|null}
 */
export function passiveScore(mod) {
  if ( (mod === null) || (mod === undefined) || (mod === "") ) return null;
  const n = Number(mod);
  return Number.isFinite(n) ? 10 + n : null;
}

/**
 * Whether a passive score meets a DC (at or below the floor resolves).
 * @param {unknown} mod
 * @param {unknown} dc
 * @returns {boolean}
 */
export function passiveBeats(mod, dc) {
  const score = passiveScore(mod);
  return (score !== null) && (typeof dc === "number") && Number.isFinite(dc) && (score >= dc);
}

/**
 * The total of a `rollSkill(..., { chatMessage: false })` result. pf1 returns
 * the message data with each roll as a JSON string (probe P1); an object roll
 * is accepted too. Null on anything else; never throws.
 * @param {unknown} result
 * @returns {number|null}
 */
export function stealthTotal(result) {
  try {
    const raw = result?.rolls?.[0];
    const roll = (typeof raw === "string") ? JSON.parse(raw) : raw;
    const total = roll?.total;
    return ((typeof total === "number") && Number.isFinite(total)) ? total : null;
  } catch ( _ ) {
    return null;
  }
}

/**
 * The watchers on a scene: per non-GM user, their best (highest-mod) qualifying
 * PC among the scene's tokens. Qualifying = player-owned, owned by the user,
 * and rank >= 1 in `skillKey` when `trained`. Ties go to the first token.
 * @param {{users: Iterable<object>, tokens: Iterable<object>, skillKey: string,
 *          trained: boolean, excludeTokenId?: string|null}} args
 * @returns {Array<{userId:string, actorId:string, actorName:string, mod:number}>}
 */
export function sceneWatchers({ users, tokens, skillKey, trained, excludeTokenId = null }) {
  const tokenList = Array.from(tokens ?? []);
  const out = [];
  for ( const user of users ?? [] ) {
    if ( !user || user.isGM ) continue;
    let best = null;
    for ( const token of tokenList ) {
      if ( !token || (excludeTokenId && (token.id === excludeTokenId)) ) continue;
      const actor = token.actor;
      if ( !actor?.hasPlayerOwner ) continue;
      if ( !actor.testUserPermission?.(user, "OWNER") ) continue;
      const skill = actor.system?.skills?.[skillKey];
      if ( trained && !(Number(skill?.rank) >= 1) ) continue;
      const mod = Number(skill?.mod);
      if ( !Number.isFinite(mod) ) continue;
      if ( !best || (mod > best.mod) ) best = { userId: user.id, actorId: actor.id, actorName: actor.name, mod };
    }
    if ( best ) out.push(best);
  }
  return out;
}

/**
 * Split watchers into passive hits and misses against a DC, skipping users
 * already resolved (spotted / identified) so their source is never downgraded.
 * @param {{watchers: object[], dc: number, resolved?: Iterable<string>}} args
 * @returns {{hits: object[], misses: object[]}}
 */
export function passivePass({ watchers, dc, resolved = [] }) {
  const skip = new Set(resolved);
  const hits = [];
  const misses = [];
  for ( const w of watchers ?? [] ) {
    if ( skip.has(w.userId) ) continue;
    (passiveBeats(w.mod, dc) ? hits : misses).push(w);
  }
  return { hits, misses };
}

/**
 * Whether a user perceives a caster: always, unless the caster's token carries
 * an undetected gate the user has not spotted ("as long as you perceive the
 * casting").
 * @param {object|null} gate  the caster token's perception gate
 * @param {string} userId
 * @returns {boolean}
 */
export function perceivesCaster(gate, userId) {
  return !gate || (gate.state !== "undetected") || !!gate.spottedBy?.[userId];
}

/**
 * The players made aware by being affected: per non-GM user, the first targeted
 * actor that is player-owned and owned by them.
 * @param {{users: Iterable<object>, targetActors: object[]}} args
 * @returns {Array<{userId:string, actorId:string, actorName:string}>}
 */
export function affectedWatchers({ users, targetActors }) {
  const out = [];
  for ( const user of users ?? [] ) {
    if ( !user || user.isGM ) continue;
    const actor = (targetActors ?? []).find(a => a?.hasPlayerOwner && a.testUserPermission?.(user, "OWNER"));
    if ( actor ) out.push({ userId: user.id, actorId: actor.id, actorName: actor.name });
  }
  return out;
}

/**
 * GM toast text for a passive pass: "Name (score)" lists, "—" when empty.
 * @param {{hits: object[], misses: object[]}} args
 * @returns {{spots: string, misses: string}}
 */
export function passiveSummary({ hits, misses }) {
  const list = ws => (ws?.length ? ws.map(w => `${w.actorName} (${passiveScore(w.mod)})`).join(", ") : "—");
  return { spots: list(hits), misses: list(misses) };
}

/**
 * Whether an action affects its targets (review I-1): it makes an attack,
 * calls for a save or deals damage, and is not personal range. pf1's
 * getTargets() falls back to the GM's current targets, which Foundry keeps
 * after an attack, so a potion or a self-only feature must not count.
 * @param {object|null} action  pf1 ItemAction (hasAttack / hasSave / hasDamage getters)
 * @returns {boolean}
 */
export function isAffectingAction(action) {
  if ( !action ) return false;
  if ( action.range?.units === "personal" ) return false;
  return !!(action.hasAttack || action.hasSave || action.hasDamage);
}
