import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { BarChart3, ClipboardCheck, Download, LogOut } from 'lucide-react';
import { ThemeToggle } from './components/ThemeToggle';
import { STUDIO_INFO } from './constants/studio';
import { signOutOwner, watchStatus, watchSummary, watchUser } from './owner/firebase';
import type { OwnerStatus, OwnerSummary } from './owner/ownerTypes';
import { OwnerSignIn } from './owner/OwnerSignIn';
import { OwnerOverview } from './owner/OwnerOverview';
import { OwnerDayClose } from './owner/OwnerDayClose';
import { OwnerDownloads } from './owner/OwnerDownloads';
import { LastUpdate } from './owner/LastUpdate';

type Tab = 'overview' | 'dayclose' | 'downloads';
const TABS: { id: Tab; label: string; icon: typeof BarChart3 }[] = [
  { id: 'overview', label: 'Overview', icon: BarChart3 },
  { id: 'dayclose', label: 'Day close', icon: ClipboardCheck },
  { id: 'downloads', label: 'Excel files', icon: Download },
];

/**
 * The owner's website (`vite --mode owner`, Firebase Hosting): the studio's figures, each cashier's
 * day close and the Excel files, as the studio PC last sent them (scripts/owner-sync).
 */
export default function OwnerApp() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [summary, setSummary] = useState<OwnerSummary | null | undefined>(undefined);
  const [status, setStatus] = useState<OwnerStatus | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>(() => {
    const saved = window.location.hash.slice(1);
    return TABS.some((item) => item.id === saved) ? saved as Tab : 'overview';
  });

  useEffect(() => watchUser(setUser), []);
  useEffect(() => {
    if (!user) return;
    const stopSummary = watchSummary((value) => { setSummary(value); setError(''); }, setError);
    const stopStatus = watchStatus(setStatus);
    return () => { stopSummary(); stopStatus(); };
  }, [user]);
  useEffect(() => { window.location.hash = tab; }, [tab]);

  if (user === undefined) return <p role="status" className="p-6 text-sm text-neutral-500">Loading…</p>;
  if (!user) return <OwnerSignIn />;

  return (
    <div className="min-h-dvh bg-canvas font-sans text-ink">
      <header className="theme-night border-b-2 border-line bg-obsidian text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="m-0 font-mono text-[10px] font-black uppercase tracking-widest text-gold">Owner view</p>
            <h1 className="m-0 truncate text-lg font-black uppercase tracking-tight">{summary?.studio || STUDIO_INFO.name}</h1>
          </div>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <button type="button" onClick={() => void signOutOwner()}
              className="btn-tactile inline-flex min-h-10 items-center gap-1.5 border border-neutral-600 px-3 text-[10px] font-black uppercase tracking-wider text-white cursor-pointer">
              <LogOut className="size-3.5" aria-hidden="true" /> Sign out
            </button>
          </div>
        </div>
        <nav aria-label="Owner pages" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" onClick={() => setTab(id)} aria-current={tab === id ? 'page' : undefined}
              className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-xs font-black uppercase tracking-wider cursor-pointer ${tab === id
                ? 'border-gold text-gold' : 'border-transparent text-neutral-400 hover:text-white'}`}>
              <Icon className="size-4" aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 px-4 py-5">
        <LastUpdate summary={summary} status={status} />
        {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {summary === undefined && !error && <p role="status" className="text-sm text-neutral-500">Loading the studio's figures…</p>}
        {summary === null && (
          <p className="m-0 border border-dashed border-line p-6 text-center text-sm text-neutral-600">
            The studio hasn't sent any figures yet. They arrive once the studio PC is on with the owner sync running and has internet.
          </p>
        )}
        {summary && tab === 'overview' && <OwnerOverview summary={summary} />}
        {summary && tab === 'dayclose' && <OwnerDayClose report={summary.dayClose} />}
        {tab === 'downloads' && <OwnerDownloads />}
      </main>
    </div>
  );
}
