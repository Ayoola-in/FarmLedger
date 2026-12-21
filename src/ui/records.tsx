// Records as a list or as cards with every detail. One choice for the whole
// app, kept on this device.
import { Rows, SquaresFour } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';

export type RecordView = 'list' | 'cards';
const VIEW_KEY = 'farmledger.record-view';

export function useRecordView(): [RecordView, (view: RecordView) => void] {
  const [view, setView] = useState<RecordView>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'list';
    } catch {
      return 'list';
    }
  });
  return [view, (next) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private browsing or full storage: the choice lasts for this visit.
    }
  }];
}

export function ViewToggle({ view, onChange }: { view: RecordView; onChange: (view: RecordView) => void }) {
  return (
    <div className="segments no-print view-toggle" role="group" aria-label="View">
      <button type="button" className="segment" aria-pressed={view === 'list'} onClick={() => onChange('list')}><Rows size={16} aria-hidden="true" />List</button>
      <button type="button" className="segment" aria-pressed={view === 'cards'} onClick={() => onChange('cards')}><SquaresFour size={16} aria-hidden="true" />Cards</button>
    </div>
  );
}

export const RecordCards = ({ children }: { children: ReactNode }) => <ul className="record-cards">{children}</ul>;

/** Details with no value are left out. */
export function RecordCard({ title, amount, sub, badge, details, actions }: {
  title: string;
  amount?: ReactNode;
  sub: ReactNode;
  badge?: ReactNode;
  details: [label: string, value: ReactNode][];
  actions?: ReactNode;
}) {
  const shown = details.filter(([, value]) => value !== null && value !== undefined && value !== '');
  return (
    <li className="record-card">
      <div className="record-card-top">
        <strong>{title}</strong>
        {amount !== undefined && <span className="record-card-amount num">{amount}</span>}
      </div>
      <div className="row between small muted"><span>{sub}</span>{badge}</div>
      {shown.length > 0 && <dl>{shown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      {actions && <div className="actions">{actions}</div>}
    </li>
  );
}
