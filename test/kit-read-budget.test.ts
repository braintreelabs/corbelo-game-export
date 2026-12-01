import { expect, it, vi } from "vitest";
import { checkKit, readPack, resolveKit } from "../src/index.js";
import { box, MM_Z_UP } from "./fixtures.js";

const budget = vi.hoisted(() => ({ bytes: undefined as number | undefined }));
vi.mock("../src/read-limits.js", async (original) => {
  const limits = await original<typeof import("../src/read-limits.js")>();
  return { ...limits, get DECODED_MODEL_BYTES() { return budget.bytes ?? limits.DECODED_MODEL_BYTES; } };
});

it("charges the visible indices and coordinates retained from every kit piece", () => {
  const { positions } = box([0, 0, 0], [1000, 1000, 1000]);
  const kit = resolveKit({
    name: "blocks", source: MM_Z_UP, grid: { moduleMeters: 1, storeyMeters: 1 }, collision: "none",
    pieces: Array.from({ length: 16 }, (_, i) => ({ name: `block${i}`, bodies: [{ name: "Box", positions }] })),
  });
  const body = readPack(kit.pieces[0]!.glb).bodies[0]!;
  // Kit measurements keep 64-bit coordinates and the visible mesh's triangle indices.
  const retainedPerBox = body.positions.length * Float64Array.BYTES_PER_ELEMENT + body.indices.byteLength;
  budget.bytes = kit.pieces.length * retainedPerBox - 1;
  try {
    expect(() => checkKit({ ...kit, pieces: kit.pieces.slice(0, 1) })).not.toThrow();
    expect(() => checkKit(kit)).toThrow(expect.objectContaining({ code: "BAD_GLB", message: expect.stringContaining("byte limit") }));
  } finally {
    budget.bytes = undefined;
  }
});
