import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { refuse, type GameExportErrorCode } from "./errors.js";

function withRegularFile<T>(path: string, code: GameExportErrorCode, followLinks: boolean, read: (fd: number, size: number) => T): T {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (followLinks ? 0 : (constants.O_NOFOLLOW ?? 0));
  const fd = openSync(path, flags);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) refuse(code, `Expected a regular file at ${path}.`);
    return read(fd, stat.size);
  } finally {
    closeSync(fd);
  }
}

/** Read at most the checked size, even if the file grows between its size check and the read. */
export function readBoundedFile(path: string, maxBytes: number, code: GameExportErrorCode, followLinks = true): Uint8Array {
  return withRegularFile(path, code, followLinks, (fd, size) => {
    if (size > maxBytes) refuse(code, `The file ${path} exceeds the available ${maxBytes} bytes.`);
    const data = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) refuse(code, `The size of ${path} changed while reading it.`);
    return data.subarray(0, offset);
  });
}

/** Hash the installed regular file, reading a fixed-size block at a time without following a link. */
export function installedFileHash(path: string, code: GameExportErrorCode): string {
  return withRegularFile(path, code, false, (fd, size) => {
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.max(1, Math.min(64 * 1024, size)));
    let remaining = size;
    while (remaining > 0) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, remaining), null);
      if (count === 0) refuse(code, `The size of ${path} changed while reading it.`);
      hash.update(buffer.subarray(0, count));
      remaining -= count;
    }
    if (readSync(fd, buffer, 0, 1, null) !== 0) refuse(code, `The size of ${path} changed while reading it.`);
    return hash.digest("hex");
  });
}
