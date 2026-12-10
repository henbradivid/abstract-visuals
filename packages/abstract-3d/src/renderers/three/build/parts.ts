import {
  BatchedMesh,
  Box3,
  type BufferGeometry,
  type Camera,
  Color,
  FrontSide,
  InstancedBufferAttribute,
  InstancedMesh,
  type InterleavedBuffer,
  type InterleavedBufferAttribute,
  type Intersection,
  type Material,
  Matrix4,
  Mesh,
  type MeshBasicMaterial,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
  type Vector4,
} from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import type { Vec3 } from "../../../abstract-3d.js";
import type { GlyphAtlas } from "../text/text.js";
import { layoutText, SDF_EDGE, SDF_RADIUS } from "../text/text.js";

/** The drawn objects: solids of a material class in one batch, all text in one instanced mesh, lines per thickness, images as meshes; each item a slot */

export type Segment = {
  readonly start: Vec3;
  readonly end: Vec3;
  /** The front facing direction of a culled line, hidden while it faces away from the camera */
  readonly normal?: Vec3;
};

/** `pixelSize` the CSS pixel size of a fixed size text, laid out in em, else 0, `outline` its outline's width in pixels, else 0 */
export type TextEntry = {
  readonly text: string;
  readonly fontSize: number;
  readonly local: Matrix4;
  readonly pixelSize: number;
  readonly outline: number;
};

export type Part =
  | {
      readonly kind: "solid";
      readonly object: BatchedMesh;
      readonly locals: ReadonlyArray<Matrix4>;
      /** A nearest-only class's depth, the same solids drawn just before them, a child of `object`, so not picked */
      readonly depth?: BatchedMesh;
    }
  | {
      readonly kind: "text";
      readonly object: InstancedMesh;
      readonly locals: ReadonlyArray<Matrix4>;
      readonly glyphs: ReadonlyArray<Matrix4>;
      /** The first glyph of each slot, and one past the last */
      readonly firsts: ReadonlyArray<number>;
      readonly slotOfGlyph: Int32Array;
      readonly colors: InstancedBufferAttribute;
      readonly pixelSizes: ReadonlyArray<number>;
      /** Each slot's text's world matrix, as last placed */
      readonly worlds: ReadonlyArray<Matrix4>;
      /** Each slot's glyphs' scale, 1 for a world sized text, a fixed size text's world units per em as last scaled */
      readonly scales: Float32Array;
      /**
       * With outlined texts, all outlines drawn before all fills, so no glyph's outline covers its neighbour's fill: `object`'s geometry and instance
       * matrices, a child of `object`, so not picked
       */
      readonly halo?: InstancedMesh<BufferGeometry, ShaderMaterial> | undefined;
    }
  | {
      readonly kind: "line";
      readonly object: LineSegments2;
      readonly segments: ReadonlyArray<Segment>;
      /** World start, end and normal, and color, of each segment, while the drawn ones are its visible ones packed first */
      readonly world: Float32Array;
      readonly rgb: Float32Array;
      readonly visible: Uint8Array;
      readonly positions: InterleavedBuffer;
      readonly colors: InterleavedBuffer;
    }
  | {
      readonly kind: "image";
      readonly object: Mesh<BufferGeometry, MeshBasicMaterial>;
      readonly local: Matrix4;
    };

/**
 * Per-instance color for hover and selection, as three.js's BatchedMesh examples color instances; with a depth material, the depth batch is created
 * first, so of the same render order and distance, as it has the same solids, three.js draws it just before them
 */
export function createSolidPart(
  entries: ReadonlyArray<SolidEntry>,
  material: Material,
  depthMaterial: Material | undefined
): Extract<Part, { readonly kind: "solid" }> {
  const depth = depthMaterial && createBatch(entries, depthMaterial);
  const batch = createBatch(entries, material);
  if (!depth) {
    return {
      kind: "solid",
      object: batch,
      locals: entries.map((e) => e.local),
    };
  }
  // Drawn in any order, as only its depth is
  depth.sortObjects = false;
  batch.add(depth);
  return {
    kind: "solid",
    object: batch,
    locals: entries.map((e) => e.local),
    depth,
  };
}

