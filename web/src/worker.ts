/// <reference lib="webworker" />
import {
  importFiles,
  pack,
  unpack,
  crop,
  rotate,
  flood,
  polygon,
  type MapDoc,
  type NamedFile,
  type Point,
  type Rect,
} from './map';

type PaintInput = { width: number; height: number; bytes?: Uint8Array };
export type PaintResult = { bytes: Uint8Array; bounds: Rect } | null;
export type Job =
  | { action: 'import'; files: NamedFile[] }
  | { action: 'pack'; doc: MapDoc }
  | { action: 'unpack'; bytes: Uint8Array }
  | { action: 'crop'; doc: MapDoc; rect: Rect }
  | { action: 'rotate'; doc: MapDoc; angle: number }
  | (PaintInput & { action: 'fill' | 'select'; point: Point; value: number })
  | (PaintInput & { action: 'polygon'; points: Point[]; value: number });
self.onmessage = (event: MessageEvent<{ id: number; job: Job }>) => {
  const { id, job } = event.data;
  try {
    let result: unknown;
    switch (job.action) {
      case 'import':
        result = importFiles(job.files);
        break;
      case 'pack':
        result = pack(job.doc);
        break;
      case 'unpack':
        result = unpack(job.bytes);
        break;
      case 'crop':
        result = crop(job.doc, job.rect);
        break;
      case 'rotate':
        result = rotate(job.doc, job.angle);
        break;
      case 'fill':
      case 'select': {
        const { width, height, point, value } = job;
        const bytes = job.bytes ?? new Uint8Array(width * height);
        const area = flood(bytes, width, height, point, value, job.action === 'select');
        result = job.action === 'select' ? area : area && { bytes, bounds: area.bounds };
        break;
      }
      case 'polygon': {
        const { width, height, points, value } = job;
        const bytes = job.bytes ?? new Uint8Array(width * height);
        const bounds = polygon(bytes, width, height, points, value);
        result = bounds && { bytes, bounds };
        break;
      }
    }
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
