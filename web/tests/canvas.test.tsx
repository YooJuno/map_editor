// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef, type ComponentProps } from 'react';
import { MapCanvas, type CanvasHandle } from '../src/MapCanvas';
import { defaults, layerBytes, polygon, type Layer, type MapDoc } from '../src/map';
let frames: Map<number, FrameRequestCallback>,
  arcs: ReturnType<typeof vi.fn>,
  draws: ReturnType<typeof vi.fn>,
  fills: ReturnType<typeof vi.fn>,
  translations: ReturnType<typeof vi.fn>,
  uploads: ReturnType<typeof vi.fn>,
  resizeCanvas: (width: number, height: number) => void;
beforeEach(() => {
  frames = new Map();
  let next = 0;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++next, fn);
    return next;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? 'mouse';
      }
    },
  );
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal(
    'ImageData',
    class {
      data: Uint8ClampedArray;
      constructor(
        public width: number,
        public height: number,
      ) {
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    },
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        resizeCanvas = (width, height) =>
          this.callback(
            [{ target, contentRect: { width, height } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        resizeCanvas(800, 600);
      }
      disconnect() {}
    },
  );
  arcs = vi.fn();
  draws = vi.fn();
  fills = vi.fn();
  translations = vi.fn();
  uploads = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    const methods = {
      canvas: this,
      arc: arcs,
      drawImage: draws,
      fillRect(this: CanvasRenderingContext2D) {
        fills(this.fillStyle);
      },
      translate: translations,
      putImageData(
        image: ImageData,
        x: number,
        y: number,
        left: number,
        top: number,
        width: number,
        height: number,
      ) {
        uploads(image, { x, y, left, top, width, height }, [...image.data.subarray(0, 4)]);
      },
    };
    return new Proxy(methods, {
      get: (target, key) => (key in target ? target[key as keyof typeof target] : () => {}),
    }) as unknown as CanvasRenderingContext2D;
  });
  Object.assign(HTMLCanvasElement.prototype, {
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function flush() {
  act(() => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const fn of callbacks) fn(0);
  });
}
function setup(layer: Layer = 'map', width = 64, height = 48) {
  const doc: MapDoc = {
    name: 'Office',
    width,
    height,
    pixels: new Uint8Array(width * height).fill(255),
    meta: defaults(),
  };
  const props: ComponentProps<typeof MapCanvas> = {
    doc,
    tool: 'line',
    layer,
    size: 3,
    value: layer === 'map' ? 0 : layer === 'keepout' ? 100 : 30,
    opacity: 0.65,
    visible: true,
    maskVisibility: { keepout: true, speed: true },
    maskOpacity: { keepout: 0.65, speed: 0.65 },
    angle: 0,
    rect: null,
    selection: null,
    disabled: false,
    onStroke: vi.fn(),
    onShape: vi.fn(),
    onClick: vi.fn(),
    onPick: vi.fn(),
    onOrigin: vi.fn(),
    onAngle: vi.fn(),
    onRect: vi.fn(),
    onPoints: vi.fn(),
    onZoom: vi.fn(),
    onPosition: vi.fn(),
  };
  const ref = createRef<CanvasHandle>(),
    result = render(<MapCanvas {...props} ref={ref} />),
    canvas = screen.getByLabelText('Map editing canvas');
  const pointer = (
    type: 'pointerDown' | 'pointerMove' | 'pointerUp',
    x: number,
    y: number,
    button = 0,
  ) => fireEvent[type](canvas, { clientX: x, clientY: y, button });
  const click = (x: number, y: number) => {
    pointer('pointerDown', x, y);
    pointer('pointerUp', x, y);
  };
  // Fit is capped at 8x: image origin is (144,108).
  const pixel = (x: number, y: number) => click(144 + x * 8, 108 + y * 8);
  return { ...result, props, doc, ref, canvas, pointer, click, pixel };
}

describe('custom area input', () => {
  it('ignores canvas-margin clicks and finishes a polygon on the map', () => {
    const { props, ref, pixel, rerender } = setup();
    rerender(<MapCanvas {...props} tool="polygon" drawingZones ref={ref} />);
    pixel(-4, 5);
    pixel(7, 5);
    pixel(20, 5);
    pixel(20, 20);
    act(() => ref.current?.finish());
    expect(props.onShape).toHaveBeenCalledWith([
      { x: 7, y: 5 },
      { x: 20, y: 5 },
      { x: 20, y: 20 },
    ]);
    expect(props.onStroke).not.toHaveBeenCalled();
  });
});

