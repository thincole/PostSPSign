using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ShopeeVideoUploaderDesktop
{
    // Windows Job Object ensures child node.exe is ALWAYS terminated by the OS if the desktop exe closes or crashes.
    internal sealed class ChildProcessJob : IDisposable
    {
        private IntPtr _hJob;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        public ChildProcessJob()
        {
            _hJob = CreateJobObject(IntPtr.Zero, null);
            if (_hJob == IntPtr.Zero) return;

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                SetInformationJobObject(_hJob, JobObjectExtendedLimitInformation, ptr, (uint)length);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        public void AddProcess(Process p)
        {
            if (_hJob == IntPtr.Zero || p == null) return;
            try { AssignProcessToJobObject(_hJob, p.Handle); } catch { }
        }

        public void Dispose()
        {
            if (_hJob != IntPtr.Zero)
            {
                CloseHandle(_hJob);
                _hJob = IntPtr.Zero;
            }
        }
    }

    public sealed class MainForm : Form
    {
        private readonly string _baseDir;
        private readonly string _appDir;
        private readonly string _nodeExe;
        private readonly string _webViewDataDir;
        private readonly int _port;
        private readonly string _baseUrl;
        private readonly ChildProcessJob _job = new ChildProcessJob();
        private readonly HttpClient _http = new HttpClient { Timeout = TimeSpan.FromSeconds(4) };
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        private Process _nodeProc;
        private volatile bool _isExiting;
        private volatile bool _isRestarting;
        private readonly string _bootLogPath;

        private Panel _topBar;
        private Label _lblStatus;
        private Label _lblGateway;
        private WebView2 _webView;
        private Panel _splashPanel;
        private Label _lblSplash;
        private Panel _logPanel;
        private TextBox _txtLog;
        private NotifyIcon _trayIcon;
        private System.Windows.Forms.Timer _healthTimer;
        private readonly Queue<string> _logLines = new Queue<string>();
        private readonly object _logLock = new object();
        private EventWaitHandle _activateEvent;
        private Thread _activateThread;

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        private const int SW_RESTORE = 9;

        public MainForm(string baseDir)
        {
            _baseDir = baseDir;
            _appDir = Path.Combine(_baseDir, "app");
            _nodeExe = Path.Combine(_baseDir, "runtime", "node.exe");
            if (!File.Exists(_nodeExe)) _nodeExe = "node";
            _webViewDataDir = Path.Combine(_baseDir, "webview_data");
            _bootLogPath = Path.Combine(_baseDir, "desktop.log");
            try { File.WriteAllText(_bootLogPath, ""); } catch { }
            _port = PickAvailablePort(6868, 16868, 16968);
            _baseUrl = "http://127.0.0.1:" + _port + "/";

            Icon appIcon = CreateAppIcon();
            Icon = appIcon;
            Text = "Shopee Video Uploader Desktop";
            Size = new Size(1380, 860);
            MinimumSize = new Size(960, 620);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(15, 23, 42);

            BuildUi(appIcon);

            Load += async (s, e) =>
            {
                StartActivateListener();
                StartNodeBackend();
                await InitializeWebViewAndWaitAsync();
            };

            FormClosing += OnMainFormClosing;
        }

        private static Icon CreateAppIcon()
        {
            using (var bmp = new Bitmap(64, 64))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                using (var path = RoundedRect(new Rectangle(4, 4, 56, 56), 14))
                using (var br = new LinearGradientBrush(new Rectangle(0, 0, 64, 64), Color.FromArgb(249, 115, 22), Color.FromArgb(220, 38, 38), 45f))
                {
                    g.FillPath(br, path);
                }
                using (var f = new Font("Segoe UI", 22f, FontStyle.Bold, GraphicsUnit.Pixel))
                using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                {
                    g.DrawString("SP", f, Brushes.White, new RectangleF(0, 2, 64, 62), sf);
                }
                IntPtr hIcon = bmp.GetHicon();
                return Icon.FromHandle(hIcon);
            }
        }

        private static GraphicsPath RoundedRect(Rectangle bounds, int radius)
        {
            int d = radius * 2;
            var path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        private static bool CanBind(IPAddress addr, int port, bool dualMode)
        {
            TcpListener listener = null;
            try
            {
                listener = new TcpListener(addr, port);
                if (dualMode) listener.Server.DualMode = true;
                listener.Server.ExclusiveAddressUse = true;
                listener.Start();
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                try { if (listener != null) listener.Stop(); } catch { }
            }
        }

        private static bool IsPortFree(int port)
        {
            try
            {
                var listeners = IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners();
                foreach (var ep in listeners)
                {
                    if (ep.Port == port) return false;
                }
            }
            catch { }
            return CanBind(IPAddress.Any, port, false);
        }

        private static int PickAvailablePort(int preferred, int rangeStart, int rangeEnd)
        {
            if (IsPortFree(preferred)) return preferred;
            for (int p = rangeStart; p <= rangeEnd; p++)
            {
                if (IsPortFree(p)) return p;
            }
            return preferred;
        }

        private void BuildUi(Icon appIcon)
        {
            // Top compact toolbar
            _topBar = new Panel
            {
                Dock = DockStyle.Top,
                Height = 38,
                BackColor = Color.FromArgb(17, 24, 39),
                Padding = new Padding(10, 5, 10, 5)
            };

            var badge = new Label
            {
                Text = "SP",
                AutoSize = false,
                Size = new Size(28, 24),
                Location = new Point(10, 7),
                TextAlign = ContentAlignment.MiddleCenter,
                BackColor = Color.FromArgb(238, 77, 45),
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 9f, FontStyle.Bold)
            };
            _topBar.Controls.Add(badge);

            var titleLbl = new Label
            {
                Text = "Shopee Video Uploader",
                AutoSize = true,
                Location = new Point(46, 9),
                ForeColor = Color.FromArgb(241, 245, 249),
                Font = new Font("Segoe UI Semibold", 10f, FontStyle.Bold)
            };
            _topBar.Controls.Add(titleLbl);

            _lblStatus = new Label
            {
                Text = "● Đang khởi động :" + _port + "...",
                AutoSize = true,
                Location = new Point(215, 11),
                ForeColor = Color.FromArgb(250, 204, 21),
                Font = new Font("Segoe UI", 8.5f, FontStyle.Regular)
            };
            _topBar.Controls.Add(_lblStatus);

            _lblGateway = new Label
            {
                Text = "PhoneSign: đang kiểm tra...",
                AutoSize = true,
                Location = new Point(415, 11),
                ForeColor = Color.FromArgb(148, 163, 184),
                Font = new Font("Segoe UI", 8.5f, FontStyle.Regular)
            };
            _topBar.Controls.Add(_lblGateway);

            var rightFlow = new FlowLayoutPanel
            {
                Dock = DockStyle.Right,
                AutoSize = true,
                FlowDirection = FlowDirection.LeftToRight,
                WrapContents = false,
                BackColor = Color.Transparent,
                Padding = new Padding(0, 1, 0, 0)
            };

            rightFlow.Controls.Add(MakeBarButton("Tải lại", (s, e) => { try { if (_webView != null && _webView.CoreWebView2 != null) _webView.CoreWebView2.Reload(); } catch { } }));
            rightFlow.Controls.Add(MakeBarButton("Mở trình duyệt", (s, e) => { try { Process.Start(new ProcessStartInfo(_baseUrl) { UseShellExecute = true }); } catch { } }));
            rightFlow.Controls.Add(MakeBarButton("Log", (s, e) => { _logPanel.Visible = !_logPanel.Visible; }));
            rightFlow.Controls.Add(MakeBarButton("Restart", async (s, e) => { await RestartBackendAsync(); }));
            rightFlow.Controls.Add(MakeBarButton("Ẩn khay", (s, e) => HideToTray()));
            _topBar.Controls.Add(rightFlow);

            // Collapsible bottom log panel
            _logPanel = new Panel
            {
                Dock = DockStyle.Bottom,
                Height = 190,
                Visible = false,
                BackColor = Color.FromArgb(9, 13, 22),
                Padding = new Padding(6, 4, 6, 6)
            };
            var logHeader = new Label
            {
                Dock = DockStyle.Top,
                Height = 20,
                Text = "  Backend Console (node.exe · SQLite local · PhoneSign LAN Master)",
                ForeColor = Color.FromArgb(148, 163, 184),
                Font = new Font("Segoe UI", 8f)
            };
            _txtLog = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Color.FromArgb(9, 13, 22),
                ForeColor = Color.FromArgb(203, 213, 225),
                BorderStyle = BorderStyle.None,
                Font = new Font("Consolas", 9f)
            };
            _logPanel.Controls.Add(_txtLog);
            _logPanel.Controls.Add(logHeader);

            // WebView2 host + loading splash
            var mainHost = new Panel { Dock = DockStyle.Fill, BackColor = Color.FromArgb(15, 23, 42) };
            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(15, 23, 42)
            };
            _splashPanel = new Panel
            {
                Dock = DockStyle.Fill,
                BackColor = Color.FromArgb(15, 23, 42)
            };
            _lblSplash = new Label
            {
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter,
                ForeColor = Color.FromArgb(226, 232, 240),
                Font = new Font("Segoe UI", 13f, FontStyle.Regular),
                Text = "Shopee Video Uploader Desktop\n\nĐang khởi động server nội bộ & kết nối database.sqlite..."
            };
            _splashPanel.Controls.Add(_lblSplash);

            mainHost.Controls.Add(_webView);
            mainHost.Controls.Add(_splashPanel);
            _splashPanel.BringToFront();

            Controls.Add(mainHost);
            Controls.Add(_logPanel);
            Controls.Add(_topBar);

            // System tray icon & context menu
            var trayMenu = new ContextMenuStrip();
            trayMenu.Items.Add("Mở cửa sổ", null, (s, e) => RestoreFromTray());
            trayMenu.Items.Add("Mở trên trình duyệt", null, (s, e) => { try { Process.Start(new ProcessStartInfo(_baseUrl) { UseShellExecute = true }); } catch { } });
            trayMenu.Items.Add("Bật/Tắt Log", null, (s, e) => { RestoreFromTray(); _logPanel.Visible = !_logPanel.Visible; });
            trayMenu.Items.Add("Khởi động lại Server", null, async (s, e) => await RestartBackendAsync());
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("Thoát hẳn", null, (s, e) => ExitApplication());

            _trayIcon = new NotifyIcon
            {
                Icon = appIcon,
                Text = "Shopee Video Uploader (:" + _port + ")",
                Visible = true,
                ContextMenuStrip = trayMenu
            };
            _trayIcon.DoubleClick += (s, e) => RestoreFromTray();

            _healthTimer = new System.Windows.Forms.Timer { Interval = 10000 };
            _healthTimer.Tick += async (s, e) => await RefreshGatewayStatusAsync();
            _healthTimer.Start();
        }

        private static Button MakeBarButton(string text, EventHandler onClick)
        {
            var btn = new Button
            {
                Text = text,
                AutoSize = true,
                Height = 26,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(30, 41, 59),
                ForeColor = Color.FromArgb(226, 232, 240),
                Font = new Font("Segoe UI", 8.5f),
                Margin = new Padding(4, 0, 0, 0),
                Padding = new Padding(6, 0, 6, 0),
                Cursor = Cursors.Hand
            };
            btn.FlatAppearance.BorderColor = Color.FromArgb(51, 65, 85);
            btn.FlatAppearance.BorderSize = 1;
            btn.FlatAppearance.MouseOverBackColor = Color.FromArgb(51, 65, 85);
            btn.Click += onClick;
            return btn;
        }

        private void AppendLog(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            string stamped = "[" + DateTime.Now.ToString("HH:mm:ss") + "] " + line;
            string snapshot;
            lock (_logLock)
            {
                _logLines.Enqueue(stamped);
                while (_logLines.Count > 450) _logLines.Dequeue();
                snapshot = string.Join(Environment.NewLine, _logLines);
                try { File.AppendAllText(_bootLogPath, stamped + Environment.NewLine, Encoding.UTF8); } catch { }
            }
            if (!IsHandleCreated || IsDisposed) return;
            try
            {
                BeginInvoke((Action)(() =>
                {
                    if (_txtLog == null || _txtLog.IsDisposed) return;
                    _txtLog.Text = snapshot;
                    _txtLog.SelectionStart = _txtLog.TextLength;
                    _txtLog.ScrollToCaret();
                }));
            }
            catch { }
        }

        private void StartNodeBackend()
        {
            StopNodeBackend();

            string startJs = Path.Combine(_appDir, "src", "start.js");
            if (!File.Exists(startJs))
            {
                AppendLog("[ERROR] Không tìm thấy " + startJs);
                SetStatus("● Thiếu app\\src\\start.js", Color.FromArgb(248, 113, 113));
                return;
            }

            var psi = new ProcessStartInfo
            {
                FileName = _nodeExe,
                Arguments = "src\\start.js",
                WorkingDirectory = _appDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            psi.EnvironmentVariables["PORT"] = _port.ToString();
            psi.EnvironmentVariables["OPEN_BROWSER"] = "false";
            psi.EnvironmentVariables["DISABLE_PHONE_GATEWAY"] = "1";
            psi.EnvironmentVariables["DISABLE_LOCAL_USB_ADB"] = "1";
            psi.EnvironmentVariables["DESKTOP_APP"] = "1";

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            proc.OutputDataReceived += (s, e) => { if (e.Data != null) AppendLog(e.Data); };
            proc.ErrorDataReceived += (s, e) => { if (e.Data != null) AppendLog("[ERR] " + e.Data); };
            proc.Exited += (s, e) =>
            {
                if (_isExiting || _isRestarting) return;
                AppendLog("[WARN] Backend thoát bất ngờ (code=" + proc.ExitCode + "), tự khởi động lại sau 2 giây...");
                SetStatus("● Đang khởi động lại...", Color.FromArgb(250, 204, 21));
                Task.Delay(2000).ContinueWith(_ =>
                {
                    if (!_isExiting && !_isRestarting)
                    {
                        try { BeginInvoke((Action)StartNodeBackend); } catch { }
                    }
                });
            };

            proc.Start();
            try { proc.PriorityClass = ProcessPriorityClass.High; } catch { }
            _job.AddProcess(proc);
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
            _nodeProc = proc;
            AppendLog("[DESKTOP] Khởi chạy node.exe PID=" + proc.Id + " tại " + _baseUrl);
        }

        private void StopNodeBackend()
        {
            var p = _nodeProc;
            _nodeProc = null;
            if (p == null) return;
            try
            {
                if (!p.HasExited)
                {
                    p.Kill();
                    p.WaitForExit(3000);
                }
            }
            catch { }
            try { p.Dispose(); } catch { }
        }

        private async Task RestartBackendAsync()
        {
            _isRestarting = true;
            SetStatus("● Đang khởi động lại...", Color.FromArgb(250, 204, 21));
            StopNodeBackend();
            await Task.Delay(500);
            _isRestarting = false;
            StartNodeBackend();
            bool ok = await WaitForServerReadyAsync(20000);
            if (ok && _webView != null && _webView.CoreWebView2 != null)
            {
                _webView.CoreWebView2.Navigate(_baseUrl);
            }
        }

        private async Task InitializeWebViewAndWaitAsync()
        {
            try
            {
                Directory.CreateDirectory(_webViewDataDir);
                var env = await CoreWebView2Environment.CreateAsync(null, _webViewDataDir);
                await _webView.EnsureCoreWebView2Async(env);
                _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                _webView.CoreWebView2.Settings.AreDevToolsEnabled = true;

                // Keep popups inside same window or external browser cleanly
                _webView.CoreWebView2.NewWindowRequested += (s, args) =>
                {
                    if (!string.IsNullOrEmpty(args.Uri) && args.Uri.StartsWith(_baseUrl, StringComparison.OrdinalIgnoreCase))
                    {
                        args.Handled = true;
                        _webView.CoreWebView2.Navigate(args.Uri);
                    }
                };
            }
            catch (Exception ex)
            {
                AppendLog("[ERR] WebView2 init failed: " + ex.Message);
                _lblSplash.Text = "Lỗi khởi tạo Edge WebView2:\n" + ex.Message + "\n\nBạn vẫn có thể bấm nút 'Mở trình duyệt' ở góc phải.";
                return;
            }

            bool ready = await WaitForServerReadyAsync(30000);
            if (ready)
            {
                _webView.CoreWebView2.Navigate(_baseUrl);
                _splashPanel.Visible = false;
                SetStatus("● Sẵn sàng · :" + _port, Color.FromArgb(74, 222, 128));
                await RefreshGatewayStatusAsync();
            }
            else
            {
                SetStatus("● Không kết nối được :" + _port, Color.FromArgb(248, 113, 113));
                _lblSplash.Text = "Server khởi động quá lâu (30s).\nBấm nút 'Log' ở góc phải để xem chi tiết.";
                _logPanel.Visible = true;
            }
        }

        private async Task<bool> WaitForServerReadyAsync(int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs && !_isExiting)
            {
                try
                {
                    using (var resp = await _http.GetAsync(_baseUrl))
                    {
                        if ((int)resp.StatusCode >= 200 && (int)resp.StatusCode < 500)
                        {
                            return true;
                        }
                    }
                }
                catch { }
                await Task.Delay(350);
            }
            return false;
        }

        private async Task RefreshGatewayStatusAsync()
        {
            if (_isExiting || IsDisposed) return;
            try
            {
                string raw = await _http.GetStringAsync("https://sign.aptm.io.vn/api/routing_stats");
                var dict = _json.DeserializeObject(raw) as Dictionary<string, object>;
                if (dict != null && dict.ContainsKey("activeUrls"))
                {
                    var urls = dict["activeUrls"] as object[];
                    int active = urls != null ? urls.Length : 0;
                    int qLen = dict.ContainsKey("waitQueueLength") ? Convert.ToInt32(dict["waitQueueLength"]) : 0;
                    SetGatewayText("PhoneSign Master: " + active + "/9 máy · Q:" + qLen,
                        active > 0 ? Color.FromArgb(56, 189, 248) : Color.FromArgb(248, 113, 113));
                }
            }
            catch
            {
                SetGatewayText("PhoneSign Master: offline", Color.FromArgb(248, 113, 113));
            }
        }

        private void SetStatus(string text, Color color)
        {
            if (!IsHandleCreated || IsDisposed) return;
            try
            {
                BeginInvoke((Action)(() =>
                {
                    _lblStatus.Text = text;
                    _lblStatus.ForeColor = color;
                }));
            }
            catch { }
        }

        private void SetGatewayText(string text, Color color)
        {
            if (!IsHandleCreated || IsDisposed) return;
            try
            {
                BeginInvoke((Action)(() =>
                {
                    _lblGateway.Text = text;
                    _lblGateway.ForeColor = color;
                }));
            }
            catch { }
        }

        private void HideToTray()
        {
            Hide();
            try
            {
                _trayIcon.ShowBalloonTip(1500, "Shopee Video Uploader", "Đang chạy nền dưới khay hệ thống (:" + _port + "). Nhấp đúp icon để mở lại.", ToolTipIcon.Info);
            }
            catch { }
        }

        private void StartActivateListener()
        {
            try
            {
                bool created;
                _activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ActivateEventName, out created);
                _activateThread = new Thread(() =>
                {
                    while (!_isExiting)
                    {
                        try
                        {
                            if (!_activateEvent.WaitOne(1000)) continue;
                            if (_isExiting || IsDisposed) break;
                            if (IsHandleCreated)
                            {
                                BeginInvoke((Action)RestoreFromTray);
                            }
                        }
                        catch { break; }
                    }
                })
                {
                    IsBackground = true,
                    Name = "SingleInstanceActivateListener"
                };
                _activateThread.Start();
            }
            catch { }
        }

        private void EnsureVisibleOnScreen()
        {
            try
            {
                Rectangle bounds = Bounds;
                bool visibleOnAny = false;
                foreach (var scr in Screen.AllScreens)
                {
                    Rectangle inter = Rectangle.Intersect(scr.WorkingArea, bounds);
                    if (inter.Width >= 120 && inter.Height >= 80)
                    {
                        visibleOnAny = true;
                        break;
                    }
                }
                if (!visibleOnAny)
                {
                    Rectangle wa = Screen.PrimaryScreen.WorkingArea;
                    int w = Math.Min(Width, wa.Width);
                    int h = Math.Min(Height, wa.Height);
                    Bounds = new Rectangle(wa.Left + (wa.Width - w) / 2, wa.Top + (wa.Height - h) / 2, w, h);
                }
            }
            catch { }
        }

        private void RestoreFromTray()
        {
            ShowInTaskbar = true;
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized)
            {
                WindowState = FormWindowState.Normal;
                try { ShowWindow(Handle, SW_RESTORE); } catch { }
            }
            EnsureVisibleOnScreen();
            try
            {
                TopMost = true;
                TopMost = false;
                SetForegroundWindow(Handle);
            }
            catch { }
            Activate();
            BringToFront();
        }

        private void OnMainFormClosing(object sender, FormClosingEventArgs e)
        {
            if (!_isExiting && e.CloseReason == CloseReason.UserClosing)
            {
                var r = MessageBox.Show(
                    "Bấm YES để ẩn xuống khay hệ thống (giữ các luồng đăng video chạy nền).\nBấm NO để thoát hẳn ứng dụng.",
                    "Shopee Video Uploader Desktop",
                    MessageBoxButtons.YesNoCancel,
                    MessageBoxIcon.Question);
                if (r == DialogResult.Cancel)
                {
                    e.Cancel = true;
                    return;
                }
                if (r == DialogResult.Yes)
                {
                    e.Cancel = true;
                    HideToTray();
                    return;
                }
            }
            _isExiting = true;
            CleanupAndShutdown();
        }

        private void ExitApplication()
        {
            _isExiting = true;
            CleanupAndShutdown();
            Application.Exit();
        }

        private void CleanupAndShutdown()
        {
            try { if (_activateEvent != null) { _activateEvent.Set(); _activateEvent.Dispose(); _activateEvent = null; } } catch { }
            try { if (_healthTimer != null) _healthTimer.Stop(); } catch { }
            try { if (_trayIcon != null) { _trayIcon.Visible = false; _trayIcon.Dispose(); } } catch { }
            StopNodeBackend();
            try { _job.Dispose(); } catch { }
            try { _http.Dispose(); } catch { }
        }
    }

    internal static class Program
    {
        public const string MutexName = "Local\\ShopeeVideoUploaderDesktop_V133";
        public const string ActivateEventName = "Local\\ShopeeVideoUploaderDesktop_V133_Activate";

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        private static extern bool AllowSetForegroundWindow(int dwProcessId);

        private const int ASFW_ANY = -1;

        [STAThread]
        private static void Main()
        {
            try { SetProcessDPIAware(); } catch { }
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288;

            bool createdNew;
            using (var mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    try { AllowSetForegroundWindow(ASFW_ANY); } catch { }
                    try
                    {
                        EventWaitHandle ev;
                        if (EventWaitHandle.TryOpenExisting(ActivateEventName, out ev))
                        {
                            using (ev) { ev.Set(); }
                            return;
                        }
                    }
                    catch { }
                    MessageBox.Show("Shopee Video Uploader Desktop đang chạy sẵn (kiểm tra cửa sổ hoặc khay hệ thống góc phải).", "Đã mở sẵn", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                Application.Run(new MainForm(baseDir));
            }
        }
    }
}
