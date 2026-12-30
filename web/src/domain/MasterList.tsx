import type { ReactNode } from 'react';
import { Plus, TriangleAlert } from 'lucide-react';

export interface MasterItem {
  key: string;
  name: string;
  id: string;
  color: string;
  icon?: ReactNode;
  badges?: ReactNode;
  trailing?: ReactNode;
  bad?: boolean;
}

/** The left-hand list of a list-and-editor tab. */
export function MasterList(props: { title: string; items: MasterItem[]; selectedKey: string | undefined; onSelect: (key: string) => void; onAdd: () => void; addLabel: string; emptyText: string }) {
  return (
    <section className="dm-master" aria-label={props.title}>
      <div className="row dm-master-head">
        <h3>{props.title}</h3>
        <span className="faint">{props.items.length}</span>
      </div>
      {props.items.length === 0 ? (
        <div className="empty dm-master-empty">{props.emptyText}</div>
      ) : (
        <ul className="dm-list">
          {props.items.map((it) => (
            <li key={it.key} className={props.selectedKey === it.key ? 'dm-item on' : 'dm-item'}>
              <button type="button" className="dm-item-main" aria-current={props.selectedKey === it.key ? 'true' : undefined} onClick={() => props.onSelect(it.key)}>
                {it.icon ? (
                  <span className="dm-item-icon" style={{ color: it.color }}>
                    {it.icon}
                  </span>
                ) : (
                  <span className="dm-dot" style={{ background: it.color }} />
                )}
                <span className="dm-item-text">
                  <span className="dm-item-name">
                    {it.name}
                    {it.bad && <TriangleAlert size={13} className="dm-item-bad" aria-label="Has problems" />}
                  </span>
                  <span className="dm-item-sub">
                    <span className="mono">{it.id || '—'}</span>
                    {it.badges}
                  </span>
                </span>
                {it.trailing && <span className="dm-item-num">{it.trailing}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn dm-add" onClick={props.onAdd}>
        <Plus size={15} /> {props.addLabel}
      </button>
    </section>
  );
}
