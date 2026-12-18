// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Plan limits a host sets per store (managed hosting; docs/managed-hosting.md). All are off unless set, so a
 * self-hosted shop behaves exactly as before. A limit that is set but not a valid number is treated as the
 * strictest value, so a typo never removes a limit by accident.
 */
export type LimitEnv = {
  MEDIA?: R2Bucket;
  /** Total storage for photos, theme images, fonts and downloadable files, in MB. */
  MEDIA_QUOTA_MB?: string;
  /** Largest photo upload in MB (1 to 8; core's own cap is 8). */
  IMAGE_MAX_MB?: string;
  /** Longest side, in pixels, a photo is resized to once at upload and stored as WebP (needs the IMAGES binding). */
  IMAGE_UPLOAD_MAX_PX?: string;
  /** "off" = photos are served as stored, never resized per request (each resize counts against the Images allowance). */
  IMAGE_RESIZE_ON_SERVE?: string;
  /** Staff accounts the owner may add, besides themselves. "0" = owner only. */
  MAX_STAFF?: string;
};

const MB = 1024 * 1024;

/** A whole number in [min, max]; null when unset; `bad` when set but not valid. */
function setting(v: string | undefined, min: number, max: number, bad: number): number | null {
  if (v === undefined || v.trim() === '') return null;
  const n = Number(v.trim());
  return Number.isInteger(n) && n >= min && n <= max ? n : bad;
}

export const mediaQuotaBytes = (env: LimitEnv): number | null => {
  const n = setting(env.MEDIA_QUOTA_MB, 1, 10_000_000, 0);
  return n === null ? null : n * MB;
};
/** The photo size cap: core's own, or the host's if lower. */
export const imageMaxBytes = (env: LimitEnv, coreMax: number): number => {
  const n = setting(env.IMAGE_MAX_MB, 1, 8, 1);
  return n === null ? coreMax : Math.min(coreMax, n * MB);
};
export const uploadMaxPx = (env: LimitEnv): number | null => setting(env.IMAGE_UPLOAD_MAX_PX, 320, 4096, 1600);
export const resizeOnServe = (env: LimitEnv): boolean => (env.IMAGE_RESIZE_ON_SERVE ?? '').trim().toLowerCase() !== 'off';
export const maxStaff = (env: LimitEnv): number | null => setting(env.MAX_STAFF, 0, 10_000, 0);

export const formatMb = (bytes: number) => `${bytes < 10 * MB ? (bytes / MB).toFixed(1) : Math.round(bytes / MB)} MB`;

/** Bytes stored in the bucket, every object counted (photos, theme images, fonts, files). */
export async function mediaUsedBytes(bucket: R2Bucket): Promise<number> {
  let total = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor, limit: 1000 });
    for (const o of page.objects) total += o.size;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return total;
}

/** Null when `adding` more bytes fits the store's storage limit, otherwise the message for the admin. */
export async function quotaRefusal(env: LimitEnv, adding: number): Promise<string | null> {
  const quota = mediaQuotaBytes(env);
  if (quota === null || !env.MEDIA) return null;
  if (quota === 0) return 'Uploads are paused: the storage limit your host set is not valid. Contact your host.';
  const used = await mediaUsedBytes(env.MEDIA);
  if (used + adding <= quota) return null;
  return `Your store's storage is full: ${formatMb(used)} of ${formatMb(quota)} used, and this upload needs ${formatMb(adding)}. Delete photos or files you no longer use, or move to a larger plan.`;
}
