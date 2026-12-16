import React, { useState } from 'react';
import { Plus, Sparkles, Package as PackageIcon, Layers, Box, FileSpreadsheet, FileText, FileDown, Loader2 } from 'lucide-react';
import { RecordActionButton, recordActionGroup } from '../../../components/common/RecordActionButton';
import type { Package, AddOn, RevenueCategory, CatalogItem, CatalogItemInput, ItemPackage, StaffUser } from '../../../types';
import { formatCurrency } from '../../../utils/formatters';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { Modal } from '../../../components/common/Modal';
import { useToast } from '../../../context/ToastContext';
import type { PackageBuilderData, PackageKind } from '../useAdminData';
import { PACKAGE_KIND_LABELS, addOnKind } from '../packageLabels';
import { DefaultAddOnInput, MuaRequirementBadge, MuaRequirementInput, PackageKindInput, PackageLevelsInput, RevenueBadge, RevenueInput, StudioShareInput, CounterPricedInput } from './PackageFormInputs';
import { PackageBuilder } from './PackageBuilder';
import { ItemPackagesPanel } from './ItemPackagesPanel';
import { CatalogItemsPanel } from './CatalogItemsPanel';
import { PackageCatalog } from './PackageCatalog';
import { levelLabel, packageLevels, type LevelKind } from '../../../utils/levelKinds';
import { ListPager, ListSearch } from '../../../components/common/ListPager';
import { usePagedList } from '../../../hooks/usePagedList';

type View = 'packages' | 'sets' | 'items' | 'addons';

interface AdminPackagesTabProps {
  /** School level kinds (Schools & Courses), for a package's "School levels". */
  levelKinds?: readonly LevelKind[];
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
  onAddAddOn: (name: string, code: string, amount: number, requiresMua: boolean, clientKind: PackageKind, revenue: RevenueCategory | '', defaultWhenNoMua: boolean, levels: string[], studioShare: number, counterPriced: boolean) => Promise<void>;
  onUpdateAddOn: (id: string, name: string, code: string, amount: number, requiresMua: boolean, clientKind: PackageKind, revenue: RevenueCategory | '', defaultWhenNoMua: boolean, levels: string[], studioShare: number, counterPriced: boolean) => Promise<void>;
  onToggleAddOnActive: (id: string, current: boolean) => Promise<void>;
  onDeleteAddOn: (id: string) => Promise<void>;
}

const TABS: { id: View; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'packages', label: '③ Packages', icon: PackageIcon },
  { id: 'sets', label: '② Saved Poses', icon: Layers },
  { id: 'items', label: '① Single Items', icon: Box },
  { id: 'addons', label: 'Add-ons', icon: Sparkles },
];

