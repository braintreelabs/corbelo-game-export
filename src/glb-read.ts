import { checkedLimit, DECODED_MODEL_BYTES, JSON_FILE_BYTES, MODEL_FILE_BYTES, parseInputJson } from "./read-limits.js";
import { refuse } from "./errors.js";
import { EXTRAS_KEY, GLB_CHUNK_BIN, GLB_CHUNK_JSON, GLB_MAGIC, type GltfJson } from "./gltf.js";
import type { EngineProfile } from "./profiles.js";
import type { JsonValue, PackExtras, PackFacts, Vec3 } from "./types.js";

export interface GlbDocument {
  json: GltfJson;
  /** The binary chunk. Empty when the file has none. */
  bin: Uint8Array;
}

export type AccessorArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Uint32Array | Float32Array;

const COMPONENTS: Record<number, { bytes: number; read: (view: DataView, at: number) => number; make: (length: number) => AccessorArray }> = {
  5120: { bytes: 1, read: (view, at) => view.getInt8(at), make: (length) => new Int8Array(length) },
  5121: { bytes: 1, read: (view, at) => view.getUint8(at), make: (length) => new Uint8Array(length) },
  5122: { bytes: 2, read: (view, at) => view.getInt16(at, true), make: (length) => new Int16Array(length) },
  5123: { bytes: 2, read: (view, at) => view.getUint16(at, true), make: (length) => new Uint16Array(length) },
  5125: { bytes: 4, read: (view, at) => view.getUint32(at, true), make: (length) => new Uint32Array(length) },
  5126: { bytes: 4, read: (view, at) => view.getFloat32(at, true), make: (length) => new Float32Array(length) },
};

const MAX_MESH_PARTS = 65_536;

const TYPE_SIZES: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

/** Splits a GLB file into its JSON document and binary chunk. */
export function readGlb(glb: Uint8Array, limits: { maxBytes?: number }): GlbDocument;
export function readGlb(glb: Uint8Array): GlbDocument;
export function readGlb(glb: Uint8Array, limits: { maxBytes?: number } = {}): GlbDocument {
  if (!(glb instanceof Uint8Array)) refuse("BAD_GLB", "A GLB must be given as a Uint8Array.");
  if (glb.length > checkedLimit(limits.maxBytes ?? MODEL_FILE_BYTES, MODEL_FILE_BYTES)) refuse("BAD_GLB", "The GLB exceeds the file byte limit.");
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.length < 20 || view.getUint32(0, true) !== GLB_MAGIC) refuse("BAD_GLB", "This is not a GLB file: the first four bytes are not \"glTF\".");
  if (view.getUint32(4, true) !== 2) refuse("BAD_GLB", `Only GLB version 2 is supported. This file is version ${view.getUint32(4, true)}.`);
  const total = view.getUint32(8, true);
  if (total > glb.length) refuse("BAD_GLB", `The GLB header says ${total} bytes but only ${glb.length} were given.`);

  let json: GltfJson | undefined;
  let bin: Uint8Array = new Uint8Array(0);
  let at = 12;
  while (at + 8 <= total) {
    const length = view.getUint32(at, true);
    const kind = view.getUint32(at + 4, true);
    const start = at + 8;
    if (start + length > total) refuse("BAD_GLB", "A GLB chunk runs past the end of the file.");
    if (kind === GLB_CHUNK_JSON && json === undefined) {
      if (length > JSON_FILE_BYTES) refuse("BAD_GLB", "The GLB exceeds the JSON byte limit.");
      try {
        json = parseInputJson(glb.subarray(start, start + length)) as GltfJson;
      } catch (error) {
        refuse("BAD_GLB", `The GLB's JSON chunk cannot be read: ${(error as Error).message}`);
      }
    } else if (kind === GLB_CHUNK_BIN && bin.length === 0) {
      bin = glb.subarray(start, start + length);
    }
    at = start + ((length + 3) & ~3);
  }
  if (json === undefined || typeof json !== "object" || json === null || typeof json.asset !== "object" || json.asset === null) {
    refuse("BAD_GLB", "The GLB has no glTF JSON document.");
  }
  return { json, bin };
}

/**
 * Reads one accessor into a typed array of its component type, all components in a row.
 * Handles byte offsets and interleaved views. Sparse accessors and external buffers are refused.
 */
export function readAccessor(document: GlbDocument, index: number, limits: { maxDecodedBytes?: number }): AccessorArray;
export function readAccessor(document: GlbDocument, index: number): AccessorArray;
export function readAccessor(document: GlbDocument, index: number, limits: { maxDecodedBytes?: number } = {}): AccessorArray {
  return decodeAccessor(document, index, checkedLimit(limits.maxDecodedBytes ?? DECODED_MODEL_BYTES, DECODED_MODEL_BYTES));
}

