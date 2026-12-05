import type React from 'react';
import {
  Aperture, BookOpenCheck, Building, FolderOutput, Frame, Globe, HardDrive, History, LayoutDashboard, ListChecks,
  Package as PackageIcon, QrCode, Receipt, ScanText, Settings, ShieldCheck, Shapes, TrendingUp, TriangleAlert,
  UploadCloud, Users,
} from 'lucide-react';
import type { AdminTab } from './useAdminData';

type Icon = React.ComponentType<{ className?: string }>;

export interface AdminPage { id: AdminTab; label: string; icon: Icon; danger?: boolean }
export type AdminGroupId = 'dashboard' | 'clients' | 'floor' | 'catalog' | 'settings';
export interface AdminGroup {
  id: AdminGroupId;
  label: string;
  icon: Icon;
  /** Its pages, shown as sub-tabs (the first opens when the group is chosen the first time). */
  pages: AdminPage[];
  /** Which count from the page shows as the group's badge. */
  badge?: 'students' | 'packages';
}

/**
 * The admin menu: 5 groups, each with its pages as sub-tabs (sidebar and the bar at the top of the
 * page). Every page is the same as before; only its place in the menu changed.
 */
export const ADMIN_GROUPS: AdminGroup[] = [
  {
    id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard,
    pages: [
      { id: 'metrics', label: 'Analytics & Overview', icon: TrendingUp },
      { id: 'ledger', label: 'Settlement & Ledger', icon: BookOpenCheck },
      { id: 'expenses', label: 'Expenses', icon: Receipt },
      { id: 'activity', label: 'Activity Log', icon: History },
    ],
  },
  {
    id: 'clients', label: 'Clients', icon: Users, badge: 'students',
    pages: [
      { id: 'students', label: 'Clients Directory', icon: Users },
      { id: 'framing', label: 'Production & Pickup', icon: Frame },
      { id: 'roster', label: 'Master Roster', icon: UploadCloud },
    ],
  },
  {
    id: 'floor', label: 'Studio Floor', icon: Aperture,
    pages: [
      { id: 'workflow', label: 'Makeup & Photo Selection', icon: ListChecks },
      { id: 'edits', label: 'For Edits', icon: FolderOutput },
      { id: 'camera', label: 'Camera Import', icon: Aperture },
      { id: 'storage', label: 'Storage', icon: HardDrive },
    ],
  },
  {
    id: 'catalog', label: 'Catalog', icon: PackageIcon, badge: 'packages',
    pages: [
      { id: 'packages', label: 'Packages & Add-ons', icon: PackageIcon },
      { id: 'catalog-import', label: 'Import from File', icon: ScanText },
      { id: 'orgs', label: 'Schools & Courses', icon: Building },
      { id: 'clients', label: 'Client Types & Sessions', icon: Shapes },
    ],
  },
  {
    id: 'settings', label: 'Settings', icon: Settings,
    pages: [
      { id: 'staff', label: 'Staff Accounts', icon: ShieldCheck },
      { id: 'qr-codes', label: 'QR Code Generator', icon: QrCode },
      { id: 'owner', label: 'Owner Online', icon: Globe },
      { id: 'devcon', label: 'DEV CON', icon: TriangleAlert, danger: true },
    ],
  },
];

export const ADMIN_TABS: AdminTab[] = ADMIN_GROUPS.flatMap((group) => group.pages.map((page) => page.id));

export function groupOf(tab: AdminTab): AdminGroup {
  return ADMIN_GROUPS.find((group) => group.pages.some((page) => page.id === tab)) ?? ADMIN_GROUPS[0];
}

export function pageOf(tab: AdminTab): AdminPage {
  return groupOf(tab).pages.find((page) => page.id === tab) ?? ADMIN_GROUPS[0].pages[0];
}

// The page open last in each group (this device), so choosing a group goes back to it.
const lastKey = 'studioflow-admin-last-page';

export function lastPageOf(group: AdminGroup): AdminTab {
  try {
    const saved = JSON.parse(localStorage.getItem(lastKey) || '{}') as Record<string, string>;
    const page = group.pages.find((item) => item.id === saved[group.id]);
    if (page) return page.id;
  } catch { /* the first page */ }
  return group.pages[0].id;
}

export function rememberPage(tab: AdminTab) {
  try {
    const saved = JSON.parse(localStorage.getItem(lastKey) || '{}') as Record<string, string>;
    saved[groupOf(tab).id] = tab;
    localStorage.setItem(lastKey, JSON.stringify(saved));
  } catch { /* this visit only */ }
}
