/**
 * Pure, zero-dependency OKLCH colour interpolation and level-mapping helpers
 * for the 44-bar bridge waveform.
 *
 * Precomputes `"rgb(r, g, b)"` strings once per palette update so the 60 fps
 * canvas render loop can assign `ctx.fillStyle = colors[i]` + `ctx.globalAlpha`
 * with zero per-frame string allocation.
 */

export type RgbTuple = [number, number, number];

export interface WaveformLevelMapping {
  alpha: number;
  normalized: number;
}

const DEFAULT_RGB_A: RgbTuple = [224, 160, 48]; // #E0A030 (Khmer saffron)
const DEFAULT_RGB_B: RgbTuple = [224, 99, 122]; // #E0637A (Vietnamese lotus)
const ACHROMATIC_CHROMA_EPS = 1e-4;
const MIN_WAVEFORM_ALPHA = 0.35;
const WAVEFORM_ALPHA_SPAN = 0.65;

const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const NUM = "([+-]?(?:\\d+\\.?\\d*|\\.\\d+))";
const ALPHA_NUM = "(?:[+-]?(?:\\d+\\.?\\d*|\\.\\d+)%?)";
const RGB_COMMA_RE = new RegExp(
  `^rgba?\\(\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}(?:\\s*,\\s*${ALPHA_NUM})?\\s*\\)$`,
  "i"
);
const RGB_SPACE_RE = new RegExp(
  `^rgba?\\(\\s*${NUM}\\s+${NUM}\\s+${NUM}(?:\\s*\\/\\s*${ALPHA_NUM})?\\s*\\)$`,
  "i"
);

interface OklchColor {
  L: number;
  C: number;
  H: number;
}

function clamp01(value: number): number {
  if (Number.isNaN(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function clampByte(value: number): number {
  if (Number.isNaN(value) || value <= 0) {
    return 0;
  }
  if (value >= 255) {
    return 255;
  }
  return Math.round(value);
}

/**
 * Parses a CSS hex (`#RGB`, `#RRGGBB`) or functional RGB/RGBA colour string
 * (comma-separated `rgb(r, g, b)` / `rgba(r, g, b, a)` or CSS Color 4
 * space-separated `rgb(r g b)` / `rgb(r g b / a)`) into an `[r, g, b]` tuple
 * in `[0, 255]`. Returns `null` if the string cannot be parsed.
 */
export function parseCssColorToRgb(color: string): RgbTuple | null {
  if (typeof color !== "string") {
    return null;
  }

  const trimmed = color.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const hexMatch = HEX_COLOR_RE.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }

  const rgbMatch = RGB_COMMA_RE.exec(trimmed) ?? RGB_SPACE_RE.exec(trimmed);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      return null;
    }
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  return null;
}

function srgbToLinear(channel255: number): number {
  const c = clamp01(channel255 / 255);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(linear: number): number {
  const c = clamp01(linear);
  const srgb =
    c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clampByte(srgb * 255);
}

function rgbToOklch([r255, g255, b255]: RgbTuple): OklchColor {
  const r = srgbToLinear(r255);
  const g = srgbToLinear(g255);
  const b = srgbToLinear(b255);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const okA = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const okB = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;

  const C = Math.hypot(okA, okB);
  let H = (Math.atan2(okB, okA) * 180) / Math.PI;
  if (H < 0) {
    H += 360;
  }

  return { L, C, H };
}

function oklchToRgb({ L, C, H }: OklchColor): RgbTuple {
  const hRad = (H * Math.PI) / 180;
  const okA = C * Math.cos(hRad);
  const okB = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * okA + 0.2158037573 * okB;
  const m_ = L - 0.1055613458 * okA - 0.0638541728 * okB;
  const s_ = L - 0.0894841775 * okA - 1.2914855480 * okB;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(b)];
}

/**
 * Builds an array of `barCount` pre-formatted `"rgb(r, g, b)"` strings
 * interpolated between `colorA` and `colorB` in perceptual OKLCH space using
 * shortest-arc hue interpolation.
 *
 * Falls back safely to `#E0A030` / `#E0637A` if either input cannot be parsed.
 */
export function buildBridgeWaveformColors(
  colorA: string,
  colorB: string,
  barCount = 44
): string[] {
  const count = Number.isFinite(barCount) ? Math.max(0, Math.floor(barCount)) : 0;
  if (count === 0) {
    return [];
  }

  const rgbA = parseCssColorToRgb(colorA) ?? DEFAULT_RGB_A;
  const rgbB = parseCssColorToRgb(colorB) ?? DEFAULT_RGB_B;

  const lchA = rgbToOklch(rgbA);
  const lchB = rgbToOklch(rgbB);

  const aAchromatic = lchA.C < ACHROMATIC_CHROMA_EPS;
  const bAchromatic = lchB.C < ACHROMATIC_CHROMA_EPS;

  let startH: number;
  let deltaH: number;

  if (aAchromatic && bAchromatic) {
    startH = 0;
    deltaH = 0;
  } else if (aAchromatic) {
    startH = lchB.H;
    deltaH = 0;
  } else if (bAchromatic) {
    startH = lchA.H;
    deltaH = 0;
  } else {
    startH = lchA.H;
    deltaH = lchB.H - lchA.H;
    if (deltaH > 180) {
      deltaH -= 360;
    } else if (deltaH < -180) {
      deltaH += 360;
    }
  }

  const colors = new Array<string>(count);
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0;
    const L = lchA.L + (lchB.L - lchA.L) * t;
    const C = lchA.C + (lchB.C - lchA.C) * t;
    const H = ((startH + deltaH * t) % 360 + 360) % 360;
    const [r, g, b] = oklchToRgb({ L, C, H });
    colors[i] = `rgb(${r}, ${g}, ${b})`;
  }

  return colors;
}

/**
 * Continuously maps an audio level onto a clamped `[0, 1]` value and canvas
 * bar opacity in `[0.35, 1.0]` with no hard silence threshold.
 */
export function mapWaveformLevel(level: number): WaveformLevelMapping {
  const normalized = clamp01(level);
  const alpha = MIN_WAVEFORM_ALPHA + normalized * WAVEFORM_ALPHA_SPAN;
  return { alpha, normalized };
}
