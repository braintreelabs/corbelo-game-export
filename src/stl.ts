import { checkedLimit, MODEL_FILE_BYTES } from "./read-limits.js";
import { refuse } from "./errors.js";

export interface StlMesh {
  /** Triangle soup: nine numbers per triangle, in the file's own units and axes. */
  positions: Float32Array;
  triangles: number;
  format: "binary" | "ascii";
  /** The name after `solid` in an ASCII file. Null for binary files and unnamed solids. */
  name: string | null;
}

const BINARY_HEADER_BYTES = 84;
const BINARY_TRIANGLE_BYTES = 50;
const MAX_STL_TRIANGLES = Math.floor((MODEL_FILE_BYTES - BINARY_HEADER_BYTES) / BINARY_TRIANGLE_BYTES);

function coordinate(value: number): number {
  if (!Number.isFinite(value)) refuse("BAD_STL", "Non-finite STL coordinate.");
  return value;
}

export interface StlReadLimits {
  maxBytes?: number;
  maxTriangles?: number;
}

/**
 * Reads a binary or ASCII STL file. The normals stored in the file are ignored; the exporter
 * computes its own. A file is binary when its length matches its triangle count exactly,
 * whatever its first bytes say, and ASCII when it starts with `solid`.
 */
export function readStl(data: Uint8Array, limits: StlReadLimits): StlMesh;
export function readStl(data: Uint8Array): StlMesh;
export function readStl(data: Uint8Array, limits: StlReadLimits = {}): StlMesh {
  if (!(data instanceof Uint8Array)) refuse("BAD_STL", "Expected STL bytes as a Uint8Array.");
  if (data.length > checkedLimit(limits.maxBytes ?? MODEL_FILE_BYTES, MODEL_FILE_BYTES)) refuse("BAD_STL", "The STL exceeds the file byte limit.");
  const maxTriangles = checkedLimit(limits.maxTriangles ?? MAX_STL_TRIANGLES, MAX_STL_TRIANGLES);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= BINARY_HEADER_BYTES) {
    const triangles = view.getUint32(80, true);
    if (data.length === BINARY_HEADER_BYTES + triangles * BINARY_TRIANGLE_BYTES) {
      if (triangles > maxTriangles) refuse("BAD_STL", "The STL exceeds the triangle limit.");
      const positions = new Float32Array(triangles * 9);
      for (let t = 0; t < triangles; t += 1) {
        // Each record is a normal (skipped), three vertices and two attribute bytes.
        const at = BINARY_HEADER_BYTES + t * BINARY_TRIANGLE_BYTES + 12;
        for (let k = 0; k < 9; k += 1) positions[t * 9 + k] = coordinate(view.getFloat32(at + k * 4, true));
      }
      return { positions, triangles, format: "binary", name: null };
    }
  }

  const text = new TextDecoder("utf-8").decode(data);
  const header = /^\s*solid\b[ \t]*([^\r\n]*)/i.exec(text);
  if (header === null) {
    refuse(
      "BAD_STL",
      data.length >= BINARY_HEADER_BYTES
        ? `This is not an STL file: it does not start with "solid", and as a binary STL its header says ${view.getUint32(80, true)} triangles, which does not match its ${data.length} bytes.`
        : "STL is too short to be binary and lacks the \"solid\" header.",
    );
  }
  const values: number[] = [];
  // Solid names are free text, even when they contain a word like "vertex".
  const geometry = text.replace(/^[ \t]*(?:end)?solid\b[^\r\n]*/gim, "");
  const words = /\S+/g;
  let facets = 0;
  let facetStart: number | undefined;
  function finishFacet(): void {
    if (facetStart === undefined) return;
    const vertices = (values.length - facetStart) / 3;
    if (vertices !== 3) refuse("BAD_STL", `ASCII STL: facet ${facets} has ${vertices} vertices. Every facet needs exactly three.`);
    facetStart = undefined;
  }
  for (let match = words.exec(geometry); match !== null; match = words.exec(geometry)) {
    const token = match[0].toLowerCase();
    if (token === "facet" || token === "endfacet") finishFacet();
    if (token === "facet") {
      facets += 1;
      if (facets > maxTriangles) refuse("BAD_STL", "The STL exceeds the triangle limit.");
      facetStart = values.length;
    }
    if (token !== "vertex") continue;
    if (facetStart === undefined) refuse("BAD_STL", "ASCII STL: found a vertex outside a facet.");
    if (values.length - facetStart >= 9) refuse("BAD_STL", `ASCII STL: facet ${facets} has more than three vertices.`);
    for (let k = 0; k < 3; k += 1) {
      const word = words.exec(geometry)?.[0];
      const value = Number(word);
      if (Number.isNaN(value)) refuse("BAD_STL", `ASCII STL: vertex ${Math.floor(values.length / 3) + 1} has a coordinate that is not a number (${JSON.stringify(word?.slice(0, 40) ?? "")}).`);
      values.push(coordinate(Math.fround(value)));
    }
  }
  finishFacet();
  const name = header[1]!.trim();
  return { positions: Float32Array.from(values), triangles: facets, format: "ascii", name: name === "" ? null : name };
}
