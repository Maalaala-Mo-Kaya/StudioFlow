import { CashierMoneyRights } from './CashierMoneyRights';
import type { DataRequestState } from '../../../components/common/DataFeedback';
import React, { useState } from 'react';
import { UserPlus, Eye, EyeOff, KeyRound, Search, ShieldCheck } from 'lucide-react';
import { RecordActionButton } from '../../../components/common/RecordActionButton';
import { ResetPasswordModal } from './ResetPasswordModal';
import type { StaffUser, StaffRole } from '../../../types';
import { PROTECTED_SYSTEM_USERNAMES } from '../../../constants/studio';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { changeOwnPassword } from './changeOwnPassword';
import { tableActions, DataTable, tableFilterControl, type DataTableColumn } from '../../../components/common/DataTable';

const roles: Record<StaffRole, string> = {
  cashier: 'Cashier', photographer: 'Photographer', mua: 'MUA', chooser: 'Chooser', admin: 'Studio Admin',
};

/** What each role opens, shown under the role picker so the admin knows what they are giving. */
const roleAccess: Record<StaffRole, string> = {
  cashier: 'Payments, receipts, add-ons at the counter, expenses and their own day close.',
  photographer: 'The Photo Floor: queue, cameras, shoot review and re-shoots.',
  mua: 'The makeup queue and their own completed services.',
  chooser: 'The Photo Chooser, where clients pick their photos.',
  admin: 'Everything: catalog, clients, money, reports, staff and settings.',
};

