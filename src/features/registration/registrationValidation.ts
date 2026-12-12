export const registrationFields = [
  'client_kind', 'family_name', 'given_name', 'middle_name', 'gender', 'organization', 'level', 'course', 'section',
  'session_type', 'event_date', 'event_venue', 'email',
  'mobile_number', 'package', 'package_options', 'makeup_look', 'makeup_look_note', 'downpayment', 'terms_accepted', 'signature',
] as const;

type RegistrationField = typeof registrationFields[number];
export type RegistrationErrors = Partial<Record<RegistrationField, string>>;

export const genderOptions = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
] as const;

export const packageRequiredMessage = 'Please select a Job Order Package to continue.';

// Keep in sync with pb_hooks/studio_photo_names.cjs.
export const registrationNameLimit = 25;
// A name has no digits or symbols (accents, spaces, hyphens, apostrophes and periods are fine: "DE LA CRUZ", "O'BRIEN", "JR.").
// Keep in sync with pb_hooks/registration_validation.pb.js.
export const nameBadCharacters = /[0-9_@#$%^&*()+=<>/\\|?!:;"{}[\]~`,]/;
export const nameLettersMessage = (label: string) => `${label} can only have letters. Write a suffix as JR., SR., III or IV (not 2ND or 4TH).`;
// Keep in sync with pb_hooks/registration_validation.pb.js (an email address is at most 254 characters).
export const emailMax = 254;
export const studentIdMax = 80;

// Keep the contact formats in sync with pb_hooks/registration_validation.pb.js.
export const emailPattern = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
export const mobilePattern = /^(?:0|\+?63)9\d{9}$/;

export function validationProps(field: RegistrationField, error?: string) {
  const id = `registration-${field}`;
  return {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : undefined,
  };
}
