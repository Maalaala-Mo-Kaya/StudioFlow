import type { StaffRole } from '../types';

export const STUDIO_INFO = {
  name: 'Hi-Light Studio',
  shortCode: 'HL',
  tagline: '"Brings out the BEST in YOU"',
  address: 'P. del Rosario St., Cebu City (near RD Pawnshop, opposite USC-Main)',
  shortAddress: 'P. del Rosario St., Cebu',
  hours: 'Studio Opens: 9:00 AM – 6:00 PM',
  phone: '032-2540886',
  facebook: 'www.fb.com/hi-light studio',
} as const;

/**
 * Make-up artist add-ons are charged on top of the package. Shown in the kiosk's Studio Terms &
 * Conditions for every client type (added to the walk-in terms when the admin's list lacks it).
 */
export const MUA_ADDON_CLAUSE = 'Make-up Artist (MUA) add-ons (make-up, grooming and other MUA services) are NOT part of the package price: they are added on top of the selected package, and the total job order is the package price plus all Studio and MUA add-ons.';

/**
 * The terms printed on the job order (school orders; walk-ins print the admin's walk-in terms).
 * The kiosk's terms include every one of them, so what a client agrees to at the kiosk is what the
 * job order they receive says.
 */
export const RECEIPT_TERMS_CLAUSES: ReadonlyArray<string> = [
  "The client agrees once they had seen and chosen their pictures and indicated the file names in the proofing form and he/she decided to do a retake, she/he will pay the full amount of the package again.",
  'The client agrees to pay a downpayment of any amount, or the full amount, of the package chosen upon pictorial and pay the remaining balance first once the pictures are ready for printing. Pictures will only be printed after receipt of final/full payment within the aforementioned time period.',
  "Hi-Light studio takes ownership of the pictures and image files and may request the right to use for the production of the company's advertising materials such as tarpaulins and studio displays.",
  'The pictures will be available for pick up GENERALLY within 75 WORKING DAYS from the date of the pictorial but no later than 120 working days.',
  'Hi-Light studio has the right to dispose unclaimed jobs after 365 days from the date of its completion. ALL SOFTCOPIES WILL BE DISPOSED A YEAR AFTER FROM THE DATE OF THE PICTORIAL and NO REFUND for UNCLAIMED PICTURES.',
  'Soft copies are provided upon delivery of the pictures through google drive or USB.',
  'Upon signing this Job Order Receipt the client agrees with the foregoing terms and conditions.',
];

/**
 * The kiosk's Studio Terms & Conditions (school clients, and walk-ins until the admin saves their
 * own list): the kiosk-only clauses, then the job order's own terms, word for word. Agreed to on
 * the Review & sign step, right above the signature.
 */
export const REGISTRATION_TERMS_CLAUSES: ReadonlyArray<string> = [
  'Hair and make-up are included only when listed in the selected package or purchased as an add-on.',
  MUA_ADDON_CLAUSE,
  'Strictly NO Make-up retouch inside the studio.',
  'Check your schedules before paying (Date & Time of pictorial).',
  'Keep your job order (claim stub) for verification and claiming of your pictures.',
  'Downpayment is NON-REFUNDABLE.',
  ...RECEIPT_TERMS_CLAUSES,
];

/**
 * What to know before choosing, shown on the kiosk's first step (a summary of the terms above; the
 * client reads and agrees to the full terms when signing).
 */
export const KIOSK_KEY_POINTS: ReadonlyArray<string> = [
  'Make-up Artist (MUA) services are charged on top of the package price.',
  'Pay in full, or a downpayment of any amount now; the balance is paid before your pictures are printed. Downpayments are non-refundable.',
  'A retake after you have chosen your pictures costs the full package price again.',
  'Pictures are ready for pickup generally within 75 working days of the pictorial.',
];

export const PROTECTED_SYSTEM_USERNAMES: ReadonlyArray<string> = [
  'admin',
  'cashier',
  'photographer',
];


export const ADMIN_STATION_LINKS: ReadonlyArray<{
  id: string;
  label: string;
}> = [
  { id: 'admin', label: 'Admin' },
  { id: 'cashier', label: 'Cashier' },
  { id: 'photographer', label: 'Queue' },
  { id: 'mua', label: 'MUA' },
  { id: 'chooser', label: 'Chooser' },
  { id: 'register', label: 'Form' },
];

export const ROLE_DEFAULT_ROUTE: Record<StaffRole, string> = {
  admin: 'admin',
  cashier: 'cashier',
  photographer: 'photographer',
  mua: 'mua',
  chooser: 'chooser',
};

export const VALID_APP_ROUTES = [
  'register',
  'login',
  'cashier',
  'photographer',
  'admin',
  'mua',
  'chooser',
] as const;

export const PAYMENT_METHOD_OPTIONS = [
  { value: 'cash', label: 'Cash' },
  { value: 'gcash', label: 'GCash' },
  { value: 'maya', label: 'Maya' },
  { value: 'card', label: 'Bank / Card' },
] as const;

/**
 * One-tap reasons in the cashier's discount box (the cashier can still type any reason).
 * Every discount needs a reason: it prints on the receipt and goes to the ledger and the Audit Export.
 */
export const DISCOUNT_REASONS: ReadonlyArray<string> = [
  'Promo',
  'Returning client',
  'Student council officer',
  'Group / batch discount',
  'Price adjustment',
  'Approved by management',
];
