import React, { useEffect, useState } from 'react';
import { Sparkles, Package as PackageIcon, Layers, Box, Search, LayoutGrid, List } from 'lucide-react';
import { RecordActionButton, recordActionGroup } from '../../../components/common/RecordActionButton';
import type { Package, AddOn, RevenueCategory, CatalogItem, CatalogItemInput, ItemPackage, StaffUser, Organization, Level } from '../../../types';
import { formatCurrency } from '../../../utils/formatters';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { useAlignedBlocks } from '../../../hooks/useAlignedBlocks';
import { Modal } from '../../../components/common/Modal';
import { useToast } from '../../../context/ToastContext';
import type { PackageBuilderData, PackageKind } from '../useAdminData';
import { PACKAGE_KIND_LABELS, addOnKind } from '../packageLabels';
import { DefaultAddOnInput, MuaRequirementInput, PackageKindInput, PackageLevelsField, RevenueBadge, offerCheck, RevenueInput, StudioShareInput, CounterPricedInput, AddOnGenderInput } from './PackageFormInputs';
import { PackageBuilder } from './PackageBuilder';
import { ItemPackagesPanel } from './ItemPackagesPanel';
import { CatalogItemsPanel } from './CatalogItemsPanel';
import { PackageCatalog } from './PackageCatalog';
import { ExportSelect, NewButton, ViewButton } from './CatalogToolbar';
import { levelLabel, packageLevels, type LevelKind } from '../../../utils/levelKinds';
import { levelMismatch, mismatchText, schoolNote, schoolsOf } from '../../../utils/schoolOffer';
import { SchoolsField } from './SchoolPicker';
import { NEW_PACKAGE_FOR } from './SchoolOfferModal';
import { ListPager } from '../../../components/common/ListPager';
import { usePagedList } from '../../../hooks/usePagedList';

type View = 'packages' | 'sets' | 'items' | 'addons';

interface AdminPackagesTabProps {
  /** School level kinds (Schools & Courses), for a package's "School levels". */
  levelKinds?: readonly LevelKind[];
  levels?: readonly Level[];
  /** Every school, for "Which schools get this?". */
  organizations: Organization[];
  staffAccounts: StaffUser[];
  packages: Package[];
  addOns: AddOn[];
  catalogItems: CatalogItem[];
  itemPackages: ItemPackage[];
  onSavePackage: (id: string | null, data: PackageBuilderData) => Promise<void>;
  onTogglePackageActive: (id: string, current: boolean) => Promise<void>;
  onDeletePackage: (id: string) => Promise<void>;
  onSaveCatalogItem: (id: string | null, data: CatalogItemInput) => Promise<CatalogItem>;
  onDeleteCatalogItem: (id: string) => Promise<void>;
  onSaveItemPackage: (id: string | null, data: { name: string; items: ItemPackage['items'] }) => Promise<ItemPackage>;
  onDeleteItemPackage: (id: string) => Promise<void>;
  onAddAddOn: (name: string, code: string, amount: number, requiresMua: boolean, clientKind: PackageKind, revenue: RevenueCategory | '', defaultWhenNoMua: boolean, levels: string[], studioShare: number, counterPriced: boolean, schools: string[], gender: 'male' | 'female' | 'both') => Promise<void>;
  onUpdateAddOn: (id: string, name: string, code: string, amount: number, requiresMua: boolean, clientKind: PackageKind, revenue: RevenueCategory | '', defaultWhenNoMua: boolean, levels: string[], studioShare: number, counterPriced: boolean, schools: string[], gender: 'male' | 'female' | 'both') => Promise<void>;
  onToggleAddOnActive: (id: string, current: boolean) => Promise<void>;
  onDeleteAddOn: (id: string) => Promise<void>;
}

const TABS: { id: View; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'packages', label: '③ Packages', icon: PackageIcon },
  { id: 'sets', label: '② Saved Poses', icon: Layers },
  { id: 'items', label: '① Single Items', icon: Box },
  { id: 'addons', label: 'Add-ons', icon: Sparkles },
];

