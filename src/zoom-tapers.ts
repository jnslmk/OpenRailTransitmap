import type { CustomLayerInterface, Map as RailMap } from 'maplibre-gl';
import {
  factorAt,
  HIGHLIGHT_FACTOR,
  LD_COLLAPSE_END,
  LINE_WEIGHT_STOPS,
  MODE_SPECS,
  MODES,
  PT_TO_PX,
  paintedSpreadAt,
  type Mode,
} from '../shared/lnvg.ts';
import { drawsEveryOperator, operatorShown, type OperatorFilter } from './operators.ts';
import { casingFactor } from './style.ts';
import { resamplePx, toMercatorPx, type LngLat } from './tapers.ts';

interface View {
  modes: Set<Mode>;
  operators: OperatorFilter;
  selected: string | null;
  quiet: number;
}

type Curve = GeoJSON.Feature<GeoJSON.LineString>;
type Pass = Mode | 'focus';
interface Stroke {
  coords: LngLat[];
  colour: string;
  casing: string;
  width: number;
  outer: number;
  opacity: number;
  casingOpacity: number;
}

/** Match each mode's compact/expanded layers and the separate selected-line overlay. */
export function zoomStrokes(features: Curve[], zoom: number, view: View) {
  const scale = factorAt(LINE_WEIGHT_STOPS, zoom) * PT_TO_PX;
  const groups = new Map<Pass, Stroke[]>();
  for (const { properties: p, geometry } of features) {
    if (!p) continue;
    const mode = p.mode as Mode;
    if (!view.modes.has(mode) || !operatorShown(view.operators, String(p.operator ?? ''))) continue;
    const selected = view.selected === p.line;
    const focus = selected && view.quiet === 1;
    const width = MODE_SPECS[mode].weightPt * scale;
    const expanded = p.frame === 'expanded';
    const compact = p.frame === 'compact';
    if ((compact && zoom >= LD_COLLAPSE_END) || (expanded && zoom < LD_COLLAPSE_END)) {
      continue;
    }
    const dim = view.selected && !selected;
    const count = Number(p.ldCount);
    const merged =
      mode === 'longdistance' &&
      !focus &&
      !expanded &&
      count >= 3 &&
      drawsEveryOperator(view.operators);
    const opacity = (base: number) => {
      const alpha = base * view.quiet;
      if (!merged || zoom >= LD_COLLAPSE_END) return alpha;
      return 1 - (1 - alpha) ** (1 / count);
    };
    const pass = focus ? 'focus' : mode;
    const strokes = groups.get(pass) ?? [];
    groups.set(pass, strokes);
    strokes.push({
      coords: geometry.coordinates as LngLat[],
      colour: p.colour as string,
      casing: (focus || mode === 'regional') && p.textColour === '#000000' ? '#777777' : '#ffffff',
      width,
      outer: width * (focus ? HIGHLIGHT_FACTOR : casingFactor(mode)),
      opacity: opacity(dim ? 0.1 : 1),
      casingOpacity: opacity(dim ? 0.08 : 0.85),
    });
  }
  return groups;
}

// Keep track position and screen-space displacement separate. During a
// gesture the track scales with the world, but its offset follows the same
// fractional zoom interpolation as the route bands. Only the settled pass
// needs to fit the full curve again.
export function zoomGeometry(track: LngLat[], curve: LngLat[], zoom: number) {
  const centre = resamplePx(
    track.map((p) => toMercatorPx(p, zoom)),
    curve.length - 1,
  );
  const points = new Float64Array(curve.length * 4);
  const spread = paintedSpreadAt(zoom);
  for (let i = 0; i < curve.length; i++) {
    const [x, y] = toMercatorPx(curve[i], zoom);
    const [cx, cy] = centre[i];
    points[4 * i] = cx;
    points[4 * i + 1] = cy;
    points[4 * i + 2] = (x - cx) / spread;
    points[4 * i + 3] = (y - cy) / spread;
  }
  return points;
}

export interface ZoomGeometry {
  zoom: number;
  points: Map<LngLat[], Float64Array>;
}

