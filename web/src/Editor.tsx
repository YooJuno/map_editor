import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Pencil,
  Minus,
  Square,
  Pentagon,
  PaintBucket,
  MousePointer2,
  Hand,
  Pipette,
  Crop,
  RotateCcw,
  LocateFixed,
  Map,
  ShieldOff,
  Gauge,
  Undo2,
  Redo2,
  Maximize,
  Plus,
  Trash2,
  X,
  Check,
  SlidersHorizontal,
  ChevronRight,
  Eraser,
  Info,
} from 'lucide-react';
import { MapCanvas, type CanvasHandle, type Selection, type Tool } from './MapCanvas';
import { job } from './jobs';
import {
  layerBytes,
  setLayer,
  validateMeta,
  worldAt,
  type Layer,
  type MapDoc,
  type Meta,
  type Point,
  type Rect,
} from './map';
import type { Translate } from './i18n';
import type { TutorialSetup } from './tutorial';
import { useCompact } from './mobile';
import { Popover } from './Popover';
import type { PixelEdit } from './history';
import type { PaintResult } from './worker';
export function IconButton({
  title,
  active,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  title: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      className={`icon-button${active ? ' active' : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      {...rest}
    >
      {children}
    </button>
  );
}
function NumberField({
  value,
  onChange,
  label,
  step = 'any',
  min,
  readOnly = false,
}: {
  value: number;
  onChange: (v: number) => void;
  label: string;
  step?: string | number;
  min?: number;
  readOnly?: boolean;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(Number(value.toFixed(6)))), [value]);
  return (
    <label className="number-field">
      <span>{label}</span>
      <input
        aria-label={label}
        type="number"
        value={readOnly ? String(value) : text}
        readOnly={readOnly}
        step={step}
        min={min}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (readOnly) return;
          const next = Number(text);
          if (text !== '' && Number.isFinite(next) && (min === undefined || next >= min))
            onChange(next);
          else setText(String(value));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </label>
  );
}
export type EditorHandle = {
  prepare: () => Promise<MapDoc>;
  guide: (setup: TutorialSetup) => void;
};
type Props = {
  doc: MapDoc;
  t: Translate;
  disabled: boolean;
  readOnly?: boolean;
  undoCount: number;
  redoCount: number;
  onUndo: () => void;
  onRedo: () => void;
  onChange: (doc: MapDoc, edit?: PixelEdit) => void;
  onDraft: (dirty: boolean) => void;
  onMapInfo?: () => void;
  run: (task: () => Promise<void>) => Promise<void>;
};
const toolIcons = {
  pen: Pencil,
  line: Minus,
  rect: Square,
  polygon: Pentagon,
  fill: PaintBucket,
  select: MousePointer2,
  hand: Hand,
};
const geometryIcons = [
  ['rotate', RotateCcw],
  ['crop', Crop],
  ['origin', LocateFixed],
] as const;
const shortcuts: Record<string, Tool> = {
  b: 'pen',
  l: 'line',
  r: 'rect',
  p: 'polygon',
  g: 'fill',
  v: 'select',
  h: 'hand',
  i: 'picker',
  c: 'crop',
  t: 'rotate',
  o: 'origin',
};
const fineBrushMax = 32;
const maxBrushSize = 512;
export const Editor = forwardRef<EditorHandle, Props>(function Editor(
  {
    doc,
    t,
    disabled,
    readOnly = false,
    undoCount,
    redoCount,
    onUndo,
    onRedo,
    onChange,
    onDraft,
    onMapInfo,
    run,
  },
  ref,
) {
  const compact = useCompact();
  const propertiesId = useId();
  const [activeLayer, setActiveLayer] = useState<Layer>('map'),
    [viewedLayer, setViewedLayer] = useState<Layer | null>(null),
    [tool, setTool] = useState<Tool>('pen');
  const layer = readOnly ? viewedLayer ?? activeLayer : activeLayer;
  const editable = !disabled && !readOnly;
  const [size, setSize] = useState(3),
    [sizeDraft, setSizeDraft] = useState<string | null>(null),
    [color, setColor] = useState(255),
    [gray, setGray] = useState(205),
    [speed, setSpeed] = useState(30),
    [clear, setClear] = useState(false);
  const [opacities, setOpacities] = useState({ keepout: 0.65, speed: 0.65 }),
    [visibility, setVisibility] = useState({ keepout: true, speed: true }),
    [meta, setMeta] = useState<Meta>(doc.meta),
    [angle, setAngle] = useState(0),
    [rect, setRect] = useState<Rect | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null),
    [points, setPoints] = useState(0),
    [zoom, setZoom] = useState(1),
    [position, setPosition] = useState<Point | null>(null),
    [panel, setPanel] = useState(!compact),
    [linePending, setLinePending] = useState(false);
  useEffect(() => {
    setPanel(!compact);
  }, [compact]);
  const canvas = useRef<CanvasHandle>(null),
    yamlDetails = useRef<HTMLDetailsElement>(null),
    previousTool = useRef<Tool>('pen');
  const opacity = layer === 'map' ? 0.65 : opacities[layer],
    visible = layer === 'map' || visibility[layer];
  const geometryTool =
    !readOnly && (tool === 'crop' || tool === 'rotate' || tool === 'origin')
      ? tool
      : null,
    paintOptions = !geometryTool && tool !== 'hand' && tool !== 'select',
    value = layer === 'map' ? color : clear ? 0 : layer === 'keepout' ? 100 : speed;
  const metaChanged = useMemo(
    () => meta !== doc.meta && JSON.stringify(meta) !== JSON.stringify(doc.meta),
    [doc.meta, meta],
  );
  const draftDoc = useMemo(() => (metaChanged ? { ...doc, meta } : doc), [doc, meta, metaChanged]);
  const displayDoc = readOnly ? doc : draftDoc;
  const displayMeta = displayDoc.meta;
  const draft = metaChanged || angle !== 0 || rect !== null;
  useEffect(() => {
    canvas.current?.cancel();
    setMeta(doc.meta);
    setAngle(0);
    setRect(null);
    setSelection(null);
  }, [doc]);
  useEffect(() => {
    onDraft(draft);
  }, [draft, onDraft]);
  useEffect(() => {
    canvas.current?.cancel();
    setSelection(null);
  }, [tool, layer, visible, readOnly]);
  const activate = (next: Tool) => {
    if (next === 'picker') previousTool.current = tool;
    canvas.current?.cancel();
    setSelection(null);
    if (['crop', 'rotate', 'origin'].includes(next)) setActiveLayer('map');
    if (next !== tool) {
      setAngle(0);
      setRect(null);
      setMeta(doc.meta);
    }
    setTool(next);
  };
  const changeLayer = (next: Layer) => {
    if (readOnly) {
      setViewedLayer(next);
      return;
    }
    canvas.current?.cancel();
    setMeta(doc.meta);
    setAngle(0);
    setRect(null);
    setSelection(null);
    setActiveLayer(next);
    setTool('pen');
  };
  const prepare = async () => {
    if (points && !readOnly) throw Error(t('polygonHint'));
    validateMeta(meta);
    let next = draftDoc;
    if (tool === 'rotate' && angle)
      next = await job<MapDoc>({ action: 'rotate', doc: next, angle });
    if (tool === 'crop' && rect) next = await job<MapDoc>({ action: 'crop', doc: next, rect });
    if (next !== doc && !readOnly) {
      onChange(next);
      setMeta(next.meta);
      setAngle(0);
      setRect(null);
    }
    return next;
  };
  useImperativeHandle(ref, () => ({
    prepare,
    guide: (setup) => {
      canvas.current?.cancel();
      setSelection(null);
      setAngle(0);
      setRect(null);
      setMeta(doc.meta);
      setPanel(
        !compact ||
          !!setup.panel ||
          !!setup.yaml ||
          ['crop', 'rotate', 'origin'].includes(setup.tool),
      );
      setActiveLayer(setup.layer);
      setTool(setup.tool);
      previousTool.current = 'pen';
      setClear(setup.clear ?? false);
      if (setup.color !== undefined) setColor(setup.color);
      if (setup.layer !== 'map') {
        setVisibility((v) => ({ ...v, [setup.layer]: true }));
        setOpacities((v) => ({ ...v, [setup.layer]: 0.65 }));
      }
      if (yamlDetails.current) yamlDetails.current.open = !!setup.yaml;
    },
  }));
  const apply = () =>
    run(async () => {
      if (editable) await prepare();
    });
  const cancel = () => {
    canvas.current?.cancel();
    setMeta(doc.meta);
    setAngle(0);
    setRect(null);
    setSelection(null);
  };
  const removeRegion = () => {
    if (!selection || layer === 'map' || !editable) return;
    const source = layerBytes(doc, layer);
    if (!source) return;
    const next = { ...displayDoc },
      bytes = source.slice();
    const bounds = selection.bounds;
    for (let y = bounds.y; y < bounds.y + bounds.height; y++) {
      const start = y * doc.width + bounds.x;
      for (let i = start; i < start + bounds.width; i++) if (selection.mask[i]) bytes[i] = 0;
    }
    setLayer(next, layer, bytes);
    onChange(next, { layer, bounds });
    setSelection(null);
  };
  const paintInput = { width: doc.width, height: doc.height, bytes: layerBytes(doc, layer), value };
  const painted = (result: PaintResult) => {
    if (!result) return;
    const next = { ...displayDoc };
    setLayer(next, layer, result.bytes);
    onChange(next, { layer, bounds: result.bounds });
  };
  const shape = (vertices: Point[]) => {
    if (!editable || (layer !== 'map' && (!visible || opacity === 0))) return;
    if (!layerBytes(doc, layer) && value === 0) return;
    void run(async () =>
      painted(await job<PaintResult>({ ...paintInput, action: 'polygon', points: vertices })),
    );
  };
  const click = (point: Point) => {
    if (!editable || (layer !== 'map' && (!visible || opacity === 0))) return;
    const source = layerBytes(doc, layer),
      x = Math.floor(point.x),
      y = Math.floor(point.y);
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) {
      setSelection(null);
      return;
    }
    if (tool === 'select') {
      if (layer === 'map' || !source) return;
      void run(async () =>
        setSelection(
          await job<Selection | null>({
            action: 'select',
            ...paintInput,
            point,
          }),
        ),
      );
    } else if ((source?.[y * doc.width + x] || 0) !== value)
      void run(async () =>
        painted(await job<PaintResult>({ ...paintInput, action: 'fill', point })),
      );
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (
        disabled ||
        target?.closest('input, textarea, select, [contenteditable], [data-shortcuts="off"]') ||
        e.defaultPrevented
      )
        return;
      const key = e.key.toLowerCase();
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (key === 'f' || key === '0')) {
        e.preventDefault();
        if (key === 'f') canvas.current?.fit();
        else canvas.current?.actual();
        return;
      }
      if (readOnly) return;
      if (e.ctrlKey || e.metaKey) {
        if (key === 'z' && !points) {
          e.preventDefault();
          e.shiftKey ? onRedo() : onUndo();
        }
        return;
      }
      if (shortcuts[key] && !(key === 'v' && layer === 'map')) {
        e.preventDefault();
        activate(shortcuts[key]);
      } else if (key === '1') setColor(255);
      else if (key === '2') setColor(0);
      else if (key === '3') setColor(gray);
      else if (key === '[') setSize((v) => Math.max(1, v - 1));
      else if (key === ']') setSize((v) => Math.min(maxBrushSize, v + 1));
      else if ((key === 'delete' || key === 'backspace') && selection) {
        e.preventDefault();
        removeRegion();
      } else if (key === 'escape') cancel();
      else if (key === 'enter' && geometryTool && !target?.closest('button, summary, a')) {
        e.preventDefault();
        void apply();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  const widthInMetres = `${Number((size * meta.resolution).toPrecision(4))} m`;
  const brushWidth = `${size} px · ${widthInMetres}`;
  const previewWidth = size <= 12 ? size : 12 + Math.log2(size / 12) * 2;
  const brushControls = (
    <div className="brush-control">
      <span className="brush-preview" role="img" aria-label={brushWidth} title={brushWidth}>
        <svg viewBox="0 0 48 28" aria-hidden="true">
          <line
            x1="12"
            y1="14"
            x2="36"
            y2="14"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth={previewWidth}
          />
        </svg>
      </span>
      <input
        className="brush-slider"
        type="range"
        min={1}
        max={fineBrushMax}
        step={1}
        aria-label={t('size')}
        title={`${t('size')} · 1–${fineBrushMax} px`}
        value={Math.min(size, fineBrushMax)}
        onChange={(e) => setSize(Number(e.target.value))}
      />
      <input
        className="brush-input"
        type="number"
        min={1}
        max={maxBrushSize}
        step={1}
        aria-label={t('size')}
        title={brushWidth}
        value={sizeDraft ?? size}
        onChange={(e) => {
          const text = e.target.value,
            value = Number(text);
          setSizeDraft(text);
          if (Number.isInteger(value) && value >= 1 && value <= maxBrushSize) setSize(value);
        }}
        onBlur={() => setSizeDraft(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <span className="unit">px</span>
    </div>
  );
  const world = position ? worldAt(position, displayDoc) : null;
  const hint =
    tool === 'line'
      ? t(compact ? 'touchLineHint' : 'lineHint')
      : tool === 'polygon'
        ? t(compact ? 'touchPolygonHint' : 'polygonHint')
        : tool === 'crop'
          ? t('cropHint')
          : tool === 'rotate'
            ? t('rotateHint')
            : tool === 'origin'
              ? t('originHint')
              : tool === 'select'
                ? t(compact ? 'touchSelectHint' : 'selectHint')
                : '';
  return (
    <fieldset className={readOnly ? 'editor editor-view-only' : 'editor'} disabled={disabled}>
      <aside className="workspace-rail" aria-label="Workspace">
        {(
          [
            ['map', Map],
            ['keepout', ShieldOff],
            ['speed', Gauge],
          ] as const
        ).map(([key, Icon]) => (
          <button
            key={key}
            type="button"
            data-tour={`layer-${key}`}
            disabled={disabled}
            aria-label={t(key)}
            aria-pressed={layer === key && !geometryTool}
            className={layer === key && !geometryTool ? 'rail-item active' : 'rail-item'}
            onClick={() => changeLayer(key)}
          >
            <Icon size={21} />
            <span>{t(key)}</span>
          </button>
        ))}
        <div className="rail-divider" />
        {readOnly ? (
          <button
            className={panel ? 'rail-item viewer-properties active' : 'rail-item viewer-properties'}
            type="button"
            title={t('properties')}
            aria-label={t('properties')}
            aria-expanded={panel}
            aria-controls={panel ? propertiesId : undefined}
            onClick={() => setPanel(!panel)}
          >
            <SlidersHorizontal size={19} />
          </button>
        ) : (
          geometryIcons.map(([key, Icon]) => (
            <button
              key={key}
              type="button"
              data-tour={`layer-${key}`}
              disabled={disabled}
              aria-label={t(key)}
              aria-pressed={tool === key}
              className={tool === key ? 'rail-item active' : 'rail-item'}
              onClick={() => activate(key)}
            >
              <Icon size={20} />
              <span>{t(key)}</span>
            </button>
          ))
        )}
      </aside>
      {!readOnly && (
        <aside className="tool-rail" aria-label="Tools">
          <div className="drawing-tools">
            {Object.entries(toolIcons)
              .filter(([key]) => !(layer === 'map' && key === 'select'))
              .map(([key, Icon]) => (
                <IconButton
                  key={key}
                  data-tour={`tool-${key}`}
                  title={t(key as keyof typeof toolIcons)}
                  active={tool === key}
                  disabled={disabled}
                  onClick={() => activate(key as Tool)}
                >
                  <Icon size={19} />
                </IconButton>
              ))}
          </div>
          <div className="rail-divider" />
          <IconButton
            data-tour="undo"
            title={`${t('undo')} · ${undoCount}`}
            aria-label={t('undo')}
            aria-description={`${t('undo')} · ${undoCount}`}
            disabled={disabled || !undoCount}
            onClick={onUndo}
          >
            <Undo2 size={18} />
            {undoCount > 0 && (
              <span className="history-count" aria-hidden="true">
                {undoCount.toLocaleString()}
              </span>
            )}
          </IconButton>
          <IconButton
            title={`${t('redo')} · ${redoCount}`}
            aria-label={t('redo')}
            aria-description={`${t('redo')} · ${redoCount}`}
            disabled={disabled || !redoCount}
            onClick={onRedo}
          >
            <Redo2 size={18} />
          </IconButton>
        </aside>
      )}
      <main className="editor-main">
        {!readOnly && (
          <div className="options-bar">
            {geometryTool && (
              <button
                className="geometry-settings"
                type="button"
                aria-label={`${t(geometryTool)} · ${t('properties')}`}
                aria-expanded={panel}
                aria-controls={panel ? propertiesId : undefined}
                onClick={() => setPanel(!panel)}
              >
                <SlidersHorizontal size={16} />
                {t(geometryTool)}
                {geometryTool === 'rotate' && <span>{Number(angle.toFixed(1))}°</span>}
              </button>
            )}
            {paintOptions && (
              <>
                {layer === 'map' ? (
                  <div className="swatches">
                    {(
                      [
                        ['white', 255],
                        ['black', 0],
                        ['gray', gray],
                      ] as const
                    ).map(([label, v]) => (
                      <button
                        key={label}
                        aria-label={`${t(label)} (${v})`}
                        title={`${t(label)} · ${v}`}
                        className={`swatch${color === v ? ' selected' : ''}`}
                        style={
                          {
                            '--swatch': `rgb(${v}, ${v}, ${v})`,
                          } as React.CSSProperties
                        }
                        onClick={() => setColor(v)}
                      />
                    ))}
                  </div>
                ) : (
                  <>
                    <button
                      className={`small-button${clear ? '' : ' selected'}`}
                      aria-label={t(layer)}
                      title={t(layer)}
                      onClick={() => setClear(false)}
                    >
                      {layer === 'keepout' ? (
                        compact ? (
                          <Pencil size={18} />
                        ) : (
                          t('keepout')
                        )
                      ) : (
                        `${speed}%`
                      )}
                    </button>
                    <button
                      data-tour="mask-clear"
                      className={`text-button${clear ? ' selected' : ''}`}
                      aria-label={t('clear')}
                      title={t('clear')}
                      onClick={() => setClear(true)}
                    >
                      {compact ? <Eraser size={18} /> : t('clear')}
                    </button>
                  </>
                )}
                <IconButton
                  data-tour="picker"
                  title={`${t('picker')} (I)`}
                  active={tool === 'picker'}
                  onClick={() => {
                    previousTool.current = tool;
                    setTool('picker');
                  }}
                  disabled={disabled}
                >
                  <Pipette size={17} />
                </IconButton>
                {(tool === 'pen' || tool === 'line') &&
                  (compact ? (
                    <Popover
                      className="brush-menu"
                      label={t('size')}
                      closeOnAction={false}
                      trigger={
                        <>
                          <svg viewBox="0 0 40 24" aria-hidden="true">
                            <line
                              x1="10"
                              y1="12"
                              x2="30"
                              y2="12"
                              stroke="currentColor"
                              strokeLinecap="round"
                              strokeWidth={previewWidth}
                            />
                          </svg>
                          <span>
                            {size}
                            <small> px</small>
                          </span>
                        </>
                      }
                    >
                      {brushControls}
                      <div className="brush-distance">{widthInMetres}</div>
                    </Popover>
                  ) : (
                    brushControls
                  ))}
              </>
            )}
            {draft && !panel && (
              <div className="geometry-actions">
                <button type="button" className="small-button primary" onClick={() => void apply()}>
                  <Check size={16} />
                  {t('apply')}
                </button>
                <IconButton title={t('cancel')} onClick={cancel}>
                  <X size={19} />
                </IconButton>
              </div>
            )}
            {points > 0 && (
              <div className="inline-actions">
                <span>{points}</span>
                <button
                  className="small-button"
                  disabled={points < 3 || disabled}
                  onClick={() => canvas.current?.finish()}
                >
                  <Check size={14} />
                  {t('finish')}
                </button>
                <IconButton title={t('cancel')} onClick={() => canvas.current?.cancel()}>
                  <X size={16} />
                </IconButton>
              </div>
            )}
            {selection && (
              <IconButton title={t('selected')} onClick={removeRegion}>
                <Trash2 size={17} />
              </IconButton>
            )}
            <div className="spacer" />
            {!geometryTool && (
              <IconButton
                title={t('properties')}
                active={panel}
                aria-expanded={panel}
                aria-controls={panel ? propertiesId : undefined}
                onClick={() => setPanel(!panel)}
              >
                <SlidersHorizontal size={18} />
              </IconButton>
            )}
          </div>
        )}
        <div className="canvas-wrap">
          <MapCanvas
            ref={canvas}
            doc={displayDoc}
            layer={layer}
            tool={readOnly ? 'hand' : tool}
            size={size}
            value={value}
            opacity={opacity}
            visible={visible}
            maskVisibility={visibility}
            maskOpacity={opacities}
            angle={angle}
            rect={rect}
            selection={readOnly ? null : selection}
            disabled={!editable}
            onStroke={(next, bounds) => {
              if (editable) onChange(next, { layer, bounds });
            }}
            onShape={shape}
            onClick={click}
            onPick={(v) => {
              if (layer === 'map') {
                if (v !== 0 && v !== 255) setGray(v);
                setColor(v);
              } else {
                setClear(v === 0);
                if (layer === 'speed' && v > 0 && v <= 100) setSpeed(v);
              }
              setTool(previousTool.current === 'picker' ? 'pen' : previousTool.current);
            }}
            onOrigin={setMeta}
            onAngle={setAngle}
            onRect={setRect}
            onPoints={setPoints}
            onLineStart={setLinePending}
            onZoom={setZoom}
            onPosition={setPosition}
          />
          {!readOnly && linePending && (
            <IconButton
              className="icon-button canvas-cancel"
              title={t('cancel')}
              onClick={() => canvas.current?.cancel()}
            >
              <X size={19} />
            </IconButton>
          )}
          {!readOnly && hint && <div className="canvas-hint">{hint}</div>}
          <div className="zoom-control">
            <IconButton title={t('zoomOut')} onClick={() => canvas.current?.zoom(0.8)}>
              <Minus size={15} />
            </IconButton>
            <button onClick={() => canvas.current?.actual()} title={t('actual')}>
              {Math.round(zoom * 100)}%
            </button>
            <IconButton title={t('zoomIn')} onClick={() => canvas.current?.zoom(1.25)}>
              <Plus size={15} />
            </IconButton>
            <IconButton title={t('fit')} onClick={() => canvas.current?.fit()}>
              <Maximize size={16} />
            </IconButton>
          </div>
        </div>
        <footer className="editor-status">
          <span>
            {doc.width.toLocaleString()} × {doc.height.toLocaleString()} px
          </span>
          <span>{doc.meta.resolution} m/px</span>
          <div className="spacer" />
          <span>{world ? `${world.x.toFixed(2)}, ${world.y.toFixed(2)} m` : '—'}</span>
        </footer>
      </main>
      {panel && (
        <aside className="properties" id={propertiesId} aria-label={t('properties')}>
          <div className="panel-title">
            <span>
              {geometryTool
                ? t(geometryTool)
                : layer !== 'map'
                  ? t(layer)
                  : t('properties')}
            </span>
            {compact && (
              <IconButton title={t('close')} onClick={() => setPanel(false)}>
                <X size={20} />
              </IconButton>
            )}
          </div>
          {layer !== 'map' && (
            <section className="property-section" data-tour="mask-display">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={(e) => setVisibility({ ...visibility, [layer]: e.target.checked })}
                />
                {t('masked')}
              </label>
              <label className="slider-field">
                <span>
                  {t('opacity')}
                  <b>{Math.round(opacity * 100)}%</b>
                </span>
                <input
                  aria-label={t('opacity')}
                  type="range"
                  min={0}
                  max={100}
                  value={opacity * 100}
                  onChange={(e) =>
                    setOpacities({
                      ...opacities,
                      [layer]: Number(e.target.value) / 100,
                    })
                  }
                />
              </label>
              {layer === 'speed' && !readOnly && (
                <label className="slider-field" data-tour="speed-value">
                  <span>
                    {t('speedValue')}
                    <b>{speed}%</b>
                  </span>
                  <input
                    aria-label={t('speedValue')}
                    type="range"
                    min={1}
                    max={100}
                    value={speed}
                    onChange={(e) => setSpeed(Number(e.target.value))}
                  />
                </label>
              )}
              {Math.abs(displayMeta.origin[2]) > 1e-8 && <p className="notice">{t('navHint')}</p>}
            </section>
          )}
          {geometryTool === 'rotate' && (
            <section className="property-section">
              <label className="slider-field">
                <span>
                  {t('angle')}
                  <b>{angle.toFixed(1)}°</b>
                </span>
                <input
                  aria-label={t('angle')}
                  type="range"
                  min={-180}
                  max={180}
                  step={0.1}
                  value={angle}
                  onChange={(e) => setAngle(Number(e.target.value))}
                />
              </label>
              <NumberField label="°" value={angle} onChange={setAngle} />
              <div className="button-row">
                <button onClick={() => setAngle(angle - 90)}>−90°</button>
                <button onClick={() => setAngle(angle + 90)}>+90°</button>
              </div>
            </section>
          )}
          {geometryTool === 'crop' && (
            <section className="property-section">
              {rect ? (
                <div className="field-grid">
                  {(['x', 'y', 'width', 'height'] as const).map((key) => (
                    <NumberField
                      key={key}
                      label={
                        key === 'width' ? 'W (px)' : key === 'height' ? 'H (px)' : key.toUpperCase()
                      }
                      value={rect[key]}
                      min={key === 'width' || key === 'height' ? 1 : 0}
                      step={1}
                      onChange={(v) => setRect({ ...rect, [key]: v })}
                    />
                  ))}
                </div>
              ) : (
                <p className="muted">{t('cropHint')}</p>
              )}
            </section>
          )}
          <section className="property-section" data-tour="metadata">
            <NumberField
              label={`${t('resolution')} (m/px)`}
              value={displayMeta.resolution}
              readOnly={readOnly}
              min={0.000001}
              onChange={(v) => setMeta({ ...meta, resolution: v })}
            />
            <div className="field-grid">
              {[0, 1].map((i) => (
                <NumberField
                  key={i}
                  label={`${i === 0 ? 'X' : 'Y'} (m)`}
                  value={displayMeta.origin[i]}
                  readOnly={readOnly}
                  onChange={(v) => {
                    const origin = [...meta.origin] as Meta['origin'];
                    origin[i] = v;
                    setMeta({ ...meta, origin });
                  }}
                />
              ))}
            </div>
            <NumberField
              label="Yaw (°)"
              value={(displayMeta.origin[2] * 180) / Math.PI}
              readOnly={readOnly}
              onChange={(v) =>
                setMeta({
                  ...meta,
                  origin: [meta.origin[0], meta.origin[1], (v * Math.PI) / 180],
                })
              }
            />
          </section>
          {!readOnly && draft && (
            <div className="panel-actions">
              <button className="primary" disabled={disabled} onClick={() => void apply()}>
                <Check size={16} />
                {t('apply')}
              </button>
              <button disabled={disabled} onClick={cancel}>
                {t('cancel')}
              </button>
            </div>
          )}
          <details className="property-section" data-tour="yaml" ref={yamlDetails}>
            <summary>
              <ChevronRight size={14} />
              YAML
            </summary>
            <NumberField
              label="free_thresh"
              value={displayMeta.free_thresh}
              readOnly={readOnly}
              onChange={(v) => setMeta({ ...meta, free_thresh: v })}
            />
            <NumberField
              label="occupied_thresh"
              value={displayMeta.occupied_thresh}
              readOnly={readOnly}
              onChange={(v) => setMeta({ ...meta, occupied_thresh: v })}
            />
            <label className="check-row">
              <input
                type="checkbox"
                checked={displayMeta.negate === 1}
                disabled={readOnly}
                onChange={(e) => setMeta({ ...meta, negate: e.target.checked ? 1 : 0 })}
              />
              negate
            </label>
          </details>
          {onMapInfo && (
            <button type="button" className="property-section map-info-entry" onClick={onMapInfo}>
              <Info size={14} aria-hidden="true" />
              {t('mapInfo')}
            </button>
          )}
        </aside>
      )}
    </fieldset>
  );
});
