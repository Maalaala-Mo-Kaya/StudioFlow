import React, { useState } from 'react';
import { Clock, CheckCircle2, Banknote, PackageCheck, ChevronDown, ChevronUp, SlidersHorizontal, Undo2 } from 'lucide-react';
import { ALL_CLIENTS, SCHOOL_CLIENTS, WALKIN_CLIENTS } from '../../../utils/clientGroup';
import type { CashierTab } from '../useCashierState';
import type { Registration } from '../../../types';
import { ClientGroupFilter } from '../../../components/common/ClientGroupFilter';
import { DayFilter } from '../../../components/common/DayFilter';
import { dayLabel, type DayChoice } from '../../../utils/dayChoice';
import { StudentDirectoryFilters } from '../../admin/components/StudentDirectoryFilters';
import {
  cashierColumns, cashierFilterSections, maxQuickButtons, quickButtonChoices,
  type CashierColumnId, type CashierFilterKey, type CashierFilters, type QuickButtonId,
} from '../cashierFilters';

interface CashierFilterBarProps {
  activeTab: CashierTab;
  onSelectTab: (tab: CashierTab) => void;
  pendingCount: number;
  paidCount: number;
  balanceCount: number;
  readyCount: number;
  refundCount: number;
  /** All orders, for the school / walk-in picker and its counts. */
  registrations: Registration[];
  clientGroup: string;
  onClientGroupChange: (group: string) => void;
  /** Clients registered that day (today by default), or all days. */
  day: DayChoice;
  onDayChange: (day: DayChoice) => void;
  /** Matches left out by the day filter. */
  hiddenByDay: number;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  filters: CashierFilters;
  filterOptions: Record<CashierFilterKey, { id: string; label: string }[]>;
  onToggleFilter: (key: CashierFilterKey, id: string) => void;
  onClearFilters: () => void;
  visibleColumns: CashierColumnId[];
  onToggleColumn: (id: CashierColumnId) => void;
  onResetColumns: () => void;
  quickButtons: QuickButtonId[];
  onToggleQuickButton: (id: QuickButtonId) => void;
}

const tabs: Array<{
  id: CashierTab; label: string; icon: typeof Clock; active: string; idle: string; badgeActive: string; badgeIdle: string;
}> = [
  { id: 'pending', label: 'Pending', icon: Clock, active: 'bg-obsidian text-gold border-line', idle: 'bg-canvas text-neutral-700 border-neutral-300 hover:border-line', badgeActive: 'bg-gold text-on-gold', badgeIdle: 'bg-neutral-200 text-ink' },
  { id: 'paid', label: 'Paid', icon: CheckCircle2, active: 'bg-obsidian text-gold border-line', idle: 'bg-canvas text-neutral-700 border-neutral-300 hover:border-line', badgeActive: 'bg-gold text-on-gold', badgeIdle: 'bg-neutral-200 text-ink' },
  { id: 'balances', label: 'Balances', icon: Banknote, active: 'bg-red-700 text-white border-red-700', idle: 'bg-canvas text-red-700 border-neutral-300 hover:border-red-700', badgeActive: 'bg-panel text-red-700', badgeIdle: 'bg-red-100 text-red-800' },
  // Orders ready for the client to claim.
  { id: 'ready', label: 'Ready for Pickup', icon: PackageCheck, active: 'bg-emerald-700 text-white border-emerald-700', idle: 'bg-canvas text-emerald-700 border-neutral-300 hover:border-emerald-700', badgeActive: 'bg-panel text-emerald-700', badgeIdle: 'bg-emerald-100 text-emerald-800' },
  // Overpaid or cancelled orders still holding the client's money.
  { id: 'refunds', label: 'Refunds', icon: Undo2, active: 'bg-red-700 text-white border-red-700', idle: 'bg-canvas text-red-700 border-neutral-300 hover:border-red-700', badgeActive: 'bg-panel text-red-700', badgeIdle: 'bg-red-100 text-red-800' },
];

/** Whether the cashier folded the filter rows away (this computer). */
const hiddenKey = 'studioflow-cashier-filters-hidden';

/**
 * Cashier tabs plus the same filter row as Admin → Clients Directory:
 * Advanced Filters (funnel), a type-to-search school / walk-in picker, and the search box.
 */
