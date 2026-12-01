import { refuse } from "./errors.js";
export const MODEL_FILE_BYTES = 256 * 1024 * 1024;
export const DECODED_MODEL_BYTES = 512 * 1024 * 1024;
export const JSON_FILE_BYTES = 16 * 1024 * 1024;
/** A caller can reduce an import limit to fit the memory available. */
export function checkedLimit(value, maximum) {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
        refuse("BAD_OPTION", `The limit must be a whole number from 0 to ${maximum}.`);
    }
    return value;
}
/** Check the container depth before handing file metadata to JSON.parse or a recursive consumer. */
export function parseInputJson(input, maxBytes = JSON_FILE_BYTES) {
    const limit = checkedLimit(maxBytes, JSON_FILE_BYTES);
    if (input.length > limit)
        throw new SyntaxError("JSON exceeds the byte limit.");
    const text = typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input);
    if (typeof input === "string" && text.length > limit / 3 && new TextEncoder().encode(text).length > limit) {
        throw new SyntaxError("JSON exceeds the byte limit.");
    }
    let depth = 0;
    let quoted = false;
    for (let at = 0; at < text.length; at++) {
        const c = text.charCodeAt(at);
        if (quoted && c === 92)
            at++; // A backslash quotes the next character in a string.
        else if (c === 34)
            quoted = !quoted;
        else if (!quoted && (c === 123 || c === 91)) {
            if (++depth > 64)
                throw new SyntaxError("JSON exceeds 64 levels of nesting.");
        }
        else if (!quoted && (c === 125 || c === 93))
            depth--;
    }
    return JSON.parse(text);
}
