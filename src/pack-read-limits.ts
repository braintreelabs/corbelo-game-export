import { refuse } from "./errors.js";
import { MODEL_FILE_BYTES } from "./read-limits.js";

export const PACK_READ_LIMITS = Object.freeze({
  maxArchiveBytes: 512 * 1024 * 1024,
  maxFileBytes: MODEL_FILE_BYTES,
  maxTotalBytes: 512 * 1024 * 1024,
  maxEntries: 4096,
  maxDepth: 16,
});

export type PackReadLimits = { [K in keyof typeof PACK_READ_LIMITS]: number };

/** Callers can use a smaller budget for an individual import. */
export function packReadLimits(requested: Partial<PackReadLimits> = {}): PackReadLimits {
  const limits = { ...PACK_READ_LIMITS, ...requested };
  for (const key of Object.keys(PACK_READ_LIMITS) as (keyof PackReadLimits)[]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 0 || limits[key] > PACK_READ_LIMITS[key]) {
      refuse("BAD_OPTION", `${key} must be a whole number between 0 and ${PACK_READ_LIMITS[key]}.`);
    }
  }
  return limits;
}
