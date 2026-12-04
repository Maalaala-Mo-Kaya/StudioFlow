import React, { useState } from 'react';
import { Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { STUDIO_INFO } from '../constants/studio';
import { signInOwner } from './firebase';

export const OwnerSignIn: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(await signInOwner(email, password));
    setBusy(false);
  };
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas px-4 font-sans text-ink">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-sm space-y-4 border-2 border-line bg-panel p-6 shadow-lux-gold">
        <div>
          <p className="m-0 font-mono text-[10px] font-black uppercase tracking-widest text-gold">Owner view</p>
          <h1 className="m-0 text-xl font-black uppercase">{STUDIO_INFO.name}</h1>
          <p className="m-0 mt-1 text-xs text-neutral-600">The studio's figures, the cashiers' day close and the Excel files.</p>
        </div>
        <label className="block text-[11px] font-black uppercase tracking-wider">
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)}
            className="mt-1 block min-h-11 w-full border border-neutral-400 bg-canvas px-3 text-sm font-normal normal-case tracking-normal" />
        </label>
        <div>
          <label htmlFor="owner-password" className="block text-[11px] font-black uppercase tracking-wider">Password</label>
          <div className="relative mt-1">
            <input id="owner-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required
              value={password} onChange={(event) => setPassword(event.target.value)}
              className="block min-h-11 w-full border border-neutral-400 bg-canvas pl-3 pr-11 text-sm font-normal normal-case tracking-normal" />
            {/* Show the password while typing it (a phone keyboard makes typos easy); hidden again after sign-in. */}
            <button type="button" onClick={() => setShowPassword((shown) => !shown)}
              aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} aria-controls="owner-password"
              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-neutral-500 hover:text-ink cursor-pointer">
              {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
            </button>
          </div>
        </div>
        {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{error}</p>}
        <button type="submit" disabled={busy}
          className="btn-tactile inline-flex min-h-11 w-full items-center justify-center gap-2 bg-gold text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-60">
          <LockKeyhole className="size-4" aria-hidden="true" /> {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
};
