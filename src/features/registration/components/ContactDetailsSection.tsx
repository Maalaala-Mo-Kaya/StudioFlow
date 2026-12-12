import React from 'react';
import { emailMax, validationProps, type RegistrationErrors } from '../registrationValidation';
import { RegistrationFieldError } from './RegistrationFieldError';

interface ContactDetailsSectionProps {
  mobileNumber: string;
  onMobileNumberChange: (value: string) => void;
  email: string;
  onEmailChange: (value: string) => void;
  errors: RegistrationErrors;
}

export const ContactDetailsSection: React.FC<ContactDetailsSectionProps> = ({
  mobileNumber,
  onMobileNumberChange,
  email,
  onEmailChange,
  errors,
}) => {
  return (
    <section aria-labelledby="sec-contact">
      <div className="flex items-center justify-between pb-2.5 border-b-2 border-line mb-5">
        <h2
          id="sec-contact"
          className="text-xs sm:text-sm font-black uppercase tracking-[0.15em] text-ink m-0"
        >
          Contact Details
        </h2>
        <span className="font-mono text-[10px] text-neutral-500 uppercase">For your photo updates</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="registration-mobile_number" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            Mobile Number <span className="text-red-600">*</span>
          </label>
          <input
            {...validationProps('mobile_number', errors.mobile_number)}
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            maxLength={11}
            required
            placeholder="09170000000"
            value={mobileNumber}
            // Digits only, 11 at most: anything else typed or pasted (dashes, spaces, letters) is dropped.
            onChange={(e) => onMobileNumberChange(e.target.value.replace(/\D/g, '').slice(0, 11))}
            className="w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line aria-invalid:border-red-600 aria-invalid:focus:border-red-600 bg-canvas focus:bg-panel font-mono font-bold"
          />
          <p className="mt-1 text-[10px] font-mono text-neutral-500">11 digits, starting with 09 ({mobileNumber.length}/11)</p>
          <RegistrationFieldError field="mobile_number" errors={errors} />
        </div>
        <div>
          <label htmlFor="registration-email" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            Email Address <span className="font-normal text-neutral-500">(Optional)</span>
          </label>
          <input
            {...validationProps('email', errors.email)}
            type="email"
            maxLength={emailMax}
            placeholder="name@email.com"
            value={email}
            onChange={(e) => onEmailChange(e.target.value)}
            className="w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line aria-invalid:border-red-600 aria-invalid:focus:border-red-600 bg-canvas focus:bg-panel font-semibold"
          />
          <RegistrationFieldError field="email" errors={errors} />
        </div>
      </div>
    </section>
  );
};
