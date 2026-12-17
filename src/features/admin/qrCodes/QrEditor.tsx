import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Eye, EyeOff, Link, LockKeyhole, Pencil, QrCode, RotateCcw, Save, Wifi } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { makeQrImage } from '../../../utils/qrImage';
import { stationButton, stationCard } from '../../workflow/StationLayout';
import { ManagedQrAddress, QrPreview, type QrPreviewData } from './QrPreview';
import {
  destinationHost, destinationUrl, loadWifiPassword, managedQrUrl, qrError, qrKindLabels, qrTitle, saveQr, serverWifi, validateAccessPassword,
  wifiPayload, wifiSecurityLabels, type QrKind, type SavedQr, type WifiSecurity,
} from './qrCodes';
import { ServerWifiPicker } from './ServerQrCodes';
import { useServerNetwork } from './useServerNetwork';

const types = [
  { kind: 'direct', icon: Link, hint: 'Open a website' },
  { kind: 'protected', icon: LockKeyhole, hint: 'Require an access password' },
  { kind: 'wifi', icon: Wifi, hint: 'Join a Wi-Fi network' },
] as const;
const fieldClass = 'min-h-11 w-full min-w-0 border border-line bg-canvas px-3 py-2 text-sm text-ink';
const secondary = `${stationButton} bg-canvas! text-ink! hover:text-gold!`;

function Field({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-bold text-ink">{title}</label>
      {children}
    </div>
  );
}

/**
 * Makes a new code (the Custom QR code tab), or edits a saved one in its own popup, laid out to fit a
 * laptop screen without scrolling: fields two to a row, the code beside them, one Save button.
 */
