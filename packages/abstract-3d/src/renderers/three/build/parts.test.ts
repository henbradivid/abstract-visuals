import { OrthographicCamera, PerspectiveCamera } from "three";
import { describe, expect, it } from "vitest";
import { worldPerPx } from "./parts.js";

describe("worldPerPx", () => {
  it("is the view height at the depth per pixel for a perspective camera", () => {
    const camera = new PerspectiveCamera(50, 1.5, 0.1, 1000);
    expect(worldPerPx(camera.projectionMatrix, 80, 600)).toBeCloseTo((2 * 80 * Math.tan((25 * Math.PI) / 180)) / 600, 10);
  });

  it("ignores the depth and halves with twice the zoom for an orthographic camera", () => {
    const camera = new OrthographicCamera(-150, 150, 100, -100, 0.1, 1000);
    const atZoom1 = worldPerPx(camera.projectionMatrix, 80, 600);
    expect(atZoom1).toBeCloseTo(200 / 600, 10);
    expect(worldPerPx(camera.projectionMatrix, 5, 600)).toBe(atZoom1);
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    expect(worldPerPx(camera.projectionMatrix, 80, 600)).toBeCloseTo(atZoom1 / 2, 10);
  });
});
