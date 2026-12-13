// Topsheets: the art cut to each ski of the pair, with the wood window and
// the marks, and the pair laid flat as it would be cut.

import { COLORS } from "./colors";
import { contrast, hexLuminance, luminanceAt } from "./contrast";
import type { Placed } from "./cutout";
import { drawDecals, type Target } from "./overlay";
import { drawUploads, spotDecals, type PlacedUpload } from "./pictures";
import {
  markScale,
  marks,
  OUTLINE,
  TEXTURE,
  windowLine,
  windowSpan,
  type Mark,
} from "./marks";
import { bootCenter, PARTS, type Part } from "./binding";
import { cropRect, placement, type Frame } from "./frame";
import { GAP, halfWidth, outline, WINDOW, type Ski } from "./ski";

export type Art = CanvasImageSource & { width: number; height: number };

export function blankArt() {
  const canvas = document.createElement("canvas");
  canvas.width = 352;
  canvas.height = 2816;
  // Kept in memory rather than on the GPU: it is only ever drawn into
  // topsheets that are read back, and GPU readback is slow.
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

// Whether art is one flat colour, as blank is: the same wherever the pair
// is cropped from it.
const plain = new WeakMap<Art, boolean>();
export function isPlain(art: Art) {
  if (!plain.has(art)) {
    // Small enough to read quickly, and to smooth over any grain.
    const size = 32;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(art, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);
    // Within what saving it as a JPEG stirs up.
    plain.set(
      art,
      data.every((value, i) => Math.abs(value - data[i % 4]) <= 6),
    );
  }
  return plain.get(art)!;
}

export type Topsheets = [HTMLCanvasElement, HTMLCanvasElement];

// Each ski's mark colour and outline ("" for none), left then right.
export interface Ink {
  marks: string[];
  outlines: string[];
}

export function inkOf(sheets: Topsheets): Ink {
  return {
    marks: sheets.map((sheet) => sheet.dataset.ink!),
    outlines: sheets.map((sheet) => sheet.dataset.outline ?? ""),
  };
}

// A topsheet covers its ski's bounding box at a fixed scale, so the outline
// cuts the art rather than squeezing it.
export function sheet(ski: Ski, height: number) {
  const canvas = document.createElement("canvas");
  canvas.height = height;
  canvas.width = Math.round((height * ski.span) / ski.length);
  return canvas;
}

// The tallest a topsheet is drawn, in pixels. The studio's is about the
// art's own resolution, so the art and marks stay sharp zoomed in 3D;
// smaller copies, like the home page's rack, need far less.
export const STUDIO_HEIGHT = 4096;

// Without ink, the marks' colours are picked from the art, decals and
// images.
export type Cut = {
  ink?: Ink;
  frame?: Frame;
  decals?: Placed[];
  uploads?: PlacedUpload[];
};

// What goes on the art, in stacking order: the decals in their spots, then
// your images and the decals moved by hand. With reuse, the keylines stay
// as they last were, as while something's being dragged.
export function drawOver(
  ski: Ski,
  { decals, uploads }: Pick<Cut, "decals" | "uploads">,
  skis: Target[],
  reuse = false,
) {
  drawDecals(ski, spotDecals(decals, uploads), skis, reuse);
  drawUploads(ski, uploads, skis, reuse);
}

// Where one ski's strip of the pair is on the art, in art pixels: the
// rectangle drawArt takes.
export const artStrip = (
  ski: Ski,
  { scale, x0, y0 }: ReturnType<typeof placement>,
  side: number,
): Rect => [
  x0 + side * (ski.span + GAP) * scale,
  y0,
  ski.span * scale,
  ski.length * scale,
];

export function artTopsheets(
  ski: Ski,
  art: Art,
  maxHeight = 2048,
  cut: Cut = {},
): Topsheets {
  const { frame, ink } = cut;
  const place = placement(ski, art.width, art.height, frame);
  const height = Math.min(
    maxHeight,
    Math.round(ski.length * place.scale * 1.25),
  );

  const sheets = [0, 1].map((side) => {
    const canvas = sheet(ski, height);
    // Branding reads the art back to pick a legible colour.
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = "high";
    drawArt(ctx, art, frame?.flip, artStrip(ski, place, side), [
      0,
      0,
      canvas.width,
      canvas.height,
    ]);
    return canvas;
  }) as Topsheets;

  drawOver(
    ski,
    cut,
    sheets.map((sheet) => ({
      ctx: sheet.getContext("2d")!,
      left: 0,
      px: sheet.height / ski.length,
      top: 0,
    })),
  );
  sheets.forEach((sheet, side) => addWindow(ski, sheet, side));
  addBranding(ski, sheets, ink);
  return sheets;
}

// The art in a pair's box, buffer and all, with the decals and images: the
// design as it prints.
export function cropArt(ski: Ski, art: Art, cut: Cut = {}) {
  const { frame } = cut;
  const { h, sh, sw, sx, sy, w } = cropRect(ski, art.width, art.height, frame);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  drawArt(ctx, art, frame?.flip, [sx, sy, sw, sh], [0, 0, w, h]);
  const { scale, x0, y0 } = placement(ski, art.width, art.height, frame);
  const k = h / sh; // crop pixels per art pixel
  const px = scale * k;
  drawOver(
    ski,
    cut,
    [0, 1].map((side) => ({
      ctx,
      left: (x0 - sx) * k + side * (ski.span + GAP) * px,
      px,
      top: (y0 - sy) * k,
    })),
  );
  return canvas;
}

type Rect = [x: number, y: number, w: number, h: number];

// Draws part of the art, mirrored if flipped, with sx measured on the
// mirrored art.
export function drawArt(
  ctx: CanvasRenderingContext2D,
  art: Art,
  flip: boolean | undefined,
  [sx, sy, sw, sh]: Rect,
  [dx, dy, dw, dh]: Rect,
) {
  if (!flip) return ctx.drawImage(art, sx, sy, sw, sh, dx, dy, dw, dh);
  ctx.save();
  ctx.translate(2 * dx + dw, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(art, art.width - sx - sw, sy, sw, sh, dx, dy, dw, dh);
  ctx.restore();
}

// The window on one ski's topsheet: side is 0 for the left, 1 the right.
export function addWindow(ski: Ski, sheet: HTMLCanvasElement, side: number) {
  const ctx = sheet.getContext("2d")!;
  const px = sheet.height / ski.length;
  const { border, from, to } = windowSpan(ski);
  const y0 = from * px;
  const y1 = to * px;
  const width = 2 * halfWidth(ski, (from + to) / 2);
  const cx = sheet.width / 2;
  // Strips run to the sheet edges so the outline, not the window, cuts them.
  const edges = [0];
  for (const [share] of WINDOW.strips) edges.push(edges.at(-1)! + share);
  const xAt = (u: number) =>
    u <= 0 ? 0 : u >= 1 ? sheet.width : cx + (u - 0.5) * width * px;

  ctx.save();
  WINDOW.strips.forEach(([, color], i) => {
    const x = xAt(edges[i]);
    ctx.fillStyle = color;
    ctx.fillRect(x, y0, xAt(edges[i + 1]) - x, y1 - y0);
  });

  // Fine grain running along the ski.
  let seed = 541;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  ctx.globalCompositeOperation = "multiply";
  for (let x = 0; x < sheet.width; x += Math.max(1, px * 0.6)) {
    ctx.fillStyle = `rgba(90, 60, 40, ${0.05 + 0.12 * random() ** 3})`;
    ctx.fillRect(x, y0, Math.max(1, px * 0.4), y1 - y0);
  }

  // The topsheet edge casts a little shade into the window.
  ctx.globalCompositeOperation = "source-over";
  const shade = Math.max(2, px * 2);
  const top = ctx.createLinearGradient(0, y0, 0, y0 + shade);
  top.addColorStop(0, "rgba(20, 10, 8, 0.45)");
  top.addColorStop(1, "rgba(20, 10, 8, 0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, y0, sheet.width, shade);
  const bottom = ctx.createLinearGradient(0, y1 - shade * 0.6, 0, y1);
  bottom.addColorStop(0, "rgba(20, 10, 8, 0)");
  bottom.addColorStop(1, "rgba(20, 10, 8, 0.25)");
  ctx.fillStyle = bottom;
  ctx.fillRect(0, y1 - shade * 0.6, sheet.width, shade * 0.6);

  // The black border along both edges, on the topsheet side.
  ctx.fillStyle = "#000";
  ctx.fillRect(0, y0 - border * px, sheet.width, border * px);
  ctx.fillRect(0, y1, sheet.width, border * px);
  ctx.restore();

  // The ski's line, in black.
  const line = windowLine(ski, side);
  ctx.save();
  ctx.translate(cx, 0);
  ctx.scale(px, px);
  ctx.transform(...line.matrix);
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = line.width;
  ctx.strokeStyle = "#000";
  ctx.stroke(new Path2D(line.path));
  ctx.restore();
}

// The topsheets are cut at twice the height, as anything finer only costs
// time.
export function cutPair(ski: Ski, art: Art, height: number, cut?: Cut) {
  return renderFlat(
    ski,
    artTopsheets(ski, art, Math.min(2048, 2 * height), cut),
    height,
  );
}

// One ski's outline as a path, its tip at (cx, top), px pixels per mm.
export function outlinePath(ski: Ski, cx: number, top: number, px: number) {
  const path = new Path2D();
  outline(ski).forEach(([x, s], i) => {
    if (i) path.lineTo(cx + x * px, top + s * px);
    else path.moveTo(cx + x * px, top + s * px);
  });
  path.closePath();
  return path;
}

// Room above and below a flat pair for its shadow, as a share of its height.
// The pair-fill utility in styles.css lets the drawing overhang its slot by
// this much, so the skis themselves fill it.
const PAD = 0.02;

// The height to draw a pair at so it fills a pair-fill slot, in device
// pixels.
export function fillHeight(slot: HTMLElement) {
  return Math.round((slot.clientHeight / (1 - 2 * PAD)) * devicePixelRatio);
}

function flatPair(ski: Ski, height: number) {
  const pad = Math.round(height * PAD);
  const px = (height - 2 * pad) / ski.length;
  const canvas = document.createElement("canvas");
  canvas.height = height;
  canvas.width = Math.round((2 * ski.span + GAP) * px + 2 * pad);
  const skis = [0, 1].map((side) => {
    const left = pad + side * (ski.span + GAP) * px;
    const path = outlinePath(ski, left + (ski.span / 2) * px, pad, px);
    return { left, path };
  });
  return { canvas, ctx: canvas.getContext("2d")!, pad, px, skis };
}

export function renderFlat(
  ski: Ski,
  sheets: Topsheets,
  height: number,
  { bindings = false } = {},
) {
  const { canvas, ctx, pad, px, skis } = flatPair(ski, height);

  sheets.forEach((sheet, side) => {
    const { left, path } = skis[side];
    skiShadow(ctx, path, px);
    ctx.save();
    ctx.clip(path);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(sheet, left, pad, ski.span * px, ski.length * px);
    ctx.restore();
    skiEdge(ctx, path, px);
    if (bindings) drawBinding(ctx, ski, left + (ski.span / 2) * px, pad, px);
  });

  return canvas;
}

// A flat ski's white ground and the shadow it casts, under its topsheet.
export function skiShadow(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  px: number,
) {
  ctx.save();
  ctx.shadowColor = "rgba(20, 10, 14, 0.18)";
  ctx.shadowBlur = px * 12;
  ctx.shadowOffsetY = px * 4;
  ctx.fillStyle = COLORS.white;
  ctx.fill(path);
  ctx.restore();
}

// A flat ski's edge, over its topsheet.
export function skiEdge(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  px: number,
) {
  ctx.lineWidth = Math.max(1, px * 1.2);
  ctx.strokeStyle = "rgba(20, 10, 14, 0.25)";
  ctx.stroke(path);
}

// line is the stroke's width in canvas pixels; the dashes scale with it.
export function dashedPair(ski: Ski, height: number, line = 2) {
  const { canvas, ctx, skis } = flatPair(ski, height);
  ctx.lineWidth = line;
  ctx.setLineDash([3 * line, 2.5 * line]);
  ctx.strokeStyle = COLORS.muted;
  for (const { path } of skis) ctx.stroke(path);
  return canvas;
}

const FLAT_FILL: Record<Part["kind"], string> = {
  brake: "#3a3a3d",
  housing: "#1d1b1c",
  metal: "#6f7276",
  plate: "#2c2a2b",
};

// The binding from above, lowest parts first so the housings sit on top.
export function drawBinding(
  ctx: CanvasRenderingContext2D,
  ski: Ski,
  cx: number,
  top: number,
  px: number,
) {
  const center = bootCenter(ski);
  ctx.save();
  ctx.shadowColor = "rgba(20, 10, 14, 0.35)";
  ctx.shadowBlur = px * 6;
  ctx.shadowOffsetY = px * 2;
  for (const part of [...PARTS].sort((a, b) => a.up[1] - b.up[1])) {
    const y = top + (center + part.along[0]) * px;
    const length = (part.along[1] - part.along[0]) * Math.cos(part.tilt ?? 0);
    ctx.fillStyle = FLAT_FILL[part.kind];
    ctx.beginPath();
    ctx.roundRect(
      cx - (part.across / 2) * px,
      y,
      part.across * px,
      length * px,
      Math.min(4, part.across / 4) * px,
    );
    ctx.fill();
  }
  ctx.restore();
}

const onWhite = (l: number) => contrast(l, hexLuminance(COLORS.white));
const onInk = (l: number) => contrast(l, hexLuminance(COLORS.ink));

function luminance(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const { data } = ctx.getImageData(
    Math.max(0, Math.round(x)),
    Math.max(0, Math.round(y)),
    Math.max(1, Math.round(w)),
    Math.max(1, Math.round(h)),
  );
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += luminanceAt(data, i);
  return sum / (data.length / 4);
}

// White or ink for each piece of the pair's branding, given the luminance
// under each. They match when one colour reads well on all of them (WCAG
// 3:1, the bar for large graphics); on art that runs from light to dark,
// each takes whichever reads best where it sits.
function inkFor(spots: number[]) {
  const white = Math.min(...spots.map(onWhite));
  const dark = Math.min(...spots.map(onInk));
  if (Math.max(white, dark) >= 3) {
    return spots.map(() => (dark > white ? COLORS.ink : COLORS.white));
  }
  return spots.map((l) => (onInk(l) > onWhite(l) ? COLORS.ink : COLORS.white));
}

// How much of a mark can be lost in the art before it gets an outline.
// Measured on the examples, marks that read fine lose up to 17%, and ones
// that don't, 29% or more.
const BUSY = 0.25;

// The luminance of the art under each pixel of a mark, blurred so a
// fabric's weave or fine linework doesn't count as busy.
function artUnder(sheet: HTMLCanvasElement, mark: Mark, px: number) {
  // The mark's box, with room for the blur to take in what's around it.
  const pad = Math.ceil(2 * TEXTURE * px);
  const x = Math.floor(sheet.width / 2 + mark.box.x * px) - pad;
  const y = Math.floor(mark.box.y * px) - pad;
  const w = Math.ceil(mark.box.w * px) + 2 * pad;
  const h = Math.ceil(mark.box.h * px) + 2 * pad;
  const layer = () => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    return canvas.getContext("2d", { willReadFrequently: true })!;
  };

  const art = layer();
  art.filter = `blur(${TEXTURE * px}px)`;
  art.drawImage(sheet, -x, -y);
  const shape = layer();
  shape.translate(sheet.width / 2 - x, -y);
  shape.scale(px, px);
  shape.transform(...mark.matrix);
  shape.fill(new Path2D(mark.path));

  const under = art.getImageData(0, 0, w, h).data;
  const inside = shape.getImageData(0, 0, w, h).data;
  const lums: number[] = [];
  for (let i = 0; i < inside.length; i += 4) {
    if (inside[i + 3] >= 128) lums.push(luminanceAt(under, i));
  }
  return lums;
}

// The share of a mark that would fall under 3:1 contrast in a colour.
function lostShare(under: number[], color: string) {
  const own = hexLuminance(color);
  let lost = 0;
  for (const l of under) if (contrast(l, own) < 3) lost++;
  return under.length ? lost / under.length : 0;
}

// The colours that make up a real part of the art (5% or more), pooled
// coarsely so a texture's shades count as one.
function palette(...sheets: HTMLCanvasElement[]) {
  const pools = new Map<number, { n: number; rgb: number[] }>();
  let total = 0;
  for (const sheet of sheets) {
    const small = document.createElement("canvas");
    small.width = 32;
    small.height = Math.round((32 * sheet.height) / sheet.width);
    const ctx = small.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(sheet, 0, 0, small.width, small.height);
    const { data } = ctx.getImageData(0, 0, small.width, small.height);
    total += data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      const key =
        ((data[i] >> 5) << 6) | ((data[i + 1] >> 5) << 3) | (data[i + 2] >> 5);
      const pool = pools.get(key) ?? { n: 0, rgb: [0, 0, 0] };
      pool.n++;
      for (let k = 0; k < 3; k++) pool.rgb[k] += data[i + k];
      pools.set(key, pool);
    }
  }
  return [...pools.values()]
    .filter(({ n }) => n >= 0.05 * total)
    .map(({ n, rgb }) => {
      const hex = rgb.map((sum) => Math.round(sum / n).toString(16));
      return `#${hex.map((c) => c.padStart(2, "0")).join("")}`;
    });
}

// How much of a mark one of the art's own colours can lose and still fill
// it in place of white or ink.
const READS = 0.05;

// Each mark's fill: the art colour that loses least on both marks, if one
// reads on both, so the marks look part of the design; failing that, each
// mark's own best art colour, or white or ink where none reads.
function fillsFor(under: number[][], colors: string[], spots: number[]) {
  const scored = colors.map((color) => ({
    color,
    lost: under.map((lums) => lostShare(lums, color)),
  }));
  const best = (score: (lost: number[]) => number) =>
    scored
      .filter(({ lost }) => score(lost) <= READS)
      .sort((a, b) => score(a.lost) - score(b.lost))[0]?.color;

  const both = best((lost) => Math.max(...lost));
  if (both) return under.map(() => both);
  const plain = inkFor(spots);
  return under.map((_, i) => best((lost) => lost[i]) ?? plain[i]);
}

function outlineColor(colors: string[], fill: string) {
  const mark = hexLuminance(fill);
  let best = {
    contrast: 3,
    hex: onWhite(mark) > onInk(mark) ? COLORS.white : COLORS.ink,
  };
  for (const hex of colors) {
    const stands = contrast(hexLuminance(hex), mark);
    if (stands >= best.contrast) best = { contrast: stands, hex };
  }
  return best.hex;
}

// Each sheet keeps its mark's colours in data-ink and data-outline, for the
// print file and the gallery.
function addBranding(ski: Ski, sheets: Topsheets, ink?: Ink) {
  const px = sheets[0].height / ski.length;
  const { marks: fills, outlines } = ink ?? pickInk(ski, sheets, px);
  marks(ski).forEach((mark, i) => {
    const canvas = sheets[i];
    canvas.dataset.ink = fills[i];
    canvas.dataset.outline = outlines[i];
    drawMark(canvas.getContext("2d")!, mark, canvas.width / 2, 0, px, {
      fill: fills[i],
      outline: outlines[i],
    });
  });
}

// A mark on the ski centered at cx with its tip at top, px pixels per mm.
export function drawMark(
  ctx: CanvasRenderingContext2D,
  mark: Mark,
  cx: number,
  top: number,
  px: number,
  { fill, outline }: { fill: string; outline?: string },
) {
  const path = new Path2D(mark.path);
  ctx.save();
  ctx.translate(cx, top);
  ctx.scale(px, px);
  ctx.transform(...mark.matrix);
  if (outline) {
    ctx.lineJoin = "round";
    ctx.lineWidth = OUTLINE / markScale(mark);
    ctx.strokeStyle = outline;
    ctx.stroke(path);
  }
  ctx.fillStyle = fill;
  ctx.fill(path);
  ctx.restore();
}

function pickInk(ski: Ski, sheets: Topsheets, px: number): Ink {
  const placed = marks(ski).map((mark, i) => {
    const canvas = sheets[i];
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const { box } = mark;
    const spot = luminance(
      ctx,
      canvas.width / 2 + box.x * px,
      box.y * px,
      box.w * px,
      box.h * px,
    );
    return { canvas, spot, under: artUnder(canvas, mark, px) };
  });
  const fills = fillsFor(
    placed.map(({ under }) => under),
    palette(...sheets),
    placed.map(({ spot }) => spot),
  );
  const busy = placed.some(({ under }, i) => lostShare(under, fills[i]) > BUSY);
  return {
    marks: fills,
    outlines: placed.map(({ canvas }, i) =>
      busy ? outlineColor(palette(canvas), fills[i]) : "",
    ),
  };
}
