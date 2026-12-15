import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCssColorToRgb,
  buildBridgeWaveformColors,
  mapWaveformLevel,
} from "./waveformPalette";

const RGB_STRING_RE = /^rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\)$/;

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

test("parseCssColorToRgb parses hex, rgb(), rgba(), and space-separated rgb() strings", () => {
  assert.deepEqual(parseCssColorToRgb("#E0A030"), [224, 160, 48]);
  assert.deepEqual(parseCssColorToRgb("#e0a030"), [224, 160, 48]);
  assert.deepEqual(parseCssColorToRgb("#abc"), [170, 187, 204]);
  assert.deepEqual(parseCssColorToRgb("rgb(224, 160, 48)"), [224, 160, 48]);
  assert.deepEqual(parseCssColorToRgb("rgba(224, 160, 48, 0.75)"), [224, 160, 48]);
  assert.deepEqual(parseCssColorToRgb("rgb(62 111 176)"), [62, 111, 176]);
  assert.deepEqual(parseCssColorToRgb("rgb(62 111 176 / 0.5)"), [62, 111, 176]);
  assert.deepEqual(parseCssColorToRgb("  RGB( 224 , 160 , 48 )  "), [224, 160, 48]);
});

test("parseCssColorToRgb returns null for invalid color strings", () => {
  const invalidInputs = [
    "",
    "   ",
    "not-a-color",
    "#12",
    "#12345",
    "#GGGGGG",
    "rgb(224, 160)",
    "rgb(a, b, c)",
    "rgba(224, 160, 48, invalid)",
    "rgb(224, 160 48)",
    "hsl(120, 50%, 50%)",
  ];

  for (const input of invalidInputs) {
    assert.equal(
      parseCssColorToRgb(input),
      null,
      `expected null for invalid input "${input}"`
    );
  }
});

test("buildBridgeWaveformColors produces 44 valid rgb() stops with exact km-vi endpoints", () => {
  const colors = buildBridgeWaveformColors("#E0A030", "#E0637A", 44);

  assert.equal(colors.length, 44);
  for (const [index, color] of colors.entries()) {
    const match = RGB_STRING_RE.exec(color);
    assert.ok(match, `bar ${index} should be valid rgb(...), got "${color}"`);
    const channels = [Number(match[1]), Number(match[2]), Number(match[3])];
    for (const channel of channels) {
      assert.ok(channel >= 0 && channel <= 255, `channel out of range in "${color}"`);
    }
  }

  assert.equal(colors[0], "rgb(224, 160, 48)");
  assert.equal(colors[43], "rgb(224, 99, 122)");
});

test("buildBridgeWaveformColors matches getComputedStyle rgb() inputs for km-zh with clean midpoint brightness", () => {
  const fromComputedStyle = buildBridgeWaveformColors(
    "rgb(224, 160, 48)",
    "rgb(62, 111, 176)",
    44
  );
  const fromHex = buildBridgeWaveformColors("#E0A030", "#3E6FB0", 44);

  assert.deepEqual(fromComputedStyle, fromHex);
  assert.equal(fromComputedStyle.length, 44);
  assert.equal(fromComputedStyle[0], "rgb(224, 160, 48)");
  assert.equal(fromComputedStyle[43], "rgb(62, 111, 176)");

  const midpointRgb = parseCssColorToRgb(fromComputedStyle[21]);
  assert.ok(midpointRgb, `expected midpoint bar 21 to parse, got "${fromComputedStyle[21]}"`);

  const [r, g, b] = midpointRgb;
  const maxChannel = Math.max(r, g, b);
  const minChannel = Math.min(r, g, b);
  const spread = maxChannel - minChannel;
  const luminance = relativeLuminance(midpointRgb);

  assert.ok(
    luminance > 0.25,
    `expected midpoint luminance > 0.25 (no dark collapse), got ${luminance.toFixed(4)} for ${fromComputedStyle[21]}`
  );
  assert.ok(
    maxChannel >= 150 && spread >= 80,
    `expected clean chromatic midpoint (no muddy gray collapse), got ${fromComputedStyle[21]}`
  );
});

