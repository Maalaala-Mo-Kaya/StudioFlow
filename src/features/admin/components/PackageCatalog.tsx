import React, { useMemo, useState } from 'react';
import { Gift, LayoutGrid, List, ListChecks, Package as PackageIcon, Search } from 'lucide-react';
import { RecordActionButton, recordActionGroup } from '../../../components/common/RecordActionButton';
import { InclusionTreeView } from '../../../components/common/InclusionTreeView';
import { Modal } from '../../../components/common/Modal';
import type { AddOn, Organization, Package } from '../../../types';
import { schoolNote, schoolsOf } from '../../../utils/schoolOffer';
import { formatCurrency, parsePackageInclusions } from '../../../utils/formatters';
import { parseInclusionTree } from '../../../utils/inclusions';
import { optionGroups } from '../../../utils/packageOptions';
import { packagePhotoUrls } from '../../../utils/packagePhotos';
import type { PackageKind } from '../useAdminData';
import { PACKAGE_KIND_LABELS } from '../packageLabels';
import { packageLevels } from '../../../utils/levelKinds';
import { MuaRequirementBadge, RevenueBadge } from './PackageFormInputs';
import { NewButton, ViewButton } from './CatalogToolbar';
import { useAlignedBlocks } from '../../../hooks/useAlignedBlocks';

type Layout = 'cards' | 'list';
type StatusFilter = 'all' | 'active' | 'archived';
/** 'only:<school id>' = the packages made for that school. */
type KindFilter = 'all' | 'school' | 'walkin' | `only:${string}`;
type Sort = 'name' | 'code' | 'price-asc' | 'price-desc';

/** Cards are heavy (each draws its whole contents): show them a page at a time. List rows are light. */
const PAGE = { cards: 12, list: 50 } as const;
/** The chosen layout, per device. */
const LAYOUT_KEY = 'studioflow-package-catalog-layout';

function savedLayout(): Layout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'cards' ? 'cards' : 'list';
  } catch {
    return 'list';
  }
}

const isActive = (pkg: Package) => pkg.is_active !== false;
const kindOf = (pkg: Package) => (pkg.client_kind || 'school') as PackageKind;

interface PackageCatalogProps {
  packages: Package[];
  /** The package open in the builder (highlighted). */
  editingId: string | null;
  onEdit: (pkg: Package) => void;
  onDelete: (pkg: Package) => void;
  onToggleActive: (pkg: Package) => void;
  onCreate: () => void;
  /** Starts a new package that begins as this one (a school's own version). */
  onCopy: (pkg: Package) => void;
  organizations: Organization[];
  addOns?: AddOn[];
  /** The price list export, shown in the toolbar. */
  exportControl: React.ReactNode;
}

/**
 * The admin's package list: cards (everything at a glance) or a compact list (many packages; a row opens
 * the package's details in a popup). Search, filters and sort work in both; long lists show a page at a time.
 */
