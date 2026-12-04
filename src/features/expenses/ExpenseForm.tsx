import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, History, Plus, ScanText, X } from 'lucide-react';
import { workflowError } from '../../hooks/useWorkflowData';
import { randomId } from '../../utils/randomId';
import { shrinkPhoto } from '../../utils/packagePhotos';
import {
  loadCategories, loadSuggestions, manilaToday, saveExpense, uploadReceipt,
  type Expense, type ExpenseCategory, type ExpenseSuggestion,
} from './expenses';
import { peso } from '../cashier/dayClose';

const amountPattern = /^\d{0,8}(\.\d{0,2})?$/;
/** How many days before today (Manila) a YYYY-MM-DD day is. */
const daysBack = (day: string) => Math.round((Date.parse(`${manilaToday()}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000) || 0;
const field = 'mt-1 block min-h-11 w-full border bg-panel px-3 font-sans text-sm text-ink';
const label = 'block text-[11px] font-black uppercase tracking-wider text-ink';
/** The red star of a required field (the same as the kiosk's). */
const Required = () => <span aria-hidden="true" className="text-red-600"> *</span>;
type ReadField = 'amount' | 'day' | 'payee' | 'reference' | 'description';

const PAID_FROM = {
  outside: {
    title: 'Outside the drawers',
    text: 'Paid with the owner’s money, a bank transfer, GCash or a card, not with cash from a cashier’s drawer. No day close changes.',
  },
  drawer: {
    title: 'My cashier drawer',
    text: 'Cash you took from your own drawer today. Your Close my day will expect that much less cash.',
  },
} as const;

/**
 * Record one expense. What was spent before is offered as one-tap picks (most used first) and as
 * matches while typing. A receipt photo can be scanned: its total, date, store and number are read
 * (OCR, offline) into the form, marked "from the receipt", and saving waits until a person ticks that
 * they checked them against the photo. The photo is kept with the expense as proof.
 * `admin`: the date and where the money came from can be chosen; a cashier's is today, from the drawer.
 * `recent`: expenses already recorded, to warn about saving the same one twice.
 * `drawerCash`: cash the cashier took in today (after refunds and expenses, without the change fund),
 * to warn when an expense is more than that.
 */
export const ExpenseForm: React.FC<{
  admin?: boolean; onSaved?: (expense: Expense) => void; recent?: readonly Expense[]; drawerCash?: number;
}> = ({ admin = false, onSaved, recent = [], drawerCash }) => {
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [suggestions, setSuggestions] = useState<ExpenseSuggestion[]>([]);
  const [loadError, setLoadError] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [amount, setAmount] = useState('');
  const [payee, setPayee] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [day, setDay] = useState(manilaToday);
  const [paidFrom, setPaidFrom] = useState<'drawer' | 'outside'>(admin ? 'outside' : 'drawer');
  const [typing, setTyping] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Expense | null>(null);
  // The receipt photo: shown, read, then uploaded with the expense.
  const [receipt, setReceipt] = useState<{ file: File; preview: string; isImage: boolean } | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const [readNote, setReadNote] = useState('');
  const [fromReceipt, setFromReceipt] = useState<Set<ReadField>>(new Set());
  const [checked, setChecked] = useState(false);
  const [receiptDay, setReceiptDay] = useState('');
  // A saved expense whose photo didn't upload: try again without saving the expense twice.
  const [unsentPhoto, setUnsentPhoto] = useState<{ expense: Expense; file: File; error: string } | null>(null);
  const clientKey = useRef(randomId());
  const amountInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [list, items] = await Promise.all([loadCategories(), loadSuggestions()]);
      setCategories(list);
      setSuggestions(items);
      setLoadError('');
    } catch (err) {
      setLoadError(workflowError(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => { if (receipt) URL.revokeObjectURL(receipt.preview); }, [receipt]);

  const active = categories.filter((item) => item.is_active);
  const quick = suggestions.slice(0, 10);
  const matches = useMemo(() => {
    const wanted = description.trim().toLowerCase();
    if (!wanted) return [];
    return suggestions.filter((item) => item.description.toLowerCase().includes(wanted)
      && item.description.toLowerCase() !== wanted).slice(0, 6);
  }, [description, suggestions]);

  /** A field the person edits is theirs now, not the receipt's guess. */
  const edited = (name: ReadField) => setFromReceipt((current) => {
    if (!current.has(name)) return current;
    const next = new Set(current);
    next.delete(name);
    return next;
  });

  const pick = (item: ExpenseSuggestion) => {
    setDescription(item.description);
    setCategory(item.categoryId);
    edited('description');
    // With a receipt read, its amount and store stay (they are what was paid this time).
    if (!receipt || !amount) setAmount(String(item.amount));
    if (!receipt || !payee) setPayee(item.payee);
    setTyping(false);
    setSaved(null);
    requestAnimationFrame(() => amountInput.current?.select());
  };

  const chooseReceipt = async (file: File | undefined) => {
    if (!file) return;
    setSaved(null);
    setChecked(false);
    setReadNote('');
    setReceiptDay('');
    const isImage = file.type.startsWith('image/');
    const preview = URL.createObjectURL(file);
    // The stored copy is shrunk (a phone photo is several MB); the text is read from the original.
    const stored = isImage ? await shrinkPhoto(file) : file;
    setReceipt({ file: stored, preview, isImage });
    if (!isImage) { setReadNote('A PDF is kept with the expense but not read: fill in the details from it.'); return; }
    setReading(0);
    try {
      const { readReceipt } = await import('./readReceipt');
      const guess = await readReceipt(file, manilaToday(), setReading);
      const filled = new Set<ReadField>();
      if (guess.amount) { setAmount(String(guess.amount)); filled.add('amount'); }
      if (guess.payee) { setPayee(guess.payee); filled.add('payee'); }
      if (guess.reference) { setReference(guess.reference); filled.add('reference'); }
      if (guess.day) {
        setReceiptDay(guess.day);
        if (admin) { setDay(guess.day); filled.add('day'); }
      }
      // A store bought from before: what it usually is.
      const known = guess.payee && suggestions.find((item) => item.payee && item.payee.toLowerCase() === guess.payee?.toLowerCase());
      if (known && !description.trim()) {
        setDescription(known.description);
        setCategory(known.categoryId);
        filled.add('description');
      }
      setFromReceipt(filled);
      setReadNote(filled.size
        ? 'Read from the receipt. Check each highlighted field against the photo and correct anything wrong.'
        : 'Nothing could be read from this photo (blurry, dark or folded?). Fill in the details from the receipt yourself.');
    } catch {
      setReadNote('This photo could not be read here. It is still kept with the expense: fill in the details from it.');
    } finally {
      setReading(null);
    }
  };

  const clearReceipt = () => {
    setReceipt(null);
    setFromReceipt(new Set());
    setChecked(false);
    setReadNote('');
    setReceiptDay('');
    if (fileInput.current) fileInput.current.value = '';
  };

  const sendPhoto = async (expense: Expense, file: File) => {
    try {
      await uploadReceipt(expense.id, file);
      setUnsentPhoto(null);
      onSaved?.(expense);
    } catch (err) {
      setUnsentPhoto({ expense, file, error: workflowError(err) });
    }
  };

  const value = Number(amount);
  const needsCheck = receipt !== null;
  // The same thing for the same amount on the same day, already saved: likely a double entry.
  const spentOn = admin ? day : manilaToday();
  const twin = amount && value > 0 && description.trim()
    ? recent.find((row) => !row.voided && row.day === spentOn && Math.round(row.amount * 100) === Math.round(value * 100)
      && row.description.trim().toLowerCase() === description.trim().toLowerCase())
    : undefined;
  const fromDrawer = admin ? paidFrom === 'drawer' : true;
  const overDrawer = fromDrawer && !admin && drawerCash !== undefined && value > 0 && value > drawerCash;
  // What still has to be filled in before Save (shown beside the button).
  const missing = [
    description.trim().length < 2 && 'what it was for',
    !category && 'a category',
    !(amount.trim() !== '' && value > 0) && 'the amount',
    admin && !day && 'the day spent',
    needsCheck && !checked && 'the “I checked” box',
  ].filter((item): item is string => Boolean(item));
  const ready = missing.length === 0 && reading === null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError('');
    try {
      const expense = await saveExpense({
        category, description: description.trim(), amount: Math.round(value * 100) / 100,
        payee: payee.trim(), reference: reference.trim(), note: note.trim(), client_key: clientKey.current,
        ...(admin ? { spent_on: day, paid_from: paidFrom } : {}),
      });
      setSaved(expense);
      clientKey.current = randomId();
      const photo = receipt?.file;
      setDescription(''); setCategory(''); setAmount(''); setPayee(''); setReference(''); setNote('');
      clearReceipt();
      if (photo) await sendPhoto(expense, photo);
      else onSaved?.(expense);
      void load();
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setSaving(false);
    }
  };

  const mark = (name: ReadField) => (fromReceipt.has(name) ? 'border-amber-500 bg-amber-50/40' : 'border-neutral-400');
  const fromTag = (name: ReadField) => fromReceipt.has(name)
    ? <span className="ml-1 font-normal normal-case tracking-normal text-amber-700">· from the receipt, check it</span> : null;

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 font-sans">
      {loadError && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-3 text-xs text-red-800">{loadError}</p>}
      {saved && (
        <p role="status" className="m-0 flex items-center gap-2 border border-emerald-400 bg-emerald-50 p-2.5 text-xs font-bold text-emerald-900">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          Saved {saved.no}: {saved.description}, {peso(saved.amount)}{saved.paidFrom === 'drawer' ? ' (from the drawer)' : ''}.
        </p>
      )}
      {unsentPhoto && (
        <p role="alert" className="m-0 flex flex-wrap items-center gap-2 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{unsentPhoto.expense.no} is saved, but its receipt photo didn’t upload: {unsentPhoto.error}</span>
          <button type="button" onClick={() => void sendPhoto(unsentPhoto.expense, unsentPhoto.file)}
            className="btn-tactile min-h-9 bg-gold px-3 text-[10px] font-black uppercase text-on-gold cursor-pointer">Try again</button>
        </p>
      )}

      {/* Receipt: scan it, the details are read into the form below. */}
      <div className="border border-dashed border-gold p-3">
        <input ref={fileInput} type="file" accept="image/*,application/pdf" className="sr-only" id="expense-receipt" aria-label="Receipt photo"
          onChange={(event) => void chooseReceipt(event.target.files?.[0])} />
        {!receipt ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="m-0 text-xs text-neutral-700">
              <b className="text-ink">Have the receipt?</b> Take or choose a photo of it: the total, date, store and receipt number are filled in for you to check, and the photo is kept with the expense.
            </p>
            <label htmlFor="expense-receipt"
              className="btn-tactile inline-flex min-h-11 shrink-0 items-center gap-2 bg-obsidian px-4 text-xs font-black uppercase tracking-wider text-gold cursor-pointer">
              <Camera className="size-4" aria-hidden="true" /> Scan a receipt
            </label>
          </div>
        ) : (
          <div className="flex flex-wrap items-start gap-3">
            {receipt.isImage
              ? <a href={receipt.preview} target="_blank" rel="noreferrer" title="Open the photo larger"><img src={receipt.preview} alt="Receipt" className="h-32 w-24 border border-line object-cover" /></a>
              : <a href={receipt.preview} target="_blank" rel="noreferrer" className="flex h-32 w-24 items-center justify-center border border-line text-xs font-bold">PDF</a>}
            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
              {reading !== null ? (
                <p role="status" className="m-0 flex items-center gap-2 font-bold"><ScanText className="size-4 animate-pulse text-gold" aria-hidden="true" /> Reading the receipt… {Math.round(reading * 100)}%</p>
              ) : readNote && <p className="m-0 text-amber-900">{readNote}</p>}
              {!admin && receiptDay && receiptDay !== manilaToday() && (
                <p className="m-0 text-amber-900">This receipt is dated {receiptDay}. A cashier’s expense is saved for today; ask the admin to record an older receipt on its own day.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <label htmlFor="expense-receipt" className="btn-tactile inline-flex min-h-9 items-center gap-1.5 border border-line px-3 text-[10px] font-black uppercase cursor-pointer">
                  <Camera className="size-3.5" aria-hidden="true" /> Another photo
                </label>
                <button type="button" onClick={clearReceipt} className="btn-tactile inline-flex min-h-9 items-center gap-1.5 border border-line px-3 text-[10px] font-black uppercase cursor-pointer">
                  <X className="size-3.5" aria-hidden="true" /> Remove photo
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {quick.length > 0 && (
        <div>
          <p className="m-0 mb-1.5 flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-ink">
            <History className="size-3.5 text-gold" aria-hidden="true" /> Spent before: tap to fill in
          </p>
          <div className="flex flex-wrap gap-1.5">
            {quick.map((item) => (
              <button key={`${item.description}|${item.categoryId}`} type="button" onClick={() => pick(item)}
                className="btn-tactile inline-flex min-h-9 items-center gap-1.5 border border-line bg-canvas px-2.5 text-left text-xs text-ink cursor-pointer hover:border-gold">
                <span className="font-bold">{item.description}</span>
                <span className="font-mono text-[11px] text-neutral-500">{peso(item.amount)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <label className={`${label} relative`}>
        What was it for?<Required /> {fromTag('description')}
        <input type="text" value={description} maxLength={200} autoComplete="off" required
          placeholder="e.g. Lunch for staff, drinking water, printer ink"
          onChange={(event) => { setDescription(event.target.value); setTyping(true); setSaved(null); edited('description'); }}
          onBlur={() => window.setTimeout(() => setTyping(false), 150)}
          className={`${field} ${mark('description')} normal-case tracking-normal`} />
        {typing && matches.length > 0 && (
          <ul role="listbox" aria-label="Spent before" className="absolute z-10 mt-1 w-full list-none border border-line bg-panel p-0 shadow-lux">
            {matches.map((item) => (
              <li key={`${item.description}|${item.categoryId}`}>
                <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => pick(item)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs normal-case tracking-normal text-ink cursor-pointer hover:bg-gold-wash">
                  <span><b>{item.description}</b> <span className="text-neutral-500">· {item.category}</span></span>
                  <span className="font-mono">{peso(item.amount)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Category<Required />
          <select value={category} required onChange={(event) => setCategory(event.target.value)} className={`${field} border-neutral-400 normal-case tracking-normal`}>
            <option value="">Choose…</option>
            {active.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className={label}>
          Amount (₱)<Required /> {fromTag('amount')}
          <input ref={amountInput} type="text" inputMode="decimal" value={amount} placeholder="0.00" required
            onChange={(event) => { if (amountPattern.test(event.target.value)) { setAmount(event.target.value); edited('amount'); } }}
            className={`${field} ${mark('amount')} text-right font-mono font-bold`} />
        </label>
      </div>

      {admin && (
        <div className="grid gap-3 sm:grid-cols-[minmax(0,12rem)_1fr]">
          <label className={label}>
            Day spent<Required /> {fromTag('day')}
            <input type="date" value={day} max={manilaToday()} onChange={(event) => { setDay(event.target.value); edited('day'); }} className={`${field} ${mark('day')}`} />
          </label>
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className={label}>Where did the money come from?<Required /></legend>
            <div className="mt-1 grid gap-2 sm:grid-cols-2">
              {(['outside', 'drawer'] as const).map((option) => (
                <label key={option} className={`flex cursor-pointer gap-2.5 border p-3 text-xs ${paidFrom === option ? 'border-gold bg-gold-wash' : 'border-neutral-400'}`}>
                  <input type="radio" name="paid-from" checked={paidFrom === option} onChange={() => setPaidFrom(option)} className="mt-0.5 shrink-0" />
                  <span>
                    <span className="block font-black text-ink">{PAID_FROM[option].title}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-neutral-600">{PAID_FROM[option].text}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Paid to / store {fromTag('payee')} {!fromReceipt.has('payee') && <span className="font-normal normal-case text-neutral-500">(optional)</span>}
          <input type="text" value={payee} maxLength={120} onChange={(event) => { setPayee(event.target.value); edited('payee'); }} className={`${field} ${mark('payee')} normal-case tracking-normal`} />
        </label>
        <label className={label}>
          Receipt / ref # {fromTag('reference')} {!fromReceipt.has('reference') && <span className="font-normal normal-case text-neutral-500">(optional)</span>}
          <input type="text" value={reference} maxLength={60} onChange={(event) => { setReference(event.target.value); edited('reference'); }} className={`${field} ${mark('reference')} normal-case tracking-normal`} />
        </label>
      </div>
      <label className={label}>
        Note <span className="font-normal normal-case text-neutral-500">(optional)</span>
        <input type="text" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} className={`${field} border-neutral-400 normal-case tracking-normal`} />
      </label>

      {admin && daysBack(day) > 31 && (
        <p role="alert" className="m-0 border border-amber-500 bg-amber-50 p-2.5 text-xs text-amber-900">
          <b>Check the day spent:</b> {day} is {Math.round(daysBack(day) / 30)} month{Math.round(daysBack(day) / 30) === 1 ? '' : 's'} ago
          {fromReceipt.has('day') ? ' (read from the receipt, which may have misread it)' : ''}. It counts on that day, not this month.
        </p>
      )}
      {amount && value >= 10000 && (
        <p role="alert" className="m-0 border border-amber-500 bg-amber-50 p-2.5 text-xs text-amber-900">
          <b>Check the amount:</b> {peso(value)} is a large expense{fromReceipt.has('amount') ? ', and it was read from the receipt' : ''}. Make sure it is right before saving.
        </p>
      )}
      {twin && (
        <p role="alert" className="m-0 border border-amber-500 bg-amber-50 p-2.5 text-xs text-amber-900">
          <b>Already saved?</b> {twin.no} on {twin.day} is the same: {twin.description}, {peso(twin.amount)}{twin.by ? `, by ${twin.by}` : ''}.
          {' '}Save this only if it is a second purchase.
        </p>
      )}
      {overDrawer && (
        <p role="alert" className="m-0 border border-amber-500 bg-amber-50 p-2.5 text-xs text-amber-900">
          <b>More than the cash you took in today:</b> your drawer has {peso(Math.max(0, drawerCash ?? 0))} from today&apos;s payments (after refunds and expenses).
          {' '}Save it only if the change fund really paid for it; otherwise the drawer will be short at Close my day.
        </p>
      )}
      {needsCheck && (
        <label className={`flex cursor-pointer items-start gap-2.5 border p-3 text-xs ${checked ? 'border-emerald-500 bg-emerald-50 text-emerald-900' : 'border-amber-500 bg-amber-50 text-amber-900'}`}>
          <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} className="mt-0.5 size-4 shrink-0" />
          <span><b>I checked these details against the receipt photo.<Required /></b> The reader can misread a number: compare the amount{admin ? ', the date' : ''} and the store before saving.</span>
        </label>
      )}

      {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-3 text-xs text-red-800">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="m-0 min-w-0 flex-1 text-[11px] text-neutral-600">
          <p className="m-0"><span className="text-red-600">*</span> Required. {admin ? PAID_FROM[paidFrom].text : 'Cash taken from your drawer today: Close my day expects that much less cash.'}</p>
          {missing.length > 0 && reading === null && (
            <p className="m-0 mt-0.5 font-bold text-amber-800">Still needed: {missing.join(', ')}.</p>
          )}
        </div>
        <button type="submit" disabled={!ready || saving}
          className="btn-tactile inline-flex min-h-11 items-center gap-2 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
          <Plus className="size-4" aria-hidden="true" /> {saving ? 'Saving…' : 'Save expense'}
        </button>
      </div>
    </form>
  );
};
