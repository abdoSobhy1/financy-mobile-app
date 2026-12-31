import assert from "node:assert";
import {
  concentricRadius,
  deriveAccentDesignTokens,
  getContrastText,
  hexToRgb,
  rgbToHsl,
} from "../../src/shared/utils/colors";

// Verify accent-to-glow derivation produces distinct, valid, high-contrast tokens across accents
const seeds = [
  { name: "cobalt", hex: "#2454FF" },
  { name: "emerald", hex: "#0D7A55" },
  { name: "violet", hex: "#7C3AED" },
  { name: "rose", hex: "#E11D48" },
  { name: "amber", hex: "#D97706" },
];

const darkGlowCores = new Set<string>();
const darkCanvases = new Set<string>();

for (const seed of seeds) {
  const dark = deriveAccentDesignTokens(seed.hex, true);
  const light = deriveAccentDesignTokens(seed.hex, false);

  assert.ok(dark.glow.glowCore.startsWith("rgba("), `${seed.name} dark glowCore must be rgba`);
  assert.ok(dark.glow.glowMid.startsWith("rgba("), `${seed.name} dark glowMid must be rgba`);
  assert.ok(dark.glow.glowOuter.endsWith(", 0)"), `${seed.name} dark glowOuter must fade to 0 alpha`);
  assert.match(dark.glow.canvasBase, /^#[\da-f]{6}$/i, `${seed.name} dark canvasBase must be hex`);
  assert.match(dark.glow.accentVibrant, /^#[\da-f]{6}$/i, `${seed.name} dark accentVibrant must be hex`);
  assert.ok(
    dark.glow.onAccentVibrant === "#FFFFFF" || dark.glow.onAccentVibrant === "#07090F",
    `${seed.name} dark onAccentVibrant must be high-contrast foreground`,
  );

  // Dark canvas must stay deep obsidian (< 10% lightness) while preserving hue
  const canvasHsl = rgbToHsl(hexToRgb(dark.glow.canvasBase));
  assert.ok(canvasHsl.l <= 10, `${seed.name} dark canvas should remain deep obsidian, got L=${canvasHsl.l}`);

  // Light mode must keep accent-tinted bright alabaster mist canvas (L 88..96) and translucent frosted glass
  assert.match(light.glow.canvasBase, /^#[\da-f]{6}$/i, `${seed.name} light canvasBase must be hex`);
  const lightCanvasHsl = rgbToHsl(hexToRgb(light.glow.canvasBase));
  assert.ok(
    lightCanvasHsl.l >= 88 && lightCanvasHsl.l <= 96,
    `${seed.name} light canvas must be bright frosted mist, got L=${lightCanvasHsl.l}`,
  );
  assert.ok(light.glow.glowCore.startsWith("rgba("));
  assert.ok(
    light.glass.contentSurfaceElevated.startsWith("rgba("),
    `${seed.name} light contentSurfaceElevated must stay translucent glass, not flat opaque white`,
  );

  darkGlowCores.add(dark.glow.glowCore);
  darkCanvases.add(dark.glow.canvasBase);
}

// Each distinct accent seed must yield a distinct glow core & tinted obsidian canvas
assert.strictEqual(darkGlowCores.size, seeds.length, "Different accent seeds must produce distinct glow colors");
assert.strictEqual(darkCanvases.size, seeds.length, "Different accent seeds must produce distinct tinted canvases");

// Invalid hex safely falls back without throwing
const fallback = deriveAccentDesignTokens("not-a-color", true);
assert.match(fallback.glow.accentVibrant, /^#[\da-f]{6}$/i);

// Contrast helper sanity checks
assert.strictEqual(getContrastText("#000000"), "#FFFFFF");
assert.strictEqual(getContrastText("#FFFFFF"), "#07090F");

// Apple Liquid Glass HIG tokens & concentric geometry checks
const darkEmerald = deriveAccentDesignTokens("#0D7A55", true);
const lightEmerald = deriveAccentDesignTokens("#0D7A55", false);
assert.ok(darkEmerald.glass.contentSurface.startsWith("rgba("), "dark contentSurface must be defined");
assert.ok(darkEmerald.glass.regularVeil.startsWith("rgba("), "dark regularVeil must be defined");
assert.ok(darkEmerald.glass.regularVeilOpaque.startsWith("rgba("), "dark regularVeilOpaque must be defined");
assert.ok(darkEmerald.glass.specularEdge.startsWith("rgba("), "dark specularEdge must be defined");
assert.ok(darkEmerald.glass.selectionPill.startsWith("rgba("), "dark selectionPill must be defined");
assert.ok(lightEmerald.glass.contentSurface.startsWith("rgba("), "light contentSurface must be defined");
assert.ok(lightEmerald.glass.regularVeil.startsWith("rgba("), "light regularVeil must be defined");
assert.strictEqual(concentricRadius(28, 6), 22);
assert.strictEqual(concentricRadius(12, 16, 4), 4);
assert.strictEqual(concentricRadius(999, 5), 999);

console.log("PASS accentGlowTokens.test.ts");
