import { useEffect, useState } from 'react';
import { RefreshCw, Save, Server } from 'lucide-react';
import { CLIENT_PORT, STAFF_PORT } from '../../../db/pocketbase';
import { makeQrImage } from '../../../utils/qrImage';
import { stationButton, stationCard } from '../../workflow/StationLayout';
import { QrPreview, type QrPreviewData } from './QrPreview';
import {
  portUrl, preferredAddress, qrError, saveQr, serverWifi, serverWifiPayload, wifiSecurityLabels,
  type ServerNetwork, type ServerWifiProfile,
} from './qrCodes';
import { useServerNetwork } from './useServerNetwork';

const fieldClass = 'min-h-11 w-full min-w-0 border border-line bg-canvas px-3 py-2 text-sm text-ink';
const secondary = `${stationButton} bg-canvas! text-ink! hover:text-gold!`;
const adapterLabels = { wifi: 'Wi-Fi', ethernet: 'Ethernet (cable)', other: 'Other' } as const;

/** Networks to offer: the ones connected now first, then every other network saved on the PC. */
function wifiChoices(network: ServerNetwork | null) {
  if (!network) return [];
  const connected = network.wifi.connected.map((item) => ({ profile: item.profile, label: `${item.ssid} (connected now)` }));
  const rest = network.wifi.profiles
    .filter((profile) => !connected.some((item) => item.profile === profile))
    .map((profile) => ({ profile, label: profile }));
  return [...connected, ...rest];
}

