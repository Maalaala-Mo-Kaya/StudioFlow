import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ClientResponseError } from 'pocketbase';
import { pb } from '../../db/pocketbase';
import { coalesce, mountSubscription, useRealtimeClient } from '../../hooks/useRealtimeClient';
import { useToast } from '../../context/ToastContext';
import type {
  Organization, Level, Course, SchoolCourse, AssignSchoolCourse, Package, AddOn,
  Registration, MasterListItem, CatalogItem, CatalogItemInput, ItemPackage, PackageStructure, StaffUser, StaffRole, RevenueCategory,
  ProductionStatus, ProductionUpdateResult, PhotoStatus, PaymentRecord, RefundRecord, VoidedRefundRecord,
} from '../../types';
import { exportRegistrationsToCsv, type RosterImportResult, type RosterImportRow } from '../../utils/csv';
import { PROTECTED_SYSTEM_USERNAMES } from '../../constants/studio';
import { ADMIN_TABS } from './adminMenu';
import { overviewMetrics } from './overviewMetrics';
import { accountFigures, receiptsByOrder, savedMismatch } from './accountFigures';
import { refreshClientDocuments } from '../receipts/clientDocuments';
import type { DateRange, OverallScope, StudentExcelData } from './studentExcel';
import type { BalanceOptions } from './balanceSheet';
import type { RegistrationEdits } from './components/EditStudentModal';
import type { DraftAddOn, DraftPackage } from './catalogImport/catalogParser';
import type { PhotoDraft } from '../../utils/packagePhotos';
import type { CatalogBackup } from './catalogBackup';
import { saveCatalogDrafts } from './catalogImport/saveCatalog';

export type PackageKind = 'school' | 'walkin' | 'both';

/** What the package builder (③) saves. */
export interface PackageBuilderData {
  code: string;
  name: string;
  amount: number;
  photo_selection_limit: number;
  requires_mua: boolean;
  free_add_ons: string[];
  client_kind: PackageKind;
  /** School level kinds it is for ([] = every level). */
  levels: string[];
  schools: string[];
  revenue_category: RevenueCategory | '';
  /** The kiosk line under the price; empty shows "with <frame>". */
  tagline: string;
  structure: PackageStructure;
  /** Photos in the order to show them (the first is the cover); new ones are uploaded on save. */
  photos: PhotoDraft[];
}

/** Body of POST /api/studioflow/refunds. clientKey makes a retried request return the same refund. */
export interface RefundRequest {
  registrationId: string;
  amount: number;
  method: RefundRecord['method'];
  reason: string;
  clientKey: string;
}

export type AdminTab = 'metrics' | 'orgs' | 'packages' | 'roster' | 'staff' | 'framing' | 'students' | 'workflow' | 'camera' | 'clients' | 'catalog-import' | 'ledger' | 'expenses' | 'qr-codes' | 'owner' | 'devcon' | 'edits' | 'storage' | 'activity';

const excelUnavailable = 'The connected PocketBase server did not return an Excel report. Restart it with the latest StudioFlow hooks and migrations, then try again.';

