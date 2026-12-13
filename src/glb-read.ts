import { checkedLimit, DECODED_MODEL_BYTES, MODEL_FILE_BYTES, parseInputJson } from "./read-limits.js";
import { refuse } from "./errors.js";
import { EXTRAS_KEY, GLB_CHUNK_BIN, GLB_CHUNK_JSON, GLB_MAGIC, MODE_TRIANGLES, type GltfJson } from "./gltf.js";
import type { EngineProfile } from "./profiles.js";
import type { JsonValue, PackExtras, PackFacts, Vec3 } from "./types.js";

export interface GlbDocument {
  json: GltfJson;
  /** The binary chunk. Empty when the file has none. */
  bin: Uint8Array;
}

export type AccessorArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Uint32Array | Float32Array;

function bad(message: string): never {
  refuse("BAD_GLB", message);
}

function natural(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

// glTF component codes start at 5120. Signed 32-bit integers are unused.
const COMPONENTS = [Int8Array, Uint8Array, Int16Array, Uint16Array, undefined, Uint32Array, Float32Array] as const;
const READ = ["getInt8", "getUint8", "getInt16", "getUint16", undefined, "getUint32", "getFloat32"] as const;

const MAX_MESH_PARTS = 65_536;

const TYPE_SIZES: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

/** Splits a GLB file into its JSON document and binary chunk. */
export function readGlb(glb: Uint8Array, limits: { maxBytes?: number }): GlbDocument;
export function readGlb(glb: Uint8Array): GlbDocument;
export function readGlb(glb: Uint8Array, limits: { maxBytes?: number } = {}): GlbDocument {
  if (!(glb instanceof Uint8Array)) bad("Expected a Uint8Array.");
  if (glb.length > checkedLimit(limits.maxBytes ?? MODEL_FILE_BYTES, MODEL_FILE_BYTES)) bad("GLB exceeds the byte limit.");
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.length < 20 || view.getUint32(0, true) !== GLB_MAGIC) bad("The first four bytes are not \"glTF\".");
  if (view.getUint32(4, true) !== 2) bad(`Unsupported GLB version ${view.getUint32(4, true)}.`);
  const total = view.getUint32(8, true);
  if (total > glb.length) bad(`The GLB header says ${total} bytes but only ${glb.length} were given.`);
  if (total !== glb.length) bad("Incorrect GLB length.");
  let json: GltfJson | undefined;
  let bin: Uint8Array = new Uint8Array(0);
  let at = 12;
  let chunk = 0;
  while (at < total) {
    if (at + 8 > total) bad("GLB header incomplete.");
    const length = view.getUint32(at, true);
    const kind = view.getUint32(at + 4, true);
    const start = at + 8;
    if (start + length > total) bad("Truncated GLB chunk.");
    if (length % 4 !== 0) bad("Invalid chunk boundary.");
    if ((chunk === 0) !== (kind === GLB_CHUNK_JSON)) bad("Expected a single JSON chunk first.");
    if (kind === GLB_CHUNK_JSON) {
      try {
        json = parseInputJson(glb.subarray(start, start + length)) as GltfJson;
      } catch (error) {
        bad(`The GLB's JSON chunk cannot be read: ${(error as Error).message}`);
      }
    } else if (kind === GLB_CHUNK_BIN) {
      if (chunk !== 1) bad("Unexpected binary chunk.");
      bin = glb.subarray(start, start + length);
    }
    at = start + length;
    chunk++;
  }
  if (json?.asset?.version !== "2.0") bad("Expected glTF 2.0.");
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
  if (!natural(index) || !accessor) bad(`Accessor ${index} does not exist.`);
  if (accessor.sparse !== undefined) bad(`Unsupported sparse accessor ${index}.`);
  const code = accessor.componentType - 5120;
  const ArrayType = COMPONENTS[code], read = READ[code];
  const size = TYPE_SIZES[accessor.type];
  if (!natural(accessor.componentType) || !ArrayType || !read || typeof accessor.type !== "string" || !natural(size))
    bad(`Unknown type for accessor ${index}.`);
  const bytes = ArrayType.BYTES_PER_ELEMENT;
  const count = accessor.count;
  if (!natural(count) || !count) bad(`Invalid count for accessor ${index}.`);
  if (count * bytes * size > maxBytes) bad("Mesh exceeds byte limit.");
  const offset = accessor.byteOffset ?? 0;
  if (!natural(offset) || (accessor.bufferView === undefined && offset)) bad(`Invalid offset for accessor ${index}.`);
  if (accessor.bufferView === undefined) return new ArrayType(count * size);
  const bufferView = document.json.bufferViews?.[accessor.bufferView];
  if (!natural(accessor.bufferView) || !bufferView) bad(`Missing buffer view for accessor ${index}.`);
  const buffer = document.json.buffers?.[0];
  if (bufferView.buffer !== 0 || !buffer || buffer.uri !== undefined) {
    bad(`External buffer for accessor ${index}.`);
  }
  // glTF aligns each matrix column to four bytes, including columns
  // within a single matrix. The last column can omit its trailing padding.
  const columns = accessor.type.startsWith("MAT") ? Math.sqrt(size) : 1;
  const rows = size / columns;
  const columnBytes = rows * bytes;
  const columnStride = columns === 1 ? columnBytes : Math.ceil(columnBytes / 4) * 4;
  const packedStride = columns * columnStride;
  const stride = bufferView.byteStride ?? packedStride;
  if (!natural(stride) || stride < packedStride ||
      (bufferView.byteStride !== undefined && (stride % 4 !== 0 || stride > 252))) bad(`Invalid stride for accessor ${index}.`);
  const viewOffset = bufferView.byteOffset ?? 0;
  const viewLength = bufferView.byteLength;
  const start = viewOffset + offset;
  if (offset % bytes !== 0 || start % (columns === 1 ? bytes : 4) !== 0)
    bad(`Misaligned accessor ${index}.`);
  const end = start + stride * (count - 1) + (columns - 1) * columnStride + columnBytes;
  if (!natural(buffer.byteLength) || !natural(viewOffset) || !natural(viewLength) ||
      viewOffset + viewLength > Math.min(buffer.byteLength, document.bin.length) || end > viewOffset + viewLength) {
    bad(`Accessor ${index} reads past the end of its buffer view.`);
  }
  const out = new ArrayType(count * size);
  const { buffer: data, byteOffset, byteLength } = document.bin;
  const view = new DataView(data, byteOffset, byteLength);
  let dest = 0;
  for (let element = 0; element < count; element += 1) {
    for (let col = 0; col < columns; col += 1) {
      const base = start + element * stride + col * columnStride;
      for (let row = 0; row < rows; row += 1) {
        const value = view[read](base + row * bytes, true);
        if (!Number.isFinite(value)) bad(`Nonfinite accessor ${index}.`);
        out[dest++] = value;
      }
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
  const { json } = document;
  function read(id: number, type: "VEC3" | "VEC2" | "SCALAR", count?: number): AccessorArray {
    const a = json.accessors?.[id];
    if (!a || a.type !== type || (count !== undefined && count !== a.count))
      bad(`Wrong shape for ${type} accessor ${id}.`);
    const c = a.componentType;
    const valid = type === "SCALAR" ? !a.normalized && [5121, 5123, 5125].includes(c) :
      c === 5126 ? !a.normalized : type === "VEC2" && a.normalized && (c === 5121 || c === 5123);
    if (!valid) bad(`Invalid components for accessor ${id}.`);
    const values = decodeAccessor(document, id, remaining);
    remaining -= values.byteLength;
    return values;
  }
  const scene = json.scenes?.[json.scene ?? 0];
  const extras = scene?.extras?.[EXTRAS_KEY] as PackExtras | undefined;
  const bodies: PackBody[] = [];
  // The facts name the node and the mesh of each body. A body with detail levels may have its
  // mesh on a child of its node, so the two are not always one node.
  const bodyFacts = extras?.facts?.bodies;
  const entries = bodyFacts ?? scene?.nodes ?? [];
  if (!Array.isArray(entries) || entries.length > MAX_MESH_PARTS) bad("Invalid scene node list.");
  let primitiveCount = 0;
  for (let i = 0; i < entries.length; i++) {
    const nodeIndex = bodyFacts ? bodyFacts[i]?.node : scene?.nodes?.[i];
    const node = natural(nodeIndex) && json.nodes?.[nodeIndex];
    if (!node) bad("Missing scene node.");
    const meshIndex = bodyFacts ? bodyFacts[i]!.mesh : node.mesh;
    if (!bodyFacts && meshIndex === undefined) continue; // Cameras and groups.
    const primitives = natural(meshIndex) && json.meshes?.[meshIndex]?.primitives;
    if (!Array.isArray(primitives) || !primitives.length || primitiveCount + primitives.length > MAX_MESH_PARTS)
      bad("Invalid mesh primitive list.");
    primitiveCount += primitives.length;
    let vertexCount = 0, cornerCount = 0;
    let withNormals = true, withTexcoords = true;
    const parts = primitives.map((primitive) => {
      if (!primitive?.attributes || (primitive.mode !== undefined && primitive.mode !== MODE_TRIANGLES))
        bad("Expected triangles.");
      const { POSITION, NORMAL, TEXCOORD_0 } = primitive.attributes;
      const positions = read(POSITION!, "VEC3");
      const count = positions.length / 3;
      const normals = NORMAL === undefined ? undefined : read(NORMAL, "VEC3", count);
      const texcoords = TEXCOORD_0 === undefined ? undefined : read(TEXCOORD_0, "VEC2", count);
      const indices = primitive.indices === undefined ? undefined : read(primitive.indices, "SCALAR");
      const corners = indices?.length ?? count;
      if (corners % 3) bad("Triangles need three corners.");
      vertexCount += count;
      cornerCount += corners;
      if (!normals) withNormals = false;
      if (!texcoords) withTexcoords = false;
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
      return { positions, normals, texcoords, indices, material, vertices: count, corners };
    });

    const componentsPerVertex = 3 + (withNormals ? 3 : 0) + (withTexcoords ? 2 : 0);
    const combinedBytes = (vertexCount * componentsPerVertex + cornerCount) * 4;
    if (combinedBytes > remaining) bad("Mesh exceeds byte limit.");
    remaining -= combinedBytes;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(withNormals ? vertexCount * 3 : 0);
    const texcoords = new Float32Array(withTexcoords ? vertexCount * 2 : 0);
    const indices = new Uint32Array(cornerCount);
    const surfaces: PackSurface[] = [];
    let firstVertex = 0;
    let firstCorner = 0;
    for (const part of parts) {
      const { vertices, corners } = part;
      positions.set(part.positions, firstVertex * 3);
      if (withNormals) normals.set(part.normals!, firstVertex * 3);
      if (withTexcoords) {
        const uv = part.texcoords!;
        if (uv instanceof Float32Array) texcoords.set(uv, firstVertex * 2);
        else {
          const scale = uv instanceof Uint8Array ? 255 : 65535;
          for (let i = 0; i < uv.length; i++) texcoords[firstVertex * 2 + i] = uv[i]! / scale;
        }
      }
      for (let corner = 0; corner < corners; corner += 1) {
        const vertex = part.indices?.[corner] ?? corner;
        if (vertex >= vertices) bad("Vertex outside its surface.");
        indices[firstCorner + corner] = firstVertex + vertex;
      }
      surfaces.push({ material: part.material, firstVertex, vertices, firstTriangle: firstCorner / 3, triangles: corners / 3 });
      firstVertex += vertices;
      firstCorner += corners;
    }
    const translation = node.translation ?? [0, 0, 0];
    if (!Array.isArray(translation) || translation.length !== 3 || !translation.every(Number.isFinite))
      bad("Invalid node translation.");
    bodies.push({
      name: node.name ?? "",
      translation: [...translation] as Vec3,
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
