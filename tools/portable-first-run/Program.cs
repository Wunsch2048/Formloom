using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Formloom.Portable
{
    internal static class Program
    {
        internal const string Title = "织形 · 首次启动";
        const string RuntimeKey = @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
        const string FixedWebView = "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER";

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool GetBinaryTypeW(string path, out uint kind);
        internal static string BundleRoot;
        internal static int ExitCode;
        internal static bool IsUpgrade;
        internal static Action<string, string> CommitUpgrade;
        internal static Func<string, string> UpgradeFolder;
        internal static Action<string> ValidateUpgradeFolder;
        internal static string UpgradeSource;
        internal static string SelectedInstallMode;

        internal static string ParseInstallMode(string argument)
        {
            const string prefix = "--install-mode=";
            if (argument == null || !argument.StartsWith(prefix, StringComparison.Ordinal)) return null;
            var mode = argument.Substring(prefix.Length);
            if (mode != "full" && mode != "minimal" && mode != "handdraw") throw new ArgumentException("不支持此安装档位。");
            return mode;
        }

        internal static string InstallMode(string data)
        {
            var flag = Path.Combine(data, "install-mode.txt");
            Installer.NoLink(flag);
            if (!File.Exists(flag)) return "full";
            Installer.CheckAncestors(data);
            if (new FileInfo(flag).Length > 32) throw new IOException("安装档位记录无效。");
            var value = File.ReadAllText(flag, Encoding.UTF8).Trim();
            if (value != "full" && value != "minimal" && value != "handdraw") throw new IOException("安装档位记录无效。");
            return value;
        }

        internal static void SaveInstallMode(string data, string mode)
        {
            if (mode != "full" && mode != "minimal" && mode != "handdraw") throw new ArgumentException("不支持此安装档位。");
            Installer.CheckAncestors(data);
            if (InstallMode(data) == mode) return;
            Directory.CreateDirectory(data);
            var flag = Path.Combine(data, "install-mode.txt");
            var temp = flag + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, mode + "\n", new UTF8Encoding(false));
                Installer.PromoteFile(temp, flag);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        [STAThread]
        static int Main(string[] args)
        {
            if (args.Length == 2 && args[0] == "--probe-engine") return EngineProbe.RunChild(args[1]);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                BundleRoot = Directory.GetParent(Application.StartupPath).FullName;
                if (!String.Equals(Environment.GetEnvironmentVariable("FORMLOOM_ALLOW_TEMP_BUNDLE"), "1", StringComparison.Ordinal)
                    && Installer.IsTemporaryArchivePath(
                        BundleRoot,
                        Path.GetTempPath(),
                        Environment.GetEnvironmentVariable("TEMP"),
                        Environment.GetEnvironmentVariable("TMP"),
                        Path.Combine(LocalData, "Temp")))
                {
                    MessageBox.Show(
                        "检测到织形正从系统临时目录或压缩包预览窗口运行。\n\n请先关闭此窗口，将整个安装包完整解压到普通文件夹（例如 D:\\Formloom），再双击里面的 Formloom.exe 打开。",
                        "织形 · 请先解压后再运行",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning);
                    return 0;
                }
                string id = Fingerprint(BundleRoot);
                DataRoot();
                if (args.Length == 1)
                {
                    string mode = ParseInstallMode(args[0]);
                    if (mode != null && CanChooseInstallMode()) SelectedInstallMode = mode;
                }
                bool first;
                using (var gate = new Mutex(true, @"Local\FormloomPortable." + id, out first))
                {
                    if (!first)
                    {
                        MessageBox.Show("这个便携版的启动引导已经打开。", Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                        return 0;
                    }
                    var installer = new Installer(BundleRoot);
                    string app = InitialFolder();
                    if (installer.HasEngineChoices)
                    {
                        try
                        {
                            var installed = installer.InstalledEngine(app);
                            if (installed != null) installer.SelectEngine(installed);
                        }
                        catch (IOException) { /* The wizard can choose a replacement location. */ }
                        catch (UnauthorizedAccessException) { }
                    }
                    bool ready = false;
                    if (LooksLikeProduct(app) && HasWebView())
                    {
                        try { ready = installer.TryReady(app, false, CancellationToken.None); }
                        catch (IOException) { /* The wizard can choose a replacement location. */ }
                        catch (UnauthorizedAccessException) { }
                    }
                    if (ready && !CanChooseInitialData() && SelectedInstallMode == null)
                        OpenProduct(app);
                    else
                        Application.Run(new Wizard(installer, app));
                }
                return ExitCode;
            }
            catch (Exception ex)
            {
                MessageBox.Show(Installer.FailureMessage(ex), Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        internal static string Fingerprint(string path)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(path).ToUpperInvariant())))
                    .Replace("-", "").Substring(0, 32);
        }

        static string LocalData
        {
            get { return Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); }
        }

        static string Locator { get { return Path.Combine(LocalData, "FormloomHost", "data-root.txt"); } }
        static string DefaultData { get { return LocalAbsolute(Path.Combine(LocalData, "Formloom")); } }
        static string SettingsFile { get { return Path.Combine(DataRoot(), "portable-first-run", Fingerprint(BundleRoot) + ".txt"); } }

        static string LocalAbsolute(string raw)
        {
            if (raw != null && raw.StartsWith(@"\\?\", StringComparison.Ordinal) && raw.Length > 5 && raw[5] == ':')
                raw = raw.Substring(4);
            if (String.IsNullOrWhiteSpace(raw) || raw.Length < 3 || raw[1] != ':'
                    || !Char.IsLetter(raw[0]) || (raw[2] != '\\' && raw[2] != '/')
                    || raw.IndexOfAny(new [] {'\r', '\n', '\0'}) >= 0
                    || raw.Split('\\', '/').Any(part => part == ".."))
                throw new IOException("数据目录需要本机磁盘上的绝对路径。");
            return Path.GetFullPath(raw);
        }

        internal static string DataRoot()
        {
            string environment = Environment.GetEnvironmentVariable("FORMLOOM_DATA_ROOT");
            if (!String.IsNullOrWhiteSpace(environment)) return LocalAbsolute(environment);
            if (File.Exists(Locator))
            {
                var info = new FileInfo(Locator);
                if (info.Length > 4096 || Installer.IsReparseLink(Locator))
                    throw new IOException("织形数据目录指向文件无效。");
                string configured = LocalAbsolute(new UTF8Encoding(false, true).GetString(File.ReadAllBytes(Locator)).Trim());
                if (!Directory.Exists(configured))
                    throw new IOException("已设置的数据目录不可用，请重新连接磁盘或还原原路径：" + configured);
                return configured;
            }
            if (Directory.Exists(Locator)) throw new IOException("织形数据目录指向文件无效。");
            return DefaultData;
        }

        internal static bool CanChooseInitialData()
        {
            if (!String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FORMLOOM_DATA_ROOT")) ||
                File.Exists(Locator)) return false;
            CheckAncestors(DefaultData);
            return !Directory.Exists(DefaultData) || !Directory.EnumerateFileSystemEntries(DefaultData)
                .Any(path => Path.GetFileName(path) != "portable-first-run");
        }

        internal static bool CanChooseInstallMode()
        {
            if (IsUpgrade) return true;
            string data = DataRoot();
            return !Directory.Exists(data) || !Directory.EnumerateFileSystemEntries(data)
                .Any(path => Path.GetFileName(path) != "portable-first-run");
        }

        static void CheckAncestors(string path)
        {
            for (var item = new DirectoryInfo(path); item != null; item = item.Parent)
            {
                try
                {
                    var attributes = File.GetAttributes(item.FullName);
                    if ((attributes & FileAttributes.ReparsePoint) != 0 && Installer.IsReparseLink(item.FullName))
                        throw new IOException("数据目录不能包含链接或联接。");
                    if ((attributes & FileAttributes.Directory) == 0)
                        throw new IOException("数据目录位置实际是文件。");
                }
                catch (DirectoryNotFoundException) { }
                catch (FileNotFoundException) { }
            }
        }

        static bool ContainsPath(string parent, string child)
        {
            parent = parent.TrimEnd('\\', '/');
            child = child.TrimEnd('\\', '/');
            return String.Equals(parent, child, StringComparison.OrdinalIgnoreCase) ||
                child.StartsWith(parent + "\\", StringComparison.OrdinalIgnoreCase);
        }

        static void ValidateDataTarget(string selected, string app, string current)
        {
            string pointerDir = Path.GetDirectoryName(Locator);
            string gameRoot = Path.Combine((Environment.GetEnvironmentVariable("SystemDrive") ?? "C:") + "\\", "XboxGames", "GameSave", "pgs");
            string pgsRoot = Path.Combine(LocalData, "Microsoft", "GameSaves", "pgs");
            foreach (string protectedPath in new [] { BundleRoot, app, current, pointerDir, gameRoot, pgsRoot })
                if (ContainsPath(protectedPath, selected) || ContainsPath(selected, protectedPath))
                    throw new IOException("请选择独立的空数据目录，不能与程序、游戏存档或原数据目录互相包含。");
            if (String.Equals(selected, Path.GetPathRoot(selected), StringComparison.OrdinalIgnoreCase))
                throw new IOException("请选磁盘内的空文件夹。");
            CheckAncestors(selected);
            CheckAncestors(pointerDir);
        }

        internal static void SaveInitialData(string requested, string app)
        {
            string current = DataRoot();
            string selected = LocalAbsolute(requested);
            if (String.Equals(selected.TrimEnd('\\', '/'), current.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase))
                return;
            if (!CanChooseInitialData())
                throw new IOException("已有织形数据。请重新打开向导并确认迁移。");
            ValidateDataTarget(selected, app, current);
            Installer.EnsureWritableDirectory(selected, "数据目录");
            string pointerDir = Path.GetDirectoryName(Locator);
            Installer.EnsureWritableDirectory(pointerDir, "配置目录");
            Directory.CreateDirectory(pointerDir);
            string lockPath = Path.Combine(pointerDir, "data-root.lock");
            if (File.Exists(lockPath) && Installer.IsReparseLink(lockPath))
                throw new IOException("数据目录设置锁不可用。");
            using (var gate = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite))
            {
                gate.Lock(0, 1);
                if (!CanChooseInitialData())
                    throw new IOException("另一窗口已创建数据。请重新打开织形。");
                if (Directory.Exists(selected) && Directory.EnumerateFileSystemEntries(selected).Any())
                    throw new IOException("所选数据目录已有内容。请选择一个空目录。");
                Directory.CreateDirectory(selected);
                var tmp = Locator + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    File.WriteAllText(tmp, selected + "\n", new UTF8Encoding(false));
                    Installer.PromoteFile(tmp, Locator);
                }
                catch (PathTooLongException)
                {
                    throw new IOException("目标路径太长。请选择离盘符更近的空文件夹。");
                }
                finally { if (File.Exists(tmp)) File.Delete(tmp); }
            }
        }

        internal static void MigrateSetupData(string original, string requested, string app)
        {
            if (!String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FORMLOOM_DATA_ROOT")))
                throw new IOException("数据目录由启动环境指定。");
            if (!String.Equals(original, DataRoot(), StringComparison.OrdinalIgnoreCase))
                throw new IOException("数据目录已在其他窗口更改。请重新打开向导。");
            var selected = LocalAbsolute(requested);
            ValidateDataTarget(selected, app, original);
            Installer.EnsureWritableDirectory(selected, "数据目录");
            string service = Path.Combine(app, "service");
            string python = Path.Combine(service, "deps", "python", "python.exe");
            string helper = Path.Combine(service, "unified", "service", "data_migration.py");
            if (!File.Exists(python) || !File.Exists(helper))
                throw new IOException("组件目录缺少数据迁移工具。请重新检查组件。");
            var start = new ProcessStartInfo(python) {
                WorkingDirectory = service, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8,
                Arguments = "-I -B -X utf8 \"" + helper + "\" migrate \"" + original.TrimEnd('\\', '/') +
                    "\" \"" + selected.TrimEnd('\\', '/') + "\" \"" + Locator + "\" \"" + app.TrimEnd('\\', '/') + "\""
            };
            using (var process = Process.Start(start))
            {
                var error = process.StandardError.ReadToEnd().Trim();
                process.WaitForExit();
                if (process.ExitCode != 0)
                    throw new IOException(String.IsNullOrEmpty(error) ? "数据迁移未完成，请重试。" : error);
            }
        }

        internal static bool LooksLikeProduct(string folder)
        {
            return File.Exists(Path.Combine(folder, "Formloom.exe"))
                && File.Exists(Path.Combine(folder, "FILES.json"))
                && File.Exists(Path.Combine(folder, "service", "start_service.py"));
        }

        internal static string Destination(string selected)
        {
            var root = new DirectoryInfo(selected);
            if (LooksLikeProduct(root.FullName)) return root.FullName;
            string app = Path.Combine(root.FullName, "app");
            if (LooksLikeProduct(app) || root.Name.Equals("Formloom-Components", StringComparison.OrdinalIgnoreCase)) return app;
            return Path.Combine(root.FullName, "Formloom-Components", "app");
        }

        static string InitialFolder()
        {
            if (LooksLikeProduct(BundleRoot)) return BundleRoot;
            string adjacent = Path.Combine(BundleRoot, "app");
            if (LooksLikeProduct(adjacent)) return adjacent;
            string settingsFile = SettingsFile;
            if (File.Exists(settingsFile))
            {
                string prior = File.ReadAllText(settingsFile, Encoding.UTF8).Trim();
                if (!String.IsNullOrEmpty(prior) && Path.IsPathRooted(prior)) return prior;
            }
            return Destination(BundleRoot);
        }

        internal static void Remember(string app)
        {
            if (SelectedInstallMode != null) SaveInstallMode(DataRoot(), SelectedInstallMode);
            string settingsFile = SettingsFile;
            Directory.CreateDirectory(Path.GetDirectoryName(settingsFile));
            string tmp = settingsFile + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(tmp, Path.GetFullPath(app), new UTF8Encoding(false));
                Installer.PromoteFile(tmp, settingsFile);
            }
            finally { if (File.Exists(tmp)) File.Delete(tmp); }
        }

        internal static bool HasWebView()
        {
            return UsableFixedWebView(Environment.GetEnvironmentVariable(FixedWebView)) ||
                HasRuntimeVersion(RegistryHive.CurrentUser, RegistryView.Default)
                || HasRuntimeVersion(RegistryHive.LocalMachine, RegistryView.Registry32);
        }

        internal static bool UsableFixedWebView(string path)
        {
            if (String.IsNullOrWhiteSpace(path)) return false;
            try
            {
                if (!Path.IsPathRooted(path) || Path.GetPathRoot(path).Length < 3) return false;
                path = Path.GetFullPath(path);
                var engine = new FileInfo(Path.Combine(path, "msedge.dll"));
                uint kind;
                return engine.Exists && engine.Length > 0 &&
                    GetBinaryTypeW(Path.Combine(path, "msedgewebview2.exe"), out kind) && kind == 6;
            }
            catch (ArgumentException) { return false; }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        internal static void ConfigureWebView(ProcessStartInfo start)
        {
            var path = start.EnvironmentVariables[FixedWebView];
            if (path != null && !UsableFixedWebView(path)) start.EnvironmentVariables.Remove(FixedWebView);
        }

        static bool HasRuntimeVersion(RegistryHive hive, RegistryView view)
        {
            using (var registry = RegistryKey.OpenBaseKey(hive, view))
            using (var key = registry.OpenSubKey(RuntimeKey))
            {
                Version found;
                return key != null && Version.TryParse(key.GetValue("pv") as string, out found)
                    && found > new Version(0, 0, 0, 0);
            }
        }

        internal static void InstallWebView(string verifiedInstaller)
        {
            if (!File.Exists(verifiedInstaller)) throw new IOException("缺少已校验的 WebView2 安装文件。请重新准备组件。");
            var info = new ProcessStartInfo(verifiedInstaller, "/silent /install");
            info.UseShellExecute = false;
            info.WorkingDirectory = Path.GetDirectoryName(verifiedInstaller);
            using (var process = Process.Start(info))
            {
                process.WaitForExit();
                if (!HasWebView())
                    throw new IOException("系统尚未检测到 WebView2。请完成微软安装后重试（退出码 " + process.ExitCode + "）。");
            }
        }

        internal static void OpenProduct(string app, bool waitForWindow = false)
        {
            if (String.Equals(Path.GetFullPath(app), Path.GetFullPath(BundleRoot), StringComparison.OrdinalIgnoreCase))
            {
                ExitCode = 42;
                return;
            }
            var info = new ProcessStartInfo(Path.Combine(app, "Formloom.exe"));
            info.UseShellExecute = false;
            info.WorkingDirectory = app;
            info.EnvironmentVariables.Remove("FORMLOOM_SERVICE_ROOT");
            ConfigureWebView(info);
            using (var launched = Process.Start(info))
            {
                if (waitForWindow && launched != null)
                {
                    var deadline = Environment.TickCount + 2600;
                    while (Environment.TickCount < deadline)
                    {
                        try
                        {
                            if (launched.HasExited) break;
                            launched.Refresh();
                            if (launched.MainWindowHandle != IntPtr.Zero)
                            {
                                Thread.Sleep(240);
                                break;
                            }
                        }
                        catch { break; }
                        Thread.Sleep(40);
                    }
                }
            }
        }
    }
}
