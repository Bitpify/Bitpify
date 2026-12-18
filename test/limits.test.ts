// Plan limits a host sets per store (src/lib/limits.ts): off unless set, strict when mistyped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageMaxBytes, maxStaff, mediaQuotaBytes, mediaUsedBytes, quotaRefusal, resizeOnServe, uploadMaxPx } from "../src/lib/limits.ts";
import { MAX_IMAGE_BYTES, storeImage } from "../src/lib/media.ts";

const MB = 1024 * 1024;

/** An R2 bucket in memory: put, list with cursors (2 objects a page, to exercise paging), delete. */
function bucket(initial: Record<string, number> = {}) {
  const objects = new Map<string, Uint8Array>(Object.entries(initial).map(([k, n]) => [k, new Uint8Array(n)]));
  return {
    objects,
    async put(key: string, body: Uint8Array) { objects.set(key, body); return {}; },
    async list(o: { cursor?: string; limit?: number } = {}) {
      const keys = [...objects.keys()].sort();
      const start = Number(o.cursor ?? 0);
      const page = keys.slice(start, start + 2);
      const truncated = start + 2 < keys.length;
      return { objects: page.map((k) => ({ key: k, size: objects.get(k)!.byteLength, uploaded: new Date() })), truncated, cursor: truncated ? String(start + 2) : undefined };
    },
    async delete(k: string) { objects.delete(k); },
  } as unknown as R2Bucket & { objects: Map<string, Uint8Array> };
}

const png = (size: number) => { const b = new Uint8Array(size); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]); return b; };
const file = (b: Uint8Array, name = "p.png") => new File([b], name, { type: "image/png" });

test("every limit is off unless the host sets it", () => {
  assert.equal(mediaQuotaBytes({}), null);
  assert.equal(imageMaxBytes({}, MAX_IMAGE_BYTES), MAX_IMAGE_BYTES);
  assert.equal(uploadMaxPx({}), null);
  assert.equal(resizeOnServe({}), true);
  assert.equal(maxStaff({}), null);
});

test("set limits are read, and a mistyped one is strict rather than off", () => {
  assert.equal(mediaQuotaBytes({ MEDIA_QUOTA_MB: "1024" }), 1024 * MB);
  assert.equal(mediaQuotaBytes({ MEDIA_QUOTA_MB: "1 GB" }), 0);
  assert.equal(imageMaxBytes({ IMAGE_MAX_MB: "4" }, MAX_IMAGE_BYTES), 4 * MB);
  assert.equal(imageMaxBytes({ IMAGE_MAX_MB: "50" }, MAX_IMAGE_BYTES), 1 * MB, "the host can only lower core's cap");
  assert.equal(uploadMaxPx({ IMAGE_UPLOAD_MAX_PX: "2000" }), 2000);
  assert.equal(uploadMaxPx({ IMAGE_UPLOAD_MAX_PX: "huge" }), 1600);
  assert.equal(resizeOnServe({ IMAGE_RESIZE_ON_SERVE: "OFF" }), false);
  assert.equal(maxStaff({ MAX_STAFF: "5" }), 5);
  assert.equal(maxStaff({ MAX_STAFF: "five" }), 0);
});

test("storage in use counts every object, across pages", async () => {
  assert.equal(await mediaUsedBytes(bucket({ a: 10, b: 20, c: 30, d: 40, e: 50 })), 150);
});

test("an upload that would pass the storage limit is refused with the numbers", async () => {
  const env = { MEDIA: bucket({ "products/x/aaaaaaaaaaaaaaaa.png": 900 * 1024 }), MEDIA_QUOTA_MB: "1" };
  assert.equal(await quotaRefusal(env, 100 * 1024), null);
  assert.match((await quotaRefusal(env, 200 * 1024))!, /storage is full: 0\.9 MB of 1\.0 MB used/);
  assert.match((await quotaRefusal({ ...env, MEDIA_QUOTA_MB: "lots" }, 1))!, /not valid/);
});

test("photos: the host's size cap and the storage limit apply before anything is stored", async () => {
  const media = bucket();
  const big = await storeImage({ MEDIA: media, IMAGE_MAX_MB: "1" } as never, "products/x", file(png(MB + 1)));
  assert.deepEqual(big, { error: "p.png is over 1.0 MB." });
  const full = await storeImage({ MEDIA: media, MEDIA_QUOTA_MB: "1" } as never, "products/x", file(png(MB + 1)));
  assert.match((full as { error: string }).error, /storage is full/);
  assert.equal(media.objects.size, 0);
  const ok = await storeImage({ MEDIA: media, MEDIA_QUOTA_MB: "2" } as never, "products/x", file(png(1000)));
  assert.match((ok as { ref: string }).ref, /^media:products\/x\/[a-f0-9]{16}\.png$/);
});

test("photos are resized once at upload and kept as WebP, or kept as sent when that fails", async () => {
  const calls: unknown[] = [];
  const images = (fail: boolean) => ({
    input: () => ({
      transform: (t: unknown) => { calls.push(t); return {
        output: async () => { if (fail) throw new Error("9422 quota"); return { image: () => new Blob([new Uint8Array(500)]).stream(), contentType: () => "image/webp" }; },
      }; },
    }),
  });
  const media = bucket();
  const r = await storeImage({ MEDIA: media, IMAGES: images(false), IMAGE_UPLOAD_MAX_PX: "1600" } as never, "products/x", file(png(5000)));
  assert.match((r as { ref: string }).ref, /\.webp$/);
  assert.deepEqual(calls, [{ width: 1600, height: 1600, fit: "scale-down" }]);
  assert.equal([...media.objects.values()][0].byteLength, 500);
  const kept = await storeImage({ MEDIA: media, IMAGES: images(true), IMAGE_UPLOAD_MAX_PX: "1600" } as never, "products/x", file(png(5000)));
  assert.match((kept as { ref: string }).ref, /\.png$/);
  const webp = (anim: boolean) => { const b = new Uint8Array(5000); const t = new TextEncoder(); b.set(t.encode("RIFF"), 0); b.set(t.encode("WEBPVP8X"), 8); if (anim) b.set(t.encode("ANIM"), 30); return new File([b], "a.webp", { type: "image/webp" }); };
  const animatedKept = await storeImage({ MEDIA: media, IMAGES: images(false), IMAGE_UPLOAD_MAX_PX: "1600" } as never, "products/x", webp(true));
  assert.equal((animatedKept as { ref: string }).ref.endsWith(".webp") && [...media.objects.values()].pop()!.byteLength, 5000, "an animated WebP is stored as sent");
  const still = await storeImage({ MEDIA: media, IMAGES: images(false), IMAGE_UPLOAD_MAX_PX: "1600" } as never, "products/x", webp(false));
  assert.equal([...media.objects.values()].pop()!.byteLength, 500, "a still WebP is resized");
  assert.ok((still as { ref: string }).ref);
  const off = await storeImage({ MEDIA: media, IMAGES: images(false) } as never, "products/x", file(png(5000)));
  assert.match((off as { ref: string }).ref, /\.png$/, "off unless IMAGE_UPLOAD_MAX_PX is set");
});
