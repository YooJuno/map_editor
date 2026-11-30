// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef, useImperativeHandle, createRef } from 'react';
import { Editor, type EditorHandle } from '../src/Editor';
import { defaults, type MapDoc, type Point } from '../src/map';
import { translator } from '../src/i18n';
vi.mock('../src/MapCanvas', () => ({
  MapCanvas: forwardRef(function FakeCanvas(
    props: {
      onPoints: (n: number) => void;
      onShape: (p: Point[]) => void;
      onClick: (p: Point) => void;
      onRect: (r: unknown) => void;
      onZoom: (zoom: number) => void;
      tool: string;
      disabled: boolean;
    },
    ref,
  ) {
    useImperativeHandle(ref, () => ({
      cancel: () => props.onPoints(0),
      fit: () => props.onZoom(0.5),
      actual: () => props.onZoom(1),
      zoom: (factor: number) => props.onZoom(factor),
      finish: () =>
        props.onShape([
          { x: 0, y: 0 },
          { x: 2, y: 0 },
          { x: 2, y: 2 },
          { x: 0, y: 2 },
        ]),
    }));
    return (
      <div data-testid="canvas" data-tool={props.tool} data-disabled={props.disabled}>
        <button onClick={() => props.onPoints(4)}>place four points</button>
        <button onClick={() => props.onClick({ x: 1, y: 1 })}>pick region</button>
        <button onClick={() => props.onRect({ x: 0, y: 0, width: 2, height: 2 })}>crop box</button>
      </div>
    );
  }),
}));
vi.mock('../src/jobs', () => ({
  job: vi.fn(async (task: { doc: MapDoc }) => task.doc),
}));
const t = translator('ko');
const make = (): MapDoc => ({
  name: 'Office',
  width: 4,
  height: 3,
  pixels: new Uint8Array(12).fill(205),
  meta: defaults(),
});
function setup(disabled = false, readOnly = false, doc = make()) {
  const onMapInfo = vi.fn(),
    onChange = vi.fn(),
    onUndo = vi.fn(),
    onDraft = vi.fn(),
    ref = createRef<EditorHandle>();
  const props = {
    ref,
    doc,
    t,
    disabled,
    onMapInfo,
    undoCount: 0,
    redoCount: 0,
    onUndo,
    onRedo: vi.fn(),
    onChange,
    onDraft,
    run: async (task: () => Promise<void>) => task(),
  };
  const result = render(<Editor {...props} readOnly={readOnly} />);
  const setReadOnly = (next: boolean) => {
    readOnly = next;
    result.rerender(<Editor {...props} readOnly={readOnly} />);
  };
  const setDoc = (next: MapDoc) => {
    props.doc = next;
    result.rerender(<Editor {...props} readOnly={readOnly} />);
  };
  return { ...result, onChange, onMapInfo, onUndo, onDraft, ref, setReadOnly, setDoc };
}
beforeEach(cleanup);
describe('editor controls', () => {
  it('opens map info from the properties panel', () => {
    const { onMapInfo, onChange } = setup();
    fireEvent.click(screen.getByRole('button', { name: t('mapInfo'), exact: true }));
    expect(onMapInfo).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
  it('does not create or dirty a mask by opening its tab', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('button', { name: '진입 금지', exact: true }));
    expect(onChange).not.toHaveBeenCalled();
  });
  it('places the eyedropper next to the swatches', () => {
    setup();
    const picker = screen.getByRole('button', { name: '스포이드 (I)' });
    expect(picker.parentElement?.querySelector('.swatches')).not.toBeNull();
  });
  it('exposes rotation as both a slider and direct input', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '회전', exact: true }));
    expect(screen.getByRole('slider', { name: '각도' })).toBeTruthy();
    expect(screen.getByRole('spinbutton', { name: '°' })).toBeTruthy();
  });
  it('offers contextual geometry settings and actions with the desktop panel closed', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: t('properties') }));
    fireEvent.click(screen.getByRole('button', { name: t('crop'), exact: true }));
    const settings = screen.getByRole('button', { name: `${t('crop')} · ${t('properties')}` });
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByText('crop box'));
    expect(screen.getByRole('button', { name: t('apply') })).toBeTruthy();
    fireEvent.click(settings);
    expect(screen.getByRole('spinbutton', { name: 'W (px)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }));
    expect(screen.queryByRole('button', { name: t('apply') })).toBeNull();
  });
  it('finishes a four-point polygon with an explicit button', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '다각형' }));
    fireEvent.click(screen.getByText('place four points'));
    expect((screen.getByRole('button', { name: '완료' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
  it('disables all editing inputs during an asynchronous operation', () => {
    setup(true);
    for (const input of screen.getAllByRole('spinbutton'))
      expect((input.closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: '지도',
          exact: true,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
  it('enables navigation and layer inspection in view-only mode without editable controls', () => {
    const { onChange, onMapInfo, onUndo } = setup(false, true);
    const canvas = screen.getByTestId('canvas');
    expect(canvas.getAttribute('data-tool')).toBe('hand');
    expect(canvas.getAttribute('data-disabled')).toBe('true');
    expect(screen.queryByRole('button', { name: t('pen') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('rotate') })).toBeNull();
    fireEvent.keyDown(canvas, { key: 'f' });
    expect(screen.getByRole('button', { name: '50%' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t('zoomIn') }));
    expect(screen.getByRole('button', { name: '125%' })).toBeTruthy();
    fireEvent.keyDown(canvas, { key: '0' });
    expect(screen.getByRole('button', { name: '100%' })).toBeTruthy();
    fireEvent.keyDown(canvas, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: t('speed') }));
    fireEvent.click(screen.getByRole('checkbox', { name: t('masked') }));
    fireEvent.change(screen.getByRole('slider', { name: t('opacity') }), { target: { value: 40 } });
    expect(screen.queryByRole('slider', { name: t('speedValue') })).toBeNull();
    fireEvent.click(screen.getByText('YAML', { selector: 'summary' }));
    expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: 'free_thresh' }).readOnly).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: t('mapInfo') }));
    expect(onMapInfo).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
  it('keeps the pending numeric draft exportable after entering view-only mode', async () => {
    const { onDraft, onChange, ref, setReadOnly } = setup();
    const x = () => screen.getByRole<HTMLInputElement>('spinbutton', { name: 'X (m)' });
    fireEvent.change(x(), { target: { value: '-12.5' } });
    fireEvent.blur(x());
    expect(onDraft).toHaveBeenLastCalledWith(true);
    setReadOnly(true);
    fireEvent.click(screen.getByRole('button', { name: t('keepout') }));
    expect(x().readOnly).toBe(true);
    expect(x().value).toBe('0');
    expect((await ref.current!.prepare()).meta.origin[0]).toBe(-12.5);
    expect(onChange).not.toHaveBeenCalled();
    setReadOnly(false);
    expect(x().value).toBe('-12.5');
  });
  it('applies numeric origin changes to the saved metadata', async () => {
    const { ref, onChange } = setup();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'X (m)' }), {
      target: { value: '-12.5' },
    });
    fireEvent.blur(screen.getByRole('spinbutton', { name: 'X (m)' }));
    const doc = await ref.current!.prepare();
    expect(doc.meta.origin[0]).toBe(-12.5);
    expect(onChange).toHaveBeenCalled();
  });
  it('shows the selected language without changing map content', () => {
    const d = make(),
      change = vi.fn();
    const { rerender } = render(
      <Editor
        doc={d}
        t={t}
        disabled={false}
        undoCount={0}
        redoCount={0}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onChange={change}
        onDraft={vi.fn()}
        run={async (f) => f()}
      />,
    );
    rerender(
      <Editor
        doc={d}
        t={translator('ja')}
        disabled={false}
        undoCount={0}
        redoCount={0}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onChange={change}
        onDraft={vi.fn()}
        run={async (f) => f()}
      />,
    );
    expect(screen.getByRole('button', { name: '進入禁止' })).toBeTruthy();
    expect(change).not.toHaveBeenCalled();
  });
  it('prevents saving a polygon that has not been finished', async () => {
    const { ref } = setup();
    fireEvent.click(screen.getByText('place four points'));
    await waitFor(() => expect(screen.getByRole('button', { name: '완료' })).toBeTruthy());
    await expect(ref.current!.prepare()).rejects.toThrow('점을 찍고');
  });
});