export function QrEditor({ record, onNew, onClose }: {
  /** A saved code to edit, shown as a popup; null for a new one. */
  record: SavedQr | null;
  onNew?: () => void;
  /** Closes the edit popup. */
  onClose?: () => void;
}) {
  const [kind, setKind] = useState<QrKind>(record?.kind ?? 'direct');
  const [name, setName] = useState(record?.name ?? '');
  const [destination, setDestination] = useState(record?.destination ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [expiresOn, setExpiresOn] = useState(record?.expiresOn ?? '');
  const [ssid, setSsid] = useState(record?.ssid ?? '');
  const [security, setSecurity] = useState<WifiSecurity>(record?.security || 'WPA');
  const [wifiPassword, setWifiPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [hiddenNetwork, setHiddenNetwork] = useState(record?.hiddenNetwork ?? false);
  const [preview, setPreview] = useState<QrPreviewData | null>(null);
  const [saved, setSaved] = useState(record);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const server = useServerNetwork();
  const [serverPick, setServerPick] = useState('');
  const wifiSettings = { kind: 'wifi', name, ssid, security, hiddenNetwork } as const;
  const storedWifiPassword = saved?.hasWifiPassword && saved.security === security;
  // Editing: the preview stays the saved code until Save; this says the fields have moved on from it.
  const [dirty, setDirty] = useState(false);

  function clearPreview() {
    if (record) setDirty(true);
    else setPreview(null);
    setError('');
    setNotice('');
  }

  const wifiDetails = (network: string, type: WifiSecurity, hidden: boolean) =>
    ({ detail: `Network: ${network}`, security: wifiSecurityLabels[type] + (hidden ? ' · Hidden network' : '') });

  // Editing: the saved code is shown as the popup opens.
  useEffect(() => {
    if (!record) return;
    let active = true;
    async function show(code: SavedQr) {
      let payload: string;
      let detail: { detail: string; security?: string };
      if (code.kind === 'wifi') {
        if (code.status !== 'ready' || !code.security) return;
        const stored = code.hasWifiPassword ? await loadWifiPassword(code.id) : '';
        payload = wifiPayload({ kind: 'wifi', name: code.name, ssid: code.ssid, security: code.security, hiddenNetwork: code.hiddenNetwork }, stored);
        detail = wifiDetails(code.ssid, code.security, code.hiddenNetwork);
      } else {
        payload = managedQrUrl(code.slug);
        detail = { detail: code.kind === 'protected' ? 'Password required' : destinationHost(code.destination) };
      }
      const image = await makeQrImage(payload);
      if (active) setPreview((current) => current ?? { kind: code.kind, title: qrTitle(code.kind, code.name), image, ...detail });
    }
    void show(record).catch((problem) => {
      if (active) setError(qrError(problem, 'The QR code could not be shown.'));
    });
    return () => { active = false; };
  }, [record]);

  // Editing a Wi-Fi code: one button checks, saves and redraws it.
  async function saveWifi(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const password = !wifiPassword && storedWifiPassword && saved ? await loadWifiPassword(saved.id) : wifiPassword;
      let payload: string;
      try {
        payload = wifiPayload(wifiSettings, password);
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : 'Check the Wi-Fi settings.');
        return;
      }
      const updated = await saveQr({ ...wifiSettings, wifiPassword: security === 'nopass' ? '' : wifiPassword }, saved?.id);
      setSaved(updated);
      setWifiPassword('');
      setShowPassword(false);
      setPreview({ kind: 'wifi', title: qrTitle('wifi', name), image: await makeQrImage(payload), ...wifiDetails(ssid, security, hiddenNetwork) });
      setDirty(false);
      setNotice('Saved. Print it again if the network or password changed.');
    } catch (problem) {
      setError(qrError(problem, 'The QR code could not be saved. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function fillFromServer(profile: string) {
    setServerPick(profile);
    clearPreview();
    if (!profile) return;
    setBusy(true);
    try {
      const data = await serverWifi(profile);
      if (data.enterprise) throw new Error(`${data.ssid} signs in with a user name (Enterprise); phones can't join it from a QR code.`);
      setSsid(data.ssid);
      setSecurity(data.security);
      setHiddenNetwork(data.hidden);
      setWifiPassword(data.password);
      setShowPassword(false);
      if (!name.trim()) setName(`Wi-Fi: ${data.ssid}`);
      if (!data.passwordFound) setError(`Windows has no password saved for ${data.ssid}. Type it below.`);
    } catch (problem) {
      setError(qrError(problem, problem instanceof Error ? problem.message : 'This network could not be read.'));
    } finally {
      setBusy(false);
    }
  }

  function select(next: QrKind) {
    if (next === kind || busy) return;
    setKind(next);
    setSaved(null);
    setPassword('');
    setConfirmPassword('');
    setWifiPassword('');
    setShowPassword(false);
    clearPreview();
  }

  async function generate(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!record) setPreview(null);
    setBusy(true);
    let payload: string;
    try {
      const availableWifiPassword = kind === 'wifi' && !wifiPassword && storedWifiPassword && saved
        ? await loadWifiPassword(saved.id) : wifiPassword;
      payload = kind === 'wifi' ? wifiPayload(wifiSettings, availableWifiPassword) : destinationUrl(destination);
      if (kind === 'protected') validateAccessPassword(password, confirmPassword, !saved);
    } catch (problem) {
      setError(qrError(problem, problem instanceof Error ? problem.message : 'Check the QR settings.'));
      setBusy(false);
      return;
    }
    try {
      let detail = kind === 'wifi' ? `Network: ${ssid}` : new URL(payload).host;
      if (kind === 'protected') {
        const updated = await saveQr({
          kind, name, destination: payload, password, confirmPassword, expiresOn,
        }, saved?.id);
        setSaved(updated);
        payload = managedQrUrl(updated.slug);
        detail = 'Password required';
        setPassword('');
        setConfirmPassword('');
        setNotice('Protected link saved. Scanners need access to the StudioFlow server.');
      } else if (kind === 'direct' && saved) {
        const updated = await saveQr({ kind, name, destination: payload }, saved.id);
        setSaved(updated);
        payload = managedQrUrl(updated.slug);
        setNotice('Changes saved. The managed QR address is unchanged.');
      }
      const image = await makeQrImage(payload);
      setPreview({
        kind, title: qrTitle(kind, name), detail, image,
        security: kind === 'wifi' ? wifiSecurityLabels[security] + (hiddenNetwork ? ' · Hidden network' : '') : undefined,
      });
      if (kind === 'wifi') setShowPassword(false);
      setDirty(false);
    } catch (problem) {
      setError(qrError(problem, 'The QR code could not be generated. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function savePreview() {
    if (!preview || kind === 'protected') return;
    setBusy(true);
    setError('');
    try {
      const settings = kind === 'wifi'
        ? { ...wifiSettings, wifiPassword: security === 'nopass' ? '' : wifiPassword }
        : { kind, name, destination: destinationUrl(destination) };
      const updated = await saveQr(settings, saved?.id);
      setSaved(updated);
      if (kind === 'direct') {
        const image = await makeQrImage(managedQrUrl(updated.slug));
        setPreview({ ...preview, image });
        setNotice('Managed QR code saved. Download this version to keep the printed code editable.');
      } else {
        setWifiPassword('');
        setNotice(updated.hasWifiPassword ? 'Wi-Fi connection and encrypted password saved.' : 'Open Wi-Fi connection saved.');
      }
    } catch (problem) {
      setError(qrError(problem, 'The QR code could not be saved. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  const nameField = (
    <Field id="qr-name" title="QR Code Name (optional)">
      <input id="qr-name" className={fieldClass} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
    </Field>
  );
  const serverField = (
    <div className="space-y-1.5">
      <p className="text-sm font-bold text-ink">Fill from this server</p>
      <ServerWifiPicker network={server.network} value={serverPick} placeholder="Choose a network saved on this server…"
        disabled={server.loading} onPick={(profile) => void fillFromServer(profile)} />
      {server.error && <p className="text-xs text-red-600">{server.error}</p>}
    </div>
  );
  const ssidField = (
    <Field id="qr-ssid" title="Wi-Fi Network Name (SSID)">
      <input id="qr-ssid" className={fieldClass} required maxLength={32} autoComplete="off" value={ssid} onChange={(event) => setSsid(event.target.value)} />
    </Field>
  );
  const securityField = (
    <Field id="qr-security" title="Security Type">
      <select id="qr-security" className={fieldClass} value={security} onChange={(event) => {
        setSecurity(event.target.value as WifiSecurity);
        setWifiPassword('');
        setShowPassword(false);
      }}>
        {Object.entries(wifiSecurityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </Field>
  );
  const wifiPasswordField = security !== 'nopass' && (
    <Field id="qr-wifi-password" title={storedWifiPassword ? 'New Wi-Fi Password (optional)' : 'Wi-Fi Password'}>
      <div className="flex gap-2">
        <input id="qr-wifi-password" className={fieldClass} type={showPassword ? 'text' : 'password'}
          autoComplete="new-password" spellCheck={false} required={!storedWifiPassword} maxLength={128} value={wifiPassword}
          placeholder={record && storedWifiPassword ? 'Blank keeps the saved one' : undefined}
          onChange={(event) => setWifiPassword(event.target.value)} />
        <button type="button" className={secondary} onClick={() => setShowPassword(!showPassword)}
          aria-label={showPassword ? 'Hide Wi-Fi password' : 'Show Wi-Fi password'}>
          {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      {!record && storedWifiPassword && <p className="text-xs text-neutral-700">Leave blank to use the saved password.</p>}
    </Field>
  );
  const hiddenField = (
    <label className="flex items-center gap-2 text-sm font-bold text-ink">
      <input type="checkbox" className="size-4 accent-gold" checked={hiddenNetwork}
        onChange={(event) => setHiddenNetwork(event.target.checked)} />
      This is a hidden Wi-Fi network
    </label>
  );
  const urlField = (
    <Field id="qr-url" title="Destination URL">
      <input id="qr-url" className={fieldClass} type="url" required maxLength={1800} placeholder="https://example.com"
        value={destination} onChange={(event) => setDestination(event.target.value)} />
    </Field>
  );
  const accessFields = (
    <>
      <Field id="qr-password" title={saved ? 'New Access Password (optional)' : 'Access Password'}>
        <input id="qr-password" className={fieldClass} type="password" autoComplete="new-password"
          required={!saved} maxLength={71} value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
      <Field id="qr-confirm-password" title="Confirm Password">
        <input id="qr-confirm-password" className={fieldClass} type="password" autoComplete="new-password"
          required={!saved || !!password} maxLength={71} value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)} />
      </Field>
      <Field id="qr-expiration" title="Expiration Date (optional)">
        <input id="qr-expiration" className={fieldClass} type="date" value={expiresOn}
          onChange={(event) => setExpiresOn(event.target.value)} />
      </Field>
    </>
  );

  if (record) {
    return (
      // Only ✕ and Close / Cancel leave: a stray click or Esc would lose what was typed.
      <Modal title={`Edit ${qrTitle(record.kind, (saved ?? record).name)}`} subtitle={qrKindLabels[record.kind]} icon={Pencil}
        size="xl" dismissable={false} busy={busy} onClose={() => onClose?.()}
        footer={<>
          <button type="button" className={secondary} onClick={onClose} disabled={busy}>{dirty ? 'Cancel' : 'Close'}</button>
          <button type="submit" form="qr-edit-form" className={stationButton} disabled={busy}>
            <Save size={16} aria-hidden="true" /> {busy ? 'Saving…' : 'Save changes'}
          </button>
        </>}>
        <div className="grid items-start gap-5 font-sans md:grid-cols-[minmax(0,1fr)_16rem]">
          <form id="qr-edit-form" onSubmit={(event) => void (kind === 'wifi' ? saveWifi(event) : generate(event))} onChange={clearPreview}>
            <fieldset disabled={busy} className="min-w-0 space-y-3">
              <div className="grid items-end gap-3 sm:grid-cols-2">
                {kind === 'wifi' ? (
                  <>
                    {nameField}{serverField}{ssidField}{securityField}
                    {wifiPasswordField}
                    <div className="flex min-h-11 items-center">{hiddenField}</div>
                  </>
                ) : (
                  <>
                    {nameField}{urlField}
                    {kind === 'protected' && accessFields}
                  </>
                )}
              </div>
              {kind === 'wifi' && <p className="text-xs text-neutral-700">Anyone with this code can read the password. Reprint it if the password changes.</p>}
              {kind === 'protected' && <p className="text-xs text-neutral-700">The link stops working at the end of its expiry day.</p>}
            </fieldset>
            {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
            {notice && <p role="status" className="mt-3 text-sm text-gold">{notice}</p>}
          </form>
          <QrPreview bare compact preview={preview}
            empty={kind === 'wifi' ? 'Type the Wi-Fi password and save to make the code.' : 'Loading the code…'}>
            {preview && dirty && <p className="text-xs text-gold">This is the saved code. Save to update it.</p>}
            {preview && !dirty && saved?.slug && <ManagedQrAddress slug={saved.slug} />}
          </QrPreview>
        </div>
      </Modal>
    );
  }

  return (
    <div className="space-y-4">
      {saved && (
        <button type="button" className={secondary} onClick={onNew} disabled={busy}>New QR Code</button>
      )}
      <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="QR code type">
        {types.map(({ kind: type, icon: Icon, hint }) => (
          <button key={type} type="button" aria-pressed={type === kind} disabled={busy} onClick={() => select(type)}
            className={`flex min-h-20 items-center gap-3 border-2 p-3 text-left ${type === kind
              ? 'border-gold bg-obsidian shadow-lux-gold' : 'border-line bg-panel hover:border-gold'}`}>
            <Icon className="size-5 shrink-0 text-gold" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-sm font-black text-ink">{qrKindLabels[type]}</span>
              <span className="block text-xs text-neutral-700">{hint}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="grid items-start gap-4 md:grid-cols-2">
        <form ref={form} onSubmit={(event) => void generate(event)} onChange={clearPreview} className={stationCard}>
          <h2 className="mb-4 font-black uppercase tracking-wide text-ink">Configuration</h2>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            {nameField}
            {kind === 'wifi' ? (
              <>
                {serverField}
                {ssidField}
                {securityField}
                {security === 'WPA' && <p className="text-xs text-neutral-700">WPA3-only networks may need a compatible phone and scanner.</p>}
                {wifiPasswordField}
                {hiddenField}
                <p className="text-xs leading-relaxed text-neutral-700">
                  Anyone with the QR image can retrieve its encoded password. Use a separate guest network for clients.
                  Generate and reprint the code whenever Wi-Fi credentials change.
                </p>
              </>
            ) : (
              <>
                {urlField}
                {kind === 'protected' && (
                  <>
                    {accessFields}
                    <p className="text-xs leading-relaxed text-neutral-700">
                      Links expire at the end of the selected studio day (UTC+8). Scanners can share a public destination after opening it.
                    </p>
                  </>
                )}
              </>
            )}
            <button type="submit" className={stationButton}>
              <QrCode size={16} aria-hidden="true" />
              {busy ? 'Working…' : saved && kind !== 'wifi' ? 'Save Changes & Preview'
                : kind === 'protected' ? 'Generate & Save QR Code' : 'Generate QR Code'}
            </button>
          </fieldset>
          {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
        </form>
        <QrPreview preview={preview}>
          {preview && (
            <div className="flex flex-wrap gap-2">
              {((kind === 'direct' && !saved) || kind === 'wifi') && (
                <button type="button" className={stationButton} disabled={busy} onClick={() => void savePreview()}>
                  <Save size={16} aria-hidden="true" /> {kind === 'wifi'
                    ? (saved ? 'Update Wi-Fi Connection' : 'Save Wi-Fi Connection') : 'Save Managed QR Code'}
                </button>
              )}
              {kind === 'wifi' && (
                <button type="button" className={secondary} disabled={busy} onClick={() => {
                  clearPreview();
                  form.current?.querySelector<HTMLInputElement>('#qr-ssid')?.focus();
                }}>
                  <RotateCcw size={16} aria-hidden="true" /> Generate Again
                </button>
              )}
            </div>
          )}
          {preview && kind === 'direct' && !saved && (
            <p className="text-xs text-neutral-700">This code opens the destination directly. Save a managed version to edit the destination later.</p>
          )}
          {preview && kind === 'wifi' && security !== 'nopass' && <p className="text-xs text-neutral-700">Saving this connection stores its password encrypted on the StudioFlow server so admins can recreate the QR code.</p>}
          {preview && saved?.slug && <ManagedQrAddress slug={saved.slug} />}
          {notice && <p role="status" className="text-sm text-gold">{notice}</p>}
        </QrPreview>
      </div>
    </div>
  );
}
