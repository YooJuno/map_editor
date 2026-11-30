import { Check, Pencil, Trash2, X } from 'lucide-react';
import type { Translate } from './i18n';
import { maxZoneName, zoneColor, type Zone } from './zones';

export type ZoneNameDraft = { id: string; name: string };

type Props = {
  t: Translate;
  zones: Zone[];
  selected: string | undefined;
  editable: boolean;
  nameDraft: ZoneNameDraft | null;
  onSelect: (id: string) => void;
  onChangeName: (draft: ZoneNameDraft) => void;
  onFinishName: (save: boolean) => void;
  onDelete: (id: string) => void;
};

export function ZonesPanel({
  t,
  zones,
  selected,
  editable,
  nameDraft,
  onSelect,
  onChangeName,
  onFinishName,
  onDelete,
}: Props) {
  if (!zones.length) return <p className="property-section muted">{t('zonesEmpty')}</p>;
  return (
    <ul className="zone-list">
      {zones.map((zone) => {
        const active = selected === zone.id;
        const text = editable && nameDraft?.id === zone.id ? nameDraft.name : null;
        return (
          <li key={zone.id} className="zone-row">
            {text !== null ? (
              <form
                className="zone-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  onFinishName(true);
                }}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) onFinishName(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    onFinishName(false);
                  }
                }}
              >
                <input
                  autoFocus
                  aria-label={t('zoneName')}
                  maxLength={maxZoneName}
                  value={text}
                  onChange={(e) => onChangeName({ id: zone.id, name: e.target.value })}
                />
                <button
                  type="submit"
                  className="icon-button"
                  title={t('apply')}
                  disabled={!text.trim()}
                >
                  <Check size={16} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title={t('cancel')}
                  onClick={() => onFinishName(false)}
                >
                  <X size={16} />
                </button>
              </form>
            ) : (
              <>
                <button
                  className={active ? 'zone-row-label selected' : 'zone-row-label'}
                  type="button"
                  title={zone.name}
                  aria-pressed={active}
                  onClick={() => onSelect(zone.id)}
                >
                  <span className="zone-swatch" style={{ background: zoneColor(zone.id) }} />
                  <span>{zone.name}</span>
                </button>
                {active && editable && (
                  <>
                    <button
                      type="button"
                      className="icon-button"
                      title={t('rename')}
                      onClick={() => onChangeName({ id: zone.id, name: zone.name })}
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title={t('zoneDelete')}
                      onClick={() => onDelete(zone.id)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </>
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