export const CashierFilterBar: React.FC<CashierFilterBarProps> = ({
  activeTab, onSelectTab, pendingCount, paidCount, balanceCount, readyCount, refundCount,
  registrations, clientGroup, onClientGroupChange, day, onDayChange, hiddenByDay, searchQuery, onSearchChange,
  filters, filterOptions, onToggleFilter, onClearFilters, visibleColumns, onToggleColumn, onResetColumns,
  quickButtons, onToggleQuickButton,
}) => {
  const counts: Record<CashierTab, number> = { pending: pendingCount, paid: paidCount, balances: balanceCount, ready: readyCount, refunds: refundCount };
  // The day and school rows fold away (per computer); the tabs, funnel and search always show.
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(hiddenKey) === '1'; } catch { return false; } });
  const toggle = () => setHidden((value) => {
    try { localStorage.setItem(hiddenKey, value ? '0' : '1'); } catch { /* per computer only */ }
    return !value;
  });
  // The funnel and the search box stay usable while the other rows are folded away.
  const findRow = (searchPlaceholder: string, quickFilter?: React.ReactNode) => (
    <StudentDirectoryFilters
      bare
      query={searchQuery}
      onQueryChange={onSearchChange}
      searchPlaceholder={searchPlaceholder}
      searchLabel="Search job orders"
      quickFilter={quickFilter}
      sections={cashierFilterSections}
      filters={filters}
      options={filterOptions}
      onToggleFilter={onToggleFilter}
      onClearFilters={onClearFilters}
      columns={cashierColumns}
      visibleColumns={visibleColumns}
      onToggleColumn={onToggleColumn}
      onResetColumns={onResetColumns}
      extra={(
        <details className="group border-t border-neutral-200">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 bg-canvas px-3 py-2 font-bold uppercase [&::-webkit-details-marker]:hidden">
            <span>Quick Buttons</span>
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 -rotate-90 group-open:rotate-0" />
          </summary>
          {quickButtonChoices.map(({ id, label }) => (
            <label key={id} className="flex min-h-8 cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-canvas">
              <input type="checkbox" checked={quickButtons.includes(id)} onChange={() => onToggleQuickButton(id)}
                disabled={!quickButtons.includes(id) && quickButtons.length >= maxQuickButtons}
                className="size-4 shrink-0 accent-gold" />
              {label}
            </label>
          ))}
          <p className="px-3 pb-2 text-[10px] text-neutral-500">Up to {maxQuickButtons} beside the main button. The rest are under ⋯.</p>
        </details>
      )}
    />
  );
  // While folded, what still narrows the list is said in one line (nothing is hidden silently).
  const advanced = Object.values(filters).reduce((sum, values) => sum + values.length, 0);
  const groupName = !clientGroup || clientGroup === ALL_CLIENTS ? '' : clientGroup === WALKIN_CLIENTS ? 'Walk-ins' : clientGroup === SCHOOL_CLIENTS ? 'Schools'
    : registrations.find((reg) => reg.organization === clientGroup)?.expand?.organization?.name || 'One school';
  const summary = [day === 'all' ? '' : dayLabel(day), groupName,
    advanced ? `${advanced} more filter${advanced === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  return (
    // relative z-20: the open filter lists must sit above the table, which also animates in.
    <div className="animate-enter-delay-1 relative z-20 space-y-3 bg-panel p-3 border-2 border-line mb-6">
      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5">
        {tabs.map(({ id, label, icon: Icon, active, idle, badgeActive, badgeIdle }) => (
          <button
            key={id}
            type="button"
            onClick={() => onSelectTab(id)}
            aria-pressed={activeTab === id}
            className={`btn-tactile min-h-[42px] flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 text-[11px] font-black uppercase tracking-wider border cursor-pointer ${activeTab === id ? active : idle}`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0 hidden xs:inline" />
            <span>{label}</span>
            <span className={`font-mono px-1.5 py-0.5 text-[10px] font-black ${activeTab === id ? badgeActive : badgeIdle}`}>
              {counts[id]}
            </span>
          </button>
        ))}
        {hidden && <div className="col-span-2 min-w-[16rem] flex-1 font-mono text-xs">{findRow('Search name, job №, ID…')}</div>}
        <button type="button" onClick={toggle} aria-expanded={!hidden} aria-controls="cashier-filter-rows"
          className="btn-tactile col-span-2 inline-flex min-h-[42px] items-center justify-center gap-1.5 border border-line bg-canvas px-3 text-[11px] font-black uppercase tracking-wider text-ink hover:border-gold cursor-pointer sm:ml-auto">
          <SlidersHorizontal className="size-3.5" aria-hidden="true" /> {hidden ? 'Show filters' : 'Hide filters'}
          {hidden ? <ChevronDown className="size-3.5" aria-hidden="true" /> : <ChevronUp className="size-3.5" aria-hidden="true" />}
        </button>
      </div>

      {hidden ? (summary ? (
        <p role="status" className="m-0 text-[11px] text-neutral-600">
          Filters on: <strong className="text-ink">{summary}</strong>
          {(groupName || advanced > 0) && (
            <button type="button" onClick={() => { onClientGroupChange(ALL_CLIENTS); onClearFilters(); }}
              className="ml-2 font-bold text-gold-soft underline cursor-pointer">Clear</button>
          )}
          {hiddenByDay > 0 && (
            <>
              {' · '}<strong>{hiddenByDay}</strong> more on other days{' '}
              <button type="button" onClick={() => onDayChange('all')} className="font-bold text-gold-soft underline cursor-pointer">Show all days</button>
            </>
          )}
        </p>
      ) : null
      ) : <div id="cashier-filter-rows" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <DayFilter id="cashier-day" value={day} onChange={onDayChange} />
        {(activeTab === 'balances' || activeTab === 'ready' || activeTab === 'refunds' || searchQuery.trim()) && day === 'all' && (
          <p role="status" className="m-0 text-[11px] text-neutral-600">
            {searchQuery.trim() ? 'Searching every day' : 'Balances, Ready for Pickup and Refunds start on every day'}: a client may have registered before. Tap Today to narrow it.
          </p>
        )}
        {hiddenByDay > 0 && (
          <p role="status" className="m-0 text-[11px] text-neutral-600">
            Showing {dayLabel(day) === 'Today' ? "today's clients" : `clients of ${dayLabel(day)}`} ·{' '}
            <strong>{hiddenByDay}</strong> more on other days{' '}
            <button type="button" onClick={() => onDayChange('all')} className="font-bold text-gold-soft underline cursor-pointer">Show all days</button>
          </p>
        )}
      </div>

      <div className="font-mono text-xs">
        {findRow('Search name, job number, registration or student ID…', (
          <div className="w-full sm:w-72 shrink-0">
            <ClientGroupFilter id="cashier-client-group" value={clientGroup} onChange={onClientGroupChange} registrations={registrations} />
          </div>
        ))}
      </div>
      </div>}
    </div>
  );
};
