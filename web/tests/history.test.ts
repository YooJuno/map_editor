import { describe, expect, it } from 'vitest';
import { MapHistory } from '../src/history';
import { crop, defaults, type MapDoc } from '../src/map';

const makeMap = (width: number, height: number): MapDoc => ({
  name: 'Office',
  width,
  height,
  meta: defaults(),
  pixels: new Uint8Array(width * height).fill(205),
});

describe('map undo history', () => {
  it('keeps many small edits in a fraction of one large map and replays them in both directions', () => {
    const history = new MapHistory(true, 96 * 1024);
    const original = makeMap(2048, 600);
    let current = original;
    for (let x = 0; x < 120; x++) {
      const pixels = current.pixels.slice();
      pixels[x] = 0;
      const next = { ...current, pixels };
      history.record(current, next, { layer: 'map', bounds: { x, y: 0, width: 1, height: 1 } });
      current = next;
    }
    expect(history.undoCount).toBe(120);
    const edited = current;
    while (history.undoCount) current = history.undo(current)!;
    expect(current.pixels).toEqual(original.pixels);
    expect(history.dirty).toBe(false);
    current = history.redo(current)!;
    expect(history.dirty).toBe(true);
    while (history.redoCount) current = history.redo(current)!;
    expect(current.pixels).toEqual(edited.pixels);
  });

  it('undoes mask creation, metadata changes and a crop with both masks aligned', () => {
    const history = new MapHistory(true);
    const initial = { ...makeMap(72, 48), speed: new Uint8Array(72 * 48).fill(30) };
    const keepout = new Uint8Array(72 * 48).fill(100);
    const painted = { ...initial, keepout };
    const withInfo = {
      ...painted,
      name: 'Lab',
      info: { mapping: { point_cloud_dimension: '3d' } },
    };
    const cropped = crop(withInfo, { x: 14, y: 6, width: 48, height: 31 });
    history.record(initial, painted);
    history.record(painted, withInfo);
    history.record(withInfo, cropped);
    history.markSaved();
    const uncropped = history.undo(cropped)!;
    expect(uncropped).toEqual(withInfo);
    const noInfo = history.undo(uncropped)!;
    expect(noInfo.info).toBeUndefined();
    expect(noInfo.name).toBe('Office');
    const restored = history.undo(noInfo)!;
    expect(restored).toEqual(initial);
    expect(restored.keepout).toBeUndefined();
    expect(history.dirty).toBe(true);
    const redone = history.redo(history.redo(history.redo(restored)!)!)!;
    expect(redone).toEqual(cropped);
    expect(history.dirty).toBe(false);
  });

  it('undoes an area edit without touching raster layers', () => {
    const history = new MapHistory(true);
    const initial = makeMap(4, 4);
    const withArea: MapDoc = {
      ...initial,
      meta: {
        ...initial.meta,
        map_editor_zones: {
          version: 1,
          zones: [{ id: 'area', name: 'Dock', points: [[0, 0], [2, 1], [0, 2]] }],
        },
      },
    };
    expect(history.record(initial, withArea)).toBe(true);
    expect(history.dirty).toBe(true);
    const restored = history.undo(withArea)!;
    expect(restored.meta.map_editor_zones).toBeUndefined();
    expect(restored.pixels).toBe(initial.pixels);
    expect(history.redo(restored)).toEqual(withArea);
  });

  it('keeps the newest edit with a small budget and removes redo only for a real edit', () => {
    const history = new MapHistory(true, 480);
    const initial = makeMap(4, 4);
    const second = { ...initial, name: 'Second' };
    const third = { ...second, name: 'Third' };
    const fourth = { ...third, name: 'Fourth' };
    history.record(initial, second);
    history.record(second, third);
    expect(history.undoCount).toBe(1);
    const restored = history.undo(third)!;
    expect(restored.name).toBe('Second');
    expect(history.record(restored, { ...restored, pixels: restored.pixels.slice() })).toBe(false);
    expect(history.redoCount).toBe(1);
    history.record(restored, fourth);
    expect(history.redoCount).toBe(0);
    expect(history.undo(fourth)?.name).toBe('Second');
  });
});
