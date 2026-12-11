import React from 'react';
import { Sparkles } from 'lucide-react';
import { MAKEUP_LOOK_NOTE_MAX } from '../../../constants/makeupLook';
import { validationProps, type RegistrationErrors } from '../registrationValidation';
import { RegistrationFieldError } from './RegistrationFieldError';

interface MakeupLookSectionProps {
  note: string;
  onNoteChange: (value: string) => void;
  errors: RegistrationErrors;
}

/**
 * Shown when the package or an add-on includes makeup / grooming (and the studio asks it):
 * the look the client wants, so the makeup artist knows before they sit down.
 */
export const MakeupLookSection: React.FC<MakeupLookSectionProps> = ({ note, onNoteChange, errors }) => {
  return (
    <div>
      <label htmlFor="registration-makeup_look_note" className="flex items-center gap-1.5 text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
        <Sparkles className="w-3.5 h-3.5 text-gold-soft" />
        Note for the makeup artist <span className="font-normal normal-case">(optional)</span>
      </label>
      <input
        {...validationProps('makeup_look_note', errors.makeup_look_note)}
        value={note}
        maxLength={MAKEUP_LOOK_NOTE_MAX}
        placeholder="e.g. light makeup only"
        onChange={(event) => onNoteChange(event.target.value)}
        className="w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-canvas focus:bg-panel font-bold aria-invalid:border-red-600"
      />
      <RegistrationFieldError field="makeup_look_note" errors={errors} />
    </div>
  );
};
