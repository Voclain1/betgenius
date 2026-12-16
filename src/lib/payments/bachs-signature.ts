import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Bachs webhook authentication. Verify the untouched request bytes before
 * parsing JSON. V2 supports multiple v1 signatures during secret rotation.
 * A valid signature alone never authorizes an entitlement grant.
 * Contract: https://docs.bachs.io/guides/webhooks/overview
 */
export function verifyBachsWebhook(
  rawBody: Uint8Array,
  headers: Pick<Headers, "get">,
  secret: string | undefined,
  nowSeconds = Date.now() / 1000,
): boolean {
  if (!secret || !Number.isFinite(nowSeconds)) return false;
  const v2 = headers.get("x-bachs-signature-v2");
  let timestamp: string | null = null;
  let signatures: string[] = [];
  if (v2 !== null) {
    const entries = v2.split(",").map((part) => part.trim());
    const timestamps = entries.filter((part) => part.startsWith("t="));
    if (timestamps.length !== 1) return false;
    timestamp = timestamps[0].slice(2);
    signatures = entries.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  } else {
    timestamp = headers.get("x-bachs-timestamp");
    const signature = headers.get("x-bachs-signature");
    if (signature !== null) signatures = [signature];
  }
  if (timestamp === null || !/^\d{1,15}$/.test(timestamp)) return false;
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) || Math.abs(nowSeconds - seconds) > 300) return false;
  const expected = createHmac("sha256", secret).update(timestamp + ".").update(rawBody).digest();
  return signatures.some((signature) => {
    if (!/^[0-9a-fA-F]{64}$/.test(signature)) return false;
    return timingSafeEqual(expected, Buffer.from(signature, "hex"));
  });
}