// One instance per short segment. A round cap at each end also forms the
// round join with the next segment. Coordinates are CSS pixels, avoiding
// precision loss from putting high-zoom Mercator coordinates in float32.
const vertex = `#version 300 es
layout(location=0) in vec4 track;
layout(location=3) in vec4 displacement;
uniform vec2 origin;
uniform float scale;
uniform float spread;
uniform float weight;
layout(location=1) in vec4 colour;
layout(location=2) in float radius;
uniform vec2 viewport;
out vec4 ink;
out vec2 point;
flat out vec2 size;
void main() {
  vec4 ends = origin.xyxy + track * scale + displacement * spread;
  vec2 delta = ends.zw - ends.xy;
  float len = length(delta);
  vec2 dir = len > 0.0 ? delta / len : vec2(1., 0.);
  float r = radius * weight + 1.;
  point = vec2(gl_VertexID < 2 ? -r : len+r, gl_VertexID % 2 == 0 ? -r : r);
  vec2 pos = ends.xy + mat2(dir, vec2(-dir.y,dir.x)) * point;
  gl_Position = vec4((2. * pos / viewport - 1.) * vec2(1., -1.), 0., 1.);
  size = vec2(len,radius * weight);
  ink = colour;
}`;
const fragment = `#version 300 es
precision highp float;
in vec4 ink;
in vec2 point;
flat in vec2 size;
out vec4 pixel;
void main() {
  float d = length(point - vec2(clamp(point.x,0.,size.x),0.)) - size.y;
  float alpha = ink.a * clamp(0.5 - d / max(fwidth(d),0.001),0.,1.);
  pixel = vec4(ink.rgb * alpha, alpha);
}`;

function renderer(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  const viewport = gl.getUniformLocation(program, 'viewport');
  const origin = gl.getUniformLocation(program, 'origin');
  const scale = gl.getUniformLocation(program, 'scale');
  const spread = gl.getUniformLocation(program, 'spread');
  const weight = gl.getUniformLocation(program, 'weight');
  const stride = 13;
  function batch() {
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [index, count, offset] of [
      [0, 4, 0],
      [1, 4, 4],
      [2, 1, 8],
      [3, 4, 9],
    ]) {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, count, gl.FLOAT, false, stride * 4, offset * 4);
      gl.vertexAttribDivisor(index, 1);
    }
    gl.bindVertexArray(null);
    return { vao, buffer, count: 0 };
  }

  const batches = new Map<Pass, ReturnType<typeof batch>>();
  function clear() {
    for (const { vao, buffer } of batches.values()) {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
    }
    batches.clear();
  }

  // Store positions near a local origin to retain subpixel precision in float32.
  let anchor: LngLat;
  function upload(map: RailMap, strokes: Stroke[], geometry?: ZoomGeometry) {
    const segments = strokes.reduce((n, s) => n + s.coords.length - 1, 0);
    const data = new Float32Array(2 * segments * stride);
    const [x, y] = geometry ? toMercatorPx(anchor, geometry.zoom) : [0, 0];
    let offset = 0;
    for (const s of strokes) {
      const colour = parseInt(s.colour.slice(1), 16);
      const casing = parseInt(s.casing.slice(1), 16);
      const points = geometry?.points.get(s.coords);
      const point = (i: number) =>
        points
          ? {
              x: points[i * 4] - x,
              y: points[i * 4 + 1] - y,
              dx: points[i * 4 + 2],
              dy: points[i * 4 + 3],
            }
          : { ...map.project(s.coords[i]), dx: 0, dy: 0 };
      let a = point(0);
      for (let j = 1; j < s.coords.length; j++) {
        const b = point(j);
        const write = (at: number, rgb: number, opacity: number, width: number) => {
          data[at++] = a.x;
          data[at++] = a.y;
          data[at++] = b.x;
          data[at++] = b.y;
          data[at++] = (rgb >> 16) / 255;
          data[at++] = ((rgb >> 8) & 255) / 255;
          data[at++] = (rgb & 255) / 255;
          data[at++] = opacity;
          data[at++] = width / 2;
          data[at++] = a.dx;
          data[at++] = a.dy;
          data[at++] = b.dx;
          data[at] = b.dy;
        };
        write(offset, casing, s.casingOpacity, s.outer);
        write(offset + segments * stride, colour, s.opacity, s.width);
        offset += stride;
        a = b;
      }
    }
    gl.bufferData(gl.ARRAY_BUFFER, data, geometry ? gl.STATIC_DRAW : gl.STREAM_DRAW);
    return 2 * segments;
  }

  return {
    clear,
    draw(map: RailMap, pass: Pass, strokes: Stroke[], geometry?: ZoomGeometry) {
      if (!batches.size) anchor = map.getCenter().toArray();
      const entry = batches.get(pass) ?? batch();
      batches.set(pass, entry);
      gl.bindVertexArray(entry.vao);
      if (!geometry || !entry.count) {
        gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
        entry.count = upload(map, strokes, geometry);
      }
      const canvas = map.getCanvas();
      const zoom = map.getZoom();
      const centre = geometry ? map.project(anchor) : { x: 0, y: 0 };
      gl.useProgram(program);
      gl.uniform2f(viewport, canvas.clientWidth, canvas.clientHeight);
      gl.uniform2f(origin, centre.x, centre.y);
      gl.uniform1f(scale, geometry ? 2 ** (zoom - geometry.zoom) : 1);
      gl.uniform1f(spread, paintedSpreadAt(zoom));
      gl.uniform1f(
        weight,
        geometry
          ? factorAt(LINE_WEIGHT_STOPS, zoom) / factorAt(LINE_WEIGHT_STOPS, geometry.zoom)
          : 1,
      );
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, entry.count);
      gl.bindVertexArray(null);
    },
    remove() {
      clear();
      gl.deleteProgram(program);
    },
  };
}