type SolidEntry = {
  readonly geometry: BufferGeometry;
  readonly local: Matrix4;
};

function createBatch(entries: ReadonlyArray<SolidEntry>, material: Material): BatchedMesh {
  const geometries = [...new Set(entries.map((e) => e.geometry))];
  const vertexCount = geometries.reduce((sum, g) => sum + g.getAttribute("position").count, 0);
  const batch = new BatchedMesh(
    entries.length,
    vertexCount,
    geometries.reduce((sum, g) => sum + g.index!.count, 0),
    material
  );
  const ids = new Map(geometries.map((g) => [g, batch.addGeometry(g)]));
  entries.forEach((e) => batch.addInstance(ids.get(e.geometry)!));
  return batch;
}

/** A fixed size text is laid out in em, and drawn its pixel size world units until scaled by `scaleTexts` */
export function createTextPart(entries: ReadonlyArray<TextEntry>, atlas: GlyphAtlas): Part {
  const layouts = entries.map((e) => layoutText(atlas, e.text, e.pixelSize > 0 ? 1 : e.fontSize));
  const quads = layouts.flat();
  const slotOfGlyph = Int32Array.from(layouts.flatMap((l, slot) => l.map(() => slot)));
  const geometry = new PlaneGeometry();
  geometry.setAttribute("glyphRect", new InstancedBufferAttribute(Float32Array.from(quads.flatMap((q) => q.glyph.rect)), 4));
  const colors = new InstancedBufferAttribute(new Float32Array(quads.length * 4), 4);
  geometry.setAttribute("glyphColor", colors);
  const pixels = entries.flatMap((e, slot) => layouts[slot]!.flatMap(() => [e.pixelSize > 0 ? FIXED_TEXT_WEIGHT : 0, e.outline]));
  geometry.setAttribute("glyphPixels", new InstancedBufferAttribute(Float32Array.from(pixels), 2));
  // Created first, so of the same render order and distance, as it has the same glyphs, three.js draws it just before the fills
  const halo = entries.some((e) => e.outline > 0) ? createGlyphMesh(geometry, atlas, quads.length, true) : undefined;
  const mesh = createGlyphMesh(geometry, atlas, quads.length, false);
  if (halo) {
    halo.instanceMatrix = mesh.instanceMatrix;
    mesh.add(halo);
  }
  return {
    kind: "text",
    object: mesh,
    locals: entries.map((e) => e.local),
    glyphs: quads.map((q) => new Matrix4().makeTranslation(q.x, q.y, 0).scale(new Vector3(q.width, q.height, 1))),
    firsts: layouts.reduce<ReadonlyArray<number>>((acc, l, i) => [...acc, acc[i]! + l.length], [0]),
    slotOfGlyph,
    colors,
    pixelSizes: entries.map((e) => e.pixelSize),
    worlds: entries.map(() => new Matrix4()),
    scales: Float32Array.from(entries, (e) => e.pixelSize || 1),
    halo,
  };
}

/**
 * Glyphs colored per instance, one draw call as troika's BatchedText; edges antialiased over one screen pixel, by the atlas texels per pixel. The
 * outlines' pass is the same shader with `HALO` defined, and the backdrop's color, see `setTextBackdrop`. Drawn after the opaque batches, and never
 * culled as a whole, as its glyphs move with their items
 */
function createGlyphMesh(geometry: BufferGeometry, atlas: GlyphAtlas, count: number, halo: boolean): InstancedMesh<BufferGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    side: FrontSide,
    transparent: true,
    depthWrite: false,
    uniforms: {
      atlas: { value: atlas.texture },
      ...(halo ? { backdrop: { value: new Color() }, hasBackdrop: { value: false } } : {}),
    },
    defines: {
      SDF_EDGE,
      SDF_RADIUS: SDF_RADIUS.toFixed(1),
      ATLAS_SIZE: atlas.size.toFixed(1),
      ...(halo ? { HALO: "" } : {}),
    },
    vertexShader: textVertexShader,
    fragmentShader: textFragmentShader,
  });
  return Object.assign(new InstancedMesh(geometry, material, count), {
    renderOrder: 1,
    frustumCulled: false,
  });
}

