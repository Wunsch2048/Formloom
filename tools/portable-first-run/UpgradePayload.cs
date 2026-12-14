using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Formloom.Portable
{
    internal sealed class PayloadWindow : Form, IBackdropHost
    {
        // Native PBM_SETPOS animates towards the previous phase's value even when
        // the next phase starts. Paint the same snapshot used for the byte label.
        internal sealed class TransferBar : Control
        {
            int percent;
            readonly bool dark;
            internal int Percent
            {
                get { return percent; }
                set { if (percent != value) { percent = value; Invalidate(); } }
            }
            internal TransferBar(bool dark)
            {
                this.dark = dark;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                    ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
                AccessibleRole = AccessibleRole.ProgressBar;
                AccessibleName = "当前阶段进度";
            }
            protected override void OnPaintBackground(PaintEventArgs e) { UiDraw.PaintPage(this, e); }
            protected override void OnPaint(PaintEventArgs e)
            {
                var g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                var trackRect = new RectangleF(0.5f, 1f, Width - 1f, Height - 2f);
                Color track = dark ? Color.FromArgb(36, 39, 46) : Color.FromArgb(226, 229, 236);
                Color accent = Color.FromArgb(215, 25, 33);
                using (var tp = UiDraw.Pill(trackRect))
                using (var tb = new SolidBrush(track))
                    g.FillPath(tb, tp);
                float filled = (float)Math.Round(trackRect.Width * Math.Max(0, Math.Min(100, percent)) / 100d);
                if (filled >= 4f)
                {
                    var fillRect = new RectangleF(trackRect.X, trackRect.Y, filled, trackRect.Height);
                    using (var fp = UiDraw.Pill(fillRect))
                    using (var fb = new SolidBrush(accent))
                        g.FillPath(fb, fp);
                }
            }
        }
        const string Channel = "https://raw.githubusercontent.com/Wunsch2048/Formloom/main/manifest.json";
        const long MaxPackage = 100L * 1024 * 1024;
        readonly CancellationTokenSource stop = new CancellationTokenSource();
        readonly bool dark;
        Bitmap backdrop;
        bool finished;

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                const int WS_EX_COMPOSITED = 0x02000000;
                cp.ExStyle |= WS_EX_COMPOSITED;
                return cp;
            }
        }

        internal PayloadWindow(string starter, UpgradeData requested, string local)
        {
            string version = requested.Key;
            dark = UiDraw.IsDark();
            Color paper = dark ? Color.FromArgb(10, 10, 12) : Color.FromArgb(247, 248, 250);
            Color ink = dark ? Color.FromArgb(243, 244, 246) : Color.FromArgb(17, 19, 23);
            Color muted = dark ? Color.FromArgb(156, 163, 175) : Color.FromArgb(85, 93, 107);
            Color shellFill = dark ? Color.FromArgb(16, 17, 21) : Color.White;
            Color stroke = dark ? Color.FromArgb(38, 42, 50) : Color.FromArgb(218, 222, 230);

            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

            Text = "织形 · 准备升级数据";
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Microsoft YaHei UI", 9.5F);
            BackColor = paper;
            ForeColor = ink;
            ClientSize = UiDraw.UnifiedClientSize();
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (ArgumentException) { }

            var stage = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 3, RowCount = 3, Margin = Padding.Empty };
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 580));
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            stage.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
            stage.RowStyles.Add(new RowStyle(SizeType.Absolute, 276));
            stage.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
            Controls.Add(stage);
            Controls.Add(UiDraw.CreateTitleBar(this, dark));
            stage.BringToFront();

            var card = new RoundedCard(shellFill, stroke, 20f)
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(32, 26, 32, 24),
                Margin = Padding.Empty
            };
            stage.Controls.Add(card, 1, 1);

            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = shellFill,
                ColumnCount = 1,
                RowCount = 5,
                Margin = Padding.Empty
            };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 24));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 14));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 54));
            card.Controls.Add(layout);

            var brand = new PageLabel
            {
                Dock = DockStyle.Fill,
                Text = "●  织形  FORMLOOM  //  UPGRADE",
                Font = new Font("Segoe UI Variable Small", 8.5F, FontStyle.Bold),
                ForeColor = muted,
                TextAlign = ContentAlignment.MiddleLeft
            };
            var heading = new PageLabel
            {
                Dock = DockStyle.Fill,
                Text = "正在准备 v" + version + " 升级数据",
                Font = new Font("Microsoft YaHei UI", 15.5F, FontStyle.Bold),
                ForeColor = ink,
                TextAlign = ContentAlignment.MiddleLeft
            };
            var note = new PageLabel
            {
                Dock = DockStyle.Fill,
                Text = "正在读取官方 v" + version + " 升级清单…",
                Font = new Font("Microsoft YaHei UI", 9.5F),
                ForeColor = muted,
                TextAlign = ContentAlignment.MiddleLeft
            };
            var bar = new TransferBar(dark) { Dock = DockStyle.Fill, Visible = false, Margin = new Padding(0, 2, 0, 2) };
            var actions = new PageActions
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false,
                Padding = new Padding(0, 14, 0, 0),
                Margin = Padding.Empty
            };
            var cancel = new PillButton(dark, "取消")
            {
                Font = new Font("Microsoft YaHei UI", 9.5F),
                Size = new Size(96, 38),
                Margin = Padding.Empty
            };
            actions.Controls.Add(cancel);

            layout.Controls.Add(brand, 0, 0);
            layout.Controls.Add(heading, 0, 1);
            layout.Controls.Add(note, 0, 2);
            layout.Controls.Add(bar, 0, 3);
            layout.Controls.Add(actions, 0, 4);

            HandleCreated += delegate { UiDraw.ApplyFramelessStyle(Handle, dark); };
            cancel.Click += (sender, args) => { cancel.Enabled = false; stop.Cancel(); };
            FormClosing += (sender, args) =>
            {
                if (!finished) { args.Cancel = true; stop.Cancel(); }
            };
            Shown += async (sender, args) =>
            {
                try
                {
                    IProgress<InstallProgress> watch = new Progress<InstallProgress>(p => {
                        if (finished || stop.IsCancellationRequested || IsDisposed) return;
                        if (p.Total <= 0)
                        {
                            bar.Visible = false;
                            note.Text = p.Display;
                        }
                        else
                        {
                            int percent = (int)(100L * p.Completed / p.Total);
                            bar.Percent = percent;
                            bar.Visible = true;
                            note.Text = p.Display + "   " + percent + "%";
                        }
                    });
                    await Task.Run(() => Prepare(starter, requested, local, stop.Token, watch.Report));
                    finished = true;
                    DialogResult = DialogResult.OK;
                }
                catch (Exception error)
                {
                    finished = true;
                    if (!stop.IsCancellationRequested)
                        MessageBox.Show(this, Installer.FailureMessage(error), Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    DialogResult = DialogResult.Cancel;
                }
                finally { stop.Dispose(); }
            };
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            PaintBackdrop(this, e);
        }

        public void PaintBackdrop(Control child, PaintEventArgs e)
        {
            UiDraw.PaintHostBackdrop(this, child, e, ref backdrop, dark);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && backdrop != null) { backdrop.Dispose(); backdrop = null; }
            base.Dispose(disposing);
        }

        static byte[] ReadSmall(Stream input, long max, CancellationToken token)
        {
            using (var memory = new MemoryStream())
            {
                CopyBounded(input, memory, max, token);
                return memory.ToArray();
            }
        }

        static long CopyBounded(Stream input, Stream output, long max, CancellationToken token, Action<long> advanced = null)
        {
            byte[] buffer = new byte[65536];
            long length = 0;
            using (var active = CancellationTokenSource.CreateLinkedTokenSource(token))
            using (var stop = active.Token.Register(input.Dispose))
            {
                var timeout = TimeSpan.FromSeconds(90);
                active.CancelAfter(timeout);
                try
                {
                    int count;
                    while ((count = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        active.Token.ThrowIfCancellationRequested();
                        active.CancelAfter(timeout);
                        length += count;
                        if (length > max) throw new InvalidDataException("升级数据大小超出安全上限。");
                        output.Write(buffer, 0, count);
                        if (advanced != null) advanced(length);
                    }
                    active.Token.ThrowIfCancellationRequested();
                }
                catch (Exception)
                {
                    token.ThrowIfCancellationRequested();
                    if (active.IsCancellationRequested)
                        throw new TimeoutException("升级数据下载长时间没有响应，请检查网络后重试。");
                    throw;
                }
            }
            return length;
        }

        public sealed class ChannelInfo : BuildIdentity
        {
            public string repo { get; set; }
            public UpgradeData upgrade_data { get; set; }
        }

        public sealed class UpgradeData : BuildIdentity
        {
            public string sha256 { get; set; }
            public long size_bytes { get; set; }
            public string catalog_sha256 { get; set; }
            public string core_sha256 { get; set; }
        }

        internal static bool IsHash(string value) { return Regex.IsMatch(value ?? "", @"\A[0-9a-fA-F]{64}\z"); }
        static bool Same(string a, string b) { return String.Equals(a, b, StringComparison.OrdinalIgnoreCase); }

        static T Decode<T>(byte[] payload)
        {
            return new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 }
                .Deserialize<T>(new System.Text.UTF8Encoding(false, true).GetString(payload).TrimStart('\uFEFF'));
        }

        static void FromOfficial(HttpClient network, string url, string host, CancellationToken token, Action<Stream> use)
        {
            Uri endpoint = new Uri(url);
            for (int hop = 0; hop < 6; hop++)
            {
                bool allowedHost = String.Equals(endpoint.Host, host, StringComparison.OrdinalIgnoreCase) ||
                    (String.Equals(host, "github.com", StringComparison.OrdinalIgnoreCase) &&
                     (String.Equals(endpoint.Host, "release-assets.githubusercontent.com", StringComparison.OrdinalIgnoreCase) ||
                      String.Equals(endpoint.Host, "objects.githubusercontent.com", StringComparison.OrdinalIgnoreCase)));
                if (!String.Equals(endpoint.Scheme, "https", StringComparison.OrdinalIgnoreCase) ||
                    !endpoint.IsDefaultPort || endpoint.UserInfo.Length != 0 || !allowedHost)
                    throw new IOException("升级数据下载跳转到非官方来源。");
                using (var response = network.GetAsync(endpoint, HttpCompletionOption.ResponseHeadersRead, token).GetAwaiter().GetResult())
                {
                    if ((int)response.StatusCode >= 300 && (int)response.StatusCode < 400)
                    {
                        if (response.Headers.Location == null) throw new IOException("升级数据下载跳转缺少地址。");
                        endpoint = new Uri(endpoint, response.Headers.Location);
                        continue;
                    }
                    response.EnsureSuccessStatusCode();
                    using (var input = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                    using (var cancel = token.Register(input.Dispose)) use(input);
                    return;
                }
            }
            throw new IOException("官方升级数据下载跳转次数过多。");
        }

        static void Prepare(string starter, UpgradeData requested, string local, CancellationToken user, Action<InstallProgress> progress)
        {
            const string repo = "Wunsch2048/Formloom";
            string version = requested.Key;
            string tag = "v" + requested.version;
            string name = "formloom-upgrade-data-v" + version + ".zip";
            string temp = Path.Combine(starter, "upgrade-data-" + Guid.NewGuid().ToString("N") + ".tmp");
            using (var bounded = CancellationTokenSource.CreateLinkedTokenSource(user))
            using (var network = new HttpClient(new HttpClientHandler { UseDefaultCredentials = false, AllowAutoRedirect = false }))
            {
                bounded.CancelAfter(TimeSpan.FromMinutes(10));
                var token = bounded.Token;
                network.DefaultRequestHeaders.UserAgent.ParseAdd("Formloom-Upgrade/1.5");
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                try
                {
                    ChannelInfo channel = null;
#if FORMLOOM_UPGRADE_QA
                    string fixture = Environment.GetEnvironmentVariable("FORMLOOM_UPGRADE_QA_DATA");
                    if (String.IsNullOrEmpty(local) && !String.IsNullOrEmpty(fixture)) local = Path.Combine(fixture, "manifest.json");
#endif
                    if (!String.IsNullOrEmpty(local))
                    {
                        if (!Path.IsPathRooted(local)) throw new IOException("预览清单必须是绝对路径。");
                        Installer.CheckAncestors(Path.GetDirectoryName(local));
                        Installer.NoLink(local);
                        using (var file = File.OpenRead(local))
                            channel = Decode<ChannelInfo>(ReadSmall(file, 1024 * 1024, token));
                    }
                    else FromOfficial(network, Channel, "raw.githubusercontent.com", token,
                        stream => channel = Decode<ChannelInfo>(ReadSmall(stream, 1024 * 1024, token)));
                    var asset = channel == null ? null : channel.upgrade_data;
                    if (channel != null && asset != null && asset.Explicit &&
                        (!channel.Explicit || channel.Compare(asset) != 0))
                        throw new InvalidDataException("升级渠道外层与载荷身份不同。");
                    if (channel != null && channel.repo == repo && asset != null &&
                        (asset.Compare(requested) != 0 || requested.sha256 == null && asset.Explicit ||
                         requested.sha256 != null && (!Same(requested.sha256, asset.sha256) ||
                             !Same(requested.catalog_sha256, asset.catalog_sha256) || !Same(requested.core_sha256, asset.core_sha256))))
                        throw new InvalidDataException("桌面选择的版本与升级渠道暂不一致。原入口和数据未更改。请关闭向导后重新检查更新，或使用官方完整安装包。");
                    if (channel == null || channel.repo != repo || asset == null ||
                        asset.size_bytes <= 0 || asset.size_bytes > MaxPackage ||
                        !IsHash(asset.sha256) || asset.Explicit && (!IsHash(asset.catalog_sha256) || !IsHash(asset.core_sha256)))
                        throw new InvalidDataException("官方渠道没有与所选版本相符的升级数据。可使用 Windows 完整安装包。");
                    using (var output = new FileStream(temp, FileMode.CreateNew))
                    {
                        var downloaded = InstallProgress.Stage(progress, "正在下载 v" + version + " 升级包", asset.size_bytes);
                        Action<Stream> copy = input =>
                        {
                            if (CopyBounded(input, output, asset.size_bytes, token, downloaded) != asset.size_bytes)
                                throw new InvalidDataException("升级数据下载不完整。");
                        };
                        if (!String.IsNullOrEmpty(local))
                        {
                            string payload = Path.Combine(Path.GetDirectoryName(local), name);
                            Installer.NoLink(payload);
                            using (var input = File.OpenRead(payload)) copy(input);
                        }
                        else FromOfficial(network, "https://github.com/" + repo + "/releases/download/" + tag + "/" + name,
                            "github.com", token, copy);
                    }
                    Verify(temp, asset.sha256, progress, token);
                    Unpack(temp, starter, asset, token, progress);
                }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
        }

        static void Verify(string path, string expected, Action<InstallProgress> progress, CancellationToken token)
        {
            var verified = InstallProgress.Stage(progress, "正在校验升级数据", new FileInfo(path).Length);
            if (!Installer.HashFile(path, token, verified).Equals(expected, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("升级数据 SHA-256 校验失败。旧版程序和入口保持原样。");
        }

        static void Unpack(string path, string starter, UpgradeData asset, CancellationToken token, Action<InstallProgress> progress)
        {
            const string manifest = "manifest.json";
            const string catalog = "FILES.json";
            string coreName = "formloom-app-core-v" + asset.Key + ".zip";
            using (var zip = ZipFile.OpenRead(path))
            {
                if (zip.Entries.Count != 3 || !new HashSet<string>(new[] { manifest, catalog, coreName },
                    StringComparer.Ordinal).SetEquals(zip.Entries.Select(e => e.FullName)))
                    throw new InvalidDataException("升级数据包成员清单有误。");
                var metadata = zip.GetEntry(manifest);
                ReleaseManifest data;
                using (var input = metadata.Open()) data = Decode<ReleaseManifest>(ReadSmall(input, 1024 * 1024, token));
                var core = data == null ? null : data.Core();
                if (core == null || data.repo != "Wunsch2048/Formloom" || core.Compare(asset) != 0 ||
                    core.Explicit != asset.Explicit || core.size_bytes != zip.GetEntry(coreName).Length ||
                    !IsHash(core.sha256) || (asset.Explicit && (!Same(core.sha256, asset.core_sha256) ||
                        !Same(core.catalog_sha256, asset.catalog_sha256))))
                    throw new InvalidDataException("升级数据包核心组件清单有误。");
                if (asset.Explicit)
                {
                    using (var input = zip.GetEntry(catalog).Open())
                    using (var hash = System.Security.Cryptography.SHA256.Create())
                    {
                        byte[] bytes = ReadSmall(input, 12 * 1024 * 1024, token);
                        if (!Same(BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", ""), asset.catalog_sha256))
                            throw new InvalidDataException("升级数据包的文件清单指纹不一致。");
                    }
                }
                foreach (string name in new[] { coreName, catalog, manifest })
                {
                    string dest = Path.Combine(starter, name);
                    string staged = dest + "." + Guid.NewGuid().ToString("N") + ".tmp";
                    try
                    {
                        long limit = name == coreName ? MaxPackage : (name == catalog ? 12 * 1024 * 1024 : 1024 * 1024);
                        using (var input = zip.GetEntry(name).Open())
                        using (var output = new FileStream(staged, FileMode.CreateNew))
                            CopyBounded(input, output, limit, token, InstallProgress.Stage(progress,
                                name == coreName ? "正在解包织形程序" : "正在解包升级清单", zip.GetEntry(name).Length));
                        if (name == coreName) Verify(staged, core.sha256, progress, token);
                        if (File.Exists(dest) && (File.GetAttributes(dest) & FileAttributes.ReparsePoint) != 0)
                            throw new IOException("升级缓存路径不能为链接。");
                        Installer.PromoteFile(staged, dest);
                    }
                    finally { if (File.Exists(staged)) File.Delete(staged); }
                }
            }
        }
    }
}
