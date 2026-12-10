import { BatchedMesh, Color, Euler, InstancedMesh, Matrix4, PerspectiveCamera, Quaternion, Raycaster, Vector2, Vector3, Vector4 } from "three";
import { assert, describe, expect, it } from "vitest";
import type { Group, Scene } from "../../../abstract-3d.js";
import { alignedDimension, bounds3FromPosAndSize, box, culledLine, group, image, sphere, text, vec3, vec3Zero } from "../../../abstract-3d.js";
import type { PaintState, StructureState } from "../appearance/appearance.js";
import type { CompiledScene } from "../compile/compile.js";
import { compileScene } from "../compile/compile.js";
import { placeHotspots } from "../hotspots/hotspots.js";
import type { GlyphBitmap } from "../text/text.js";
import { createGlyphAtlas, SDF_BUFFER } from "../text/text.js";
import type { BuiltScene } from "./build.js";
import { animateScene, buildScene, cullScene, disposeScene, getGroupBox, getPickables, getPickedItem, paintScene, setBackdrop } from "./build.js";
import { FIXED_TEXT_WEIGHT, worldPerPx } from "./parts.js";

const red = { normal: "rgb(255, 0, 0)" };
const blue = { normal: "rgb(0, 0, 255)", opacity: 0.5 };
const rasterize = (): GlyphBitmap => {
  const [width, height] = [20 + 2 * SDF_BUFFER, 40 + 2 * SDF_BUFFER];
  return {
    data: new Uint8ClampedArray(width * height),
    width,
    height,
    glyphWidth: 20,
    glyphHeight: 40,
    glyphLeft: 0,
    glyphTop: 30,
    glyphAdvance: 24,
  };
};
const idle: StructureState = { relationsActive: false };
const scene = (groups: ReadonlyArray<Group>, rest: Partial<Scene> = {}): Scene => ({
  bounds: bounds3FromPosAndSize(vec3Zero, vec3(1, 1, 1)),
  groups,
  ...rest,
});
const part = (id: string, x: number, material = red): Group => group([box(vec3(10, 10, 10), material)], vec3(x, 0, 0), vec3Zero, [], { id });
// Destructured, as the build's and lint's compiler options disagree on reading an index signature by dot or bracket
const groupId = (g: Group): string => {
  const { id = "" }: Record<string, string | undefined> = g.data ?? {};
  return id;
};
const build = (s: Scene, structure = idle, activeRelations?: ReadonlyArray<string>, backdrop?: string): BuiltScene =>
  buildScene(compileScene(s, groupId), { structure, activeRelations, backdrop, geometries: new Map(), atlas: createGlyphAtlas(rasterize, 256) });
const firstBatch = (built: BuiltScene): BatchedMesh => {
  const [batch] = batches(built);
  assert(batch);
  return batch;
};
const relation = (id: string): NonNullable<Scene["relations"]>[number] => ({ id, pos: vec3Zero, groups: [group([box(vec3(1, 1, 1), red)])] });
/** A camera at `z` on the z axis, looking down -z */
const cameraAt = (z: number): PerspectiveCamera => {
  const camera = new PerspectiveCamera(45, 1, 1, 1000);
  camera.position.set(0, 0, z);
  camera.updateMatrixWorld();
  return camera;
};
const scaleOf = (m: Matrix4): number => new Vector3().setFromMatrixScale(m).z;
const round = (v: number): number => Math.round(v * 1000) / 1000 + 0;
const batches = (built: BuiltScene): ReadonlyArray<BatchedMesh> => built.root.children.filter((o): o is BatchedMesh => o instanceof BatchedMesh);

/** Each image's render order and whether it's depth tested */
const getImageDrawing = (built: BuiltScene): ReadonlyArray<unknown> =>
  built.parts.flatMap((p) => (p.kind === "image" ? [[p.object.renderOrder, p.object.material.depthTest]] : []));

/** Whether the outlines' pass draws the backdrop, its color as CSS hex, and its linear red */
function outlineOf(built: BuiltScene): ReadonlyArray<unknown> {
  const textPart = built.parts.find((p) => p.kind === "text");
  assert(textPart?.kind === "text" && textPart.halo);
  // A map, as the build's and lint's compiler options disagree on whether an index signature's value may be undefined
  const uniforms = new Map(Object.entries(textPart.halo.material.uniforms));
  const backdrop: unknown = uniforms.get("backdrop")?.value;
  assert(backdrop instanceof Color);
  return [uniforms.get("hasBackdrop")?.value, backdrop.getHexString(), round(backdrop.r)];
}

