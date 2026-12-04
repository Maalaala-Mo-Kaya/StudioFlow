import React from 'react';
import { Info } from 'lucide-react';

/**
 * The kiosk's first step: a few plain points from the Studio Terms & Conditions that matter while
 * choosing a package. The full terms are read and agreed to on the Review & sign step.
 */
export const KeyPointsSection: React.FC<{ points: readonly string[] }> = ({ points }) => (
  <section aria-labelledby="sec-key-points">
    <div className="flex items-center justify-between pb-2.5 border-b-2 border-line mb-4">
      <h2 id="sec-key-points" className="text-xs sm:text-sm font-black uppercase tracking-[0.15em] text-ink m-0">
        Good to know before you choose
      </h2>
    </div>
    <ul className="space-y-2.5">
      {points.map((point) => (
        <li key={point} className="flex items-start gap-3 border border-neutral-300 bg-canvas p-3.5 text-sm text-ink">
          <Info className="mt-0.5 w-4 h-4 shrink-0 text-gold" aria-hidden />
          <span>{point}</span>
        </li>
      ))}
    </ul>
    <p className="mt-3 text-xs text-neutral-600">
      You will read and agree to the full Studio Terms &amp; Conditions on the last step, before you sign.
    </p>
  </section>
);
