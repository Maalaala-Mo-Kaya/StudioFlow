/// <reference path="../pb_data/types.d.ts" />

// What this server PC's network looks like, for the QR codes the admin prints: its LAN addresses
// (Client port and Staff port links) and the Wi-Fi networks saved on it (Wi-Fi join codes).
// Windows only: the .NET network list through PowerShell, Wi-Fi through netsh (no shell between,
// so a network name is passed as one argument and never run).

function run(args) {
  try {
    return toString($os.cmd(...args).output());
  } catch (_) {
    return "";
  }
}

// Same adapters run.bat looks at: up, IPv4, not loopback or a virtual adapter.
const ADDRESS_SCRIPT = [
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8;",
  "[System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()",
  "| Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' -and $_.Description -notmatch 'Virtual|VMware|Hyper-V|WSL|TAP|VirtualBox|Bluetooth' }",
  "| ForEach-Object { $n = $_; $p = $n.GetIPProperties();",
  "$gw = @($p.GatewayAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' -and $_.Address.ToString() -ne '0.0.0.0' }).Count -gt 0;",
  "$p.UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } | ForEach-Object {",
  "[pscustomobject]@{ ip = $_.Address.ToString(); adapter = $n.Name; description = $n.Description; type = $n.NetworkInterfaceType.ToString(); gateway = $gw } } }",
  "| ConvertTo-Json -Compress",
].join(" ");

function addresses() {
  const text = run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ADDRESS_SCRIPT]).trim();
  if (!text) return [];
  let list;
  try {
    list = JSON.parse(text);
  } catch (_) {
    return [];
  }
  if (!Array.isArray(list)) list = [list];
  return list
    .filter((item) => item && /^\d+\.\d+\.\d+\.\d+$/.test(item.ip) && !/^(127\.|169\.254\.)/.test(item.ip))
    .map((item) => ({
      ip: item.ip,
      adapter: String(item.adapter || ""),
      description: String(item.description || ""),
      kind: item.type === "Wireless80211" ? "wifi" : /Ethernet/.test(item.type) ? "ethernet" : "other",
      gateway: !!item.gateway,
    }))
    // Adapters that reach a router first (the LAN), Wi-Fi / Ethernet before the rest.
    .sort((a, b) => Number(b.gateway) - Number(a.gateway) || (a.kind === "other") - (b.kind === "other"));
}

function lastIp(app) {
  try {
    return toString($os.readFile(app.dataDir() + "/last_lan_ip.txt")).trim();
  } catch (_) {
    return "";
  }
}

function field(text, label) {
  const match = new RegExp("^\\s*" + label + "\\s*:\\s*(.*?)\\s*$", "m").exec(text);
  return match ? match[1] : "";
}

function security(authentication) {
  const value = authentication.toLowerCase();
  if (!value || value === "open") return { security: "nopass", enterprise: false };
  if (value.indexOf("enterprise") >= 0 || value.indexOf("802.1x") >= 0) return { security: "WPA", enterprise: true };
  if (value.indexOf("wep") >= 0 || value === "shared") return { security: "WEP", enterprise: false };
  return { security: "WPA", enterprise: false };
}

function wifi() {
  const interfaces = run(["netsh", "wlan", "show", "interfaces"]);
  const listing = run(["netsh", "wlan", "show", "profiles"]);
  const profiles = [];
  const seen = {};
  const pattern = /^\s*All User Profile\s*:\s*(.+?)\s*$/gm;
  let match;
  while ((match = pattern.exec(listing))) {
    if (!seen[match[1]]) profiles.push(match[1]);
    seen[match[1]] = true;
  }
  // One block per Wi-Fi adapter; keep the connected ones.
  const connected = [];
  for (const block of interfaces.split(/\r?\n\s*\r?\n/)) {
    if (!/^\s*State\s*:\s*connected\s*$/m.test(block)) continue;
    const ssid = field(block, "SSID");
    if (!ssid) continue;
    connected.push({
      ssid,
      profile: field(block, "Profile") || ssid,
      adapter: field(block, "Name"),
      ...security(field(block, "Authentication")),
    });
  }
  return {
    available: profiles.length > 0 || connected.length > 0,
    connected,
    profiles,
  };
}

/** One saved Wi-Fi network with its password, as Windows keeps it. */
function profile(name) {
  if (typeof name !== "string" || !name || name.length > 256 || /["\r\n]/.test(name)) {
    throw new BadRequestError("Choose a Wi-Fi network saved on this computer.");
  }
  const known = wifi();
  if (known.profiles.indexOf(name) < 0 && !known.connected.some((item) => item.profile === name)) {
    throw new NotFoundError("That Wi-Fi network is not saved on this computer.");
  }
  const text = run(["netsh", "wlan", "show", "profile", "name=" + name, "key=clear"]);
  if (!text.trim()) throw new BadRequestError("Windows did not return that Wi-Fi network's settings.");
  const quoted = /^\s*SSID name\s*:\s*"(.*)"\s*$/m.exec(text);
  const kind = security(field(text, "Authentication"));
  const password = field(text, "Key Content");
  return {
    profile: name,
    ssid: quoted ? quoted[1] : name,
    security: kind.security,
    enterprise: kind.enterprise,
    hidden: /Connect even if this network is not broadcasting/i.test(text),
    password: kind.security === "nopass" ? "" : password,
    passwordFound: kind.security === "nopass" || !!password,
  };
}

module.exports = { addresses, lastIp, profile, wifi };
