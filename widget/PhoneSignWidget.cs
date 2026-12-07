using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace PhoneSignWidget
{
    public class WidgetConfig
    {
        public string gatewayUrl = "https://sign.aptm.io.vn";
        public string gatewayFallbackUrl = "http://127.0.0.1:18080";
        public string adbApiUrl = "http://127.0.0.1:6868";
        public string adbApiFallbackUrl = "";
        public string adbExePath = @"E:\Tool-Upload-Local-VideoShopee-MLS-V13.3 - SPsign\bin\phonesign-adb\psign_adbd.exe";
        public int adbPort = 54888;
        public string secretKey = "ThinAPTM";
        public int refreshMs = 2000;
        public Dictionary<string, string> pcNames = new Dictionary<string, string>
        {
            { "Xeon-CT2A", "CT2a" },
            { "XEON-CT2A", "CT2a" },
            { "local", "CT2a" },
            { "100.79.170.67", "CT2a" },
            { "127.0.0.1", "CT2a" },
            { "100.98.18.80", "Khoa01" },
            { "100.115.64.74", "Thin02" },
            { "100.70.107.86", "Khoa02" },
            { "100.75.45.107", "PC5" },
            { "100.65.86.55", "PC6" },
            { "100.126.108.19", "PC7" }
        };
    }

    public class WidgetState
    {
        public double left = -1;
        public double top = -1;
        public bool topmost = true;
        public bool collapsed = false;
        public double opacity = 0.94;
    }

    public class PhoneRowData
    {
        public string Serial = "";
        public string Model = "";
        public string Url = "";
        public int Port = 0;
        public string Group = "";
        public bool Selected = true;
        public bool SdkReady = true;
        public bool Busy = false;
        public long Prechecks = 0;
        public long Posts = 0;
        public long OkPosts = 0;
        public double PostsPerMin = 0;
        public int StickyCount = 0;
        public int GroupQueue = 0;
        public int LastAgoSec = -1;
        public int BatteryLevel = -1;
        public double TempC = -1;
        public bool ComplianceOk = true;
        public bool ComplianceChecked = false;
        public string ComplianceError = "";
        public string ShopeeVersion = "";
        public string StallReason = "";
        public string LastProbeError = "";
        public string StatusText = "";
    }

    public class ClientRowData
    {
        public string Ip = "";
        public string Label = "";
        public int Queued = 0;
        public long Served = 0;
    }

    public class SnapshotData
    {
        public bool GatewayOnline = false;
        public string ErrorText = "";
        public int TotalPhones = 0;
        public int ReadyPhones = 0;
        public int StalledPhones = 0;
        public int NonCompliantPhones = 0;
        public int QueueLength = 0;
        public long DroppedTimeout = 0;
        public long FastFail418 = 0;
        public double TotalPostsPerMin = 0;
        public long TotalOk = 0;
        public long TotalPosts = 0;
        public List<PhoneRowData> Phones = new List<PhoneRowData>();
        public List<ClientRowData> Clients = new List<ClientRowData>();
        public DateTime UpdatedAt = DateTime.Now;
    }

    public class MainWindow : Window
    {
        private readonly WidgetConfig _cfg;
        private readonly WidgetState _state;
        private readonly string _statePath;
        private readonly HttpClient _http;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };

        private readonly Dictionary<string, Queue<Tuple<DateTime, long>>> _postHistory = new Dictionary<string, Queue<Tuple<DateTime, long>>>();
        private readonly Dictionary<string, Tuple<int, double>> _batteryCache = new Dictionary<string, Tuple<int, double>>();
        private readonly Dictionary<string, Dictionary<string, object>> _adbDevCache = new Dictionary<string, Dictionary<string, object>>();
        private DateTime _lastAdbApiFetch = DateTime.MinValue;
        private DateTime _lastBatteryFetch = DateTime.MinValue;
        private bool _pollInFlight = false;
        private bool _hasLocalAdb = false;
        private readonly HashSet<string> _restartingSerials = new HashSet<string>();

        private Border _rootBorder;
        private StackPanel _mainStack;
        private StackPanel _bodyPanel;
        private StackPanel _phonesContainer;
        private WrapPanel _clientsContainer;
        private TextBlock _hdrStatusDot;
        private TextBlock _hdrCountText;
        private TextBlock _hdrSpeedText;
        private TextBlock _hdrQueueText;
        private TextBlock _hdrDropText;
        private TextBlock _hdrAlertText;
        private TextBlock _footerTimeText;
        private Button _btnPin;
        private Button _btnOpacity;
        private Button _btnCollapse;
        private Button _btnStartup;
        private DispatcherTimer _timer;

        private static readonly Brush BrBg = new SolidColorBrush(Color.FromArgb(242, 15, 23, 42));
        private static readonly Brush BrCard = new SolidColorBrush(Color.FromArgb(215, 30, 41, 59));
        private static readonly Brush BrCardStall = new SolidColorBrush(Color.FromArgb(220, 69, 18, 28));
        private static readonly Brush BrCardBlocked = new SolidColorBrush(Color.FromArgb(230, 92, 24, 16));
        private static readonly Brush BrBorder = new SolidColorBrush(Color.FromArgb(140, 71, 85, 105));
        private static readonly Brush BrText = new SolidColorBrush(Color.FromRgb(241, 245, 249));
        private static readonly Brush BrMuted = new SolidColorBrush(Color.FromRgb(148, 163, 184));
        private static readonly Brush BrGreen = new SolidColorBrush(Color.FromRgb(52, 211, 153));
        private static readonly Brush BrCyan = new SolidColorBrush(Color.FromRgb(56, 189, 248));
        private static readonly Brush BrAmber = new SolidColorBrush(Color.FromRgb(251, 191, 36));
        private static readonly Brush BrOrange = new SolidColorBrush(Color.FromRgb(251, 146, 60));
        private static readonly Brush BrRed = new SolidColorBrush(Color.FromRgb(248, 113, 113));
        private static readonly Brush BrBtnHover = new SolidColorBrush(Color.FromArgb(90, 148, 163, 184));
        private static readonly FontFamily FontMono = new FontFamily("Consolas");
        private static readonly FontFamily FontUi = new FontFamily("Segoe UI");

        public MainWindow()
        {
            try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)12288; }
            catch { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; }
            ServicePointManager.DefaultConnectionLimit = 16;
            _cfg = LoadConfig();
            _statePath = System.IO.Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "PhoneSignWidget",
                "state.json"
            );
            _state = LoadState();
            _hasLocalAdb = File.Exists(_cfg.adbExePath);

            _http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(3500) };

            Title = "PhoneSign Live Widget";
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            SizeToContent = SizeToContent.Height;
            Width = 665;
            ShowInTaskbar = true;
            Topmost = _state.topmost;
            Opacity = _state.opacity;

            if (_state.left >= 0 && _state.top >= 0 &&
                _state.left < SystemParameters.VirtualScreenWidth - 80 &&
                _state.top < SystemParameters.VirtualScreenHeight - 50)
            {
                WindowStartupLocation = WindowStartupLocation.Manual;
                Left = _state.left;
                Top = _state.top;
            }
            else
            {
                WindowStartupLocation = WindowStartupLocation.Manual;
                Left = Math.Max(20, SystemParameters.WorkArea.Right - Width - 20);
                Top = Math.Max(20, SystemParameters.WorkArea.Top + 20);
            }

            BuildUI();
            ApplyCollapseState();

            LocationChanged += (s, e) => SaveState();
            Closing += (s, e) =>
            {
                if (_timer != null) _timer.Stop();
                SaveState();
            };

            _timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(Math.Max(1000, _cfg.refreshMs)) };
            _timer.Tick += async (s, e) => await PollOnceAsync();
            Loaded += async (s, e) =>
            {
                await PollOnceAsync();
                _timer.Start();
            };
        }

        private WidgetConfig LoadConfig()
        {
            try
            {
                string exeDir = AppDomain.CurrentDomain.BaseDirectory;
                string cfgPath = System.IO.Path.Combine(exeDir, "widget_config.json");
                if (File.Exists(cfgPath))
                {
                    var loaded = _json.Deserialize<WidgetConfig>(File.ReadAllText(cfgPath, Encoding.UTF8));
                    if (loaded != null) return loaded;
                }
            }
            catch { }
            return new WidgetConfig();
        }

        private WidgetState LoadState()
        {
            try
            {
                if (File.Exists(_statePath))
                {
                    var s = _json.Deserialize<WidgetState>(File.ReadAllText(_statePath, Encoding.UTF8));
                    if (s != null)
                    {
                        if (s.opacity < 0.45 || s.opacity > 1.0) s.opacity = 0.94;
                        return s;
                    }
                }
            }
            catch { }
            return new WidgetState();
        }

        private void SaveState()
        {
            try
            {
                _state.left = Left;
                _state.top = Top;
                _state.topmost = Topmost;
                _state.opacity = Opacity;
                string dir = System.IO.Path.GetDirectoryName(_statePath);
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(_statePath, _json.Serialize(_state), Encoding.UTF8);
            }
            catch { }
        }

        private string GetStartupShortcutPath()
        {
            return System.IO.Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.Startup),
                "PhoneSign Live Widget.lnk"
            );
        }

        private bool IsAutoStartEnabled()
        {
            return File.Exists(GetStartupShortcutPath());
        }

        private void ToggleAutoStart()
        {
            string lnk = GetStartupShortcutPath();
            try
            {
                if (File.Exists(lnk))
                {
                    File.Delete(lnk);
                }
                else
                {
                    string exe = Process.GetCurrentProcess().MainModule.FileName;
                    string workDir = System.IO.Path.GetDirectoryName(exe);
                    string ps = "$s=(New-Object -COM WScript.Shell).CreateShortcut('" + lnk.Replace("'", "''") +
                                "');$s.TargetPath='" + exe.Replace("'", "''") +
                                "';$s.WorkingDirectory='" + workDir.Replace("'", "''") +
                                "';$s.Save()";
                    var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -WindowStyle Hidden -Command \"" + ps + "\"")
                    {
                        CreateNoWindow = true,
                        UseShellExecute = false
                    };
                    using (var proc = Process.Start(psi)) { proc.WaitForExit(4000); }
                }
            }
            catch { }
            UpdateControlButtons();
        }

        private Button MakeHeaderButton(string text, string tooltip, Action onClick)
        {
            var btn = new Button
            {
                Content = text,
                ToolTip = tooltip,
                FontFamily = FontUi,
                FontSize = 11.5,
                Foreground = BrMuted,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(6, 2, 6, 2),
                Cursor = Cursors.Hand,
                Focusable = false
            };
            btn.MouseEnter += (s, e) => btn.Background = BrBtnHover;
            btn.MouseLeave += (s, e) => btn.Background = Brushes.Transparent;
            btn.Click += (s, e) => onClick();
            return btn;
        }

        private void BuildUI()
        {
            _rootBorder = new Border
            {
                Background = BrBg,
                BorderBrush = BrBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Margin = new Thickness(8),
                Padding = new Thickness(12, 9, 12, 10),
                Effect = new DropShadowEffect
                {
                    BlurRadius = 16,
                    ShadowDepth = 3,
                    Opacity = 0.55,
                    Color = Colors.Black
                }
            };

            _mainStack = new StackPanel();
            _rootBorder.Child = _mainStack;

            // Header bar (draggable, double-click to collapse)
            var hdrGrid = new Grid { Margin = new Thickness(0, 0, 0, 2), Background = Brushes.Transparent };
            hdrGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            hdrGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            hdrGrid.MouseLeftButtonDown += (s, e) =>
            {
                if (e.ClickCount == 2)
                {
                    _state.collapsed = !_state.collapsed;
                    ApplyCollapseState();
                    SaveState();
                }
                else if (e.ButtonState == MouseButtonState.Pressed)
                {
                    DragMove();
                }
            };

            var hdrLeft = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            _hdrStatusDot = new TextBlock
            {
                Text = "●",
                FontSize = 12,
                Foreground = BrAmber,
                Margin = new Thickness(0, 0, 6, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            var hdrTitle = new TextBlock
            {
                Text = "PHONESIGN",
                FontFamily = FontUi,
                FontWeight = FontWeights.Bold,
                FontSize = 12.5,
                Foreground = BrText,
                VerticalAlignment = VerticalAlignment.Center
            };
            _hdrCountText = new TextBlock
            {
                Text = "--/--",
                FontFamily = FontMono,
                FontWeight = FontWeights.Bold,
                FontSize = 12,
                Foreground = BrGreen,
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            _hdrSpeedText = new TextBlock
            {
                Text = "0/p",
                FontFamily = FontMono,
                FontSize = 11.5,
                Foreground = BrCyan,
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            _hdrQueueText = new TextBlock
            {
                Text = "Q:0",
                FontFamily = FontMono,
                FontWeight = FontWeights.SemiBold,
                FontSize = 11.5,
                Foreground = BrMuted,
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            _hdrDropText = new TextBlock
            {
                Text = "",
                FontFamily = FontMono,
                FontSize = 11,
                Foreground = BrRed,
                Margin = new Thickness(7, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            _hdrAlertText = new TextBlock
            {
                Text = "",
                FontFamily = FontUi,
                FontWeight = FontWeights.Bold,
                FontSize = 11,
                Foreground = BrRed,
                Margin = new Thickness(7, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            };

            hdrLeft.Children.Add(_hdrStatusDot);
            hdrLeft.Children.Add(hdrTitle);
            hdrLeft.Children.Add(_hdrCountText);
            hdrLeft.Children.Add(_hdrSpeedText);
            hdrLeft.Children.Add(_hdrQueueText);
            hdrLeft.Children.Add(_hdrDropText);
            hdrLeft.Children.Add(_hdrAlertText);
            Grid.SetColumn(hdrLeft, 0);
            hdrGrid.Children.Add(hdrLeft);

            var hdrRight = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            _btnStartup = MakeHeaderButton("⚡", "Tự mở cùng Windows (bấm để bật/tắt)", ToggleAutoStart);
            _btnOpacity = MakeHeaderButton("◐", "Đổi độ trong suốt (94% / 82% / 68%)", () =>
            {
                if (Opacity > 0.90) Opacity = 0.82;
                else if (Opacity > 0.75) Opacity = 0.68;
                else Opacity = 0.94;
                SaveState();
            });
            _btnPin = MakeHeaderButton("📌", "Ghim luôn nổi trên cùng (Always on top)", () =>
            {
                Topmost = !Topmost;
                UpdateControlButtons();
                SaveState();
            });
            _btnCollapse = MakeHeaderButton("−", "Thu gọn / Mở rộng (hoặc nhấp đúp tiêu đề)", () =>
            {
                _state.collapsed = !_state.collapsed;
                ApplyCollapseState();
                SaveState();
            });
            var btnClose = MakeHeaderButton("✕", "Đóng Widget", () => Close());
            btnClose.Foreground = BrRed;

            hdrRight.Children.Add(_btnStartup);
            hdrRight.Children.Add(_btnOpacity);
            hdrRight.Children.Add(_btnPin);
            hdrRight.Children.Add(_btnCollapse);
            hdrRight.Children.Add(btnClose);
            Grid.SetColumn(hdrRight, 1);
            hdrGrid.Children.Add(hdrRight);

            _mainStack.Children.Add(hdrGrid);

            // Body panel (hidden when collapsed)
            _bodyPanel = new StackPanel { Margin = new Thickness(0, 6, 0, 0) };

            // Column headers
            var colHdr = new Grid { Margin = new Thickness(6, 0, 6, 4) };
            colHdr.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(165) });
            colHdr.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(86) });
            colHdr.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(56) });
            colHdr.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(66) });
            colHdr.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(52) });
            colHdr.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(66) });
            colHdr.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            AddColHeader(colHdr, 0, "MÁY / CỔNG");
            AddColHeader(colHdr, 1, "KÝ OK / TỔNG");
            AddColHeader(colHdr, 2, "TỐC ĐỘ");
            AddColHeader(colHdr, 3, "HÀNG ĐỢI");
            AddColHeader(colHdr, 4, "GẦN NHẤT");
            AddColHeader(colHdr, 5, "KÍCH HOẠT");
            AddColHeader(colHdr, 6, "PIN / T°");
            _bodyPanel.Children.Add(colHdr);

            _phonesContainer = new StackPanel();
            var phonesScroll = new ScrollViewer
            {
                Content = _phonesContainer,
                MaxHeight = 620,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled
            };
            _bodyPanel.Children.Add(phonesScroll);

            // Separator
            _bodyPanel.Children.Add(new Border
            {
                Height = 1,
                Background = new SolidColorBrush(Color.FromArgb(75, 148, 163, 184)),
                Margin = new Thickness(0, 7, 0, 6)
            });

            // PC clients breakdown
            _clientsContainer = new WrapPanel { Orientation = Orientation.Horizontal };
            _bodyPanel.Children.Add(_clientsContainer);

            // Footer
            var footerGrid = new Grid { Margin = new Thickness(0, 6, 0, 0) };
            footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var footHint = new TextBlock
            {
                Text = "Kéo để di chuyển • Nhấp đúp tiêu đề thu gọn" + (_hasLocalAdb ? " • Bấm 🔄 để đá app máy treo" : ""),
                FontFamily = FontUi,
                FontSize = 10,
                Foreground = new SolidColorBrush(Color.FromRgb(100, 116, 139))
            };
            _footerTimeText = new TextBlock
            {
                Text = "--:--:--",
                FontFamily = FontMono,
                FontSize = 10,
                Foreground = new SolidColorBrush(Color.FromRgb(100, 116, 139))
            };
            Grid.SetColumn(footHint, 0);
            Grid.SetColumn(_footerTimeText, 1);
            footerGrid.Children.Add(footHint);
            footerGrid.Children.Add(_footerTimeText);
            _bodyPanel.Children.Add(footerGrid);

            _mainStack.Children.Add(_bodyPanel);

            // Allow dragging from root border background too
            _rootBorder.MouseLeftButtonDown += (s, e) =>
            {
                if (e.ButtonState == MouseButtonState.Pressed)
                {
                    try { DragMove(); } catch { }
                }
            };

            Content = _rootBorder;
            UpdateControlButtons();
        }

        private void AddColHeader(Grid g, int col, string text)
        {
            var tb = new TextBlock
            {
                Text = text,
                FontFamily = FontUi,
                FontSize = 9.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Color.FromRgb(100, 116, 139))
            };
            Grid.SetColumn(tb, col);
            g.Children.Add(tb);
        }

        private void UpdateControlButtons()
        {
            if (_btnPin != null)
            {
                _btnPin.Foreground = Topmost ? BrCyan : BrMuted;
                _btnPin.ToolTip = Topmost ? "Đang ghim trên cùng (bấm để bỏ ghim)" : "Không ghim (bấm để ghim trên cùng)";
            }
            if (_btnStartup != null)
            {
                bool auto = IsAutoStartEnabled();
                _btnStartup.Foreground = auto ? BrAmber : BrMuted;
                _btnStartup.ToolTip = auto ? "Đang BẬT tự mở cùng Windows (bấm để tắt)" : "Đang TẮT tự mở cùng Windows (bấm để bật)";
            }
            if (_btnCollapse != null)
            {
                _btnCollapse.Content = _state.collapsed ? "+" : "−";
            }
        }

        private void ApplyCollapseState()
        {
            if (_bodyPanel != null)
            {
                _bodyPanel.Visibility = _state.collapsed ? Visibility.Collapsed : Visibility.Visible;
            }
            UpdateControlButtons();
        }

        private static long ToLong(object o)
        {
            if (o == null) return 0;
            long v;
            return long.TryParse(Convert.ToString(o, CultureInfo.InvariantCulture), out v) ? v : 0;
        }

        private static int ToInt(object o)
        {
            if (o == null) return 0;
            int v;
            return int.TryParse(Convert.ToString(o, CultureInfo.InvariantCulture), out v) ? v : 0;
        }

        private static bool ToBool(object o)
        {
            if (o == null) return false;
            if (o is bool) return (bool)o;
            bool b;
            return bool.TryParse(Convert.ToString(o, CultureInfo.InvariantCulture), out b) && b;
        }

        private static string ToStr(object o)
        {
            return o == null ? "" : Convert.ToString(o, CultureInfo.InvariantCulture);
        }

        private static IEnumerable<object> AsList(object o)
        {
            if (o == null || o is string) yield break;
            var en = o as System.Collections.IEnumerable;
            if (en == null) yield break;
            foreach (var item in en) yield return item;
        }

        private async Task PollOnceAsync()
        {
            if (_pollInFlight) return;
            _pollInFlight = true;
            try
            {
                var snap = await Task.Run(() => FetchSnapshotAsync());
                RenderSnapshot(snap);
            }
            catch { }
            finally
            {
                _pollInFlight = false;
            }
        }

        private async Task<SnapshotData> FetchSnapshotAsync()
        {
            var snap = new SnapshotData { UpdatedAt = DateTime.Now };
            string[] gwCandidates = new[] { _cfg.gatewayUrl, _cfg.gatewayFallbackUrl }
                .Where(u => !string.IsNullOrWhiteSpace(u))
                .Distinct()
                .ToArray();
            Dictionary<string, object> gwData = null;
            Exception lastGwEx = null;

            foreach (string baseGw in gwCandidates)
            {
                try
                {
                    string raw = await _http.GetStringAsync(baseGw.TrimEnd('/') + "/api/routing_stats");
                    gwData = _json.Deserialize<Dictionary<string, object>>(raw);
                    if (gwData != null)
                    {
                        snap.GatewayOnline = true;
                        break;
                    }
                }
                catch (Exception ex)
                {
                    lastGwEx = ex;
                }
            }

            if (!snap.GatewayOnline || gwData == null)
            {
                snap.GatewayOnline = false;
                snap.ErrorText = "Mất kết nối Gateway (" + (lastGwEx != null ? lastGwEx.Message : "no data") + ")";
                return snap;
            }

            // Refresh ADB devices metadata every 6 seconds
            if ((DateTime.Now - _lastAdbApiFetch).TotalSeconds >= 6)
            {
                _lastAdbApiFetch = DateTime.Now;
                await RefreshAdbDevicesCacheAsync();
            }

            var activeUrls = new HashSet<string>();
            if (gwData.ContainsKey("activeUrls"))
            {
                foreach (var u in AsList(gwData["activeUrls"])) activeUrls.Add(ToStr(u));
            }
            var busyUrls = new HashSet<string>();
            if (gwData.ContainsKey("busyUrls"))
            {
                foreach (var u in AsList(gwData["busyUrls"])) busyUrls.Add(ToStr(u));
            }

            snap.QueueLength = gwData.ContainsKey("waitQueueLength") ? ToInt(gwData["waitQueueLength"]) : 0;
            snap.DroppedTimeout = gwData.ContainsKey("droppedTimeoutCount") ? ToLong(gwData["droppedTimeoutCount"]) : 0;
            snap.FastFail418 = gwData.ContainsKey("fastFailed418Count") ? ToLong(gwData["fastFailed418Count"]) : 0;

            var queueByGroup = new Dictionary<string, int>();
            if (gwData.ContainsKey("waitQueueByGroup") && gwData["waitQueueByGroup"] is Dictionary<string, object>)
            {
                foreach (var kv in (Dictionary<string, object>)gwData["waitQueueByGroup"])
                    queueByGroup[kv.Key] = ToInt(kv.Value);
            }

            var stickyBySerial = new Dictionary<string, int>();
            if (gwData.ContainsKey("stickyUsersBySerial") && gwData["stickyUsersBySerial"] is Dictionary<string, object>)
            {
                foreach (var kv in (Dictionary<string, object>)gwData["stickyUsersBySerial"])
                    stickyBySerial[kv.Key] = ToInt(kv.Value);
            }

            // Build phones list from ports + ADB cache
            var phoneMap = new Dictionary<string, PhoneRowData>();
            DateTime nowUtc = DateTime.UtcNow;

            if (gwData.ContainsKey("ports"))
            {
                foreach (var item in AsList(gwData["ports"]))
                {
                    var d = item as Dictionary<string, object>;
                    if (d == null) continue;
                    string serial = ToStr(d.ContainsKey("serial") ? d["serial"] : "");
                    string url = ToStr(d.ContainsKey("url") ? d["url"] : "");
                    // Bỏ qua các cổng lịch sử cũ không còn nằm trong activeUrls (khi ADB đổi port forward,
                    // tránh cổng cũ ghi đè cổng đang sống hoặc hiện dòng "unknown" báo treo giả & hỏng tốc độ).
                    if (activeUrls.Count > 0 && !string.IsNullOrEmpty(url) && !activeUrls.Contains(url))
                        continue;

                    bool hasRealSerial = !string.IsNullOrEmpty(serial) && !string.Equals(serial, "unknown", StringComparison.OrdinalIgnoreCase);
                    if (!hasRealSerial) continue;
                    string key = serial;

                    int portNum = 0;
                    var pm = Regex.Match(url, @":(\d+)$");
                    if (pm.Success) int.TryParse(pm.Groups[1].Value, out portNum);

                    string grp = ToStr(d.ContainsKey("group") ? d["group"] : "");
                    long posts = d.ContainsKey("createposts") ? ToLong(d["createposts"]) : 0;
                    long okPosts = d.ContainsKey("successPosts") ? ToLong(d["successPosts"]) : 0;
                    long pre = d.ContainsKey("prechecks") ? ToLong(d["prechecks"]) : 0;

                    int lastAgo = -1;
                    string lastAtStr = ToStr(d.ContainsKey("lastAt") ? d["lastAt"] : "");
                    DateTime parsedDt;
                    if (!string.IsNullOrEmpty(lastAtStr) &&
                        DateTime.TryParse(lastAtStr, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out parsedDt))
                    {
                        lastAgo = Math.Max(0, (int)(nowUtc - parsedDt).TotalSeconds);
                    }

                    // Nếu trùng serial giữa 2 cổng, ưu tiên giữ bản mới ký gần nhất (không cho cổng cũ ghi đè cổng sống)
                    PhoneRowData existing;
                    if (phoneMap.TryGetValue(key, out existing))
                    {
                        bool newIsFresher = (lastAgo >= 0 && (existing.LastAgoSec < 0 || lastAgo < existing.LastAgoSec));
                        if (!newIsFresher && existing.Posts >= posts) continue;
                    }

                    double ratePerMin = UpdateAndComputeRate(key + "|" + portNum, posts, nowUtc);

                    var row = new PhoneRowData
                    {
                        Serial = serial,
                        Model = ToStr(d.ContainsKey("model") ? d["model"] : ""),
                        Url = url,
                        Port = portNum,
                        Group = grp,
                        Busy = busyUrls.Contains(url),
                        Selected = activeUrls.Count == 0 || activeUrls.Contains(url),
                        SdkReady = true,
                        Prechecks = pre,
                        Posts = posts,
                        OkPosts = okPosts,
                        PostsPerMin = ratePerMin,
                        StickyCount = stickyBySerial.ContainsKey(serial) ? stickyBySerial[serial] : 0,
                        GroupQueue = queueByGroup.ContainsKey(grp) ? queueByGroup[grp] : 0,
                        LastAgoSec = lastAgo
                    };
                    phoneMap[key] = row;
                }
            }

            // Merge any connected ADB phones that haven't signed a post yet
            foreach (var kv in _adbDevCache)
            {
                string serial = kv.Key;
                var dev = kv.Value;
                bool selected = dev.ContainsKey("selected") && ToBool(dev["selected"]);
                bool sdkReady = dev.ContainsKey("sdkReady") && ToBool(dev["sdkReady"]);
                bool compOk = !dev.ContainsKey("complianceOk") || dev["complianceOk"] == null || ToBool(dev["complianceOk"]);
                bool compChecked = dev.ContainsKey("complianceChecked") && ToBool(dev["complianceChecked"]);
                string compErr = ToStr(dev.ContainsKey("complianceError") ? dev["complianceError"] : "");
                string shopeeVer = ToStr(dev.ContainsKey("shopeeVersion") ? dev["shopeeVersion"] : "");
                string stallReason = ToStr(dev.ContainsKey("stallReason") ? dev["stallReason"] : "");
                string lastProbeErr = ToStr(dev.ContainsKey("lastProbeError") ? dev["lastProbeError"] : "");
                string statusTxt = ToStr(dev.ContainsKey("status") ? dev["status"] : "");
                string remoteGroup = ToStr(dev.ContainsKey("group") ? dev["group"] : "");
                int localPort = dev.ContainsKey("localPort") ? ToInt(dev["localPort"]) : 0;
                string model = ToStr(dev.ContainsKey("model") ? dev["model"] : "");
                string remoteUrl = ToStr(dev.ContainsKey("url") ? dev["url"] : "");
                int remoteBat = dev.ContainsKey("batteryLevel") ? ToInt(dev["batteryLevel"]) : -1;
                double remoteTemp = -1;
                if (dev.ContainsKey("tempC") && dev["tempC"] != null)
                {
                    double parsedT;
                    if (double.TryParse(ToStr(dev["tempC"]), NumberStyles.Any, CultureInfo.InvariantCulture, out parsedT))
                        remoteTemp = parsedT;
                }
                if (remoteBat >= 0)
                {
                    _batteryCache[serial] = Tuple.Create(remoteBat, remoteTemp);
                }

                if (phoneMap.ContainsKey(serial))
                {
                    phoneMap[serial].Selected = selected;
                    phoneMap[serial].SdkReady = sdkReady;
                    phoneMap[serial].ComplianceOk = compOk;
                    phoneMap[serial].ComplianceChecked = compChecked;
                    phoneMap[serial].ComplianceError = compErr;
                    phoneMap[serial].ShopeeVersion = shopeeVer;
                    phoneMap[serial].StallReason = stallReason;
                    phoneMap[serial].LastProbeError = lastProbeErr;
                    phoneMap[serial].StatusText = statusTxt;
                    if (!string.IsNullOrEmpty(remoteUrl))
                    {
                        phoneMap[serial].Url = remoteUrl;
                        if (localPort > 0) phoneMap[serial].Port = localPort;
                        phoneMap[serial].Busy = busyUrls.Contains(remoteUrl);
                    }
                    else if (localPort > 0)
                    {
                        phoneMap[serial].Port = localPort;
                        phoneMap[serial].Url = "http://127.0.0.1:" + localPort;
                        phoneMap[serial].Busy = busyUrls.Contains(phoneMap[serial].Url);
                    }
                    if (!string.IsNullOrEmpty(model)) phoneMap[serial].Model = model;
                    if (!string.IsNullOrEmpty(remoteGroup))
                    {
                        phoneMap[serial].Group = remoteGroup;
                        phoneMap[serial].GroupQueue = queueByGroup.ContainsKey(remoteGroup) ? queueByGroup[remoteGroup] : 0;
                    }
                    else if (string.IsNullOrEmpty(phoneMap[serial].Group))
                    {
                        string inferredGrp = InferGroup(serial, model);
                        phoneMap[serial].Group = inferredGrp;
                        phoneMap[serial].GroupQueue = queueByGroup.ContainsKey(inferredGrp) ? queueByGroup[inferredGrp] : 0;
                    }
                }
                else if (selected || localPort > 0 || !string.IsNullOrEmpty(remoteUrl))
                {
                    string inferredGrp = !string.IsNullOrEmpty(remoteGroup) ? remoteGroup : InferGroup(serial, model);
                    string devUrl = !string.IsNullOrEmpty(remoteUrl) ? remoteUrl : (localPort > 0 ? ("http://127.0.0.1:" + localPort) : "");
                    phoneMap[serial] = new PhoneRowData
                    {
                        Serial = serial,
                        Model = model,
                        Port = localPort,
                        Url = devUrl,
                        Group = inferredGrp,
                        Busy = !string.IsNullOrEmpty(devUrl) && busyUrls.Contains(devUrl),
                        Selected = selected,
                        SdkReady = sdkReady,
                        ComplianceOk = compOk,
                        ComplianceChecked = compChecked,
                        ComplianceError = compErr,
                        ShopeeVersion = shopeeVer,
                        StallReason = stallReason,
                        LastProbeError = lastProbeErr,
                        StatusText = statusTxt,
                        GroupQueue = queueByGroup.ContainsKey(inferredGrp) ? queueByGroup[inferredGrp] : 0,
                        StickyCount = stickyBySerial.ContainsKey(serial) ? stickyBySerial[serial] : 0
                    };
                }
            }

            // Refresh battery/temp via local ADB every 25s (non-intrusive read-only)
            if (_hasLocalAdb && (DateTime.Now - _lastBatteryFetch).TotalSeconds >= 25)
            {
                _lastBatteryFetch = DateTime.Now;
                foreach (var p in phoneMap.Values)
                {
                    if (!string.IsNullOrEmpty(p.Serial))
                    {
                        var bt = ReadBatteryViaAdb(p.Serial);
                        if (bt != null) _batteryCache[p.Serial] = bt;
                    }
                }
            }

            foreach (var p in phoneMap.Values)
            {
                Tuple<int, double> bt;
                if (_batteryCache.TryGetValue(p.Serial, out bt))
                {
                    p.BatteryLevel = bt.Item1;
                    p.TempC = bt.Item2;
                }
            }

            snap.Phones = phoneMap.Values
                .OrderBy(p => p.Port > 0 ? p.Port : 9999)
                .ThenBy(p => p.Serial)
                .ToList();

            snap.TotalPhones = snap.Phones.Count;
            snap.NonCompliantPhones = snap.Phones.Count(p => p.Selected && !p.ComplianceOk);
            snap.ReadyPhones = snap.Phones.Count(p => p.Selected && p.SdkReady && p.ComplianceOk);
            snap.TotalPosts = snap.Phones.Sum(p => p.Posts);
            snap.TotalOk = snap.Phones.Sum(p => p.OkPosts);
            snap.TotalPostsPerMin = snap.Phones.Sum(p => p.PostsPerMin);
            snap.StalledPhones = snap.Phones.Count(p =>
                p.Selected && p.ComplianceOk && (!p.SdkReady || (snap.QueueLength > 0 && p.GroupQueue > 0 && p.LastAgoSec >= 45))
            );

            // PC clients summary
            var clientMap = new Dictionary<string, ClientRowData>();
            if (gwData.ContainsKey("servedByClient") && gwData["servedByClient"] is Dictionary<string, object>)
            {
                foreach (var kv in (Dictionary<string, object>)gwData["servedByClient"])
                {
                    clientMap[kv.Key] = new ClientRowData
                    {
                        Ip = kv.Key,
                        Label = ResolvePcName(kv.Key),
                        Served = ToLong(kv.Value)
                    };
                }
            }
            if (gwData.ContainsKey("waitQueueByClient") && gwData["waitQueueByClient"] is Dictionary<string, object>)
            {
                foreach (var kv in (Dictionary<string, object>)gwData["waitQueueByClient"])
                {
                    if (!clientMap.ContainsKey(kv.Key))
                    {
                        clientMap[kv.Key] = new ClientRowData { Ip = kv.Key, Label = ResolvePcName(kv.Key) };
                    }
                    clientMap[kv.Key].Queued = ToInt(kv.Value);
                }
            }

            snap.Clients = clientMap.Values
                .OrderByDescending(c => c.Queued)
                .ThenByDescending(c => c.Served)
                .ToList();

            return snap;
        }

        private string ResolvePcName(string ip)
        {
            if (string.IsNullOrEmpty(ip)) return "unknown";
            if (_cfg.pcNames != null && _cfg.pcNames.ContainsKey(ip))
                return _cfg.pcNames[ip];
            int atIdx = ip.IndexOf('@');
            if (atIdx > 0)
            {
                string hostPart = ip.Substring(0, atIdx);
                string ipPart = ip.Substring(atIdx + 1);
                if (_cfg.pcNames != null)
                {
                    foreach (var kv in _cfg.pcNames)
                    {
                        if (string.Equals(kv.Key, hostPart, StringComparison.OrdinalIgnoreCase))
                            return kv.Value;
                    }
                    if (_cfg.pcNames.ContainsKey(ipPart))
                        return _cfg.pcNames[ipPart];
                }
                return hostPart;
            }
            if (ip.Length > 20 && ip.Contains(":"))
                return ip.Substring(0, 14) + "…";
            return ip;
        }

        private double UpdateAndComputeRate(string key, long posts, DateTime nowUtc)
        {
            Queue<Tuple<DateTime, long>> q;
            if (!_postHistory.TryGetValue(key, out q))
            {
                q = new Queue<Tuple<DateTime, long>>();
                _postHistory[key] = q;
            }
            // Handle counter reset after server restart
            if (q.Count > 0 && posts < q.Last().Item2)
            {
                q.Clear();
            }
            q.Enqueue(Tuple.Create(nowUtc, posts));
            while (q.Count > 2 && (nowUtc - q.Peek().Item1).TotalSeconds > 65)
            {
                q.Dequeue();
            }
            if (q.Count < 2) return 0;
            var oldest = q.Peek();
            double sec = (nowUtc - oldest.Item1).TotalSeconds;
            if (sec < 3) return 0;
            long delta = posts - oldest.Item2;
            if (delta <= 0) return 0;
            return (delta / sec) * 60.0;
        }

        private async Task RefreshAdbDevicesCacheAsync()
        {
            string[] candidates = new[] { _cfg.adbApiUrl, _cfg.adbApiFallbackUrl }
                .Where(u => !string.IsNullOrWhiteSpace(u))
                .Distinct()
                .ToArray();

            foreach (string baseUrl in candidates)
            {
                try
                {
                    string raw = await _http.GetStringAsync(baseUrl.TrimEnd('/') + "/api/config/adb/devices");
                    var obj = _json.Deserialize<Dictionary<string, object>>(raw);
                    if (obj != null && obj.ContainsKey("devices"))
                    {
                        var next = new Dictionary<string, Dictionary<string, object>>();
                        foreach (var item in AsList(obj["devices"]))
                        {
                            var d = item as Dictionary<string, object>;
                            if (d == null) continue;
                            string s = ToStr(d.ContainsKey("serial") ? d["serial"] : "");
                            if (!string.IsNullOrEmpty(s)) next[s] = d;
                        }
                        _adbDevCache.Clear();
                        foreach (var kv in next) _adbDevCache[kv.Key] = kv.Value;
                        return;
                    }
                }
                catch { }
            }
        }

        private Tuple<int, double> ReadBatteryViaAdb(string serial)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = _cfg.adbExePath,
                    Arguments = string.Format("-P {0} -s {1} shell dumpsys battery", _cfg.adbPort, serial),
                    RedirectStandardOutput = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (var proc = Process.Start(psi))
                {
                    if (!proc.WaitForExit(2200))
                    {
                        try { proc.Kill(); } catch { }
                        return null;
                    }
                    string txt = proc.StandardOutput.ReadToEnd();
                    int level = -1;
                    double temp = -1;
                    var lm = Regex.Match(txt, @"level:\s*(\d+)");
                    if (lm.Success) int.TryParse(lm.Groups[1].Value, out level);
                    var tm = Regex.Match(txt, @"temperature:\s*(\d+)");
                    int tRaw;
                    if (tm.Success && int.TryParse(tm.Groups[1].Value, out tRaw)) temp = tRaw / 10.0;
                    if (level >= 0 || temp >= 0) return Tuple.Create(level, temp);
                }
            }
            catch { }
            return null;
        }

        private readonly HashSet<string> _togglingSerials = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        private async Task<bool> PostMasterActionAsync(string path, string jsonBody)
        {
            string[] bases = new[] { _cfg.adbApiUrl, _cfg.adbApiFallbackUrl, _cfg.gatewayFallbackUrl, _cfg.gatewayUrl }
                .Where(u => !string.IsNullOrWhiteSpace(u))
                .Select(u => u.Trim().TrimEnd('/'))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToArray();

            foreach (var b in bases)
            {
                try
                {
                    using (var req = new HttpRequestMessage(HttpMethod.Post, b + path))
                    {
                        if (!string.IsNullOrWhiteSpace(_cfg.secretKey))
                        {
                            req.Headers.TryAddWithoutValidation("X-Secret-Key", _cfg.secretKey.Trim());
                        }
                        req.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
                        using (var resp = await _http.SendAsync(req))
                        {
                            if (resp.IsSuccessStatusCode) return true;
                        }
                    }
                }
                catch { }
            }
            return false;
        }

        private async void TogglePhoneEnabledAsync(string serial, bool nextEnabled, Button btn)
        {
            if (string.IsNullOrEmpty(serial) || _togglingSerials.Contains(serial)) return;
            _togglingSerials.Add(serial);
            if (btn != null)
            {
                btn.IsEnabled = false;
                btn.Content = "⏳";
            }
            string payload = _json.Serialize(new Dictionary<string, object>
            {
                { "serial", serial },
                { "enabled", nextEnabled }
            });
            await PostMasterActionAsync("/api/config/adb/toggle", payload);
            _togglingSerials.Remove(serial);
            await PollOnceAsync();
        }

        private async void RestartShopeeOnPhoneAsync(string serial, Button btn)
        {
            if (string.IsNullOrEmpty(serial) || _restartingSerials.Contains(serial)) return;
            _restartingSerials.Add(serial);
            if (btn != null)
            {
                btn.IsEnabled = false;
                btn.Content = "⏳";
            }
            if (_hasLocalAdb)
            {
                await Task.Run(() =>
                {
                    try
                    {
                        var psi = new ProcessStartInfo
                        {
                            FileName = _cfg.adbExePath,
                            Arguments = string.Format(
                                "-P {0} -s {1} shell \"am force-stop com.shopee.vn && sleep 1 && input keyevent 224 && am start -n com.shopee.vn/com.shopee.app.ui.home.HomeActivity_\"",
                                _cfg.adbPort, serial
                            ),
                            UseShellExecute = false,
                            CreateNoWindow = true
                        };
                        using (var proc = Process.Start(psi))
                        {
                            proc.WaitForExit(10000);
                        }
                    }
                    catch { }
                });
            }
            else
            {
                string payload = _json.Serialize(new Dictionary<string, object> { { "serial", serial } });
                await PostMasterActionAsync("/api/config/adb/restart", payload);
            }
            _restartingSerials.Remove(serial);
            await PollOnceAsync();
        }

        private static string FormatAgo(int sec)
        {
            if (sec < 0) return "-";
            if (sec < 60) return sec + "s";
            if (sec < 3600) return (sec / 60) + "m" + (sec % 60) + "s";
            return (sec / 3600) + "h";
        }

        private static string InferGroup(string serial, string model)
        {
            string s = (serial ?? "").ToUpperInvariant();
            if (s.StartsWith("TIGER")) return "TIGER";
            string m = Regex.Replace((model ?? "").Trim().ToUpperInvariant(), @"[\s\-]+", "_");
            if (m.Contains("N950") || s.StartsWith("988A9B") || Regex.IsMatch(s, @"^CE(07|08|09|10)[0-9A-F]{12,}$")) return "NOTE8";
            if (!string.IsNullOrEmpty(m) && m != "UNKNOWN") return "SAMSUNG_" + m;
            return "SAMSUNG_" + s;
        }

        private static string FormatGroupBadge(string grp, int count)
        {
            if (string.IsNullOrEmpty(grp) || count <= 1) return "Đơn máy";
            if (grp == "TIGER") return "TIGER x" + count;
            string shortName = grp.Replace("SAMSUNG_SM_", "").Replace("SAMSUNG_", "").Replace("_", "-");
            if (shortName.Length > 7) shortName = shortName.Substring(0, 7);
            return shortName + " x" + count;
        }

        private static string ShortSerial(string s)
        {
            if (string.IsNullOrEmpty(s)) return "-";
            if (s.StartsWith("TIGER10VN0000")) return "T10-" + s.Substring(13);
            if (s.StartsWith("TIGER10VN000")) return "T10-" + s.Substring(12);
            return s.Length > 12 ? s.Substring(s.Length - 11) : s;
        }

        private void RenderSnapshot(SnapshotData snap)
        {
            _footerTimeText.Text = snap.UpdatedAt.ToString("HH:mm:ss");

            if (!snap.GatewayOnline)
            {
                _hdrStatusDot.Foreground = BrRed;
                _hdrCountText.Text = "OFFLINE";
                _hdrCountText.Foreground = BrRed;
                _hdrSpeedText.Text = "";
                _hdrQueueText.Text = "";
                _hdrDropText.Text = "";
                _hdrAlertText.Text = "Mất kết nối Gateway";
                _phonesContainer.Children.Clear();
                _phonesContainer.Children.Add(new TextBlock
                {
                    Text = snap.ErrorText,
                    FontFamily = FontUi,
                    FontSize = 11.5,
                    Foreground = BrRed,
                    Margin = new Thickness(6, 10, 6, 10),
                    TextWrapping = TextWrapping.Wrap
                });
                _clientsContainer.Children.Clear();
                return;
            }

            _hdrStatusDot.Foreground = snap.NonCompliantPhones > 0 ? BrRed : (snap.StalledPhones > 0 ? BrAmber : BrGreen);
            _hdrCountText.Text = string.Format("{0}/{1} máy", snap.ReadyPhones, snap.TotalPhones);
            _hdrCountText.Foreground = (snap.ReadyPhones == snap.TotalPhones && snap.TotalPhones > 0 && snap.NonCompliantPhones == 0) ? BrGreen : BrAmber;
            _hdrSpeedText.Text = string.Format("{0:0.0}/p", snap.TotalPostsPerMin);
            _hdrQueueText.Text = "Q:" + snap.QueueLength;
            _hdrQueueText.Foreground = snap.QueueLength >= 100 ? BrRed : (snap.QueueLength >= 30 ? BrAmber : BrGreen);
            _hdrDropText.Text = snap.DroppedTimeout > 0 ? ("Rớt:" + snap.DroppedTimeout) : "";
            var alerts = new List<string>();
            if (snap.NonCompliantPhones > 0) alerts.Add("⛔ " + snap.NonCompliantPhones + " sai app");
            if (snap.StalledPhones > 0) alerts.Add("⚠ " + snap.StalledPhones + " treo");
            _hdrAlertText.Text = string.Join(" ", alerts);
            _hdrAlertText.Foreground = snap.NonCompliantPhones > 0 ? BrOrange : BrRed;

            _phonesContainer.Children.Clear();
            if (snap.Phones.Count == 0)
            {
                _phonesContainer.Children.Add(new TextBlock
                {
                    Text = "Chưa có điện thoại nào kết nối.",
                    FontFamily = FontUi,
                    FontSize = 11.5,
                    Foreground = BrMuted,
                    Margin = new Thickness(6, 8, 6, 8)
                });
            }
            else
            {
                var groupCounts = snap.Phones
                    .Where(x => !string.IsNullOrEmpty(x.Group))
                    .GroupBy(x => x.Group)
                    .ToDictionary(grp => grp.Key, grp => grp.Count());

                foreach (var p in snap.Phones)
                {
                    bool isPaused = !p.Selected;
                    bool isBlocked = !isPaused && !p.ComplianceOk;
                    bool isStalled = !isPaused && !isBlocked && (!p.SdkReady || (snap.QueueLength > 0 && p.GroupQueue > 0 && p.LastAgoSec >= 45));
                    bool isSlow = !isPaused && !isBlocked && !isStalled && (p.LastAgoSec >= 25 && p.GroupQueue > 0);

                    string effectiveStallReason = "";
                    if (isStalled)
                    {
                        if (!string.IsNullOrEmpty(p.StallReason))
                        {
                            effectiveStallReason = p.StallReason;
                        }
                        else if (!p.SdkReady)
                        {
                            effectiveStallReason = string.Equals(p.StatusText, "offline", StringComparison.OrdinalIgnoreCase)
                                ? "Mất kết nối LAN/Wi-Fi (:5555 & :8080 offline)"
                                : "Shopee tắt hoặc chưa nạp SDK ký (:8080 không phản hồi)";
                        }
                        else if (p.Busy && p.LastAgoSec >= 45)
                        {
                            effectiveStallReason = "Đang kẹt lệnh ký quá lâu (" + FormatAgo(p.LastAgoSec) + " chưa trả kết quả)";
                        }
                        else
                        {
                            effectiveStallReason = "Hàng đợi nhóm Q:" + p.GroupQueue + " nhưng " + FormatAgo(p.LastAgoSec) + " chưa ký xong bài nào";
                        }
                    }

                    var card = new Border
                    {
                        Background = isBlocked ? BrCardBlocked : (isStalled ? BrCardStall : BrCard),
                        Opacity = isPaused ? 0.58 : 1.0,
                        BorderBrush = isBlocked
                            ? new SolidColorBrush(Color.FromArgb(225, 249, 115, 22))
                            : (isStalled
                                ? new SolidColorBrush(Color.FromArgb(180, 248, 113, 113))
                                : (isPaused
                                    ? new SolidColorBrush(Color.FromArgb(95, 251, 191, 36))
                                    : new SolidColorBrush(Color.FromArgb(55, 148, 163, 184)))),
                        BorderThickness = new Thickness(1),
                        CornerRadius = new CornerRadius(7),
                        Padding = new Thickness(7, 5, 7, 5),
                        Margin = new Thickness(0, 0, 0, 4),
                        ToolTip = isBlocked
                            ? ("⛔ HỆ THỐNG ĐÃ CHẶN GIAO JOB CHO " + p.Serial + "\nLỗi: " +
                               (string.IsNullOrEmpty(p.ComplianceError) ? "Sai SPsignV2 / Shopee 3.64.48" : p.ComplianceError) +
                               "\nYêu cầu bắt buộc: SPsignV2 + Shopee VN 3.64.48")
                            : (isStalled
                                ? ("⚠ MÁY ĐANG TREO: " + p.Serial + (string.IsNullOrEmpty(p.Url) ? "" : (" (" + p.Url + ")")) +
                                   "\nNguyên nhân: " + effectiveStallReason +
                                   (string.IsNullOrEmpty(p.LastProbeError) ? "" : ("\nMã lỗi probe: " + p.LastProbeError)))
                                : null)
                    };

                    var g = new Grid();
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(165) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(86) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(56) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(66) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(52) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(66) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

                    // Col 0: dot + model/serial + port
                    var c0 = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                    Brush dotBrush = isPaused ? BrAmber : (isBlocked ? BrOrange : (isStalled ? BrRed : (isSlow ? BrAmber : (p.Busy ? BrGreen : BrCyan))));
                    c0.Children.Add(new Ellipse
                    {
                        Width = 8,
                        Height = 8,
                        Fill = dotBrush,
                        Margin = new Thickness(0, 0, 6, 0),
                        VerticalAlignment = VerticalAlignment.Center
                    });

                    var nameStack = new StackPanel();
                    string displayModel = string.IsNullOrEmpty(p.Model) ? ShortSerial(p.Serial) : p.Model;
                    var topLine = new StackPanel { Orientation = Orientation.Horizontal };
                    topLine.Children.Add(new TextBlock
                    {
                        Text = displayModel,
                        FontFamily = FontUi,
                        FontWeight = FontWeights.SemiBold,
                        FontSize = 11.5,
                        Foreground = BrText
                    });
                    if (p.Port > 0)
                    {
                        topLine.Children.Add(new TextBlock
                        {
                            Text = " :" + p.Port,
                            FontFamily = FontMono,
                            FontSize = 10.5,
                            Foreground = BrCyan,
                            VerticalAlignment = VerticalAlignment.Bottom,
                            Margin = new Thickness(3, 0, 0, 0)
                        });
                    }
                    nameStack.Children.Add(topLine);
                    nameStack.Children.Add(new TextBlock
                    {
                        Text = ShortSerial(p.Serial) + (p.StickyCount > 0 ? (" • " + p.StickyCount + " TK") : ""),
                        FontFamily = FontMono,
                        FontSize = 9.8,
                        Foreground = BrMuted
                    });
                    c0.Children.Add(nameStack);
                    Grid.SetColumn(c0, 0);
                    g.Children.Add(c0);

                    // Col 1: Ok / Posts + % (or Compliance Guard Error!)
                    var c1 = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
                    if (isBlocked)
                    {
                        string shortErr = string.IsNullOrEmpty(p.ComplianceError) ? "Sai bản App" : p.ComplianceError;
                        if (shortErr.Length > 22) shortErr = shortErr.Substring(0, 21) + "…";
                        c1.Children.Add(new TextBlock
                        {
                            Text = "⛔ CHẶN JOB",
                            FontFamily = FontUi,
                            FontWeight = FontWeights.Bold,
                            FontSize = 10.5,
                            Foreground = BrOrange
                        });
                        c1.Children.Add(new TextBlock
                        {
                            Text = shortErr,
                            FontFamily = FontUi,
                            FontWeight = FontWeights.SemiBold,
                            FontSize = 9.2,
                            Foreground = BrRed,
                            TextTrimming = TextTrimming.CharacterEllipsis
                        });
                    }
                    else
                    {
                        double pct = p.Posts > 0 ? (p.OkPosts * 100.0 / p.Posts) : 100.0;
                        c1.Children.Add(new TextBlock
                        {
                            Text = string.Format("{0}/{1}", p.OkPosts, p.Posts),
                            FontFamily = FontMono,
                            FontWeight = FontWeights.SemiBold,
                            FontSize = 11,
                            Foreground = BrText
                        });
                        c1.Children.Add(new TextBlock
                        {
                            Text = p.Posts > 0 ? string.Format("{0:0.0}% OK", pct) : "Sẵn sàng",
                            FontFamily = FontMono,
                            FontSize = 9.5,
                            Foreground = pct >= 98.0 ? BrGreen : (pct >= 90.0 ? BrAmber : BrRed)
                        });
                    }
                    Grid.SetColumn(c1, 1);
                    g.Children.Add(c1);

                    // Col 2: Speed/min
                    var c2 = new TextBlock
                    {
                        Text = p.PostsPerMin > 0 ? string.Format("{0:0.0}/p", p.PostsPerMin) : "0.0/p",
                        FontFamily = FontMono,
                        FontWeight = FontWeights.SemiBold,
                        FontSize = 11,
                        Foreground = p.PostsPerMin >= 10 ? BrGreen : (p.PostsPerMin > 0 ? BrCyan : BrMuted),
                        VerticalAlignment = VerticalAlignment.Center
                    };
                    Grid.SetColumn(c2, 2);
                    g.Children.Add(c2);

                    // Col 3: Group Queue
                    var c3 = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
                    c3.Children.Add(new TextBlock
                    {
                        Text = "Q:" + p.GroupQueue,
                        FontFamily = FontMono,
                        FontWeight = FontWeights.SemiBold,
                        FontSize = 11,
                        Foreground = p.GroupQueue >= 40 ? BrRed : (p.GroupQueue >= 15 ? BrAmber : BrMuted)
                    });
                    int grpCount = (!string.IsNullOrEmpty(p.Group) && groupCounts.ContainsKey(p.Group)) ? groupCounts[p.Group] : 1;
                    c3.Children.Add(new TextBlock
                    {
                        Text = FormatGroupBadge(p.Group, grpCount),
                        FontFamily = FontUi,
                        FontSize = 9.5,
                        Foreground = BrMuted
                    });
                    Grid.SetColumn(c3, 3);
                    g.Children.Add(c3);

                    // Col 4: Last ago (or Blocked)
                    var c4 = new TextBlock
                    {
                        Text = isPaused ? "Ngắt" : (isBlocked ? "CHẶN" : (isStalled ? ("!" + FormatAgo(p.LastAgoSec)) : FormatAgo(p.LastAgoSec))),
                        FontFamily = FontMono,
                        FontWeight = (isStalled || isBlocked) ? FontWeights.Bold : FontWeights.Normal,
                        FontSize = 11,
                        Foreground = isPaused ? BrAmber : (isBlocked ? BrOrange : (isStalled ? BrRed : (isSlow ? BrAmber : BrGreen))),
                        VerticalAlignment = VerticalAlignment.Center
                    };
                    Grid.SetColumn(c4, 4);
                    g.Children.Add(c4);

                    // Col 5: Enable / Disable toggle pill button
                    var c5Toggle = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Left };
                    if (!string.IsNullOrEmpty(p.Serial))
                    {
                        string serialToggle = p.Serial;
                        bool nextState = !p.Selected;
                        bool togglingNow = _togglingSerials.Contains(serialToggle);
                        var btnToggle = new Button
                        {
                            Content = togglingNow ? "⏳" : (p.Selected ? "● BẬT" : "○ TẮT"),
                            ToolTip = p.Selected
                                ? ("Bấm để TẠM NGẮT " + serialToggle + " khỏi PhoneSign (dừng mở Shopee)")
                                : ("Bấm để KÍCH HOẠT lại " + serialToggle + " vào dàn ký"),
                            FontFamily = FontUi,
                            FontWeight = FontWeights.Bold,
                            FontSize = 9.5,
                            Width = 52,
                            Height = 20,
                            Foreground = p.Selected ? BrGreen : BrAmber,
                            Background = p.Selected
                                ? new SolidColorBrush(Color.FromArgb(42, 34, 197, 94))
                                : new SolidColorBrush(Color.FromArgb(42, 245, 158, 11)),
                            BorderBrush = p.Selected
                                ? new SolidColorBrush(Color.FromArgb(130, 34, 197, 94))
                                : new SolidColorBrush(Color.FromArgb(130, 245, 158, 11)),
                            BorderThickness = new Thickness(1),
                            Padding = new Thickness(0),
                            Cursor = Cursors.Hand,
                            Focusable = false,
                            IsEnabled = !togglingNow
                        };
                        btnToggle.Click += (s, e) => TogglePhoneEnabledAsync(serialToggle, nextState, btnToggle);
                        c5Toggle.Children.Add(btnToggle);
                    }
                    Grid.SetColumn(c5Toggle, 5);
                    g.Children.Add(c5Toggle);

                    // Col 6: Battery/Temp + Restart button
                    var c6 = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Right };
                    string btStr = (p.BatteryLevel >= 0 ? (p.BatteryLevel + "%") : "--") +
                                   (p.TempC >= 0 ? string.Format(" {0:0.0}°", p.TempC) : "");
                    c6.Children.Add(new TextBlock
                    {
                        Text = btStr,
                        FontFamily = FontMono,
                        FontSize = 10,
                        Foreground = p.TempC >= 42.0 ? BrRed : (p.TempC >= 39.0 ? BrAmber : BrMuted),
                        VerticalAlignment = VerticalAlignment.Center,
                        Margin = new Thickness(0, 0, 4, 0)
                    });

                    if (!isPaused && !string.IsNullOrEmpty(p.Serial))
                    {
                        string serialCopy = p.Serial;
                        var btnRestart = new Button
                        {
                            Content = _restartingSerials.Contains(serialCopy) ? "⏳" : "🔄",
                            ToolTip = "Đá & mở lại Shopee trên " + serialCopy,
                            FontSize = 10.5,
                            Foreground = isStalled ? BrRed : BrMuted,
                            Background = isStalled ? new SolidColorBrush(Color.FromArgb(65, 248, 113, 113)) : Brushes.Transparent,
                            BorderThickness = new Thickness(0),
                            Padding = new Thickness(3, 1, 3, 1),
                            Cursor = Cursors.Hand,
                            Focusable = false
                        };
                        btnRestart.Click += (s, e) => RestartShopeeOnPhoneAsync(serialCopy, btnRestart);
                        c6.Children.Add(btnRestart);
                    }
                    Grid.SetColumn(c6, 6);
                    g.Children.Add(c6);

                    if (isBlocked)
                    {
                        var wrap = new StackPanel();
                        wrap.Children.Add(g);
                        wrap.Children.Add(new Border
                        {
                            Background = new SolidColorBrush(Color.FromArgb(95, 220, 38, 38)),
                            CornerRadius = new CornerRadius(4),
                            Padding = new Thickness(6, 2, 6, 2),
                            Margin = new Thickness(0, 4, 0, 0),
                            Child = new TextBlock
                            {
                                Text = "⛔ ĐÃ CHẶN GIAO JOB: " + (string.IsNullOrEmpty(p.ComplianceError) ? "Sai SPsignV2 / Shopee 3.64.48" : p.ComplianceError),
                                FontFamily = FontUi,
                                FontWeight = FontWeights.SemiBold,
                                FontSize = 10,
                                Foreground = new SolidColorBrush(Color.FromRgb(254, 202, 202)),
                                TextWrapping = TextWrapping.Wrap
                            }
                        });
                        card.Child = wrap;
                    }
                    else if (isStalled && !string.IsNullOrEmpty(effectiveStallReason))
                    {
                        var wrap = new StackPanel();
                        wrap.Children.Add(g);
                        wrap.Children.Add(new Border
                        {
                            Background = new SolidColorBrush(Color.FromArgb(85, 185, 28, 28)),
                            CornerRadius = new CornerRadius(4),
                            Padding = new Thickness(6, 2, 6, 2),
                            Margin = new Thickness(0, 4, 0, 0),
                            Child = new TextBlock
                            {
                                Text = "⚠ TREO: " + effectiveStallReason,
                                FontFamily = FontUi,
                                FontWeight = FontWeights.SemiBold,
                                FontSize = 10,
                                Foreground = new SolidColorBrush(Color.FromRgb(254, 226, 226)),
                                TextWrapping = TextWrapping.Wrap
                            }
                        });
                        card.Child = wrap;
                    }
                    else
                    {
                        card.Child = g;
                    }
                    _phonesContainer.Children.Add(card);
                }
            }

            // Render PC clients bar
            _clientsContainer.Children.Clear();
            foreach (var c in snap.Clients)
            {
                var pill = new Border
                {
                    Background = new SolidColorBrush(Color.FromArgb(160, 30, 41, 59)),
                    BorderBrush = c.Queued >= 50
                        ? new SolidColorBrush(Color.FromArgb(150, 251, 191, 36))
                        : new SolidColorBrush(Color.FromArgb(70, 100, 116, 139)),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(5),
                    Padding = new Thickness(6, 2, 6, 2),
                    Margin = new Thickness(0, 0, 5, 4)
                };
                var sp = new StackPanel { Orientation = Orientation.Horizontal };
                sp.Children.Add(new TextBlock
                {
                    Text = c.Label,
                    FontFamily = FontUi,
                    FontWeight = FontWeights.SemiBold,
                    FontSize = 10.5,
                    Foreground = BrText
                });
                sp.Children.Add(new TextBlock
                {
                    Text = string.Format(" Q:{0} • {1:N0}", c.Queued, c.Served),
                    FontFamily = FontMono,
                    FontSize = 10,
                    Foreground = c.Queued >= 50 ? BrAmber : BrMuted
                });
                pill.Child = sp;
                _clientsContainer.Children.Add(pill);
            }
        }
    }

    public static class Program
    {
        [STAThread]
        public static void Main()
        {
            bool createdNew;
            using (var mutex = new Mutex(true, @"Global\PhoneSignDesktopWidget_v1", out createdNew))
            {
                if (!createdNew) return;
                var app = new Application();
                app.Run(new MainWindow());
            }
        }
    }
}