/**
 * A text part's outlines are drawn in the backdrop, a CSS color, converted to the linear working color space, or without one in a contrasting color;
 * only the outlines' pass reads it
 */
export function setTextBackdrop(part: Part, backdrop: string | undefined): void {
  if (part.kind === "text" && part.halo) {
    const { uniforms } = part.halo.material;
    (uniforms["backdrop"]!.value as Color).set(backdrop ?? 0);
    uniforms["hasBackdrop"]!.value = backdrop !== undefined;
  }
}

export function createLinePart(segments: ReadonlyArray<Segment>, thickness: number): Part {
  const geometry = new LineSegmentsGeometry().setPositions(new Float32Array(segments.length * 6)).setColors(new Float32Array(segments.length * 6));
  const line = new LineSegments2(geometry, new LineMaterial({ linewidth: thickness, vertexColors: true }));
  // Positions change after the geometry's bounds were computed
  line.frustumCulled = false;
  return {
    kind: "line",
    object: line,
    segments,
    world: new Float32Array(segments.length * 9),
    rgb: new Float32Array(segments.length * 3),
    visible: new Uint8Array(segments.length).fill(1),
    positions: (geometry.getAttribute("instanceStart") as InterleavedBufferAttribute).data,
    colors: (geometry.getAttribute("instanceColorStart") as InterleavedBufferAttribute).data,
  };
}

/** Hidden until its texture is set */
export function createImagePart(geometry: BufferGeometry, local: Matrix4, material: MeshBasicMaterial): Extract<Part, { readonly kind: "image" }> {
  const mesh = new Mesh(geometry, material);
  Object.assign(mesh, { matrixAutoUpdate: false, visible: false });
  return { kind: "image", object: mesh, local };
}

/** Places the slot's item by its world matrix */
export function placeSlot(part: Part, slot: number, matrix: Matrix4): void {
  switch (part.kind) {
    case "solid":
      part.object.setMatrixAt(slot, scratch.multiplyMatrices(matrix, part.locals[slot]!));
      part.depth?.setMatrixAt(slot, scratch);
      break;
    case "text":
      part.worlds[slot]!.multiplyMatrices(matrix, part.locals[slot]!);
      writeGlyphs(part, slot);
      break;
    case "line": {
      const { start, end, normal } = part.segments[slot]!;
      part.world.set(vector.set(start.x, start.y, start.z).applyMatrix4(matrix).toArray(), slot * 9);
      part.world.set(vector.set(end.x, end.y, end.z).applyMatrix4(matrix).toArray(), slot * 9 + 3);
      part.world.set(normal ? vector.set(normal.x, normal.y, normal.z).transformDirection(matrix).toArray() : [0, 0, 0], slot * 9 + 6);
      break;
    }
    default:
      part.object.matrix.multiplyMatrices(matrix, part.local);
      part.object.matrixWorldNeedsUpdate = true;
  }
}

export function paintSlot(part: Part, slot: number, rgba: Vector4): void {
  switch (part.kind) {
    case "solid":
      part.object.setColorAt(slot, rgba);
      break;
    case "text":
      for (let i = part.firsts[slot]!; i < part.firsts[slot + 1]!; i++) {
        part.colors.setXYZW(i, rgba.x, rgba.y, rgba.z, rgba.w);
      }
      break;
    case "line":
      part.rgb.set([rgba.x, rgba.y, rgba.z], slot * 3);
      break;
    default:
      part.object.material.color.setRGB(rgba.x, rgba.y, rgba.z);
      part.object.material.opacity = rgba.w;
  }
}

/** Adds a solid slot's bounds, in the axes whose inverse world matrix is `inverse`, to `bounds` */
export function addSlotBounds(part: Part, slot: number, inverse: Matrix4, bounds: Box3): void {
  if (part.kind === "solid" && part.object.getBoundingBoxAt(part.object.getGeometryIdAt(slot), box)) {
    bounds.union(box.applyMatrix4(scratch.multiplyMatrices(inverse, part.object.getMatrixAt(slot, scratch))));
  }
}

