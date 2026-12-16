import type { StaffRole } from '../../types';

/** What each role is called and can do (the stations in App.tsx, the role checks in pb_hooks). */
export const STAFF_ROLES: Record<StaffRole, { label: string; summary: string; can: string[] }> = {
  cashier: {
    label: 'Cashier',
    summary: 'Payments, receipts, job order edits, day close',
    can: [
      'Take payments and print receipts', 'Give priority numbers', 'Edit job orders and add add-ons',
      'Release finished orders', 'Record expenses, wages and school share', 'Record cash taken and the makeup staff share',
      'Close their own day', 'Register clients at the counter',
    ],
  },
  photographer: {
    label: 'Photographer',
    summary: 'Photo Floor: queue, cameras, shots',
    can: [
      'Work the Photo Floor queue', 'Link a camera to a client', 'Check, delete and label their own shots',
      'Add photos from a memory card', 'Mark clients done and re-shoot them', 'Register clients at the counter',
    ],
  },
  mua: {
    label: 'MUA',
    summary: 'Makeup queue and own services',
    can: ['See the makeup queue', 'Claim, start and finish a makeup', 'See their own completed services'],
  },
  chooser: {
    label: 'Chooser',
    summary: 'Photo choosing and send to edits',
    can: ['Help clients choose their photos', 'Write notes for the editor', 'Send chosen photos to edits', 'Mark clients done with photos'],
  },
  admin: {
    label: 'Studio Admin',
    summary: 'Everything, including money and staff',
    can: [
      'Use the Cashier and Photo Floor stations', 'Manage packages, add-ons and schools', 'See clients, the ledger and reports',
      'Void payments, cancel and restore orders', 'Manage staff accounts', 'Set up cameras, storage and settings',
    ],
  },
};

export const STAFF_ROLE_ORDER = Object.keys(STAFF_ROLES) as StaffRole[];
