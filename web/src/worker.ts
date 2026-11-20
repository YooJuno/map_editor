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
type JobResult = MapDoc | PaintResult | { mask: Uint8Array; bounds: Rect } | Uint8Array;
export type Job =
  | { action: 'import'; files: NamedFile[] }
  | { action: 'pack'; doc: MapDoc }
  | { action: 'unpack'; bytes: Uint8Array }
  | { action: 'crop'; doc: MapDoc; rect: Rect }
  | { action: 'rotate'; doc: MapDoc; angle: number }
  | (PaintInput & { action: 'fill' | 'select'; point: Point; value: number })
  | (PaintInput & { action: 'polygon'; points: Point[]; value: number });

function resultBuffers(result: JobResult): ArrayBuffer[] {
  if (!result) return [];
  let views: (Uint8Array | undefined)[];
  if (result instanceof Uint8Array) views = [result];
  else if ('pixels' in result) views = [result.pixels, result.keepout, result.speed];
  else if ('bytes' in result) views = [result.bytes];
  else views = [result.mask];
  const buffers = new Set<ArrayBuffer>();
  for (const view of views)
    if (view?.buffer instanceof ArrayBuffer) buffers.add(view.buffer);
  return [...buffers];
}

self.onmessage = (event: MessageEvent<{ id: number; job: Job }>) => {
  const { id, job } = event.data;
  try {
    let result: JobResult;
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
    // The job is finished with these buffers, so the receiving thread can own them.
    self.postMessage({ id, result }, { transfer: resultBuffers(result) });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