/** A solid slot's geometry's bounds, and its world matrix */
export function getSlotBox(part: Part, slot: number): { readonly bounds: Box3; readonly matrix: Matrix4 } | undefined {
  if (part.kind !== "solid") {
    return undefined;
  }
  const bounds = part.object.getBoundingBoxAt(part.object.getGeometryIdAt(slot), new Box3());
  return bounds ? { bounds, matrix: part.object.getMatrixAt(slot, new Matrix4()) } : undefined;
}

/** Uploads what placing and painting changed, and the bounds for culling and picking when slots moved */
export function flushPart(part: Part, moved: boolean): void {
  switch (part.kind) {
    case "solid":
      if (moved) {
        part.object.computeBoundingBox();
        part.object.computeBoundingSphere();
        part.depth?.computeBoundingBox();
        part.depth?.computeBoundingSphere();
      }
      break;
    case "text":
      moveGlyphs(part);
      part.colors.needsUpdate = true;
      break;
    case "line":
      writeSegments(part);
      break;
    default:
  }
}

/** The slot of a hit on the part's object; lines aren't picked */
export function getHitSlot(part: Part, hit: Intersection): number | undefined {
  switch (part.kind) {
    case "solid":
      return hit.batchId;
    case "text":
      return hit.instanceId === undefined ? undefined : part.slotOfGlyph[hit.instanceId];
    case "line":
      return undefined;
    default:
      return 0;
  }
}

/** Hides the culled lines facing away from a camera at `cameraPosition`; the r3f renderer's culled line shader's test, on the CPU per camera move */
export function cullLines(part: Part, cameraPosition: Vector3): void {
  if (part.kind !== "line") {
    return;
  }
  const changed = part.segments.reduce((acc, segment, slot) => {
    const w = slot * 9;
    const mid = vector
      .fromArray(part.world, w)
      .add(normal.fromArray(part.world, w + 3))
      .multiplyScalar(0.5);
    const facing = !segment.normal || normal.fromArray(part.world, w + 6).dot(mid.subVectors(cameraPosition, mid)) > 0 ? 1 : 0;
    const flipped = facing !== part.visible[slot];
    part.visible[slot] = facing;
    return acc || flipped;
  }, false);
  if (changed) {
    writeSegments(part);
  }
}

/** The world units per CSS pixel at view depth `depth` (ignored for an orthographic projection) on a canvas `heightPx` CSS pixels high */
export function worldPerPx(projectionMatrix: Matrix4, depth: number, heightPx: number): number {
  const e = projectionMatrix.elements;
  // A perspective projection's last row is (0, 0, -1, 0), an orthographic one's (0, 0, 0, 1); e[5] is 1 / tan(fov / 2) or 2 * zoom / (top - bottom)
  return ((e[15] === 0 ? depth : 1) * 2) / (e[5] * heightPx);
}

/**
 * Scales the fixed size texts to their pixel size at their origin's depth for the camera, keeping their rotation; their glyphs' matrices stay the
 * drawn quads, so they're picked as drawn
 */
export function scaleTexts(part: Part, camera: Camera, heightPx: number): void {
  if (part.kind !== "text" || !part.pixelSizes.some((s) => s > 0)) {
    return;
  }
  const changed = part.pixelSizes.reduce((acc, pixelSize, slot) => {
    if (pixelSize === 0) {
      return acc;
    }
    const depth = -vector.setFromMatrixPosition(part.worlds[slot]!).applyMatrix4(camera.matrixWorldInverse).z;
    // Rounded to the stored float32, so an unchanged scale compares equal
    const scale = Math.fround(worldPerPx(camera.projectionMatrix, depth, heightPx) * pixelSize);
    if (scale === part.scales[slot]) {
      return acc;
    }
    part.scales[slot] = scale;
    writeGlyphs(part, slot);
    return true;
  }, false);
  if (changed) {
    moveGlyphs(part);
  }
}

export function disposePart(part: Part): void {
  if (part.kind === "solid") {
    part.object.dispose();
    part.depth?.dispose();
    part.depth?.material.dispose();
  } else if (part.kind !== "image") {
    part.object.geometry.dispose();
    if (part.kind === "text") {
      part.halo?.material.dispose();
    }
  }
  const materials = part.object.material;
  (Array.isArray(materials) ? materials : [materials]).forEach((m: Material) => m.dispose());
}

