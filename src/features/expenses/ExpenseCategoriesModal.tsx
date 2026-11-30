import React, { useCallback, useEffect, useState } from 'react';
import { Tags } from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { pb } from '../../db/pocketbase';
import { workflowError } from '../../hooks/useWorkflowData';
import { loadCategories, type ExpenseCategory } from './expenses';

const input = 'min-h-10 w-full border border-neutral-400 bg-panel px-2.5 font-sans text-sm text-ink';

/**
 * The admin's expense categories: add, rename, turn off. A category already used can't be deleted
 * (turn it off); renaming keeps the old name on the expenses already saved.
 */
export const ExpenseCategoriesModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [items, setItems] = useState<ExpenseCategory[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [added, setAdded] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const list = await loadCategories();
      setItems(list);
      setNames(Object.fromEntries(list.map((item) => [item.id, item.name])));
    } catch (err) {
      setError(workflowError(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      await load();
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setBusy(false);
    }
  };
  const collection = pb.collection('expense_categories');
  const nextSort = (items.reduce((max, item) => Math.max(max, item.sort || 0), 0) || 0) + 10;

  return (
    <Modal title="Expense categories" icon={Tags} size="md" busy={busy} onClose={onClose}
      subtitle="Used by the cashier and the admin when recording an expense">
      <div className="space-y-3 font-sans">
        <form className="flex gap-2" onSubmit={(event) => {
          event.preventDefault();
          if (added.trim()) void run(async () => { await collection.create({ name: added.trim(), sort: nextSort, is_active: true }); setAdded(''); });
        }}>
          <input type="text" value={added} maxLength={60} placeholder="New category, e.g. Cleaning" aria-label="New category"
            onChange={(event) => setAdded(event.target.value)} className={input} />
          <button type="submit" disabled={busy || !added.trim()} className="btn-tactile min-h-10 shrink-0 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-50">Add</button>
        </form>
        {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{error}</p>}
        <ul className="m-0 list-none space-y-1.5 p-0">
          {items.map((item) => {
            const changed = (names[item.id] ?? '').trim() !== item.name;
            return (
              <li key={item.id} className={`flex flex-wrap items-center gap-2 border border-line p-2 ${item.is_active ? '' : 'opacity-60'}`}>
                <input type="text" value={names[item.id] ?? ''} maxLength={60} aria-label={`Name of ${item.name}`}
                  onChange={(event) => setNames((current) => ({ ...current, [item.id]: event.target.value }))}
                  className={`${input} min-w-0 flex-1`} />
                {changed && (
                  <button type="button" disabled={busy || !(names[item.id] ?? '').trim()} onClick={() => void run(() => collection.update(item.id, { name: names[item.id].trim() }))}
                    className="btn-tactile min-h-10 bg-gold px-3 text-[10px] font-black uppercase text-on-gold cursor-pointer">Save</button>
                )}
                <button type="button" disabled={busy} onClick={() => void run(() => collection.update(item.id, { is_active: !item.is_active }))}
                  className="btn-tactile min-h-10 border border-line px-3 text-[10px] font-black uppercase cursor-pointer">
                  {item.is_active ? 'Turn off' : 'Turn on'}
                </button>
                <button type="button" disabled={busy} onClick={() => void run(() => collection.delete(item.id))}
                  title="Only a category never used on an expense can be deleted"
                  className="btn-tactile min-h-10 border border-red-300 px-3 text-[10px] font-black uppercase text-red-700 cursor-pointer">Delete</button>
              </li>
            );
          })}
        </ul>
        <p className="m-0 text-[11px] text-neutral-600">A category already used on an expense can’t be deleted: turn it off and it disappears from the list when recording.</p>
      </div>
    </Modal>
  );
};
