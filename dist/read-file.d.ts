import { type GameExportErrorCode } from "./errors.js";
/** Read at most the checked size, even if the file grows between its size check and the read. */
export declare function readBoundedFile(path: string, maxBytes: number, code: GameExportErrorCode, followLinks?: boolean): Uint8Array;
