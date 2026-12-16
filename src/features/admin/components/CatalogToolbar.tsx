// The controls of a catalog tab's one-row toolbar (Single Items, Add-ons).
import React from 'react';
import { ArrowLeftRight, Plus } from 'lucide-react';

export type ExportFormat = 'xlsx' | 'csv' | 'docx';

/** One button: it names the view a press changes to. */
export function ViewButton({ label, icon: Icon, onClick }: {
  label: string; icon: React.ComponentType<{ className?: string }>; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} title={`Change to ${label.toLowerCase()}`}
      className="btn-tactile min-h-[38px] px-3 flex items-center gap-1.5 whitespace-nowrap border border-line bg-panel text-[11px] font-black uppercase text-ink cursor-pointer hover:bg-gold-wash">
      <ArrowLeftRight className="w-3.5 h-3.5 text-gold" aria-hidden="true" />
      <Icon className="w-4 h-4" />
      {label}
    </button>
  );
}

export function ExportSelect({ exporting, onExport }: { exporting: boolean; onExport: (format: ExportFormat) => void }) {
  return (
    <select aria-label="Export price list" value="" disabled={exporting}
      title="Single items, packages with their contents, and add-ons. Each file is also a backup: Import from File restores the catalog from it."
      onChange={(event) => onExport(event.target.value as ExportFormat)}
      className="min-h-[38px] border border-gold bg-canvas px-2 text-[11px] font-bold uppercase text-gold-soft cursor-pointer disabled:opacity-50">
      <option value="" disabled>{exporting ? 'Exporting…' : 'Export'}</option>
      <option value="xlsx">Excel</option>
      <option value="csv">CSV</option>
      <option value="docx">Word</option>
    </select>
  );
}

/** The tab's main button: solid gold, so it is found at once. */
export function NewButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="btn-tactile min-h-[42px] px-5 flex items-center gap-2 whitespace-nowrap bg-gold text-on-gold border-2 border-gold text-sm font-black uppercase tracking-wider shadow-lux-gold cursor-pointer hover:brightness-110">
      <Plus className="w-5 h-5" strokeWidth={3} aria-hidden="true" /> {label}
    </button>
  );
}