it('switches tutorial tools, cancels unfinished geometry, and opens YAML settings without modifying pixels', async () => {
  const { ref, onChange } = setup();
  fireEvent.click(screen.getByRole('button', { name: '다각형' }));
  fireEvent.click(screen.getByText('place four points'));
  act(() => ref.current!.guide({ layer: 'speed', tool: 'rect' }));
  expect(screen.queryByRole('button', { name: '완료' })).toBeNull();
  expect(screen.getByRole('slider', { name: t('speedValue') })).toBeTruthy();
  act(() => ref.current!.guide({ layer: 'map', tool: 'pen', yaml: true }));
  expect(document.querySelector<HTMLDetailsElement>('[data-tour="yaml"]')!.open).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

afterEach(() => vi.unstubAllGlobals());
it('starts compact with an unobstructed canvas and exposes brush settings in a popover', () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  setup();
  expect(screen.queryByRole('complementary', { name: t('properties') })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '굵기' }));
  fireEvent.change(screen.getByRole('slider', { name: '굵기' }), { target: { value: '32' } });
  expect((screen.getByRole('spinbutton', { name: '굵기' }) as HTMLInputElement).value).toBe('32');
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('slider', { name: '굵기' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: t('properties') }));
  expect(screen.getByRole('complementary', { name: t('properties') })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  expect(screen.queryByRole('complementary', { name: t('properties') })).toBeNull();
});
it('offers Apply and Cancel for a touch crop without requiring the properties sheet', () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  setup();
  fireEvent.click(screen.getByRole('button', { name: '자르기', exact: true }));
  fireEvent.click(screen.getByText('crop box'));
  expect(screen.getByRole('button', { name: '적용' })).toBeTruthy();
  expect(screen.queryByRole('complementary', { name: t('properties') })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(screen.queryByRole('button', { name: '적용' })).toBeNull();
});

