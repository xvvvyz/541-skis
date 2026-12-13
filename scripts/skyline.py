# Traces the right ski's window line, src/client/hood.ts: Mt. Hood's
# skyline as it stands from Parkdale, worked out from real elevation data
# (AWS Terrain Tiles, from USGS 3DEP). Each direction's skyline is the
# steepest line of sight to the ground along it, and the line drawn is the
# skyline over the upper mountain, down to BASE on either side, as a camera
# would see it, neither stretched nor squashed.
#
#   uv run --with numpy --with pillow python -I scripts/skyline.py

import io
import math
import pathlib
from urllib.request import urlopen

import numpy as np
from PIL import Image

VIEW = (45.5193, -121.5953)  # Parkdale
SUMMIT = (45.3736, -121.6960)
EYE = 2  # metres above the ground
BASE = 5.5  # degrees above level: the line is the mountain above this
SPAN = 15  # degrees searched to either side of the summit
STEP = 0.02  # degrees between directions
REACH = range(400, 30_000, 15)  # metres along each line of sight
DETAIL = 0.03  # degrees: bends smaller than this are dropped
WIDE = 1000  # the path's width, in its own units
EARTH = 6_371_000
REFRACTION = 0.13  # how much the air bends the view back round the Earth
DEGREE = 111_320  # metres to a degree of latitude
ZOOM = 12
TILE = 256
TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium"


def world(lat, lon):
    """Web Mercator pixels at ZOOM."""
    n = TILE * 2**ZOOM
    x = (lon + 180) / 360 * n
    y = (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n
    return x, y


# Every point looked at, along every direction.
across = math.cos(math.radians(VIEW[0]))
north = (SUMMIT[0] - VIEW[0]) * DEGREE
east = (SUMMIT[1] - VIEW[1]) * DEGREE * across
bearing = math.atan2(east, north)
turns = np.arange(-SPAN, SPAN + STEP, STEP)
angle, far = np.meshgrid(
    bearing + np.radians(turns), np.array(REACH, dtype=float), indexing="ij"
)
lats = VIEW[0] + far * np.cos(angle) / DEGREE
lons = VIEW[1] + far * np.sin(angle) / (DEGREE * across)
xs, ys = world(lats, lons)
here = world(*VIEW)

tile_x = range(int(xs.min() // TILE), int(xs.max() // TILE) + 1)
tile_y = range(int(ys.min() // TILE), int(ys.max() // TILE) + 1)
heights = np.zeros((len(tile_y) * TILE, len(tile_x) * TILE))
for j, ty in enumerate(tile_y):
    for i, tx in enumerate(tile_x):
        png = urlopen(f"{TILES}/{ZOOM}/{tx}/{ty}.png").read()
        rgb = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=float)
        heights[j * TILE : (j + 1) * TILE, i * TILE : (i + 1) * TILE] = (
            rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
        )


def height(x, y):
    """The ground's height at world pixels, between the four cells round it."""
    x = x - tile_x[0] * TILE - 0.5
    y = y - tile_y[0] * TILE - 0.5
    x0 = np.floor(x).astype(int)
    y0 = np.floor(y).astype(int)
    fx, fy = x - x0, y - y0
    top = heights[y0, x0] * (1 - fx) + heights[y0, x0 + 1] * fx
    bottom = heights[y0 + 1, x0] * (1 - fx) + heights[y0 + 1, x0 + 1] * fx
    return top * (1 - fy) + bottom * fy


eye = float(height(np.array(here[0]), np.array(here[1]))) + EYE
drop = far**2 / (2 * EARTH) * (1 - REFRACTION)
rise = np.degrees(np.arctan2(height(xs, ys) - eye - drop, far)).max(axis=1)

# Out from the summit each way, down to the base.
peak = int(np.argmax(np.where(np.abs(turns) < 3, rise, -90)))
left = right = peak
while rise[left] > BASE:
    left -= 1
while rise[right] > BASE:
    right += 1
turn = np.radians(turns[left : right + 1])
up = np.radians(np.maximum(rise[left : right + 1], BASE))
points = np.stack([np.tan(turn), -np.tan(up) / np.cos(turn)], axis=1)


def simplify(points, tolerance):
    """Douglas-Peucker: the points that keep the line within tolerance."""
    keep = np.zeros(len(points), dtype=bool)
    keep[[0, -1]] = True
    spans = [(0, len(points) - 1)]
    while spans:
        a, b = spans.pop()
        if b - a < 2:
            continue
        (x1, y1), (x2, y2) = points[a], points[b]
        inner = points[a + 1 : b]
        off = np.abs(
            (x2 - x1) * (y1 - inner[:, 1]) - (x1 - inner[:, 0]) * (y2 - y1)
        ) / math.hypot(x2 - x1, y2 - y1)
        if off.max() > tolerance:
            at = a + 1 + int(off.argmax())
            keep[at] = True
            spans += [(a, at), (at, b)]
    return points[keep]


points = simplify(points, math.tan(math.radians(DETAIL)))
points -= points.min(axis=0)
points *= WIDE / points[:, 0].max()
path = "M" + "L".join(f"{x:.1f} {y:.1f}".replace(".0", "") for x, y in points)
tall = round(float(points[:, 1].max()), 1)

out = pathlib.Path("src/client/hood.ts")
out.write_text(
    f"""// Mt. Hood's skyline as it stands from Parkdale, an open line in its own
// units with the top-left at the origin. Traced from elevation data by
// scripts/skyline.py.
export const HOOD =
  "{path}";

export const HOOD_SIZE = {{ h: {tall}, w: {WIDE} }} as const;
"""
)
print(
    f"{out}: {len(points)} points, {WIDE} x {tall}, summit {rise[peak]:.1f} degrees"
    f" up from {eye:.0f} m, {turns[left]:.1f} to {turns[right]:.1f} degrees across"
)
