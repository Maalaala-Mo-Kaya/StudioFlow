import type { DataRequestState } from '../../../components/common/DataFeedback';
import React, { useState, useMemo, useEffect } from 'react';
import { Ban, BookOpenCheck, Camera, Users, FileDown, RotateCcw } from 'lucide-react';
import { ReshootModal } from '../../photographer/components/ReshootModal';
import { RecordActionButton } from '../../../components/common/RecordActionButton';
import type { AddOn, Registration, Organization, Level, Course, Package, SchoolCourse } from '../../../types';
import { formatCurrency, formatClientName } from '../../../utils/formatters';
import { RegistrationStatusBadge } from '../../../components/RegistrationStatusBadge';
import { EditStudentModal, type RegistrationEdits } from './EditStudentModal';
import { UpdatedJobOrderPrompt } from '../../receipts/UpdatedJobOrderPrompt';
import { addedAddOnNames, hasPrintedJobOrder } from '../../receipts/receiptData';
import { getRegistrationAddOns } from '../../../utils/registrationAddOns';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { useToast } from '../../../context/ToastContext';
import { StudentDirectoryFilters } from './StudentDirectoryFilters';
import { StudentOverall } from './StudentOverall';
import { overallLevelKey } from '../studentOverallData';
import { RegistrationAddOnsDropdown } from './RegistrationAddOnsDropdown';
import { tableActions, DataTable } from '../../../components/common/DataTable';
import { ClientGroupFilter } from '../../../components/common/ClientGroupFilter';
import { matchesClientGroup } from '../../../utils/clientGroup';
import type { DataTableColumn } from '../../../components/common/DataTable';
import { clientDetail, clientGroup, clientSummary, isWalkIn } from '../../../utils/clientInfo';
import { matchesClientSearch } from '../../../utils/clientSearch';
import { accountTotals, type AccountFigures } from '../accountFigures';
import { AccountTotalsLine, LedgerCheckBanner, type SavedMismatch } from './AccountTotals';

const WALKIN_FILTER = '__walkin';
const REFUNDED_FILTER = '__refunded';
const REFUND_DUE_FILTER = '__refund_due';
const HELD_FILTER = '__held';
const MISMATCH_FILTER = '__mismatch';
const isRefunded = (reg: Registration) => (reg.refunded_amount ?? 0) > 0;

const filterSections = [
  { key: 'school', title: 'Schools & Organizations' },
  { key: 'level', title: 'Select Academic Level' },
  { key: 'queue', title: 'Queue Statuses' },
  { key: 'financial', title: 'Financial Statuses' },
] as const;
type StudentFilterKey = typeof filterSections[number]['key'];
type StudentFilters = Record<StudentFilterKey, string[]>;

const columns = [
  { id: 'job', label: 'Job Order', heading: 'whitespace-nowrap', cell: 'whitespace-nowrap' },
  { id: 'student', label: 'Client Name', heading: '', cell: '' },
  { id: 'school', label: 'School / Session', heading: '', cell: '' },
  { id: 'contact', label: 'Section & Contact', heading: '', cell: '' },
  { id: 'package', label: 'Package', heading: '', cell: '' },
  { id: 'balance', label: 'Balance', heading: 'text-right', cell: 'text-right font-mono font-bold' },
  { id: 'status', label: 'Status', heading: 'text-center', cell: 'text-center' },
  { id: 'actions', label: 'Actions', heading: 'text-right', cell: 'text-right' },
] as const;

type ColumnId = typeof columns[number]['id'];
const defaultColumns = columns.map(({ id }) => id);
// v2: the Job Order column was added (older saved choices would hide it).
const columnStorageKey = 'studioflow.students.visibleColumns.v2';
const emptyFilters: StudentFilters = { school: [], level: [], queue: [], financial: [] };

function readColumnPreferences(): ColumnId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(columnStorageKey) ?? 'null');
    const valid = Array.isArray(saved) ? defaultColumns.filter((id) => saved.includes(id)) : [];
    if (valid.length) return valid;
  } catch {
    // Use defaults if local storage is unavailable or contains invalid data.
  }
  return defaultColumns;
}

const levelKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const statusOptions = (values: string[]) => [...new Set(values.filter(Boolean))].sort().map((id) => ({
  id,
  label: id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()),
}));

interface AdminStudentsTabProps {
  request: DataRequestState;
  registrations: Registration[];
  organizations: Organization[];
  levels: Level[];
  /** Which courses each school offers at each level (changing a client's level in Edit). */
  schoolCourses: SchoolCourse[];
  courses: Course[];
  packages: Package[];
  /** The add-on catalog, for adding add-ons to a job order after registration. */
  addOns: AddOn[];
  /** Resolves with the saved order (to offer reprinting its job order when items were added). */
  onUpdateRegistration: (id: string, data: RegistrationEdits) => Promise<Registration>;
  onCancelRegistration: (id: string, reason: string) => Promise<void>;
  onRestoreRegistration: (id: string) => Promise<void>;
  /** A paid retake was started (the popup calls the server itself): refresh. */
  onRetakeStarted: (id: string) => void;
  /** Each client's account from their receipts: the same figures as the Settlement & Ledger. */
  accounts: Map<string, AccountFigures>;
  /** Job orders whose saved paid / refunded / balance differ from their receipts. */
  savedMismatches: SavedMismatch[];
  onReload: () => void;
  /** Opens this client's account in the Settlement & Ledger. */
  onOpenLedger: (id: string) => void;
}

const ALL_CLIENTS = 'All clients (list)';

