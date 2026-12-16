import type { StaffRole } from '../../types';

/**
 * What each role is called, and in a line what it opens (App.tsx, the role checks in pb_hooks).
 * `does` is the plain wording of the New account popup, for someone who doesn't know the station names.
 */
export const STAFF_ROLES: Record<StaffRole, { label: string; summary: string; does: string }> = {
  cashier: {
    label: 'Cashier',
    summary: 'Payments, receipts, job order edits, day close',
    does: 'Takes payments and prints receipts',
  },
  photographer: {
    label: 'Photographer',
    summary: 'Photo Floor: queue, cameras, shots',
    does: 'Takes the pictures on the Photo Floor',
  },
  mua: {
    label: 'Makeup Artist',
    summary: 'Makeup queue and own services',
    does: 'Does hair and makeup for clients',
  },
  chooser: {
    label: 'Photo Chooser',
    summary: 'Photo choosing and send to edits',
    does: 'Helps clients choose their photos',
  },
  admin: {
    label: 'Studio Admin',
    summary: 'Everything, including money and staff',
    does: 'Owner or manager: can see and change everything',
  },
};

export const STAFF_ROLE_ORDER = Object.keys(STAFF_ROLES) as StaffRole[];