/** The id of the group under the screen center for a camera at `x` looking down -z */
function pickId(built: BuiltScene, x: number): string | undefined {
  const camera = new PerspectiveCamera(45, 1, 1, 1000);
  camera.position.set(x, 0, 100);
  camera.updateMatrixWorld();
  built.root.updateMatrixWorld();
  const raycaster = new Raycaster();
  raycaster.setFromCamera(new Vector2(0, 0), camera);
  const hits = raycaster.intersectObjects(getPickables(built), false);
  const hit = hits.at(0);
  const item = hit && getPickedItem(built, hit);
  const { compiled }: { readonly compiled: CompiledScene } = built;
  const target = item === undefined ? undefined : compiled.targets[compiled.items.at(item)?.target ?? -1];
  return target?.kind === "group" || target?.kind === "dimension" ? target.id : undefined;
}

describe("buildScene", () => {
  it("draws solids of one material class in one batch, whatever their geometry", () => {
    const built = build(scene([part("a", 0), part("b", 20), group([sphere(5, red)], vec3(40, 0, 0)), part("c", 60, blue)]));
    expect(batches(built).map((b) => b.instanceCount)).toEqual([3, 1]);
    expect(built.parts).toHaveLength(2);
  });

  it("picks the group under the pointer", () => {
    const built = build(scene([part("a", 0), part("b", 20)]));
    expect([pickId(built, 0), pickId(built, 20), pickId(built, 100)]).toEqual(["a", "b", undefined]);
  });

  it("picks text by its glyphs", () => {
    const built = build(scene([group([text(vec3Zero, "AB", 10, red)], vec3Zero, vec3Zero, [], { id: "label" })]));
    expect(built.root.children.some((o) => o instanceof InstancedMesh)).toBe(true);
    expect(pickId(built, 0)).toBe("label");
  });

  it("repaints the hovered targets, not the selected ones", () => {
    const built = build(scene([part("a", 0), part("b", 20)]));
    const batch = firstBatch(built);
    const color = (instance: number): ReadonlyArray<number> =>
      batch
        .getColorAt(instance, new Vector4())
        .toArray()
        .map((v) => Math.round(v * 100) / 100);
    const before = color(1);
    const state: PaintState = { ...idle, dimensionsClickable: true, hoveredTarget: 1 };
    paintScene(built, state);
    expect(color(1)).not.toEqual(before);
    expect(color(0)).toEqual([1, 0, 0, 1]);
    paintScene(built, { ...state, hoveredTarget: undefined, selectedIds: { a: true } });
    expect(color(1)).toEqual(before);
    expect(color(0)).toEqual([1, 0, 0, 1]);
  });

  it("boxes the selected groups on their solids' bounds, in their top-level group's axes, tinted, with their edges", () => {
    const turned = group([box(vec3(10, 20, 30), red, vec3(5, 0, 0))], vec3(100, 0, 0), vec3(0, Math.PI / 2, 0), [], { id: "a" });
    const built = build(scene([turned, part("b", 20)]));
    const state: PaintState = { ...idle, dimensionsClickable: true };
    expect(built.selection.object.visible).toBe(false);
    paintScene(built, { ...state, selectedIds: { a: true } });
    expect([built.selection.object.visible, built.selection.volumes.children.length]).toEqual([true, 1]);
    const start = built.selection.front.geometry.getAttribute("instanceStart");
    const end = built.selection.front.geometry.getAttribute("instanceEnd");
    expect(start.count).toBe(12);
    // The box from x 0 to 10, y -10 to 10 and z -15 to 15, turned a quarter around y and moved to x 100
    const points = [start, end].flatMap((a) =>
      Array.from({ length: a.count }, (_, i) => new Vector3().fromBufferAttribute(a, i).round().toArray().join())
    );
    expect(new Set(points)).toEqual(
      new Set(["85,-10,0", "115,-10,0", "85,10,0", "115,10,0", "85,-10,-10", "115,-10,-10", "85,10,-10", "115,10,-10"])
    );
    paintScene(built, { ...state, selectedIds: {} });
    expect(built.selection.object.visible).toBe(false);
  });

  it("boxes each solid of a selected group whose selection is solids", () => {
    const cable: Group = {
      ...group([box(vec3(100, 2, 2), red), box(vec3(2, 50, 2), red, vec3(50, 25, 0))], vec3Zero, vec3Zero, [], { id: "a" }),
      selection: "solids",
    };
    const built = build(scene([cable]));
    paintScene(built, { ...idle, dimensionsClickable: true, selectedIds: { a: true } });
    expect([built.selection.volumes.children.length, built.selection.front.geometry.getAttribute("instanceStart").count]).toEqual([2, 24]);
  });

  it("boxes a selected group on its own bounds, where it has them, in the axes its position is in, not turned with it", () => {
    const turned: Group = {
      ...group([box(vec3(10, 20, 30), red)], vec3(100, 0, 0), vec3(0, Math.PI / 2, 0), [], { id: "a" }),
      bounds: { min: vec3(-20, -10, -15), max: vec3(20, 10, 15) },
    };
    const built = build(scene([turned]));
    paintScene(built, { ...idle, dimensionsClickable: true, selectedIds: { a: true } });
    const start = built.selection.front.geometry.getAttribute("instanceStart");
    const zs = Array.from({ length: start.count }, (_, i) => Math.round(new Vector3().fromBufferAttribute(start, i).z));
    // Its z from -15 to 15 in the scene's axes, though the group is turned a quarter around y
    expect([Math.min(...zs), Math.max(...zs)]).toEqual([-15, 15]);
  });

  it("boxes the accepted groups in green instead of the selection's blue, a dragged group's middle snapping to their box's", () => {
    const built = build(scene([part("a", 0), part("b", 20)]), { relationsActive: true, activeComponents: { b: "Accept" } });
    expect([built.accepted.object.visible, built.accepted.volumes.children.length]).toEqual([true, 1]);
    paintScene(built, { ...idle, relationsActive: true, dimensionsClickable: true, selectedIds: { a: true, b: true } });
    expect(built.selection.volumes.children.length).toBe(1);
    expect(getGroupBox(built, 1).getCenter(new Vector3()).toArray()).toEqual([20, 0, 0]);
    expect(getGroupBox(built, 0).isEmpty()).toBe(false);
  });

  it("picks an accepted group anywhere on its box, also between its solids", () => {
    const spread = group([box(vec3(4, 10, 10), red, vec3(-8, 0, 0)), box(vec3(4, 10, 10), red, vec3(8, 0, 0))], vec3Zero, vec3Zero, [], { id: "a" });
    expect(pickId(build(scene([spread])), 0)).toBeUndefined();
    expect(pickId(build(scene([spread]), { relationsActive: true, activeComponents: { a: "Accept" } }), 0)).toBe("a");
  });

  it("keeps dimensions in their own group, and doesn't pick hidden ones", () => {
    // Its text, the empty scene's 32 high, is centered a gap and half its height over the line, 6 over the origin, so its glyphs cover it
    const dimension = alignedDimension(vec3(-500, -100, 0), vec3(500, -100, 0), vec3(0, -18, 0), "1000", ["front"], undefined, "dim");
    const built = build(scene([], { dimensions: { dimensions: [dimension], material: red } }));
    expect(built.dimensions.children.length).toBeGreaterThan(0);
    expect(pickId(built, 0)).toBe("dim");
    built.dimensions.visible = false;
    expect(pickId(built, 0)).toBeUndefined();
  });

  it("builds the active relations only", () => {
    const s = scene([], { relations: [relation("r1"), relation("r2")] });
    expect(build(s).parts).toHaveLength(0);
    const built = build(s, { relationsActive: true }, ["r1"]);
    // A relation's slab and its outline, drawn after it
    expect(batches(built).map((b) => [b.instanceCount, b.renderOrder])).toEqual([
      [1, 0],
      [1, 1],
    ]);
    expect(built.hotspots.boxes.map((b) => b.target)).toEqual([0]);
  });

  it("puts each active relation's insertion symbol on its side facing the camera while seen edge on, flat on its face toward the camera while face on", () => {
    const slab = { id: "r1", pos: vec3Zero, groups: [group([box(vec3(10, 100, 100), red)])] };
    const built = build(scene([], { relations: [slab] }), { relationsActive: true }, ["r1"]);
    const { hotspots } = built;
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 100);
    camera.updateMatrixWorld();
    placeHotspots(hotspots, camera);
    const [symbol] = hotspots.symbols;
    assert(symbol);
    // The slab across x, seen edge on: on its front side, the symbol 3.4 of the empty scene's 32 high text
    expect([...symbol.position.toArray(), symbol.scale.x].map((v) => Math.round(v * 1000) / 1000 + 0)).toEqual([0, 0, 50, 108.8]);
    // Seen face on, in the middle of its face toward the camera, lying flat on it
    const facing = new PerspectiveCamera();
    facing.position.set(100, 0, 0);
    facing.lookAt(0, 0, 0);
    facing.updateMatrixWorld();
    placeHotspots(hotspots, facing);
    expect(symbol.position.toArray().map((v) => Math.round(v * 1000) / 1000 + 0)).toEqual([5, 0, 0]);
    expect(
      new Vector3(0, 0, 1)
        .applyQuaternion(symbol.quaternion)
        .toArray()
        .map((v) => Math.round(v * 1000) / 1000 + 0)
    ).toEqual([1, 0, 0]);
    placeHotspots(hotspots, camera);
    // Its symbol picks the relation, though it's mostly past the relation's shape
    built.root.updateMatrixWorld();
    const raycaster = new Raycaster();
    raycaster.setFromCamera(new Vector2(0, 0.0005), camera);
    const [hit] = raycaster.intersectObjects(hotspots.symbols, false);
    assert(hit);
    expect(built.compiled.items[getPickedItem(built, hit) ?? -1]?.target).toBe(0);
  });

  it("draws disabled groups' symbols over the relations' slabs, only while relations are active", () => {
    const symbol = image(vec3(10, 10, 0), red, { type: "Url", url: "symbol.png" });
    const s = scene([group([symbol], vec3Zero, vec3Zero, [], { id: "a" })]);
    expect(getImageDrawing(build(s))).toEqual([[0, true]]);
    expect(getImageDrawing(build(s, { relationsActive: true }))).toEqual([[2, false]]);
  });

  it("fades and moves disabled groups to a transparent batch", () => {
    const built = build(scene([part("a", 0), part("b", 20)]), { relationsActive: true, activeComponents: { b: "Accept" } });
    expect(batches(built).map((b) => [b.instanceCount, b.material.transparent])).toEqual([
      [1, true],
      [1, false],
    ]);
  });

  it("animates the instances of animated groups", () => {
    const spin = { transform: { rot: vec3(0, 0, Math.PI), trans: vec3Zero }, duration: 1000 };
    const built = build(scene([group([box(vec3(1, 1, 1), red)], vec3(5, 0, 0), vec3Zero, [], {}, spin)]));
    expect(built.animatedItems).toHaveLength(1);
    animateScene(built, 0.5);
    const position = new Vector3(1, 0, 0).applyMatrix4(firstBatch(built).getMatrixAt(0, new Matrix4()));
    expect(position.toArray().map((v) => Math.round(v * 1000) / 1000 + 0)).toEqual([5, 1, 0]);
  });

  it("doesn't draw culled lines that face away from the camera", () => {
    const built = build(
      scene([
        group([culledLine(vec3(0, 0, 0), vec3(10, 0, 0), vec3(0, 0, 1), 1, red), culledLine(vec3(0, 0, 0), vec3(20, 0, 0), vec3(0, 0, -1), 1, red)]),
      ])
    );
    const line = built.parts.find((p) => p.kind === "line")!;
    const endX = (): number => (line.object.geometry.getAttribute("instanceEnd") as unknown as { readonly getX: (i: number) => number }).getX(0);
    cullScene(built, cameraAt(-100), 600);
    expect([line.object.geometry.instanceCount, endX()]).toEqual([1, 20]);
    cullScene(built, cameraAt(100), 600);
    expect([line.object.geometry.instanceCount, endX()]).toEqual([1, 10]);
  });

  it("scales fixed size texts' glyphs with the camera's distance, keeping their rotation, and world sized texts' not", () => {
    const rot = vec3(0, 0.3, 0);
    const built = build(scene([group([text(vec3Zero, "AB", 12, red, rot, undefined, true), text(vec3(0, -50, 0), "C", 10, red)])]));
    const textPart = built.parts.find((p) => p.kind === "text");
    assert(textPart?.kind === "text");
    const fixed = textPart.pixelSizes.indexOf(12);
    const glyphs = (): ReadonlyArray<Matrix4> =>
      Array.from({ length: textPart.object.count }, (_, i) => textPart.object.getMatrixAt(i, new Matrix4()));
    const turned = new Quaternion().setFromEuler(new Euler(rot.x, rot.y, rot.z));
    const near = cameraAt(100);
    cullScene(built, near, 600);
    const before = glyphs();
    // The glyph's own z scale is 1, so its matrix' z scale is the text's
    expect(scaleOf(before.find((_, i) => textPart.slotOfGlyph.at(i) === fixed) ?? new Matrix4())).toBeCloseTo(
      worldPerPx(near.projectionMatrix, 100, 600) * 12,
      5
    );
    cullScene(built, cameraAt(200), 600);
    // A fixed text's glyphs twice as large and turned as the text, a world sized text's as they were
    const changes = glyphs().map((m, i) => {
      const was = before.at(i) ?? new Matrix4();
      const quaternion = new Quaternion();
      m.decompose(new Vector3(), quaternion, new Vector3());
      return textPart.slotOfGlyph.at(i) === fixed ? [round(scaleOf(m) / scaleOf(was)), round(quaternion.angleTo(turned))] : m.equals(was);
    });
    expect(changes).toEqual(Array.from(textPart.slotOfGlyph, (slot) => (slot === fixed ? [2, 0] : true)));
  });

  it("makes fixed size texts' glyphs bolder, outlines outlined texts' by 1.5 pixels, and leaves world sized ones as they are", () => {
    const built = build(
      scene([
        group([
          text(vec3Zero, "AB", 14, red, vec3Zero, undefined, true, true),
          text(vec3(0, -50, 0), "C", 10, red),
          text(vec3(0, 50, 0), "D", 16, red, vec3Zero, undefined, true),
        ]),
      ])
    );
    const textPart = built.parts.find((p) => p.kind === "text");
    assert(textPart?.kind === "text");
    const [outlined, fixed] = [textPart.pixelSizes.indexOf(14), textPart.pixelSizes.indexOf(16)];
    const weight = Math.fround(FIXED_TEXT_WEIGHT);
    expect(Array.from(textPart.object.geometry.getAttribute("glyphPixels").array)).toEqual(
      Array.from(textPart.slotOfGlyph).flatMap((slot) => (slot === outlined ? [weight, 1.5] : slot === fixed ? [weight, 0] : [0, 0]))
    );
    expect(Array.from(textPart.slotOfGlyph).filter((slot) => slot === outlined)).toHaveLength(2);
  });

  it("draws outlined texts' outlines in a pass of their own just before the fills, with the same glyphs, not picked, and disposed once", () => {
    const without = build(scene([group([text(vec3Zero, "AB", 10, red)])])).parts.find((p) => p.kind === "text");
    const built = build(scene([group([text(vec3Zero, "AB", 10, red, vec3Zero, undefined, false, true)], vec3Zero, vec3Zero, [], { id: "label" })]));
    const textPart = built.parts.find((p) => p.kind === "text");
    assert(without?.kind === "text" && textPart?.kind === "text");
    expect(without.halo).toBeUndefined();
    const { object: fill, halo } = textPart;
    assert(halo);
    // A child of the fills, of their render order but created first, so three.js draws it just before them; its bounds dropped with theirs
    expect([halo.parent === fill, halo.renderOrder, halo.id < fill.id, halo.boundingSphere, fill.boundingSphere]).toEqual([
      true,
      fill.renderOrder,
      true,
      null,
      null,
    ]);
    expect([halo.geometry === fill.geometry, halo.instanceMatrix === fill.instanceMatrix, halo.count, halo.frustumCulled]).toEqual([
      true,
      true,
      fill.count,
      false,
    ]);
    expect([Object.keys(halo.material.defines).includes("HALO"), halo.material === fill.material]).toEqual([true, false]);
    expect(getPickables(built)).not.toContain(halo);
    expect(pickId(built, 0)).toBe("label");
    const disposed: Array<string> = [];
    halo.material.addEventListener("dispose", () => disposed.push("halo material"));
    fill.geometry.addEventListener("dispose", () => disposed.push("geometry"));
    disposeScene(built);
    expect(disposed).toEqual(["geometry", "halo material"]);
  });

  it("draws outlines in the backdrop's color, in the linear working color space, as built and set again, else in a contrasting one", () => {
    const outlined = scene([group([text(vec3Zero, "AB", 10, red, vec3Zero, undefined, false, true)])]);
    expect(outlineOf(build(outlined))).toEqual([false, "000000", 0]);
    const built = build(outlined, idle, undefined, "#cccccc");
    expect(outlineOf(built)).toEqual([true, "cccccc", 0.604]);
    setBackdrop(built, "#14161a");
    expect(outlineOf(built)).toEqual([true, "14161a", 0.007]);
    setBackdrop(built, undefined);
    expect(outlineOf(built)[0]).toBe(false);
  });

  it("disposes its batches and materials", () => {
    const built = build(scene([part("a", 0)]));
    const disposed: Array<string> = [];
    firstBatch(built).material.addEventListener("dispose", () => disposed.push("material"));
    disposeScene(built);
    expect(disposed).toEqual(["material"]);
  });
});