describe('raster rendering', () => {
  it('renders a large overview with one small staging buffer and reuses visible tiles when panning', () => {
    const { props, pointer, rerender, ref } = setup('map', 8192, 1024);
    rerender(<MapCanvas {...props} tool="hand" ref={ref} />);
    flush();
    expect(uploads.mock.calls.length).toBeGreaterThan(1);
    expect(new Set(uploads.mock.calls.map(([image]) => image)).size).toBe(1);
    expect(uploads.mock.calls[0][0].data.byteLength).toBeLessThanOrEqual(256 * 1024);
    const sampledPixels = uploads.mock.calls.reduce((sum, [, r]) => sum + r.width * r.height, 0);
    expect(sampledPixels).toBeLessThan((props.doc.width * props.doc.height) / 8);

    act(() => ref.current!.actual());
    flush();
    expect(draws.mock.calls.at(-1)![0].width).toBeLessThanOrEqual(256);
    uploads.mockClear();
    pointer('pointerDown', 400, 300);
    pointer('pointerMove', 405, 300);
    pointer('pointerUp', 405, 300);
    flush();
    expect(uploads).not.toHaveBeenCalled();
  });

  it('batches pen damage into one upload and paints the last point before committing', () => {
    const { props, pointer, rerender } = setup();
    rerender(<MapCanvas {...props} tool="pen" size={1} />);
    flush();
    uploads.mockClear();
    pointer('pointerDown', 188, 168);
    pointer('pointerMove', 220, 168);
    pointer('pointerMove', 252, 168);
    expect(uploads).not.toHaveBeenCalled();
    flush();
    expect(uploads).toHaveBeenCalledOnce();
    expect(uploads.mock.calls[0][1]).toMatchObject({ x: 5, y: 7, width: 9, height: 1 });
    expect(uploads.mock.calls[0][2]).toEqual([0, 0, 0, 255]);

    uploads.mockClear();
    pointer('pointerUp', 276, 168);
    const next = vi.mocked(props.onStroke).mock.calls[0][0];
    expect(next.pixels[7 * props.doc.width + 16]).toBe(0);
    rerender(<MapCanvas {...props} doc={next} tool="pen" size={1} />);
    flush();
    expect(uploads).toHaveBeenCalledOnce();
    expect(uploads.mock.calls[0][1]).toMatchObject({ x: 13, y: 7, width: 4, height: 1 });

    uploads.mockClear();
    rerender(<MapCanvas {...props} tool="pen" size={1} />);
    flush();
    expect(uploads).toHaveBeenCalledOnce();
    expect(uploads.mock.calls[0][2]).toEqual([255, 255, 255, 255]);
  });

  it('removes an uncommitted mask preview after cancellation', () => {
    const { props, pointer, ref, rerender } = setup('keepout');
    rerender(<MapCanvas {...props} tool="pen" ref={ref} />);
    flush();
    draws.mockClear();
    pointer('pointerDown', 188, 168);
    flush();
    expect(draws).toHaveBeenCalledTimes(2);
    act(() => ref.current!.cancel());
    draws.mockClear();
    flush();
    expect(draws).toHaveBeenCalledOnce();
    expect(props.onStroke).not.toHaveBeenCalled();
  });

  it('preserves the centered map point and scale when the canvas resizes', () => {
    setup();
    flush();
    expect(translations.mock.calls[0]).toEqual([144, 108]);
    translations.mockClear();
    act(() => resizeCanvas(600, 700));
    flush();
    expect(translations.mock.calls[0]).toEqual([44, 158]);
  });

  it('renders rotation from one cached viewport image and releases it after rotation', () => {
    const { props, rerender, ref } = setup('map', 8192, 1024);
    act(() => ref.current!.actual());
    rerender(<MapCanvas {...props} ref={ref} tool="rotate" angle={17.2} />);
    flush();
    expect(draws).toHaveBeenCalledOnce();
    const preview = draws.mock.calls[0][0] as HTMLCanvasElement;
    expect(preview.width).toBeGreaterThan(256);
    expect(preview.width).toBeLessThanOrEqual(4096);

    uploads.mockClear();
    rerender(<MapCanvas {...props} ref={ref} tool="rotate" angle={17.21} />);
    flush();
    expect(uploads).not.toHaveBeenCalled();
    expect(draws.mock.calls.at(-1)![0]).toBe(preview);

    rerender(<MapCanvas {...props} ref={ref} tool="hand" />);
    flush();
    expect(preview.width).toBe(0);
    expect(preview.height).toBe(0);
  });

  it('skips unchanged parent renders but redraws when the theme changes', async () => {
    const { props, rerender, ref } = setup();
    flush();
    fills.mockClear();
    rerender(<MapCanvas {...props} ref={ref} onPosition={vi.fn()} />);
    flush();
    expect(fills).not.toHaveBeenCalled();
    const root = document.documentElement;
    try {
      await act(async () => {
        root.dataset.theme = 'light';
      });
      flush();
      expect(fills).toHaveBeenCalledOnce();
      expect(fills).toHaveBeenCalledWith('#e5e7ea');
    } finally {
      delete root.dataset.theme;
    }
  });
});

