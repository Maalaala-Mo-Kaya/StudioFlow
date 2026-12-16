// StudioFlow launcher: starts PocketBase (staff port 8091), the client gateway (8090) and the owner sync
// with NO console windows, shows their state in one small window + tray icon, and stops them all when it
// closes. Built with the csc.exe that ships with Windows (scripts\build-launcher.bat), so the server PC
// needs no SDK. Keep this file C# 5 (the compiler in .NET Framework 4.x).
//
// All children live in a Windows Job Object with KILL_ON_JOB_CLOSE: if the launcher is closed, crashes or
// is killed from Task Manager, Windows ends them with it, so no gateway or sync is ever left orphaned.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace StudioFlowLauncher
{
    static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct BasicLimit
        {
            public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit;
            public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)]
        public struct IoCounters
        {
            public ulong a, b, c, d, e, f;
        }
        [StructLayout(LayoutKind.Sequential)]
        public struct ExtendedLimit
        {
            public BasicLimit Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateJobObject(IntPtr attrs, string name);
        [DllImport("kernel32.dll")] public static extern bool SetInformationJobObject(IntPtr job, int cls, ref ExtendedLimit info, int size);
        [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")] public static extern bool TerminateJobObject(IntPtr job, uint code);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint pid);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
        [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
        [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint ev, uint group);
    }

    // The job that owns every child process.
    static class ChildJob
    {
        static IntPtr job = IntPtr.Zero;
        public static void Init()
        {
            job = Native.CreateJobObject(IntPtr.Zero, null);
            var info = new Native.ExtendedLimit();
            info.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            Native.SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(Native.ExtendedLimit)));
        }
        public static void Add(Process p)
        {
            if (job != IntPtr.Zero) { try { Native.AssignProcessToJobObject(job, p.Handle); } catch { } }
        }
        public static void KillAll()
        {
            if (job != IntPtr.Zero) { Native.TerminateJobObject(job, 1); Native.CloseHandle(job); job = IntPtr.Zero; }
        }
    }

    class Svc
    {
        public string Name, Label, Exe, Args, WorkDir, LogFile, Note = "";
        public int Port;               // 0 = no port to check
        public bool Optional;          // not an error when it cannot run (owner sync)
        public Process Proc;
        public StreamWriter Log;
        public volatile bool PortOpen;
        public DateTime StartedAt, RetryAt = DateTime.MinValue;
        public int QuickFails;
        public bool Wanted;
        public string Blocked = "";    // why it will not start (missing file, port taken)
        public int LastExit;

        public bool Alive { get { try { return Proc != null && !Proc.HasExited; } catch { return false; } } }
    }

    class Launcher : Form
    {
        readonly string root;
        readonly List<Svc> svcs = new List<Svc>();
        readonly Dictionary<Svc, Label> dots = new Dictionary<Svc, Label>();
        readonly Dictionary<Svc, Label> states = new Dictionary<Svc, Label>();
        readonly object attachLock = new object();
        NotifyIcon tray;
        System.Windows.Forms.Timer ui;
        System.Threading.Timer portTimer;
        Label banner;
        Button btnOpen, btnRestart, btnStop;
        CheckBox chkAuto;
        string ip = "127.0.0.1";
        string ipWarning = "";
        volatile bool stopping;
        bool forceClose;
        bool busy;
        const int BaseHeight = 430;

        static readonly Color Bg = Color.FromArgb(13, 13, 15);
        static readonly Color Panel = Color.FromArgb(24, 24, 28);
        static readonly Color Gold = Color.FromArgb(212, 175, 55);
        static readonly Color Ink = Color.FromArgb(235, 232, 224);
        static readonly Color Dim = Color.FromArgb(150, 146, 136);
        static readonly Color Good = Color.FromArgb(52, 199, 120);
        static readonly Color Warn = Color.FromArgb(240, 180, 50);
        static readonly Color Bad = Color.FromArgb(235, 87, 87);

        public Launcher(bool startHidden)
        {
            root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            Directory.SetCurrentDirectory(root);
            ChildJob.Init();
            DetectIp();
            BuildServices();
            BuildUi();
            if (startHidden) { ShowInTaskbar = false; WindowState = FormWindowState.Minimized; }
            Load += delegate
            {
                if (startHidden) Hide();
                StartAll();
            };
            ui = new System.Windows.Forms.Timer(); ui.Interval = 1000; ui.Tick += delegate { Tick(); }; ui.Start();
            portTimer = new System.Threading.Timer(delegate { CheckPorts(); }, null, 1000, 2000);
        }

        // ---------------------------------------------------------------- setup
        void DetectIp()
        {
            string found = null;
            try
            {
                var nics = NetworkInterface.GetAllNetworkInterfaces()
                    .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback
                        && !Regex.IsMatch(n.Description, "Virtual|VMware|Hyper-V|WSL|TAP", RegexOptions.IgnoreCase))
                    .OrderByDescending(n => n.GetIPProperties().GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any)))
                    .ToList();
                foreach (var n in nics)
                {
                    var a = n.GetIPProperties().UnicastAddresses.FirstOrDefault(u => u.Address.AddressFamily == AddressFamily.InterNetwork);
                    if (a != null) { found = a.Address.ToString(); break; }
                }
            }
            catch { }
            if (!string.IsNullOrEmpty(found)) ip = found;
            try
            {
                string data = Path.Combine(root, "pb_data");
                string file = Path.Combine(data, "last_lan_ip.txt");
                if (File.Exists(file))
                {
                    string last = File.ReadAllText(file).Trim();
                    if (last.Length > 0 && last != ip && ip != "127.0.0.1")
                        ipWarning = "This PC's address CHANGED: " + last + " -> " + ip + ". Stations bookmarked at the old address can't reach StudioFlow, and printed QR codes point to it. Reserve an address for this PC in the router (DHCP reservation).";
                }
                if (Directory.Exists(data) && ip != "127.0.0.1") File.WriteAllText(file, ip + Environment.NewLine);
            }
            catch { }
        }

        void BuildServices()
        {
            var pb = new Svc { Name = "pocketbase", Label = "Staff server  (port 8091)", Port = 8091, WorkDir = root };
            pb.Exe = Path.Combine(root, "pocketbase.exe");
            pb.Args = "serve --http=0.0.0.0:8091 --publicDir=\"" + Path.Combine(root, "pb_public") + "\"";
            if (!File.Exists(pb.Exe)) { pb.Blocked = "pocketbase.exe is missing from this folder."; pb.Exe = null; }

            var gw = new Svc { Name = "gateway", Label = "Client port  (port 8090)", Port = 8090, WorkDir = root };
            string gwArgs = "--http=0.0.0.0:8090 --upstream=http://127.0.0.1:8091 --publicDir=\"" + Path.Combine(root, "pb_public_kiosk") + "\"";
            string gwExe = Path.Combine(root, "studioflow-gateway.exe");
            string node = FindNode();
            string gwScript = Path.Combine(root, "scripts", "client-gateway.cjs");
            if (File.Exists(gwExe)) { gw.Exe = gwExe; gw.Args = gwArgs; }
            else if (node != null && File.Exists(gwScript)) { gw.Exe = node; gw.Args = "\"" + gwScript + "\" " + gwArgs; }
            else gw.Blocked = "studioflow-gateway.exe is missing: students can't register. Copy it here from the PC that built StudioFlow (npm run build:gateway).";

            var os = new Svc { Name = "ownersync", Label = "Owner Online sync", Port = 0, WorkDir = root, Optional = true };
            string cfg = Path.Combine(root, "scripts", "owner-sync", "owner-sync.config.json");
            if (!File.Exists(cfg)) os.Blocked = "Not set up (optional)";
            else if (node == null) os.Blocked = "Needs Node.js (optional)";
            else { os.Exe = node; os.Args = "\"" + Path.Combine(root, "scripts", "owner-sync", "owner-sync.mjs") + "\""; }

            svcs.Add(pb); svcs.Add(gw); svcs.Add(os);
            foreach (var s in svcs) s.LogFile = Path.Combine(root, "logs", s.Name + ".log");
        }

        static string FindNode()
        {
            try
            {
                foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
                {
                    if (dir.Trim().Length == 0) continue;
                    string p = Path.Combine(dir.Trim().Trim('"'), "node.exe");
                    if (File.Exists(p)) return p;
                }
            }
            catch { }
            return null;
        }

        // ---------------------------------------------------------------- ui
        void BuildUi()
        {
            Text = "StudioFlow Server";
            Font = new Font("Segoe UI", 9.5f);
            BackColor = Bg; ForeColor = Ink;
            FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(540, BaseHeight);
            try { Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch { }

            // everything below the banner sits in one panel, so a warning can push it down as a unit
            var body = new Panel { Name = "body", Location = new Point(0, 0), Size = new Size(540, BaseHeight), BackColor = Bg };
            Controls.Add(body);

            body.Controls.Add(new Label { Text = "Hi-Light StudioFlow", Font = new Font("Segoe UI", 17f, FontStyle.Bold), ForeColor = Gold, AutoSize = true, Location = new Point(20, 14) });
            body.Controls.Add(new Label { Text = "The server is running. Closing this window stops it.", ForeColor = Dim, AutoSize = true, Location = new Point(22, 50) });

            var card = new Panel { Location = new Point(20, 84), Size = new Size(500, 112), BackColor = Panel };
            body.Controls.Add(card);
            int ry = 10;
            foreach (var s in svcs)
            {
                var dot = new Label { Text = "●", Font = new Font("Segoe UI", 13f), AutoSize = true, Location = new Point(12, ry - 3), ForeColor = Dim, BackColor = Panel };
                var name = new Label { Text = s.Label, AutoSize = true, Location = new Point(40, ry), ForeColor = Ink, BackColor = Panel };
                var st = new Label { Text = "", AutoSize = false, Size = new Size(210, 20), Location = new Point(280, ry), ForeColor = Dim, BackColor = Panel, TextAlign = ContentAlignment.MiddleRight };
                card.Controls.Add(dot); card.Controls.Add(name); card.Controls.Add(st);
                dots[s] = dot; states[s] = st;
                ry += 33;
            }

            body.Controls.Add(new Label { Text = "ADDRESSES", ForeColor = Gold, Font = new Font("Segoe UI", 8f, FontStyle.Bold), AutoSize = true, Location = new Point(22, 212) });
            AddLink(body, "Students (kiosk, guest Wi-Fi)", "http://" + ip + ":8090", 234);
            AddLink(body, "Staff stations", "http://" + ip + ":8091", 260);
            AddLink(body, "Admin dashboard (database)", "http://" + ip + ":8091/_/", 286);

            btnOpen = MakeButton("Open stations", 20, 330, 150, true);
            btnOpen.Click += delegate { Open("http://localhost:8091"); };
            btnRestart = MakeButton("Restart", 180, 330, 100, false);
            btnRestart.Click += delegate { RestartAll(); };
            var btnLogs = MakeButton("Logs", 290, 330, 80, false);
            btnLogs.Click += delegate { try { Directory.CreateDirectory(Path.Combine(root, "logs")); Process.Start("explorer.exe", Path.Combine(root, "logs")); } catch { } };
            btnStop = MakeButton("Stop && exit", 380, 330, 140, false);
            btnStop.Click += delegate { if (Confirm()) StopAndExit(); };
            body.Controls.Add(btnOpen); body.Controls.Add(btnRestart); body.Controls.Add(btnLogs); body.Controls.Add(btnStop);

            chkAuto = new CheckBox { Text = "Start StudioFlow when Windows starts", AutoSize = true, Location = new Point(22, 384), ForeColor = Ink };
            chkAuto.Checked = AutoStartOn();
            chkAuto.CheckedChanged += delegate { SetAutoStart(chkAuto.Checked); };
            body.Controls.Add(chkAuto);

            banner = new Label { Location = new Point(20, 76), Size = new Size(500, 10), ForeColor = Color.Black, BackColor = Warn, Padding = new Padding(8, 6, 8, 6), Visible = false };
            Controls.Add(banner);

            var menu = new ContextMenuStrip();
            menu.Items.Add("Show window", null, delegate { ShowWindow(); });
            menu.Items.Add("Open stations", null, delegate { Open("http://localhost:8091"); });
            menu.Items.Add("-");
            menu.Items.Add("Stop && exit", null, delegate { if (Confirm()) StopAndExit(); });
            tray = new NotifyIcon { Icon = Icon, Text = "StudioFlow Server", Visible = true, ContextMenuStrip = menu };
            tray.DoubleClick += delegate { ShowWindow(); };
            UpdateBanner();
        }

        static void AddLink(Control parent, string caption, string url, int y)
        {
            parent.Controls.Add(new Label { Text = caption, AutoSize = true, ForeColor = Dim, Location = new Point(22, y) });
            var l = new LinkLabel { Text = url, AutoSize = true, Location = new Point(250, y), LinkColor = Gold, ActiveLinkColor = Color.White, VisitedLinkColor = Gold, BackColor = Bg };
            l.LinkClicked += delegate { Open(url); };
            parent.Controls.Add(l);
        }

        static Button MakeButton(string text, int x, int y, int w, bool primary)
        {
            var b = new Button { Text = text, Location = new Point(x, y), Size = new Size(w, 36), FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand };
            b.FlatAppearance.BorderColor = Gold; b.FlatAppearance.BorderSize = 1;
            b.BackColor = primary ? Gold : Panel; b.ForeColor = primary ? Color.Black : Gold;
            return b;
        }

        static void Open(string url) { try { Process.Start(url); } catch { } }

        public void ShowWindow()
        {
            ShowInTaskbar = true; Show(); WindowState = FormWindowState.Normal; Activate();
        }

        void UpdateBanner()
        {
            var lines = new List<string>();
            if (ipWarning.Length > 0) lines.Add(ipWarning);
            foreach (var s in svcs)
                if (!s.Optional && s.Blocked.Length > 0) lines.Add(s.Blocked);
            var body = Controls["body"];
            if (lines.Count == 0)
            {
                banner.Visible = false; body.Top = 0; ClientSize = new Size(540, BaseHeight); return;
            }
            banner.Text = string.Join("\r\n", lines.ToArray());
            int h = 16 + 19 * lines.Sum(l => 1 + l.Length / 62);
            banner.Size = new Size(500, h);
            banner.Location = new Point(20, 10);
            banner.Visible = true; banner.BringToFront();
            body.Top = h + 14;
            ClientSize = new Size(540, BaseHeight + h + 14);
        }

        // ---------------------------------------------------------------- lifecycle of the children
        void StartAll()
        {
            foreach (var s in svcs) { s.Wanted = true; s.QuickFails = 0; s.RetryAt = DateTime.MinValue; TryStart(s); }
            UpdateBanner();
        }

        void TryStart(Svc s)
        {
            if (stopping || s.Alive || s.Exe == null) return;
            if (s.Port > 0 && IsPortOpen(s.Port))
            {
                s.Blocked = "Port " + s.Port + " is already used by another program (is run.bat still open?). Close it, then press Restart.";
                UpdateBanner();
                return;
            }
            if (s.Blocked.StartsWith("Port ")) { s.Blocked = ""; UpdateBanner(); }
            try
            {
                Directory.CreateDirectory(Path.Combine(root, "logs"));
                RotateLog(s.LogFile);
                s.Log = new StreamWriter(new FileStream(s.LogFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), new UTF8Encoding(false));
                s.Log.AutoFlush = true;
                s.Log.WriteLine("==== " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  starting: " + s.Exe + " " + s.Args);
                var psi = new ProcessStartInfo(s.Exe, s.Args)
                {
                    WorkingDirectory = s.WorkDir, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardOutput = true, RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
                };
                var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
                var log = s.Log;
                DataReceivedEventHandler h = delegate(object o, DataReceivedEventArgs e)
                {
                    if (e.Data == null) return;
                    try { lock (log) { log.WriteLine(e.Data); } } catch { }
                };
                p.OutputDataReceived += h; p.ErrorDataReceived += h;
                p.Start();
                ChildJob.Add(p);
                p.BeginOutputReadLine(); p.BeginErrorReadLine();
                s.Proc = p; s.StartedAt = DateTime.Now; s.Note = "";
            }
            catch (Exception ex)
            {
                s.Note = "Could not start: " + ex.Message;
                s.RetryAt = DateTime.Now.AddSeconds(10);
                s.QuickFails++;
            }
        }

        static void RotateLog(string file)
        {
            try
            {
                var fi = new FileInfo(file);
                if (fi.Exists && fi.Length > 5 * 1024 * 1024)
                {
                    string old = file + ".old";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(file, old);
                }
            }
            catch { }
        }

        // Called every second on the UI thread.
        void Tick()
        {
            if (stopping) return;
            foreach (var s in svcs)
            {
                if (s.Wanted && s.Proc != null && !s.Alive)
                {
                    // it ended on its own: note why and try again shortly (several quick failures in a row = give up)
                    try { s.LastExit = s.Proc.ExitCode; } catch { }
                    if (s.Log != null) { try { lock (s.Log) { s.Log.WriteLine("==== exited with code " + s.LastExit + " at " + DateTime.Now.ToString("HH:mm:ss")); s.Log.Close(); } } catch { } }
                    bool quick = (DateTime.Now - s.StartedAt).TotalSeconds < 60;
                    s.QuickFails = quick ? s.QuickFails + 1 : 0;
                    s.Proc = null; s.PortOpen = false;
                    s.RetryAt = DateTime.Now.AddSeconds(5);
                }
                if (s.Wanted && !s.Alive && s.Exe != null && s.Blocked.Length == 0 && s.QuickFails < 5 && s.RetryAt <= DateTime.Now) TryStart(s);

                Color c; string text;
                if (s.Exe == null || (s.Blocked.Length > 0 && !s.Alive))
                {
                    c = s.Optional ? Dim : Bad;
                    text = s.Optional ? (s.Blocked.Length > 0 ? s.Blocked : "Off") : (s.Exe == null ? "Missing" : "Can't start");
                }
                else if (s.Alive)
                {
                    bool up = s.Port == 0 || s.PortOpen;
                    if (up) { c = Good; text = "Running"; }
                    else if ((DateTime.Now - s.StartedAt).TotalSeconds < 30) { c = Warn; text = "Starting..."; }
                    else { c = Warn; text = "Running, not answering"; }
                }
                else if (s.QuickFails >= 5) { c = Bad; text = "Stopped (keeps failing) - see Logs"; }
                else if (s.Wanted) { c = Warn; text = "Restarting..."; }
                else { c = Dim; text = "Stopped"; }
                dots[s].ForeColor = c; states[s].Text = text; states[s].ForeColor = c;
            }
            var pbSvc = svcs[0];
            tray.Text = "StudioFlow Server - " + (pbSvc.Alive && pbSvc.PortOpen ? "running" : "check the window");
        }

        void CheckPorts()
        {
            foreach (var s in svcs) { if (s.Port > 0 && s.Alive) s.PortOpen = IsPortOpen(s.Port); }
        }

        static bool IsPortOpen(int port)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    var r = c.BeginConnect("127.0.0.1", port, null, null);
                    if (!r.AsyncWaitHandle.WaitOne(300)) return false;
                    c.EndConnect(r);
                    return c.Connected;
                }
            }
            catch { return false; }
        }

        // ---------------------------------------------------------------- stopping
        // Ctrl+C to each child's hidden console (PocketBase then closes the database cleanly), a short wait,
        // and the job object ends whatever is still there.
        void GracefulStop()
        {
            foreach (var s in svcs) s.Wanted = false;
            var live = svcs.Where(s => s.Alive).ToList();
            lock (attachLock)
            {
                Native.SetConsoleCtrlHandler(IntPtr.Zero, true);
                foreach (var s in live)
                {
                    try
                    {
                        if (Native.AttachConsole((uint)s.Proc.Id)) { Native.GenerateConsoleCtrlEvent(0, 0); Native.FreeConsole(); }
                    }
                    catch { }
                }
                Native.SetConsoleCtrlHandler(IntPtr.Zero, false);
            }
            var until = DateTime.Now.AddSeconds(8);
            while (DateTime.Now < until && live.Any(s => s.Alive)) Thread.Sleep(150);
            ChildJob.KillAll();
            foreach (var s in svcs)
            {
                try { if (s.Log != null) { lock (s.Log) { s.Log.WriteLine("==== stopped " + DateTime.Now.ToString("HH:mm:ss")); s.Log.Close(); } } } catch { }
                s.Proc = null; s.PortOpen = false;
            }
        }

        bool Confirm()
        {
            var r = MessageBox.Show(this, "Stop StudioFlow?\r\n\r\nThe stations and the student kiosk will go offline until you start it again.",
                "StudioFlow Server", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            return r == DialogResult.Yes;
        }

        void StopAndExit()
        {
            if (busy) return;
            busy = true; stopping = true;
            Enabled = false; Text = "StudioFlow Server - stopping...";
            foreach (var s in svcs) states[s].Text = "Stopping...";
            ThreadPool.QueueUserWorkItem(delegate
            {
                GracefulStop();
                try { BeginInvoke(new Action(delegate { forceClose = true; tray.Visible = false; Application.Exit(); })); } catch { Environment.Exit(0); }
            });
        }

        void RestartAll()
        {
            if (busy) return;
            busy = true; stopping = true; btnRestart.Enabled = false; btnStop.Enabled = false;
            foreach (var s in svcs) states[s].Text = "Restarting...";
            ThreadPool.QueueUserWorkItem(delegate
            {
                GracefulStop();
                try
                {
                    BeginInvoke(new Action(delegate
                    {
                        ChildJob.Init(); // the old job ended with the stop
                        foreach (var s in svcs) { if (s.Blocked.StartsWith("Port ")) s.Blocked = ""; }
                        stopping = false; busy = false; btnRestart.Enabled = true; btnStop.Enabled = true;
                        StartAll();
                    }));
                }
                catch { }
            });
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (forceClose || busy) { base.OnFormClosing(e); return; }
            if (e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing)
            {
                stopping = true; GracefulStop(); tray.Visible = false; base.OnFormClosing(e); return;
            }
            e.Cancel = true;
            var r = MessageBox.Show(this,
                "Stop StudioFlow?\r\n\r\nYes = stop the server (stations and kiosk go offline).\r\nNo = keep it running in the tray.",
                "StudioFlow Server", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button3);
            if (r == DialogResult.Yes) StopAndExit();
            else if (r == DialogResult.No)
            {
                Hide(); ShowInTaskbar = false;
                tray.ShowBalloonTip(2500, "StudioFlow is still running", "Double-click the tray icon to open it.", ToolTipIcon.Info);
            }
        }

        // ---------------------------------------------------------------- start with Windows
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        static bool AutoStartOn()
        {
            try { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) { return k != null && k.GetValue("StudioFlow") != null; } } catch { return false; }
        }
        static void SetAutoStart(bool on)
        {
            try
            {
                using (var k = Registry.CurrentUser.OpenSubKey(RunKey, true))
                {
                    if (on) k.SetValue("StudioFlow", "\"" + Assembly.GetExecutingAssembly().Location + "\" --minimized");
                    else k.DeleteValue("StudioFlow", false);
                }
            }
            catch { }
        }

        // ---------------------------------------------------------------- entry
        [STAThread]
        static void Main(string[] args)
        {
            bool hidden = args.Any(a => a == "--minimized");
            bool created;
            var mutex = new Mutex(true, "Local\\StudioFlowLauncher", out created);
            var show = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\StudioFlowLauncherShow");
            if (!created)
            {
                show.Set();
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var form = new Launcher(hidden);
            var t = new Thread(delegate()
            {
                while (true) { show.WaitOne(); try { form.BeginInvoke(new Action(delegate { form.ShowWindow(); })); } catch { return; } }
            });
            t.IsBackground = true; t.Start();
            Application.Run(form);
            GC.KeepAlive(mutex);
        }
    }
}
