# Handoff: fixed pixel-size text and SDF outline (proof of concept)

Status: planned, no code written. Paths are relative to the repo root.

## Goal

In the three.js viewer (`abstract-3d/three`, used by `abstract-3d/react`), text can be a fixed size in **CSS pixels**, so it stays the same size on screen while zooming, with both perspective and orthographic cameras. A text can also have a map-style **outline** (halo), the way Google Maps and Mapbox draw label halos.

- `Text.fixedSize?: boolean`: `fontSize` is in CSS pixels. The anchor is **horizontally centered, vertically on the baseline** of the first line.
  - **First step: 3D projection, no billboard.** The text keeps its 3D rotation, as Onshape's dimension text does, and only its scale changes each frame, so it is `fontSize` px tall at its anchor when it faces the camera. We look at how this works before deciding on billboards.
  - A billboard mode is a possible later step, described under "Later: billboard".
- `Text.outline?: boolean`: a 2 screen-pixel outline in a color picked to contrast with the text.
- Show both in a new **systemair7** sample in `packages/abstract-visuals-example/src/app/abstract-3d-autosize-example.tsx`. It is a copy of systemair6 with every text at 12 px fixed size and outlined.

## Constraints

- **Don't commit, push or stage anything.** Leave every change uncommitted in the working tree for review. The working tree already has an unrelated change to `packages/abstract-visuals-example/src/app/abstract-sheet-example.tsx`; leave it as it is.
- Follow `CLAUDE.md`: use the root `pnpm` scripts, never `sed` (use the Edit tool), and keep the code compact and functional in style.

## How text is drawn today

- abstract-3d has its own SDF text, not troika or drei. In `packages/abstract-3d/src/renderers/three/text/text.ts`, glyphs are rasterized with `@mapbox/tiny-sdf` into one atlas texture.
  - `RASTER_SIZE = 96`, `SDF_BUFFER = 8`, `SDF_RADIUS = 24`, `SDF_EDGE = 0.75`.
  - `layoutText(atlas, text, fontSize)` lays a text out **centered on the origin** (vertical middle), each line centered.
- `packages/abstract-3d/src/renderers/three/build/parts.ts`, `createTextPart`: **all** text is one `InstancedMesh`, one instance per glyph.
  - The instance matrix is `world × glyphLocal`.
  - Each glyph has a per-instance `glyphColor`, which hover and selection repaint through `paintSlot`.
  - `placeSlot` writes the glyph matrices; animation and drag go through it.
  - The fragment shader (`textFragmentShader`) already computes `pixels`, the signed distance to the glyph edge **in screen pixels**, through `dFdx`.
  - Picking: `getHitSlot` maps `hit.instanceId` to a slot through `slotOfGlyph`. Dimension texts can be hovered and clicked.
- `packages/abstract-3d/src/renderers/three/build/build.ts`, `createPart` (`case "text"`, about line 354) builds `TextEntry`s from `Text` geometries, using `g.fontSize ?? compiled.textHeight`.
- `packages/abstract-3d/src/renderers/three/viewer/viewer.ts`:
  - `renderFrame` already runs a per-frame CPU pass: `cullScene(built, camera.position)` after `camera.updateMatrixWorld()`.
  - Frames run on invalidation: camera moves, animation, and resize (`onResize` calls `renderFrame`).
  - `v.size.height` is the canvas height in CSS pixels.
  - Fitting uses the stored `scene.bounds`, so text sizes don't affect it.
- `packages/abstract-3d/src/abstract-3d.ts`:
  - `Text` type at about line 362.
  - `text()` helper at about line 1299.
  - `boundsText` at about line 877.
  - `groupTextBackgrounds` at about line 918, which builds text backgrounds as world-sized solid meshes.

## Common three.js approaches, and the choice

