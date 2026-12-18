/** Approved external photo for sendPhoto (e.g. celebration poster).
 * Host allowlist only; fetched server-side, capped, no redirects. */
export const PHOTO_URL_HOSTS = ["muse.ai", "media.api-sports.io"] as const;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

export function isAllowedPhotoUrl(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    return u.hostname === "media.api-sports.io"
      || u.hostname === "muse.ai" || u.hostname.endsWith(".muse.ai");
  } catch { return false; }
}

export async function fetchPhotoUrl(url: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
  if (!isAllowedPhotoUrl(url)) throw new Error("photoUrl host is not allowed");
  const res = await fetcher(url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
  if (!res.ok) throw new Error(`photoUrl fetch failed: ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) throw new Error("photoUrl is not an image");
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_PHOTO_BYTES) throw new Error("photoUrl exceeds 5MB");
  if (!res.body) throw new Error("photoUrl returned no body");
  const chunks: Buffer[] = []; let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > MAX_PHOTO_BYTES) throw new Error("photoUrl exceeds 5MB");
    chunks.push(Buffer.from(chunk));
  }
  if (total === 0) throw new Error("photoUrl returned an empty image");
  return Buffer.concat(chunks);
}
