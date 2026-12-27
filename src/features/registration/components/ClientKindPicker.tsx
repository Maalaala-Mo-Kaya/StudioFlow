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
  /** Today's school, when it is known. */
  school?: string;
  /** Several schools today: these cards ask which one. */
  askSchool?: boolean;
  onChangeSchool?: () => void;
}> = ({ choices, value, onChoose, errors, school, askSchool, onChangeSchool }) => (
  <section aria-labelledby="sec-start" className="sm:py-2 flat:py-0">
    <h2 id="sec-start" className="m-0 text-center text-xl sm:text-3xl flat:text-lg font-black uppercase tracking-tight text-ink">
      {askSchool ? <>Which <span className="text-gold">school?</span></> : <>Who is <span className="text-gold">registering?</span></>}
    </h2>
    {school && <p className="m-0 mt-1 text-center text-sm font-black uppercase text-ink">{school}</p>}
    <p className="mt-1 mb-4 sm:mt-2 sm:mb-6 flat:mt-0 flat:mb-1.5 flat:text-xs text-center text-sm text-neutral-600">
      {askSchool ? 'Tap yours to continue.' : 'Tap one to see your packages.'}
      {onChangeSchool && <button type="button" onClick={onChangeSchool} className="ml-2 cursor-pointer font-bold underline">Change school</button>}
    </p>
    <div {...validationProps('client_kind', errors.client_kind)} role="radiogroup" aria-labelledby="sec-start" tabIndex={-1}
      className={`mx-auto grid gap-3 sm:gap-4 flat:gap-2 flat:min-[420px]:grid-cols-2 outline-none ${
        // Four or five cards (schools and Walk-in): two or three a row on a tablet held upright, one row when wide,
        // so none drops below the first screen alone.
        choices.length === 4 ? 'max-w-4xl sm:grid-cols-2 lg:max-w-6xl lg:grid-cols-4'
          : choices.length === 5 ? 'max-w-4xl sm:grid-cols-3 lg:max-w-6xl lg:grid-cols-5'
          : `max-w-4xl ${choices.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}`}>
      {choices.map((choice) => {
        const selected = value === choice.id;
        const Icon = choice.kind === 'walkin' ? Camera : choice.level === 'shs' ? School : GraduationCap;
        return (
          <button key={choice.id} type="button" role="radio" aria-checked={selected} onClick={() => onChoose(choice)}
            className={`btn-tactile group flex items-center gap-3 border-2 p-3 text-left sm:flex-col sm:px-5 sm:py-6 sm:text-center flat:flex-row flat:px-3 flat:py-1.5 flat:text-left cursor-pointer transition ${
              selected ? 'border-gold bg-gold-wash shadow-lux-gold' : 'border-line bg-canvas hover:border-gold hover:shadow-lux-gold'
            }`}>
            <span className={`flex size-12 shrink-0 sm:size-16 flat:size-10 items-center justify-center transition ${
              selected ? 'bg-gold text-on-gold' : 'bg-obsidian text-gold group-hover:bg-gold group-hover:text-on-gold'
            }`}>
              <Icon className="size-6 sm:size-8 flat:size-5" aria-hidden="true" />
            </span>
            {/* A row on phones, so every choice is on the screen; a tall card from sm up. */}
            <span className="flex min-w-0 flex-1 flex-col sm:contents flat:flex">
              <span className="text-base sm:text-xl flat:text-[13px] flat:leading-tight flat:line-clamp-2 font-black uppercase tracking-wide text-ink">{choice.title}</span>
              <span className="text-xs sm:text-sm flat:text-[11px] flat:leading-tight flat:line-clamp-1 text-neutral-600">{choice.hint}</span>
            </span>
            <ArrowRight className="size-5 shrink-0 text-gold sm:hidden flat:block" aria-hidden="true" />
            <span className="mt-1 hidden sm:inline-flex flat:hidden items-center gap-1 text-[11px] font-black uppercase tracking-widest text-gold-soft group-hover:text-gold">
              {choice.school ? 'Continue' : 'See packages'} <ArrowRight className="size-3.5" aria-hidden="true" />
            </span>
          </button>
        );
      })}
    </div>
    {!choices.length && <p role="status" className="m-0 text-center text-sm font-bold text-ink">No packages are available right now. Please ask the studio staff.</p>}
    <RegistrationFieldError field="client_kind" errors={errors} />
  </section>
);
