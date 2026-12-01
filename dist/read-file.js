import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { refuse } from "./errors.js";
/** Read at most the checked size, even if the file grows between its size check and the read. */
export function readBoundedFile(path, maxBytes, code, followLinks = true) {
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (followLinks ? 0 : (constants.O_NOFOLLOW ?? 0));
    const fd = openSync(path, flags);
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile())
            refuse(code, `Expected a regular file at ${path}.`);
        if (stat.size > maxBytes)
            refuse(code, `The file ${path} exceeds the available ${maxBytes} bytes.`);
        const data = Buffer.allocUnsafe(stat.size);
        let offset = 0;
        while (offset < data.length) {
            const count = readSync(fd, data, offset, data.length - offset, null);
            if (count === 0)
                break;
            offset += count;
        }
        if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0)
            refuse(code, `The size of ${path} changed while reading it.`);
        return data.subarray(0, offset);
    }
    finally {
        closeSync(fd);
    }
}
