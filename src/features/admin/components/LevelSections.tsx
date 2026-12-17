import { useState } from 'react';
import { useToast } from '../../../context/ToastContext';
import { parseSectionList, SECTION_MAX, sectionProblem } from '../../../utils/sections';

/** The sections of a level with no courses: students of the level pick one at the kiosk. */
export function LevelSections({ name, sections, onSave }: Readonly<{
  name: string;
  sections: string[];
  onSave: (sections: string[]) => Promise<void>;
}>) {
  const { toast } = useToast();
  const [text, setText] = useState(sections.join(', '));
  const [saving, setSaving] = useState(false);
  const list = parseSectionList(text);
  const bad = list.find((section) => sectionProblem(section, []) !== '');

  const save = async () => {
    setSaving(true);
    try {
      await onSave(list);
      toast.success(list.length ? `${name}: ${list.length} section${list.length === 1 ? '' : 's'} saved.`
        : `${name}: sections cleared. Clients type their section.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not save the sections.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 border-2 border-line bg-canvas p-3">
      <p className="m-0 text-[11px] text-neutral-600">
        {name} students pick only their section. With none listed, they type it.
      </p>
      <label className="block text-[11px] font-black uppercase">Sections (separate with commas or new lines)
        <textarea value={text} rows={4} onChange={(event) => setText(event.target.value)} placeholder="Rosal, Sampaguita"
          className="mt-1 block w-full border border-neutral-400 bg-panel p-2 font-mono text-sm uppercase" />
      </label>
      {list.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Sections to save">
          {list.map((section) => <li key={section} className="border border-gold px-2 py-0.5 font-mono text-[11px] font-bold text-ink">{section}</li>)}
        </ul>
      )}
      {bad && (
        <p role="alert" className="m-0 text-[11px] font-bold text-red-600">
          "{bad}" can't be a section: keep it under {SECTION_MAX} characters, without {'< > : " / \\ | ? *'}
        </p>
      )}
      <button type="button" onClick={() => void save()} disabled={saving || !!bad || list.join() === sections.join()}
        className="btn-tactile min-h-11 cursor-pointer bg-gold px-5 text-xs font-black uppercase text-on-gold disabled:opacity-40">
        {saving ? 'Saving…' : 'Save sections'}
      </button>
    </div>
  );
}