/** Writes the slot's glyphs' matrices, its world matrix × its scale × each glyph's */
function writeGlyphs(part: Extract<Part, { readonly kind: "text" }>, slot: number): void {
  const text = scratch.copy(part.worlds[slot]!).scale(vector.setScalar(part.scales[slot]!));
  for (let i = part.firsts[slot]!; i < part.firsts[slot + 1]!; i++) {
    part.object.setMatrixAt(i, glyph.multiplyMatrices(text, part.glyphs[i]!));
  }
}

/** Uploads the moved glyphs' matrices, which the outlines' pass shares, and drops both passes' bounds alike, so they still sort as one */
function moveGlyphs(part: Extract<Part, { readonly kind: "text" }>): void {
  part.object.instanceMatrix.needsUpdate = true;
  part.object.boundingSphere = null;
  if (part.halo) {
    part.halo.boundingSphere = null;
  }
}

/** Packs the visible segments first and draws only those, as a hidden one collapsed to a point still drew a dot of the line's caps */
function writeSegments(part: Extract<Part, { readonly kind: "line" }>): void {
  const drawn = part.segments.reduce((d, _, slot) => {
    if (!part.visible[slot]) {
      return d;
    }
    const rgb = part.rgb.subarray(slot * 3, slot * 3 + 3);
    part.positions.array.set(part.world.subarray(slot * 9, slot * 9 + 6), d * 6);
    part.colors.array.set([...rgb, ...rgb], d * 6);
    return d + 1;
  }, 0);
  part.object.geometry.instanceCount = drawn;
  part.positions.needsUpdate = true;
  part.colors.needsUpdate = true;
}

/**
 * Screen pixels a fixed size text's glyph edges are moved outward by, to make small text bolder, as unhinted distance field text at about 14 px looks
 * thin; world sized text's stay on the distance field's edge
 */
export const FIXED_TEXT_WEIGHT = 0.1;

// `glyphPixels` is the weight and the outline's width, in screen pixels; the outlines' pass draws outlined glyphs only, the others' quads put
// outside the clip volume
const textVertexShader = /* glsl */ `
attribute vec4 glyphRect;
attribute vec4 glyphColor;
attribute vec2 glyphPixels;
varying vec2 vUv;
varying vec4 vColor;
varying vec2 vPixels;
void main() {
  vUv = glyphRect.xy + uv * glyphRect.zw;
  vColor = glyphColor;
  vPixels = glyphPixels;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  #ifdef HALO
  if (glyphPixels.y == 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  #endif
}`;

// The fill in the text's color; the outline, a map label's halo, `vPixels.y` pixels past the edge, covered by the fill where they meet, in the
// backdrop's color, not tone mapped, as Neutral tone mapping shifts even mid tones, so it's the backdrop's on screen, else dark around light text,
// else white
const textFragmentShader = /* glsl */ `
uniform sampler2D atlas;
#ifdef HALO
uniform vec3 backdrop;
uniform bool hasBackdrop;
#endif
varying vec2 vUv;
varying vec4 vColor;
varying vec2 vPixels;
void main() {
  vec2 texel = vUv * ATLAS_SIZE;
  float texelsPerPixel = 0.5 * (length(dFdx(texel)) + length(dFdy(texel)));
  float pixels = (texture2D(atlas, vUv).r - SDF_EDGE) * SDF_RADIUS / texelsPerPixel + vPixels.x;
  #ifdef HALO
  vec3 contrast = dot(vColor.rgb, vec3(0.2126, 0.7152, 0.0722)) > 0.5 ? vec3(0.01) : vec3(1.0);
  gl_FragColor = vec4(hasBackdrop ? backdrop : contrast, vColor.a * clamp(pixels + vPixels.y + 0.5, 0.0, 1.0));
  if (!hasBackdrop) {
    #include <tonemapping_fragment>
  }
  #else
  gl_FragColor = vec4(vColor.rgb, vColor.a * clamp(pixels + 0.5, 0.0, 1.0));
  #include <tonemapping_fragment>
  #endif
  #include <colorspace_fragment>
}`;

const scratch = new Matrix4();
const box = new Box3();
const glyph = new Matrix4();
const vector = new Vector3();
const normal = new Vector3();
