import type { StaffRole } from '../../types';

/** What each role is called, and in a line what it opens (App.tsx, the role checks in pb_hooks). */
export const STAFF_ROLES: Record<StaffRole, { label: string; summary: string }> = {
  cashier: {
    label: 'Cashier',
    summary: 'Payments, receipts, job order edits, day close',
  },
  photographer: {
    label: 'Photographer',
    summary: 'Photo Floor: queue, cameras, shots',
  },
  mua: {
    label: 'MUA',
    summary: 'Makeup queue and own services',
  },
  chooser: {
    label: 'Chooser',
    summary: 'Photo choosing and send to edits',
  },
  admin: {
    label: 'Studio Admin',
    summary: 'Everything, including money and staff',
  },
};

export const STAFF_ROLE_ORDER = Object.keys(STAFF_ROLES) as StaffRole[];
