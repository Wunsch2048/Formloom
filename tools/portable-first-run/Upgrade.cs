using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace Formloom.Portable
{
    internal static class Upgrade
    {
        static string Version;
        static string Title { get { return Version == null ? "织形 · 升级" : "织形 · 升级至 " + Version; } }

        [STAThread]
        static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                if (args.Length != 0)
                {
                    Program.SelectedInstallMode = Program.ParseInstallMode(args[args.Length - 1]);
                    if (Program.SelectedInstallMode != null) args = args.Take(args.Length - 1).ToArray();
                }
                string sourceArg = args.Length >= 2 ? Installer.StripVerbatimPrefix(args[1]) : null;
                bool downloaded = (args.Length == 2 || args.Length == 7) &&
                    BuildIdentity.ValidVersion(args[0]) && Path.IsPathRooted(sourceArg);
                if (args.Length != 0 && !downloaded) throw new ArgumentException("升级版本参数无效。");
                ReleaseModule core = downloaded ? null : EmbeddedCore();
                var target = downloaded ? new PayloadWindow.UpgradeData { version = args[0] } : null;
                if (args.Length == 7)
                {
                    int build;
                    if (!Int32.TryParse(args[3], out build) || !PayloadWindow.IsHash(args[4]) ||
                        (args[5] == "-") != (args[6] == "-") ||
                        (args[5] != "-" && (!PayloadWindow.IsHash(args[5]) || !PayloadWindow.IsHash(args[6]))))
                        throw new ArgumentException("升级包指纹或构建号无效。");
                    target.channel = args[2]; target.build = build; target.sha256 = args[4];
                    target.catalog_sha256 = args[5] == "-" ? null : args[5];
                    target.core_sha256 = args[6] == "-" ? null : args[6];
                }
                BuildIdentity selected = downloaded ? (BuildIdentity)target : core;
                selected.Check();
                Version = selected.Key;
                string profile = Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string roaming = Environment.GetEnvironmentVariable("APPDATA") ??
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                string sharedData = Program.DataRoot();
                string launcher = Path.Combine(roaming, "Microsoft", "Windows", "Start Menu", "Programs", "织形.lnk");
                bool first;
                using (var gate = new Mutex(true, @"Local\Formloom.Upgrade." + Version, out first))
                {
                    if (!first) throw new IOException("织形升级向导已经打开。");
                    string old = downloaded ? Installed(sourceArg) : ChooseSource(sharedData, launcher);
                    if (old == null) return 0;
                    RequireStandardSource(old);
                    var installed = BuildIdentity.ReadApp(old);
                    if (installed != null && (selected.Compare(installed) < 0 ||
                        (installed.Channel == "stable" && selected.Channel == "preview")))
                        throw new IOException("目标构建低于当前安装，或正式版不接收预览构建。");
                    string home = Path.Combine(profile, "FormloomHost", "Versions");
                    string versionFolder = Path.Combine(home, Version);
                    Program.BundleRoot = Path.Combine(profile, "FormloomHost", "UpgradePayload", Version);
                    Program.IsUpgrade = true;
                    Program.UpgradeSource = old;
                    Program.UpgradeFolder = parent => Path.Combine(parent, "Formloom-" + Version, "app");
                    Program.ValidateUpgradeFolder = folder =>
                    {
                        CheckPath(folder);
                        if (Contains(old, folder) || Contains(folder, old) ||
                            Contains(sharedData, folder) || Contains(folder, sharedData))
                            throw new IOException("新版程序目录必须独立于旧程序和数据。");
                    };
                    string starter = Path.Combine(Program.BundleRoot, "starter");
                    CheckPath(starter);
                    Installer.EnsureWritableDirectory(starter, "升级缓存目录");
                    Directory.CreateDirectory(starter);
                    if (downloaded)
                    {
                        string local = installed != null && installed.Channel == "preview"
                            ? Environment.GetEnvironmentVariable("FORMLOOM_PREVIEW_MANIFEST") : null;
                        if (selected.Channel == "preview" && String.IsNullOrWhiteSpace(local))
                            throw new IOException("预览升级只接受显式配置的本地预览清单。");
                        using (var loader = new PayloadWindow(starter, target, local))
                            if (loader.ShowDialog() != DialogResult.OK) return 0;
                    }
                    else
                    {
                        foreach (string name in new [] { "FILES.json", "manifest.json", core.asset_name })
                            CopyResource(name, Path.Combine(starter, name));
                    }
                    var installer = new Installer(Program.BundleRoot, old);
                    installer.CheckUpgrade(old, CancellationToken.None);
                    if (Program.HasWebView() && installer.AlreadyVerified(old, CancellationToken.None) &&
                        (Program.SelectedInstallMode == null ||
                            Program.SelectedInstallMode == Program.InstallMode(sharedData)))
                    {
                        MessageBox.Show("该版本已安装且组件齐全。请从原入口打开织形。", Title);
                        return 0;
                    }
                    string app = Path.Combine(versionFolder, "app");
                    // A damaged install may already occupy the default home of this version.
                    // Prepare a separate copy before touching its shortcut.
                    if (Contains(app, old) || Contains(old, app))
                        app = Path.Combine(home, Version + "-repair", "app");
                    Program.CommitUpgrade = (folder, selectedData) => Finish(installer, folder, launcher, old, sharedData, selectedData);
                    Application.Run(new Wizard(installer, app) { Text = Title });
                }
                return 0;
            }
            catch (Exception error)
            {
                MessageBox.Show(Installer.FailureMessage(error), Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        // Current upgrade payloads carry one CUDA catalog. Never turn a Vulkan
        // installation into a CUDA-only installation via the legacy shortcut.
        internal static void RequireStandardSource(string app)
        {
            string marker = Path.Combine(app, "engine-profile.json");
            Installer.NoLink(marker);
            if (File.Exists(marker) || Directory.Exists(Path.Combine(app, "service", "unified", "portrait-vulkan")) ||
                Directory.Exists(Path.Combine(app, "service", "unified", "mark-vulkan")))
                throw new InvalidDataException("当前使用通用引擎，请用新版双引擎安装向导升级并选择通用引擎。");
        }

        static ReleaseModule EmbeddedCore()
        {
            ReleaseManifest metadata;
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("manifest.json"))
            using (var reader = new StreamReader(stream))
                metadata = new JavaScriptSerializer().Deserialize<ReleaseManifest>(reader.ReadToEnd());
            if (metadata == null)
                throw new InvalidDataException("升级器内的版本信息不完整。");
            return metadata.Core();
        }

        static bool Contains(string parent, string child)
        {
            string root = Path.GetFullPath(parent).TrimEnd('\\', '/');
            string path = Path.GetFullPath(child).TrimEnd('\\', '/');
            return path.Equals(root, StringComparison.OrdinalIgnoreCase) ||
                path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase);
        }

        static void CheckPath(string path)
        {
            for (var current = new DirectoryInfo(path); current != null; current = current.Parent)
            {
                if ((Directory.Exists(current.FullName) || File.Exists(current.FullName)) &&
                    Installer.IsReparseLink(current.FullName))
                    throw new IOException("升级路径不能包含重解析点：" + current.FullName);
            }
        }

        static string Installed(string path)
        {
            path = Installer.StripVerbatimPrefix(path);
            if (String.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path)) return null;
            string root = Path.GetFullPath(path);
            foreach (string candidate in new [] { root, Path.Combine(root, "app"), Path.Combine(root, "Formloom-Components", "app") })
                if (Program.LooksLikeProduct(candidate) ||
                    (File.Exists(Path.Combine(candidate, "FILES.json")) &&
                        (File.Exists(Path.Combine(candidate, "Formloom.exe")) ||
                            Directory.Exists(Path.Combine(candidate, "service")))))
                {
                    CheckPath(candidate);
                    return candidate;
                }
            if (File.Exists(Path.Combine(root, "starter", "Formloom.Setup.exe")))
            {
                string receipt = Path.Combine(Program.DataRoot(), "portable-first-run", Program.Fingerprint(root) + ".txt");
                var info = new FileInfo(receipt);
                if (info.Exists && info.Length <= 4096 && !Installer.IsReparseLink(receipt))
                {
                    string outside = Installer.StripVerbatimPrefix(File.ReadAllText(receipt).Trim());
                    if (Path.IsPathRooted(outside) && Program.LooksLikeProduct(outside))
                    {
                        CheckPath(outside);
                        return Path.GetFullPath(outside);
                    }
                }
            }
            return null;
        }

        static string ChooseSource(string data, string launcher)
        {
            var candidates = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Action<string> add = path =>
            {
                try { string app = Installed(path); if (app != null) candidates.Add(app); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                catch (ArgumentException) { }
            };
            string remembered = Path.Combine(data, "portable-first-run");
            if (Directory.Exists(remembered))
            {
                CheckPath(remembered);
                foreach (var file in new DirectoryInfo(remembered).EnumerateFiles("*.txt").Take(256))
                {
                    if (file.Length > 4096 || ((file.Attributes & FileAttributes.ReparsePoint) != 0 && Installer.IsReparseLink(file.FullName))) continue;
                    add(File.ReadAllText(file.FullName).Trim());
                }
            }
            string target = ReadShortcut(launcher);
            if (target != null && Path.IsPathRooted(target)) add(Path.GetDirectoryName(target));
            add(Application.StartupPath);
            if (candidates.Count == 1) return candidates.Single();
            if (candidates.Count > 1)
            {
                using (var picker = new SourcePickerWindow(Title, candidates.OrderBy(x => x).ToArray()))
                    return picker.ShowDialog() == DialogResult.OK ? picker.SelectedPath : null;
            }
            using (var folder = new FolderBrowserDialog { Description = "选择原来打开织形的目录，或旧版组件目录",
                ShowNewFolderButton = false })
            {
                if (folder.ShowDialog() != DialogResult.OK) return null;
                string result = Installed(folder.SelectedPath);
                if (result == null) throw new IOException("此目录未找到完整安装的织形。若组件存在别处，请选择实际组件目录。");
                return result;
            }
        }

        static dynamic Shortcut(string file)
        {
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            return shell.CreateShortcut(file);
        }

        static string ReadShortcut(string file)
        {
            if (!File.Exists(file)) return null;
            CheckPath(file);
            return (string)Shortcut(file).TargetPath;
        }

        static void Finish(Installer installer, string app, string launcher, string old, string originalData, string selectedData)
        {
            Program.ValidateUpgradeFolder(app);
            if (!String.Equals(Program.DataRoot(), originalData, StringComparison.OrdinalIgnoreCase))
                throw new IOException("数据目录已在其他窗口更改。请重新打开升级向导。");
            string moveTo = null;
            if (!String.Equals(selectedData, originalData, StringComparison.OrdinalIgnoreCase))
            {
                if (!String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FORMLOOM_DATA_ROOT")))
                    throw new IOException("当前数据目录由启动环境指定。");
                CheckPath(selectedData);
                string oldBundle = Path.Combine(Path.GetDirectoryName(old), "starter", "Formloom.Setup.exe");
                string protectedOld = File.Exists(oldBundle) ? Path.GetDirectoryName(old) : old;
                foreach (string root in new [] { protectedOld, app, originalData, Program.BundleRoot })
                    if (Contains(root, selectedData) || Contains(selectedData, root))
                        throw new IOException("请在程序目录和原数据目录之外选择独立的空文件夹。");
                if (Directory.Exists(selectedData) && Directory.EnumerateFileSystemEntries(selectedData).Any())
                    throw new IOException("所选数据目录已有内容，请选择空文件夹。");
                Installer.EnsureWritableDirectory(selectedData, "数据目录");
                moveTo = selectedData;
            }
            if (!Program.HasWebView() || !installer.TryReady(app, false, CancellationToken.None))
                throw new IOException("新版组件未通过校验。请回到向导重新准备。");
            string prior = ReadShortcut(launcher);
            string exe = Path.Combine(app, "Formloom.exe");
            string readyHash = Installer.HashFile(exe, CancellationToken.None);
            if (prior != null && !prior.Equals(exe, StringComparison.OrdinalIgnoreCase) &&
                (!Path.IsPathRooted(prior) || !String.Equals(Installed(Path.GetDirectoryName(prior)), old,
                    StringComparison.OrdinalIgnoreCase)))
                throw new IOException("「织形」开始菜单入口指向另一个程序。请先从开始菜单确认对应版本。");
            string menu = Path.GetDirectoryName(launcher);
            CheckPath(menu);
            Installer.EnsureWritableDirectory(menu, "开始菜单目录");
            Directory.CreateDirectory(menu);
            string temporary = Path.Combine(menu, "Formloom-" + Guid.NewGuid().ToString("N") + ".lnk");
            string backup = Path.Combine(menu, "织形（上一版本）.lnk");
            string modeFlag = Path.Combine(originalData, "install-mode.txt");
            bool hadModeFlag = false;
            string priorMode = null;
            bool modeWritten = false;
            try
            {
                if (Program.SelectedInstallMode != null)
                {
                    if (!String.Equals(Path.GetFullPath(Program.DataRoot()), Path.GetFullPath(originalData),
                        StringComparison.OrdinalIgnoreCase))
                        throw new IOException("数据目录已在其他窗口更改。请重新打开升级向导。");
                    Installer.NoLink(modeFlag);
                    hadModeFlag = File.Exists(modeFlag);
                    priorMode = Program.InstallMode(originalData);
                    if (priorMode != Program.SelectedInstallMode)
                    {
                        Program.SaveInstallMode(originalData, Program.SelectedInstallMode);
                        modeWritten = true;
                    }
                }
                dynamic link = Shortcut(temporary);
                link.TargetPath = exe;
                link.WorkingDirectory = app;
                link.Save();
                WaitForStartup(exe, moveTo);
                if (!String.Equals(readyHash, Installer.HashFile(exe, CancellationToken.None), StringComparison.Ordinal) ||
                    !installer.TryReady(app, false, CancellationToken.None))
                    throw new IOException("启动过程中程序身份或文件已变化，未切换开始菜单入口。");
                if (!String.Equals(prior, ReadShortcut(launcher), StringComparison.OrdinalIgnoreCase))
                    throw new IOException("开始菜单入口在升级期间被修改，未切换入口。新版已打开。");
                Installer.PromoteFile(temporary, launcher, File.Exists(launcher) ? backup : null);
            }
            catch
            {
                if (modeWritten)
                {
                    try
                    {
                        if (hadModeFlag) Program.SaveInstallMode(originalData, priorMode);
                        else if (File.Exists(modeFlag) && !Installer.IsReparseLink(modeFlag))
                            File.Delete(modeFlag);
                    }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
                throw;
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }

        static void WaitForStartup(string exe, string moveTo)
        {
            string data = Program.DataRoot();
            if (!Directory.Exists(data)) throw new IOException("原数据目录不可用，请先恢复原位置。");
            string serviceLock = Path.Combine(data, "service.lock");
            CheckPath(serviceLock);
            using (var handle = new FileStream(serviceLock, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite))
            {
                try { handle.Lock(0, 1); handle.Unlock(0, 1); }
                catch (IOException) { throw new IOException("原数据正在使用。请先保存并关闭旧版织形，再点击切换。"); }
            }

            string nonce = Guid.NewGuid().ToString("N");
            using (var ready = new NamedPipeServerStream("Formloom.Upgrade." + nonce, PipeDirection.In,
                1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
            {
                var start = new ProcessStartInfo(exe) { WorkingDirectory = Path.GetDirectoryName(exe), UseShellExecute = false };
                start.EnvironmentVariables["FORMLOOM_UPGRADE_NONCE"] = nonce;
                start.EnvironmentVariables.Remove("FORMLOOM_UPGRADE_DATA_TARGET");
                if (moveTo != null) start.EnvironmentVariables["FORMLOOM_UPGRADE_DATA_TARGET"] = moveTo;
                start.EnvironmentVariables.Remove("FORMLOOM_SERVICE_ROOT");
                Program.ConfigureWebView(start);
                var connecting = ready.BeginWaitForConnection(null, null);
                using (var product = Process.Start(start))
                {
                    try
                    {
                        var timer = Stopwatch.StartNew();
                        while (!connecting.AsyncWaitHandle.WaitOne(200))
                        {
                            if (product.HasExited) throw new IOException("新版未能启动，开始菜单入口仍指向原版。");
                            if (timer.Elapsed >= TimeSpan.FromSeconds(105))
                                throw new IOException("新版未及时确认工程库可用，开始菜单入口仍指向原版。");
                        }
                        ready.EndWaitForConnection(connecting);
                        var pid = new byte[4];
                        var reading = ready.BeginRead(pid, 0, pid.Length, null, null);
                        if (!reading.AsyncWaitHandle.WaitOne(2000) || ready.EndRead(reading) != pid.Length ||
                            BitConverter.ToInt32(pid, 0) != product.Id || product.HasExited)
                            throw new IOException("新版启动回执不完整，未切换开始菜单入口。");
                    }
                    catch
                    {
                        try
                        {
                            if (!product.HasExited)
                            {
                                product.CloseMainWindow();
                                if (!product.WaitForExit(3000) && !product.HasExited)
                                {
                                    product.Kill();
                                    product.WaitForExit(3000);
                                }
                            }
                        }
                        catch (InvalidOperationException) { }
                        catch (System.ComponentModel.Win32Exception) { }
                        throw;
                    }
                }
            }
        }

        static void CopyResource(string name, string destination)
        {
            CheckPath(destination);
            string temp = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
                using (var output = new FileStream(temp, FileMode.CreateNew))
                    input.CopyTo(output);
                Installer.PromoteFile(temp, destination);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
    }

    internal sealed class SourcePickerWindow : Form, IBackdropHost
    {
        readonly bool dark;
        readonly ListBox list;
        readonly List<IDisposable> ownedResources = new List<IDisposable>();
        Bitmap backdrop;

        T Track<T>(T resource) where T : IDisposable
        {
            if (resource != null) ownedResources.Add(resource);
            return resource;
        }

        internal string SelectedPath { get { return list.SelectedItem as string; } }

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

        internal SourcePickerWindow(string title, string[] items)
        {
            dark = UiDraw.IsDark();
            Color accent = UiDraw.AccentColor(dark);
            Color paper = dark ? Color.FromArgb(10, 10, 13) : Color.FromArgb(244, 245, 247);
            Color ink = dark ? Color.FromArgb(244, 245, 248) : Color.FromArgb(17, 19, 24);
            Color muted = dark ? Color.FromArgb(154, 162, 176) : Color.FromArgb(88, 96, 110);
            Color shellFill = dark ? Color.FromArgb(16, 17, 22) : Color.White;
            Color cardFill = dark ? Color.FromArgb(21, 22, 28) : Color.FromArgb(248, 249, 251);
            Color stroke = dark ? Color.FromArgb(36, 255, 255, 255) : Color.FromArgb(28, 17, 19, 24);
            Color selFill = dark
                ? Color.FromArgb(255, Math.Min(255, 24 + accent.R / 9), Math.Min(255, 25 + accent.G / 9), Math.Min(255, 30 + accent.B / 9))
                : Color.FromArgb(255, Math.Max(238, 255 - (255 - accent.R) / 14), Math.Max(238, 255 - (255 - accent.G) / 14), Math.Max(238, 255 - (255 - accent.B) / 14));

            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

            Text = title;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = Track(new Font("Microsoft YaHei UI", 9.5F));
            BackColor = paper;
            ForeColor = ink;
            ClientSize = UiDraw.CompactDialogSize(680, 440);
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            try
            {
                Icon appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (appIcon != null) Icon = Track(appIcon);
            }
            catch (ArgumentException) { }

            var stage = new PageLayout { Dock = DockStyle.Fill, ColumnCount = 3, RowCount = 3, Margin = Padding.Empty };
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 22));
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            stage.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 22));
            stage.RowStyles.Add(new RowStyle(SizeType.Absolute, 8));
            stage.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            stage.RowStyles.Add(new RowStyle(SizeType.Absolute, 22));
            Controls.Add(stage);
            Controls.Add(UiDraw.CreateTitleBar(this, dark, false, "FORMLOOM · UPGRADE"));
            stage.BringToFront();

            var shell = new RoundedCard(shellFill, stroke, 16f)
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(26, 20, 26, 18),
                Margin = Padding.Empty
            };
            stage.Controls.Add(shell, 1, 1);

            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                BackColor = shellFill,
                ColumnCount = 1,
                RowCount = 4,
                Margin = Padding.Empty
            };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 36));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 54));
            shell.Controls.Add(layout);

            var heading = new PageLabel
            {
                Dock = DockStyle.Fill,
                Text = "选择要升级的旧版织形",
                Font = Track(new Font("Microsoft YaHei UI", 14.5F, FontStyle.Bold)),
                ForeColor = ink,
                TextAlign = ContentAlignment.MiddleLeft
            };
            var hint = new PageLabel
            {
                Dock = DockStyle.Fill,
                Text = "检测到本机存在多个织形安装目录，请选择本次需要升级的旧版：",
                Font = Track(new Font("Microsoft YaHei UI", 8.8F)),
                ForeColor = muted,
                TextAlign = ContentAlignment.MiddleLeft
            };

            var listCard = new RoundedCard(cardFill, stroke, 12f)
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(8, 8, 8, 8),
                Margin = new Padding(0, 6, 0, 0)
            };
            list = new ListBox
            {
                Dock = DockStyle.Fill,
                BorderStyle = BorderStyle.None,
                BackColor = cardFill,
                ForeColor = ink,
                DrawMode = DrawMode.OwnerDrawFixed,
                ItemHeight = 40,
                IntegralHeight = false,
                Font = Track(new Font("Microsoft YaHei UI", 9.2F))
            };
            list.Items.AddRange(items);
            if (list.Items.Count > 0) list.SelectedIndex = 0;
            list.DrawItem += (sender, e) =>
            {
                if (e.Index < 0) return;
                bool selected = (e.State & DrawItemState.Selected) != 0;
                e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                using (var bg = new SolidBrush(cardFill))
                    e.Graphics.FillRectangle(bg, e.Bounds);
                var itemRect = new RectangleF(e.Bounds.X + 2f, e.Bounds.Y + 3f, e.Bounds.Width - 4f, e.Bounds.Height - 6f);
                if (selected)
                {
                    using (var path = UiDraw.RoundRect(itemRect, 9f))
                    using (var br = new SolidBrush(selFill))
                    using (var pen = new Pen(accent, 1.3f))
                    {
                        e.Graphics.FillPath(br, path);
                        e.Graphics.DrawPath(pen, path);
                    }
                    using (var dot = new SolidBrush(accent))
                        e.Graphics.FillEllipse(dot, itemRect.X + 12f, itemRect.Y + (itemRect.Height - 7f) / 2f, 7f, 7f);
                }
                else
                {
                    Color ring = dark ? Color.FromArgb(72, 255, 255, 255) : Color.FromArgb(72, 17, 19, 24);
                    using (var pen = new Pen(ring, 1.2f))
                        e.Graphics.DrawEllipse(pen, itemRect.X + 12f, itemRect.Y + (itemRect.Height - 7f) / 2f, 7f, 7f);
                }
                var textBounds = new Rectangle(e.Bounds.X + 30, e.Bounds.Y, e.Bounds.Width - 40, e.Bounds.Height);
                TextRenderer.DrawText(e.Graphics, list.Items[e.Index].ToString(), list.Font, textBounds, ink,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.PathEllipsis | TextFormatFlags.NoPrefix);
            };
            listCard.Controls.Add(list);

            var actions = new PageActions
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false,
                Padding = new Padding(0, 14, 0, 0),
                Margin = Padding.Empty
            };
            var next = new PillButton(dark, "使用所选旧版", true)
            {
                Font = Track(new Font("Microsoft YaHei UI", 9.4F, FontStyle.Bold)),
                Size = new Size(148, 38),
                Margin = new Padding(10, 0, 0, 0),
                Enabled = list.SelectedIndex >= 0
            };
            var cancel = new PillButton(dark, "取消")
            {
                Font = Track(new Font("Microsoft YaHei UI", 9.2F)),
                Size = new Size(88, 38),
                Margin = Padding.Empty
            };
            actions.Controls.Add(next);
            actions.Controls.Add(cancel);

            layout.Controls.Add(heading, 0, 0);
            layout.Controls.Add(hint, 0, 1);
            layout.Controls.Add(listCard, 0, 2);
            layout.Controls.Add(actions, 0, 3);

            list.SelectedIndexChanged += (sender, args) => next.Enabled = list.SelectedIndex >= 0;
            list.DoubleClick += (sender, args) => { if (list.SelectedIndex >= 0) DialogResult = DialogResult.OK; };
            next.Click += (sender, args) => { if (list.SelectedIndex >= 0) DialogResult = DialogResult.OK; };
            cancel.Click += (sender, args) => { DialogResult = DialogResult.Cancel; };
            HandleCreated += delegate { UiDraw.ApplyFramelessStyle(Handle, dark); };
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == Keys.Escape)
            {
                DialogResult = DialogResult.Cancel;
                return true;
            }
            if (keyData == Keys.Enter && list.SelectedIndex >= 0)
            {
                DialogResult = DialogResult.OK;
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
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
            if (disposing)
            {
                if (backdrop != null) { backdrop.Dispose(); backdrop = null; }
                foreach (var res in ownedResources) res.Dispose();
                ownedResources.Clear();
            }
            base.Dispose(disposing);
        }
    }
}