describe('two-click line drawing', () => {
  it.each<Layer>(['map', 'keepout', 'speed'])('commits only after B on the %s layer', (layer) => {
    const { props, doc, pixel, pointer } = setup(layer);
    pixel(5.5, 7.5);
    pointer('pointerMove', 350, 300);
    flush();
    expect(props.onStroke).not.toHaveBeenCalled();
    expect(doc.pixels.every((v) => v === 255)).toBe(true);
    expect(arcs.mock.calls.some(([x, y]) => x === 5.5 && y === 7.5)).toBe(true);
    pixel(30.5, 25.5);
    expect(props.onStroke).toHaveBeenCalledTimes(1);
    const next = vi.mocked(props.onStroke).mock.calls[0][0],
      bytes = layerBytes(next, layer)!;
    expect(bytes[7 * 64 + 5]).toBe(props.value);
    expect(bytes[25 * 64 + 30]).toBe(props.value);
    expect(bytes[0]).toBe(layer === 'map' ? 255 : 0);
    if (layer !== 'map') expect(next.pixels).toEqual(doc.pixels);
    pixel(40.5, 30.5);
    expect(props.onStroke).toHaveBeenCalledTimes(1);
  });
  it('keeps A through a drag release, then uses the next click as B', () => {
    const { pointer, pixel, props } = setup();
    pointer('pointerDown', 188, 168);
    pointer('pointerMove', 460, 340);
    pointer('pointerUp', 460, 340);
    expect(props.onStroke).not.toHaveBeenCalled();
    pixel(30.5, 25.5);
    const next = vi.mocked(props.onStroke).mock.calls[0][0];
    expect(next.pixels[7 * 64 + 5]).toBe(0);
    expect(next.pixels[25 * 64 + 30]).toBe(0);
  });
  it('preserves A while zooming and panning with Space', () => {
    const { pixel, canvas, pointer, click, props } = setup();
    pixel(5.5, 7.5);
    fireEvent.wheel(canvas, { clientX: 400, clientY: 300, deltaY: -Math.log(2) / 0.0015 });
    fireEvent.keyDown(canvas, { key: ' ' });
    pointer('pointerDown', 400, 300);
    pointer('pointerMove', 420, 310);
    pointer('pointerUp', 420, 310);
    fireEvent.keyUp(window, { key: ' ' });
    expect(props.onStroke).not.toHaveBeenCalled();
    click(-92 + 30.5 * 16, -74 + 25.5 * 16);
    const next = vi.mocked(props.onStroke).mock.calls[0][0];
    expect(next.pixels[7 * 64 + 5]).toBe(0);
    expect(next.pixels[25 * 64 + 30]).toBe(0);
  });
  it.each(['Escape', 'Backspace', 'Undo', 'Right click'])(
    'cancels A with %s without committing a line',
    (method) => {
      const { pixel, canvas, props } = setup();
      pixel(5.5, 7.5);
      if (method === 'Right click') fireEvent.contextMenu(canvas);
      else
        fireEvent.keyDown(canvas, {
          key: method === 'Undo' ? 'z' : method,
          ctrlKey: method === 'Undo',
        });
      pixel(30.5, 25.5);
      expect(props.onStroke).not.toHaveBeenCalled();
      pixel(40.5, 30.5);
      expect(props.onStroke).toHaveBeenCalledTimes(1);
      const next = vi.mocked(props.onStroke).mock.calls[0][0];
      expect(next.pixels[7 * 64 + 5]).toBe(255);
    },
  );
  it('clips a line that starts and ends outside the image to the intersected row', () => {
    const { pixel, click, props } = setup();
    pixel(-5.5, 7.5);
    expect(props.onStroke).not.toHaveBeenCalled();
    click(740, 168);
    expect(props.onStroke).toHaveBeenCalledTimes(1);
    const [next, bounds] = vi.mocked(props.onStroke).mock.calls[0];
    expect(bounds).toEqual({ x: 0, y: 6, width: 64, height: 3 });
    expect(next.pixels.slice(7 * 64, 8 * 64)).toEqual(new Uint8Array(64));
    expect(next.pixels[0]).toBe(255);
  });
  it('leaves the mask absent when a line is entirely in the margin', () => {
    const { pixel, props, doc } = setup('keepout');
    pixel(-10, 4);
    pixel(-10, 39);
    expect(props.onStroke).not.toHaveBeenCalled();
    expect(doc.keepout).toBeUndefined();
  });
  it('cancels A when the tool, document, or editing permission changes', () => {
    const { pixel, props, rerender, ref } = setup();
    for (const patch of [
      { tool: 'hand' as const },
      { doc: { ...props.doc, pixels: props.doc.pixels.slice() } },
      { disabled: true },
    ]) {
      pixel(5.5, 7.5);
      rerender(<MapCanvas {...props} {...patch} ref={ref} />);
      rerender(<MapCanvas {...props} ref={ref} />);
      pixel(30.5, 25.5);
      expect(props.onStroke).not.toHaveBeenCalled();
      act(() => ref.current!.cancel());
    }
  });
});

