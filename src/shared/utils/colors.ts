/** Append an alpha channel to a six-digit hex color. */
export function getAlphaColor(color: string, hexAlpha = "1F"): string {
  return color && /^#[\da-f]{6}$/i.test(color) ? `${color}${hexAlpha}` : color;
}

export interface RGBColor {
  r: number;
  g: number;
  b: number;
}

export interface HSLColor {
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

export interface AccentGlowTokens {
  /** Accent-tinted deep obsidian canvas (dark) or cool alabaster (light) */
  canvasBase: string;
  /** Vibrant center of the top radial ambient glow */
  glowCore: string;
  /** Rich mid-ring atmospheric falloff */
  glowMid: string;
  /** Transparent edge blending cleanly into canvasBase */
  glowOuter: string;
  /** Saturated punchy accent for active FAB, active chart bars, and active nav glow */
  accentVibrant: string;
  /** High-contrast foreground (icon/text) on top of accentVibrant */
  onAccentVibrant: string;
  /** Soft halo glow behind active elements (FAB shadow / active tab aura) */
  accentGlowSoft: string;
  /** Secondary vibrant stop for subtle gradients on primary CTAs */
  accentVibrantEnd: string;
}

export interface GlassSurfaceTokens {
  /** Standard translucent surface for cards and transaction rows */
  surface: string;
  /** Elevated translucent surface for tiles, icon buttons, and chips */
  surfaceElevated: string;
  /** Content-layer card surface (Apple HIG: calm non-refractive material below floating glass) */
  contentSurface: string;
  /** Elevated content-layer container surface */
  contentSurfaceElevated: string;
  /** Hairline separator border for content-layer cards and rows */
  contentBorder: string;
  /** Top gradient stop for subtle luminance on content cards */
  gradientTop: string;
  /** Bottom gradient stop for subtle luminance on content cards */
  gradientBottom: string;
  /** Crisp 1px hairline border framing containers */
  border: string;
  /** Brighter rim highlight for elevated pills & focused glass controls */
  borderHighlight: string;
  /** Veil tint over floating Regular Liquid Glass (TabBar, Toasts, Controls) */
  dockOverlay: string;
  /** Apple HIG Regular Liquid Glass legibility veil */
  regularVeil: string;
  /** Reduce Transparency high-contrast fallback veil */
  regularVeilOpaque: string;
  /** Apple HIG Clear Liquid Glass veil (reserved for controls over rich media) */
  clearVeil: string;
  /** Top-down specular light rim highlight for Liquid Glass surfaces */
  specularTop: string;
  /** Crisp outer rim border for Liquid Glass capsules & floating chrome */
  specularEdge: string;
  /** Neutral elevated selection pill inside floating TabBar & Segmented controls */
  selectionPill: string;
  /** Subtle border framing the active selection pill */
  selectionPillBorder: string;
  /** High-opacity accent-tinted backdrop for modal sheets */
  modalSurface: string;
  /** Subtle inset surface for inputs and recessed tracks */
  inset: string;
  /** Semantic positive (income / gain) pill background & text */
  positiveBg: string;
  positiveText: string;
  /** Semantic negative (expense / alert) pill background & text */
  negativeBg: string;
  negativeText: string;
}

/**
 * Apple Liquid Glass HIG Concentricity helper:
 * Nested rounded containers compute their inner corner radius by subtracting
 * the uniform padding/inset from the outer container's radius (capsule stays capsule).
 */
export function concentricRadius(
  outerRadius: number,
  inset: number,
  minRadius = 0,
): number {
  if (outerRadius >= 500) return 999;
  return Math.max(minRadius, Math.round(outerRadius - inset));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Parse a 3-, 6-, or 8-digit hex string into RGB (0..255). Falls back to emerald if invalid. */
export function hexToRgb(hex: string): RGBColor {
  const cleaned = (hex || "").trim().replace(/^#/, "");
  let full = cleaned;
  if (cleaned.length === 3) {
    full = cleaned
      .split("")
      .map((c) => c + c)
      .join("");
  } else if (cleaned.length >= 6) {
    full = cleaned.slice(0, 6);
  }
  if (!/^[\da-f]{6}$/i.test(full)) {
    return { r: 13, g: 122, b: 85 };
  }
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

/** Convert RGB (0..255) into HSL (h: 0..360, s: 0..100, l: 0..100). */
export function rgbToHsl({ r, g, b }: RGBColor): HSLColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;

  if (delta !== 0) {
    s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / delta + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / delta + 2;
        break;
      default:
        h = (rn - gn) / delta + 4;
        break;
    }
    h *= 60;
  }

  return {
    h: Math.round(h) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

/** Convert HSL (h: 0..360, s: 0..100, l: 0..100) into RGB (0..255). */
export function hslToRgb({ h, s, l }: HSLColor): RGBColor {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = clamp(s, 0, 100) / 100;
  const ln = clamp(l, 0, 100) / 100;

  if (sn === 0) {
    const v = Math.round(ln * 255);
    return { r: v, g: v, b: v };
  }

  const hue2rgb = (p: number, q: number, t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };

  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;

  return {
    r: Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, hn) * 255),
    b: Math.round(hue2rgb(p, q, hn - 1 / 3) * 255),
  };
}

export function rgbToHex({ r, g, b }: RGBColor): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hslToHex(hsl: HSLColor): string {
  return rgbToHex(hslToRgb(hsl));
}

export function hslToRgba(hsl: HSLColor, alpha: number): string {
  const { r, g, b } = hslToRgb(hsl);
  const a = clamp(alpha, 0, 1);
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

/** WCAG relative luminance (0..1) used to pick crisp foreground text on vibrant accents. */
export function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** Pick crisp white or deep obsidian text against a hex background color. */
export function getContrastText(hex: string): string {
  return getRelativeLuminance(hex) > 0.56 ? "#07090F" : "#FFFFFF";
}

/**
 * Derive the full Obsidian Glass & Ambient Glow palette dynamically from the active
 * Material 3 accent seed color (typically `theme.light.primary` which preserves the true hue).
 */
export function deriveAccentDesignTokens(
  accentSeedHex: string,
  isDark: boolean,
): { glow: AccentGlowTokens; glass: GlassSurfaceTokens } {
  const { h, s } = rgbToHsl(hexToRgb(accentSeedHex));
  const richSat = clamp(Math.round(s * 1.15), 64, 92);
  const midSat = clamp(Math.round(s * 0.95), 48, 78);
  const canvasSat = clamp(Math.round(s * 0.42), 18, 36);

  if (isDark) {
    const canvasBase = hslToHex({ h, s: canvasSat, l: 4.2 });
    const accentVibrant = hslToHex({ h, s: richSat, l: 54 });
    const accentVibrantEnd = hslToHex({ h: (h + 12) % 360, s: richSat, l: 44 });
    return {
      glow: {
        canvasBase,
        glowCore: hslToRgba({ h, s: richSat, l: 50 }, 0.26),
        glowMid: hslToRgba({ h, s: midSat, l: 26 }, 0.11),
        glowOuter: hslToRgba({ h, s: canvasSat, l: 5 }, 0),
        accentVibrant,
        accentVibrantEnd,
        onAccentVibrant: getContrastText(accentVibrant),
        accentGlowSoft: hslToRgba({ h, s: richSat, l: 54 }, 0.36),
      },
      glass: {
        surface: "rgba(255, 255, 255, 0.055)",
        surfaceElevated: "rgba(255, 255, 255, 0.095)",
        contentSurface: hslToRgba({ h, s: Math.min(canvasSat, 26), l: 11.5 }, 0.78),
        contentSurfaceElevated: hslToRgba({ h, s: Math.min(canvasSat, 26), l: 15.5 }, 0.86),
        contentBorder: "rgba(255, 255, 255, 0.095)",
        gradientTop: "rgba(255, 255, 255, 0.075)",
        gradientBottom: "rgba(255, 255, 255, 0.015)",
        border: "rgba(255, 255, 255, 0.14)",
        borderHighlight: "rgba(255, 255, 255, 0.28)",
        dockOverlay: hslToRgba({ h, s: Math.min(canvasSat, 26), l: 9 }, 0.42),
        regularVeil: hslToRgba({ h, s: Math.min(canvasSat, 26), l: 9.5 }, 0.44),
        regularVeilOpaque: hslToRgba({ h, s: Math.min(canvasSat, 28), l: 10 }, 0.95),
        clearVeil: hslToRgba({ h, s: Math.min(canvasSat, 24), l: 8 }, 0.22),
        specularTop: "rgba(255, 255, 255, 0.28)",
        specularEdge: "rgba(255, 255, 255, 0.24)",
        selectionPill: "rgba(255, 255, 255, 0.16)",
        selectionPillBorder: "rgba(255, 255, 255, 0.24)",
        modalSurface: hslToRgba({ h, s: Math.min(canvasSat, 30), l: 9 }, 0.94),
        inset: "rgba(255, 255, 255, 0.06)",
        positiveBg: "rgba(52, 211, 153, 0.15)",
        positiveText: "#34D399",
        negativeBg: "rgba(248, 113, 113, 0.15)",
        negativeText: "#F87171",
      },
    };
  }

  const lightCanvasSat = clamp(Math.round(s * 0.28), 14, 24);
  const lightCanvasBase = hslToHex({ h, s: lightCanvasSat, l: 93.2 });
  const accentVibrant = hslToHex({ h, s: clamp(richSat, 60, 88), l: 44 });
  const accentVibrantEnd = hslToHex({ h: (h + 10) % 360, s: clamp(richSat, 60, 88), l: 36 });
  return {
    glow: {
      canvasBase: lightCanvasBase,
      glowCore: hslToRgba({ h, s: clamp(s * 1.15, 58, 88), l: 56 }, 0.22),
      glowMid: hslToRgba({ h, s: clamp(s, 46, 76), l: 68 }, 0.10),
      glowOuter: hslToRgba({ h, s: lightCanvasSat, l: 93.2 }, 0),
      accentVibrant,
      accentVibrantEnd,
      onAccentVibrant: getContrastText(accentVibrant),
      accentGlowSoft: hslToRgba({ h, s: clamp(s, 55, 84), l: 46 }, 0.22),
    },
    glass: {
      surface: "rgba(255, 255, 255, 0.56)",
      surfaceElevated: "rgba(255, 255, 255, 0.72)",
      contentSurface: "rgba(255, 255, 255, 0.64)",
      contentSurfaceElevated: "rgba(255, 255, 255, 0.78)",
      contentBorder: hslToRgba({ h, s: Math.min(lightCanvasSat, 24), l: 38 }, 0.11),
      gradientTop: "rgba(255, 255, 255, 0.76)",
      gradientBottom: "rgba(255, 255, 255, 0.28)",
      border: hslToRgba({ h, s: Math.min(lightCanvasSat, 26), l: 36 }, 0.15),
      borderHighlight: "rgba(255, 255, 255, 0.92)",
      dockOverlay: "rgba(255, 255, 255, 0.34)",
      regularVeil: "rgba(255, 255, 255, 0.36)",
      regularVeilOpaque: "rgba(255, 255, 255, 0.96)",
      clearVeil: "rgba(255, 255, 255, 0.16)",
      specularTop: "rgba(255, 255, 255, 0.88)",
      specularEdge: "rgba(255, 255, 255, 0.86)",
      selectionPill: "rgba(255, 255, 255, 0.84)",
      selectionPillBorder: hslToRgba({ h, s: 20, l: 42 }, 0.11),
      modalSurface: "rgba(255, 255, 255, 0.94)",
      inset: hslToRgba({ h, s: Math.min(lightCanvasSat, 20), l: 35 }, 0.07),
      positiveBg: "rgba(16, 185, 129, 0.15)",
      positiveText: "#059669",
      negativeBg: "rgba(239, 68, 68, 0.13)",
      negativeText: "#DC2626",
    },
  };
}