/** Keep the worker-built source for hit testing and settled rendering. Only
 * replace its paint during zoom, until *all* its replacement tiles are ready. */
export function zoomTapers(map: RailMap, view: () => View) {
  let gpu: ReturnType<typeof renderer>;
  let cached: ZoomGeometry | undefined;
  let groups: ReturnType<typeof zoomStrokes> | null = null;
  // Insert immediately before each mode's own bands. Otherwise a taper's
  // white casing bites into both ends of the band and higher modes at crossings.
  map.on('style.load', () => {
    for (const pass of [...MODES, 'focus'] as const) {
      const before = pass === 'focus' ? 'route-count' : 'route-' + pass;
      if (!map.getLayer(before)) continue;
      const layer: CustomLayerInterface = {
        id: 'zoom-connectors-' + pass,
        type: 'custom',
        onAdd(_, gl) {
          if (
            pass === 'focus' &&
            typeof WebGL2RenderingContext !== 'undefined' &&
            gl instanceof WebGL2RenderingContext
          )
            gpu = renderer(gl);
        },
        render() {
          const strokes = groups?.get(pass);
          if (strokes) gpu?.draw(map, pass, strokes, cached);
        },
        onRemove() {
          if (pass === 'focus') {
            gpu?.remove();
            gpu = undefined;
          }
        },
      };
      map.addLayer(layer, before);
    }
  });

  let order: string[] = [];
  function show(next: Curve[] | null, geometry?: typeof cached) {
    if (geometry && geometry === cached) return;
    // A buffered batch can be reused for every frame of this gesture.
    // The projected fallback streams new vertices on every draw instead.
    if (geometry || cached || !next) gpu?.clear();
    cached = geometry;
    if (!!next !== !!groups) {
      // A zero-width line still makes MapLibre redraw every tile mask
      // when the source changes. Keep the hidden layers together while the
      // preview owns the curves, then restore their exact stacking order.
      if (next) order = [...map.getLayersOrder()];
      for (let i = order.length - 1; i >= 0; i--) {
        const id = order[i];
        if (!id.startsWith('taper-')) continue;
        const route = id.replace('taper-', 'route-');
        if (!map.getLayer(route)) continue;
        map.moveLayer(id, next ? undefined : order[i + 1]);
        const width = next ? 0 : map.getPaintProperty(route, 'line-width');
        map.setPaintProperty(id, 'line-width', width, { validate: false });
      }
    }
    groups = next && zoomStrokes(next, geometry?.zoom ?? map.getZoom(), view());
  }
  return { show, buffered: () => !!cached, available: () => !!gpu, active: () => !!groups };
}