export const AdminPackagesTab: React.FC<AdminPackagesTabProps> = ({
  levelKinds = [],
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
    return true;
  });
  const addOnFiltered = !!(addOnLevel || addOnRevenue || addOnClient);
  const addOnPager = usePagedList(filteredAddOns, {
    search: (add, query) => `${add.name} ${add.code ?? ''}`.toLowerCase().includes(query),
  });
  /** The package open in the builder: a package, 'new', or none. */
  const [building, setBuilding] = useState<Package | 'new' | null>(null);

  // Add-on Form State
  const [newAddonName, setNewAddonName] = useState('');
  const [newAddonCode, setNewAddonCode] = useState('');
  const [newAddonAmount, setNewAddonAmount] = useState(250);
  const [newAddonRequiresMua, setNewAddonRequiresMua] = useState(false);
  const [newAddonRevenue, setNewAddonRevenue] = useState<RevenueCategory | ''>('studio');
  const [newAddonDefault, setNewAddonDefault] = useState(false);
  const [newAddonKind, setNewAddonKind] = useState<PackageKind>('both');
  const [newAddonLevels, setNewAddonLevels] = useState<string[]>([]);
  const [newAddonShare, setNewAddonShare] = useState(0);
  const [newAddonCounter, setNewAddonCounter] = useState(false);

  // Editing Add-on State
  const [editingAddonId, setEditingAddonId] = useState<string | null>(null);
  const [editAddonName, setEditAddonName] = useState('');
  const [editAddonCode, setEditAddonCode] = useState('');
  const [editAddonAmount, setEditAddonAmount] = useState(0);
  const [editAddonRequiresMua, setEditAddonRequiresMua] = useState(false);
  const [editAddonRevenue, setEditAddonRevenue] = useState<RevenueCategory | ''>('');
  const [editAddonDefault, setEditAddonDefault] = useState(false);
  const [editAddonKind, setEditAddonKind] = useState<PackageKind>('both');
  const [editAddonLevels, setEditAddonLevels] = useState<string[]>([]);
  const [editAddonShare, setEditAddonShare] = useState(0);
  const [editAddonCounter, setEditAddonCounter] = useState(false);

  // Confirmation Modal State
  const [confirmModalState, setConfirmModalState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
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
    setEditAddonShare(Number(add.studio_share) || 0);
    setEditAddonCounter(!!add.counter_priced);
  };

  const handleSaveAddonEdit = async () => {
    if (!editingAddonId) return;
    try {
      await onUpdateAddOn(editingAddonId, editAddonName, editAddonCode, editAddonAmount,
        editAddonRequiresMua, editAddonKind, editAddonRevenue, editAddonDefault, editAddonKind === 'walkin' ? [] : editAddonLevels,
        editAddonRevenue === 'mua' ? editAddonShare : 0, editAddonRevenue === 'studio' && editAddonCounter);
      toast.success(`Add-on "${editAddonName}" updated successfully`);
      setEditingAddonId(null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update add-on');
    }
  };

  const handleCreateAddon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAddonName.trim()) return;
    try {
      await onAddAddOn(newAddonName, newAddonCode, newAddonAmount,
        newAddonRequiresMua, newAddonKind, newAddonRevenue, newAddonDefault, newAddonKind === 'walkin' ? [] : newAddonLevels,
        newAddonRevenue === 'mua' ? newAddonShare : 0, newAddonRevenue === 'studio' && newAddonCounter);
      toast.success(`Add-on "${newAddonName}" added to catalog`);
      setNewAddonName('');
      setNewAddonCode('');
      setNewAddonAmount(250);
      setNewAddonRequiresMua(false);
      setNewAddonRevenue('studio');
      setNewAddonDefault(false);
      setNewAddonLevels([]);
      setNewAddonShare(0);
      setNewAddonCounter(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to create add-on');
    }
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

  // Price list: single items, packages (and what is in them) and add-ons, as a file.
  const [exporting, setExporting] = useState<'xlsx' | 'csv' | 'docx' | null>(null);
  const exportPriceList = async (format: 'xlsx' | 'csv' | 'docx') => {
    setExporting(format);
    try {
      const { downloadPriceList } = await import('../priceListExport');
      await downloadPriceList({ items: catalogItems, packages, addOns, poses: itemPackages }, format);
      toast.success('Price list downloaded.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'The price list could not be made.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-6 animate-enter font-mono text-xs">
      <div role="tablist" aria-label="Packages and add-ons" className="grid grid-cols-2 md:grid-cols-4 gap-1.5 p-1.5 bg-panel border-2 border-line">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" role="tab" aria-selected={view === tab.id} onClick={() => setView(tab.id)}
            className={`btn-tactile min-h-[42px] flex items-center justify-center gap-2 border text-[11px] font-black uppercase tracking-wider cursor-pointer ${
              view === tab.id ? 'bg-obsidian text-gold border-line' : 'bg-canvas text-neutral-600 border-neutral-300 hover:border-line'
            }`}>
            <tab.icon className="w-4 h-4" /> {tab.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-panel border border-line">
        <span className="flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-ink">
          <FileDown className="w-4 h-4 text-gold" /> Export price list
          <span className="font-sans normal-case font-normal text-neutral-500 tracking-normal">Single items, packages with their contents, and add-ons. Each file is also a backup: Import from File restores the catalog from it.</span>
        </span>
        <span className="flex flex-wrap gap-1.5">
          {([['xlsx', 'Excel', FileSpreadsheet], ['csv', 'CSV', FileText], ['docx', 'Word', FileText]] as const).map(([format, label, Icon]) => (
            <button key={format} type="button" disabled={!!exporting} onClick={() => void exportPriceList(format)}
              className="btn-tactile min-h-[34px] px-3 flex items-center gap-1.5 border border-gold text-gold-soft text-[10px] font-black uppercase cursor-pointer hover:bg-gold-wash disabled:opacity-50">
              {exporting === format ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />} {label}
            </button>
          ))}
        </span>
      </div>

      {view === 'packages' && (
        <div className="space-y-4">
          {building && (
            <PackageBuilder key={building === 'new' ? 'new' : building.id} items={catalogItems} sets={itemPackages} packages={packages}
              levelKinds={levelKinds}
              pkg={building === 'new' ? null : building} onSave={onSavePackage} onSaveItem={onSaveCatalogItem} onSavePose={onSaveItemPackage}
              onClose={() => setBuilding(null)} />
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-panel border-2 border-line shadow-lux">
            <p className="font-sans text-xs text-neutral-600 max-w-2xl">
              Build a package from <b>poses</b> (each with its own sizes and quantities), the frame, unlimited shots, exchanges and freebies.
              Start from a <b>saved pose</b> or <b>copy another package</b> and change what differs.
            </p>
            <button type="button" onClick={() => setBuilding('new')}
              className="btn-tactile flex items-center gap-1.5 px-4 py-2.5 bg-obsidian text-gold border border-line font-black uppercase tracking-widest cursor-pointer">
              <Plus className="w-4 h-4" /> Create package
            </button>
          </div>

          <PackageCatalog packages={packages} editingId={building && building !== 'new' ? building.id : null}
            onEdit={(pkg) => { setBuilding(pkg); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
            onDelete={promptDeletePackage}
            onToggleActive={(pkg) => void onTogglePackageActive(pkg.id, pkg.is_active !== false)} />
        </div>
      )}

      {view === 'sets' && (
        <ItemPackagesPanel items={catalogItems} sets={itemPackages} onSave={onSaveItemPackage} onDelete={onDeleteItemPackage} onSaveItem={onSaveCatalogItem} />
      )}

      {view === 'items' && (
        <CatalogItemsPanel items={catalogItems} staffAccounts={staffAccounts} onSave={onSaveCatalogItem} onDelete={onDeleteCatalogItem} />
      )}

      {view === 'addons' && (
            <div className="bg-panel border-2 border-line shadow-lux p-6 space-y-4">
        <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-ink pb-3 border-b-2 border-line flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-gold" />
            <span>Add-Ons &amp; Upgrades</span>
          </div>
          <span className="font-mono text-[10px] bg-obsidian text-gold px-2 py-0.5 font-bold">
            {addOns.filter((add) => !add.catalog_item).length} Items
          </span>
        </h3>

        {/* Create Add-on Form */}
        <form
          onSubmit={handleCreateAddon}
          className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-3 bg-canvas border border-line"
        >
          <div>
            <label className="block text-[10px] font-black uppercase text-neutral-600 mb-1">
              Add-On Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="Extra 8R Frame"
              value={newAddonName}
              onChange={(e) => setNewAddonName(e.target.value)}
              className="w-full p-2 border border-neutral-400 bg-panel font-semibold"
            />
          </div>
          <div>
            <label className="block text-[10px] font-black uppercase text-neutral-600 mb-1">
              Code (Optional)
            </label>
            <input
              type="text"
              placeholder="ADD-8R"
              value={newAddonCode}
              onChange={(e) => setNewAddonCode(e.target.value)}
              className="w-full p-2 border border-neutral-400 bg-panel uppercase font-bold"
            />
          </div>
          <div>
            <label className="block text-[10px] font-black uppercase text-neutral-600 mb-1">
              Amount (₱) <span className="text-red-500">*</span>
            </label>
            <input
              type="number"
              required
              min="0"
              value={newAddonCounter && newAddonRevenue === 'studio' ? 0 : newAddonAmount}
              disabled={newAddonCounter && newAddonRevenue === 'studio'}
              title={newAddonCounter && newAddonRevenue === 'studio' ? 'Priced by the cashier for each client' : undefined}
              onChange={(e) => setNewAddonAmount(Number(e.target.value))}
              className="w-full p-2 border border-neutral-400 bg-panel font-black"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              className="btn-tactile w-full py-2.5 bg-obsidian text-gold font-black uppercase flex items-center justify-center gap-1 cursor-pointer min-h-[38px]"
            >
              <Plus className="w-4 h-4" /> Add to Catalog
            </button>
          </div>
          <div className="sm:col-span-2">
            <PackageKindInput value={newAddonKind} onChange={setNewAddonKind} />
          </div>
          {newAddonKind !== 'walkin' && (
            <div className="sm:col-span-4">
              <PackageLevelsInput addOn kinds={levelKinds} value={newAddonLevels} onChange={setNewAddonLevels} />
            </div>
          )}
          <div className="sm:col-span-4">
            <RevenueInput addOn value={newAddonRevenue} onChange={(value) => {
              setNewAddonRevenue(value);
              if (value !== 'mua') setNewAddonRequiresMua(false);
            }} />
            <MuaRequirementInput checked={newAddonRequiresMua} onChange={(checked) => {
              setNewAddonRequiresMua(checked);
              if (checked) setNewAddonDefault(false);
            }}
              revenue={newAddonRevenue} amount={newAddonAmount} />
            <DefaultAddOnInput checked={newAddonDefault} onChange={(checked) => {
              setNewAddonDefault(checked);
              if (checked) setNewAddonRequiresMua(false);
            }} disabled={!newAddonRevenue} />
            <StudioShareInput value={newAddonShare} onChange={setNewAddonShare} revenue={newAddonRevenue} amount={newAddonAmount} />
            <CounterPricedInput checked={newAddonCounter} onChange={setNewAddonCounter} revenue={newAddonRevenue} />
          </div>
        </form>

        {/* Add-on List Grid: paged and searchable once long. */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {([
            ['School level', addOnLevel, setAddOnLevel, [['', 'All levels'], ['every', 'Every level (no level set)'],
              ...addOnLevelChoices.map((kind) => [kind.key, `${kind.label} only`])]],
            ['Revenue type', addOnRevenue, setAddOnRevenue, [['', 'Studio and MUA'], ['studio', 'Studio revenue'], ['mua', 'Other payment — MUA']]],
            ['Client type', addOnClient, setAddOnClient, [['', 'School and walk-in'], ['school', 'For school clients'], ['walkin', 'For walk-in clients']]],
          ] as const).map(([label, value, set, choices]) => (
            <label key={label} className="block">
              <span className="mb-1 block text-[11px] font-black uppercase">{label}</span>
              <select value={value} onChange={(event) => (set as (next: string) => void)(event.target.value)}
                className="min-h-10 w-full border border-neutral-400 bg-canvas px-2 text-sm text-ink">
                {(choices as readonly (readonly [string, string])[]).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
              </select>
            </label>
          ))}
        </div>
        {addOnFiltered && (
          <p className="m-0 flex flex-wrap items-center gap-2 text-[11px] text-neutral-600">
            Showing {filteredAddOns.length} of {soldAlone.length} add-ons.
            <button type="button" onClick={() => { setAddOnLevel(''); setAddOnRevenue(''); setAddOnClient(''); }}
              className="underline cursor-pointer">Clear filters</button>
          </p>
        )}
        {addOnFiltered && !filteredAddOns.length && (
          <p className="m-0 border border-dashed border-line p-4 text-center text-sm text-neutral-600">No add-on matches these filters.</p>
        )}
        <ListSearch pager={addOnPager} label="Search add-ons by name or code" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {addOnPager.items.map((add) => (
            <div
              key={add.id}
              className={`p-3 border-2 flex flex-wrap justify-between items-center gap-2 ${
                add.is_active !== false
                  ? 'bg-panel border-line'
                  : 'bg-neutral-100 border-neutral-300 opacity-60'
              }`}
            >
                <>
                  <div>
                    <span className="font-bold text-ink uppercase block">{add.name}</span>
                    <span className="font-mono font-black text-gold-soft">
                      {add.counter_priced ? 'Price set by the cashier' : `+${formatCurrency(add.amount)}`}
                    </span>
                    {add.code && (
                      <span className="text-[10px] text-neutral-500 ml-2">({add.code})</span>
                    )}
                    <div className="mt-1 flex flex-wrap gap-1">
                      <MuaRequirementBadge required={add.requires_mua} revenue={add.revenue_category} />
                      {add.default_when_no_mua && <span className="border border-gold bg-gold-wash px-2 py-0.5 text-[10px] font-bold uppercase text-gold-soft">Default service — confirmation required</span>}
                      <RevenueBadge value={add.revenue_category} />
                      {add.revenue_category === 'mua' && Number(add.studio_share) > 0 && (
                        <span className="px-2 py-0.5 text-[10px] font-bold uppercase border border-neutral-400">
                          Studio share {formatCurrency(Number(add.studio_share), { exact: true })}
                        </span>
                      )}
                      <span className="px-2 py-0.5 text-[10px] font-bold uppercase border border-neutral-400">{PACKAGE_KIND_LABELS[addOnKind(add)]}</span>
                      {packageLevels(add).length > 0 && (
                        <span className="px-2 py-0.5 text-[10px] font-bold uppercase border border-gold text-gold-soft">{levelLabel(packageLevels(add), levelKinds)} only</span>
                      )}
                    </div>
                  </div>
                  <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onToggleAddOnActive(add.id, add.is_active !== false)}
                      className={`px-1.5 py-0.5 text-[9px] font-bold uppercase border cursor-pointer ${
                        add.is_active !== false
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-400'
                          : 'bg-neutral-200 text-neutral-600'
                      }`}
                    >
                      {add.is_active !== false ? 'Active' : 'Off'}
                    </button>
                    <span className={recordActionGroup}>
                      <RecordActionButton variant="edit" recordName={add.name} onClick={() => startEditAddon(add)} />
                      <RecordActionButton variant="delete" recordName={add.name} onClick={() => promptDeleteAddOn(add)} />
                    </span>
                  </div>
                </>
              {editingAddonId === add.id && (
                <Modal title="Edit add-on" subtitle={add.name} icon={Sparkles} size="xl" onClose={() => setEditingAddonId(null)}
                  footer={<>
                    <button
                      type="button"
                      onClick={() => setEditingAddonId(null)}
                      className="btn-tactile min-h-[42px] px-5 bg-panel border border-line font-bold uppercase cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveAddonEdit}
                      className="btn-tactile min-h-[42px] px-6 bg-obsidian text-gold font-black uppercase border border-line cursor-pointer"
                    >
                      ✓ Save
                    </button>
                  </>}>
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
                        value={editAddonCounter && editAddonRevenue === 'studio' ? 0 : editAddonAmount}
                        disabled={editAddonCounter && editAddonRevenue === 'studio'}
                        onChange={(e) => setEditAddonAmount(Number(e.target.value))}
                        className="w-full p-1 border border-line bg-panel font-black"
                      />
                    </div>
                  </div>
                  <PackageKindInput value={editAddonKind} onChange={setEditAddonKind} />
                  {editAddonKind !== 'walkin' && <PackageLevelsInput addOn kinds={levelKinds} value={editAddonLevels} onChange={setEditAddonLevels} />}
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
                  <StudioShareInput value={editAddonShare} onChange={setEditAddonShare} revenue={editAddonRevenue} amount={editAddonAmount} />
                  <CounterPricedInput checked={editAddonCounter} onChange={setEditAddonCounter} revenue={editAddonRevenue} />
                  </div>
                </div>
                </Modal>
              )}
            </div>
          ))}
        </div>
        <ListPager pager={addOnPager} noun="add-ons" />
      </div>
      )}

      {/* Reusable Confirm Modal */}
      <ConfirmModal
        isOpen={confirmModalState.isOpen}
        title={confirmModalState.title}
        message={confirmModalState.message}
        confirmText="Confirm Delete"
        isDestructive={true}
        onConfirm={confirmModalState.action}
        onClose={() => setConfirmModalState((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
};
