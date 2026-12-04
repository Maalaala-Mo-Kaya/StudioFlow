import React from 'react';
import { ArrowRight, Camera, GraduationCap, School } from 'lucide-react';
import { validationProps, type RegistrationErrors } from '../registrationValidation';
import { RegistrationFieldError } from './RegistrationFieldError';
import type { StartChoice } from '../startChoices';

/** Step 1: one tap on who the client is, and the packages for them come next. */
export const StartPicker: React.FC<{
  choices: readonly StartChoice[];
  value: string;
  onChoose: (choice: StartChoice) => void;
  errors: RegistrationErrors;
}> = ({ choices, value, onChoose, errors }) => (
  <section aria-labelledby="sec-start" className="py-2">
    <h2 id="sec-start" className="m-0 text-center text-xl sm:text-3xl font-black uppercase tracking-tight text-ink">
      Who is <span className="text-gold">registering?</span>
    </h2>
    <p className="mt-2 mb-6 text-center text-sm text-neutral-600">Tap one to see your packages.</p>
    <div {...validationProps('client_kind', errors.client_kind)} role="radiogroup" aria-labelledby="sec-start" tabIndex={-1}
      className={`mx-auto grid max-w-4xl gap-4 outline-none ${choices.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
      {choices.map((choice) => {
        const selected = value === choice.id;
        const Icon = choice.kind === 'walkin' ? Camera : choice.level === 'shs' ? School : GraduationCap;
        return (
          <button key={choice.id} type="button" role="radio" aria-checked={selected} onClick={() => onChoose(choice)}
            className={`btn-tactile group flex flex-col items-center gap-3 border-2 px-5 py-7 sm:py-9 text-center cursor-pointer transition ${
              selected ? 'border-gold bg-gold-wash shadow-lux-gold' : 'border-line bg-canvas hover:border-gold hover:shadow-lux-gold'
            }`}>
            <span className={`flex size-16 items-center justify-center transition ${
              selected ? 'bg-gold text-on-gold' : 'bg-obsidian text-gold group-hover:bg-gold group-hover:text-on-gold'
            }`}>
              <Icon className="size-8" aria-hidden="true" />
            </span>
            <span className="text-lg sm:text-xl font-black uppercase tracking-wide text-ink">{choice.title}</span>
            <span className="text-xs sm:text-sm text-neutral-600">{choice.hint}</span>
            <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-black uppercase tracking-widest text-gold-soft group-hover:text-gold">
              See packages <ArrowRight className="size-3.5" aria-hidden="true" />
            </span>
          </button>
        );
      })}
    </div>
    <RegistrationFieldError field="client_kind" errors={errors} />
  </section>
);