function decodeAccessor(document: GlbDocument, index: number, maxBytes: number): AccessorArray {
  const accessor = document.json.accessors?.[index];
  if (!Number.isSafeInteger(index) || !accessor) refuse("BAD_GLB", `Accessor ${index} does not exist.`);
  if (accessor.sparse !== undefined) refuse("BAD_GLB", `Accessor ${index} is sparse, which this reader does not support.`);
  const component = COMPONENTS[accessor.componentType];
  const size = TYPE_SIZES[accessor.type];
  if (!component || !size || !Object.hasOwn(COMPONENTS, accessor.componentType) || !Object.hasOwn(TYPE_SIZES, accessor.type)) {
    refuse("BAD_GLB", `Accessor ${index} has an unknown type (${accessor.type}, component ${accessor.componentType}).`);
  }
  const count = accessor.count;
  if (!Number.isSafeInteger(count) || count < 0) refuse("BAD_GLB", `Accessor ${index} has an invalid count.`);
  const elementBytes = component.bytes * size;
  if (count * elementBytes > maxBytes) refuse("BAD_GLB", "The mesh exceeds the decoded byte limit.");
  const offset = accessor.byteOffset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) refuse("BAD_GLB", `Accessor ${index} has an invalid offset.`);
  if (accessor.bufferView === undefined) {
    if (offset !== 0) refuse("BAD_GLB", `Accessor ${index} needs a buffer view for its offset.`);
    return component.make(count * size);
  }
  const bufferView = document.json.bufferViews?.[accessor.bufferView];
  if (!Number.isSafeInteger(accessor.bufferView) || !bufferView) refuse("BAD_GLB", `Accessor ${index} points at buffer view ${accessor.bufferView}, which does not exist.`);
  const buffer = document.json.buffers?.[0];
  if (bufferView.buffer !== 0 || !buffer || buffer.uri !== undefined) {
    refuse("BAD_GLB", `Accessor ${index} uses a buffer outside the GLB, which this reader does not support.`);
  }
  const stride = bufferView.byteStride ?? elementBytes;
  if (!Number.isSafeInteger(stride) || stride < elementBytes || stride % component.bytes !== 0) refuse("BAD_GLB", `Accessor ${index} has an invalid byte stride.`);
  const viewOffset = bufferView.byteOffset ?? 0;
  const viewLength = bufferView.byteLength;
  const start = viewOffset + offset;
  const end = count === 0 ? start : start + stride * (count - 1) + elementBytes;
  if (!Number.isSafeInteger(buffer.byteLength) || !Number.isSafeInteger(viewOffset) || viewOffset < 0 || !Number.isSafeInteger(viewLength) || viewLength < 0 ||
      viewOffset + viewLength > Math.min(buffer.byteLength, document.bin.length) || end > viewOffset + viewLength) {
    refuse("BAD_GLB", `Accessor ${index} reads past the end of its buffer view.`);
  }
  const out = component.make(count * size);
  const view = new DataView(document.bin.buffer, document.bin.byteOffset, document.bin.byteLength);
  for (let element = 0; element < accessor.count; element += 1) {
    for (let part = 0; part < size; part += 1) {
      out[element * size + part] = component.read(view, start + element * stride + part * component.bytes);
    }
  }
  return out;
}

export interface PackMaterial {
  name: string;
  baseColorFactor: [number, number, number, number];
  metallicFactor: number;
  roughnessFactor: number;
}

/** One primitive of a body's mesh: the triangles that share a material. */
export interface PackSurface {
  material: PackMaterial | null;
  /** Where its vertices start in the body's `positions` and `normals`. */
  firstVertex: number;
  vertices: number;
  /** Where its triangles start in the body's `indices`. */
  firstTriangle: number;
  triangles: number;
}

export interface PackBody {
  /** Node name. */
  name: string;
  /** Node translation in metres. */
  translation: Vec3;
  /** x, y, z per vertex, relative to the node: every surface's vertices, one surface after another. */
  positions: Float32Array;
  /** One per vertex. Empty when a primitive of the mesh has none. */
  normals: Float32Array;
  /** u, v per vertex. Empty when a primitive of the mesh has no texture coordinates. */
  texcoords: Float32Array;
  /** Three vertex numbers per triangle, counted in `positions`: every surface's triangles, in the same order. */
  indices: Uint32Array;
  /** The material of the first surface. A body with several colours has one for each: see `surfaces`. */
  material: PackMaterial | null;
  /** One per primitive of the mesh, in the file's order. A body has one for each of its colours. */
  surfaces: PackSurface[];
}

export interface PackContents {
  generator: string | null;
  /** Null when the file was not written by this package. */
  profile: EngineProfile | null;
  facts: PackFacts | null;
  provenance: JsonValue | null;
  bodies: PackBody[];
}

/**
 * Reads a GLB written by this package back into plain arrays: one entry per body, with every
 * primitive of its mesh at full detail, plus the facts, profile and provenance from the scene
 * extras. Collision shapes, lower detail levels and attach points are not bodies: the facts say
 * which nodes and meshes they are.
 *
 * A file without facts gives one entry per mesh node at the top of the scene.
 */
