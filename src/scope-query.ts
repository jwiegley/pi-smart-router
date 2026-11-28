// A session's authoritative scope for other extensions in the same Pi process.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { isLiveOwner, processSlot } from "./owners.ts";
import type { Owner } from "./owners.ts";
import type { ScopeState } from "./scope.ts";

const UNAVAILABLE: ScopeState = { kind: "unreadable", reason: "no unique live smart-router owner can read this session's scope" };

/** Read the router owner's current scope; never guess when the owner or context is unavailable. */
export function sessionScope(ctx: ExtensionContext): ScopeState {
  try {
    const manager = ctx.sessionManager;
    const id = manager.getSessionId();
    const slot = processSlot();
    let matched: Owner | undefined;
    for (const owner of slot.owners) {
      if (owner.sessionId !== id || !isLiveOwner(slot, owner) || owner.ctx.sessionManager !== manager) continue;
      if (matched !== undefined) return UNAVAILABLE;
      matched = owner;
    }
    return matched?.router.scopeForSession?.(matched.ctx) ?? UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}