export function AdminStudentsTab(props: AdminStudentsTabProps) {
  const [view, setView] = useState('list');
  // Besides the client list, a payment report per academic level: the on-screen version of the
  // Overall Excel's level sheets (packages, add-ons, payments and balances per client, with totals).
  // A level is offered once clients are registered under it.
  const directoryViews: Record<string, string> = { list: ALL_CLIENTS };
  const levelsInUse = new Set(props.registrations.map((reg) => reg.level).filter(Boolean));
  for (const level of props.levels) {
    const key = overallLevelKey(level.name);
    if (key && !directoryViews[key] && levelsInUse.has(level.id)) directoryViews[key] = `${level.name.trim()} · payment report`;
  }
  const activeView = directoryViews[view] ? view : 'list';

  return (
    <div className="min-w-0 space-y-6">
      <div className="inline-flex max-w-full flex-col gap-1 bg-panel border-2 border-line shadow-lux px-3 py-2">
      <label className="inline-flex max-w-full flex-wrap items-center gap-2 font-mono text-xs font-black uppercase">
        Show
        <select
          value={activeView}
          onChange={(event) => setView(event.target.value)}
          title="All Clients lists every registration. A Payment Report shows one academic level's packages, payments and balances, like the Overall sheets of the Excel export."
          className="max-w-full border border-line bg-obsidian px-2 py-1.5 text-gold"
        >
          <option value="list">{directoryViews.list}</option>
          {Object.keys(directoryViews).length > 1 && (
            <optgroup label="Payment report by level (like the Overall Excel)">
              {Object.entries(directoryViews).filter(([id]) => id !== 'list')
                .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </optgroup>
          )}
        </select>
      </label>
      <p className="text-[11px] font-sans text-neutral-500">
        {activeView === 'list'
          ? 'Every registration, with its job order, package, balance and status. Search, filter, edit or cancel here.'
          : 'One academic level: each client\'s package, add-ons, payments, refunds and balance, with totals, the same as that level\'s sheet in the Overall Excel.'}
      </p>
      </div>
      <div hidden={activeView !== 'list'}>
        <StudentList {...props} />
      </div>
      {activeView !== 'list' && <StudentOverall key={activeView} {...props} level={activeView} title={directoryViews[activeView]} />}
    </div>
  );
}

const StudentList: React.FC<AdminStudentsTabProps> = ({
  request,
  registrations,
  organizations,
  levels,
  schoolCourses,
  courses,
  packages,
  addOns,
  onUpdateRegistration,
  onCancelRegistration,
  onRestoreRegistration,
  onRetakeStarted,
  accounts,
  savedMismatches,
  onReload,
  onOpenLedger,
}) => {
  const { toast } = useToast();
  const mismatchIds = useMemo(() => new Map(savedMismatches.map((one) => [one.id, one.lines])), [savedMismatches]);
  const figuresOf = (reg: Registration) => accounts.get(reg.id);
  const [retaking, setRetaking] = useState<Registration | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // Quick filter next to the search box: everyone, school clients, walk-ins, or one school.
  const [clientGroupFilter, setClientGroupFilter] = useState('all');
  const [filters, setFilters] = useState<StudentFilters>(emptyFilters);
  const [visibleColumnIds, setVisibleColumnIds] = useState(readColumnPreferences);
  const [editingStudent, setEditingStudent] = useState<Registration | null>(null);
  // After items were added to a numbered job order: offer to print the updated one.
  const [reprint, setReprint] = useState<{ id: string; added: string[] } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(columnStorageKey, JSON.stringify(visibleColumnIds));
    } catch {
      // Column settings remain usable in this session without local storage.
    }
  }, [visibleColumnIds]);

  const levelNames = useMemo(() => new Map(levels.map(({ id, name }) => [id, levelKey(name)])), [levels]);
  const options = useMemo(() => {
    // Academic levels are school-specific records. A level checkbox covers that name across schools.
    const distinctLevels = new Map<string, string>();
    for (const { name } of levels) {
      const key = levelKey(name);
      if (key && !distinctLevels.has(key)) distinctLevels.set(key, name.trim());
    }
    return {
      school: [
        ...organizations.map(({ id, name, code }) => ({ id, label: code ? `${name} (${code})` : name })),
        ...(registrations.some(isWalkIn) ? [{ id: WALKIN_FILTER, label: 'Walk-in clients' }] : []),
      ],
      level: [...distinctLevels].map(([id, label]) => ({ id, label })),
      queue: statusOptions(registrations.map(({ status }) => status)),
      financial: [
        ...statusOptions(registrations.map(({ payment_status }) => payment_status)),
        // Not a payment status: any job order with money given back (cancelled or overpaid).
        ...(registrations.some(isRefunded) ? [{ id: REFUNDED_FILTER, label: 'Refunded (money given back)' }] : []),
        // From the receipts, as in the ledger.
        ...(registrations.some((reg) => (accounts.get(reg.id)?.overpaid ?? 0) > 0) ? [{ id: REFUND_DUE_FILTER, label: 'Refund due (overpaid)' }] : []),
        ...(registrations.some((reg) => (accounts.get(reg.id)?.held ?? 0) > 0) ? [{ id: HELD_FILTER, label: 'Cancelled, money still held' }] : []),
        ...(savedMismatches.length ? [{ id: MISMATCH_FILTER, label: `Saved figures differ from receipts (${savedMismatches.length})` }] : []),
      ],
    };
  }, [levels, organizations, registrations, accounts, savedMismatches]);

  const toggleFilter = (key: StudentFilterKey, id: string) => {
    setFilters((current) => ({
      ...current,
      [key]: current[key].includes(id) ? current[key].filter((item) => item !== id) : [...current[key], id],
    }));
  };

  const toggleColumn = (id: ColumnId) => {
    setVisibleColumnIds((current) => {
      if (!current.includes(id)) return [...current, id];
      return current.length > 1 ? current.filter((item) => item !== id) : current;
    });
  };

  const [deleteModalState, setDeleteModalState] = useState<{
    isOpen: boolean;
    id: string;
    name: string;
    jobOrderNo: string | null;
    paidAmount: number;
  }>({
    isOpen: false,
    id: '',
    name: '',
    jobOrderNo: '',
    paidAmount: 0,
  });

  const promptDeleteStudent = (reg: Registration) => {
    setDeleteModalState({
      isOpen: true,
      id: reg.id,
      name: `${reg.given_name} ${reg.family_name}`,
      jobOrderNo: reg.job_order_no,
      paidAmount: reg.paid_amount || 0,
    });
  };

  const [cancelReason, setCancelReason] = useState('');
  const errorMessage = (err: unknown, fallback: string) => (err && typeof err === 'object' && 'response' in err
    ? (err as { response?: { message?: string } }).response?.message : undefined) || (err instanceof Error ? err.message : fallback);
  const handleRestore = async (reg: Registration) => {
    try {
      await onRestoreRegistration(reg.id);
      toast.success('Registration restored.');
    } catch (err: unknown) {
      toast.error(errorMessage(err, 'Failed to restore the job order'));
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteModalState.id) return;
    // Throwing keeps the confirmation open so the reason can be fixed.
    if (cancelReason.trim().length < 3) {
      toast.error('Write the reason for cancelling (at least 3 characters).');
      throw new Error('A reason is required.');
    }
    try {
      await onCancelRegistration(deleteModalState.id, cancelReason.trim());
      setCancelReason('');
      toast.success('Registration cancelled.');
    } catch (err: unknown) {
      toast.error(errorMessage(err, 'Failed to cancel registration'));
      throw err;
    }
  };

  const filtered = useMemo(() => {
    return registrations.filter((r) => {
      if (!matchesClientGroup(r, clientGroupFilter)) return false;
      if (filters.school.length && !filters.school.includes(isWalkIn(r) ? WALKIN_FILTER : r.organization ?? '')) return false;
      if (filters.level.length && !filters.level.includes(levelNames.get(r.level ?? '') ?? '')) return false;
      if (filters.queue.length && !filters.queue.includes(r.status)) return false;
      if (filters.financial.length) {
        const own = accounts.get(r.id);
        const picked = (id: string) => filters.financial.includes(id);
        if (!picked(r.payment_status)
          && !(picked(REFUNDED_FILTER) && isRefunded(r))
          && !(picked(REFUND_DUE_FILTER) && (own?.overpaid ?? 0) > 0)
          && !(picked(HELD_FILTER) && (own?.held ?? 0) > 0)
          && !(picked(MISMATCH_FILTER) && mismatchIds.has(r.id))) return false;
      }
      // The same search as the ledger, the Cashier and the Photo Floor.
      return matchesClientSearch(r, searchQuery);
    });
  }, [registrations, searchQuery, filters, levelNames, clientGroupFilter, accounts, mismatchIds]);
  const filteredTotals = useMemo(
    () => accountTotals(filtered.flatMap((reg) => accounts.get(reg.id) ?? [])),
    [filtered, accounts],
  );

  const cells = {
    job: (reg: Registration) => (reg.job_order_no
      ? <span className="font-mono font-black text-sm text-red-600">{reg.job_order_no}</span>
      : <span className="text-[10px] font-mono text-neutral-500">Not yet paid</span>),
    student: (reg: Registration) => <>
      <div className="font-bold text-ink">{formatClientName(reg)}</div>
      <div className="text-[10px] text-neutral-500 font-mono">
        {isWalkIn(reg) ? 'Walk-in client' : reg.student_id ? `ID: ${reg.student_id}` : 'No ID recorded'}
      </div>
    </>,
    school: (reg: Registration) => <>
      <div className="font-semibold text-neutral-800">
        {clientGroup(reg) || 'School'}
      </div>
      <div className="text-[10px] text-neutral-500">
        {clientDetail(reg) || 'Degree'}
      </div>
    </>,
    contact: (reg: Registration) => <>
      <div className="font-bold">{reg.section || '—'}</div>
      <div className="text-[10px] text-neutral-500 font-mono">{reg.mobile_number || '—'}{reg.gender ? ` · ${reg.gender === 'male' ? 'Male' : 'Female'}` : ''}</div>
    </>,
    package: (reg: Registration) => {
      const addOns = getRegistrationAddOns(reg.add_ons);
      return (
        <div className="min-w-28">
          <div className="font-bold text-ink">
            {reg.expand?.package?.name || reg.expand?.package?.code || '—'}
          </div>
          <div className="text-[10px] text-neutral-600">
            {reg.expand?.package?.name && reg.expand.package.code ? `${reg.expand.package.code} · ` : ''}
            Billed {formatCurrency(reg.total_amount, { exact: true })}
            {(figuresOf(reg)?.discount ?? 0) > 0 && <> (after {formatCurrency(figuresOf(reg)!.discount / 100, { exact: true })} discount)</>}
          </div>
          {addOns.length > 0 && (
            <RegistrationAddOnsDropdown
              addOns={addOns}
              formatAmount={(amount) => formatCurrency(amount, { exact: true })}
              className="mt-1"
            />
          )}
        </div>
      );
    },
    // From the receipts (accountFigures.ts), so it reads the same as the Settlement & Ledger.
    balance: (reg: Registration) => {
      const own = figuresOf(reg);
      const mismatch = mismatchIds.get(reg.id);
      return <>
      {!own ? <span className="text-neutral-500">—</span>
        : own.balance > 0 ? <span className="text-red-600 font-black">{formatCurrency(own.balance / 100)}</span>
        : own.overpaid > 0 ? <span className="text-red-600 font-black" title="Paid more than the job order total: refund the difference">Refund due {formatCurrency(own.overpaid / 100, { exact: true })}</span>
        : own.held > 0 ? <span className="text-neutral-700" title="Cancelled: money still held until it is refunded">Cancelled · {formatCurrency(own.held / 100, { exact: true })} held</span>
        : own.cancelled ? <span className="text-neutral-500">Cancelled</span>
        : own.net > 0 || own.credit > 0 ? <span className="text-emerald-700">✓ Settled</span>
        : <span className="text-neutral-500">₱0.00</span>}
      {own && own.net > 0 && own.balance > 0 && (
        <div className="text-[10px] font-normal text-neutral-500">Paid {formatCurrency(own.net / 100, { exact: true })}</div>
      )}
      {isRefunded(reg) && (
        <div className="text-[10px] font-bold text-neutral-600" title="Money given back to the client (see Analytics → ledger)">
          Refunded {formatCurrency(reg.refunded_amount ?? 0, { exact: true })}
        </div>
      )}
      {mismatch && <div className="text-[10px] font-bold text-red-600" title={mismatch.join(' · ')}>⚠ Saved figures differ</div>}
    </>;
    },
    status: (reg: Registration) => <RegistrationStatusBadge status={reg.status} />,
    actions: (reg: Registration) => (
      <div className={tableActions + ' justify-end gap-1.5'}>
        {reg.job_order_no && <button
          type="button"
          onClick={() => void import('../../receipts/receiptPdf')
            .then((pdf) => pdf.downloadJobOrderPdfFor(reg, 'Administrator'))
            .catch((err) => { console.error('Failed to generate PDF:', err); toast.error('Could not make the job order PDF.'); })}
          title={isRefunded(reg)
            ? 'Download the signed job order, followed by its refund slips'
            : 'Download the signed job order (claim stub + studio copy)'}
          className="btn-tactile inline-flex items-center gap-1 px-2 py-1 bg-canvas text-ink hover:bg-gold hover:text-on-gold border border-neutral-300 text-[10px] font-bold uppercase cursor-pointer"
        >
          <FileDown className="w-3 h-3 text-gold" />
          <span>PDF</span>
        </button>}
        <button
          type="button"
          onClick={() => onOpenLedger(reg.id)}
          title="Open this client's account in the Settlement & Ledger: payments, refunds, receipts"
          className="btn-tactile inline-flex items-center gap-1 px-2 py-1 bg-canvas text-ink hover:bg-gold hover:text-on-gold border border-neutral-300 text-[10px] font-bold uppercase cursor-pointer"
        >
          <BookOpenCheck className="w-3 h-3 text-gold" />
          <span>Ledger</span>
        </button>
        <RecordActionButton variant="edit" recordName={formatClientName(reg)} onClick={() => setEditingStudent(reg)} />
        {['done_shooting', 'completed', 'ready_for_pickup'].includes(reg.status) && (
          <button
            type="button"
            onClick={() => setRetaking(reg)}
            title="Paid retake: send the client back to the photographers and let them choose again"
            className="btn-tactile inline-flex items-center gap-1 px-2 py-1 bg-canvas text-ink hover:bg-gold hover:text-on-gold border border-neutral-300 text-[10px] font-bold uppercase cursor-pointer"
          >
            <Camera className="w-3 h-3 text-gold" />
            <span>Retake</span>
          </button>
        )}
        {reg.status === 'cancelled' ? (
          <button
            type="button"
            onClick={() => void handleRestore(reg)}
            title={`Restore to "${(reg.status_before_cancel || 'paid').replace(/_/g, ' ')}"${reg.cancel_reason ? ` · cancelled: ${reg.cancel_reason}` : ''}`}
            className="btn-tactile inline-flex items-center gap-1 px-2 py-1 bg-panel text-emerald-700 border border-emerald-600 text-[10px] font-bold uppercase cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Restore</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => promptDeleteStudent(reg)}
            disabled={reg.status === 'released'}
            title={reg.status === 'released' ? 'Released orders cannot be cancelled' : 'Cancel job order'}
            className="btn-tactile p-1 text-red-600 hover:bg-red-50 border border-neutral-300 hover:border-red-600 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:border-neutral-300"
          >
            <Ban className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    ),
  };
  const accessors = {
    job: (reg: Registration) => reg.job_order_no || '',
    student: (reg: Registration) => `${reg.family_name} ${reg.given_name}`,
    school: (reg: Registration) => clientSummary(reg, true),
    contact: (reg: Registration) => `${reg.section || ''} ${reg.mobile_number || ''}`,
    package: (reg: Registration) => reg.expand?.package?.name || reg.expand?.package?.code,
    balance: (reg: Registration) => { const own = figuresOf(reg); return own ? (own.balance || -own.overpaid) : reg.balance; },
    status: (reg: Registration) => reg.status,
  };
  const tableColumns: DataTableColumn<Registration, ColumnId>[] = columns.map(({ id, label, heading, cell }) => ({
    id, header: label, headerClassName: heading, cellClassName: cell, cell: cells[id],
    width: id === 'actions' ? 300 : id === 'job' ? 104 : undefined,
    minWidth: id === 'student' ? 164 : id === 'school' ? 152 : undefined,
    align: id === 'status' ? 'center' : id === 'actions' || id === 'balance' ? 'right' : 'left',
    sortable: id !== 'actions',
    accessor: id === 'actions' ? undefined : accessors[id],
  }));

  return (
    <div className="space-y-6 animate-enter font-mono text-xs">
      <StudentDirectoryFilters
        query={searchQuery}
        onQueryChange={setSearchQuery}
        searchPlaceholder="Search name, JO №, ID, course, school..."
        quickFilter={(
          // Type to find a school when there are many (e.g. "carlos" or "USC").
          <div className="w-full sm:w-80 shrink-0">
            <ClientGroupFilter id="clients-group-filter" value={clientGroupFilter} onChange={setClientGroupFilter}
              registrations={registrations} organizations={organizations} />
          </div>
        )}
        sections={filterSections}
        filters={filters}
        options={options}
        onToggleFilter={toggleFilter}
        onClearFilters={() => setFilters(emptyFilters)}
        columns={columns}
        visibleColumns={visibleColumnIds}
        onToggleColumn={toggleColumn}
        onResetColumns={() => setVisibleColumnIds(defaultColumns)}
      />

      <LedgerCheckBanner mismatches={savedMismatches} checked={registrations.length} onFixed={onReload} />

      {/* Student Roster Table */}
      <DataTable {...request}
        label="Client Registrations"
        rows={filtered}
        columns={tableColumns}
        visibleColumnIds={visibleColumnIds}
        getRowId={(reg) => reg.id}
        defaultSort={{ column: 'student', direction: 'ascending' }}
        headerClassName="uppercase tracking-wider"
        searching={Boolean(searchQuery.trim())}
        filtered={clientGroupFilter !== 'all' || Object.values(filters).some((values) => values.length > 0)}
        emptyMessage="No client registrations yet."
        filteredEmptyMessage="No client registrations match the selected filters."
        toolbar={(<>
          <div className="p-4 border-b-2 border-line flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-gold" />
              <h3 className="font-black text-xs uppercase tracking-wider text-ink">
                Client Registrations
              </h3>
            </div>
            <span className="text-[11px] text-neutral-500 font-bold">
              {request.loading || (request.error && !registrations.length) ? null : <>Showing {filtered.length} of {registrations.length} Clients</>}
            </span>
          </div>
          {!request.loading && <AccountTotalsLine totals={filteredTotals} />}
        </>)}
      />

      {/* Edit Modal */}
      {editingStudent && (
        <EditStudentModal
          registration={editingStudent}
          organizations={organizations}
          courses={courses}
          packages={packages}
          addOnCatalog={addOns}
          academicCatalog={{ levels, schoolCourses }}
          onClose={() => setEditingStudent(null)}
          onSave={async (id, data) => {
            try {
              const before = editingStudent;
              const saved = await onUpdateRegistration(id, data);
              toast.success('Student record updated');
              setEditingStudent(null);
              const added = addedAddOnNames(before.add_ons, saved.add_ons);
              const packageChanged = saved.package !== before.package;
              if (hasPrintedJobOrder(saved) && (added.length || packageChanged)) {
                if (saved.framing_status === 'in_production' && before.framing_status !== 'in_production') {
                  toast.warning(`JO ${saved.job_order_no} moved back to In production for the new item. Mark it ready again in Production & Pickup.`);
                }
                setReprint({ id: saved.id, added: [...added, ...(packageChanged ? [`Package: ${saved.package_snapshot?.name ?? 'changed'}`] : [])] });
              }
            } catch (err: unknown) {
              toast.error(err instanceof Error ? err.message : 'Failed to update student');
            }
          }}
        />
      )}

      {reprint && (
        <UpdatedJobOrderPrompt registrationId={reprint.id} added={reprint.added} cashierName="Administrator" onClose={() => setReprint(null)} />
      )}

      {/* Confirmation Modal */}
      <ConfirmModal
        isOpen={deleteModalState.isOpen}
        title={deleteModalState.jobOrderNo ? `Cancel Job Order № ${deleteModalState.jobOrderNo}` : 'Cancel Registration'}
        message={(
          <div className="space-y-3">
            <p>
              Cancel the job order of {deleteModalState.name}? They are removed from every station queue. The job order and
              its receipts stay on file{deleteModalState.paidAmount > 0
                ? ` (₱${deleteModalState.paidAmount.toLocaleString()} already collected stays on record; if money is given back, record it with Refund in Analytics → ledger)`
                : ''}. You can restore it later with the Restore button.
            </p>
            <label className="block">
              <span className="block font-bold mb-1">Reason <span className="text-red-600">*</span></span>
              <textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} rows={2} maxLength={500}
                placeholder="e.g. Client backed out; school moved the pictorial"
                className="w-full p-2 border border-line bg-panel text-ink" />
            </label>
          </div>
        )}
        confirmText="Cancel Job Order"
        isDestructive={true}
        onConfirm={handleConfirmDelete}
        onClose={() => { setCancelReason(''); setDeleteModalState({ isOpen: false, id: '', name: '', jobOrderNo: '', paidAmount: 0 }); }}
      />

      {retaking && (
        <ReshootModal registration={retaking} onClose={() => setRetaking(null)} onDone={(reg) => {
          setRetaking(null);
          onRetakeStarted(reg.id);
          toast.success(`Paid retake started for ${formatClientName(reg)}. Add the retake fee with Edit (other fees); the cashier collects it.`);
        }} />
      )}
    </div>
  );
};
