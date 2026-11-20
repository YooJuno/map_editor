import { deflateSync, inflateSync } from 'fflate';
import { layerBytes, setLayer, type Layer, type MapDoc, type Rect } from './map';

export type PixelEdit = { layer: Layer; bounds: Rect };
type MapState = Pick<MapDoc, 'name' | 'width' | 'height' | 'meta' | 'info'>;
type Patch = {
  layer: Layer;
  before: boolean;
  after: boolean;
  offset: number;
  stride: number;
  width: number;
  length: number;
  bytes: Uint8Array;
};
type Edit = {
  before: MapState;
  after: MapState;
  previousId: number;
  id: number;
  patches: Patch[];
  cost: number;
};

function state({ name, width, height, meta, info }: MapDoc): MapState {
  return { name, width, height, meta, info };
}

function rasterPatch(
  before: MapDoc,
  after: MapDoc,
  layer: Layer,
  edit?: PixelEdit,
): Patch | undefined {
  const old = layerBytes(before, layer),
    next = layerBytes(after, layer);
  if (old === next) return;
  const area =
    edit?.layer === layer && before.width === after.width && before.height === after.height
      ? edit.bounds
      : undefined;
  const width = area?.width ?? Math.max(old?.length ?? 0, next?.length ?? 0);
  const stride = area ? after.width : width;
  const offset = area ? area.y * stride + area.x : 0;
  const length = width * (area?.height ?? 1);
  const delta = new Uint8Array(length);
  let changed = false;
  for (let i = 0, row = offset; i < length; row += stride) {
    for (let x = 0; x < width; x++, i++) {
      const index = row + x;
      const value = (old?.[index] ?? 0) ^ (next?.[index] ?? 0);
      if (value) {
        delta[i] = value;
        changed = true;
      }
    }
  }
  if (!changed && !!old === !!next && old?.length === next?.length) return;
  const packed = changed && length >= 1024 ? deflateSync(delta, { level: 1 }) : delta;
  return {
    layer,
    before: !!old,
    after: !!next,
    offset,
    stride,
    width,
    length: changed ? length : 0,
    bytes: !changed ? new Uint8Array(0) : packed.length < length ? packed : delta,
  };
}

function replay(current: MapDoc, entry: Edit, direction: 'before' | 'after'): MapDoc {
  const next = { ...current, ...entry[direction] };
  const length = next.width * next.height;
  for (const patch of entry.patches) {
    if (!patch[direction]) {
      if (patch.layer !== 'map') delete next[patch.layer];
      continue;
    }
    const source = layerBytes(current, patch.layer);
    const target = new Uint8Array(length);
    if (source) target.set(source.subarray(0, length));
    const delta =
      patch.bytes.length < patch.length
        ? inflateSync(patch.bytes, { out: new Uint8Array(patch.length) })
        : patch.bytes;
    for (let i = 0, row = patch.offset; i < delta.length; row += patch.stride) {
      for (let x = 0; x < patch.width; x++, i++) {
        const index = row + x;
        if (index < length) target[index] ^= delta[i];
      }
    }
    setLayer(next, patch.layer, target);
  }
  return next;
}

// Each edit keeps one reversible pixel delta. Retain as many edits as fit in
// the budget, and always keep the most recent edit even for a large transform.
export class MapHistory {
  private past: Edit[] = [];
  private future: Edit[] = [];
  private pastCost = 0;
  private id = 0;
  private nextId = 0;
  private savedId: number | null;

  constructor(
    saved = false,
    private readonly budget = 64 * 1024 * 1024,
  ) {
    this.savedId = saved ? 0 : null;
  }

  get undoCount() {
    return this.past.length;
  }
  get redoCount() {
    return this.future.length;
  }
  get dirty() {
    return this.id !== this.savedId;
  }

  markSaved() {
    this.savedId = this.id;
  }

  record(before: MapDoc, after: MapDoc, edit?: PixelEdit) {
    const from = state(before),
      to = state(after);
    const patches: Patch[] = [];
    for (const layer of ['map', 'keepout', 'speed'] as const) {
      const patch = rasterPatch(before, after, layer, edit);
      if (patch) patches.push(patch);
    }
    // Count the changed metadata too, so imported map info cannot make history unbounded.
    const metadataCost =
      (from.meta !== to.meta
        ? JSON.stringify(from.meta).length + JSON.stringify(to.meta).length
        : 0) +
      (from.info !== to.info
        ? (JSON.stringify(from.info)?.length ?? 0) + (JSON.stringify(to.info)?.length ?? 0)
        : 0);
    if (
      !patches.length &&
      !metadataCost &&
      from.name === to.name &&
      from.width === to.width &&
      from.height === to.height
    )
      return false;
    const cost =
      256 +
      (from.name.length + to.name.length + metadataCost) * 2 +
      patches.reduce((sum, patch) => sum + 128 + patch.bytes.length, 0);
    const id = ++this.nextId;
    this.past.push({ before: from, after: to, previousId: this.id, id, patches, cost });
    this.id = id;
    this.future = [];
    this.pastCost += cost;
    let trim = 0;
    while (this.pastCost > this.budget && trim < this.past.length - 1) {
      this.pastCost -= this.past[trim++].cost;
    }
    if (trim) this.past.splice(0, trim);
    return true;
  }

  undo(current: MapDoc) {
    const entry = this.past.at(-1);
    if (!entry) return;
    const next = replay(current, entry, 'before');
    this.past.pop();
    this.pastCost -= entry.cost;
    this.future.push(entry);
    this.id = entry.previousId;
    return next;
  }

  redo(current: MapDoc) {
    const entry = this.future.at(-1);
    if (!entry) return;
    const next = replay(current, entry, 'after');
    this.future.pop();
    this.past.push(entry);
    this.pastCost += entry.cost;
    this.id = entry.id;
    return next;
  }
}
