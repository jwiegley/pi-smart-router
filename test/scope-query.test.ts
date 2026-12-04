import assert from "node:assert/strict";
import test, { afterEach, beforeEach, describe } from "node:test";

import { SCOPE_ENTRY } from "../src/constants.ts";
import { processSlot } from "../src/owners.ts";
import { sessionScope } from "../src/scope-query.ts";
import { scopeEntry } from "../src/scope.ts";
import { Holds } from "../src/resolve.ts";
import { tierSnapshot } from "../src/tier-query.ts";
import { ASTRA, KIMI, NOW, heraCatalog, heraContext, rosterFixtureV2 } from "./support/catalog.ts";
import { agentDir, FakeRuntime, load, resetSlot, start } from "./support/pi.ts";

beforeEach(resetSlot);
afterEach(resetSlot);

test("tiers prefer unheld models but still serve a held model rather than refuse its role", () => {
  const holds = new Holds();
  const catalog = heraCatalog();
  const roster = rosterFixtureV2("roster-hera-v2.json");
  const members = () => tierSnapshot(heraContext({ roster, catalog, holds }))?.tiers.super;
  assert.deepEqual(members(), [ASTRA, KIMI]);
  holds.hold(ASTRA, NOW, NOW, 1);
  assert.deepEqual(members(), [KIMI, ASTRA]);
  holds.hold(KIMI, NOW, NOW, 1);
  assert.deepEqual(members(), [ASTRA, KIMI]);
  catalog.unavailable.add(ASTRA);
  assert.deepEqual(members(), [KIMI]);
});

describe("the scope query", () => {
  test("follows the owner's live scope changes without reading whole history", async (t) => {
    const loaded = await start({ dir: agentDir(t), id: "one", now: () => NOW });
    assert.deepEqual(sessionScope(loaded.session.ctx), { kind: "ok", scope: "personal", source: "default" });
    await loaded.host.command("smart-router", "scope work");
    assert.deepEqual(sessionScope(loaded.session.ctx), { kind: "ok", scope: "work", source: "entry" });
    loaded.session.dialogKeys = ["down", "enter"];
    await loaded.host.command("smart-router", "scope personal");
    assert.deepEqual(sessionScope(loaded.session.ctx), { kind: "ok", scope: "personal", source: "entry" });
    assert.equal(loaded.session.wholeHistoryReads, 0);
  });

  test("isolates concurrent owners even on the same runtime and with the same session ID", async (t) => {
    const runtime = new FakeRuntime();
    const personal = await start({ dir: agentDir(t), id: "same-id", runtime });
    const work = await start({ dir: agentDir(t), id: "same-id", runtime, setup: (session) => {
      session.appendCustom(SCOPE_ENTRY, scopeEntry("work", "command", NOW));
    } });
    assert.equal(sessionScope(personal.session.ctx).kind, "ok");
    assert.deepEqual(sessionScope(work.session.ctx), { kind: "ok", scope: "work", source: "entry" });
    assert.deepEqual(sessionScope(personal.session.ctx), { kind: "ok", scope: "personal", source: "default" });
  });

  test("does not substitute for a malformed scope or an unavailable owner", async (t) => {
    const pending = load({ dir: agentDir(t), id: "pending" });
    assert.equal(sessionScope(pending.session.ctx).kind, "unreadable");
    const active = await start({ dir: agentDir(t), id: "active" });
    active.session.appendCustom(SCOPE_ENTRY, { v: 9 });
    assert.equal(sessionScope(active.session.ctx).kind, "unreadable");
    active.session.dispose();
    assert.equal(sessionScope(active.session.ctx).kind, "unreadable");
  });

  test("a throwing owner or stale caller fails closed", async (t) => {
    const loaded = await start({ dir: agentDir(t), id: "one" });
    const owner = [...processSlot().owners][0];
    assert.ok(owner !== undefined && owner.router.scopeForSession !== undefined);
    const original = owner.router.scopeForSession;
    owner.router.scopeForSession = () => { throw new Error("fixture failure"); };
    assert.equal(sessionScope(loaded.session.ctx).kind, "unreadable");
    owner.router.scopeForSession = original;
    const stale = new Proxy(loaded.session.ctx, {
      get(target, key, receiver) {
        if (key === "sessionManager") throw new Error("stale context");
        return Reflect.get(target, key, receiver);
      },
    });
    assert.equal(sessionScope(stale).kind, "unreadable");
  });
  test("refuses an old owner without the query and ambiguous matching owners", async (t) => {
    const loaded = await start({ dir: agentDir(t), id: "one" });
    const slot = processSlot();
    const owner = [...slot.owners][0];
    assert.ok(owner !== undefined);
    const scopeForSession = owner.router.scopeForSession;
    assert.ok(scopeForSession !== undefined);
    delete owner.router.scopeForSession;
    assert.equal(sessionScope(loaded.session.ctx).kind, "unreadable");
    owner.router.scopeForSession = scopeForSession;
    slot.owners.add({ ...owner });
    assert.equal(sessionScope(loaded.session.ctx).kind, "unreadable");
  });
});