export function readPack(glb: Uint8Array | GlbDocument, limits: { maxDecodedBytes?: number }): PackContents;
export function readPack(glb: Uint8Array | GlbDocument): PackContents;
export function readPack(glb: Uint8Array | GlbDocument, limits: { maxDecodedBytes?: number } = {}): PackContents {
  const document = glb instanceof Uint8Array ? readGlb(glb) : glb;
  let remaining = checkedLimit(limits.maxDecodedBytes ?? DECODED_MODEL_BYTES, DECODED_MODEL_BYTES);
  function read(index: number): AccessorArray {
    const values = decodeAccessor(document, index, remaining);
    remaining -= values.byteLength;
    return values;
  }
  const { json } = document;
  const scene = json.scenes?.[json.scene ?? 0];
  const extras = scene?.extras?.[EXTRAS_KEY] as PackExtras | undefined;
  const bodies: PackBody[] = [];
  // The facts name the node and the mesh of each body. A body with detail levels may have its
  // mesh on a child of its node, so the two are not always one node.
  const bodyFacts = extras?.facts?.bodies;
  const nodes = scene?.nodes ?? [];
  const count = bodyFacts?.length ?? nodes.length;
  if (!Number.isSafeInteger(count) || count > MAX_MESH_PARTS) refuse("BAD_GLB", "The file lists too many mesh nodes.");
  let primitiveCount = 0;
  for (let at = 0; at < count; at += 1) {
    const nodeIndex = bodyFacts === undefined ? nodes[at]! : bodyFacts[at]!.node;
    const meshIndex = bodyFacts === undefined ? json.nodes?.[nodeIndex]?.mesh : bodyFacts[at]!.mesh;
    const node = json.nodes?.[nodeIndex];
    const primitives = meshIndex === undefined ? undefined : json.meshes?.[meshIndex]?.primitives;
    if (node === undefined || primitives === undefined || primitives.length === 0) continue;
    primitiveCount += primitives.length;
    if (primitiveCount > MAX_MESH_PARTS) refuse("BAD_GLB", "The file lists too many mesh primitives.");
    const parts = primitives.map((primitive) => {
      const position = primitive.attributes["POSITION"];
      const normal = primitive.attributes["NORMAL"];
      const texcoord = primitive.attributes["TEXCOORD_0"];
      if (position === undefined) refuse("BAD_GLB", `Node "${node.name ?? nodeIndex}" has a mesh without positions.`);
      const positions = read(position);
      const source = primitive.material === undefined ? undefined : json.materials?.[primitive.material];
      const pbr = source?.pbrMetallicRoughness;
      const material: PackMaterial | null =
        source === undefined
          ? null
          : {
              name: source.name ?? "",
              baseColorFactor: (pbr?.baseColorFactor ?? [1, 1, 1, 1]) as [number, number, number, number],
              metallicFactor: pbr?.metallicFactor ?? 1,
              roughnessFactor: pbr?.roughnessFactor ?? 1,
            };
      return {
        positions,
        normals: normal === undefined ? undefined : read(normal),
        texcoords: texcoord === undefined ? undefined : read(texcoord),
        indices: primitive.indices === undefined ? undefined : read(primitive.indices),
        material,
      };
    });

    const vertexCount = parts.reduce((total, part) => total + part.positions.length / 3, 0);
    const cornerCount = parts.reduce((total, part) => total + (part.indices?.length ?? part.positions.length / 3), 0);
    const withNormals = parts.every((part) => part.normals !== undefined);
    const withTexcoords = parts.every((part) => part.texcoords !== undefined);
    const componentsPerVertex = 3 + (withNormals ? 3 : 0) + (withTexcoords ? 2 : 0);
    const combinedBytes = (vertexCount * componentsPerVertex + cornerCount) * 4;
    if (combinedBytes > remaining) refuse("BAD_GLB", "The mesh exceeds the decoded byte limit.");
    remaining -= combinedBytes;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(withNormals ? vertexCount * 3 : 0);
    const texcoords = new Float32Array(withTexcoords ? vertexCount * 2 : 0);
    const indices = new Uint32Array(cornerCount);
    const surfaces: PackSurface[] = [];
    let firstVertex = 0;
    let firstCorner = 0;
    for (const part of parts) {
      const vertices = part.positions.length / 3;
      const corners = part.indices?.length ?? vertices;
      positions.set(part.positions, firstVertex * 3);
      if (withNormals) normals.set(part.normals!, firstVertex * 3);
      if (withTexcoords) texcoords.set(part.texcoords!, firstVertex * 2);
      for (let corner = 0; corner < corners; corner += 1) indices[firstCorner + corner] = firstVertex + (part.indices?.[corner] ?? corner);
      surfaces.push({ material: part.material, firstVertex, vertices, firstTriangle: firstCorner / 3, triangles: corners / 3 });
      firstVertex += vertices;
      firstCorner += corners;
    }
    const translation = node.translation ?? [0, 0, 0];
    bodies.push({
      name: node.name ?? "",
      translation: [translation[0] ?? 0, translation[1] ?? 0, translation[2] ?? 0],
      positions,
      normals,
      texcoords,
      indices,
      material: surfaces[0]!.material,
      surfaces,
    });
  }
  return {
    generator: json.asset.generator ?? null,
    profile: extras?.profile ?? null,
    facts: extras?.facts ?? null,
    provenance: extras?.provenance ?? null,
    bodies,
  };
}
