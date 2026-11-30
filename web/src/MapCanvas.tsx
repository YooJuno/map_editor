import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  layerBytes,
  setLayer,
  brushCenter,
  paintStroke,
  pixelRect,
  originAt,
  type Layer,
  type MapDoc,
  type Meta,
  type Point,
  type Rect,
} from './map';
import { joinRects, RasterCache } from './raster-cache';
import { maxZonePoints, zoneColor } from './zones';
export type Tool =
  | 'pen'
  | 'line'
  | 'rect'
  | 'polygon'
  | 'fill'
  | 'select'
  | 'hand'
  | 'picker'
  | 'crop'
  | 'rotate'
  | 'origin';
export type Selection = { mask: Uint8Array; bounds: Rect };
export type CanvasHandle = {
  fit: () => void;
  zoom: (factor: number) => void;
  actual: () => void;
  finish: () => void;
  cancel: () => void;
};
type Props = {
  doc: MapDoc;
  tool: Tool;
  layer: Layer;
  size: number;
  value: number;
  opacity: number;
  visible: boolean;
  maskVisibility: Record<'keepout' | 'speed', boolean>;
  maskOpacity: Record<'keepout' | 'speed', number>;
  angle: number;
  rect: Rect | null;
  selection: Selection | null;
  showZones?: boolean;
  drawingZones?: boolean;
  selectedZoneId?: string;
  disabled: boolean;
  onStroke: (doc: MapDoc, bounds: Rect) => void;
  onShape: (points: Point[]) => void;
  onClick: (point: Point) => void;
  onPick: (value: number) => void;
  onOrigin: (meta: Meta) => void;
  onAngle: (angle: number) => void;
  onRect: (rect: Rect | null) => void;
  onPoints: (count: number) => void;
  onLineStart?: (active: boolean) => void;
  onZoom: (zoom: number) => void;
  onPosition: (point: Point | null) => void;
};
type Camera = { x: number; y: number; zoom: number };
type Drag = {
  start: Point;
  last: Point;
  screen: Point;
  mode: string;
  rect?: Rect;
  scratch?: MapDoc;
  bounds?: Rect;
  angle?: number;
  axisOffset?: number;
};
const rectOf = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});
function visibleBounds(
  camera: Camera,
  width: number,
  height: number,
  doc: MapDoc,
  angle: number,
): Rect {
  const halfWidth = width / (2 * camera.zoom),
    halfHeight = height / (2 * camera.zoom),
    centerX = doc.width / 2,
    centerY = doc.height / 2,
    x = halfWidth - camera.x / camera.zoom - centerX,
    y = halfHeight - camera.y / camera.zoom - centerY,
    cos = Math.cos(angle),
    sin = Math.sin(angle),
    extentX = halfWidth * Math.abs(cos) + halfHeight * Math.abs(sin),
    extentY = halfWidth * Math.abs(sin) + halfHeight * Math.abs(cos);
  return {
    x: centerX + x * cos + y * sin - extentX,
    y: centerY - x * sin + y * cos - extentY,
    width: 2 * extentX,
    height: 2 * extentY,
  };
}
const clampRect = (r: Rect, d: MapDoc): Rect => {
  const x = Math.max(0, Math.min(d.width - 1, Math.round(r.x))),
    y = Math.max(0, Math.min(d.height - 1, Math.round(r.y)));
  return {
    x,
    y,
    width: Math.max(1, Math.min(d.width - x, Math.round(r.width))),
    height: Math.max(1, Math.min(d.height - y, Math.round(r.height))),
  };
};
function originPixel(doc: MapDoc): Point {
  const [x, y, a] = doc.meta.origin,
    r = doc.meta.resolution;
  return {
    x: (-x * Math.cos(a) - y * Math.sin(a)) / r,
    y: doc.height - (x * Math.sin(a) - y * Math.cos(a)) / r,
  };
}
function originRotationHit(point: Point, doc: MapDoc, zoom: number, tolerance = 12) {
  const o = originPixel(doc),
    yaw = doc.meta.origin[2];
  for (const offset of [0, -Math.PI / 2])
    if (
      Math.hypot(
        point.x - o.x - (Math.cos(yaw + offset) * 45) / zoom,
        point.y - o.y - (Math.sin(yaw + offset) * 45) / zoom,
      ) *
        zoom <
      tolerance
    )
      return true;
  const angle = Math.atan2(point.y - o.y, point.x - o.x) - yaw;
  const relative = Math.atan2(Math.sin(angle), Math.cos(angle));
  return (
    Math.abs(Math.hypot(point.x - o.x, point.y - o.y) * zoom - 26) < (tolerance * 2) / 3 &&
    relative >= -Math.PI / 2 - 0.1 &&
    relative <= 0.1
  );
}
export const MapCanvas = forwardRef<CanvasHandle, Props>(function MapCanvas(props, ref) {
  const element = useRef<HTMLCanvasElement>(null),
    latest = useRef(props),
    api = useRef<CanvasHandle | null>(null);
  latest.current = props;
  const refresh = useRef<() => void>(() => {});
  useImperativeHandle(
    ref,
    () => ({
      fit: () => api.current?.fit(),
      zoom: (factor) => api.current?.zoom(factor),
      actual: () => api.current?.actual(),
      finish: () => api.current?.finish(),
      cancel: () => api.current?.cancel(),
    }),
    [],
  );
  useEffect(() => {
    refresh.current();
  }, [
    props.doc,
    props.tool,
    props.layer,
    props.size,
    props.opacity,
    props.visible,
    props.maskVisibility,
    props.maskOpacity,
    props.angle,
    props.rect,
    props.selection,
    props.showZones,
    props.selectedZoneId,
    props.disabled,
  ]);
  useEffect(() => {
    const canvas = element.current!,
      ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    let width = 0,
      height = 0,
      frame = 0,
      fitted = false,
      space = false,
      drag: Drag | null = null,
      hover: Point | null = null,
      lineStart: Point | null = null,
      lineDoc: MapDoc | null = null,
      lineLayer: Layer = 'map',
      points: Point[] = [],
      positionAt = 0;
    const touches = new Map<number, Point>();
    let pendingTouch: PointerEvent | null = null,
      touchStarted = false,
      touchBlocked = false;
    let pinch: { center: Point; distance: number } | null = null;
    let baseline: { meta: Meta; angle: number; rect: Rect | null } | null = null;
    const camera: Camera = { x: 0, y: 0, zoom: 1 };
    const raster = new RasterCache();
    const request = () => {
      if (width > 0 && height > 0 && !frame) frame = requestAnimationFrame(draw);
    };
    refresh.current = () => {
      const p = latest.current;
      if (p.disabled && drag && drag.mode !== 'pan') clear();
      else if (
        lineStart &&
        (p.doc !== lineDoc ||
          p.layer !== lineLayer ||
          p.tool !== 'line' ||
          p.disabled ||
          !canPaint())
      )
        clear();
      else request();
    };
    const screenPoint = (e: PointerEvent | WheelEvent) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const imagePoint = (screen: Point): Point => ({
      x: (screen.x - camera.x) / camera.zoom,
      y: (screen.y - camera.y) / camera.zoom,
    });
    const fit = () => {
      if (!width || !height) return;
      const doc = latest.current.doc;
      const margin = Math.min(90, width / 6, height / 6);
      camera.zoom = Math.max(
        0.005,
        Math.min((width - margin) / doc.width, (height - margin) / doc.height, 8),
      );
      camera.x = (width - doc.width * camera.zoom) / 2;
      camera.y = (height - doc.height * camera.zoom) / 2;
      latest.current.onZoom(camera.zoom);
      request();
    };
    const zoom = (factor: number, center: Point = { x: width / 2, y: height / 2 }) => {
      const old = camera.zoom;
      camera.zoom = Math.max(0.005, Math.min(80, camera.zoom * factor));
      camera.x = center.x - ((center.x - camera.x) * camera.zoom) / old;
      camera.y = center.y - ((center.y - camera.y) * camera.zoom) / old;
      latest.current.onZoom(camera.zoom);
      request();
    };
    const clear = () => {
      drag = null;
      lineStart = null;
      lineDoc = null;
      latest.current.onLineStart?.(false);
      touches.clear();
      pendingTouch = null;
      touchStarted = touchBlocked = false;
      pinch = null;
      baseline = null;
      points = [];
      latest.current.onPoints(0);
      request();
    };
    const finish = () => {
      if (points.length >= 3 && !latest.current.disabled) {
        const finished = points;
        points = [];
        latest.current.onPoints(0);
        latest.current.onShape(finished);
        request();
      }
    };
    api.current = { fit, zoom, actual: () => zoom(1 / camera.zoom), finish, cancel: clear };
    const draw = () => {
      frame = 0;
      const p = latest.current,
        d = drag?.scratch || p.doc,
        z = camera.zoom,
        angle = p.tool === 'rotate' && p.angle ? (p.angle * Math.PI) / 180 : 0,
        view = visibleBounds(camera, width, height, d, angle),
        scale = z * devicePixelRatio;
      const light = document.documentElement.dataset.theme === 'light';
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      ctx.fillStyle = light ? '#e5e7ea' : '#101215';
      ctx.fillRect(0, 0, width, height);
      ctx.save();
      ctx.translate(camera.x, camera.y);
      ctx.scale(z, z);
      ctx.imageSmoothingEnabled = false;
      if (angle) {
        ctx.translate(d.width / 2, d.height / 2);
        ctx.rotate(angle);
        ctx.translate(-d.width / 2, -d.height / 2);
      }
      raster.draw(ctx, d, 'map', view, scale, !!angle);
      for (const layer of ['keepout', 'speed'] as const) {
        if (p.maskVisibility[layer] && p.maskOpacity[layer] > 0) {
          ctx.globalAlpha = p.maskOpacity[layer];
          raster.draw(ctx, d, layer, view, scale, !!angle);
        } else raster.drop(layer);
      }
      ctx.globalAlpha = 1;
      const zoneData = p.showZones && d.meta.map_editor_zones;
      if (zoneData && zoneData.zones.length) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, d.width, d.height);
        ctx.clip();
        for (const { id, points } of zoneData.zones) {
          const selected = p.selectedZoneId === id;
          const color = zoneColor(id);
          ctx.beginPath();
          ctx.moveTo(...points[0]);
          for (let index = 1; index < points.length; index++) ctx.lineTo(...points[index]);
          ctx.closePath();
          ctx.globalAlpha = selected ? 0.36 : 0.22;
          ctx.fillStyle = color;
          ctx.fill('evenodd');
          ctx.globalAlpha = selected ? 1 : 0.78;
          ctx.strokeStyle = color;
          ctx.lineWidth = (selected ? 2.5 : 1.5) / z;
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.strokeStyle = '#8da6cf';
      ctx.lineWidth = 1.5 / z;
      const box = p.tool === 'crop' ? p.rect : p.selection?.bounds;
      if (box) {
        if (p.tool === 'crop') {
          ctx.fillStyle = '#08090c88';
          ctx.beginPath();
          ctx.rect(0, 0, d.width, d.height);
          ctx.rect(box.x, box.y, box.width, box.height);
          ctx.fill('evenodd');
        }
        ctx.strokeRect(box.x, box.y, box.width, box.height);
        if (p.tool === 'crop')
          for (const [x, y] of [
            [box.x, box.y],
            [box.x + box.width / 2, box.y],
            [box.x + box.width, box.y],
            [box.x + box.width, box.y + box.height / 2],
            [box.x + box.width, box.y + box.height],
            [box.x + box.width / 2, box.y + box.height],
            [box.x, box.y + box.height],
            [box.x, box.y + box.height / 2],
          ]) {
            ctx.fillStyle = '#e5edf9';
            ctx.fillRect(x - 3 / z, y - 3 / z, 6 / z, 6 / z);
          }
      }
      const preview = points.length
        ? [...points, ...(hover ? [hover] : [])]
        : lineStart
          ? [lineStart, hover || lineStart]
          : [];
      const rectangle =
        drag?.mode === 'rect' ? pixelRect(drag.start, drag.last, d.width, d.height) : null;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, d.width, d.height);
      ctx.clip();
      if (rectangle) {
        ctx.fillStyle = '#8da6cf33';
        ctx.fillRect(rectangle.x, rectangle.y, rectangle.width, rectangle.height);
      }
      if (preview.length) {
        ctx.beginPath();
        if (lineStart) {
          const a = brushCenter(lineStart, p.size),
            b = brushCenter(hover || lineStart, p.size);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineWidth = p.size;
          ctx.lineCap = 'round';
          ctx.strokeStyle = '#8da6cfa0';
        } else {
          ctx.moveTo(preview[0].x, preview[0].y);
          for (const q of preview.slice(1)) ctx.lineTo(q.x, q.y);
          ctx.fillStyle = '#8da6cf33';
          ctx.fill();
        }
        ctx.stroke();
        for (const q of lineStart ? [lineStart] : points) {
          ctx.beginPath();
          ctx.arc(q.x, q.y, 3 / z, 0, Math.PI * 2);
          ctx.fillStyle = '#e5edf9';
          ctx.fill();
        }
      }
      if (hover && p.tool === 'pen' && !p.disabled) {
        const center = brushCenter(hover, p.size);
        ctx.beginPath();
        ctx.arc(center.x, center.y, p.size / 2, 0, Math.PI * 2);
        ctx.strokeStyle = '#66758d';
        ctx.lineWidth = 1 / z;
        ctx.stroke();
      }
      ctx.restore();
      const o = originPixel(d),
        a = d.meta.origin[2];
      for (const [offset, color, label] of [
        [0, '#c97672', 'X'],
        [-Math.PI / 2, '#799bc1', 'Y'],
      ] as const) {
        const x = o.x + (Math.cos(a + offset) * 45) / z,
          y = o.y + (Math.sin(a + offset) * 45) / z;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.5 / z;
        ctx.beginPath();
        ctx.moveTo(o.x, o.y);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 3 / z, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `${11 / z}px sans-serif`;
        ctx.fillText(label, x + 5 / z, y - 5 / z);
      }
      if (p.tool === 'origin') {
        const start = a - Math.PI / 2 + 0.22,
          end = a - 0.22,
          radius = 26 / z;
        ctx.strokeStyle = light ? '#617b9b' : '#a6b7ce';
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = 1.5 / z;
        ctx.beginPath();
        ctx.arc(o.x, o.y, radius, start, end);
        ctx.stroke();
        const x = o.x + Math.cos(end) * radius,
          y = o.y + Math.sin(end) * radius;
        const tx = -Math.sin(end),
          ty = Math.cos(end),
          nx = Math.cos(end),
          ny = Math.sin(end);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - (tx * 6) / z + (nx * 3) / z, y - (ty * 6) / z + (ny * 3) / z);
        ctx.lineTo(x - (tx * 6) / z - (nx * 3) / z, y - (ty * 6) / z - (ny * 3) / z);
        ctx.closePath();
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(o.x, o.y, 4 / z, 0, Math.PI * 2);
      ctx.fillStyle = '#e9edf2';
      ctx.fill();
      ctx.strokeStyle = '#8094ae';
      ctx.stroke();
      ctx.restore();
    };
    const canPaint = () =>
      latest.current.layer === 'map' || (latest.current.visible && latest.current.opacity > 0);
    const paint = (target: Drag, to: Point, from = target.last) => {
      const p = latest.current,
        source = layerBytes(p.doc, p.layer);
      let pixels = target.scratch ? layerBytes(target.scratch, p.layer) : undefined;
      const before = pixels ?? source;
      const bounds = paintStroke(p.doc.width, p.doc.height, from, to, p.size, (row, start, end) => {
        const left = row * p.doc.width + start,
          right = row * p.doc.width + end;
        if (!pixels) {
          const unchanged = source
            ? source.subarray(left, right).every((value) => value === p.value)
            : p.value === 0;
          if (unchanged) return;
          target.scratch = { ...p.doc };
          pixels = source?.slice() ?? new Uint8Array(p.doc.width * p.doc.height);
          setLayer(target.scratch, p.layer, pixels);
        }
        pixels.fill(p.value, left, right);
      });
      if (pixels && bounds) {
        target.bounds = joinRects(target.bounds, bounds);
        raster.patch(p.layer, before, pixels, bounds);
      }
    };
    const down = (e: PointerEvent, capture = true) => {
      const p = latest.current;
      if (e.button !== 0 && e.button !== 1) return;
      canvas.focus({ preventScroll: true });
      if (p.disabled && e.button !== 1 && !space && p.tool !== 'hand') return;
      const screen = screenPoint(e),
        at = imagePoint(screen);
      hover = at;
      if (capture) canvas.setPointerCapture(e.pointerId);
      if (e.button === 1 || space || p.tool === 'hand')
        drag = { start: at, last: at, screen, mode: 'pan' };
      else if (p.tool === 'rotate')
        drag = {
          start: at,
          last: at,
          screen,
          mode: 'rotate',
          angle:
            p.angle - (Math.atan2(at.y - p.doc.height / 2, at.x - p.doc.width / 2) * 180) / Math.PI,
        };
      else if (p.tool === 'origin') {
        const o = originPixel(p.doc),
          a = p.doc.meta.origin[2];
        const centerHit =
          e.pointerType === 'touch' && Math.hypot(at.x - o.x, at.y - o.y) * camera.zoom < 18;
        const axisOffset =
          !centerHit &&
          originRotationHit(at, p.doc, camera.zoom, e.pointerType === 'touch' ? 22 : 12)
            ? Math.atan2(at.y - o.y, at.x - o.x) - a
            : undefined;
        drag = {
          start: o,
          last: at,
          screen,
          mode: axisOffset === undefined ? 'origin' : 'axis',
          axisOffset,
        };
        if (axisOffset === undefined) p.onOrigin(originAt(at, p.doc));
      } else if (p.tool === 'crop') {
        const r = p.rect,
          tolerance = (e.pointerType === 'touch' ? 18 : 8) / camera.zoom;
        let mode = 'new';
        if (
          r &&
          at.x >= r.x - tolerance &&
          at.x <= r.x + r.width + tolerance &&
          at.y >= r.y - tolerance &&
          at.y <= r.y + r.height + tolerance
        ) {
          mode = '';
          if (Math.abs(at.x - r.x) < tolerance) mode += 'w';
          else if (Math.abs(at.x - r.x - r.width) < tolerance) mode += 'e';
          if (Math.abs(at.y - r.y) < tolerance) mode += 'n';
          else if (Math.abs(at.y - r.y - r.height) < tolerance) mode += 's';
          mode ||= 'move';
        }
        drag = { start: at, last: at, screen, mode, rect: r || undefined };
      } else if (!canPaint()) return;
      else if (p.tool === 'picker') {
        const x = Math.floor(at.x),
          y = Math.floor(at.y);
        if (x >= 0 && y >= 0 && x < p.doc.width && y < p.doc.height)
          p.onPick(layerBytes(p.doc, p.layer)?.[y * p.doc.width + x] || 0);
      } else if (p.tool === 'fill' || p.tool === 'select') p.onClick(at);
      else if (p.tool === 'polygon') {
        if (p.drawingZones && (at.x < 0 || at.y < 0 || at.x > p.doc.width || at.y > p.doc.height))
          return;
        if (
          points.length >= 3 &&
          Math.hypot(points[0].x - at.x, points[0].y - at.y) * camera.zoom <
            (e.pointerType === 'touch' ? 18 : 9)
        )
          finish();
        else if (!p.drawingZones || points.length < maxZonePoints) {
          points.push(at);
          p.onPoints(points.length);
        }
      } else if (p.tool === 'line') {
        if (!lineStart) {
          lineStart = at;
          lineDoc = p.doc;
          lineLayer = p.layer;
          p.onLineStart?.(true);
        } else {
          const line: Drag = { start: lineStart, last: lineStart, screen, mode: 'line' };
          lineStart = null;
          lineDoc = null;
          p.onLineStart?.(false);
          paint(line, at);
          if (line.scratch && line.bounds) p.onStroke(line.scratch, line.bounds);
        }
      } else {
        drag = {
          start: at,
          last: at,
          screen,
          mode: p.tool,
        };
        if (p.tool === 'pen') paint(drag, at);
      }
      request();
    };
    const move = (e: PointerEvent, screen = screenPoint(e)) => {
      const p = latest.current,
        at = imagePoint(screen);
      if (drag) {
        if (drag.mode === 'pan') {
          camera.x += screen.x - drag.screen.x;
          camera.y += screen.y - drag.screen.y;
          drag.screen = screen;
        } else if (drag.mode === 'pen') {
          paint(drag, at);
        } else if (drag.mode === 'rotate') {
          let angle =
            (Math.atan2(at.y - p.doc.height / 2, at.x - p.doc.width / 2) * 180) / Math.PI +
            drag.angle!;
          angle = ((((angle + 180) % 360) + 360) % 360) - 180;
          p.onAngle(e.shiftKey ? Math.round(angle / 15) * 15 : angle);
        } else if (drag.mode === 'origin') p.onOrigin(originAt(at, p.doc));
        else if (drag.mode === 'axis') {
          let a = Math.atan2(at.y - drag.start.y, at.x - drag.start.x) - drag.axisOffset!;
          if (e.shiftKey) a = (Math.round(a / (Math.PI / 12)) * Math.PI) / 12;
          if (
            Math.abs(
              Math.atan2(Math.sin(a - p.doc.meta.origin[2]), Math.cos(a - p.doc.meta.origin[2])),
            ) > 1e-10
          )
            p.onOrigin(
              originAt(drag.start, {
                ...p.doc,
                meta: { ...p.doc.meta, origin: [p.doc.meta.origin[0], p.doc.meta.origin[1], a] },
              }),
            );
        } else if (p.tool === 'crop') {
          const r = drag.rect,
            dx = at.x - drag.start.x,
            dy = at.y - drag.start.y;
          let box: Rect;
          if (!r || drag.mode === 'new') box = rectOf(drag.start, at);
          else if (drag.mode === 'move')
            box = {
              ...r,
              x: Math.max(0, Math.min(p.doc.width - r.width, r.x + dx)),
              y: Math.max(0, Math.min(p.doc.height - r.height, r.y + dy)),
            };
          else {
            const x1 = drag.mode.includes('w') ? r.x + dx : r.x,
              x2 = drag.mode.includes('e') ? r.x + r.width + dx : r.x + r.width,
              y1 = drag.mode.includes('n') ? r.y + dy : r.y,
              y2 = drag.mode.includes('s') ? r.y + r.height + dy : r.y + r.height;
            box = rectOf({ x: x1, y: y1 }, { x: x2, y: y2 });
          }
          p.onRect(clampRect(box, p.doc));
        }
        drag.last = at;
      }
      // The cursor's image coordinate changes when the viewport is panned.
      hover = drag?.mode === 'pan' ? imagePoint(screen) : at;
      const now = performance.now();
      if (now - positionAt > 80) {
        p.onPosition(hover);
        positionAt = now;
      }
      const rotationHover = p.tool === 'origin' && originRotationHit(at, p.doc, camera.zoom);
      const cursor =
        drag?.mode === 'pan' || drag?.mode === 'axis'
          ? 'grabbing'
          : p.tool === 'hand' || rotationHover
            ? 'grab'
            : p.tool === 'crop'
              ? 'crosshair'
              : p.tool === 'origin'
                ? 'move'
                : 'crosshair';
      if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
      if (drag || showsHover()) request();
    };
    const showsHover = () =>
      lineStart !== null ||
      points.length > 0 ||
      (latest.current.tool === 'pen' && !latest.current.disabled);
    const up = (e: PointerEvent) => {
      if (!drag) {
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        return;
      }
      // Include the final pointer coordinate even when a coalesced move was skipped.
      move(e);
      const p = latest.current,
        finished = drag!;
      drag = null;
      if (!p.disabled && finished.scratch && finished.bounds)
        p.onStroke(finished.scratch, finished.bounds);
      else if (!p.disabled && finished.mode === 'rect') {
        const r = pixelRect(finished.start, finished.last, p.doc.width, p.doc.height);
        if (r)
          p.onShape([
            { x: r.x, y: r.y },
            { x: r.x + r.width, y: r.y },
            { x: r.x + r.width, y: r.y + r.height },
            { x: r.x, y: r.y + r.height },
          ]);
      }
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      request();
    };
    // Defer the first touch until its intent is clear. A second finger must
    // never place a line endpoint, fill a region, or commit a partial stroke.
    const pinchState = () => {
      const [a, b] = [...touches.values()];
      return {
        center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      };
    };
    const abortDrag = () => {
      if (
        baseline &&
        drag &&
        [
          'origin',
          'axis',
          'rotate',
          'new',
          'move',
          'n',
          's',
          'e',
          'w',
          'ne',
          'nw',
          'se',
          'sw',
        ].includes(drag.mode)
      ) {
        const p = latest.current;
        p.onOrigin(baseline.meta);
        p.onAngle(baseline.angle);
        p.onRect(baseline.rect);
      }
      drag = null;
      request();
    };
    const pointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') {
        down(e);
        return;
      }
      e.preventDefault();
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      const screen = screenPoint(e);
      touches.set(e.pointerId, screen);
      if (touches.size === 1) {
        pendingTouch = e;
        touchStarted = touchBlocked = false;
        const p = latest.current;
        baseline = { meta: p.doc.meta, angle: p.angle, rect: p.rect };
      } else {
        abortDrag();
        pendingTouch = null;
        touchBlocked = true;
        pinch = pinchState();
      }
    };
    const pointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') {
        move(e);
        return;
      }
      if (!touches.has(e.pointerId)) return;
      e.preventDefault();
      const screen = screenPoint(e);
      touches.set(e.pointerId, screen);
      if (touches.size >= 2 && pinch) {
        const next = pinchState(),
          oldZoom = camera.zoom;
        const x = (pinch.center.x - camera.x) / oldZoom,
          y = (pinch.center.y - camera.y) / oldZoom;
        camera.zoom = Math.max(0.005, Math.min(80, (oldZoom * next.distance) / pinch.distance));
        camera.x = next.center.x - x * camera.zoom;
        camera.y = next.center.y - y * camera.zoom;
        pinch = next;
        latest.current.onZoom(camera.zoom);
        hover = null;
        request();
        return;
      }
      if (touchBlocked || !pendingTouch) return;
      if (!touchStarted) {
        const start = screenPoint(pendingTouch);
        if (Math.hypot(screen.x - start.x, screen.y - start.y) < 6) return;
        touchStarted = true;
        const p = latest.current;
        if (
          p.disabled ||
          ['line', 'polygon', 'fill', 'picker', 'select', 'hand'].includes(p.tool)
        ) {
          const image = imagePoint(start);
          drag = { start: image, last: image, screen: start, mode: 'pan' };
        } else down(pendingTouch, false);
      }
      move(e, screen);
    };
    const pointerUp = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') {
        up(e);
        return;
      }
      if (!touches.has(e.pointerId)) return;
      e.preventDefault();
      if (!touchBlocked && touches.size === 1) {
        if (!touchStarted) down(e, false);
        up(e);
      }
      touches.delete(e.pointerId);
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (touchBlocked) pinch = touches.size >= 2 ? pinchState() : null;
      if (!touches.size) {
        pendingTouch = null;
        touchStarted = touchBlocked = false;
        baseline = null;
      }
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const screen = screenPoint(e);
      zoom(Math.exp(-e.deltaY * 0.0015), screen);
      hover = imagePoint(screen);
    };
    const keydown = (e: KeyboardEvent) => {
      if (
        lineStart &&
        (e.key === 'Escape' ||
          e.key === 'Backspace' ||
          ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        e.stopPropagation();
        clear();
        return;
      }
      if (e.key === ' ') {
        space = true;
        e.preventDefault();
      }
      if (e.key === 'Escape') clear();
      if (e.key === 'Enter' && points.length) {
        e.preventDefault();
        e.stopPropagation();
        finish();
      }
      if (
        (e.key === 'Backspace' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z')) &&
        points.length
      ) {
        e.preventDefault();
        e.stopPropagation();
        points.pop();
        latest.current.onPoints(points.length);
        request();
      }
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.key === ' ') space = false;
    };
    const context = (e: MouseEvent) => {
      e.preventDefault();
      if (lineStart) clear();
      else finish();
    };
    const leave = () => {
      hover = null;
      latest.current.onPosition(null);
      if (showsHover()) request();
    };
    const cancel = () => {
      abortDrag();
      clear();
    };
    const blur = () => {
      space = false;
    };
    const observer = new ResizeObserver((entries) => {
      const box = entries[0].contentRect;
      if (fitted) {
        camera.x += (box.width - width) / 2;
        camera.y += (box.height - height) / 2;
      }
      width = box.width;
      height = box.height;
      const pixelsWide = Math.round(width * devicePixelRatio);
      const pixelsHigh = Math.round(height * devicePixelRatio);
      if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
      if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
      if (!fitted && width > 0 && height > 0) {
        fit();
        fitted = true;
      } else request();
    });
    observer.observe(canvas);
    const themeObserver = new MutationObserver(request);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    canvas.addEventListener('pointerdown', pointerDown);
    canvas.addEventListener('pointermove', pointerMove);
    canvas.addEventListener('pointerup', pointerUp);
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('contextmenu', context);
    canvas.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    canvas.addEventListener('blur', blur);
    return () => {
      observer.disconnect();
      themeObserver.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('pointercancel', cancel);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('contextmenu', context);
      canvas.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      canvas.removeEventListener('blur', blur);
      raster.clear();
    };
  }, []);
  useEffect(() => {
    api.current?.fit();
  }, [props.doc.width, props.doc.height]);
  return (
    <canvas className="map-canvas" ref={element} tabIndex={0} aria-label="Map editing canvas" />
  );
});
