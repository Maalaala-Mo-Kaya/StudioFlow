import { CashierMoneyRights } from './CashierMoneyRights';
import type { DataRequestState } from '../../../components/common/DataFeedback';
import React, { useState } from 'react';
import { UserPlus, Eye, EyeOff, KeyRound, Search, Users, ShieldCheck, Check, LayoutGrid, List } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { ListPager } from '../../../components/common/ListPager';
import { usePagedList } from '../../../hooks/usePagedList';
import { useSavedLayout } from '../../../hooks/useSavedLayout';
import { STAFF_ROLES, STAFF_ROLE_ORDER } from '../staffRoles';
import { NewButton, ViewButton } from './CatalogToolbar';
import { RecordActionButton } from '../../../components/common/RecordActionButton';
import { ResetPasswordModal } from './ResetPasswordModal';
import type { StaffUser, StaffRole } from '../../../types';
import { PROTECTED_SYSTEM_USERNAMES } from '../../../constants/studio';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { changeOwnPassword } from './changeOwnPassword';
import { tableActions, DataTable, tableFilterControl, type DataTableColumn } from '../../../components/common/DataTable';

const TAB_KEY = 'studioflow-staff-tab';
const inputClass = 'w-full min-h-11 text-sm px-3.5 py-2 border border-line bg-canvas focus:bg-panel focus-visible:outline-2 focus-visible:outline-gold';
const labelClass = 'block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5';
const actionButton = 'flex min-h-9 items-center justify-center gap-1 border border-line px-2.5 text-xs font-bold hover:bg-gold-wash disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed';

