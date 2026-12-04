// The read-only session tier query. Only model identities leave the router.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isRecord } from "./files.ts";
import { pickInRole } from "./decide.ts";
import type { ResolveContext } from "./resolve.ts";
import { assertSafe } from "./route.ts";
import { scopeSection } from "./roster.ts";
import type { Scope } from "./roster.ts";
import type { Tier } from "./tiers.ts";

export const TIER_QUERY = "pi-smart-router:session-tiers:v1";
export type TierSnapshot = { readonly scope: Scope; readonly tiers: Readonly<Record<Tier, readonly string[]>> };

/** A tier's own eligible models in session order, never another role's fallback. */
export function tierSnapshot(rc: ResolveContext): TierSnapshot | undefined {
  const section = scopeSection(rc.roster, rc.scope);
  if (!section) return undefined;
  const members = (tier: Tier): string[] => {
    const role = section.levels[tier].role;
    const chosen = new Set<string>();
    for (;;) {
      const next = pickInRole(rc, role, { skipped: chosen, fallback: false, code: "tier-query" });
      if (!next.ok) return [...chosen];
      assertSafe(rc.virtualId, rc, next.choice);
      chosen.add(next.choice.ref);
    }
  };
  return { scope: rc.scope, tiers: { low: members("low"), medium: members("medium"), high: members("high"), super: members("super") } };
}

/** Each session answers synchronously, only for its own manager. No request is routed. */
export function listenForTiers(events: ExtensionAPI["events"], manager: ExtensionContext["sessionManager"], query: () => TierSnapshot | undefined): () => void {
  return events.on(TIER_QUERY, (request) => {
    if (!isRecord(request) || request.sessionManager !== manager || typeof request.reply !== "function") return;
    let snapshot: TierSnapshot | undefined;
    try { snapshot = query(); } catch { /* Unreadable routing grants no models. */ }
    request.reply(snapshot);
  });
}
