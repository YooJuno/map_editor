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
function setup(disabled = false, readOnly = false) {
  const onMapInfo = vi.fn(),
    onChange = vi.fn(),
    onUndo = vi.fn(),
    onDraft = vi.fn(),
    ref = createRef<EditorHandle>();
  const props = {
    ref,
    doc: make(),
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
  const setReadOnly = (next: boolean) => result.rerender(<Editor {...props} readOnly={next} />);
  return { ...result, onChange, onMapInfo, onUndo, onDraft, ref, setReadOnly };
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