export const PackageCatalog: React.FC<PackageCatalogProps> = ({ packages, editingId, onEdit, onDelete, onToggleActive, onCreate, onCopy, organizations, addOns = [], exportControl }) => {

  const [layout, setLayoutState] = useState<Layout>(savedLayout);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [kind, setKind] = useState<KindFilter>('all');
  const [sort, setSort] = useState<Sort>('name');
  const [shown, setShown] = useState<number>(PAGE[layout]);
  const [openId, setOpenId] = useState<string | null>(null);

  const setLayout = (next: Layout) => {
    setLayoutState(next);
    setShown(PAGE[next]);
    try { localStorage.setItem(LAYOUT_KEY, next); } catch { /* optional */ }
  };

  const filtered = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = packages.filter((pkg) => {
      if (status === 'active' && !isActive(pkg)) return false;
      if (status === 'archived' && isActive(pkg)) return false;
      // A "both" package is offered to school and walk-in clients alike.
      if (kind.startsWith('only:')) {
        if (!schoolsOf(pkg).includes(kind.slice(5))) return false;
      } else if (kind !== 'all' && kindOf(pkg) !== kind && kindOf(pkg) !== 'both') return false;
      const text = `${pkg.code} ${pkg.name} ${pkg.tagline ?? ''}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    const byName = (a: Package, b: Package) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code);
    const compare: Record<Sort, (a: Package, b: Package) => number> = {
      name: byName,
      code: (a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }) || byName(a, b),
      'price-asc': (a, b) => a.amount - b.amount || byName(a, b),
      'price-desc': (a, b) => b.amount - a.amount || byName(a, b),
    };
    return list.sort(compare[sort]);
  }, [packages, query, status, kind, sort]);

  // A filter change starts again from the first page.
  const resetPage = () => setShown(PAGE[layout]);
  const visible = filtered.slice(0, shown);
  const open = openId ? packages.find((pkg) => pkg.id === openId) ?? null : null;
  const activeCount = packages.filter(isActive).length;
  const filtering = Boolean(query.trim()) || status !== 'all' || kind !== 'all';

  const select = 'min-h-[38px] max-w-[11rem] border border-line bg-panel px-2 text-[11px] font-bold uppercase cursor-pointer';
  const edit = (pkg: Package) => { setOpenId(null); onEdit(pkg); };

  return (
    <div className="bg-panel border-2 border-line shadow-lux p-3 sm:p-4 space-y-3">
      {/* One row: find, filter, order, list or cards, export, add. */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex-1 min-w-[150px]">
          <span className="sr-only">Search packages</span>
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-neutral-500" aria-hidden="true" />
          <input type="search" value={query} placeholder="Search code or name…"
            onChange={(event) => { setQuery(event.target.value); resetPage(); }}
            className="w-full min-h-[38px] border border-line bg-panel pl-7 pr-2 text-xs" />
        </label>
        <select aria-label="Status" value={status} className={select}
          onChange={(event) => { setStatus(event.target.value as StatusFilter); resetPage(); }}>
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
        </select>
        <select aria-label="Client type" value={kind} className={select}
          onChange={(event) => { setKind(event.target.value as KindFilter); resetPage(); }}>
          <option value="all">All clients</option>
          <option value="school">School</option>
          <option value="walkin">Walk-in</option>
          {organizations.filter((org) => packages.some((pkg) => schoolsOf(pkg).includes(org.id)))
            .map((org) => <option key={org.id} value={`only:${org.id}`}>{org.code || org.name} only</option>)}
        </select>
        <select aria-label="Sort by" value={sort} className={select} onChange={(event) => setSort(event.target.value as Sort)}>
          <option value="name">Name A–Z</option>
          <option value="code">Code</option>
          <option value="price-asc">Price: low to high</option>
          <option value="price-desc">Price: high to low</option>
        </select>
        <ViewButton label={layout === 'list' ? 'Card view' : 'List view'} icon={layout === 'list' ? LayoutGrid : List}
          onClick={() => setLayout(layout === 'list' ? 'cards' : 'list')} />
        {exportControl}
        <NewButton label="New package" onClick={onCreate} />
      </div>
      <p className="m-0 flex flex-wrap items-center gap-2 text-[11px] text-neutral-600" aria-live="polite">
        {filtering ? `${filtered.length} of ${packages.length} packages` : `${packages.length} packages · ${activeCount} active`}
        {filtering && (
          <button type="button" onClick={() => { setQuery(''); setStatus('all'); setKind('all'); resetPage(); }}
            className="underline cursor-pointer">Clear</button>
        )}
      </p>

      {!filtered.length ? (
        <p className="p-6 text-center border border-dashed border-neutral-400 text-neutral-500">
          {packages.length ? 'No package matches. Change the search or filters.' : 'No packages yet. Press New package.'}
        </p>
      ) : layout === 'cards' ? (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {visible.map((pkg) => (
            <div key={pkg.id} className={`p-3.5 border-2 space-y-2 ${isActive(pkg) ? 'bg-panel border-line' : 'bg-neutral-100 border-neutral-300 opacity-60'} ${
              editingId === pkg.id ? 'ring-2 ring-gold' : ''}`}>
              <PackageHeading pkg={pkg} onEdit={() => onEdit(pkg)} onDelete={() => onDelete(pkg)} onToggleActive={() => onToggleActive(pkg)} />
              <PackageDetails pkg={pkg} organizations={organizations} addOns={addOns} />
              <button type="button" onClick={() => onCopy(pkg)}
                className="btn-tactile min-h-9 cursor-pointer border border-line px-3 text-[10px] font-black uppercase">Make a copy</button>
            </div>
          ))}
        </div>
      ) : (
        <PackageRows organizations={organizations} packages={visible} editingId={editingId} onOpen={(pkg) => setOpenId(pkg.id)}
          onEdit={onEdit} onDelete={onDelete} onToggleActive={onToggleActive} />
      )}

      {filtered.length > visible.length && (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <span className="text-[11px] text-neutral-600">Showing {visible.length} of {filtered.length}</span>
          <button type="button" onClick={() => setShown((count) => count + PAGE[layout])}
            className="btn-tactile min-h-[34px] px-3 border border-line text-[10px] font-black uppercase cursor-pointer hover:bg-gold-wash">
            Show {Math.min(PAGE[layout], filtered.length - visible.length)} more
          </button>
          <button type="button" onClick={() => setShown(filtered.length)}
            className="min-h-[34px] px-3 text-[10px] font-bold uppercase underline cursor-pointer">
            Show all
          </button>
        </div>
      )}

      {/* A list row's details: everything a card shows, with the photos and the same actions. */}
      {open && (
        <Modal title={open.name} subtitle={`${open.code} · ${formatCurrency(open.amount)}`} icon={PackageIcon} size="lg" onClose={() => setOpenId(null)}
          footer={(
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ActiveToggle pkg={open} onToggle={() => onToggleActive(open)} />
              <span className="flex gap-2">
                <button type="button" onClick={() => onDelete(open)}
                  className="btn-tactile min-h-[38px] px-3 border border-red-600 text-red-600 text-[11px] font-black uppercase cursor-pointer">
                  Delete
                </button>
                <button type="button" onClick={() => { setOpenId(null); onCopy(open); }}
                  className="btn-tactile min-h-[38px] px-3 border border-line text-[11px] font-black uppercase cursor-pointer">
                  Make a copy
                </button>
                <button type="button" onClick={() => edit(open)}
                  className="btn-tactile min-h-[38px] px-4 bg-obsidian text-gold border border-line text-[11px] font-black uppercase cursor-pointer">
                  Edit package
                </button>
              </span>
            </div>
          )}>
          <div className="space-y-3 font-mono text-xs">
            <PackagePhotos pkg={open} />
            {open.tagline && <p className="font-sans text-sm text-neutral-600">{open.tagline}</p>}
            <PackageDetails pkg={open} organizations={organizations} addOns={addOns} />
          </div>
        </Modal>
      )}
    </div>
  );
};

/** Code, name, price, cover photo, Active switch, Edit / Delete: the top of a card. */
const PackageHeading: React.FC<{ pkg: Package; onEdit: () => void; onDelete: () => void; onToggleActive: () => void }> = ({
  pkg, onEdit, onDelete, onToggleActive,
}) => {
  const [cover] = packagePhotoUrls(pkg, 'card');
  return (
    <div className="flex justify-between items-start gap-2">
      <Cover src={cover} className="w-16 h-12" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-black bg-obsidian text-gold px-1.5 py-0.5 uppercase">{pkg.code}</span>
          <span className="font-bold text-sm text-ink uppercase">{pkg.name}</span>
        </div>
        <div className="font-mono text-sm font-black text-gold-soft mt-1">{formatCurrency(pkg.amount)}</div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <ActiveToggle pkg={pkg} onToggle={onToggleActive} />
        <span className={recordActionGroup}>
          <RecordActionButton variant="edit" recordName={pkg.name} onClick={onEdit} />
          <RecordActionButton variant="delete" recordName={pkg.name} onClick={onDelete} />
        </span>
      </div>
    </div>
  );
};

/** Badges, contents, options and freebies: the body of a card, and of a list row's popup. */
const PackageDetails: React.FC<{ pkg: Package; organizations: Organization[]; addOns: AddOn[] }> = ({ pkg, organizations, addOns }) => {
  const freebies = [
    ...parsePackageInclusions(pkg.freebies),
    ...(pkg.free_add_ons ?? []).map((id) => addOns.find((a) => a.id === id)).filter((a): a is AddOn => !!a && a.is_active !== false && a.revenue_category === 'mua')
      .map((a) => `${a.name}${a.gender === 'male' || a.gender === 'female' ? ` · ${a.gender} only` : ''}${a.default_when_no_mua ? ' · automatic' : ''}`),
  ];
  return (
    <>
      <div className="flex flex-wrap gap-1">
        <span className="px-2 py-0.5 text-[10px] font-bold uppercase border border-neutral-400">{PACKAGE_KIND_LABELS[kindOf(pkg)]}</span>
        {packageLevels(pkg).length > 0 && kindOf(pkg) !== 'walkin' && <span className="px-2 py-0.5 text-[10px] font-bold uppercase border border-gold text-gold-soft" title="Shown at the kiosk only to these school levels">{packageLevels(pkg).join(' / ')} only</span>}
        {schoolNote(pkg, organizations) && <span className="px-2 py-0.5 text-[10px] font-bold uppercase border border-gold bg-gold-wash text-ink">{schoolNote(pkg, organizations)}</span>}
        <MuaRequirementBadge required={pkg.requires_mua} revenue={pkg.revenue_category} />
        <RevenueBadge value={pkg.revenue_category} />
        {!pkg.structure && <span className="px-2 py-0.5 text-[10px] font-bold uppercase border border-amber-500 text-amber-800">Not built yet: open to build</span>}
      </div>
      <InclusionTreeView inclusions={parseInclusionTree(pkg.inclusions)} variant="compact" />
      {optionGroups(pkg).map((g) => (
        <div key={g.id} className="flex flex-wrap items-center gap-1 text-[10px]">
          <ListChecks className="w-3 h-3 text-gold" />
          <b className="uppercase">{g.name}:</b>
          {g.replaces && <span>keep {g.replaces}{g.replaces_for && g.replaces_for !== 'all' ? ` (${g.replaces_for} only)` : ''} or</span>}
          {g.choices.map((c) => <span key={c.id} className="px-1.5 border border-neutral-400">{c.label}{c.for !== 'all' ? ` · ${c.for}` : ''}</span>)}
        </div>
      ))}
      {freebies.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="flex items-center gap-1 text-[10px] font-black uppercase text-gold-soft"><Gift className="w-3 h-3" /> Freebies:</span>
          {freebies.map((item, i) => <span key={i} className="px-2 py-0.5 text-[10px] border border-gold text-gold-soft">{item}</span>)}
        </div>
      )}
    </>
  );
};

/** The compact list: one row per package; clicking a row opens its details. */
const PackageRows: React.FC<{
  organizations: Organization[];
  packages: Package[];
  editingId: string | null;
  onOpen: (pkg: Package) => void;
  onEdit: (pkg: Package) => void;
  onDelete: (pkg: Package) => void;
  onToggleActive: (pkg: Package) => void;
}> = ({ organizations, packages, editingId, onOpen, onEdit, onDelete, onToggleActive }) => {
  const tableRef = useAlignedBlocks();
  return (
  <div className="overflow-x-auto border border-line">
    <table ref={tableRef} className="w-full min-w-[720px] border-collapse text-xs [&_th]:text-center [&_td]:text-center">
      <thead>
        <tr className="bg-obsidian text-gold text-left text-[10px] uppercase tracking-wider">
          <th className="p-2 w-14"><span className="sr-only">Photo</span></th>
          <th className="p-2">Code</th>
          <th className="p-2">Package</th>
          <th className="p-2 text-right">Price</th>
          <th className="p-2">Clients</th>
          <th className="p-2">Revenue</th>
          <th className="p-2">Status</th>
          <th className="p-2 text-right">Actions</th>
        </tr>
      </thead>
      <tbody>
        {packages.map((pkg) => {
          const [cover] = packagePhotoUrls(pkg, 'card');
          return (
            <tr key={pkg.id} onClick={() => onOpen(pkg)}
              className={`border-t border-line cursor-pointer hover:bg-gold-wash [&>td]:py-0.5 ${isActive(pkg) ? '' : 'opacity-60'} ${
                editingId === pkg.id ? 'outline-2 outline-gold -outline-offset-2' : ''}`}>
              <td className="p-1.5"><span className="flex justify-center"><Cover src={cover} className="w-12 h-9" /></span></td>
              <td className="p-2 font-black text-gold-soft uppercase whitespace-nowrap">{pkg.code}</td>
              <td className="p-2 text-left!">
                <div data-block="name" className="mx-auto w-fit max-w-full">
                  {/* The name is the keyboard way in: a button that opens the details. */}
  
                  <button type="button" onClick={(event) => { event.stopPropagation(); onOpen(pkg); }}
  
                    className="text-left font-bold uppercase text-ink hover:underline cursor-pointer">
  
                    {pkg.name}
  
                  </button>
  
                  {!pkg.structure && <span className="ml-2 text-[9px] font-bold uppercase text-amber-700">Not built yet</span>}
                  {schoolNote(pkg, organizations) && <span className="ml-2 text-[9px] font-bold uppercase text-gold-soft">{schoolNote(pkg, organizations)}</span>}
                </div>
              </td>
              <td className="p-2 text-right font-black text-gold-soft whitespace-nowrap">{formatCurrency(pkg.amount)}</td>
              <td className="p-2 text-[10px] uppercase whitespace-nowrap">{PACKAGE_KIND_LABELS[kindOf(pkg)]}{packageLevels(pkg).length > 0 && kindOf(pkg) !== 'walkin' ? ` · ${packageLevels(pkg).join(' / ')} only` : ''}</td>
              <td className="p-2"><RevenueBadge value={pkg.revenue_category} /></td>
              {/* The controls work on their own, without opening the details. */}
              <td className="p-2" onClick={(event) => event.stopPropagation()}>
                <ActiveToggle pkg={pkg} onToggle={() => onToggleActive(pkg)} />
              </td>
              <td className="p-2 text-right" onClick={(event) => event.stopPropagation()}>
                <span className={recordActionGroup}>
                  <RecordActionButton variant="edit" recordName={pkg.name} onClick={() => onEdit(pkg)} />
                  <RecordActionButton variant="delete" recordName={pkg.name} onClick={() => onDelete(pkg)} />
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
  );
};

const ActiveToggle: React.FC<{ pkg: Package; onToggle: () => void }> = ({ pkg, onToggle }) => (
  <button type="button" onClick={onToggle} title={isActive(pkg) ? 'Offered at the kiosk: click to archive' : 'Archived: click to offer it again'}
    className={`px-2 py-0.5 text-[10px] font-bold uppercase border cursor-pointer ${isActive(pkg)
      ? 'bg-emerald-100 text-emerald-800 border-emerald-400' : 'bg-neutral-200 text-neutral-600 border-neutral-400'}`}>
    {isActive(pkg) ? 'Active' : 'Archived'}
  </button>
);

const Cover: React.FC<{ src?: string; className: string }> = ({ src, className }) => (src
  ? <img src={src} alt="" loading="lazy" className={`${className} shrink-0 object-cover border border-line`} />
  : <span className={`${className} shrink-0 flex items-center justify-center border border-dashed border-neutral-400 text-[8px] font-black uppercase text-neutral-500 text-center leading-tight`}>No photo</span>);

/** The package's photos in the details popup (flyer first), small. */
const PackagePhotos: React.FC<{ pkg: Package }> = ({ pkg }) => {
  const photos = packagePhotoUrls(pkg, 'card');
  if (!photos.length) return null;
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {photos.map((src, index) => (
        <img key={src} src={src} alt={index ? `Sample ${index}` : 'Flyer'} loading="lazy" className="h-28 shrink-0 object-cover border border-line" />
      ))}
    </div>
  );
};