test("buildBridgeWaveformColors takes shortest hue arc across 0°/360° and avoids achromatic hue spin", () => {
  // Wrap across 0°/360°: magenta-rose (~355°) to red-orange (~35°) should stay warm red, not pass through green
  const wrapped = buildBridgeWaveformColors("#D83878", "#E05A2B", 11);
  const wrappedMid = parseCssColorToRgb(wrapped[5]);
  assert.ok(wrappedMid);
  assert.ok(
    wrappedMid[0] > wrappedMid[1] + 80,
    `expected warm red-dominant midpoint across 0°/360°, got ${wrapped[5]}`
  );

  // Achromatic white to warm saffron should hold saffron's warm hue (no cool blue/green detour)
  const fromWhite = buildBridgeWaveformColors("#FFFFFF", "#E0A030", 11);
  for (let i = 1; i < fromWhite.length; i++) {
    const rgb = parseCssColorToRgb(fromWhite[i]);
    assert.ok(rgb);
    assert.ok(
      rgb[0] >= rgb[1] && rgb[1] > rgb[2],
      `expected warm saffron tint without hue spin at bar ${i}, got ${fromWhite[i]}`
    );
  }

  // Both endpoints achromatic should stay neutral gray
  const grayscale = buildBridgeWaveformColors("#000000", "#FFFFFF", 11);
  for (const [i, color] of grayscale.entries()) {
    const rgb = parseCssColorToRgb(color);
    assert.ok(rgb);
    assert.ok(
      Math.abs(rgb[0] - rgb[1]) <= 1 && Math.abs(rgb[1] - rgb[2]) <= 1,
      `expected neutral gray at bar ${i}, got ${color}`
    );
  }
});

test("buildBridgeWaveformColors falls back safely on invalid colors and edge bar counts", () => {
  const fallback = buildBridgeWaveformColors("not-valid", "also-invalid");
  assert.equal(fallback.length, 44);
  assert.equal(fallback[0], "rgb(224, 160, 48)");
  assert.equal(fallback[43], "rgb(224, 99, 122)");

  const partialA = buildBridgeWaveformColors("invalid", "#3E6FB0", 44);
  assert.equal(partialA[0], "rgb(224, 160, 48)");
  assert.equal(partialA[43], "rgb(62, 111, 176)");

  const partialB = buildBridgeWaveformColors("#3E6FB0", "invalid", 44);
  assert.equal(partialB[0], "rgb(62, 111, 176)");
  assert.equal(partialB[43], "rgb(224, 99, 122)");

  assert.deepEqual(buildBridgeWaveformColors("#E0A030", "#E0637A", 1), [
    "rgb(224, 160, 48)",
  ]);
  assert.deepEqual(buildBridgeWaveformColors("#E0A030", "#E0637A", 0), []);
});

test("mapWaveformLevel maps levels continuously and clamps out-of-range inputs", () => {
  const atZero = mapWaveformLevel(0);
  assert.equal(atZero.normalized, 0);
  assert.ok(Math.abs(atZero.alpha - 0.35) < 1e-12);

  const atHalf = mapWaveformLevel(0.5);
  assert.equal(atHalf.normalized, 0.5);
  assert.ok(Math.abs(atHalf.alpha - 0.675) < 1e-12);

  const atOne = mapWaveformLevel(1);
  assert.equal(atOne.normalized, 1);
  assert.ok(Math.abs(atOne.alpha - 1.0) < 1e-12);

  // Continuous below the legacy 0.16 silence threshold
  const lowLevel = mapWaveformLevel(0.1);
  assert.equal(lowLevel.normalized, 0.1);
  assert.ok(Math.abs(lowLevel.alpha - 0.415) < 1e-12);

  // Clamp negatives to 0
  const neg = mapWaveformLevel(-0.4);
  assert.equal(neg.normalized, 0);
  assert.ok(Math.abs(neg.alpha - 0.35) < 1e-12);

  const negInf = mapWaveformLevel(-Infinity);
  assert.equal(negInf.normalized, 0);
  assert.ok(Math.abs(negInf.alpha - 0.35) < 1e-12);

  // Clamp values > 1 to 1
  const over = mapWaveformLevel(1.8);
  assert.equal(over.normalized, 1);
  assert.ok(Math.abs(over.alpha - 1.0) < 1e-12);

  const posInf = mapWaveformLevel(Infinity);
  assert.equal(posInf.normalized, 1);
  assert.ok(Math.abs(posInf.alpha - 1.0) < 1e-12);

  // Safe handling of NaN
  const nan = mapWaveformLevel(Number.NaN);
  assert.equal(nan.normalized, 0);
  assert.ok(Math.abs(nan.alpha - 0.35) < 1e-12);
});