const roleOrder = Object.keys(roles) as StaffRole[];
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
  onCreateStaff: (e: React.FormEvent) => void;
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
  const [roleFilter, setRoleFilter] = useState<StaffRole | ''>('');
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<StaffUser | null>(null);

  async function update(account: StaffUser, changes: Partial<Pick<StaffUser, 'role' | 'disabled'>>) {
    setUpdating(account.id);
    try { await onUpdateStaff(account.id, changes); } finally { setUpdating(''); }
  }

  const counts = Object.fromEntries(roleOrder.map((role) => [role, staffAccounts.filter((a) => a.role === role).length])) as Record<StaffRole, number>;
  const disabledCount = staffAccounts.filter((account) => account.disabled).length;
  const query = search.trim().toLowerCase();
  const shown = staffAccounts.filter((account) => (!roleFilter || account.role === roleFilter)
    && (!query || account.username.toLowerCase().includes(query) || (account.name ?? '').toLowerCase().includes(query)));
  const isSelf = (account: StaffUser) => account.id === user?.id;

  const roleSelect = (account: StaffUser) => (
    <select aria-label={'Role for ' + account.username} value={account.role}
      disabled={isSelf(account) || !!updating}
      title={isSelf(account) ? "You can't change your own role." : undefined}
      onChange={(event) => void update(account, { role: event.target.value as StaffRole })}
      className={`${tableFilterControl} w-full font-bold disabled:opacity-65`}>
      {roleOrder.map((value) => <option key={value} value={value}>{roles[value]}</option>)}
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
        onClick={() => void update(account, { disabled: !account.disabled })}
        className={actionButton}>
        {account.disabled ? 'Enable' : 'Disable'}
      </button>
      <button type="button" disabled={!!updating} onClick={() => setResetTarget(account)}
        title={isSelf(account) ? 'Change your own password' : 'Reset password for @' + account.username} className={actionButton}>
        <KeyRound className="size-3.5" aria-hidden="true" /> {isSelf(account) ? 'Change my password' : 'Reset password'}
      </button>
      {!isSelf(account) && !PROTECTED_SYSTEM_USERNAMES.includes(account.username) && (
        <RecordActionButton variant="delete" recordName={`staff account ${account.username}`} onClick={() => setDeleteTarget(account)} />
      )}
    </div>
  );

  const columns: DataTableColumn<StaffUser>[] = [
    { id: 'account', header: 'Account', sortable: true, minWidth: 200, accessor: (account) => account.name || account.username,
      cell: accountLabel },
    { id: 'role', header: 'Role', sortable: true, width: 170, accessor: (account) => roles[account.role], cell: roleSelect },
    { id: 'status', header: 'Status', sortable: true, width: 120, accessor: (account) => account.disabled ? 'Disabled' : 'Enabled',
      cell: (account) => <StatusBadge disabled={account.disabled} /> },
    { id: 'actions', width: 250, header: 'Actions', cell: actions },
  ];

  const filterChip = (value: StaffRole | '', label: string, count: number) => (
    <button key={value || 'all'} type="button" aria-pressed={roleFilter === value} onClick={() => setRoleFilter(value)}
      className={`flex min-h-9 shrink-0 cursor-pointer items-center gap-2 border px-3 text-xs font-black uppercase tracking-wider ${
        roleFilter === value ? 'border-gold bg-gold text-on-gold' : 'border-line bg-panel text-ink hover:bg-gold-wash'}`}>
      {label}
      <span className={`font-mono text-[10px] ${roleFilter === value ? '' : 'text-gold-soft'}`}>{count}</span>
    </button>
  );

  return (
    <div className="space-y-6 animate-enter">
      <CashierMoneyRights />
      {/* Summary: who has which role, plus search and role filter for the list */}
      <section aria-label="Staff by role" className="min-w-0 border-2 border-line bg-panel p-4 shadow-lux sm:p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="m-0 text-sm font-black uppercase tracking-wider text-ink sm:text-base">Staff &amp; Roles</h3>
            <p className="text-xs text-neutral-500">
              {staffAccounts.length} account{staffAccounts.length === 1 ? '' : 's'}
              {disabledCount > 0 && <> · <span className="font-bold text-red-700">{disabledCount} disabled</span></>}
            </p>
          </div>
          <label className="relative w-full sm:w-64">
            <span className="sr-only">Search staff</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or username"
              className={`${inputClass} pl-9`} />
          </label>
        </div>
        <div className="mt-4 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]" role="group" aria-label="Filter by role">
          {filterChip('', 'All', staffAccounts.length)}
          {roleOrder.map((role) => filterChip(role, roles[role], counts[role]))}
        </div>
      </section>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        {/* New account */}
        <section aria-labelledby="new-staff-heading" className="min-w-0 border-2 border-line bg-panel p-4 shadow-lux sm:p-5 xl:sticky xl:top-4">
          <div className="mb-4 flex items-center gap-3 border-b-2 border-line pb-3">
            <div className="flex size-9 shrink-0 items-center justify-center bg-obsidian text-gold">
              <UserPlus className="size-4" aria-hidden="true" />
            </div>
            <div>
              <h3 id="new-staff-heading" className="m-0 text-xs font-black uppercase tracking-wider text-ink sm:text-sm">New staff account</h3>
              <p className="text-[11px] text-neutral-500">A login for one person or station.</p>
            </div>
          </div>

          <form onSubmit={onCreateStaff} className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-1">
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

            <fieldset className="sm:col-span-2 xl:col-span-1">
              <legend className={labelClass}>Role <span className="text-red-600">*</span></legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 xl:grid-cols-2">
                {roleOrder.map((role) => (
                  <label key={role} className={`flex min-h-10 cursor-pointer items-center justify-center border px-2 text-center text-[11px] font-black uppercase tracking-wider has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-gold ${
                    staffRole === role ? 'border-gold bg-gold text-on-gold' : 'border-line bg-canvas text-ink hover:bg-gold-wash'}`}>
                    <input type="radio" name="new-staff-role" value={role} checked={staffRole === role}
                      onChange={() => onStaffRoleChange(role)} className="sr-only" />
                    {roles[role]}
                  </label>
                ))}
              </div>
              <p className="mt-2 border-l-2 border-gold bg-gold-wash px-3 py-2 text-[11px] leading-relaxed text-ink">
                <ShieldCheck className="mr-1 inline size-3.5 align-[-2px] text-gold" aria-hidden="true" />
                {roleAccess[staffRole]}
              </p>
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
              className="btn-tactile min-h-11 w-full cursor-pointer border border-line bg-obsidian py-2.5 text-xs font-black uppercase tracking-widest text-gold sm:col-span-2 xl:col-span-1">
              Create account
            </button>
          </form>
        </section>

        {/* Accounts: table from md up, cards below */}
        <section aria-labelledby="staff-list-heading" className="min-w-0 border-2 border-line bg-panel shadow-lux">
          <div className="flex items-center justify-between gap-3 border-b-2 border-line px-4 py-3 sm:px-5">
            <h3 id="staff-list-heading" className="m-0 text-xs font-black uppercase tracking-wider text-ink sm:text-sm">
              {roleFilter ? roles[roleFilter] + ' accounts' : 'All accounts'}
            </h3>
            <span className="bg-obsidian px-2 py-0.5 font-mono text-[10px] font-bold text-gold">{shown.length}</span>
          </div>
          <DataTable {...request} label="Staff accounts" rows={shown} columns={columns} getRowId={(account) => account.id}
            tableClassName="min-w-[680px]" headerClassName="uppercase"
            filtered={!!roleFilter} searching={!!query}
            emptyMessage="No staff accounts yet. Create one with the form."
            filteredEmptyMessage="No accounts with this role." searchEmptyMessage="No account matches your search."
            rowClassName={(account) => account.disabled ? 'opacity-70' : ''}
            renderCompactRow={(account) => (
              <article className={`space-y-3 border border-line bg-canvas p-3 ${account.disabled ? 'opacity-70' : ''}`}>
                <div className="flex items-start justify-between gap-2">
                  {accountLabel(account)}
                  <StatusBadge disabled={account.disabled} />
                </div>
                {roleSelect(account)}
                {actions(account)}
              </article>
            )} />
        </section>
      </div>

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
