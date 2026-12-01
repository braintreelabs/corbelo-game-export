export declare const PACK_READ_LIMITS: Readonly<{
    maxArchiveBytes: number;
    maxFileBytes: number;
    maxTotalBytes: number;
    maxEntries: 4096;
    maxDepth: 16;
}>;
export type PackReadLimits = {
    [K in keyof typeof PACK_READ_LIMITS]: number;
};
/** Callers can use a smaller budget for an individual import. */
export declare function packReadLimits(requested?: Partial<PackReadLimits>): PackReadLimits;
