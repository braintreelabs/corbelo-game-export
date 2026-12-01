import { refuse } from "./errors.js";

export const MODEL_FILE_BYTES = 256 * 1024 * 1024;
export const DECODED_MODEL_BYTES = 512 * 1024 * 1024;
export const JSON_FILE_BYTES = 16 * 1024 * 1024;

/** A caller can reduce an import limit to fit the memory available. */
export function checkedLimit(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    refuse("BAD_OPTION", `The limit must be a whole number from 0 to ${maximum}.`);
  }
  return value;
}
