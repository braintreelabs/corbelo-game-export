// Filesystem fault injection leaves the project untouched when reserving a staging file fails.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { expect, it, vi } from "vitest";
import { exportGamePack, packToZip } from "../src/index.js";
import { installPack } from "../src/node.js";
import { box, MM_Z_UP } from "./fixtures.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync), rmSync: vi.fn(actual.rmSync), mkdtempSync: vi.fn(actual.mkdtempSync) };
});

it("cleans only space reserved by this install after a file creation error", () => {
  const project = fs.mkdtempSync(join(tmpdir(), "pack-cleanup-"));
  try {
    const pack = exportGamePack({ name: "box", source: MM_Z_UP, bodies: [{ name: "Box", positions: box([0, 0, 0], [1, 2, 3]).positions }] });
    const archive = join(project, "model.zip");
    fs.writeFileSync(archive, packToZip(pack));
    vi.mocked(fs.mkdtempSync).mockClear();
    vi.mocked(fs.rmSync).mockClear();
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => { throw Object.assign(new Error("File creation refused"), { code: "EEXIST" }); });

    expect(() => installPack(archive, project)).toThrow("File creation refused");
    const reserved = vi.mocked(fs.mkdtempSync).mock.results.map((result) => String(result.value));
    for (const [path] of vi.mocked(fs.rmSync).mock.calls) {
      expect(reserved.some((dir) => String(path) === dir || String(path).startsWith(dir + sep))).toBe(true);
    }
    expect(fs.existsSync(join(project, "corbelo-game-export.lock.json"))).toBe(false);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});