| Approach                                                                                                        | Notes                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sprite with `SpriteMaterial.sizeAttenuation = false`                                                            | Always faces the camera and works only for a perspective camera (orthographic needs a manual `1/zoom`). Doesn't fit our atlas or rotated text.                                          |
| HTML labels (CSS2DRenderer / drei `<Html>`)                                                                     | Sharp, but no depth hiding behind solids and slow with many labels. The viewer has a CSS2D overlay layer, but it is meant for popovers.                                                 |
| **Scale every frame by camera distance** (drei `ScreenSizer`, three's `TransformControls`)                      | **Chosen for the proof of concept.** Small change, fits the existing per-frame `cullScene` pass, and instance matrices hold the true size, so raycasting, hover and click keep working. |
| Scale in the vertex shader (Mapbox GL, deck.gl `sizeUnits: 'pixels'`, three's Sprite shader and `LineMaterial`) | No CPU cost. Use it if label counts grow, but CPU raycasting would then need a custom `raycast`.                                                                                        |

troika-three-text, which drei's `<Text>` uses, has no pixel-size mode.

### 3D projection first, billboard maybe later

There are two ways to draw fixed-size text:

- **3D projection (this step):** the text keeps its 3D rotation, and only its scale changes each frame.
  - It is 12 px tall only when it faces the camera: squashed at an angle, invisible edge-on, and not drawn from behind (the text material is `FrontSide`).
  - systemair-6 has separate dimensions per view (`views: ["front"]`, `["back"]`, `["left"]`, `["right"]`), which fits this.
  - CAD tools such as Onshape draw dimension text this way.
- **Billboard (possible later step):** the text lies flat to the screen at its anchor's depth.
  - It is truly 12 px and readable from every side, and solids still hide it.
  - Maps do this: Mapbox's `text-pitch-alignment: viewport` is a billboard and `map` is text in the 3D plane.

We start with 3D projection to see how it looks.

One formula covers both camera types:

```
worldPerPx = (isPerspective ? viewDepthOfAnchor : 1) * 2 / (projectionMatrix[1][1] * canvasHeightCssPx)
```

`P[1][1]` is `1/tan(fov/2)` for a perspective camera and `2·zoom/(top − bottom)` for an orthographic one. `viewDepthOfAnchor` is `-z` of the text's origin in view space.

## Steps

### 1. Data model (`packages/abstract-3d/src/abstract-3d.ts`)

- Add these to `Text`, with doc comments:
  - `readonly fixedSize?: boolean`: `fontSize` is in CSS pixels; the default is 12 when it isn't set. The anchor is center/baseline.
  - `readonly outline?: boolean`: a 2 screen-pixel outline in a contrasting color.
- Add optional `fixedSize` and `outline` parameters at the end of `text()`.
- `boundsText`: a fixed text adds only its `pos`, as a point.
- `groupTextBackgrounds`: skip backgrounds for fixed text in the proof of concept.

### 2. Layout (`packages/abstract-3d/src/renderers/three/text/text.ts`)

- Add an `anchorY: "middle" | "baseline"` parameter to `layoutText`, defaulting to `"middle"`.
  - With `"baseline"`, the first line's baseline is at y = 0 and further lines go downward.
  - Lines stay horizontally centered.
- Fixed text uses `"baseline"` and is laid out at `fontSize = 1` (em units). The pixel size is applied each frame.
- World-sized text keeps `"middle"`, so existing scenes look the same.
- Change `SDF_BUFFER` from 8 to **16**, for the outline:
  - The glyph quad reaches only `SDF_BUFFER / RASTER_SIZE` em past the glyph. With 8 that is 0.083 em, about 1 px at 12 px text, so an outline would be cut off.
  - The distance field reaches about 18 raster pixels outside the edge (`SDF_RADIUS × (1 − 0.25 cutoff)`), so 16 is still inside it. That allows 0.167 em, which is 2 px at 12 px text.
  - The layout uses `SDF_BUFFER` everywhere, so text without an outline looks the same. Glyphs take a bit more space in the 2048² atlas.

### 3. Text part (`packages/abstract-3d/src/renderers/three/build/parts.ts`)

- `TextEntry` gets `pixelSize` (0 for world-sized text) and `outline` (pixels, 0 for none).
- The `"text"` `Part` gets a per-slot `pixelSizes` and a per-slot world matrix. `placeSlot` stores the world matrix for every text slot; for world-sized slots it writes the glyphs as now.
- Add a pure function `worldPerPx(projectionMatrix, depth, heightPx)` (the formula above) and export it for tests.
- Add `scaleTexts(part, camera, heightPx)`. For each slot with `pixelSize > 0`:
  - `s = worldPerPx(...) × pixelSize`, where the depth is the view-space `-z` of the slot's world origin.
  - Write `world × S(s) × glyph` into its glyph instances, so the text keeps its 3D rotation.
  - Set `instanceMatrix.needsUpdate`, and return early when the part has no fixed slots.
  - The instance matrices are the true drawn quads, so raycasting, hover and click keep working.
- Add a per-instance `InstancedBufferAttribute` `glyphOutline` (one float in pixels) next to `glyphColor`. All text stays one draw call.
- Fragment shader, starting from the existing `pixels`:
  - `fill = clamp(pixels + 0.5, 0.0, 1.0)`
  - `halo = clamp(pixels + vOutline + 0.5, 0.0, 1.0)`
  - `outlineColor = dot(vColor.rgb, vec3(0.2126, 0.7152, 0.0722)) > 0.5 ? vec3(0.1) : vec3(1.0)`
  - `rgb = mix(outlineColor, vColor.rgb, fill)`, `alpha = vColor.a * max(fill, halo)`
  - The color is picked automatically, so hover and selection recolor the outline too.

### 4. Build and viewer wiring

- `packages/abstract-3d/src/renderers/three/build/build.ts`, `createPart` `case "text"`:
  - `pixelSize: g.fixedSize ? (g.fontSize ?? 12) : 0`
  - `outline: g.outline ? 2 : 0`
  - world-sized `fontSize` as now
- `packages/abstract-3d/src/renderers/three/viewer/viewer.ts`, `renderFrame`: next to `cullScene(...)`, scale the built scene's text parts with `camera` and `v.size.height` (CSS pixels), through a helper in build.ts next to `cullScene`. Nothing new is needed to trigger renders.
- No React changes, because the flags live in the scene data.

### 5. Sample: systemair7

- `cp packages/abstract-visuals-example/src/app/generated/systemair-6.ts packages/abstract-visuals-example/src/app/generated/systemair-7.ts`
- Rename the export `systemair6` to `systemair7` in the copy.
- All 36 texts in systemair-6 are `Text` meshes inside `DimensionMesh`es with `fontSize: 44,`. Use **one Edit with `replace_all`**: `fontSize: 44,` becomes `fontSize: 12,` followed by `fixedSize: true,` and `outline: true,`. Then run `pnpm fmt` to fix the indentation.
- `abstract-3d-autosize-example.tsx`: add the import, a `case "systemair7": return systemair7;` and `<option value="systemair7">7 (fixed text)</option>` after option 6.

### 6. Tests and checks

- `packages/abstract-3d/src/renderers/three/text/text.test.ts`:
  - With the baseline anchor, the first line's baseline is at 0, further lines go below it, and the text is centered horizontally.
  - Update the expected values that depend on `SDF_BUFFER`.
- Unit test `worldPerPx`:
  - A perspective camera (fov 50) at distance d gives `2·d·tan(25°)/H`.
  - An orthographic camera at zoom 2 gives half of what zoom 1 gives.
- `packages/abstract-3d/src/renderers/three/build/build.test.ts`:
  - A fixed text's glyph matrices scale with camera distance and keep the text's rotation; world-sized text doesn't change.
  - `glyphOutline` is 2 for outlined texts and 0 for others.
- Run `pnpm verify`, which runs lint, build, typecheck:tests and test. Test code must type-check under the default compiler options too (`.at(i)` and `assert`, not `[i]!`).
- By hand in the example app, autosize example:
  - systemair7 text stays 12 px while zooming, with both camera types, when seen straight on.
  - Judge how it looks while orbiting: foreshortened at an angle, invisible from behind. This decides whether a billboard mode is worth adding.
  - The outline is 2 px, isn't cut off on 0, 6 and 8, and contrasts in both themes.
  - Hover recolors both the fill and the outline.
  - Dimension hover and click still work.
  - Text is still hidden behind solids.
  - systemair1–6 look unchanged.

## Known limitations

- With 3D projection, fixed text is foreshortened at an angle, invisible edge-on, and not drawn from behind (`FrontSide`), the same as world-sized text today. This is expected in this step.
- Fixed labels overlap when zoomed far out, because dimension placement (`dimensionPlacements`) spaces them in world units. Decluttering by collision is out of scope.
- The sample dimension texts were positioned for the middle anchor, so with the baseline anchor they sit slightly higher relative to their lines. Check this visually.
- The svg, dxf, step, stl and ifc renderers ignore both flags and would draw `fontSize: 12` as 12 world units. Decide after the proof of concept.
- `DimensionAligned` creates its texts internally, so it would need a scene-level flag later. The samples use only `DimensionMesh`.
- Text backgrounds aren't supported on fixed text.
- An outline covers a neighbouring label's outline where labels overlap.
- The outline is limited to about 0.17 em of the font size by the glyph padding.
- SDF text at 12 px may look a little soft: it is unhinted, and glyphs sit at fractional pixel positions. Snapping the anchor doesn't fix this.
  - A snapped anchor puts every baseline on a whole pixel (lines are 18 px apart at 12 px), but each glyph's x is still fractional, because `advance × fontSize` is rarely a whole number.
  - Rounding each advance to whole pixels makes each letter look the same every time, but spacing becomes uneven by up to ±0.5 px per glyph, and stems still aren't crisp without hinting.
  - Snapping only helps text that is flat and horizontal on screen: a text facing the camera now, or a billboard with roll 0 later. It must be done in device pixels (`renderer.getPixelRatio()`, which the quality governor lowers while moving).
  - Proof of concept: no snapping. Check the result at pixel ratio 1 and 2. If small text looks thin, make it slightly bolder by moving `SDF_EDGE` a little outward, or narrow the antialiasing edge a little.
  - If crisp text facing the camera is ever required, draw it as a canvas bitmap at the exact device-pixel size instead of SDF. Fixed-size text never scales, so it doesn't need SDF.

## Later: billboard (only if 3D projection doesn't look right)

Not part of this step. If it's needed, add a `billboard?: boolean` flag next to `fixedSize`:

- Build each glyph as `T(anchor) × R(camera.quaternion) × R_z(roll) × S(s) × glyph`, where `anchor` is the text's world origin. The instance matrices are still the true quads, so picking keeps working.
- **Roll:** the text runs along its own x axis as projected to the screen (Mapbox's `text-rotation-alignment: map` with `text-pitch-alignment: viewport`), kept upright.
  - Project `anchor` and `anchor + worldXAxis` to NDC, and scale by `width/2` and `height/2` for aspect.
  - `roll = atan2(dy, dx)`. If `|roll| > 90°`, add 180°.
  - If the projected axis is shorter than about 1e-6, use 0.
- **Visibility:** the three viewer doesn't filter dimensions by `views`. Today a `"back"` dimension's text isn't drawn from the front, because it is `FrontSide`. As billboards, front and back dimension texts would both show from every angle wherever solids don't hide them. If that doubles labels, hide a billboard while its world z axis faces away from the camera (the same test as `CulledLine`).

## References

- troika-three-text README (fontSize is in world units, no pixel-size mode): https://github.com/protectwise/troika/blob/main/packages/troika-three-text/README.md
- Sprite `sizeAttenuation` and orthographic zoom: https://www.appsloveworld.com/threejs/100/29/three-js-how-to-keep-sprite-text-size-unchanged-when-zooming-from-orthographicca
- HTML labels at projected positions: https://github.com/mrdoob/three.js/issues/1321
- Mapbox style spec `text-halo-color` / `text-halo-width` (map-style label halo)
- Valve SDF paper (cited in text.ts): Green, "Improved Alpha-Tested Magnification for Vector Textures and Special Effects", SIGGRAPH 2007