/** Choose a Wi-Fi network saved on the server PC; its name, security and password are read from Windows. */
export function ServerWifiPicker({ network, value, onPick, placeholder, disabled }: Readonly<{
  network: ServerNetwork | null;
  value: string;
  onPick: (profile: string) => void;
  placeholder?: string;
  disabled?: boolean;
}>) {
  const choices = wifiChoices(network);
  return (
    <select className={fieldClass} value={value} disabled={disabled || !choices.length}
      aria-label="Wi-Fi network saved on this server" onChange={(event) => onPick(event.target.value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {!choices.length && <option value="">No Wi-Fi networks saved on this server</option>}
      {choices.map((choice) => <option key={choice.profile} value={choice.profile}>{choice.label}</option>)}
    </select>
  );
}

async function linkPreview(title: string, url: string): Promise<QrPreviewData> {
  return { kind: 'direct', title, detail: url, image: await makeQrImage(url) };
}

/** Automatic codes for this server: the client registration page, the staff stations and its Wi-Fi. */
export function ServerQrCodes() {
  const { network, error, loading, reload } = useServerNetwork();
  const [chosenIp, setChosenIp] = useState('');
  const [links, setLinks] = useState<{ ip: string; client: QrPreviewData; staff: QrPreviewData } | null>(null);
  const [chosenWifi, setChosenWifi] = useState('');
  const [wifi, setWifi] = useState<{ profile: string; data?: ServerWifiProfile; preview?: QrPreviewData; error?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  const addresses = network?.addresses ?? [];
  const ip = addresses.some((address) => address.ip === chosenIp) ? chosenIp : network ? preferredAddress(network) : '';
  const wifiProfile = chosenWifi || network?.wifi.connected[0]?.profile || '';

  useEffect(() => {
    if (!ip) return;
    let live = true;
    void Promise.all([
      linkPreview('Client Registration', portUrl(ip, CLIENT_PORT)),
      linkPreview('StudioFlow Staff', portUrl(ip, STAFF_PORT)),
    ]).then(([client, staff]) => {
      if (live) setLinks({ ip, client, staff });
    });
    return () => { live = false; };
  }, [ip]);

  useEffect(() => {
    if (!wifiProfile) return;
    let live = true;
    void (async () => {
      try {
        const data = await serverWifi(wifiProfile);
        const image = await makeQrImage(serverWifiPayload(data));
        if (live) {
          setWifi({
            profile: wifiProfile, data, preview: {
              kind: 'wifi', title: `Wi-Fi: ${data.ssid}`, detail: `Network: ${data.ssid}`, image,
              security: wifiSecurityLabels[data.security] + (data.hidden ? ' · Hidden network' : ''),
            },
          });
        }
      } catch (problem) {
        if (live) setWifi({ profile: wifiProfile, error: qrError(problem, problem instanceof Error ? problem.message : 'This network could not be read.') });
      }
    })();
    return () => { live = false; };
  }, [wifiProfile]);

  const shown = links?.ip === ip ? links : null;
  const wifiShown = wifi?.profile === wifiProfile ? wifi : null;

  async function saveWifi() {
    const data = wifiShown?.data;
    if (!data) return;
    setSaving(true);
    setNotice('');
    try {
      await saveQr({
        kind: 'wifi', name: `Wi-Fi: ${data.ssid}`, ssid: data.ssid, security: data.security,
        hiddenNetwork: data.hidden, wifiPassword: data.password,
      });
      setNotice('Saved. It is in Saved QR Codes.');
    } catch (problem) {
      setNotice(qrError(problem, 'The Wi-Fi connection could not be saved.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="server-qr-heading">
      <div className={`${stationCard} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="server-qr-heading" className="flex items-center gap-2 font-black uppercase tracking-wide text-ink">
            <Server size={18} className="text-gold" aria-hidden="true" /> This server: automatic QR codes
          </h2>
          <button type="button" className={secondary} disabled={loading} onClick={reload}>
            <RefreshCw size={15} aria-hidden="true" className={loading ? 'animate-spin' : ''} /> {loading ? 'Detecting…' : 'Detect again'}
          </button>
        </div>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        {network && !addresses.length && (
          <p role="alert" className="text-sm text-red-600">This computer has no network address. Connect it to the studio router (cable or Wi-Fi), then press Detect again.</p>
        )}
        {addresses.length > 0 && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-60 flex-1 space-y-1.5">
              <span className="block text-sm font-bold text-ink">Server address</span>
              <select className={fieldClass} value={ip} onChange={(event) => setChosenIp(event.target.value)}>
                {addresses.map((address) => (
                  <option key={address.ip} value={address.ip}>
                    {address.ip} · {adapterLabels[address.kind]} ({address.adapter}){address.gateway ? '' : ' · no router'}
                  </option>
                ))}
              </select>
            </label>
            <p className="flex-2 text-xs leading-relaxed text-neutral-700">
              Detected from this computer's network adapters. If the router gives it a new address, printed codes stop
              working: reserve the address for this PC in the router (DHCP reservation).
              {network?.lastIp && network.lastIp !== ip && ` The server window last showed ${network.lastIp}.`}
            </p>
          </div>
        )}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <QrPreview heading="Clients · Registration" preview={shown?.client ?? null} scanLine="SCAN TO REGISTER"
          empty={loading ? 'Detecting this server…' : 'No server address found.'}>
          <p className="text-xs leading-relaxed text-neutral-700">
            Port {CLIENT_PORT}, the kiosk only. Post it where clients register; their phones must be on the studio Wi-Fi.
          </p>
        </QrPreview>
        <QrPreview heading="Staff · Stations" preview={shown?.staff ?? null} scanLine="STAFF ONLY · SCAN TO OPEN STUDIOFLOW"
          empty={loading ? 'Detecting this server…' : 'No server address found.'}>
          <p className="text-xs leading-relaxed text-neutral-700">
            Port {STAFF_PORT}, every station and the admin. For staff devices only: don't post it where clients can see.
          </p>
        </QrPreview>
        <QrPreview heading="Wi-Fi · Join network" preview={wifiShown?.preview ?? null}
          empty={loading ? 'Detecting this server…' : wifiShown?.error ? 'No code for this network.' : 'Choose a network.'}>
          <div className="space-y-2">
            <ServerWifiPicker network={network} value={wifiProfile} disabled={loading} onPick={(profile) => {
              setChosenWifi(profile);
              setNotice('');
            }} />
            {wifiShown?.error && <p role="alert" className="text-sm text-red-600">{wifiShown.error}</p>}
            {wifiShown?.preview && (
              <button type="button" className={secondary} disabled={saving} onClick={() => void saveWifi()}>
                <Save size={15} aria-hidden="true" /> {saving ? 'Saving…' : 'Save to Saved QR Codes'}
              </button>
            )}
            {notice && <p role="status" className="text-sm text-gold">{notice}</p>}
            <p className="text-xs leading-relaxed text-neutral-700">
              Read from the networks saved on this computer, the one it is connected to first. If clients use a separate
              guest Wi-Fi, choose that one (connect this PC to it once so Windows remembers its password).
            </p>
          </div>
        </QrPreview>
      </div>
    </section>
  );
}