function StatusBadge({ disabled }: { disabled?: boolean }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 border px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
      disabled ? 'border-red-600 text-red-700' : 'border-emerald-600 text-emerald-700'}`}>
      <span aria-hidden="true" className={`size-1.5 rounded-full ${disabled ? 'bg-red-600' : 'bg-emerald-600'}`} />
      {disabled ? 'Disabled' : 'Enabled'}
    </span>
  );
}

interface AdminStaffTabProps {
  request: DataRequestState;
  staffAccounts: StaffUser[];
  staffUsername: string;
  onStaffUsernameChange: (val: string) => void;
  staffPassword: string;
  onStaffPasswordChange: (val: string) => void;
  staffName: string;
  onStaffNameChange: (val: string) => void;
  staffRole: StaffRole;
  onStaffRoleChange: (val: StaffRole) => void;
  /** True when the account was made (the popup then closes). */
  onCreateStaff: (e: React.FormEvent) => Promise<boolean>;
  onDeleteStaff: (id: string, username: string) => void;
  onUpdateStaff: (id: string, changes: Partial<Pick<StaffUser, 'role' | 'disabled'>>) => Promise<void>;
  onResetStaffPassword: (id: string, username: string, password: string) => Promise<void>;
}

export const AdminStaffTab: React.FC<AdminStaffTabProps> = ({
  request,
  staffAccounts,
  staffUsername,
  onStaffUsernameChange,
  staffPassword,
  onStaffPasswordChange,
  staffName,
  onStaffNameChange,
  staffRole,
  onStaffRoleChange,
  onCreateStaff,
  onDeleteStaff,
  onUpdateStaff,
  onResetStaffPassword,
}) => {
  const { user, login } = useAuth();
  const { toast } = useToast();
  const [updating, setUpdating] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [resetTarget, setResetTarget] = useState<StaffUser | null>(null);
  const [tab, setTabState] = useState<'accounts' | 'roles'>(() => (localStorage.getItem(TAB_KEY) === 'roles' ? 'roles' : 'accounts'));
  const setTab = (next: 'accounts' | 'roles') => { localStorage.setItem(TAB_KEY, next); setTabState(next); };
  const [layout, toggleLayout] = useSavedLayout('studioflow-staff-layout');
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  const [viewRole, setViewRole] = useState<StaffRole>('cashier');
  // A role change or a disable waits here for the admin to confirm it.
  const [pending, setPending] = useState<{ account: StaffUser; changes: { role: StaffRole } | { disabled: true } } | null>(null);
  const [roleFilter, setRoleFilter] = useState<StaffRole | ''>('');
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<StaffUser | null>(null);

  async function update(account: StaffUser, changes: Partial<Pick<StaffUser, 'role' | 'disabled'>>) {
    setUpdating(account.id);
    try { await onUpdateStaff(account.id, changes); } finally { setUpdating(''); }
  }

  const query = search.trim().toLowerCase();
  const shown = staffAccounts.filter((account) => (!roleFilter || account.role === roleFilter)
    && (!query || account.username.toLowerCase().includes(query) || (account.name ?? '').toLowerCase().includes(query)));
  const isSelf = (account: StaffUser) => account.id === user?.id;
  const nameOf = (account: StaffUser) => account.name || account.username;
  const pager = usePagedList(shown);

  const create = async (event: React.FormEvent) => {
    setCreating(true);
    try { if (await onCreateStaff(event)) setAdding(false); } finally { setCreating(false); }
  };

  const roleSelect = (account: StaffUser) => (
    <select aria-label={'Role for ' + account.username} value={account.role}
      disabled={isSelf(account) || !!updating}
      title={isSelf(account) ? "You can't change your own role." : undefined}
      onChange={(event) => setPending({ account, changes: { role: event.target.value as StaffRole } })}
      className={`${tableFilterControl} w-full font-bold disabled:opacity-65`}>
      {STAFF_ROLE_ORDER.map((value) => <option key={value} value={value}>{STAFF_ROLES[value].label}</option>)}
    </select>
  );

  const accountLabel = (account: StaffUser) => (
    <span className="flex min-w-0 items-center gap-3">
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center bg-obsidian font-black uppercase text-gold">
        {(account.name || account.username).trim().charAt(0) || '?'}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-bold text-ink">{account.name || account.username}</span>
        <span className="block truncate font-mono text-xs text-gold-soft">
          @{account.username}
          {isSelf(account) && <span className="ml-2 border border-gold px-1 font-sans text-[9px] font-black uppercase text-gold">You</span>}
        </span>
      </span>
    </span>
  );

  const actions = (account: StaffUser) => (
    <div className={tableActions + ' gap-1.5'}>
      <button type="button" disabled={isSelf(account) || !!updating}
        onClick={() => (account.disabled ? void update(account, { disabled: false }) : setPending({ account, changes: { disabled: true } }))}
        className={actionButton}>
        {account.disabled ? 'Enable' : 'Disable'}
      </button>
      <button type="button" disabled={!!updating} onClick={() => setResetTarget(account)}
        title={isSelf(account) ? 'Change your own password' : 'Reset password for @' + account.username} className={actionButton}>
        <KeyRound className="size-3.5" aria-hidden="true" /> {isSelf(account) ? 'My password' : 'Password'}
      </button>
      {!isSelf(account) && !PROTECTED_SYSTEM_USERNAMES.includes(account.username) && (
        <RecordActionButton variant="delete" recordName={`staff account ${account.username}`} onClick={() => setDeleteTarget(account)} />
      )}
    </div>
  );

  const columns: DataTableColumn<StaffUser>[] = [
    { id: 'account', header: 'Account', sortable: true, minWidth: 180, accessor: nameOf, cell: accountLabel },
    { id: 'role', header: 'Role', sortable: true, width: 160, accessor: (account) => STAFF_ROLES[account.role].label, cell: roleSelect },
    { id: 'can', header: 'Can do', minWidth: 160, cell: (account) => <span className="text-neutral-600">{STAFF_ROLES[account.role].summary}</span> },
    { id: 'status', header: 'Status', sortable: true, width: 110, accessor: (account) => account.disabled ? 'Disabled' : 'Enabled',
      cell: (account) => <StatusBadge disabled={account.disabled} /> },
    { id: 'actions', width: 260, header: 'Actions', cell: actions },
  ];

  const card = (account: StaffUser) => (
    <article key={account.id} className={`flex flex-col gap-3 border-2 border-line bg-panel p-3 ${account.disabled ? 'opacity-70' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        {accountLabel(account)}
        <StatusBadge disabled={account.disabled} />
      </div>
      {roleSelect(account)}
      <p className="m-0 text-[11px] text-neutral-600">{STAFF_ROLES[account.role].summary}</p>
      <div className="mt-auto border-t border-line pt-2">{actions(account)}</div>
    </article>
  );

  const tabButton = (id: 'accounts' | 'roles', label: string, Icon: typeof Users, count?: number) => (
    <button type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
      className={`btn-tactile min-h-[46px] flex flex-wrap items-center justify-center gap-2 border text-xs font-black uppercase tracking-wider cursor-pointer ${
        tab === id ? 'bg-obsidian text-gold border-gold' : 'bg-canvas text-neutral-600 border-neutral-300 hover:border-line'
      }`}>
      <Icon className="size-4" aria-hidden="true" /> {label}
      {count !== undefined && <span className="min-w-6 border border-line px-1.5 py-0.5 font-mono text-[11px]">{count}</span>}
    </button>
  );

  const role = STAFF_ROLES[viewRole];
  const people = staffAccounts.filter((account) => account.role === viewRole);
  // What a confirmed change means, in the person's own terms.
  const pendingName = pending ? nameOf(pending.account) : '';
  const newRole = pending && 'role' in pending.changes ? STAFF_ROLES[pending.changes.role] : undefined;

  return (
    <div className="space-y-4 animate-enter">
      <div role="tablist" aria-label="Staff accounts" className="grid grid-cols-2 gap-1.5 border-2 border-line bg-panel p-1.5">
        {tabButton('accounts', 'Accounts', Users, staffAccounts.length)}
        {tabButton('roles', 'Roles & permissions', ShieldCheck)}
      </div>

      {tab === 'accounts' && (
        <div role="tabpanel" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-48 flex-1">
              <span className="sr-only">Search staff</span>
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or username"
                className={`${inputClass} pl-9`} />
            </label>
            <select aria-label="Filter by role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as StaffRole | '')}
              className={`${tableFilterControl} min-h-11 font-bold`}>
              <option value="">All roles</option>
              {STAFF_ROLE_ORDER.map((value) => <option key={value} value={value}>{STAFF_ROLES[value].label}</option>)}
            </select>
            <ViewButton label={layout === 'list' ? 'Card view' : 'List view'} icon={layout === 'list' ? LayoutGrid : List} onClick={toggleLayout} />
            <NewButton label="New account" onClick={() => setAdding(true)} />
          </div>

          {layout === 'list' ? (
            <DataTable {...request} label="Staff accounts" rows={shown} columns={columns} getRowId={(account) => account.id}
              headerClassName="uppercase" filtered={!!roleFilter} searching={!!query}
              emptyMessage="No staff accounts yet. Press New account."
              filteredEmptyMessage="No accounts with this role." searchEmptyMessage="No account matches your search."
              rowClassName={(account) => account.disabled ? 'opacity-70' : ''}
              renderCompactRow={card} />
          ) : (
            <>
              {shown.length
                ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{pager.items.map(card)}</div>
                : <p className="m-0 border border-line bg-panel p-4 text-center text-xs text-neutral-600">No account matches.</p>}
              <ListPager pager={pager} noun="accounts" />
            </>
          )}
        </div>
      )}

      {tab === 'roles' && (
        <div role="tabpanel" className="space-y-3">
          <div role="group" aria-label="Choose a role" className="flex flex-wrap gap-2">
            {STAFF_ROLE_ORDER.map((value) => (
              <button key={value} type="button" aria-pressed={viewRole === value} onClick={() => setViewRole(value)}
                className={`btn-tactile min-h-11 flex-1 cursor-pointer whitespace-nowrap border px-3 text-xs font-black uppercase tracking-wider ${
                  viewRole === value ? 'border-gold bg-gold text-on-gold' : 'border-line bg-panel text-ink hover:bg-gold-wash'
                }`}>{STAFF_ROLES[value].label}</button>
            ))}
          </div>
          <section aria-label={role.label} className="space-y-4 border-2 border-line bg-panel p-4 shadow-lux sm:p-5">
            <div>
              <h3 className="m-0 text-base font-black uppercase tracking-wider text-ink">{role.label}</h3>
              <p className="m-0 mt-1 text-xs text-neutral-600">
                {people.length ? <>{people.length} {people.length === 1 ? 'person' : 'people'}: <strong className="text-ink">{people.map(nameOf).join(', ')}</strong></> : 'No one has this role yet.'}
              </p>
            </div>
            <ul className="m-0 grid list-none gap-x-6 gap-y-2 p-0 sm:grid-cols-2">
              {role.can.map((item) => (
                <li key={item} className="flex items-start gap-2 text-sm text-ink">
                  <Check className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" /> {item}
                </li>
              ))}
            </ul>
            {viewRole === 'cashier' && <CashierMoneyRights />}
          </section>
        </div>
      )}

      {adding && (
        <Modal title="New staff account" subtitle="A login for one person or station." icon={UserPlus} size="lg" busy={creating} onClose={() => setAdding(false)}>
          <form onSubmit={(event) => void create(event)} className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="new-staff-username" className={labelClass}>
                Username <span className="text-red-600">*</span>
              </label>
              <input id="new-staff-username" type="text" required minLength={3} autoComplete="off" spellCheck={false}
                autoCapitalize="off" placeholder="cashier2" value={staffUsername}
                onChange={(e) => onStaffUsernameChange(e.target.value)}
                className={`${inputClass} font-mono font-bold lowercase`} />
            </div>

            <div>
              <label htmlFor="new-staff-name" className={labelClass}>Full name / station label</label>
              <input id="new-staff-name" type="text" placeholder="Maria Santos (Cashier 2)" value={staffName}
                onChange={(e) => onStaffNameChange(e.target.value)} className={`${inputClass} font-semibold`} />
            </div>

            <fieldset className="sm:col-span-2">
              <legend className={labelClass}>Role <span className="text-red-600">*</span></legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {STAFF_ROLE_ORDER.map((value) => (
                  <label key={value} className={`cursor-pointer border p-2.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-gold ${
                    staffRole === value ? 'border-gold bg-gold text-on-gold' : 'border-line bg-canvas text-ink hover:bg-gold-wash'}`}>
                    <input type="radio" name="new-staff-role" value={value} checked={staffRole === value}
                      onChange={() => onStaffRoleChange(value)} className="sr-only" />
                    <span className="block text-xs font-black uppercase tracking-wider">{STAFF_ROLES[value].label}</span>
                    <span className="block text-[11px]">{STAFF_ROLES[value].summary}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="sm:col-span-2 xl:col-span-1">
              <label htmlFor="new-staff-password" className={labelClass}>
                Password (min 8 characters) <span className="text-red-600">*</span>
              </label>
              <div className="relative">
                <input id="new-staff-password" type={showPassword ? 'text' : 'password'} required minLength={8} maxLength={71}
                  autoComplete="new-password" spellCheck={false} autoCapitalize="off" placeholder="••••••••••••"
                  value={staffPassword} onChange={(e) => onStaffPasswordChange(e.target.value)}
                  className={`${inputClass} pr-12 font-mono`} />
                <button type="button" onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex w-11 cursor-pointer items-center justify-center text-neutral-500 hover:text-gold">
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              {staffPassword.length > 0 && staffPassword.length < 8 && (
                <p className="mt-1 text-[11px] text-red-600">{8 - staffPassword.length} more character(s) needed.</p>
              )}
            </div>

            <button type="submit"
              className="btn-tactile min-h-11 w-full cursor-pointer border border-line bg-obsidian py-2.5 text-xs font-black uppercase tracking-widest text-gold sm:col-span-2" disabled={creating}>
              {creating ? 'Creating…' : 'Create account'}
            </button>
          </form>
        </Modal>
      )}

      <ConfirmModal
        isOpen={!!pending}
        title={newRole ? 'Change role' : 'Disable account'}
        message={newRole
          ? <>Change <strong>{pendingName}</strong> from <strong>{STAFF_ROLES[pending!.account.role].label}</strong> to <strong>{newRole.label}</strong>?
            <span className="mt-2 block">Now: {STAFF_ROLES[pending!.account.role].summary}.</span>
            <span className="block">After: {newRole.summary}.</span></>
          : <>Disable <strong>{pendingName}</strong>? They can't sign in until you press Enable.</>}
        confirmText={newRole ? 'Change role' : 'Disable'}
        onConfirm={async () => { if (pending) await update(pending.account, pending.changes); }}
        onClose={() => setPending(null)}
      />

      {resetTarget && (
        <ResetPasswordModal
          username={resetTarget.username}
          own={isSelf(resetTarget)}
          onSubmit={async (password, current) => {
            if (!isSelf(resetTarget)) return onResetStaffPassword(resetTarget.id, resetTarget.username, password);
            try {
              await changeOwnPassword(resetTarget.id, resetTarget.username, current, password, login);
              toast.success('Your password was changed. Use the new one next time you sign in.');
            } catch (error) {
              toast.error(error instanceof Error ? error.message : 'The password could not be changed.');
              throw error;
            }
          }}
          onClose={() => setResetTarget(null)}
        />
      )}

      <ConfirmModal
        isOpen={!!deleteTarget}
        title={`Delete Staff Account: @${deleteTarget?.username ?? ''}`}
        message={`Are you sure you want to permanently delete staff account @${deleteTarget?.username ?? ''}? This user will immediately lose access to their station.`}
        confirmText="Confirm Delete"
        isDestructive={true}
        onConfirm={() => { if (deleteTarget) onDeleteStaff(deleteTarget.id, deleteTarget.username); }}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
};
