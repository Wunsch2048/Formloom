using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace Formloom.Portable
{
    public sealed class ModuleItem
    {
        public string Id { get; internal set; }
        public string Name { get; internal set; }
        public long DownloadBytes { get; internal set; }
        internal bool UseBundled;
        internal bool ReuseInstalled;
    }

    public sealed class InstallPlan
    {
        public string AppFolder { get; internal set; }
        public string WebViewInstaller { get; internal set; }
        public List<ModuleItem> Missing { get; internal set; }
        public long DownloadBytes { get { return Missing.Sum(m => m.DownloadBytes); } }
        public long RequiredBytes { get; internal set; }
        public long? AvailableFreeBytes { get; internal set; }
        internal bool NeedWebView;
        internal string CatalogHash;
        internal string Mode;
    }

    public sealed class InstallProgress
    {
        public string Message { get; internal set; }
        public long Bytes { get; internal set; }
        public long TotalBytes { get; internal set; }
        public double BytesPerSecond { get; internal set; }
        internal long Completed, Total;
        internal bool CountFiles;

        internal static string Size(long value)
        {
            if (value < 1024) return value + " B";
            if (value < 1024 * 1024) return (value / 1024d).ToString("0.#") + " KiB";
            return (value / (1024d * 1024d)).ToString("0.#") + " MiB";
        }

        internal static string FormatSpeed(double bps)
        {
            if (bps < 1024d) return "";
            if (bps < 1024d * 1024d) return (bps / 1024d).ToString("0.#") + " KiB/s";
            return (bps / (1024d * 1024d)).ToString("0.0") + " MiB/s";
        }

        internal static string FormatEta(long remainingBytes, double bps)
        {
            if (remainingBytes <= 0 || bps < 4096d) return "";
            double sec = remainingBytes / bps;
            if (sec > 7200d) return "";
            int totalSec = Math.Max(1, (int)Math.Round(sec));
            if (totalSec < 60) return "剩余约 " + totalSec + " 秒";
            int mins = totalSec / 60;
            int remSec = totalSec % 60;
            return remSec > 0 ? ("剩余约 " + mins + " 分 " + remSec + " 秒") : ("剩余约 " + mins + " 分钟");
        }

        internal string DetailText
        {
            get
            {
                if (Total <= 0) return "";
                string main = CountFiles ? (Completed + " / " + Total + " 个文件") : (Size(Completed) + " / " + Size(Total));
                if (!CountFiles && BytesPerSecond >= 4096d && Completed < Total)
                {
                    string sp = FormatSpeed(BytesPerSecond);
                    string eta = FormatEta(Total - Completed, BytesPerSecond);
                    if (sp.Length > 0 && eta.Length > 0) return main + "  ·  " + sp + "  ·  " + eta;
                    if (sp.Length > 0) return main + "  ·  " + sp;
                }
                return main;
            }
        }

        internal string Display
        {
            get
            {
                string detail = DetailText;
                return detail.Length == 0 ? Message : (Message + "   " + detail);
            }
        }

        // Keep a busy copy loop from flooding the Windows message queue while tracking smooth EMA throughput.
        internal static Action<long> Stage(Action<InstallProgress> report, string message, long total, bool files = false)
        {
            if (report == null) return delegate { };
            var timer = System.Diagnostics.Stopwatch.StartNew();
            var rateClock = System.Diagnostics.Stopwatch.StartNew();
            long last = -1;
            long rateAnchor = 0;
            double emaBps = 0d;
            bool anchored = false;
            Action<long> update = done => {
                if (last == done || (last >= 0 && done < total && timer.ElapsedMilliseconds < 140)) return;
                double dt = rateClock.Elapsed.TotalSeconds;
                if (!files)
                {
                    if (done < rateAnchor || dt > 5.0)
                    {
                        rateAnchor = done;
                        emaBps = 0d;
                        rateClock.Restart();
                        anchored = done > 0;
                    }
                    else if (!anchored && done > 0)
                    {
                        // Anchor on the first non-zero jump (e.g. Range resume) so pre-existing bytes never spike EMA.
                        rateAnchor = done;
                        rateClock.Restart();
                        anchored = true;
                    }
                    else if (done > rateAnchor && dt >= 0.18)
                    {
                        double inst = (done - rateAnchor) / dt;
                        emaBps = emaBps <= 0d ? inst : (emaBps * 0.68 + inst * 0.32);
                        rateAnchor = done;
                        rateClock.Restart();
                    }
                }
                last = done;
                timer.Restart();
                report(new InstallProgress
                {
                    Message = message,
                    Completed = done,
                    Total = total,
                    Bytes = files ? 0 : done,
                    TotalBytes = files ? 0 : total,
                    BytesPerSecond = files ? 0d : emaBps,
                    CountFiles = files
                });
            };
            update(0);
            return update;
        }
    }

    // Serialized names follow tools/modular_release.py and the sealed FILES.json.
    public class BuildIdentity
    {
        internal const string FileName = "release-identity.json";
        public string version { get; set; }
        public string channel { get; set; }
        public int? build { get; set; }
        internal bool Explicit { get { return channel != null || build.HasValue; } }
        internal string Channel { get { return channel ?? "stable"; } }
        internal int Build { get { return build ?? 0; } }
        internal string Key { get { return version + (Channel == "preview" ? "-preview-" + Build : ""); } }
        internal static bool ValidVersion(string value)
        {
            return Regex.IsMatch(value ?? "", @"\A(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\z");
        }
        internal void Check()
        {
            if (!ValidVersion(version) || (channel != null) != build.HasValue ||
                !(Channel == "stable" && Build == 0 || Channel == "preview" && Build > 0))
                throw new InvalidDataException("软件版本、渠道或构建号无效。");
        }
        internal int Compare(BuildIdentity other)
        {
            Check(); other.Check();
            int versionOrder = new Version(version).CompareTo(new Version(other.version));
            if (versionOrder != 0) return versionOrder;
            int channelOrder = (Channel == "stable").CompareTo(other.Channel == "stable");
            return channelOrder != 0 ? channelOrder : Build.CompareTo(other.Build);
        }
        internal static BuildIdentity ReadApp(string folder)
        {
            string marker = Path.Combine(folder, FileName);
            Installer.NoLink(marker);
            BuildIdentity result;
            if (File.Exists(marker))
            {
                if (new FileInfo(marker).Length > 4096) throw new InvalidDataException("软件身份文件过大。");
                try { result = new JavaScriptSerializer().Deserialize<BuildIdentity>(File.ReadAllText(marker)); }
                catch (ArgumentException) { throw new InvalidDataException("软件身份文件无效。"); }
                catch (InvalidOperationException) { throw new InvalidDataException("软件身份文件无效。"); }
                if (result == null || !result.Explicit) throw new InvalidDataException("软件身份文件无效。");
            }
            else
            {
                string exe = Path.Combine(folder, "Formloom.exe");
                Installer.NoLink(exe);
                if (!File.Exists(exe)) return null;
                result = new BuildIdentity { version = System.Diagnostics.FileVersionInfo.GetVersionInfo(exe).ProductVersion };
            }
            result.Check();
            return result;
        }
    }

    internal sealed class ReleaseModule : BuildIdentity
    {
        public string id { get; set; }
        public string catalog_sha256 { get; set; }
        public string asset_name { get; set; }
        public string archive_type { get; set; }
        public string target_path { get; set; }
        public string download_url { get; set; }
        public string sha256 { get; set; }
        public long size_bytes { get; set; }
        public long unpacked_bytes { get; set; }
        public int file_count { get; set; }
        public string[] members { get; set; }
    }
    internal sealed class EngineVariant
    {
        public string manifest_sha256 { get; set; }
        public string catalog_sha256 { get; set; }
    }
    internal sealed class ReleaseManifest : BuildIdentity
    {
        public int schema_version { get; set; }
        public string repo { get; set; }
        public Dictionary<string, ReleaseModule> modules { get; set; }
        public string[] core_overrides { get; set; }
        public Dictionary<string, EngineVariant> engine_variants { get; set; }
        public string engine { get; set; }
        internal ReleaseModule Core()
        {
            ReleaseModule core;
            if (modules == null || !modules.TryGetValue("app-core", out core) || core == null)
                throw new InvalidDataException("缺少核心程序清单。");
            if (!core.Explicit && core.version != null) core.version = core.version.TrimStart('v');
            core.Check();
            if (core.Explicit || Explicit || version != null)
            {
                if (Explicit != core.Explicit || Compare(core) != 0)
                    throw new InvalidDataException("外层清单与核心程序身份不同。");
            }
            if (core.asset_name != "formloom-app-core-v" + core.Key + ".zip")
                throw new InvalidDataException("核心程序文件名与版本身份不一致。");
            return core;
        }
    }
    internal sealed class InventoryEntry
    {
        internal string StageName;
        public string path { get; set; }
        public long bytes { get; set; }
        public string sha256 { get; set; }
    }
    internal sealed class Inventory
    {
        public int schema { get; set; }
        public InventoryEntry[] files { get; set; }
    }

    public sealed class Installer
    {
        const string ScratchPrefix = ".formloom-setup-";
        const string PartialDirName = ".formloom-partial";
        internal const string ModelWeights = "service/unified/service/subject_models/weights/";
        static readonly string[] ModuleOrder = { "runtime-base", "ai-models", "app-core", "prereq-webview2" };
        static readonly Dictionary<string, string> Names = new Dictionary<string, string> {
            {"app-core", "织形程序"}, {"runtime-base", "基础运行环境"},
            {"ai-models", "本地 AI 模型"}, {"prereq-webview2", "WebView2 离线安装程序"}
        };
        static readonly Regex Digest = new Regex("^[0-9a-fA-F]{64}$");
        static readonly Regex Device = new Regex(@"^(CON|NUL|PRN|AUX|COM[1-9]|LPT[1-9])(\.|$)", RegexOptions.IgnoreCase);
        static readonly Regex VulkanRuntimeAsset = new Regex(@"\Aformloom-runtime-vulkan-h2(?:-v[1-9][0-9]*)?\.zip\z");
        readonly string starter, inventoryPath, baseStarter;
        readonly Installer vulkan;
        readonly bool isVulkan;
        volatile string selected = "cuda";
        Installer Active { get { return selected == "cuda" ? this : vulkan; } }
        public bool HasEngineChoices { get { return vulkan != null; } }
        public string SelectedEngine { get { return selected; } }

        public void SelectEngine(string engine)
        {
            if (engine != "cuda" && (vulkan == null || (engine != "vulkan" && engine != "none")))
                throw new ArgumentException("当前安装包不支持所选引擎。");
            // No GPU still uses the CUDA-free distribution. Reprobe on each
            // launch so installing a working display driver restores compute.
            selected = engine;
        }

        public string InstalledEngine(string folder)
        {
            if (String.IsNullOrWhiteSpace(folder) || !Directory.Exists(folder)) return null;
            CheckAncestors(folder);
            string catalog = Destination(folder, "FILES.json");
            NoLink(catalog);
            if (!File.Exists(catalog)) return null;
            string fingerprint = HashFile(catalog, CancellationToken.None);
            if (SameHash(fingerprint, catalogHash)) return isVulkan ? "vulkan" : "cuda";
            if (vulkan != null && SameHash(fingerprint, vulkan.catalogHash)) return "vulkan";
            // Older installations cannot be overwritten. Preserve their choice
            // when showing the instruction to use a new directory.
            return File.Exists(Destination(folder, "engine-profile.json")) ||
                Directory.Exists(Destination(folder, "service/unified/portrait-vulkan")) ? "vulkan" : "cuda";
        }
        readonly ReleaseManifest manifest;
        readonly string catalogHash;
        readonly ReleaseModule core;
        readonly string reuseRoot;
        readonly Dictionary<string, List<InventoryEntry>> files =
            ModuleOrder.ToDictionary(id => id, id => new List<InventoryEntry>());
        readonly HashSet<string> scratchFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        readonly HashSet<string> scratchDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        public Installer(string bundleRoot) : this(bundleRoot, null) { }

        internal Installer(string bundleRoot, string reuseRoot) : this(bundleRoot, reuseRoot, null) { }

        Installer(string bundleRoot, string reuseRoot, EngineVariant variant)
        {
            this.reuseRoot = reuseRoot == null ? null : Path.GetFullPath(reuseRoot);
            baseStarter = Path.Combine(Path.GetFullPath(bundleRoot), "starter");
            isVulkan = variant != null;
            starter = isVulkan ? Path.Combine(baseStarter, "vulkan") : baseStarter;
            CheckAncestors(starter);
            string manifestPath = Path.Combine(starter, "manifest.json");
            NoLink(manifestPath);
            if (isVulkan && (!ValidHash(variant.manifest_sha256) ||
                !SameHash(HashFile(manifestPath, CancellationToken.None), variant.manifest_sha256)))
                throw new InvalidDataException("通用引擎清单校验失败，请重新解压完整安装包。");
            inventoryPath = Path.Combine(starter, "FILES.json");
            NoLink(inventoryPath);
            var json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
            manifest = json.Deserialize<ReleaseManifest>(File.ReadAllText(manifestPath));
            var catalog = json.Deserialize<Inventory>(File.ReadAllText(inventoryPath));
            if (manifest == null || manifest.schema_version != 1 || manifest.repo != "Wunsch2048/Formloom"
                || manifest.modules == null || catalog == null || catalog.schema != 1 || catalog.files == null)
                throw new InvalidDataException("便携版组件清单不完整，请重新解压首包。");
            core = manifest.Core();
            var overrides = new HashSet<string>(manifest.core_overrides ?? new string[0], StringComparer.Ordinal);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var entry in catalog.files)
            {
                if (entry == null || !SafeRelative(entry.path) || !seen.Add(entry.path)
                    || entry.path.Equals("FILES.json", StringComparison.OrdinalIgnoreCase)
                    || entry.bytes < 0 || !ValidHash(entry.sha256))
                    throw new InvalidDataException("便携版文件清单含无效或重复项目。");
                entry.StageName = "f" + seen.Count.ToString("x");
                files[overrides.Contains(entry.path) ? "app-core" : Classify(entry.path)].Add(entry);
            }
            if (overrides.Any(p => !seen.Contains(p) || Classify(p) != "runtime-base")
                || !seen.Contains("Formloom.exe") || !seen.Contains("service/start_service.py")
                || !seen.Contains("service/deps/python/python.exe"))
                throw new InvalidDataException("便携版文件清单缺少启动所需的项目。");
            foreach (string id in ModuleOrder)
            {
                ReleaseModule module;
                if (!manifest.modules.TryGetValue(id, out module) || module == null || module.id != id
                    || !SafeRelative(module.asset_name) || module.asset_name.Contains("/")
                    || !ValidHash(module.sha256) || module.size_bytes <= 0 || files[id].Count == 0)
                    throw new InvalidDataException("便携版组件信息有误：" + Names[id]);
                if (id == "prereq-webview2")
                {
                    if (module.archive_type != "file" || files[id].Count != 1
                        || module.target_path != files[id][0].path
                        || !SameHash(module.sha256, files[id][0].sha256) || module.size_bytes != files[id][0].bytes)
                        throw new InvalidDataException("WebView2 安装程序清单不一致。");
                }
                else if (module.archive_type != "zip") throw new InvalidDataException("不支持的组件格式：" + id);
                scratchFiles.Add("download-" + id);
                foreach (var entry in files[id])
                {
                    scratchFiles.Add(id + "/" + entry.StageName);
                    // Keep the old nested allowlist to reclaim interrupted installations.
                    string rel = id + "/" + entry.path;
                    scratchFiles.Add(rel);
                    for (int k = rel.LastIndexOf('/'); k > 0; k = rel.LastIndexOf('/', k - 1))
                        if (!scratchDirs.Add(rel.Substring(0, k))) break;
                }
            }
            scratchFiles.Add("inventory");
            catalogHash = HashFile(inventoryPath, CancellationToken.None);
            if (core.Explicit && (!SameHash(catalogHash, core.catalog_sha256) || !seen.Contains(BuildIdentity.FileName)))
                throw new InvalidDataException("软件身份或文件清单指纹不一致。");
            if (isVulkan)
            {
                if (manifest.engine != "vulkan" || manifest.engine_variants != null || !core.Explicit ||
                    !ValidHash(variant.catalog_sha256) || !SameHash(variant.catalog_sha256, catalogHash) ||
                    !seen.Contains("engine-profile.json") || !seen.Contains("service/unified/service/probe_vulkan.py") ||
                    !seen.Any(n => n.StartsWith("service/unified/portrait-vulkan/")) ||
                    !seen.Any(n => n.StartsWith("service/unified/mark-vulkan/")) ||
                    seen.Any(n => n.StartsWith("service/deps/cuda/", StringComparison.OrdinalIgnoreCase)) ||
                    !VulkanRuntimeAsset.IsMatch(manifest.modules["runtime-base"].asset_name))
                    throw new InvalidDataException("通用引擎缺少运行组件或混入其他引擎。");
            }
            else if (manifest.engine != null && manifest.engine != "cuda")
                throw new InvalidDataException("不支持此默认引擎。");
            else if (manifest.engine_variants != null && reuseRoot == null)
            {
                EngineVariant alternate;
                if (!core.Explicit || manifest.engine_variants.Count != 1 ||
                    !manifest.engine_variants.TryGetValue("vulkan", out alternate) || alternate == null ||
                    !seen.Any(n => n.StartsWith("service/deps/cuda/")) || seen.Contains("engine-profile.json"))
                    throw new InvalidDataException("双引擎安装清单无效。");
                vulkan = new Installer(bundleRoot, null, alternate);
                if (core.Compare(vulkan.core) != 0 || SameHash(catalogHash, vulkan.catalogHash) ||
                    !SameHash(HostHash(), vulkan.HostHash()) ||
                    SameHash(manifest.modules["runtime-base"].sha256, vulkan.manifest.modules["runtime-base"].sha256) ||
                    new[] { "ai-models", "prereq-webview2" }.Any(id =>
                        !SameHash(manifest.modules[id].sha256, vulkan.manifest.modules[id].sha256)))
                    throw new InvalidDataException("两种引擎的版本、入口或共用组件不匹配。");
            }
        }

        string HostHash() { return files["app-core"].Single(f => f.path == "Formloom.exe").sha256; }

        internal ReleaseModule Target { get { return core; } }

        internal void CheckUpgrade(string folder, CancellationToken token)
        {
            var installed = BuildIdentity.ReadApp(folder);
            if (installed == null) return;
            if (installed.Channel == "stable" && core.Channel == "preview" || core.Compare(installed) < 0)
                throw new IOException("目标构建低于当前安装，或正式版不接收预览构建。");
            if (core.Compare(installed) == 0 && File.Exists(Path.Combine(folder, "FILES.json")) && !MatchesCatalog(folder, token))
                throw new IOException("版本身份相同，但文件清单指纹不同。");
        }

        internal static string Classify(string path)
        {
            if (path.StartsWith("service/prerequisites/", StringComparison.Ordinal)) return "prereq-webview2";
            if (path.StartsWith(ModelWeights, StringComparison.Ordinal)) return "ai-models";
            if (path.StartsWith("service/deps/", StringComparison.Ordinal)
                || path.StartsWith("service/unified/service/dependencies/", StringComparison.Ordinal)) return "runtime-base";
            return "app-core";
        }

        internal static string StripVerbatimPrefix(string path)
        {
            if (String.IsNullOrEmpty(path)) return path;
            if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
                return @"\\" + path.Substring(8);
            if (path.StartsWith(@"\\?\", StringComparison.Ordinal))
                return path.Substring(4);
            return path;
        }

        internal static bool SafeRelative(string value)
        {
            if (String.IsNullOrWhiteSpace(value) || value.IndexOf('\\') >= 0 || Path.IsPathRooted(value)) return false;
            var invalid = Path.GetInvalidFileNameChars();
            return value.Split('/').All(p => p.Length > 0 && p != "." && p != ".."
                && !p.EndsWith(".") && !p.EndsWith(" ") && p.IndexOfAny(invalid) < 0 && !Device.IsMatch(p));
        }

        internal static bool ValidHash(string value) { return value != null && Digest.IsMatch(value); }
        static bool SameHash(string a, string b) { return String.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
        static string Hex(byte[] value) { return BitConverter.ToString(value).Replace("-", "").ToLowerInvariant(); }
        internal static string HashFile(string path, CancellationToken token, Action<long> advanced = null)
        {
            using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.SequentialScan))
            using (var hash = SHA256.Create())
            {
                byte[] bytes = new byte[65536];
                int len;
                long done = 0;
                while ((len = input.Read(bytes, 0, bytes.Length)) != 0)
                {
                    token.ThrowIfCancellationRequested();
                    hash.TransformBlock(bytes, 0, len, bytes, 0);
                    done += len;
                    if (advanced != null) advanced(done);
                }
                hash.TransformFinalBlock(bytes, 0, 0);
                return Hex(hash.Hash);
            }
        }

        const uint IO_REPARSE_TAG_MOUNT_POINT = 0xA0000003u;
        const uint IO_REPARSE_TAG_SYMLINK = 0xA000000Cu;
        static readonly IntPtr InvalidHandleValue = new IntPtr(-1);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct WIN32_FIND_DATAW
        {
            public uint dwFileAttributes;
            public uint ftCreationTimeLow;
            public uint ftCreationTimeHigh;
            public uint ftLastAccessTimeLow;
            public uint ftLastAccessTimeHigh;
            public uint ftLastWriteTimeLow;
            public uint ftLastWriteTimeHigh;
            public uint nFileSizeHigh;
            public uint nFileSizeLow;
            public uint dwReserved0;
            public uint dwReserved1;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string cFileName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)]
            public string cAlternateFileName;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        static extern IntPtr FindFirstFileW(string lpFileName, out WIN32_FIND_DATAW lpFindFileData);

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool FindClose(IntPtr hFindFile);

        internal static bool IsDisallowedReparseTag(uint tag)
        {
            return tag == 0u || tag == IO_REPARSE_TAG_SYMLINK || tag == IO_REPARSE_TAG_MOUNT_POINT;
        }

        internal static bool IsReparseLink(string path)
        {
            if (String.IsNullOrWhiteSpace(path)) return false;
            FileAttributes attrs;
            try { attrs = File.GetAttributes(path); }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
            if ((attrs & FileAttributes.ReparsePoint) == 0) return false;
            string query = path;
            string root = null;
            try { root = Path.GetPathRoot(path); }
            catch (ArgumentException) { }
            if (String.IsNullOrEmpty(root) || query.Length > root.Length)
            {
                string trimmed = query.TrimEnd('\\', '/');
                if (!String.IsNullOrEmpty(root) && trimmed.Length < root.Length)
                    query = root;
                else if (trimmed.Length > 0)
                    query = trimmed;
            }
            WIN32_FIND_DATAW data;
            IntPtr handle = FindFirstFileW(query, out data);
            if (handle == InvalidHandleValue) return true;
            try
            {
                return IsDisallowedReparseTag(data.dwReserved0);
            }
            finally
            {
                FindClose(handle);
            }
        }

        internal static void NoLink(string path)
        {
            if (IsReparseLink(path))
                throw new InvalidDataException("该位置是链接，请改选普通目录或使用完整便携版：" + path);
        }

        internal static void CheckAncestors(string path)
        {
            for (var p = new DirectoryInfo(path); p != null; p = p.Parent) NoLink(p.FullName);
        }

        internal static string Destination(string root, string relative)
        {
            // Only immutable, already validated catalog paths are passed here.
            return Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar));
        }

        static bool Matches(string path, InventoryEntry entry, CancellationToken token, Action<long> advanced = null)
        {
            var info = new FileInfo(path);
            return info.Exists && info.Length == entry.bytes && SameHash(HashFile(path, token, advanced), entry.sha256);
        }

        bool CanReuse(string id, CancellationToken token, Action<InstallProgress> progress)
        {
            if (reuseRoot == null || (id != "runtime-base" && id != "ai-models")) return false;
            var directories = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long done = 0;
            var checkedBytes = InstallProgress.Stage(progress, "正在校验旧版" + Names[id], files[id].Sum(e => e.bytes));
            foreach (var entry in files[id])
            {
                token.ThrowIfCancellationRequested();
                string path = Destination(reuseRoot, entry.path);
                CheckDirectory(Path.GetDirectoryName(path), directories);
                NoLink(path);
                if (!Matches(path, entry, token, n => checkedBytes(done + n))) return false;
                done += entry.bytes;
            }
            return true;
        }

        void StageInstalled(string id, string scratch, CancellationToken token, Action<long> copied)
        {
            var directories = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long done = 0;
            foreach (var entry in files[id])
            {
                token.ThrowIfCancellationRequested();
                string path = Destination(reuseRoot, entry.path);
                CheckDirectory(Path.GetDirectoryName(path), directories);
                NoLink(path);
                string target = Path.Combine(scratch, entry.StageName);
                using (var input = File.OpenRead(path))
                    ExpandTo(input, target, entry.bytes, token, n => copied(done + n));
                if (!Matches(target, entry, token))
                    throw new InvalidDataException("旧版组件在准备期间发生变化，请关闭旧版后重试。");
                done += entry.bytes;
            }
        }

        string ReadyReceipt(string root, string mode)
        {
            string data = Program.DataRoot();
            string key;
            using (var hash = SHA256.Create()) key = Hex(hash.ComputeHash(Encoding.UTF8.GetBytes(root.ToUpperInvariant())));
            string suffix = mode == "minimal" ? ".minimal.checked" : mode == "handdraw" ? ".handdraw.checked" : ".checked";
            return Path.Combine(data, "portable-first-run", key + suffix);
        }

        static void CheckDirectory(string dir, HashSet<string> seen)
        {
            for (var p = new DirectoryInfo(dir); p != null && seen.Add(p.FullName); p = p.Parent) NoLink(p.FullName);
        }

        void CheckProfile(string root)
        {
            if (!isVulkan && vulkan == null) return;
            string[] incompatible = isVulkan ? new[] {
                "service/deps/cuda", "service/unified/service/portrait_patch_cuda.dll",
                "service/unified/service/portrait_patch_tile16.dll", "service/unified/runtime/multi-hard.dll",
                "service/unified/runtime/multi-hard_forward.dll", "service/unified/service/editor_resources/hard_dynamic.dll",
                "service/unified/service/editor_resources/cudart64_12.dll",
                "service/unified/portrait-7bcce9797000/backend/backend_1_2.dll",
                "service/deps/dsh/_vinyl_gen/out/module-c-dual-20261127/cuda/build/hard.dll",
                "service/deps/dsh/_vinyl_gen/out/whole-air-curls-20261128/engine/perf/hard_forward.dll"
            } : new[] { "engine-profile.json", "service/unified/portrait-vulkan", "service/unified/mark-vulkan" };
            foreach (string rel in incompatible)
            {
                string path = Destination(root, rel);
                CheckAncestors(Path.GetDirectoryName(path));
                NoLink(path);
                if (File.Exists(path) || Directory.Exists(path))
                    throw new InvalidDataException("这里已有另一种引擎的组件，请选择新目录。原有文件已保留。");
            }
        }

        string ArchivePath(ReleaseModule item)
        {
            // Weights and the optional WebView installer are shared. Engine
            // archives may have the same filename but never share a directory.
            return Path.Combine(item.id == "ai-models" || item.id == "prereq-webview2" ? baseStarter : starter,
                                item.asset_name);
        }

        bool Critical(string path)
        {
            if (isVulkan && (path == "engine-profile.json" ||
                path == "service/unified/installation-files.json" ||
                path == "service/unified/service/service-files.json" ||
                path.StartsWith("service/unified/portrait-vulkan/", StringComparison.Ordinal) ||
                path.StartsWith("service/unified/mark-vulkan/", StringComparison.Ordinal) ||
                path.StartsWith("service/unified/runtime/", StringComparison.Ordinal) ||
                path.StartsWith("service/deps/subject-ort/", StringComparison.Ordinal) ||
                path.StartsWith("service/deps/dsh/", StringComparison.Ordinal) ||
                path.StartsWith("service/unified/service/", StringComparison.Ordinal) && path.EndsWith(".py")))
                return true;
            return path == "Formloom.exe" || path == BuildIdentity.FileName ||
                path == "service/start_service.py" || path == "service/deps/python/python.exe";
        }

        internal string Mode { get { return Program.SelectedInstallMode ?? Program.InstallMode(Program.DataRoot()); } }

        static IEnumerable<string> RequiredModules(bool needWebView, string mode)
        {
            return ModuleOrder.Where(id => (needWebView || id != "prereq-webview2") &&
                ((mode != "minimal" && mode != "handdraw") || id != "ai-models"));
        }

        internal static IOException LocationTooLong(string root)
        {
            string drive = root.Length >= 2 && root[1] == ':' ? root.Substring(0, 2) : "C:";
            return new IOException("组件路径过长。请在「组件存放目录」改选较短的父文件夹，例如 " + drive + @"\FL。数据目录可保持原位。");
        }

        void CheckPathBudget(string root, bool needWebView, string mode)
        {
            // Probe this framework's path policy without creating files or changing Windows settings.
            bool legacyLimits;
            try { Path.GetFullPath(@"C:\" + new string('x', 140) + "\\" + new string('y', 140)); legacyLimits = false; }
            catch (PathTooLongException) { legacyLimits = true; }
            if (!legacyLimits) return;
            int scratch = root.Length + 1 + ScratchPrefix.Length + 32;
            int partialDirLen = root.Length + 1 + PartialDirName.Length;
            if (partialDirLen >= 248) throw LocationTooLong(root);
            foreach (string id in RequiredModules(needWebView, mode))
            {
                int stage = scratch + 1 + id.Length;
                if (stage >= 248 || scratch + 1 + "download-".Length + id.Length >= 260
                    || partialDirLen + 1 + id.Length + 1 + 16 + ".part".Length >= 260)
                    throw LocationTooLong(root);
                foreach (var entry in files[id])
                {
                    int parent = entry.path.LastIndexOf('/');
                    if (root.Length + 1 + entry.path.Length >= 260 ||
                        (parent >= 0 && root.Length + 1 + parent >= 248) ||
                        stage + 1 + entry.StageName.Length >= 260)
                        throw LocationTooLong(root);
                }
            }
        }

        // Metadata is a local cache of a previous full check. Shortcuts never install a file.
        public bool TryReady(string appFolder, bool needWebView, CancellationToken token)
        {
            return Active.TryReady(appFolder, needWebView, Mode, token);
        }

        bool TryReady(string appFolder, bool needWebView, string mode, CancellationToken token)
        {
            string root = Path.GetFullPath(appFolder).TrimEnd('\\', '/');
            try
            {
                CheckProfile(root);
                string receipt = ReadyReceipt(root, mode);
                var info = new FileInfo(receipt);
                if (!info.Exists || info.Length > 256 + 8L * files.Values.Sum(list => list.Count)) return false;
                CheckAncestors(root);
                string catalog = Path.Combine(root, "FILES.json");
                NoLink(catalog);
                if (!File.Exists(catalog) || !SameHash(HashFile(catalog, token), catalogHash)) return false;
                if (core.Explicit && (!File.Exists(Path.Combine(root, BuildIdentity.FileName)) ||
                    BuildIdentity.ReadApp(root).Compare(core) != 0)) return false;
                using (var reader = new BinaryReader(File.OpenRead(receipt)))
                {
                    if (reader.ReadInt32() != 1 || reader.ReadString() != catalogHash) return false;
                    bool includesWebView = reader.ReadBoolean();
                    if (needWebView && !includesWebView) return false;
                    var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    var byFolder = new Dictionary<string, Dictionary<string, FileInfo>>(StringComparer.OrdinalIgnoreCase);
                    foreach (var entry in RequiredModules(includesWebView, mode).SelectMany(id => files[id]))
                    {
                        token.ThrowIfCancellationRequested();
                        long modified = reader.ReadInt64();
                        if (!needWebView && Classify(entry.path) == "prereq-webview2") continue;
                        string path = Destination(root, entry.path), dir = Path.GetDirectoryName(path);
                        Dictionary<string, FileInfo> contents;
                        if (!byFolder.TryGetValue(dir, out contents))
                        {
                            CheckDirectory(dir, dirs);
                            contents = new DirectoryInfo(dir).EnumerateFiles().ToDictionary(f => f.Name, StringComparer.OrdinalIgnoreCase);
                            byFolder[dir] = contents;
                        }
                        FileInfo file;
                        if (!contents.TryGetValue(Path.GetFileName(path), out file) || file.Length != entry.bytes
                            || ((file.Attributes & FileAttributes.ReparsePoint) != 0 && IsReparseLink(file.FullName))
                            || file.LastWriteTimeUtc.Ticks != modified
                            || (Critical(entry.path) && !SameHash(HashFile(path, token), entry.sha256))) return false;
                    }
                    return reader.BaseStream.Position == reader.BaseStream.Length;
                }
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (FormatException) { return false; }
            catch (InvalidDataException) { return false; }
        }

        void RememberVerified(string root, bool needWebView, string mode, List<long> stamps)
        {
            string receipt = ReadyReceipt(root, mode), temp = receipt + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(receipt));
                using (var stream = new FileStream(temp, FileMode.CreateNew))
                using (var writer = new BinaryWriter(stream))
                {
                    writer.Write(1);
                    writer.Write(catalogHash);
                    writer.Write(needWebView);
                    foreach (long stamp in stamps) writer.Write(stamp);
                }
                if (File.Exists(receipt)) File.Replace(temp, receipt, null);
                else File.Move(temp, receipt);
            }
            catch (IOException) { /* The next launch can use full verification. */ }
            catch (UnauthorizedAccessException) { }
            finally { try { File.Delete(temp); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
        }

        public InstallPlan Inspect(string appFolder, bool needWebView, CancellationToken token)
        {
            return Inspect(appFolder, needWebView, token, null);
        }

        internal InstallPlan Inspect(string appFolder, bool needWebView, CancellationToken token, Action<InstallProgress> progress)
        {
            return Active.Inspect(appFolder, needWebView, Mode, token, progress);
        }

        internal bool MatchesCatalog(string appFolder, CancellationToken token)
        {
            CheckAncestors(appFolder);
            string catalog = Destination(appFolder, "FILES.json");
            NoLink(catalog);
            return File.Exists(catalog) && SameHash(HashFile(catalog, token), catalogHash);
        }

        internal bool AlreadyVerified(string appFolder, CancellationToken token)
        {
            return MatchesCatalog(appFolder, token) &&
                Inspect(appFolder, false, Mode, token, null, true).Missing.Count == 0;
        }

        bool ValidArchive(ReleaseModule module, string archive, CancellationToken token, Action<long> progress = null)
        {
            NoLink(archive);
            var info = new FileInfo(archive);
            return info.Exists && info.Length == module.size_bytes &&
                SameHash(HashFile(archive, token, progress), module.sha256);
        }

        InstallPlan Inspect(string appFolder, bool needWebView, string mode, CancellationToken token,
            Action<InstallProgress> progress, bool verifyAll = false)
        {
            if (String.IsNullOrWhiteSpace(appFolder)) throw new ArgumentException("请先选择组件目录。");
            string raw = StripVerbatimPrefix(appFolder.Trim());
            if (raw.Length < 3 || raw[1] != ':' || !Char.IsLetter(raw[0]) || (raw[2] != '\\' && raw[2] != '/')
                || raw.IndexOfAny(new[] { '\r', '\n', '\0' }) >= 0)
                throw new IOException("组件目录需要本机磁盘上的绝对路径，不支持网络共享路径（UNC）。");
            string full;
            try { full = Path.GetFullPath(raw); }
            catch (PathTooLongException) { throw LocationTooLong(appFolder); }
            string pathRoot = Path.GetPathRoot(full);
            if (String.IsNullOrEmpty(pathRoot) || pathRoot.Length < 2 || pathRoot[1] != ':' || !Char.IsLetter(pathRoot[0]))
                throw new IOException("组件目录需要本机磁盘上的绝对路径，不支持网络共享路径（UNC）。");
            string root = full.TrimEnd('\\', '/');
            if (root.Length <= pathRoot.Length
                || root.Equals(baseStarter, StringComparison.OrdinalIgnoreCase)
                || root.StartsWith(baseStarter + "\\", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("请为织形组件选择独立文件夹。");
            CheckPathBudget(root, needWebView, mode);
            CheckProfile(root);
            CheckAncestors(root);
            var receipt = Destination(root, "FILES.json");
            NoLink(receipt);
            if (File.Exists(receipt) && !SameHash(HashFile(receipt, token), catalogHash))
            {
                CheckUpgrade(root, token);
                throw new InvalidDataException("这个目录包含另一版织形，请另外选择一个组件目录。");
            }
            var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var result = new InstallPlan { AppFolder = root, NeedWebView = needWebView, Mode = mode, CatalogHash = catalogHash, Missing = new List<ModuleItem>(),
                WebViewInstaller = Destination(root, files["prereq-webview2"][0].path) };
            if (!verifyAll && TryReady(root, needWebView, mode, token)) return result;
            var stamps = new List<long>();
            foreach (string id in RequiredModules(needWebView, mode))
            {
                token.ThrowIfCancellationRequested();
                long done = 0;
                var verified = InstallProgress.Stage(progress, "正在检查目标目录 · " + Names[id], files[id].Sum(e => e.bytes));
                foreach (var f in files[id])
                {
                    string path = Destination(root, f.path), dir = Path.GetDirectoryName(path);
                    CheckDirectory(dir, dirs);
                    NoLink(path);
                    var info = new FileInfo(path);
                    if (info.Exists && info.Length == f.bytes)
                    {
                        long stamp = info.LastWriteTimeUtc.Ticks;
                        if (SameHash(HashFile(path, token, n => verified(done + n)), f.sha256) && File.GetLastWriteTimeUtc(path).Ticks == stamp)
                        {
                            done += f.bytes;
                            stamps.Add(stamp);
                            continue;
                        }
                    }
                    var m = manifest.modules[id];
                    string archive = ArchivePath(m);
                    bool cached = ValidArchive(m, archive, token);
                    if (!cached && id == "app-core")
                        throw new InvalidDataException("自带织形程序包缺失或损坏。请重新获取并解压完整 Windows 安装包。");
                    bool reused = !cached && CanReuse(id, token, progress);
                    string displayName = id == "runtime-base" && (isVulkan || vulkan != null)
                        ? (isVulkan ? "通用运行库（Vulkan）" : "标准运行库（CUDA）") : Names[id];
                    result.Missing.Add(new ModuleItem { Id = id, Name = displayName,
                        DownloadBytes = cached || reused ? 0 : m.size_bytes, UseBundled = cached, ReuseInstalled = reused });
                    break;
                }
            }
            if (result.Missing.Count > 0)
            {
                long unpacked = 0, maxDownload = 0;
                foreach (var item in result.Missing)
                {
                    unpacked = checked(unpacked + files[item.Id].Sum(e => e.bytes));
                    if (item.DownloadBytes > maxDownload) maxDownload = item.DownloadBytes;
                }
                result.RequiredBytes = checked(unpacked + maxDownload + 256L * 1024L * 1024L);
                try
                {
                    var drive = new DriveInfo(pathRoot);
                    if (drive.IsReady) result.AvailableFreeBytes = drive.AvailableFreeSpace;
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            if (result.Missing.Count == 0 && File.Exists(receipt)) RememberVerified(root, needWebView, mode, stamps);
            if (result.Missing.Count > 0 || !File.Exists(receipt)) EnsureWritableDirectory(root, "组件目录");
            return result;
        }

        internal static string FormatSpace(long bytes)
        {
            if (bytes >= 1024L * 1024L * 1024L)
                return (bytes / (1024d * 1024d * 1024d)).ToString("0.0") + " GiB";
            return Math.Max(1L, (long)Math.Round(bytes / (1024d * 1024d))) + " MiB";
        }

        internal static bool IsTemporaryArchivePath(string folder, params string[] tempRoots)
        {
            if (String.IsNullOrWhiteSpace(folder)) return false;
            string norm;
            try { norm = Path.GetFullPath(folder).TrimEnd('\\', '/'); }
            catch (Exception) { norm = folder.Trim().TrimEnd('\\', '/'); }
            if (tempRoots != null)
            {
                foreach (string rawRoot in tempRoots)
                {
                    if (String.IsNullOrWhiteSpace(rawRoot)) continue;
                    string root;
                    try { root = Path.GetFullPath(rawRoot).TrimEnd('\\', '/'); }
                    catch (Exception) { continue; }
                    if (norm.Equals(root, StringComparison.OrdinalIgnoreCase)
                        || norm.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase))
                        return true;
                }
            }
            foreach (string seg in norm.Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string low = seg.ToLowerInvariant();
                if (low.StartsWith("rar$", StringComparison.Ordinal)
                    || low.StartsWith("bnz.", StringComparison.Ordinal)
                    || low.StartsWith("wzse", StringComparison.Ordinal)
                    || (low.StartsWith("7z", StringComparison.Ordinal) && low.Contains("tmp"))
                    || low.StartsWith("temp1_", StringComparison.Ordinal)
                    || low.StartsWith("temp2_", StringComparison.Ordinal)
                    || low.EndsWith(".zip", StringComparison.Ordinal))
                    return true;
            }
            return false;
        }

        internal static void ClearReadOnly(string path)
        {
            if (String.IsNullOrEmpty(path)) return;
            try
            {
                if (!File.Exists(path)) return;
                var attrs = File.GetAttributes(path);
                if ((attrs & FileAttributes.ReparsePoint) != 0 && IsReparseLink(path)) return;
                if ((attrs & FileAttributes.ReadOnly) != 0)
                    File.SetAttributes(path, attrs & ~FileAttributes.ReadOnly);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        static readonly int[] PromoteRetryDelaysMs = { 80, 200, 450 };

        internal static void PromoteFile(string staged, string dest, string backup = null)
        {
            string parent = Path.GetDirectoryName(dest);
            CheckAncestors(parent);
            if (!String.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
            for (int attempt = 0; ; attempt++)
            {
                NoLink(dest);
                if (backup != null) NoLink(backup);
                ClearReadOnly(staged);
                ClearReadOnly(dest);
                if (backup != null) ClearReadOnly(backup);
                try
                {
                    if (File.Exists(dest)) File.Replace(staged, dest, backup);
                    else File.Move(staged, dest);
                    return;
                }
                catch (UnauthorizedAccessException error)
                {
                    if (attempt < PromoteRetryDelaysMs.Length)
                    {
                        Thread.Sleep(PromoteRetryDelaysMs[attempt]);
                        continue;
                    }
                    throw new AccessDeniedProblem(dest, "目标文件", error);
                }
                catch (IOException)
                {
                    if (attempt < PromoteRetryDelaysMs.Length)
                    {
                        Thread.Sleep(PromoteRetryDelaysMs[attempt]);
                        continue;
                    }
                    throw;
                }
            }
        }

        static void Publish(string staged, string dest)
        {
            PromoteFile(staged, dest);
        }

        internal static void EnsureWritableDirectory(string folder, string role = "目录")
        {
            if (String.IsNullOrWhiteSpace(folder)) return;
            string full;
            try { full = Path.GetFullPath(folder); }
            catch (PathTooLongException) { throw LocationTooLong(folder); }
            string rootPrefix = Path.GetPathRoot(full);
            if (!String.IsNullOrEmpty(rootPrefix) && full.Length > rootPrefix.Length)
                full = full.TrimEnd('\\', '/');
            CheckAncestors(full);
            if (File.Exists(full))
                throw new IOException(role + "位置已被同名文件占用：" + full);
            var existing = new DirectoryInfo(full);
            bool targetExists = existing.Exists;
            while (existing != null && !existing.Exists)
            {
                if (File.Exists(existing.FullName))
                    throw new IOException(role + "上级路径已被同名文件占用：" + existing.FullName);
                existing = existing.Parent;
            }
            if (existing == null)
                throw new IOException(role + "所在磁盘不可用：" + full);
            NoLink(existing.FullName);
            string suffix = Guid.NewGuid().ToString("N").Substring(0, 12);
            string probeDir = null;
            string probeFile = null;
            try
            {
                if (targetExists)
                {
                    probeFile = Path.Combine(existing.FullName, ".formloom-write-probe-" + suffix + ".tmp");
                    using (var s = new FileStream(probeFile, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        s.WriteByte(0);
                }
                else
                {
                    // Probe via a temporary subdirectory so Windows drive roots (e.g. C:\)
                    // with Create-Folders (AD) but not Create-Files (WD) behave accurately.
                    probeDir = Path.Combine(existing.FullName, ".formloom-write-probe-" + suffix);
                    Directory.CreateDirectory(probeDir);
                    probeFile = Path.Combine(probeDir, "probe.tmp");
                    using (var s = new FileStream(probeFile, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        s.WriteByte(0);
                }
            }
            catch (UnauthorizedAccessException error)
            {
                throw new AccessDeniedProblem(full, role, error);
            }
            catch (System.Security.SecurityException error)
            {
                throw new AccessDeniedProblem(full, role, error);
            }
            catch (PathTooLongException)
            {
                throw LocationTooLong(full);
            }
            finally
            {
                if (probeFile != null)
                {
                    try { if (File.Exists(probeFile)) File.Delete(probeFile); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
                if (probeDir != null)
                {
                    try { if (Directory.Exists(probeDir)) Directory.Delete(probeDir, true); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
            }
        }

        static Uri DownloadUri(ReleaseModule m)
        {
            var uri = new Uri(m.download_url, UriKind.Absolute);
            // A loopback feed permits an isolated offline acceptance test without credentials or external traffic.
            if (uri.Scheme == "http" && uri.IsLoopback && String.IsNullOrEmpty(uri.UserInfo)) return uri;
            if (uri.Scheme == "https" && uri.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase)
                && uri.IsDefaultPort && String.IsNullOrEmpty(uri.UserInfo)
                && uri.AbsolutePath.StartsWith("/Wunsch2048/Formloom/releases/download/", StringComparison.OrdinalIgnoreCase)) return uri;
            throw new InvalidDataException("组件下载地址不属于织形的发布渠道。");
        }

        sealed class DownloadProblem : IOException
        {
            internal DownloadProblem(string name, Exception cause)
                : base("下载「" + name + "」中断，请检查网络后点重试。", cause) { }
        }

        internal sealed class AccessDeniedProblem : UnauthorizedAccessException
        {
            internal AccessDeniedProblem(string path, string role, Exception cause)
                : base(FormatAccessDenied(path, role, cause != null ? cause.Message : null), cause) { }
        }

        static string ExtractDeniedPath(string rawMessage)
        {
            if (String.IsNullOrWhiteSpace(rawMessage)) return null;
            char[,] pairs = { { '“', '”' }, { '\'', '\'' }, { '"', '"' } };
            for (int i = 0; i < pairs.GetLength(0); i++)
            {
                int start = rawMessage.IndexOf(pairs[i, 0]);
                if (start < 0) continue;
                int end = rawMessage.IndexOf(pairs[i, 1], start + 1);
                if (end > start + 1)
                {
                    string candidate = rawMessage.Substring(start + 1, end - start - 1).Trim();
                    if (candidate.Length > 0) return candidate;
                }
            }
            return null;
        }

        internal static string FormatAccessDenied(string explicitPath, string role, string rawMessage)
        {
            string path = !String.IsNullOrWhiteSpace(explicitPath) ? explicitPath : ExtractDeniedPath(rawMessage);
            string target = String.IsNullOrWhiteSpace(role) ? "路径" : role;
            string location = !String.IsNullOrWhiteSpace(path)
                ? "（" + path + "）"
                : (!String.IsNullOrWhiteSpace(rawMessage) ? "（" + rawMessage.Trim() + "）" : "");
            return "无法写入" + target + location
                + "：权限不足、文件被占用或被安全软件拦截。请改选普通文件夹（如 D:\\Formloom，避开 Program Files、受控桌面/文档目录及压缩包预览窗口），彻底关闭旧版织形，并检查安全软件是否拦截后重试。";
        }

        internal static string FailureMessage(Exception error)
        {
            if (error == null) return "发生未知错误，请重试。";
            for (var cause = error; cause != null; cause = cause.InnerException)
            {
                if (cause is DownloadProblem) return cause.Message;
                if (cause is AccessDeniedProblem) return cause.Message;
                if (cause is PathTooLongException) return "目录路径太深，请选择离盘符更近的文件夹（例如 D:\\Formloom）。";
            }
            var root = error.GetBaseException();
            if (root is UnauthorizedAccessException || root is System.Security.SecurityException)
                return FormatAccessDenied(null, "路径", root.Message);
            return root.Message;
        }

        static void CopyLimited(Stream input, Stream output, long expected, Action<long> advanced, CancellationToken token, string downloadName = null)
        {
            var buffer = new byte[65536];
            long total = 0;
            while (true)
            {
                token.ThrowIfCancellationRequested();
                int n;
                try { n = input.Read(buffer, 0, buffer.Length); }
                catch (IOException error)
                {
                    token.ThrowIfCancellationRequested();
                    if (downloadName != null) throw new DownloadProblem(downloadName, error);
                    throw;
                }
                if (n == 0) break;
                total = checked(total + n);
                if (total > expected) throw new InvalidDataException("组件大小与便携版清单不一致。");
                output.Write(buffer, 0, n);
                if (advanced != null) advanced(total);
            }
            if (total != expected) throw new EndOfStreamException("组件下载或解压不完整，请重试。");
        }

        internal static void Download(ReleaseModule m, string output, Action<long> advanced, CancellationToken token)
        {
            string name;
            if (m.id == null || !Names.TryGetValue(m.id, out name)) name = "组件";
            try { DownloadFile(m, output, advanced, token, name); }
            catch (HttpRequestException e) { token.ThrowIfCancellationRequested(); throw new DownloadProblem(name, e); }
            catch (WebException e) { token.ThrowIfCancellationRequested(); throw new DownloadProblem(name, e); }
            catch (EndOfStreamException e) { throw new DownloadProblem(name, e); }
            catch (OperationCanceledException e) { token.ThrowIfCancellationRequested(); throw new DownloadProblem(name, e); }
            catch (TimeoutException e) { throw new DownloadProblem(name, e); }
        }

        static void DownloadFile(ReleaseModule m, string output, Action<long> advanced, CancellationToken token, string name)
        {
            var uri = DownloadUri(m);
            bool pinModelRedirects = m.id == "ai-models" && !uri.IsLoopback;
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            const int maxAttempts = 3;
            const int maxRangeResets = 2;
            int rangeResets = 0;
            Exception lastTransient = null;
            using (var handler = new HttpClientHandler { UseProxy = !uri.IsLoopback, UseDefaultCredentials = false,
                AllowAutoRedirect = !pinModelRedirects })
            using (var client = new HttpClient(handler))
            {
                client.Timeout = TimeSpan.FromMinutes(30);
                client.DefaultRequestHeaders.UserAgent.ParseAdd("Formloom-Portable/2.2");
                for (int attempt = 1; attempt <= maxAttempts; attempt++)
                {
                    token.ThrowIfCancellationRequested();
                    string outputDir = Path.GetDirectoryName(output);
                    if (!String.IsNullOrEmpty(outputDir)) CheckAncestors(outputDir);
                    NoLink(output);
                    long offset = 0;
                    if (File.Exists(output))
                    {
                        var existing = new FileInfo(output);
                        if (existing.Length > 0 && existing.Length < m.size_bytes) offset = existing.Length;
                        else File.Delete(output);
                    }
                    try
                    {
                        using (var response = DownloadResponse(client, uri, token, pinModelRedirects, offset))
                        {
                            if (offset > 0 && response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable)
                            {
                                NoLink(output);
                                if (File.Exists(output)) File.Delete(output);
                                offset = 0;
                                if (rangeResets < maxRangeResets)
                                {
                                    rangeResets++;
                                    attempt--;
                                    continue;
                                }
                                throw new InvalidDataException("服务器拒绝断点续传请求，请重试。");
                            }
                            bool resumed = offset > 0 && response.StatusCode == HttpStatusCode.PartialContent;
                            if (!resumed)
                            {
                                if (!response.IsSuccessStatusCode)
                                {
                                    int code = (int)response.StatusCode;
                                    bool transientStatus = code == 408 || code == 429 || (code >= 500 && code <= 599);
                                    if (!transientStatus)
                                        throw new InvalidDataException("组件下载失败（服务器返回 HTTP " + code + "），请确认网络连接或更新到最新安装包。");
                                    throw new HttpRequestException("HTTP " + code);
                                }
                                offset = 0;
                            }
                            var finalUri = response.RequestMessage.RequestUri;
                            if (!uri.IsLoopback && finalUri.Scheme != "https")
                                throw new InvalidDataException("组件下载未使用安全连接。");
                            if (resumed)
                            {
                                var range = response.Content.Headers.ContentRange;
                                if (range == null || !range.From.HasValue || !range.To.HasValue || !range.Length.HasValue
                                    || range.From.Value != offset
                                    || range.To.Value != m.size_bytes - 1
                                    || range.Length.Value != m.size_bytes)
                                {
                                    // Server returned unexpected partial range; restart cleanly from 0.
                                    NoLink(output);
                                    if (File.Exists(output)) File.Delete(output);
                                    offset = 0;
                                    if (rangeResets < maxRangeResets)
                                    {
                                        rangeResets++;
                                        attempt--;
                                        continue;
                                    }
                                    throw new InvalidDataException("服务器返回的断点续传范围异常，请重试。");
                                }
                            }
                            else if (response.Content.Headers.ContentLength.HasValue && response.Content.Headers.ContentLength.Value != m.size_bytes)
                            {
                                throw new InvalidDataException("服务器返回的组件长度与便携版清单不符。");
                            }
                            long expectedChunk = m.size_bytes - offset;
                            bool lengthMismatch = false;
                            using (var stream = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                            using (var active = CancellationTokenSource.CreateLinkedTokenSource(token))
                            using (var stop = active.Token.Register(stream.Dispose))
                            {
                                NoLink(output);
                                using (var outFile = new FileStream(output, resumed ? FileMode.Append : FileMode.Create, FileAccess.Write, FileShare.None))
                                {
                                    if (resumed && outFile.Length != offset)
                                    {
                                        lengthMismatch = true;
                                    }
                                    else
                                    {
                                        active.CancelAfter(TimeSpan.FromSeconds(90));
                                        try
                                        {
                                            CopyLimited(stream, outFile, expectedChunk, n => {
                                                active.CancelAfter(TimeSpan.FromSeconds(90));
                                                if (advanced != null) advanced(offset + n);
                                            }, active.Token, name);
                                            return;
                                        }
                                        catch (Exception)
                                        {
                                            token.ThrowIfCancellationRequested();
                                            if (active.IsCancellationRequested) throw new TimeoutException("组件下载长时间没有响应，请检查网络后重试。");
                                            throw;
                                        }
                                    }
                                }
                            }
                            if (lengthMismatch)
                            {
                                NoLink(output);
                                if (File.Exists(output)) File.Delete(output);
                                offset = 0;
                                if (rangeResets < maxRangeResets)
                                {
                                    rangeResets++;
                                    attempt--;
                                    continue;
                                }
                                throw new InvalidDataException("本地缓存分片长度发生变化，请重试。");
                            }
                        }
                    }
                    catch (InvalidDataException) { throw; }
                    catch (Exception ex)
                    {
                        if (token.IsCancellationRequested) throw;
                        bool transient = ex is HttpRequestException || ex is WebException || ex is IOException
                            || ex is TimeoutException || ex is DownloadProblem;
                        if (!transient || attempt >= maxAttempts) throw;
                        lastTransient = ex;
                        token.WaitHandle.WaitOne(attempt * 1500);
                    }
                }
            }
            if (lastTransient != null) throw lastTransient;
            throw new DownloadProblem(name, new InvalidDataException("组件下载未完成，请重试。"));
        }

        internal static bool OfficialModelDownload(Uri uri)
        {
            return uri != null && uri.IsAbsoluteUri && uri.Scheme == "https" && uri.IsDefaultPort &&
                String.IsNullOrEmpty(uri.UserInfo) &&
                (uri.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase) ||
                 uri.Host.Equals("release-assets.githubusercontent.com", StringComparison.OrdinalIgnoreCase) ||
                 uri.Host.Equals("objects.githubusercontent.com", StringComparison.OrdinalIgnoreCase) ||
                 uri.Host.Equals("github-releases.githubusercontent.com", StringComparison.OrdinalIgnoreCase));
        }

        static HttpResponseMessage DownloadResponse(HttpClient client, Uri uri, CancellationToken token, bool pinModelRedirects, long rangeOffset = 0)
        {
            for (int hop = 0; hop < 6; hop++)
            {
                if (pinModelRedirects && !OfficialModelDownload(uri))
                    throw new InvalidDataException("模型包下载跳转不属于织形的官方发布渠道。");
                HttpResponseMessage response;
                using (var hopCts = CancellationTokenSource.CreateLinkedTokenSource(token))
                {
                    hopCts.CancelAfter(TimeSpan.FromSeconds(90));
                    try
                    {
                        using (var req = new HttpRequestMessage(HttpMethod.Get, uri))
                        {
                            if (rangeOffset > 0)
                                req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(rangeOffset, null);
                            response = client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, hopCts.Token).GetAwaiter().GetResult();
                        }
                    }
                    catch (OperationCanceledException)
                    {
                        token.ThrowIfCancellationRequested();
                        throw new TimeoutException("服务器连接或响应超时，请检查网络后重试。");
                    }
                }
                int status = (int)response.StatusCode;
                if (!pinModelRedirects || status < 300 || status >= 400 || response.Headers.Location == null)
                    return response;
                using (response)
                    uri = new Uri(uri, response.Headers.Location);
            }
            throw new InvalidDataException("模型包下载跳转次数过多。");
        }

        internal static void ExpandTo(Stream input, string destination, long size, CancellationToken token, Action<long> advanced = null)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                using (var output = new FileStream(destination, FileMode.CreateNew))
                    CopyLimited(input, output, size, advanced, token);
            }
            catch (PathTooLongException)
            {
                throw new IOException("组件展开后的路径太长。请把组件目录选在更接近盘符的位置。");
            }
            catch (DirectoryNotFoundException)
            {
                if (destination.Length >= 260)
                    throw new IOException("组件展开后的路径太长。请把组件目录选在更接近盘符的位置。");
                throw;
            }
        }

        void Stage(ReleaseModule module, string archive, string scratch, CancellationToken token, Action<long> extracted)
        {
            var list = files[module.id];
            if (module.archive_type == "file")
            {
                string target = Path.Combine(scratch, list[0].StageName);
                using (var input = File.OpenRead(archive))
                    ExpandTo(input, target, list[0].bytes, token, extracted);
                if (!Matches(target, list[0], token)) throw new InvalidDataException("运行库安装程序校验失败。");
                return;
            }
            var required = list.ToDictionary(e => e.path, StringComparer.Ordinal);
            long done = 0;
            using (var zip = ZipFile.OpenRead(archive))
            {
                foreach (var z in zip.Entries)
                {
                    token.ThrowIfCancellationRequested();
                    string name = z.FullName.TrimEnd('/');
                    if (!SafeRelative(name)) throw new InvalidDataException("组件内出现无效路径。");
                    if (z.FullName.EndsWith("/")) continue;
                    InventoryEntry e;
                    if (!required.TryGetValue(name, out e)) continue; // Never unpack unlisted caches or overridden upstream files.
                    if (z.Length != e.bytes) throw new InvalidDataException("文件大小不匹配：" + name);
                    string dest = Path.Combine(scratch, e.StageName);
                    using (var input = z.Open())
                        ExpandTo(input, dest, e.bytes, token, n => extracted(done + n));
                    if (!Matches(dest, e, token)) throw new InvalidDataException("文件校验失败：" + name);
                    done += e.bytes;
                    required.Remove(name);
                }
            }
            if (required.Count > 0) throw new InvalidDataException("组件内缺少文件：" + required.Keys.First());
        }

        // Reclaim only our own temporary filenames inside a marked installation transaction.
        void ClearStage(string root, string relative)
        {
            string dir = relative.Length == 0 ? root : Destination(root, relative);
            if (!Directory.Exists(dir)) return;
            NoLink(dir);
            foreach (var entry in new DirectoryInfo(dir).EnumerateFileSystemInfos())
            {
                if ((entry.Attributes & FileAttributes.ReparsePoint) != 0 && IsReparseLink(entry.FullName)) continue;
                string rel = relative.Length == 0 ? entry.Name : relative + "/" + entry.Name;
                if ((entry.Attributes & FileAttributes.Directory) != 0)
                {
                    if (scratchDirs.Contains(rel)) ClearStage(root, rel);
                }
                else if (scratchFiles.Contains(rel)) File.Delete(entry.FullName);
            }
            if (!Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir, false);
        }

        static string PartialFileName(ReleaseModule module)
        {
            return module.id + "-" + module.sha256.Substring(0, 16).ToLowerInvariant() + ".part";
        }

        static string PartialArchivePath(string root, ReleaseModule module)
        {
            return Path.Combine(root, PartialDirName, PartialFileName(module));
        }

        void ReclaimPartials(string root)
        {
            string partialDir = Path.Combine(root, PartialDirName);
            if (!Directory.Exists(partialDir) || IsReparseLink(partialDir)) return;
            var activeNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string id in ModuleOrder)
                activeNames.Add(PartialFileName(manifest.modules[id]));
            try
            {
                foreach (var entry in new DirectoryInfo(partialDir).EnumerateFiles("*.part"))
                {
                    if ((entry.Attributes & FileAttributes.ReparsePoint) != 0 && IsReparseLink(entry.FullName)) continue;
                    if (!activeNames.Contains(entry.Name))
                    {
                        try { ClearReadOnly(entry.FullName); entry.Delete(); }
                        catch (IOException) { }
                        catch (UnauthorizedAccessException) { }
                    }
                }
                if (!Directory.EnumerateFileSystemEntries(partialDir).Any())
                    Directory.Delete(partialDir, false);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        void Reclaim(string root)
        {
            const string prefix = ScratchPrefix;
            foreach (var dir in new DirectoryInfo(root).EnumerateDirectories(prefix + "*"))
            {
                Guid id;
                if (!Guid.TryParseExact(dir.Name.Substring(prefix.Length), "N", out id)
                    || ((dir.Attributes & FileAttributes.ReparsePoint) != 0 && IsReparseLink(dir.FullName))) continue;
                try
                {
                    string marker = Path.Combine(dir.FullName, "owner");
                    var info = new FileInfo(marker);
                    if (!info.Exists || ((info.Attributes & FileAttributes.ReparsePoint) != 0 && IsReparseLink(info.FullName))
                        || info.Length > 128 || File.ReadAllText(marker) != "Formloom.Setup/1 " + catalogHash) continue;
                    ClearStage(dir.FullName, "");
                    if (!dir.EnumerateFileSystemInfos().Any(e => e.Name != "owner"))
                    {
                        File.Delete(marker);
                        Directory.Delete(dir.FullName, false);
                    }
                }
                catch (IOException) { /* An antivirus or another process may still hold a temporary file. */ }
                catch (UnauthorizedAccessException) { }
            }
            ReclaimPartials(root);
        }

        public void Apply(InstallPlan plan, Action<InstallProgress> progress, CancellationToken token)
        {
            var chosen = Active;
            if (plan == null || !SameHash(plan.CatalogHash, chosen.catalogHash))
                throw new InvalidDataException("计算引擎已调整，请重新检查组件。");
            if (chosen != this) { chosen.Apply(plan, progress, token); return; }
            string root = plan.AppFolder;
            string key;
            using (var hash = SHA256.Create()) key = Hex(hash.ComputeHash(Encoding.UTF8.GetBytes(root.ToUpperInvariant())));
            using (var mutex = new Mutex(false, @"Global\Formloom.Portable.Install." + key))
            {
                bool held;
                try { held = mutex.WaitOne(0); } catch (AbandonedMutexException) { held = true; }
                if (!held) throw new IOException("另一个织形窗口正在使用这个组件目录。");
                try { ApplyLocked(root, plan.NeedWebView, plan.Mode, progress, token); }
                finally { mutex.ReleaseMutex(); }
            }
        }

        void ApplyLocked(string root, bool needWebView, string mode, Action<InstallProgress> progress, CancellationToken token)
        {
            // Keep the public byte counters cumulative across network transfers.
            // The current local operation has its own counter in bytes or files.
            long downloaded = 0, networkTotal = 0;
            var observer = progress;
            if (observer != null) progress = p => {
                p.Bytes = downloaded;
                p.TotalBytes = networkTotal;
                observer(p);
            };
            var plan = Inspect(root, needWebView, mode, token, progress);
            networkTotal = plan.DownloadBytes;
            string catalog = Destination(root, "FILES.json");
            if (plan.Missing.Count == 0 && File.Exists(catalog)) { Reclaim(root); return; }
            bool known = File.Exists(catalog);
            if (!known && Directory.Exists(root))
            {
                foreach (var e in RequiredModules(needWebView, mode).SelectMany(id => files[id]))
                {
                    token.ThrowIfCancellationRequested();
                    string path = Destination(root, e.path);
                    if (File.Exists(path) && !Matches(path, e, token))
                        throw new InvalidDataException("目标目录已有其他内容，无法安全修复，请另选一个新文件夹。");
                }
            }
            CheckAncestors(root);
            EnsureWritableDirectory(root, "组件目录");
            Directory.CreateDirectory(root);
            Reclaim(root);
            string scratch = Path.Combine(root, ScratchPrefix + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(scratch);
            File.WriteAllText(Path.Combine(scratch, "owner"), "Formloom.Setup/1 " + catalogHash);
            try
            {
                foreach (ModuleItem item in plan.Missing)
                {
                    token.ThrowIfCancellationRequested();
                    ReleaseModule module = manifest.modules[item.Id];
                    string local = ArchivePath(module);
                    bool bundled = item.UseBundled;
                    bool reused = item.ReuseInstalled;
                    long partialOnDisk = 0;
                    if (!bundled && !reused)
                    {
                        string partialPath = PartialArchivePath(root, module);
                        if (File.Exists(partialPath) && !IsReparseLink(partialPath))
                        {
                            long existingLen = new FileInfo(partialPath).Length;
                            if (existingLen > 0 && existingLen <= module.size_bytes) partialOnDisk = existingLen;
                        }
                    }
                    long need = checked(files[item.Id].Sum(e => e.bytes) + (bundled || reused ? 0 : (module.size_bytes - partialOnDisk)));
                    string rootPath = Path.GetPathRoot(root);
                    if (!String.IsNullOrEmpty(rootPath) && rootPath.Length >= 2 && rootPath[1] == ':' && Char.IsLetter(rootPath[0]))
                    {
                        var drive = new DriveInfo(rootPath);
                        if (drive.IsReady && drive.AvailableFreeSpace < need)
                            throw new IOException("所选磁盘空间不足以下载和展开" + item.Name
                                + "（当前可用 " + FormatSpace(drive.AvailableFreeSpace) + "，至少需要 " + FormatSpace(need) + "），请清理空间或换选其他磁盘。");
                    }
                    if (!bundled && !reused)
                    {
                        string partialDir = Path.Combine(root, PartialDirName);
                        CheckAncestors(partialDir);
                        NoLink(partialDir);
                        Directory.CreateDirectory(partialDir);
                        local = PartialArchivePath(root, module);
                        NoLink(local);
                        long previous = downloaded;
                        bool alreadyComplete = File.Exists(local) && new FileInfo(local).Length == module.size_bytes
                            && ValidArchive(module, local, token);
                        if (alreadyComplete)
                        {
                            downloaded = previous + module.size_bytes;
                        }
                        else
                        {
                            var status = InstallProgress.Stage(progress, "正在下载" + item.Name, module.size_bytes);
                            Download(module, local, n => { downloaded = previous + n; status(n); }, token);
                        }
                    }
                    string stage = Path.Combine(scratch, item.Id);
                    Directory.CreateDirectory(stage);
                    if (reused)
                    {
                        StageInstalled(item.Id, stage, token, InstallProgress.Stage(progress,
                            "正在从旧版复制并校验" + item.Name, files[item.Id].Sum(e => e.bytes)));
                    }
                    else
                    {
                        var verified = InstallProgress.Stage(progress, "正在校验组件包 · " + item.Name, module.size_bytes);
                        if (!ValidArchive(module, local, token, verified))
                        {
                            if (!bundled && File.Exists(local))
                            {
                                NoLink(local);
                                File.Delete(local);
                            }
                            throw new InvalidDataException(item.Id == "app-core" ?
                                "自带织形程序包缺失或损坏。请重新获取并解压完整 Windows 安装包。" :
                                item.Name + "校验失败，请重试。");
                        }
                        Stage(module, local, stage, token, InstallProgress.Stage(progress,
                            "正在解包并校验" + item.Name, files[item.Id].Sum(e => e.bytes)));
                    }
                    long installed = 0;
                    var written = InstallProgress.Stage(progress, "正在安装" + item.Name, files[item.Id].Count, true);
                    foreach (var e in files[item.Id])
                    {
                        token.ThrowIfCancellationRequested();
                        string dest = Destination(root, e.path);
                        CheckAncestors(Path.GetDirectoryName(dest));
                        NoLink(dest);
                        if (!Matches(dest, e, token)) Publish(Path.Combine(stage, e.StageName), dest);
                        written(++installed);
                    }
                    ClearStage(scratch, item.Id);
                    if (!bundled && !reused)
                    {
                        NoLink(local);
                        if (File.Exists(local)) File.Delete(local);
                    }
                }
                if (!known)
                {
                    string pin = Path.Combine(scratch, "inventory");
                    File.Copy(inventoryPath, pin);
                    Publish(pin, catalog);
                }
                InstallProgress.Stage(progress, "组件已就绪", 0);
            }
            finally { Reclaim(root); }
        }
    }
}
