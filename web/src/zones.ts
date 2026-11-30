import type { Point } from './map';

export const maxZones = 64;
export const maxZonePoints = 128;
export const maxZoneName = 80;

type Vertex = [number, number];
export type Zone = { id: string; name: string; points: Vertex[] };
export type ZoneData = { version: 1; zones: Zone[] };

const invalidZones = () => Error('커스텀 영역의 YAML 형식이 올바르지 않습니다.');
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function validateZones(data: unknown): asserts data is ZoneData {
  if (!record(data) || data.version !== 1 || !Array.isArray(data.zones) || data.zones.length > maxZones)
    throw invalidZones();

  const ids = new Set<string>();
  for (const zone of data.zones) {
    if (
      !record(zone) ||
      typeof zone.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(zone.id) ||
      ids.has(zone.id) ||
      typeof zone.name !== 'string' ||
      !zone.name.trim() ||
      zone.name.length > maxZoneName ||
      !Array.isArray(zone.points) ||
      zone.points.length < 3 ||
      zone.points.length > maxZonePoints
    )
      throw invalidZones();

    for (const point of zone.points) {
      if (
        !Array.isArray(point) ||
        point.length !== 2 ||
        point.some(
          (value) =>
            typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e9,
        )
      )
        throw invalidZones();
    }
    ids.add(zone.id);
  }
}

export function transformZones(data: ZoneData, fn: (x: number, y: number) => Vertex): ZoneData {
  const next: ZoneData = {
    version: 1,
    zones: data.zones.map((zone) => ({ ...zone, points: zone.points.map(([x, y]) => fn(x, y)) })),
  };
  validateZones(next);
  return next;
}

export function hasPolygonArea(points: Point[]) {
  const [first] = points;
  if (!first || points.length < 3) return false;
  const second = points.find(({ x, y }) => x !== first.x || y !== first.y);
  if (!second) return false;
  const dx = second.x - first.x,
    dy = second.y - first.y;
  return points.some(({ x, y }) => Math.abs(dx * (y - first.y) - dy * (x - first.x)) > 1e-9);
}

export function containsPoint(points: Zone['points'], { x, y }: Point) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[i],
      [bx, by] = points[j];
    if ((ay > y) !== (by > y) && x < ax + ((bx - ax) * (y - ay)) / (by - ay))
      inside = !inside;
  }
  return inside;
}

const colors = ['#aa88c6', '#bf9170', '#7395bd', '#ba7d90', '#948bbd', '#bd9e57'];
export function zoneColor(id: string) {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) % colors.length;
  return colors[hash];
}