describe('custom areas', () => {
  it('adds multiple vector areas without painting pixels, renames and deletes individually', () => {
    const doc = make();
    const { onChange, setDoc } = setup(false, false, doc);
    const commit = () => setDoc(onChange.mock.lastCall![0]);
    const button = (name: string) => screen.getByRole('button', { name, exact: true });
    fireEvent.click(button(t('zones')));
    expect(onChange).not.toHaveBeenCalled();

    for (let count = 1; count <= 2; count++) {
      fireEvent.click(button(t('zoneAdd')));
      fireEvent.click(screen.getByText('place four points'));
      fireEvent.click(button(t('finish')));
      const changed = onChange.mock.lastCall![0];
      expect(changed.pixels).toBe(doc.pixels);
      expect(changed.keepout).toBeUndefined();
      expect(changed.speed).toBeUndefined();
      expect(changed.meta.map_editor_zones.zones).toHaveLength(count);
      commit();
    }

    fireEvent.click(button('영역 1'));
    fireEvent.click(button(t('rename')));
    const field = screen.getByRole('textbox', { name: t('zoneName') });
    fireEvent.change(field, { target: { value: '충전 구역' } });
    fireEvent.blur(field, { relatedTarget: button(t('fit')) });
    commit();
    expect(button('충전 구역').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(button('영역 2'));
    fireEvent.click(button(t('zoneDelete')));
    commit();
    expect(button('충전 구역')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '영역 2' })).toBeNull();
    expect(onChange.mock.lastCall![0].meta.map_editor_zones.zones).toHaveLength(1);
  });

  it('includes a valid in-focus rename when an editor save is prepared', async () => {
    const doc = make();
    doc.meta.map_editor_zones = {
      version: 1,
      zones: [{ id: 'area', name: 'Old name', points: [[0, 0], [2, 1], [0, 2]] }],
    };
    const { onChange, ref, onDraft } = setup(false, false, doc);
    for (const name of [t('zones'), 'Old name', t('rename')])
      fireEvent.click(screen.getByRole('button', { name, exact: true }));
    const input = screen.getByRole('textbox', { name: t('zoneName') });
    fireEvent.change(input, { target: { value: '  새 이름  ' } });
    expect(onChange).not.toHaveBeenCalled();
    expect(onDraft).toHaveBeenLastCalledWith(true);
    let saved: MapDoc | undefined;
    await act(async () => { saved = await ref.current!.prepare(); });
    expect(saved?.meta.map_editor_zones?.zones[0].name).toBe('새 이름');
    expect(onChange).toHaveBeenCalledWith(saved);
  });

  it('deletes by keyboard only while selecting on the canvas or area list', () => {
    const doc = make();
    doc.meta.map_editor_zones = {
      version: 1,
      zones: [{ id: 'area', name: '충전 구역', points: [[0, 0], [2, 1], [0, 2]] }],
    };
    const { onChange } = setup(false, false, doc);
    const button = (name: string) => screen.getByRole('button', { name, exact: true });
    fireEvent.click(button(t('zones')));
    fireEvent.click(button('충전 구역'));
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.click(button(t('zoneAdd')));
    fireEvent.keyDown(button('충전 구역'), { key: 'Backspace' });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(button(t('select')));
    fireEvent.keyDown(button('충전 구역'), { key: 'Delete' });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall![0].meta.map_editor_zones).toBeUndefined();
  });

  it('lets a read-only user inspect the area list without editing', () => {
    const doc = make();
    doc.meta.map_editor_zones = {
      version: 1,
      zones: [{ id: 'area', name: '충전 구역', points: [[0, 0], [2, 1], [0, 2]] }],
    };
    const { onChange } = setup(false, true, doc);
    for (const name of [t('zones'), '충전 구역'])
      fireEvent.click(screen.getByRole('button', { name, exact: true }));
    expect(screen.getByRole('complementary', { name: t('zoneList') })).toBeTruthy();
    for (const name of [t('zoneAdd'), t('rename'), t('zoneDelete')])
      expect(screen.queryByRole('button', { name, exact: true })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('closes the area list while placing polygon vertices on touch layouts', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    setup();
    for (const name of [t('zones'), t('zoneList'), t('zoneAdd')])
      fireEvent.click(screen.getByRole('button', { name, exact: true }));
    expect(screen.getByTestId('canvas').getAttribute('data-tool')).toBe('polygon');
    expect(screen.queryByRole('complementary', { name: t('zoneList') })).toBeNull();
  });
});
