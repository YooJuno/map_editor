import { layerBytes, type Layer, type MapDoc, type Rect } from './map';

const tileSize = 256;
const maxPreviewTiles = 4096 / tileSize;
const overviewThreshold = 1024 * 1024;
const maskColors = { keepout: [213, 121, 114], speed: [114, 154, 201] } as const;

type Tile = {
  col: number;
  row: number;
  ctx: CanvasRenderingContext2D;
};
type Preview = Rect & { ctx: CanvasRenderingContext2D };
type LayerCache = {
  width: number;
  height: number;
  step: number;
  source: Uint8Array;
  tiles: Map<number, Tile>;
  preview?: Preview;
  dirty?: Rect;
};

export function joinRects(a: Rect | undefined, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function release(ctx: CanvasRenderingContext2D) {
  ctx.canvas.width = 0;
  ctx.canvas.height = 0;
}
function makeContext(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d');
}
function clearTiles(current: LayerCache) {
  for (const tile of current.tiles.values()) release(tile.ctx);
  current.tiles.clear();
}

export class RasterCache {
  private layers = new Map<Layer, LayerCache>();
  private staging?: ImageData;

  // Pointer events can mutate the same scratch buffer many times between frames.
  // Carry the existing tiles over to that buffer and upload their dirty regions once.
  patch(layer: Layer, before: Uint8Array | undefined, after: Uint8Array, bounds: Rect) {
    const current = this.layers.get(layer);
    if (current && current.source === before) {
      current.source = after;
      current.dirty = joinRects(current.dirty, bounds);
    }
  }

  drop(layer: Layer) {
    const current = this.layers.get(layer);
    if (!current) return;
    clearTiles(current);
    if (current.preview) release(current.preview.ctx);
    this.layers.delete(layer);
  }

  clear() {
    for (const layer of this.layers.keys()) this.drop(layer);
    this.staging = undefined;
  }

  draw(
    ctx: CanvasRenderingContext2D,
    doc: MapDoc,
    layer: Layer,
    view: Rect,
    scale: number,
    rotated = false,
  ) {
    const source = layerBytes(doc, layer),
      { width, height } = doc,
      left = Math.max(0, view.x),
      top = Math.max(0, view.y),
      right = Math.min(width, view.x + view.width),
      bottom = Math.min(height, view.y + view.height);
    if (!source || left >= right || top >= bottom) {
      this.drop(layer);
      return;
    }
    // At overview scale, choose a sampling step no larger than one screen pixel.
    // At normal zoom these tiles render the original cells.
    let step =
      width * height > overviewThreshold && scale <= 0.5
        ? 2 ** Math.floor(Math.log2(1 / scale))
        : 1;
    // Rotation uses one viewport image per layer to avoid anti-aliased seams.
    // Keep those canvases within the browser's common 4096px size limit.
    if (rotated) {
      const tilesAcross = (start: number, end: number) =>
        Math.ceil(end / (tileSize * step)) - Math.floor(start / (tileSize * step));
      while (Math.max(tilesAcross(left, right), tilesAcross(top, bottom)) > maxPreviewTiles)
        step *= 2;
    }
    let current = this.layers.get(layer);
    if (!current || current.width !== width || current.height !== height || current.step !== step) {
      this.drop(layer);
      current = { width, height, step, source, tiles: new Map() };
      this.layers.set(layer, current);
    } else if (current.source !== source) {
      current.source = source;
      current.dirty = { x: 0, y: 0, width, height };
    }

    const span = tileSize * step,
      columns = Math.ceil(width / span),
      firstCol = Math.floor(left / span),
      firstRow = Math.floor(top / span),
      endCol = Math.ceil(right / span),
      endRow = Math.ceil(bottom / span),
      { dirty, tiles } = current;
    if (rotated) {
      const x = firstCol * span,
        y = firstRow * span,
        w = Math.min(width, endCol * span) - x,
        h = Math.min(height, endRow * span) - y;
      if (this.drawPreview(ctx, current, layer, { x, y, width: w, height: h })) {
        current.dirty = undefined;
        return;
      }
    }
    if (current.preview) {
      release(current.preview.ctx);
      current.preview = undefined;
    }

    // A one-tile margin keeps back-and-forth panning cheap. Dirty tiles outside
    // the viewport are rebuilt only if they come back into view.
    for (const [id, tile] of tiles) {
      const { col, row } = tile;
      const nearby =
        col >= firstCol - 1 && col <= endCol && row >= firstRow - 1 && row <= endRow;
      const visible = col >= firstCol && col < endCol && row >= firstRow && row < endRow;
      const invalid =
        dirty &&
        dirty.x < (col + 1) * span &&
        dirty.x + dirty.width > col * span &&
        dirty.y < (row + 1) * span &&
        dirty.y + dirty.height > row * span;
      if (!nearby || (!visible && invalid)) {
        release(tile.ctx);
        tiles.delete(id);
      }
    }
    for (let row = firstRow; row < endRow; row++) {
      for (let col = firstCol; col < endCol; col++) {
        const id = row * columns + col,
          x = col * span,
          y = row * span,
          w = Math.min(width - x, span),
          h = Math.min(height - y, span);
        let tile = tiles.get(id);
        if (!tile) {
          const tileContext = makeContext(Math.ceil(w / step), Math.ceil(h / step));
          if (!tileContext) continue;
          tile = { col, row, ctx: tileContext };
          tiles.set(id, tile);
          this.upload(tile.ctx, current, layer, x, y, { x, y, width: w, height: h });
        } else if (dirty) this.upload(tile.ctx, current, layer, x, y, dirty);
        ctx.drawImage(tile.ctx.canvas, 0, 0, w / step, h / step, x, y, w, h);
      }
    }
    current.dirty = undefined;
  }

  private drawPreview(
    ctx: CanvasRenderingContext2D,
    current: LayerCache,
    layer: Layer,
    region: Rect,
  ) {
    let preview = current.preview;
    const { x, y, width, height } = region,
      w = width / current.step,
      h = height / current.step;
    if (
      !preview ||
      preview.x !== x ||
      preview.y !== y ||
      preview.width !== width ||
      preview.height !== height
    ) {
      const previewContext = makeContext(Math.ceil(w), Math.ceil(h));
      if (!previewContext) return false;
      clearTiles(current);
      if (preview) release(preview.ctx);
      current.preview = preview = { ...region, ctx: previewContext };
      this.upload(preview.ctx, current, layer, x, y, region);
    } else if (current.dirty) this.upload(preview.ctx, current, layer, x, y, current.dirty);
    ctx.drawImage(preview.ctx.canvas, 0, 0, w, h, x, y, width, height);
    return true;
  }

  private upload(
    ctx: CanvasRenderingContext2D,
    current: LayerCache,
    layer: Layer,
    x: number,
    y: number,
    dirty: Rect,
  ) {
    const { step, width, height, source } = current,
      left = Math.max(0, Math.floor((dirty.x - x) / step)),
      top = Math.max(0, Math.floor((dirty.y - y) / step)),
      right = Math.min(ctx.canvas.width, Math.ceil((dirty.x + dirty.width - x) / step)),
      bottom = Math.min(ctx.canvas.height, Math.ceil((dirty.y + dirty.height - y) / step));
    if (left >= right || top >= bottom) return;
    const image = (this.staging ??= new ImageData(tileSize, tileSize)),
      data = image.data,
      color = layer === 'map' ? undefined : maskColors[layer],
      center = Math.floor(step / 2);
    for (let topChunk = top; topChunk < bottom; topChunk += tileSize) {
      const endRow = Math.min(bottom, topChunk + tileSize);
      for (let leftChunk = left; leftChunk < right; leftChunk += tileSize) {
        const endCol = Math.min(right, leftChunk + tileSize);
        for (let row = topChunk; row < endRow; row++) {
          const sourceRow = Math.min(height - 1, y + row * step + center) * width;
          let dest = (row - topChunk) * tileSize * 4;
          for (let col = leftChunk; col < endCol; col++) {
            const value = source[sourceRow + Math.min(width - 1, x + col * step + center)];
            data[dest++] = color ? color[0] : value;
            data[dest++] = color ? color[1] : value;
            data[dest++] = color ? color[2] : value;
            data[dest++] = color ? (value === 0 ? 0 : value === 255 ? 65 : 210) : 255;
          }
        }
        ctx.putImageData(image, leftChunk, topChunk, 0, 0, endCol - leftChunk, endRow - topChunk);
      }
    }
  }
}