type AddOnLayout = 'list' | 'cards';
/** How the add-ons are shown, remembered per device. */
const ADDON_LAYOUT_KEY = 'studioflow-addon-layout';
function savedAddOnLayout(): AddOnLayout {
  try {
    return localStorage.getItem(ADDON_LAYOUT_KEY) === 'cards' ? 'cards' : 'list';
  } catch {
    return 'list';
  }
}

export const AdminPackagesTab: React.FC<AdminPackagesTabProps> = ({
  levelKinds = [],
  levels = [],
  organizations,
  staffAccounts,
  packages,
  addOns,
  catalogItems,
  itemPackages,
  onSavePackage,
  onTogglePackageActive,
  onDeletePackage,
  onSaveCatalogItem,
  onDeleteCatalogItem,
  onSaveItemPackage,
  onDeleteItemPackage,
  onAddAddOn,
  onUpdateAddOn,
  onToggleAddOnActive,
  onDeleteAddOn,
}) => {
  const { toast } = useToast();
  const [view, setView] = useState<View>('packages');
  // Add-ons sold on their own (a single item's linked add-on is listed with the items).
  // Filters: by school level (one level only, or every level), by revenue type and by client type.
  const [addOnLevel, setAddOnLevel] = useState('');
  const [addOnRevenue, setAddOnRevenue] = useState<'' | RevenueCategory>('');
  const [addOnClient, setAddOnClient] = useState<'' | 'school' | 'walkin'>('');
  const [addOnGender, setAddOnGender] = useState<'' | 'male' | 'female'>('');
  const soldAlone = addOns.filter((add) => !add.catalog_item);
  // Levels the schools have, plus any an add-on names that no school has any more.
  const addOnLevelChoices = [...levelKinds, ...[...new Set(soldAlone.flatMap((add) => packageLevels(add)))]
    .filter((key) => !levelKinds.some((kind) => kind.key === key)).map((key) => ({ key, label: key }))];
  const filteredAddOns = soldAlone.filter((add) => {
    const keys = packageLevels(add);
    if (addOnLevel === 'every' && keys.length) return false;
    if (addOnLevel && addOnLevel !== 'every' && !keys.includes(addOnLevel)) return false;
    if (addOnRevenue && add.revenue_category !== addOnRevenue) return false;
    if (addOnClient && ![addOnClient, 'both'].includes(addOnKind(add))) return false;
    if (addOnGender && ![addOnGender, 'both'].includes(add.gender || 'both')) return false;
    return true;
  });
  const addOnFiltered = !!(addOnLevel || addOnRevenue || addOnClient || addOnGender);
  const tableRef = useAlignedBlocks();
  const addOnPager = usePagedList(filteredAddOns, {
    search: (add, query) => `${add.name} ${add.code ?? ''}`.toLowerCase().includes(query),
  });
  /** The package open in the builder: a package, 'new', or none. */
  // "New package for this school" from Schools & Courses: the builder opens at once with the school filled in.
  const [preset, setPreset] = useState<{ school: string; levels: string[] } | null>(() => {
    try {
      const raw = sessionStorage.getItem(NEW_PACKAGE_FOR);
      sessionStorage.removeItem(NEW_PACKAGE_FOR);
      const value = raw ? JSON.parse(raw) as { school?: unknown; levels?: unknown } : null;
      return value && typeof value.school === 'string'
        ? { school: value.school, levels: Array.isArray(value.levels) ? value.levels.filter((key): key is string => typeof key === 'string') : [] } : null;
    } catch { return null; }
  });
  const [building, setBuilding] = useState<Package | 'new' | null>(preset ? 'new' : null);
  /** The package a new one is being copied from. */
  const [copying, setCopying] = useState<Package | null>(null);

  const [addOnLayout, setAddOnLayout] = useState<AddOnLayout>(savedAddOnLayout);
  const chooseAddOnLayout = (next: AddOnLayout) => {
    setAddOnLayout(next);
    try { localStorage.setItem(ADDON_LAYOUT_KEY, next); } catch { /* optional */ }
  };

  // The add-on popup, for a new one ('new') and for an edit: one set of fields.
  const [editingAddonId, setEditingAddonId] = useState<string | null>(null);
  const [savingAddon, setSavingAddon] = useState(false);
  const [editAddonName, setEditAddonName] = useState('');
  const [editAddonCode, setEditAddonCode] = useState('');
  const [editAddonAmount, setEditAddonAmount] = useState(0);
  const [editAddonRequiresMua, setEditAddonRequiresMua] = useState(false);
  const [editAddonRevenue, setEditAddonRevenue] = useState<RevenueCategory | ''>('');
  const [editAddonDefault, setEditAddonDefault] = useState(false);
  const [editAddonKind, setEditAddonKind] = useState<PackageKind>('both');
  const [editAddonLevels, setEditAddonLevels] = useState<string[]>([]);
  const [editAddonSchools, setEditAddonSchools] = useState<string[]>([]);
  const [editAddonShare, setEditAddonShare] = useState(0);
  const [editAddonCounter, setEditAddonCounter] = useState(false);
  const [editAddonGender, setEditAddonGender] = useState<'male' | 'female' | 'both'>('both');

  // The tabs stay under the staff header while the page scrolls (its height differs by screen width).
  const [tabsTop, setTabsTop] = useState(0);
  useEffect(() => {
    const header = document.querySelector('header');
    if (!header) return;
    const observer = new ResizeObserver(() => setTabsTop(header.offsetHeight));
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  // Confirmation Modal State
  const [confirmModalState, setConfirmModalState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmText?: string;
    action: () => Promise<void>;
  }>({
    isOpen: false,
    title: '',
    message: '',
    action: async () => {},
  });

  const startEditAddon = (add: AddOn) => {
    setEditingAddonId(add.id);
    setEditAddonName(add.name);
    setEditAddonCode(add.code || '');
    setEditAddonAmount(add.amount);
    setEditAddonRequiresMua(!!add.requires_mua);
    setEditAddonRevenue(add.revenue_category || '');
    setEditAddonDefault(!!add.default_when_no_mua);
    setEditAddonKind(addOnKind(add));
    setEditAddonLevels(packageLevels(add));
    setEditAddonSchools(schoolsOf(add));
    setEditAddonShare(Number(add.studio_share) || 0);
    setEditAddonCounter(!!add.counter_priced);
    setEditAddonGender(add.gender === 'male' || add.gender === 'female' ? add.gender : 'both');
  };

  const startNewAddon = () => {
    setEditingAddonId('new');
    setEditAddonName('');
    setEditAddonCode('');
    setEditAddonAmount(250);
    setEditAddonRequiresMua(false);
    setEditAddonRevenue('studio');
    setEditAddonDefault(false);
    setEditAddonKind('both');
    setEditAddonLevels([]);
    setEditAddonSchools([]);
    setEditAddonShare(0);
    setEditAddonCounter(false);
    setEditAddonGender('both');
  };

  // A level the chosen schools don't have (walk-in and the automatic add-on take no schools).
  const addonMismatch = editAddonKind === 'walkin' || editAddonDefault ? null
    : levelMismatch(editAddonSchools, editAddonLevels, organizations, levels);
  const addonMismatchNote = addonMismatch ? mismatchText(addonMismatch, levelLabel(editAddonLevels, levelKinds), 'add-on') : '';
  const addonOffer = offerCheck({ what: 'add-on', levelKinds, levels: editAddonLevels, schoolIds: editAddonDefault ? [] : editAddonSchools, organizations, schoolLevels: levels });

  const handleSaveAddon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAddonId || savingAddon || !editAddonName.trim()) return;
    if (addonMismatch?.nobody) { toast.error(addonMismatchNote); return; }
    const isNew = editingAddonId === 'new';
    const fields = [editAddonName, editAddonCode, editAddonAmount,
      editAddonRequiresMua, editAddonKind, editAddonRevenue, editAddonDefault, editAddonKind === 'walkin' ? [] : editAddonLevels,
      editAddonRevenue === 'mua' ? editAddonShare : 0, editAddonRevenue === 'studio' && editAddonCounter,
      editAddonKind === 'walkin' || editAddonDefault ? [] : editAddonSchools,
      editAddonRevenue === 'mua' || editAddonDefault ? editAddonGender : 'both'] as const;
    setSavingAddon(true);
    try {
      if (isNew) await onAddAddOn(...fields);
      else await onUpdateAddOn(editingAddonId, ...fields);
      toast.success(`Add-on "${editAddonName}" ${isNew ? 'added to catalog' : 'updated successfully'}`);
      setEditingAddonId(null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : `Failed to ${isNew ? 'create' : 'update'} add-on`);
    } finally {
      setSavingAddon(false);
    }
  };

  // Switching off a package's free add-on takes it away from new clients, who may then be charged the
  // automatic add-on instead: ask first.
  const toggleAddOn = (add: AddOn) => {
    const active = add.is_active !== false;
    const givers = active ? packages.filter((pkg) => pkg.is_active && pkg.free_add_ons?.includes(add.id)) : [];
    if (!givers.length) {
      void onToggleAddOnActive(add.id, active);
      return;
    }
    setConfirmModalState({
      isOpen: true,
      title: `Switch off ${add.name}?`,
      message: `It is free with ${givers.map((pkg) => pkg.name).join(', ')}. While it is off, new clients of ${givers.length === 1 ? 'that package' : 'those packages'} don't get it, and may be charged the automatic add-on instead.`,
      confirmText: 'Switch off',
      action: () => onToggleAddOnActive(add.id, active),
    });
  };

  const promptDeleteAddOn = (add: AddOn) => {
    setConfirmModalState({
      isOpen: true,
      title: `Delete Add-On: ${add.name}`,
      message: `Are you sure you want to permanently delete the add-on item "${add.name}"?`,
      action: async () => {
        try {
          await onDeleteAddOn(add.id);
          toast.success(`Add-on "${add.name}" deleted`);
        } catch (err: unknown) {
          toast.error(err instanceof Error ? err.message : 'Failed to delete add-on');
        }
      },
    });
  };

  const promptDeletePackage = (pkg: Package) => {
    setConfirmModalState({
      isOpen: true,
      title: `Delete Package: ${pkg.code}`,
      message: `Are you sure you want to permanently delete package "${pkg.name}" (${pkg.code})? Job orders already sold keep their recorded package; it will no longer be offered for new registrations.`,
      action: async () => {
        try {
          await onDeletePackage(pkg.id);
          toast.success(`Package ${pkg.code} deleted`);
        } catch (err: unknown) {
          toast.error(err instanceof Error ? err.message : 'Failed to delete package');
        }
      },
    });
  };

  // One add-on's parts, the same in the list and the cards.
  const addOnBadges = (add: AddOn) => <>
    {add.requires_mua && <span className="ml-2 inline-block border border-gold px-1.5 text-[9px] font-bold uppercase text-gold-soft">{add.revenue_category === 'mua' ? 'MUA service' : 'MUA queue'}</span>}
    {(add.gender === 'male' || add.gender === 'female') && <span className="ml-2 inline-block border border-neutral-400 px-1.5 text-[9px] font-bold uppercase">{add.gender === 'male' ? 'Male only' : 'Female only'}</span>}
    {add.default_when_no_mua && <span title="Added automatically when the client has no makeup or grooming" className="ml-2 inline-block border border-gold bg-gold-wash px-1.5 text-[9px] font-bold uppercase text-gold-soft">Automatic</span>}
  </>;
  const addOnGoesTo = (add: AddOn) => (add.revenue_category ? (
    <span className="text-[10px] font-bold uppercase">
      {add.revenue_category === 'mua' ? 'MUA' : 'Studio'}
      {add.revenue_category === 'mua' && Number(add.studio_share) > 0 && (
        <span className="ml-1 font-normal normal-case text-neutral-600">(studio {formatCurrency(Number(add.studio_share))})</span>
      )}
    </span>
  ) : <RevenueBadge value={add.revenue_category} />);
  const addOnOffered = (add: AddOn) => <>
    {PACKAGE_KIND_LABELS[addOnKind(add)]}
    {packageLevels(add).length > 0 && <span className="ml-1 font-bold text-gold-soft">· {levelLabel(packageLevels(add), levelKinds)} only</span>}
    {schoolNote(add, organizations) && <span className="ml-1 font-bold text-gold-soft">· {schoolNote(add, organizations)}</span>}
  </>;
  const addOnStatus = (add: AddOn) => (
    <button type="button" onClick={() => toggleAddOn(add)}
      title={add.is_active !== false ? 'Offered: click to switch it off' : 'Off: click to offer it again'}
      className={`px-1.5 py-0.5 text-[9px] font-bold uppercase border cursor-pointer ${
        add.is_active !== false ? 'bg-emerald-100 text-emerald-800 border-emerald-400' : 'bg-neutral-200 text-neutral-600'
      }`}>
      {add.is_active !== false ? 'Active' : 'Off'}
    </button>
  );
  const addOnActions = (add: AddOn) => <>
    <RecordActionButton variant="edit" recordName={add.name} onClick={() => startEditAddon(add)} />
    <RecordActionButton variant="delete" recordName={add.name} onClick={() => promptDeleteAddOn(add)} />
  </>;

  // Price list: single items, packages (and what is in them) and add-ons, as a file.
  const [exporting, setExporting] = useState<'xlsx' | 'csv' | 'docx' | null>(null);
  const exportPriceList = async (format: 'xlsx' | 'csv' | 'docx') => {
    setExporting(format);
    try {
      const { downloadPriceList } = await import('../priceListExport');
      await downloadPriceList({ items: catalogItems, packages, addOns, poses: itemPackages, levelKinds, schools: organizations }, format);
      toast.success('Price list downloaded.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'The price list could not be made.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-6 animate-enter font-mono text-xs">
      <div role="tablist" aria-label="Packages and add-ons" style={{ top: tabsTop }}
        className="sticky z-30 grid grid-cols-2 md:grid-cols-4 gap-1.5 p-1.5 bg-panel border-2 border-line">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" role="tab" aria-selected={view === tab.id} onClick={() => setView(tab.id)}
            className={`btn-tactile min-h-[42px] flex items-center justify-center gap-2 border text-[11px] font-black uppercase tracking-wider cursor-pointer ${
              view === tab.id ? 'bg-obsidian text-gold border-line' : 'bg-canvas text-neutral-600 border-neutral-300 hover:border-line'
            }`}>
            <tab.icon className="w-4 h-4" /> {tab.label}
          </button>
        ))}
      </div>

      {view === 'packages' && (
        <div className="space-y-4">
          {building && (
            <PackageBuilder key={building === 'new' ? `new-${copying?.id ?? ''}` : building.id} items={catalogItems} sets={itemPackages} packages={packages} addOns={addOns}
              levelKinds={levelKinds} levels={levels} organizations={organizations} template={building === 'new' ? copying : null} preset={building === 'new' && !copying ? preset : null}
              pkg={building === 'new' ? null : building} onSave={onSavePackage} onSaveItem={onSaveCatalogItem} onSavePose={onSaveItemPackage}
              onClose={() => { setBuilding(null); setPreset(null); }} />
          )}
          <PackageCatalog packages={packages} organizations={organizations} addOns={addOns} onCreate={() => { setCopying(null); setBuilding('new'); }}
            onCopy={(pkg) => { setCopying(pkg); setBuilding('new'); }}
            exportControl={<ExportSelect exporting={!!exporting} onExport={(format) => void exportPriceList(format)} />}
            editingId={building && building !== 'new' ? building.id : null}
            onEdit={(pkg) => { setBuilding(pkg); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
            onDelete={promptDeletePackage}
            onToggleActive={(pkg) => void onTogglePackageActive(pkg.id, pkg.is_active !== false)} />
        </div>
      )}

      {view === 'sets' && (
        <ItemPackagesPanel items={catalogItems} sets={itemPackages} onSave={onSaveItemPackage} onDelete={onDeleteItemPackage} onSaveItem={onSaveCatalogItem}
          exportControl={<ExportSelect exporting={!!exporting} onExport={(format) => void exportPriceList(format)} />} />
      )}

      {view === 'items' && (
        <CatalogItemsPanel items={catalogItems} staffAccounts={staffAccounts} onSave={onSaveCatalogItem} onDelete={onDeleteCatalogItem}
          exportControl={<ExportSelect exporting={!!exporting} onExport={(format) => void exportPriceList(format)} />} />
      )}

      {view === 'addons' && (
        <div className="bg-panel border-2 border-line shadow-lux p-3 sm:p-4 space-y-3">
          {/* One row: find, filter, list or cards, export, add. */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex-1 min-w-[150px]">
              <span className="sr-only">Search add-ons</span>
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-neutral-500" aria-hidden="true" />
              <input type="search" value={addOnPager.query} onChange={(event) => addOnPager.setQuery(event.target.value)}
                placeholder="Search name or code…" className="w-full min-h-[38px] border border-line bg-canvas pl-7 pr-2 text-xs" />
            </label>
            {([
              ['School level', addOnLevel, setAddOnLevel, [['', 'All levels'], ['every', 'Every level (no level set)'],
                ...addOnLevelChoices.map((kind) => [kind.key, `${kind.label} only`])]],
              ['Revenue type', addOnRevenue, setAddOnRevenue, [['', 'Studio and MUA'], ['studio', 'Studio revenue'], ['mua', 'Other payment — MUA']]],
              ['Client type', addOnClient, setAddOnClient, [['', 'School and walk-in'], ['school', 'For school clients'], ['walkin', 'For walk-in clients']]],
              ['Gender', addOnGender, setAddOnGender, [['', 'Male and female'], ['male', 'For male clients'], ['female', 'For female clients']]],
            ] as const).map(([label, value, set, choices]) => (
              <select key={label} aria-label={label} value={value} onChange={(event) => (set as (next: string) => void)(event.target.value)}
                className="min-h-[38px] max-w-[11rem] border border-line bg-canvas px-2 text-[11px] font-bold uppercase text-ink cursor-pointer">
                {(choices as readonly (readonly [string, string])[]).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
              </select>
            ))}
            <ViewButton label={addOnLayout === 'list' ? 'Card view' : 'List view'} icon={addOnLayout === 'list' ? LayoutGrid : List}
              onClick={() => chooseAddOnLayout(addOnLayout === 'list' ? 'cards' : 'list')} />
            <ExportSelect exporting={!!exporting} onExport={(format) => void exportPriceList(format)} />
            <NewButton label="New add-on" onClick={startNewAddon} />
          </div>
          <p className="m-0 flex flex-wrap items-center gap-2 text-[11px] text-neutral-600" aria-live="polite">
            {addOnFiltered || addOnPager.query ? `${addOnPager.matching} of ${soldAlone.length} add-ons` : `${soldAlone.length} add-ons`}
            {(addOnFiltered || !!addOnPager.query) && (
              <button type="button" onClick={() => { setAddOnLevel(''); setAddOnRevenue(''); setAddOnClient(''); setAddOnGender(''); addOnPager.setQuery(''); }}
                className="underline cursor-pointer">Clear</button>
            )}
          </p>

          {!addOnPager.items.length ? (
            <p className="m-0 border border-dashed border-line p-4 text-center text-sm text-neutral-600">
              {soldAlone.length ? 'No add-on matches. Change the search or filters.' : 'No add-ons yet. Press New add-on.'}
            </p>
          ) : addOnLayout === 'cards' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {addOnPager.items.map((add) => (
                <div key={add.id} className={`p-3 border-2 flex flex-col gap-2 ${add.is_active !== false ? 'bg-panel border-line' : 'bg-neutral-100 border-neutral-300 opacity-60'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="block font-bold text-ink uppercase break-words">{add.name}</span>
                      {add.code && <span className="text-[10px] text-neutral-500">{add.code}</span>}
                    </div>
                    <span className="shrink-0 text-sm font-black text-gold-soft">{add.counter_priced ? 'By cashier' : formatCurrency(add.amount)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {addOnGoesTo(add)}
                    <span className="text-[10px] uppercase">{addOnOffered(add)}</span>
                    {addOnBadges(add)}
                  </div>
                  <div className="mt-auto flex items-center justify-between gap-2">
                    {addOnStatus(add)}
                    <span className={recordActionGroup}>{addOnActions(add)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto border border-line">
              <table ref={tableRef} className="w-full min-w-[720px] border-collapse text-xs [&_th]:text-center [&_td]:text-center">
                <thead>
                  <tr className="bg-obsidian text-gold text-left text-[10px] uppercase tracking-wider">
                    <th className="p-2">Add-on</th>
                    <th className="p-2 text-right">Price</th>
                    <th className="p-2">Goes to</th>
                    <th className="p-2">Offered to</th>
                    <th className="p-2">Status</th>
                    <th className="p-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {addOnPager.items.map((add) => (
                    <tr key={add.id} className={`border-t border-line hover:bg-gold-wash ${add.is_active !== false ? '' : 'opacity-60'}`}>
                      <td className="px-2 py-0.5 text-left!">
                        <div data-block="name" className="mx-auto w-fit max-w-full">
                          <span className="font-bold text-ink uppercase">{add.name}</span>
                          {add.code && <span className="ml-2 text-[10px] text-neutral-500">{add.code}</span>}
                          {addOnBadges(add)}
                        </div>
                      </td>
                      <td className="px-2 py-0.5 text-right font-black text-gold-soft whitespace-nowrap">
                        {add.counter_priced ? 'By cashier' : formatCurrency(add.amount)}
                      </td>
                      <td className="px-2 py-0.5 whitespace-nowrap">{addOnGoesTo(add)}</td>
                      <td className="px-2 py-0.5 text-[10px] uppercase">{addOnOffered(add)}</td>
                      <td className="px-2 py-0.5">
                        {addOnStatus(add)}
                      </td>
                      <td className="px-2 py-0.5 text-right">
                        <span className={recordActionGroup}>{addOnActions(add)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ListPager pager={addOnPager} noun="add-ons" />
        </div>
      )}

      {editingAddonId && (
        <Modal title={editingAddonId === 'new' ? 'New add-on' : 'Edit add-on'} subtitle={addOns.find((add) => add.id === editingAddonId)?.name}
          icon={Sparkles} size="xl" busy={savingAddon} onClose={() => setEditingAddonId(null)}
          footer={<>
            <button type="button" disabled={savingAddon} onClick={() => setEditingAddonId(null)}
              className="btn-tactile min-h-[42px] px-5 bg-panel border border-line font-bold uppercase cursor-pointer disabled:opacity-50">
              Cancel
            </button>
            <button type="submit" form="addon-form" disabled={savingAddon}
              className="btn-tactile min-h-[42px] px-6 bg-obsidian text-gold font-black uppercase border border-line cursor-pointer disabled:opacity-50">
              {editingAddonId === 'new' ? 'Add to catalog' : '✓ Save'}
            </button>
          </>}>
          <form id="addon-form" onSubmit={handleSaveAddon}>
            {/* Two columns (the item · its money), so the whole form shows without scrolling. */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3 items-start w-full">
                  <div className="space-y-3 min-w-0">
                  <div>
                    <label className="block text-[9px] font-black uppercase text-neutral-600 mb-0.5">
                      Add-On Item Name
                    </label>
                    <input
                      type="text"
                      value={editAddonName}
                      required
                      autoFocus={editingAddonId === 'new'}
                      placeholder="Extra 8R Frame"
                      onChange={(e) => setEditAddonName(e.target.value)}
                      className="w-full p-1.5 border border-line bg-panel font-semibold"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[9px] font-black uppercase text-neutral-600 mb-0.5">
                        Code
                      </label>
                      <input
                        type="text"
                        value={editAddonCode}
                        onChange={(e) => setEditAddonCode(e.target.value)}
                        className="w-full p-1 border border-line uppercase bg-panel font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-black uppercase text-neutral-600 mb-0.5">
                        Amount (₱)
                      </label>
                      <input
                        type="number"
                        required
                        min="0"
                        value={editAddonCounter && editAddonRevenue === 'studio' ? 0 : editAddonAmount}
                        disabled={editAddonCounter && editAddonRevenue === 'studio'}
                        onChange={(e) => setEditAddonAmount(Number(e.target.value))}
                        className="w-full p-1 border border-line bg-panel font-black"
                      />
                    </div>
                  </div>
                  <PackageKindInput value={editAddonKind} onChange={setEditAddonKind} />
                  {editAddonKind !== 'walkin' && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <PackageLevelsField addOn kinds={levelKinds} value={editAddonLevels} onChange={setEditAddonLevels}
                        available={addonOffer.available} schoolNames={addonOffer.schoolNames} warning={addonOffer.warning} />
                      {!editAddonDefault && (
                        <SchoolsField what="add-on" schools={organizations} value={editAddonSchools} onChange={setEditAddonSchools}
                          noteFor={addonOffer.noteFor} warning={addonOffer.warning} />
                      )}
                    </div>
                  )}
                  {addonMismatch && addonOffer.warning}
                  </div>
                  <div className="space-y-3 min-w-0">
                  <RevenueInput addOn value={editAddonRevenue} onChange={(value) => {
                    setEditAddonRevenue(value);
                    if (value !== 'mua') setEditAddonRequiresMua(false);
                  }} />
                  <MuaRequirementInput checked={editAddonRequiresMua} onChange={(checked) => {
                    setEditAddonRequiresMua(checked);
                    if (checked) setEditAddonDefault(false);
                  }}
                    revenue={editAddonRevenue} amount={editAddonAmount} />
                  <DefaultAddOnInput checked={editAddonDefault} onChange={(checked) => {
                    setEditAddonDefault(checked);
                    if (checked) setEditAddonRequiresMua(false);
                  }} disabled={!editAddonRevenue} />
                  <AddOnGenderInput value={editAddonGender} onChange={setEditAddonGender} revenue={editAddonRevenue} automatic={editAddonDefault} />
                  <StudioShareInput value={editAddonShare} onChange={setEditAddonShare} revenue={editAddonRevenue} amount={editAddonAmount} />
                  <CounterPricedInput checked={editAddonCounter} onChange={setEditAddonCounter} revenue={editAddonRevenue} />
                  </div>
                </div>
          </form>
        </Modal>
      )}

      <ConfirmModal
        isOpen={confirmModalState.isOpen}
        title={confirmModalState.title}
        message={confirmModalState.message}
        confirmText={confirmModalState.confirmText ?? 'Confirm Delete'}
        isDestructive={true}
        onConfirm={confirmModalState.action}
        onClose={() => setConfirmModalState((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
};