describe('drawing across the map boundary', () => {
  it('records a pen stroke that starts in the margin and crosses onto the map', () => {
    const { props, pointer, rerender } = setup();
    rerender(<MapCanvas {...props} tool="pen" size={1} />);
    pointer('pointerDown', 100, 168);
    pointer('pointerMove', 120, 168);
    expect(props.onStroke).not.toHaveBeenCalled();
    pointer('pointerMove', 200, 168);
    pointer('pointerUp', 208, 168);
    const [next, bounds] = vi.mocked(props.onStroke).mock.calls[0];
    expect(bounds).toEqual({ x: 0, y: 7, width: 9, height: 1 });
    expect(next.pixels[7 * 64 + 8]).toBe(0);
    expect(next.pixels[6 * 64 + 8]).toBe(255);
  });

  it('fills only the intersection of the rectangle and mask', () => {
    const { props, doc, pointer, rerender } = setup('speed');
    rerender(<MapCanvas {...props} tool="rect" />);
    pointer('pointerDown', 100, 80);
    pointer('pointerMove', 159, 119);
    pointer('pointerUp', 159, 119);
    const [vertices] = vi.mocked(props.onShape).mock.calls[0];
    const mask = new Uint8Array(doc.width * doc.height);
    expect(polygon(mask, doc.width, doc.height, vertices, 30)).toEqual({
      x: 0,
      y: 0,
      width: 2,
      height: 2,
    });
    expect(mask.filter((value) => value === 30)).toHaveLength(4);
    pointer('pointerDown', 20, 20);
    pointer('pointerUp', 80, 90);
    expect(props.onShape).toHaveBeenCalledTimes(1);
  });
});

