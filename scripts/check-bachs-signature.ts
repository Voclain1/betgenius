import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyBachsWebhook } from "../src/lib/payments/bachs-signature";

const secret = "test-signing-secret";
const time = 1800000000;
const body = Buffer.from('{"id":"evt_test", "type":"collection.succeeded"}');
const sign = (timestamp = time, payload = body, key = secret) =>
  createHmac("sha256", key).update(timestamp + ".").update(payload).digest("hex");
const v2 = (value: string) => new Headers({ "x-bachs-signature-v2": value });
const good = v2("t=" + time + ",v1=" + sign());

assert.equal(verifyBachsWebhook(body, good, secret, time), true);
assert.equal(verifyBachsWebhook(body, new Headers({
  "x-bachs-timestamp": String(time), "x-bachs-signature": sign(),
}), secret, time), true);
assert.equal(verifyBachsWebhook(body, v2("t=" + time + ",v1=" + sign(time, body, "old") + ",v1=" + sign()), secret, time), true);
assert.equal(verifyBachsWebhook(body, good, secret, time + 301), false);
assert.equal(verifyBachsWebhook(body, good, secret, time - 301), false);
assert.equal(verifyBachsWebhook(body, good, undefined, time), false);
assert.equal(verifyBachsWebhook(body, good, "different", time), false);
assert.equal(verifyBachsWebhook(Buffer.from(body.toString().replace(" ", "")), good, secret, time), false);
assert.equal(verifyBachsWebhook(body, new Headers(), secret, time), false);
assert.equal(verifyBachsWebhook(body, v2("t=" + time + ",v1=abc"), secret, time), false);
assert.equal(verifyBachsWebhook(body, v2("t=NaN,v1=" + sign()), secret, time), false);
assert.equal(verifyBachsWebhook(body, v2("t=" + time + ",t=" + time + ",v1=" + sign()), secret, time), false);
assert.equal(verifyBachsWebhook(body, new Headers({
  "x-bachs-signature-v2": "invalid", "x-bachs-timestamp": String(time), "x-bachs-signature": sign(),
}), secret, time), false);
console.log("13 Bachs signature assertions passed");
