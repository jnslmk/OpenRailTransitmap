import type { CustomLayerInterface, Map as RailMap } from 'maplibre-gl';
import {
  factorAt,
  HIGHLIGHT_FACTOR,
  LD_COLLAPSE_END,
  LD_COLLAPSE_START,
  LINE_WEIGHT_STOPS,
  MODE_SPECS,
  MODES,
  PT_TO_PX,
  type Mode,
} from '../shared/lnvg.ts';
import { drawsEveryOperator, operatorShown, type OperatorFilter } from './operators.ts';
import { casingFactor } from './style.ts';
import type { LngLat } from './tapers.ts';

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

/** Match the two long-distance layers and the separate selected-line overlay. */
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
    if (focus) {
      if (mode === 'longdistance' && !p.emphasis) continue;
    } else if (p.frame === 'emphasis' || (p.frame === 'compact' && zoom >= LD_COLLAPSE_END)) {
      continue;
    }
    const fade =
      !focus && expanded
        ? Math.min(1, (zoom - LD_COLLAPSE_START) / (LD_COLLAPSE_END - LD_COLLAPSE_START))
        : 1;
    if (fade <= 0) continue;
    const dim = view.selected && !selected;
    const count = Number(p.ldCount);
    // Match collapsedOpacity on the tiled bands. A composite paint expression
    // interpolates between whole zooms, so the correction fades from 15 to 16.
    const merged =
      mode === 'longdistance' &&
      !focus &&
      !expanded &&
      count >= 3 &&
      drawsEveryOperator(view.operators);
    const opacity = (base: number) => {
      const alpha = base * fade * view.quiet;
      if (!merged || zoom >= LD_COLLAPSE_END) return alpha;
      const corrected = 1 - (1 - alpha) ** (1 / count);
      return alpha + (corrected - alpha) * Math.min(1, LD_COLLAPSE_END - zoom);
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

// One instance per short segment. A round cap at each end also forms the
// round join with the next segment. Coordinates are CSS pixels, avoiding
// precision loss from putting high-zoom Mercator coordinates in float32.
const vertex = `#version 300 es
layout(location=0) in vec4 ends;
layout(location=1) in vec4 colour;
layout(location=2) in float radius;
uniform vec2 viewport;
out vec4 ink;
out vec2 point;
flat out vec2 size;
void main() {
  vec2 delta = ends.zw - ends.xy;
  float len = length(delta);
  vec2 dir = len > 0.0 ? delta / len : vec2(1., 0.);
  float r = radius + 1.;
  point = vec2(gl_VertexID < 2 ? -r : len+r, gl_VertexID % 2 == 0 ? -r : r);
  vec2 pos = ends.xy + mat2(dir, vec2(-dir.y,dir.x)) * point;
  gl_Position = vec4((2. * pos / viewport - 1.) * vec2(1., -1.), 0., 1.);
  size = vec2(len,radius);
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
  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = 9;
  for (const [index, count, offset] of [
    [0, 4, 0],
    [1, 4, 4],
    [2, 1, 8],
  ]) {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, count, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(index, 1);
  }
  gl.bindVertexArray(null);

  return {
    draw(map: RailMap, strokes: Stroke[]) {
      const segments = strokes.reduce((n, s) => n + s.coords.length - 1, 0);
      if (!segments) return;
      const data = new Float32Array(2 * segments * stride);
      let offset = 0;
      // All casings first, then all strokes. Write the two halves together so
      // each point is projected just once, including on pitched/rotated maps.
      for (const s of strokes) {
        const colour = parseInt(s.colour.slice(1), 16);
        const casing = parseInt(s.casing.slice(1), 16);
        let a = map.project(s.coords[0]);
        for (let j = 1; j < s.coords.length; j++) {
          const b = map.project(s.coords[j]);
          const write = (at: number, rgb: number, opacity: number, width: number) => {
            data[at++] = a.x;
            data[at++] = a.y;
            data[at++] = b.x;
            data[at++] = b.y;
            data[at++] = (rgb >> 16) / 255;
            data[at++] = ((rgb >> 8) & 255) / 255;
            data[at++] = (rgb & 255) / 255;
            data[at] = opacity;
            data[at + 1] = width / 2;
          };
          write(offset, casing, s.casingOpacity, s.outer);
          write(offset + segments * stride, colour, s.opacity, s.width);
          offset += stride;
          a = b;
        }
      }
      const canvas = map.getCanvas();
      gl.useProgram(program);
      gl.uniform2f(viewport, canvas.clientWidth, canvas.clientHeight);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 2 * segments);
      gl.bindVertexArray(null);
    },
    remove() {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}

/** Keep the worker-built source for hit testing and settled rendering. Only
 * replace its paint during zoom, until *all* its replacement tiles are ready. */
export function zoomTapers(map: RailMap, view: () => View) {
  let gpu: ReturnType<typeof renderer>;
  let groups: ReturnType<typeof zoomStrokes> | null = null;
  // Insert immediately before each mode's own bands. Otherwise a taper's
  // white casing bites into both ends of the band and higher modes at crossings.
  map.on('style.load', () => {
    for (const pass of [...MODES, 'focus'] as const) {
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
          if (strokes) gpu?.draw(map, strokes);
        },
        onRemove() {
          if (pass === 'focus') {
            gpu?.remove();
            gpu = undefined;
          }
        },
      };
      map.addLayer(layer, pass === 'focus' ? 'route-count' : 'route-' + pass);
    }
  });

  function show(next: Curve[] | null) {
    if (!!next !== !!groups) {
      for (const id of map.getLayersOrder()) {
        if (!id.startsWith('taper-')) continue;
        const width = next ? 0 : map.getPaintProperty(id.replace('taper-', 'route-'), 'line-width');
        map.setPaintProperty(id, 'line-width', width, { validate: false });
      }
    }
    groups = next && zoomStrokes(next, map.getZoom(), view());
  }
  return { show, available: () => !!gpu, active: () => !!groups };
}