export function useAdminData() {
  const { toast } = useToast();
  // The open page is kept on this device, so a refresh comes back to it.
  const [activeTab, setActiveTabState] = useState<AdminTab>(() => {
    try {
      const saved = localStorage.getItem('studioflow-admin-tab') as AdminTab | null;
      return saved && ADMIN_TABS.includes(saved) ? saved : 'metrics';
    } catch { return 'metrics'; }
  });
  const setActiveTab = useCallback((tab: AdminTab) => {
    setActiveTabState(tab);
    try { localStorage.setItem('studioflow-admin-tab', tab); } catch { /* this visit only */ }
  }, []);

  // Master Data
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const loadGeneration = useRef(0);
  const [request, setRequest] = useState({ ready: false, pending: true, error: '' });
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [levels, setLevels] = useState<Level[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [schoolCourses, setSchoolCourses] = useState<SchoolCourse[]>([]);
  const [courseCatalogStatus, setCourseCatalogStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [packages, setPackages] = useState<Package[]>([]);
  const [addOns, setAddOns] = useState<AddOn[]>([]);
  const [masterList, setMasterList] = useState<MasterListItem[]>([]);
  const [staffAccounts, setStaffAccounts] = useState<StaffUser[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [voidedRefunds, setVoidedRefunds] = useState<VoidedRefundRecord[]>([]);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Form States
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgCode, setNewOrgCode] = useState('');

  // The package builder: ① single items and ② saved poses (item_packages; admin only).
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [itemPackages, setItemPackages] = useState<ItemPackage[]>([]);

  // Roster CSV Upload State
  const [csvText, setCsvText] = useState('');
  const [rosterOrgId, setRosterOrgId] = useState('');

  // New Staff Account State
  const [staffUsername, setStaffUsername] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [staffName, setStaffName] = useState('');
  const [staffRole, setStaffRole] = useState<StaffRole>('cashier');

  const loadAllData = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setRequest((current) => ({ ...current, pending: true, error: '' }));
    try {
      const [regsRes, orgsRes, levelsRes, coursesRes, schoolCoursesRes, pkgsRes, addonsRes, rosterRes, usersRes, paymentsRes, refundsRes, itemsRes, setsRes] =
        await Promise.all([
          pb.collection('registrations').getFullList<Registration>({
            sort: '-created',
            expand: 'organization,level,course,package,session_type',
            requestKey: null,
          }),
          pb.collection('organizations').getFullList<Organization>({ requestKey: null }),
          pb.collection('levels').getFullList<Level>({ requestKey: null }),
          pb.collection('courses').getFullList<Course>({ requestKey: null }),
          pb.collection('school_courses').getFullList<SchoolCourse>({ requestKey: null }),
          pb.collection('packages').getFullList<Package>({ requestKey: null }),
          pb.collection('add_ons').getFullList<AddOn>({ requestKey: null }),
          pb.collection('master_lists').getFullList<MasterListItem>({ requestKey: null }),
          pb.collection('users').getFullList<StaffUser>({ requestKey: null }),
          pb.collection('payments').getFullList<PaymentRecord>({ sort: 'created', requestKey: null }),
          // An older server without the refunds collection: treat as no refunds.
          pb.collection('refunds').getFullList<RefundRecord>({ sort: 'created', requestKey: null }).catch((error: unknown) => {
            if (error instanceof ClientResponseError && error.status === 404) return [];
            throw error;
          }),
          pb.collection('catalog_items').getFullList<CatalogItem>({ sort: 'name', requestKey: null }),
          pb.collection('item_packages').getFullList<ItemPackage>({ sort: 'name', requestKey: null }),
        ]);

      if (generation !== loadGeneration.current) return;
      setRegistrations(regsRes);
      setOrganizations(orgsRes);
      setLevels(levelsRes);
      setCourses(coursesRes);
      setSchoolCourses(schoolCoursesRes);
      setCourseCatalogStatus('ready');
      setPackages(pkgsRes);
      setAddOns(addonsRes);
      setCatalogItems(itemsRes);
      setItemPackages(setsRes);
      setMasterList(rosterRes);
      setStaffAccounts(usersRes);
      setPayments(paymentsRes);
      setRefunds(refundsRes);
      // Only listed under a client's refunds; a server not yet restarted has no such collection.
      setVoidedRefunds(await pb.collection('voided_refunds').getFullList<VoidedRefundRecord>({ sort: 'voided_at', requestKey: null }).catch(() => []));
      setRosterOrgId((current) => current === 'unassigned' || orgsRes.some((org) => org.id === current)
        ? current : orgsRes[0]?.id ?? 'unassigned');
      setRequest({ ready: true, pending: false, error: '' });
    } catch (err) {
      if (generation !== loadGeneration.current) return;
      setRequest((current) => ({ ...current, pending: false, error: 'Could not load the latest admin records.' }));
      setCourseCatalogStatus((status) => status === 'ready' ? status : 'error');
      console.error('Failed to load admin data:', err);
    }
  }, []);

  const live = useRealtimeClient();
  useEffect(() => {
    void loadAllData();
    // A burst of live events (one payment changes the payment and its job order) reloads once.
    const reload = coalesce(loadAllData);
    const stops = ['registrations', 'packages', 'payments', 'refunds'].map((name) =>
      mountSubscription((listener) => live.collection(name).subscribe('*', listener), reload));
    stops.push(mountSubscription((listener) => live.realtime.subscribe('studioflow-registration-deleted', listener), reload));
    return () => {
      loadGeneration.current += 1;
      reload.cancel();
      stops.forEach((stop) => stop());
    };
  }, [live, loadAllData]);

  // Metrics Calculations
  // All-time figures (the Overview tab can also show today or this month).
  const metrics = useMemo(() => overviewMetrics(registrations, payments, refunds), [registrations, payments, refunds]);
  // Each client's account from their receipts (the Clients Directory and the ledger show the same
  // figures), and the job orders whose saved paid / refunded / balance differ from them.
  const { accounts, savedMismatches } = useMemo(() => {
    const receipts = receiptsByOrder(payments, refunds);
    const byId = new Map(registrations.map((reg) => {
      const own = receipts.get(reg.id);
      return [reg.id, accountFigures(reg, own?.payments, own?.refunds)] as const;
    }));
    const differ = registrations.flatMap((reg) => {
      const lines = savedMismatch(reg, byId.get(reg.id)!);
      return lines.length ? [{ id: reg.id, label: `JO ${reg.job_order_no || '(none)'} ${reg.family_name}, ${reg.given_name}`, lines }] : [];
    });
    return { accounts: byId, savedMismatches: differ };
  }, [registrations, payments, refunds]);

  // Add Organization. Returns the new school's id so the Schools tab can select it.
  const handleAddOrg = async (e: React.FormEvent): Promise<string | undefined> => {
    e.preventDefault();
    const name = newOrgName.trim();
    if (!name) return undefined;
    try {
      const created = await pb.collection('organizations').create<Organization>({
        name,
        code: newOrgCode.trim().toUpperCase(),
        is_active: true,
      });
      setNewOrgName('');
      setNewOrgCode('');
      await loadAllData();
      toast.success(`School "${name}" registered. Now add its levels and courses.`);
      return created.id;
    } catch (err) {
      console.error('Failed to add organization:', err);
      toast.error(err instanceof Error && err.message ? err.message : 'Failed to register the school.');
      return undefined;
    }
  };

  /** ③ Saves a package from the builder: its details plus the structure the server renders. */
  const handleSavePackage = async (id: string | null, data: PackageBuilderData) => {
    const body = {
      code: data.code.trim().toUpperCase(),
      name: data.name.trim(),
      amount: Number(data.amount),
      photo_selection_limit: Math.max(0, Math.floor(data.photo_selection_limit || 0)),
      requires_mua: data.requires_mua,
      free_add_ons: data.free_add_ons,
      client_kind: data.client_kind,
      levels: data.client_kind === 'walkin' ? [] : data.levels,
      schools: data.client_kind === 'walkin' ? [] : data.schools,
      revenue_category: data.revenue_category,
      tagline: data.tagline.trim(),
      structure: data.structure,
    };
    const kept = data.photos.flatMap((photo) => (photo.kind === 'saved' ? [photo.name] : []));
    // Removed and reordered saved photos go with the details (an update keeps only the names sent).
    let saved = id
      ? await pb.collection('packages').update<Package>(id, { ...body, photos: kept })
      : await pb.collection('packages').create<Package>({ ...body, is_active: true });
    try {
      const added = data.photos.flatMap((photo) => (photo.kind === 'new' ? [photo] : []));
      if (added.length) {
        const form = new FormData();
        for (const photo of added) form.append('photos+', photo.file);
        const before = new Set(saved.photos ?? []);
        saved = await pb.collection('packages').update<Package>(saved.id, form);
        // New files are appended in upload order; put every photo where the admin placed it.
        const uploaded = (saved.photos ?? []).filter((name) => !before.has(name));
        let next = 0;
        const order = data.photos.map((photo) => (photo.kind === 'saved' ? photo.name : uploaded[next++])).filter(Boolean);
        if (order.join('|') !== (saved.photos ?? []).join('|')) {
          await pb.collection('packages').update(saved.id, { photos: order });
        }
      }
    } catch (err) {
      await loadAllData();
      const reason = err instanceof Error ? err.message : 'unknown error';
      throw new Error(`The package was saved, but its photos could not be uploaded (${reason}). Open it again and add them.`);
    }
    await loadAllData();
  };

  /** ① Single items. */
  /**
   * Saves a single item, then reads it back from the database and checks that what was sent is
   * what is stored (name, kind, price, client type, kiosk switch). An item sold at the kiosk is
   * sold through its linked add-on, so that add-on's price and switch are checked too. Throws a
   * clear error when anything differs; returns the item as stored.
   */
  const handleSaveCatalogItem = async (id: string | null, data: CatalogItemInput) => {
    const written = id
      ? await pb.collection('catalog_items').update<CatalogItem>(id, data)
      : await pb.collection('catalog_items').create<CatalogItem>({ amount: 0, is_active: false, ...data });
    try {
      const stored = await pb.collection('catalog_items').getOne<CatalogItem>(written.id, { requestKey: null });
      const cents = (value: unknown) => Math.round(Number(value || 0) * 100);
      const peso = (value: unknown) => `₱${(cents(value) / 100).toFixed(2)}`;
      const problems: string[] = [];
      if (data.required_photographers && [...(stored.required_photographers || [])].sort().join() !== [...data.required_photographers].sort().join()) {
        problems.push('the required photographers differ');
      }
      if (data.name !== undefined && stored.name !== data.name.trim().replace(/\s+/g, ' ')) problems.push(`the name is "${stored.name}"`);
      if (data.category !== undefined && stored.category !== data.category) problems.push(`the kind is ${stored.category}`);
      if (data.amount !== undefined && cents(stored.amount) !== cents(data.amount)) problems.push(`the price is ${peso(stored.amount)}, not ${peso(data.amount)}`);
      if (data.client_kind !== undefined && (stored.client_kind || 'both') !== data.client_kind) problems.push(`it is offered to ${stored.client_kind || 'both'}`);
      if (data.is_active !== undefined && !!stored.is_active !== data.is_active) problems.push(stored.is_active ? 'it is still sold at the kiosk' : 'it is not sold at the kiosk');
      // The kiosk sells it as its linked add-on: that is the price clients are charged.
      const linked = await pb.collection('add_ons').getFirstListItem<AddOn>(pb.filter('catalog_item = {:id}', { id: stored.id }), { requestKey: null })
        .catch(() => null);
      if (stored.is_active && !linked) problems.push('its kiosk listing is missing');
      if (linked && cents(linked.amount) !== cents(stored.amount)) problems.push(`the kiosk charges ${peso(linked.amount)} instead of ${peso(stored.amount)}`);
      if (linked && !!linked.is_active !== !!stored.is_active) problems.push(linked.is_active ? 'the kiosk still lists it' : 'the kiosk does not list it');
      if (problems.length) {
        throw new Error(`"${stored.name}" was sent, but the database shows that ${problems.join('; ')}. Reload and check it again.`);
      }
      return stored;
    } finally {
      await loadAllData();
    }
  };
  const handleDeleteCatalogItem = async (id: string) => {
    await pb.collection('catalog_items').delete(id);
    await loadAllData();
  };

  /** ② Saved poses (templates): single items with quantities. */
  const handleSaveItemPackage = async (id: string | null, data: { name: string; items: ItemPackage['items'] }) => {
    const saved = id
      ? await pb.collection('item_packages').update<ItemPackage>(id, data)
      : await pb.collection('item_packages').create<ItemPackage>({ ...data, is_active: true });
    await loadAllData();
    return saved;
  };
  const handleDeleteItemPackage = async (id: string) => {
    await pb.collection('item_packages').delete(id);
    await loadAllData();
  };

  // Import Roster
  const handleImportRoster = async (organization: string, rows: RosterImportRow[]): Promise<RosterImportResult> => {
    const result: RosterImportResult = { saved: 0, rejected: [] };
    for (const row of rows) {
      if (row.error) {
        result.rejected.push({ row, message: row.error });
        continue;
      }
      try {
        await pb.collection('master_lists').create({ organization, ...row.fields });
        result.saved++;
      } catch (error) {
        const details = error instanceof ClientResponseError ? error.response.data : undefined;
        const labels: Record<string, string> = {
          full_name: 'Full Name', student_id: 'Student ID', section: 'Section',
          email: 'Email', mobile_number: 'Mobile', organization: 'School',
        };
        const message = Object.entries(details ?? {}).map(([field, detail]) =>
          `${labels[field] ?? field}: ${(detail as { message?: string }).message ?? 'Check this field.'}`).join(' ');
        result.rejected.push({ row, message: message || 'The row could not be saved. Check the connection and try again.' });
      }
    }
    if (result.saved) await loadAllData();
    return result;
  };

  // Create Staff Account
  const handleCreateStaff = async (e: React.FormEvent): Promise<boolean> => {
    e.preventDefault();
    const cleanUsername = staffUsername.trim().toLowerCase().replace(/[^a-z0-9._]/g, '');

    if (!cleanUsername || cleanUsername.length < 3) {
      toast.error('Username must be at least 3 characters and contain only letters, numbers, dots, or underscores.');
      return false;
    }

    if (!staffPassword || staffPassword.length < 8) {
      toast.error('Password must be at least 8 characters long.');
      return false;
    }

    // Pre-check for duplicate username
    if (staffAccounts.some((a) => a.username.toLowerCase() === cleanUsername)) {
      toast.error(`Username "${cleanUsername}" is already in use by an active staff account.`);
      return false;
    }

    try {
      await pb.collection('users').create({
        username: cleanUsername,
        email: `${cleanUsername}@hilightstudio.com`,
        password: staffPassword,
        passwordConfirm: staffPassword,
        name: staffName.trim() || cleanUsername,
        role: staffRole,
      });

      setStaffUsername('');
      setStaffPassword('');
      setStaffName('');
      toast.success(`Provisioned ${staffRole.toUpperCase()} account "${cleanUsername}"!`);
      loadAllData();
      return true;
    } catch (err: unknown) {
      console.error('Failed to create staff account:', err);
      let errorMsg = 'Failed to create staff account.';
      if (typeof err === 'object' && err !== null) {
        const anyErr = err as {
          response?: { data?: Record<string, { message?: string }> };
          message?: string;
        };
        if (anyErr.response?.data && Object.keys(anyErr.response.data).length > 0) {
          const details = Object.entries(anyErr.response.data)
            .map(([field, errObj]) => `${field}: ${errObj?.message || JSON.stringify(errObj)}`)
            .join('; ');
          errorMsg = `Validation failed — ${details}`;
        } else if (anyErr.message) {
          errorMsg = anyErr.message;
        }
      }
      toast.error(errorMsg);
      return false;
    }
  };

  const handleUpdateStaff = async (id: string, changes: Partial<Pick<StaffUser, 'role' | 'disabled'>>) => {
    try {
      const updated = await pb.collection('users').update<StaffUser>(id, changes);
      setStaffAccounts((accounts) => accounts.map((account) => account.id === id ? updated : account));
      toast.success('Staff account updated.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to update staff account.');
    }
  };

  // Throws on failure so the reset dialog stays open for another try.
  const handleResetStaffPassword = async (id: string, username: string, password: string) => {
    if (password.length < 8) {
      toast.error('Password must be at least 8 characters long.');
      throw new Error('Password too short');
    }
    try {
      // Admins hold the users manageRule, so no oldPassword is needed. PocketBase
      // rotates the account's tokenKey, which signs that user out everywhere.
      await pb.collection('users').update(id, { password, passwordConfirm: password });
      toast.success(`Password reset for @${username}. They must log in again.`);
    } catch (error) {
      const data = (error as { response?: { data?: Record<string, { message?: string }> } })?.response?.data;
      const detail = data && Object.values(data).map((field) => field?.message).filter(Boolean).join('; ');
      toast.error(detail || (error instanceof Error ? error.message : 'Failed to reset password.'));
      throw error;
    }
  };

  const handleDeleteStaff = async (id: string, username: string) => {
    if ((PROTECTED_SYSTEM_USERNAMES as readonly string[]).includes(username)) {
      toast.error('Default system role accounts cannot be deleted.');
      return;
    }
    try {
      await pb.collection('users').delete(id);
      toast.success(`Staff user @${username} deleted.`);
      loadAllData();
    } catch (err) {
      console.error('Failed to delete staff:', err);
      toast.error('Failed to delete staff user.');
    }
  };

  /** Sets the production status of one or many job orders (server skips orders it cannot change). */
  const handleSetProductionStatus = async (ids: string[], status: ProductionStatus) => {
    try {
      const result = await pb.send<ProductionUpdateResult>('/api/studioflow/production-status', {
        method: 'POST', body: { ids, status },
      });
      const { skipped } = result;
      const notes = [
        skipped.notShot && `${skipped.notShot} not photographed yet`,
        skipped.unpaid && `${skipped.unpaid} unpaid`,
        skipped.released && `${skipped.released} already released`,
        skipped.cancelled && `${skipped.cancelled} cancelled`,
        skipped.missing && `${skipped.missing} no longer exist`,
      ].filter(Boolean);
      const message = ids.length === 1 && !notes.length
        ? 'Production status updated.'
        : `${result.updated} job order${result.updated === 1 ? '' : 's'} updated`
          + (result.unchanged ? `, ${result.unchanged} already set` : '')
          + (notes.length ? `. Skipped: ${notes.join(', ')}.` : '.');
      if (notes.length && !result.updated) toast.error(message);
      else toast.success(message);
      await loadAllData();
    } catch (err) {
      console.error('Failed to update production status:', err);
      toast.error('Failed to update production status: ' + (err instanceof Error ? err.message : 'Unknown error'));
    }
  };

  const handleUpdatePhotoStatus = async (id: string, photoStatus: PhotoStatus) => {
    try {
      await pb.collection('registrations').update(id, {
        photo_status: photoStatus,
      });
      toast.success('Photo production status updated.');
      loadAllData();
    } catch (err) {
      console.error('Failed to update photo status:', err);
      toast.error('Failed to update photo status.');
    }
  };

  // --- Organization & Course Mutations (T018, T019) ---
  const handleUpdateOrg = async (id: string, name: string, code: string, askLook: boolean, ownOnly: boolean) => {
    try {
      await pb.collection('organizations').update(id, {
        name: name.trim(),
        code: code.trim().toUpperCase(),
        makeup_look_off: !askLook,
        own_packages_only: ownOnly,
      });
      toast.success('Organization updated.');
      loadAllData();
    } catch (err) {
      console.error('Failed to update organization:', err);
      toast.error('Failed to update organization.');
    }
  };

  const handleToggleOrgActive = async (id: string, current: boolean) => {
    try {
      await pb.collection('organizations').update(id, { is_active: !current });
      loadAllData();
    } catch (err) {
      console.error('Failed to toggle organization status:', err);
    }
  };

  const handleDeleteOrg = async (id: string) => {
    try {
      await pb.collection('organizations').delete(id);
      toast.success('Organization deleted.');
      loadAllData();
    } catch (err) {
      console.error('Failed to delete organization:', err);
      toast.error('Failed to delete organization.');
    }
  };

  const handleAddCourse = async (assignment: AssignSchoolCourse) => {
    await pb.send('/api/studioflow/school-courses', {
      method: 'POST',
      body: assignment,
    });
    await loadAllData();
  };

  const handleUpdateCourse = async (id: string, name: string, code: string) => {
    await pb.collection('courses').update(id, {
      name: name.trim(),
      code: code.trim().toUpperCase(),
    });
    await loadAllData();
  };

  const handleRemoveCourse = async (assignmentId: string) => {
    await pb.collection('school_courses').delete(assignmentId);
    await loadAllData();
  };

  const handleRemoveLevel = async (levelId: string) => {
    await pb.send(`/api/studioflow/levels/${encodeURIComponent(levelId)}/remove`, { method: 'POST' });
    await loadAllData();
  };

  /** A level with no courses is added on its own (others are made with their first course). */
  const handleAddLevel = async (schoolId: string, name: string) => {
    const level = await pb.send<Level>('/api/studioflow/levels', { method: 'POST', body: { schoolId, name } });
    await loadAllData();
    return level.id;
  };

  const handleSetLevel = async (levelId: string, changes: { noCourse?: boolean; sections?: string[] }) => {
    await pb.send(`/api/studioflow/levels/${encodeURIComponent(levelId)}/settings`, { method: 'POST', body: changes });
    await loadAllData();
  };

  /** The sections of a course at a school and level (the kiosk lists them; FOR EDITS files by them). */
  const handleSetCourseSections = async (assignmentId: string, sections: string[]) => {
    await pb.send(`/api/studioflow/school-courses/${encodeURIComponent(assignmentId)}/sections`, { method: 'POST', body: { sections } });
    await loadAllData();
  };

  // --- Package & Add-on Mutations (T020) ---

  const handleTogglePackageActive = async (id: string, current: boolean) => {
    try {
      await pb.collection('packages').update(id, { is_active: !current });
      toast.success(`Package ${!current ? 'activated' : 'deactivated'}.`);
      loadAllData();
    } catch (err) {
      console.error('Failed to toggle package:', err);
      toast.error('Failed to toggle package status.');
    }
  };

  const handleDeletePackage = async (id: string) => {
    try {
      await pb.collection('packages').delete(id);
      toast.success('Package deleted.');
      loadAllData();
    } catch (err) {
      console.error('Failed to delete package:', err);
      toast.error(err instanceof Error && err.message ? err.message : 'Failed to delete package.');
    }
  };

  const handleAddAddOn = async (
    name: string, code: string, amount: number, requiresMua: boolean,
    clientKind: PackageKind, revenueCategory: RevenueCategory | '', defaultWhenNoMua: boolean, levels: string[] = [],
    studioShare = 0, counterPriced = false, schools: string[] = [], gender: 'male' | 'female' | 'both' = 'both',
  ) => {
    if (!name.trim()) return;
    try {
      await pb.collection('add_ons').create({
        name: name.trim(),
        code: code.trim().toUpperCase(),
        amount: Number(amount),
        requires_mua: requiresMua,
        client_kind: clientKind,
        revenue_category: revenueCategory,
        default_when_no_mua: defaultWhenNoMua,
        levels,

        schools,
        gender: revenueCategory === 'mua' || defaultWhenNoMua ? gender : 'both',
        studio_share: revenueCategory === 'mua' ? Number(studioShare) || 0 : 0,
        counter_priced: revenueCategory === 'studio' && counterPriced,
        is_active: true,
      });
      loadAllData();
    } catch (err) {
      console.error('Failed to add add-on:', err);
      throw err;
    }
  };

  const handleUpdateAddOn = async (
    id: string,
    name: string,
    code: string,
    amount: number,
    requiresMua: boolean,
    clientKind: PackageKind,
    revenueCategory: RevenueCategory | '',
    defaultWhenNoMua: boolean,
    levels: string[] = [],
    studioShare = 0,
    counterPriced = false,
    schools: string[] = [],
    gender: 'male' | 'female' | 'both' = 'both',
  ) => {
    try {
      await pb.collection('add_ons').update(id, {
        name: name.trim(),
        code: code.trim().toUpperCase(),
        amount: Number(amount),
        requires_mua: requiresMua,
        client_kind: clientKind,
        revenue_category: revenueCategory,
        default_when_no_mua: defaultWhenNoMua,
        levels,

        schools,
        gender: revenueCategory === 'mua' || defaultWhenNoMua ? gender : 'both',
        studio_share: revenueCategory === 'mua' ? Number(studioShare) || 0 : 0,
        counter_priced: revenueCategory === 'studio' && counterPriced,
      });
      loadAllData();
    } catch (err) {
      console.error('Failed to update add-on:', err);
      throw err;
    }
  };

  const handleToggleAddOnActive = async (id: string, current: boolean) => {
    try {
      await pb.collection('add_ons').update(id, { is_active: !current });
      toast.success(`Add-on ${!current ? 'activated' : 'deactivated'}.`);
      loadAllData();
    } catch (err) {
      console.error('Failed to toggle add-on:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to toggle add-on status.');
    }
  };

  const handleDeleteAddOn = async (id: string) => {
    try {
      await pb.collection('add_ons').delete(id);
      toast.success('Add-on deleted.');
      loadAllData();
    } catch (err) {
      console.error('Failed to delete add-on:', err);
      toast.error(err instanceof Error && err.message ? err.message : 'Failed to delete add-on.');
    }
  };

  /**
   * Saves the packages and add-ons reviewed in Import Catalog. Each one is created active, so the
   * kiosk and cashier offer it right away. Returns the drafts that could not be saved, with the reason.
   */
  const handleImportCatalog = async (packagesToSave: DraftPackage[], addOnsToSave: DraftAddOn[]) => {
    const result = await saveCatalogDrafts(pb, packagesToSave, addOnsToSave);
    await loadAllData();
    return result;
  };

  /** Restores the catalog copy inside an exported price list (catalogBackup.ts). */
  const handleRestoreCatalog = async (backup: CatalogBackup, update: boolean, onProgress: (label: string, fraction: number) => void,
    replacements: ReadonlyMap<string, string>) => {
    try {
      const { restoreCatalog } = await import('./catalogBackup');
      return await restoreCatalog(pb, backup, update, onProgress, replacements);
    } finally {
      await loadAllData();
    }
  };

  // --- Master Roster Mutations (T021, T022) ---
  const handleDeleteMasterListItem = async (id: string) => {
    try {
      await pb.collection('master_lists').delete(id);
      toast.success('Roster item deleted.');
      loadAllData();
    } catch (err) {
      console.error('Failed to delete roster item:', err);
      toast.error('Failed to delete roster item.');
    }
  };

  const handleClearMasterList = async (orgId: string) => {
    try {
      const items = await pb.collection('master_lists').getFullList({
        filter: pb.filter('organization = {:orgId}', { orgId }),
        requestKey: null,
      });
      for (const item of items) {
        await pb.collection('master_lists').delete(item.id);
      }
      toast.success('Organization master list cleared.');
      loadAllData();
    } catch (err) {
      console.error('Failed to clear master list:', err);
      toast.error('Failed to clear master list.');
    }
  };

  // --- Student Registration Mutations (T028) ---
  // After each change below, the PDF copies in the client's folder (RECEIPTS\) are redrawn in the background.
  const refreshDocuments = (registrationId: string) => refreshClientDocuments(registrationId, toast.warning);

  const handleUpdateRegistration = async (id: string, data: RegistrationEdits) => {
    const saved = await pb.collection('registrations').update<Registration>(id, data);
    refreshDocuments(id);
    loadAllData();
    return saved;
  };

  // Cancelling keeps the job order and its payment records for the ledger and receipt trail.
  // The caller shows the success or error toast.
  // Voids, refunds, cancellations and restores go through server routes that record who, when and why.
  const handleCancelRegistration = async (id: string, reason: string) => {
    await pb.send(`/api/studioflow/registrations/${id}/cancel`, { method: 'POST', body: { reason } });
    refreshDocuments(id);
    await loadAllData();
  };
  // After a paid retake (the popup calls the server route itself): refresh the order and its documents.
  const handleRetakeStarted = (id: string) => {
    refreshDocuments(id);
    void loadAllData();
  };
  const handleRestoreRegistration = async (id: string) => {
    await pb.send(`/api/studioflow/registrations/${id}/restore`, { method: 'POST' });
    refreshDocuments(id);
    await loadAllData();
  };
  const handleVoidPayment = async (paymentId: string, reason: string) => {
    const voided = await pb.send<PaymentRecord>(`/api/studioflow/payments/${paymentId}/void`, { method: 'POST', body: { reason } });
    refreshDocuments(voided.registration);
    await loadAllData();
  };
  const handleUnvoidPayment = async (paymentId: string, reason: string, confirm: boolean) => {
    const restored = await pb.send<PaymentRecord>(`/api/studioflow/payments/${paymentId}/unvoid`, { method: 'POST', body: { reason, confirm } });
    refreshDocuments(restored.registration);
    await loadAllData();
  };
  const handleVoidRefund = async (refundId: string, reason: string, confirm: boolean) => {
    const voided = await pb.send<VoidedRefundRecord>(`/api/studioflow/refunds/${refundId}/void`, { method: 'POST', body: { reason, confirm } });
    refreshDocuments(voided.registration);
    await loadAllData();
  };
  const handleUndoRelease = async (registrationId: string, reason: string) => {
    await pb.send(`/api/studioflow/registrations/${registrationId}/unrelease`, { method: 'POST', body: { reason } });
    refreshDocuments(registrationId);
    await loadAllData();
  };
  const handleRefund = async (refund: RefundRequest) => {
    const saved = await pb.send<RefundRecord>('/api/studioflow/refunds', { method: 'POST', body: refund });
    refreshDocuments(saved.registration);
    await loadAllData();
    return saved;
  };

  const exportCsv = useCallback(() => {
    exportRegistrationsToCsv(registrations, payments, refunds);
  }, [registrations, payments, refunds]);

  /** Overall workbook: by level (as before), master (one sheet per school), one school, or walk-ins. */
  const exportExcel = async (scope: OverallScope | { kind: 'owner' } = { kind: 'levels' }, range: DateRange = {}, label = '') => {
    if (exportingExcel) return;
    setExportingExcel(true);
    try {
      const [data, { downloadStudentExcel }] = await Promise.all([
        // Bypass any app page cached under this URL before the export route was installed.
        pb.send<Partial<StudentExcelData> | null>('/api/studioflow/student-excel', { method: 'GET', cache: 'no-store' }),
        import('./studentExcel'),
      ]);
      // An older server can serve the app's HTML for an unknown GET route.
      // PocketBase's client treats that non-JSON response as an empty object.
      if (!Array.isArray(data?.packages) || !Array.isArray(data?.addOns) || !Array.isArray(data?.rows)) {
        toast.error(excelUnavailable);
        return;
      }
      // `mua` adds the MUA SUMMARY, per-artist and Wardrobe / shared sheets (an older server sends none).
      const mua = Array.isArray(data.mua?.lines) && Array.isArray(data.mua?.shared) ? data.mua : undefined;
      const expenses = Array.isArray(data.expenses) ? data.expenses : undefined;
      const excel = { packages: data.packages, addOns: data.addOns, rows: data.rows, mua, expenses };
      if (scope.kind === 'owner') {
        // Owner master list: Studio pages, MUA & shares apart (ownerMasterList.ts).
        const { downloadOwnerMasterList } = await import('./ownerMasterList');
        await downloadOwnerMasterList(excel, range);
      } else await downloadStudentExcel(excel, scope, range, label);
    } catch (err) {
      console.error('Failed to export the student workbook:', err);
      toast.error(err instanceof ClientResponseError && err.status === 404
        ? excelUnavailable
        : 'Could not export the student workbook. Please try again.');
    } finally {
      setExportingExcel(false);
    }
  };

  /** The school balance sheet (Word or PDF), from the same rows as the Overall Excel. */
  const exportBalances = async (options: BalanceOptions, label: string) => {
    if (exportingExcel) return;
    setExportingExcel(true);
    try {
      const [data, { downloadBalanceSheet }] = await Promise.all([
        pb.send<Partial<StudentExcelData> | null>('/api/studioflow/student-excel', { method: 'GET', cache: 'no-store' }),
        import('./balanceSheet'),
      ]);
      if (!Array.isArray(data?.rows)) {
        toast.error(excelUnavailable);
        return;
      }
      await downloadBalanceSheet({ rows: data.rows }, options, label);
    } catch (err) {
      console.error('Failed to export the balance sheet:', err);
      toast.error('Could not make the balance sheet. Please try again.');
    } finally {
      setExportingExcel(false);
    }
  };

  return {
    exportBalances,
    request: {
      loading: request.pending && !request.ready, refreshing: request.pending && request.ready,
      error: request.error, onRetry: loadAllData,
    },
    hasLoaded: request.ready,
    activeTab,
    setActiveTab,
    registrations,
    organizations,
    levels,
    courses,
    schoolCourses,
    courseCatalogStatus,
    packages,
    addOns,
    masterList,
    staffAccounts,
    payments,
    metrics,
    accounts,
    savedMismatches,
    reload: loadAllData,
    // Add Org Form
    newOrgName,
    setNewOrgName,
    newOrgCode,
    setNewOrgCode,
    handleAddOrg,
    // Add Pkg Form
    catalogItems,
    itemPackages,
    handleSavePackage,
    handleSaveCatalogItem,
    handleDeleteCatalogItem,
    handleSaveItemPackage,
    handleDeleteItemPackage,
    // Roster Ingestion
    csvText,
    setCsvText,
    rosterOrgId,
    setRosterOrgId,
    handleImportRoster,
    // Staff Management
    staffUsername,
    setStaffUsername,
    staffPassword,
    setStaffPassword,
    staffName,
    setStaffName,
    staffRole,
    setStaffRole,
    handleCreateStaff,
    handleDeleteStaff,
    handleUpdateStaff,
    handleResetStaffPassword,
    handleSetProductionStatus,
    handleUpdatePhotoStatus,
    // School & Course Mutations
    handleUpdateOrg,
    handleToggleOrgActive,
    handleDeleteOrg,
    handleAddCourse,
    handleUpdateCourse,
    handleRemoveCourse,
    handleRemoveLevel,
    handleSetCourseSections,
    handleAddLevel,
    handleSetLevel,
    // Package & Add-on Mutations
    handleTogglePackageActive,
    handleDeletePackage,
    handleAddAddOn,
    handleUpdateAddOn,
    handleToggleAddOnActive,
    handleDeleteAddOn,
    handleImportCatalog,
    handleRestoreCatalog,
    // Master List Mutations
    handleDeleteMasterListItem,
    handleClearMasterList,
    // Student Registration Mutations
    handleUpdateRegistration,
    handleCancelRegistration,
    handleRestoreRegistration,
    handleRetakeStarted,
    handleVoidPayment,
    handleUnvoidPayment,
    handleRefund,
    handleVoidRefund,
    handleUndoRelease,
    refunds,
    voidedRefunds,
    // Report Export
    exportCsv,
    exportExcel,
    exportingExcel,
  };
}