describe('touch editing and navigation', () => {
  function touch(
    canvas: HTMLElement,
    type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel',
    id: number,
    x: number,
    y: number,
  ) {
    fireEvent[type](canvas, {
      pointerType: 'touch',
      pointerId: id,
      clientX: x,
      clientY: y,
      button: 0,
    });
  }
  it.each(['pen', 'line', 'fill', 'polygon', 'origin', 'crop', 'rotate'] as const)(
    'pinches and pans without committing a %s action',
    (tool) => {
      const { props, canvas, rerender } = setup();
      rerender(<MapCanvas {...props} tool={tool} />);
      touch(canvas, 'pointerDown', 1, 300, 250);
      touch(canvas, 'pointerDown', 2, 500, 250);
      touch(canvas, 'pointerMove', 2, 600, 300);
      touch(canvas, 'pointerMove', 1, 250, 200);
      expect(vi.mocked(props.onZoom).mock.calls.at(-1)![0]).toBeGreaterThan(8);
      touch(canvas, 'pointerUp', 2, 600, 300);
      touch(canvas, 'pointerMove', 1, 280, 230);
      touch(canvas, 'pointerUp', 1, 280, 230);
      for (const fn of [
        props.onStroke,
        props.onShape,
        props.onClick,
        props.onPick,
        props.onOrigin,
        props.onAngle,
        props.onRect,
      ])
        expect(fn).not.toHaveBeenCalled();
    },
  );
  it('keeps A during pinch zoom and uses the next tap as B', () => {
    const { props, canvas } = setup();
    touch(canvas, 'pointerDown', 1, 188, 168);
    touch(canvas, 'pointerUp', 1, 188, 168);
    touch(canvas, 'pointerDown', 1, 300, 300);
    touch(canvas, 'pointerDown', 2, 500, 300);
    touch(canvas, 'pointerMove', 2, 700, 300);
    touch(canvas, 'pointerUp', 2, 700, 300);
    touch(canvas, 'pointerUp', 1, 300, 300);
    expect(props.onStroke).not.toHaveBeenCalled();
    // 2x zoom about the old centroid (400,300), now at (500,300): origin (-12,-84).
    touch(canvas, 'pointerDown', 3, -12 + 30.5 * 16, -84 + 25.5 * 16);
    touch(canvas, 'pointerUp', 3, -12 + 30.5 * 16, -84 + 25.5 * 16);
    const next = vi.mocked(props.onStroke).mock.calls[0][0];
    expect(next.pixels[7 * 64 + 5]).toBe(0);
    expect(next.pixels[25 * 64 + 30]).toBe(0);
  });
  it('pans with one finger between line endpoints instead of adding B on drag', () => {
    const { props, canvas } = setup();
    touch(canvas, 'pointerDown', 1, 188, 168);
    touch(canvas, 'pointerUp', 1, 188, 168);
    touch(canvas, 'pointerDown', 1, 350, 300);
    touch(canvas, 'pointerMove', 1, 390, 320);
    touch(canvas, 'pointerUp', 1, 390, 320);
    expect(props.onStroke).not.toHaveBeenCalled();
    touch(canvas, 'pointerDown', 1, 184 + 30.5 * 8, 128 + 25.5 * 8);
    touch(canvas, 'pointerUp', 1, 184 + 30.5 * 8, 128 + 25.5 * 8);
    expect(vi.mocked(props.onStroke).mock.calls[0][0].pixels[25 * 64 + 30]).toBe(0);
  });
  it('draws with one finger, but discards a preview when a second finger joins', () => {
    const { props, canvas, rerender } = setup();
    rerender(<MapCanvas {...props} tool="pen" />);
    touch(canvas, 'pointerDown', 1, 188, 168);
    touch(canvas, 'pointerMove', 1, 240, 200);
    touch(canvas, 'pointerDown', 2, 400, 300);
    touch(canvas, 'pointerUp', 2, 400, 300);
    touch(canvas, 'pointerUp', 1, 240, 200);
    expect(props.onStroke).not.toHaveBeenCalled();
    touch(canvas, 'pointerDown', 1, 188, 168);
    touch(canvas, 'pointerMove', 1, 240, 200);
    touch(canvas, 'pointerUp', 1, 260, 210);
    expect(props.onStroke).toHaveBeenCalledOnce();
    expect(vi.mocked(props.onStroke).mock.calls[0][0].pixels[7 * 64 + 5]).toBe(0);
  });
  it('cancels an interrupted touch without a fill or partial stroke', () => {
    const { props, canvas, rerender } = setup();
    rerender(<MapCanvas {...props} tool="pen" />);
    touch(canvas, 'pointerDown', 1, 188, 168);
    touch(canvas, 'pointerMove', 1, 240, 200);
    touch(canvas, 'pointerCancel', 1, 240, 200);
    touch(canvas, 'pointerUp', 1, 240, 200);
    expect(props.onStroke).not.toHaveBeenCalled();
  });
  it('allows touch navigation in read-only mode', () => {
    const { props, canvas, rerender } = setup();
    rerender(<MapCanvas {...props} tool="pen" disabled />);
    touch(canvas, 'pointerDown', 1, 300, 300);
    touch(canvas, 'pointerMove', 1, 340, 320);
    touch(canvas, 'pointerUp', 1, 340, 320);
    touch(canvas, 'pointerDown', 1, 300, 300);
    touch(canvas, 'pointerDown', 2, 500, 300);
    touch(canvas, 'pointerMove', 2, 600, 300);
    expect(vi.mocked(props.onZoom).mock.calls.at(-1)![0]).toBe(12);
    expect(props.onStroke).not.toHaveBeenCalled();
  });
});
