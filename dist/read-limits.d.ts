export declare const MODEL_FILE_BYTES: number;
export declare const DECODED_MODEL_BYTES: number;
export declare const JSON_FILE_BYTES: number;
/** A caller can reduce an import limit to fit the memory available. */
export declare function checkedLimit(value: number, maximum: number): number;
/** Check the container depth before handing file metadata to JSON.parse or a recursive consumer. */
export declare function parseInputJson(input: string | Uint8Array, maxBytes?: number): unknown;
