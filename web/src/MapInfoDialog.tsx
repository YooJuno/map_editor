import { useId, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { IconButton } from './Editor';
import type { Translate } from './i18n';
import { decodeMapInfo, encodeMapInfo, jsonObject, MAX_INFO_BYTES, type MapInfo } from './map-info';

const fields = ['name', 'developer', 'place', 'project', 'created_at', 'description'] as const;
const mappingFields = ['lidar_sensor', 'slam_software'] as const;
const heights = ['lidar_height_m', 'min_height_m', 'max_height_m'] as const;
const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

function readFields(info: MapInfo | undefined, name: string) {
  const mapping = jsonObject(info?.mapping);
  return {
    name: text(info?.name) || name,
    map_version: text(info?.map_version) || '1',
    created_at: text(info?.created_at),
    developer: text(info?.developer),
    place: text(info?.place),
    project: text(info?.project),
    description: text(info?.description),
    lidar_sensor: text(mapping?.lidar_sensor),
    slam_software: text(mapping?.slam_software),
    point_cloud_dimension: text(mapping?.point_cloud_dimension),
    lidar_height_m: text(mapping?.lidar_height_m),
    min_height_m: text(mapping?.min_height_m),
    max_height_m: text(mapping?.max_height_m),
  };
}

export function MapInfoDialog({
  name,
  info,
  readOnly,
  t,
  onApply,
  onClose,
}: {
  name: string;
  info?: MapInfo;
  readOnly: boolean;
  t: Translate;
  onApply: (info: MapInfo) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState(info);
  const [draft, setDraft] = useState(() => readFields(info, name));
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const setField = (key: keyof typeof draft, value: string) => {
    setDraft((old) => ({ ...old, [key]: value }));
    setError('');
  };

  const apply = () => {
    const version = Number(draft.map_version);
    if (!Number.isSafeInteger(version) || version < 1) return;
    const mapping = { dimension: '2d', ...jsonObject(source?.mapping) } as MapInfo;
    for (const field of mappingFields) mapping[field] = draft[field].trim();
    if (draft.point_cloud_dimension) mapping.point_cloud_dimension = draft.point_cloud_dimension;
    else delete mapping.point_cloud_dimension;
    for (const height of heights) {
      if (draft[height] === '') delete mapping[height];
      else mapping[height] = Number(draft[height]);
    }
    if (
      draft.min_height_m &&
      draft.max_height_m &&
      Number(draft.min_height_m) > Number(draft.max_height_m)
    ) {
      setError(t('heightOrder'));
      return;
    }
    const next: MapInfo = { ...source, map_version: version, mapping };
    for (const field of fields) next[field] = draft[field].trim();
    next.name ||= name;
    next.created_at ||= null;
    try {
      encodeMapInfo(next);
    } catch {
      setError(t('invalidMapInfo'));
      return;
    }
    onApply(next);
  };

  const input = (
    key: keyof typeof draft,
    label: string,
    options: React.InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <label className="form-field">
      {label}
      <input {...options} value={draft[key]} onChange={(e) => setField(key, e.target.value)} />
    </label>
  );

  return (
    <div className="modal-backdrop map-info-backdrop" onClick={onClose}>
      <form
        className="modal map-info-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-shortcuts="off"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!readOnly && !importing) apply();
        }}
      >
        <div className="modal-heading">
          <div>
            <h2 id={titleId}>{t('mapInfo')}</h2>
            <span className="map-info-filename">metadata.json</span>
          </div>
          <IconButton title={t('close')} onClick={onClose} autoFocus>
            <X size={19} />
          </IconButton>
        </div>
        <div className="map-info-body">
          {readOnly && !info ? (
            <p className="muted">{t('emptyMapInfo')}</p>
          ) : (
            <fieldset className="map-info-fields" disabled={readOnly || importing}>
              <div className="map-info-grid">
                {input('name', t('name'), { required: true })}
                {input('map_version', t('mapVersion'), {
                  type: 'number',
                  min: 1,
                  max: Number.MAX_SAFE_INTEGER,
                  step: 1,
                  required: true,
                })}
                {input('developer', t('mapDeveloper'))}
                {input('created_at', t('mapDate'), { placeholder: 'YYYY-MM-DD' })}
                {input('place', t('mapPlace'))}
                {input('project', t('mapProject'))}
              </div>
              <div className="map-info-grid map-info-section">
                <label className="form-field">
                  {t('pointCloudDimension')}
                  <select
                    value={draft.point_cloud_dimension}
                    onChange={(e) => setField('point_cloud_dimension', e.target.value)}
                  >
                    <option value="">{t('unspecified')}</option>
                    <option value="2d">2D</option>
                    <option value="3d">3D</option>
                    {draft.point_cloud_dimension &&
                      !['2d', '3d'].includes(draft.point_cloud_dimension) && (
                        <option value={draft.point_cloud_dimension}>
                          {draft.point_cloud_dimension}
                        </option>
                      )}
                  </select>
                </label>
                {input('lidar_sensor', t('lidarSensor'))}
                {input('slam_software', t('slamSoftware'))}
              </div>
              <fieldset className="map-info-heights">
                <legend>{t('groundHeight')}</legend>
                <div className="map-info-grid">
                  {input('lidar_height_m', t('lidarHeight'), {
                    type: 'number',
                    step: 'any',
                    min: 0,
                  })}
                  {input('min_height_m', t('minMapHeight'), { type: 'number', step: 'any' })}
                  {input('max_height_m', t('maxMapHeight'), { type: 'number', step: 'any' })}
                </div>
              </fieldset>
              <label className="form-field">
                {t('mapDescription')}
                <textarea
                  rows={3}
                  value={draft.description}
                  onChange={(e) => setField('description', e.target.value)}
                />
              </label>
            </fieldset>
          )}
        </div>
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {!readOnly && (
          <div className="modal-actions map-info-actions">
            <input
              ref={fileInput}
              hidden
              type="file"
              accept=".json"
              onChange={async (e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (!file) return;
                if (file.size > MAX_INFO_BYTES) {
                  setError(t('invalidMapInfo'));
                  return;
                }
                setImporting(true);
                try {
                  const imported = decodeMapInfo(new Uint8Array(await file.arrayBuffer()));
                  setSource(imported);
                  setDraft(readFields(imported, name));
                  setError('');
                } catch {
                  setError(t('invalidMapInfo'));
                } finally {
                  setImporting(false);
                }
              }}
            />
            <button type="button" onClick={() => fileInput.current?.click()} disabled={importing}>
              <Upload size={16} />
              {t('importMapInfo')}
            </button>
            <button className="primary" disabled={importing}>
              {t('apply')}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
