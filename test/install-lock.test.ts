import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportGamePack, LOCK_FILE_NAME, type JsonValue } from "../src/index.js";
import { installPack, pinProject, projectStatus, readPackFrom } from "../src/node.js";
import { box, MM_Z_UP } from "./fixtures.js";

// Run the real UTF-8 and nesting checks with a smaller byte budget for these fixtures.
const { jsonBytes } = vi.hoisted(() => ({ jsonBytes: 32 * 1024 }));
vi.mock("../src/read-limits.js", async (original) => {
  const limits = await original<typeof import("../src/read-limits.js")>();
  return { ...limits, JSON_FILE_BYTES: jsonBytes, parseInputJson: (input: string | Uint8Array, maxBytes = jsonBytes) => limits.parseInputJson(input, maxBytes) };
});

const pack = exportGamePack({ name: "box", source: MM_Z_UP, checks: false, bodies: [{ name: "Box", positions: box([0, 0, 0], [1, 2, 3]).positions }] });
let root: string;
let source: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pack-lock-"));
  source = join(root, "source");
  project = join(root, "project");
  mkdirSync(source);
  mkdirSync(project);
  for (const file of pack.files) writeFileSync(join(source, file.name), file.bytes);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function writeManifest(changes: { revision?: string; provenance?: JsonValue }): void {
  writeFileSync(join(source, "box.pack.json"), JSON.stringify({ ...pack.manifest, ...changes }));
}

it.each([true, false])("checks the lock's nesting before installing files (dry run %s)", (dryRun) => {
  let provenance: JsonValue = "box";
  // Readable in the manifest, two containers deeper once the pack joins the project's list.
  for (let depth = 0; depth < 62; depth++) provenance = [provenance];
  writeManifest({ provenance });
  expect(readPackFrom(source).name).toBe("box");
  expect(() => installPack(source, project, { dryRun })).toThrow(expect.objectContaining({ code: "BAD_LOCK", message: expect.stringContaining("nesting") }));
  expect(readdirSync(project)).toEqual([]);
});

it("checks the serialized lock's UTF-8 size before installing", () => {
  // A first install writes the revision both as installed and as pinned.
  writeManifest({ revision: "片".repeat(Math.ceil(jsonBytes / 5)) });
  expect(readPackFrom(source).name).toBe("box");
  expect(() => installPack(source, project)).toThrow(expect.objectContaining({ code: "BAD_LOCK", message: expect.stringContaining("byte") }));
  expect(readdirSync(project)).toEqual([]);
});

it("keeps the previous lock when pinning would exceed the byte budget", () => {
  writeManifest({ revision: "first" });
  installPack(source, project);
  writeManifest({ revision: "片".repeat(Math.ceil(jsonBytes / 5)) });
  installPack(source, project);
  const before = readFileSync(join(project, LOCK_FILE_NAME));
  expect(projectStatus(project).packs[0]).toMatchObject({ pinned: false, matches: true });
  expect(() => pinProject(project)).toThrow(expect.objectContaining({ code: "BAD_LOCK", message: expect.stringContaining("byte") }));
  expect(readFileSync(join(project, LOCK_FILE_NAME)).equals(before)).toBe(true);
});
