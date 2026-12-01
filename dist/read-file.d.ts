import { type GameExportErrorCode } from "./errors.js";
/** Read at most the checked size, even if the file grows between its size check and the read. */
export declare function readBoundedFile(path: string, maxBytes: number, code: GameExportErrorCode, followLinks?: boolean): Uint8Array;
/** Hash the installed regular file, reading a fixed-size block at a time without following a link. */
export declare function installedFileHash(path: string, code: GameExportErrorCode): string;
