import assert from "node:assert";
import { parsePaidAdminRequest, paidAdminGate, paidAdminConfirmText, paidAdminFixNote, PAID_ADMIN_COOLDOWN_MS } from "../src/lib/paidAdminControls";

assert.equal(parsePaidAdminRequest({ action: "generate", confirm: true, idempotencyKey: "abc1234567890xyz" })?.action, "generate");
assert.equal(parsePaidAdminRequest({ action: "generate", idempotencyKey: "abc1234567890xyz" }), null, "confirm required");
assert.equal(parsePaidAdminRequest({ action: "publish", confirm: true, idempotencyKey: "abc1234567890xyz" }), null, "no publish action");
assert.equal(parsePaidAdminRequest({ action: "fix", confirm: true, idempotencyKey: "short" }), null);

const now = new Date("2026-12-26T10:00:00Z");
const hist = [{ action: "paid-picks.generate", createdAt: new Date(now.getTime() - 60_000), detail: { idempotencyKey: "key-1234567890ab" } }];
assert.equal(paidAdminGate(hist, "key-1234567890ab", now).kind, "replay");
assert.equal(paidAdminGate(hist, "other-key-123456", now).kind, "cooldown");
assert.equal(paidAdminGate(hist, "other-key-123456", new Date(now.getTime() + PAID_ADMIN_COOLDOWN_MS)).kind, "run");
assert.equal(paidAdminGate([], "k", now).kind, "run");

const text = paidAdminConfirmText("fix", 40, 48);
assert.match(text, /40 of 48/); assert.match(text, /quality bar does not move/); assert.match(text, /Bronze picks still wait/);
assert.match(paidAdminFixNote(["No fresh bookmaker price yet"]), /refreshes bookmaker prices/);
assert.match(paidAdminFixNote(["Bookmakers rate it below the paid bar"]), /bar does not move/);
console.log("check-paid-admin-controls: PASS");
