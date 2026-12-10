import React from "react";
import type { Material, Scene } from "../../../abstract-3d/src/abstract-3d.js";
import { dimensionIsOfTypeMesh } from "../../../abstract-3d/src/abstract-3d.js";

/** The examples' light or dark theme: CSS variables on the root element style the page, and 3D scenes get light dimensions, which CSS can't reach */

export type Theme = "light" | "dark";

export const ThemeContext = React.createContext<Theme>("light");

/** The viewer area's background, which 3D texts' outlines are drawn in; matches `--viewer` in index.html */
export const viewerBackdrop: Record<Theme, string> = { light: "#cccccc", dark: "#14161a" };

const darkDimensionColor = "rgb(220, 224, 230)";
const lighten = (m: Material): Material => ({ ...m, normal: darkDimensionColor });

/**
 * The scene as authored in the light theme, with light dimensions in the dark one, the meshes of dimensions made of meshes too; memoize it, as a new
 * scene rebuilds the viewer
 */
export function getThemedScene(scene: Scene, theme: Theme): Scene {
  const dimensions = scene.dimensions;
  return theme === "light" || !dimensions
    ? scene
    : {
        ...scene,
        dimensions: {
          material: lighten(dimensions.material),
          dimensions: dimensions.dimensions.map((d) =>
            dimensionIsOfTypeMesh(d) ? { ...d, meshes: d.meshes.map((m) => ({ ...m, material: lighten(m.material) })) } : d
          ),
        },
      };
}
