import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { exportGamePack } from "../src/index.js";
import { installPack, pinProject, projectStatus } from "../src/node.js";
import { box, MM_Z_UP } from "./fixtures.js";

const policy = vi.hoisted(() => ({ modelBytes: undefined as number | undefined }));
vi.mock("../src/read-limits.js", async (original) => {
  const real = await original<typeof import("../src/read-limits.js")>();
  return { ...real, get MODEL_FILE_BYTES() { return policy.modelBytes ?? real.MODEL_FILE_BYTES; } };
});

function projectFolder(): string {
  const project = mkdtempSync(join(tmpdir(), "pack-file-hash-"));
  onTestFinished(() => {
    policy.modelBytes = undefined;
    rmSync(project, { recursive: true, force: true });
  });
  return project;
}

function writePack(project: string, revision: string, note = "") {
  const pack = exportGamePack({
    name: "box", revision, source: MM_Z_UP, checks: false, provenance: { note },
    bodies: [{ name: "Box", positions: box([0, 0, 0], [1, 2, 3]).positions }],
  });
  const folder = join(project, revision);
  mkdirSync(folder);
  for (const file of pack.files) writeFileSync(join(folder, file.name), file.bytes);
  return { folder, model: pack.manifest.files[0]! };
}

it("recognizes and pins files installed under an earlier import size allowance", () => {
  const project = projectFolder();
  const first = writePack(project, "first");
  const second = writePack(project, "second", "x".repeat(64 * 1024));
  installPack(first.folder, project);
  installPack(second.folder, project);
  policy.modelBytes = second.model.bytes - 1;

  expect(() => installPack(second.folder, project, { dryRun: true })).toThrow(/exceeds/);
  expect.soft(projectStatus(project).packs[0]).toMatchObject({ matches: true, pinned: false });
  expect(pinProject(project).ok).toBe(true);
  const update = installPack(first.folder, project);
  expect(update.changes).toContainEqual({
    path: "assets/box/" + first.model.name, change: "changed", from: second.model.sha256, to: first.model.sha256,
  });
});

it("reports the digest of a large local edit when force replaces it, with bounded reads", () => {
  const project = projectFolder();
  const { folder, model } = writePack(project, "first");
  installPack(folder, project);
  const path = "assets/box/" + model.name;
  const edit = Buffer.alloc(2 * 1024 * 1024 + 1, 42);
  edit[edit.length - 1] = 7;
  const digest = createHash("sha256").update(edit).digest("hex");
  writeFileSync(join(project, path), edit);
  policy.modelBytes = Math.max(model.bytes, 32 * 1024);

  const allocations = vi.spyOn(Buffer, "allocUnsafe");
  try {
    const result = installPack(folder, project, { force: true });
    expect(result.changes).toContainEqual({ path, change: "changed", from: digest, to: model.sha256, forced: true });
    expect(Math.max(...allocations.mock.calls.map(([bytes]) => bytes))).toBeLessThan(edit.length);
  } finally {
    allocations.mockRestore();
  }
  expect(createHash("sha256").update(readFileSync(join(project, path))).digest("hex")).toBe(model.sha256);
});
