using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace Formloom.Portable
{
    internal static class RuntimeRepair
    {
        static readonly CancellationToken Token = CancellationToken.None;

        static string Resource(string name)
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using (var reader = new StreamReader(stream)) return reader.ReadToEnd();
        }

        static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            try
            {
                bool models = args.Length == 3 && args[2] == "ai-models";
                if (args.Length != 2 && !models) throw new ArgumentException("缺少组件目录或数据目录。");
                var root = Path.GetFullPath(Installer.StripVerbatimPrefix(args[0]));
                var data = Path.GetFullPath(Installer.StripVerbatimPrefix(args[1]));
                WithLock("Install", root, () => {
                    if (models) InstallModels(root, data);
                    else Repair(root, data);
                });
                return 0;
            }
            catch (Exception error)
            {
                Console.WriteLine("error\t" + Installer.FailureMessage(error).Replace('\r', ' ').Replace('\n', ' '));
                return 1;
            }
        }

        static void Progress(string message) { Console.WriteLine("progress\t" + message); }

        static void ModelProgress(string phase, string message, long completed, long total)
        {
            Console.WriteLine("model-progress\t" +
                new JavaScriptSerializer().Serialize(new { phase, message, completed_bytes = completed, total_bytes = total }));
        }

        static void WithLock(string kind, string directory, Action work)
        {
            var identity = directory.TrimEnd('\\').ToUpperInvariant();
            string key;
            using (var sha = SHA256.Create())
                key = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(identity))).Replace("-", "").ToLowerInvariant();
            using (var gate = new Mutex(false, @"Global\Formloom.Portable." + kind + "." + key))
            {
                bool locked;
                try { locked = gate.WaitOne(0); }
                catch (AbandonedMutexException) { locked = true; }
                if (!locked) throw new IOException("另一个织形窗口正在安装组件。");
                try { work(); }
                finally { gate.ReleaseMutex(); }
            }
        }

        sealed class RuntimeMarker
        {
            public string engine { get; set; }
            public string backend { get; set; }
        }

        static bool VulkanInstalled(string root)
        {
            string marker = Path.Combine(root, "engine-profile.json");
            string slot = Installer.Destination(root, "service/unified/service/portrait-runtime.json");
            Installer.NoLink(marker);
            Installer.CheckAncestors(Path.GetDirectoryName(slot));
            Installer.NoLink(slot);
            var json = new JavaScriptSerializer();
            bool layout = Directory.Exists(Installer.Destination(root, "service/unified/portrait-vulkan")) ||
                Directory.Exists(Installer.Destination(root, "service/unified/mark-vulkan"));
            if (new FileInfo(slot).Exists && new FileInfo(slot).Length > 1024 * 1024)
                throw new InvalidDataException("引擎配置过大，请用安装向导修复。");
            var portrait = File.Exists(slot) ? json.Deserialize<RuntimeMarker>(File.ReadAllText(slot)) : null;
            if ((portrait != null && portrait.backend == "vulkan") || (portrait == null && layout))
            {
                if (File.Exists(marker))
                {
                    if (new FileInfo(marker).Length > 4096)
                        throw new InvalidDataException("通用引擎配置无效。");
                    var profile = json.Deserialize<RuntimeMarker>(File.ReadAllText(marker));
                    if (profile == null || profile.engine != "vulkan")
                        throw new InvalidDataException("通用引擎配置与安装文件不一致。");
                }
                return true;
            }
            if (layout || File.Exists(marker) || (portrait != null && portrait.backend != null && portrait.backend != "cuda"))
                throw new InvalidDataException("计算引擎与安装文件不一致，请用双引擎安装向导修复。");
            return false;
        }

        // The runtime ZIP is pinned in the host. Bind each member to this
        // installation's catalog as well so a runtime repair cannot cover up
        // a missing program file, a mismatched profile or a stale CUDA tree.
        static Dictionary<string, InventoryEntry> VulkanFiles(string root, ReleaseModule module, HashSet<string> required)
        {
            string path = Path.Combine(root, "FILES.json");
            Installer.NoLink(path);
            if (!File.Exists(path) || new FileInfo(path).Length > 12 * 1024 * 1024)
                throw new InvalidDataException("通用引擎安装清单缺失或损坏。");
            var inventory = new JavaScriptSerializer { MaxJsonLength = 12 * 1024 * 1024 }
                .Deserialize<Inventory>(File.ReadAllText(path));
            if (inventory == null || inventory.schema != 1 || inventory.files == null)
                throw new InvalidDataException("通用引擎安装清单无效。");
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var pins = new Dictionary<string, InventoryEntry>(StringComparer.Ordinal);
            foreach (var item in inventory.files)
            {
                if (item == null || !Installer.SafeRelative(item.path) || !seen.Add(item.path) ||
                    item.sha256 == null || item.sha256.Length != 64 || item.bytes < 0 ||
                    item.path.StartsWith("service/deps/cuda/", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("通用引擎文件清单不完整或混入其他引擎。");
                string kind = Installer.Classify(item.path);
                if (kind != "app-core" && kind != "runtime-base") continue;
                string dest = Installer.Destination(root, item.path);
                Installer.CheckAncestors(Path.GetDirectoryName(dest));
                Installer.NoLink(dest);
                if (kind == "runtime-base") pins.Add(item.path, item);
                if (kind == "runtime-base" && !File.Exists(dest) && !Directory.Exists(dest)) continue;
                if (!ModelMatches(dest, item))
                    throw new InvalidDataException("程序文件损坏，请用双引擎安装向导修复：" + item.path);
            }
            if (pins.Count != module.file_count || pins.Values.Sum(item => item.bytes) != module.unpacked_bytes ||
                !required.All(pins.ContainsKey) || !seen.Contains("service/unified/service/probe_vulkan.py") ||
                !seen.Contains("service/unified/service/portrait-runtime.json") ||
                Directory.Exists(Installer.Destination(root, "service/deps/cuda")))
                throw new InvalidDataException("本机引擎与通用运行包不匹配，请用双引擎安装向导修复。");
            return pins;
        }

        internal static Dictionary<string, InventoryEntry> CudaFiles(string root, HashSet<string> required)
        {
            string path = Path.Combine(root, "FILES.json");
            Installer.NoLink(path);
            if (!File.Exists(path) || new FileInfo(path).Length > 12 * 1024 * 1024)
                throw new InvalidDataException("安装清单缺失或损坏，请运行 Formloom.Setup.exe 或重新解压最新安装包修复。");
            Inventory inventory;
            try
            {
                inventory = new JavaScriptSerializer { MaxJsonLength = 12 * 1024 * 1024 }
                    .Deserialize<Inventory>(File.ReadAllText(path));
            }
            catch (ArgumentException)
            {
                throw new InvalidDataException("安装清单无效，请运行 Formloom.Setup.exe 或重新解压最新安装包修复。");
            }
            catch (InvalidOperationException)
            {
                throw new InvalidDataException("安装清单无效，请运行 Formloom.Setup.exe 或重新解压最新安装包修复。");
            }
            if (inventory == null || inventory.schema != 1 || inventory.files == null)
                throw new InvalidDataException("安装清单无效，请运行 Formloom.Setup.exe 或重新解压最新安装包修复。");
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var pins = new Dictionary<string, InventoryEntry>(StringComparer.Ordinal);
            foreach (var item in inventory.files)
            {
                if (item == null || !Installer.SafeRelative(item.path) || !seen.Add(item.path) ||
                    !Installer.ValidHash(item.sha256) || item.bytes < 0)
                    throw new InvalidDataException("安装文件清单不完整或已损坏，请运行 Formloom.Setup.exe 或重新解压最新安装包修复。");
                if (item.path.Equals("engine-profile.json", StringComparison.OrdinalIgnoreCase) ||
                    item.path.StartsWith("service/unified/portrait-vulkan/", StringComparison.OrdinalIgnoreCase) ||
                    item.path.StartsWith("service/unified/mark-vulkan/", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("安装清单属于通用引擎，与当前标准运行环境不匹配，请用双引擎安装向导修复。");
                if (Installer.Classify(item.path) == "runtime-base")
                    pins.Add(item.path, item);
            }
            if (!required.All(pins.ContainsKey))
                throw new InvalidDataException("安装清单缺少启动所需的运行文件记录，请运行 Formloom.Setup.exe 或重新解压最新安装包修复。");
            return pins;
        }

        static InvalidDataException CoreOverrideMissingError(List<string> missingOverrides)
        {
            missingOverrides.Sort(StringComparer.OrdinalIgnoreCase);
            int shown = Math.Min(3, missingOverrides.Count);
            string sample = String.Join("、", missingOverrides.Take(shown).ToArray());
            if (missingOverrides.Count > shown)
                sample += " 等 " + missingOverrides.Count + " 个文件";
            return new InvalidDataException(
                "部分运行文件已随新版程序更新，基础运行包无法补齐：" + sample +
                "。请运行 Formloom.Setup.exe 或重新解压最新安装包来补齐更新后的运行文件。");
        }

        static void Repair(string root, string data)
        {
            Installer.CheckAncestors(root);
            if (!File.Exists(Path.Combine(root, "Formloom.exe")) ||
                !File.Exists(Path.Combine(root, "service", "start_service.py")))
                throw new IOException("找不到当前核心包，请完整解压织形。");
            bool vulkan = VulkanInstalled(root);
            var required = new HashSet<string>(Resource(vulkan ? "runtime-vulkan-required.txt" : "runtime-required.txt")
                .Split(new[] {'\r', '\n'}, StringSplitOptions.RemoveEmptyEntries), StringComparer.OrdinalIgnoreCase);
            if (required.All(name => File.Exists(Installer.Destination(root, name)))) return;
            var module = new JavaScriptSerializer().Deserialize<ReleaseModule>(
                Resource(vulkan ? "runtime-vulkan.json" : "runtime-base.json"));
            var pins = vulkan ? VulkanFiles(root, module, required) : CudaFiles(root, required);
            var cacheDir = Path.Combine(data, "runtime-repair", "cache");
            Installer.CheckAncestors(cacheDir);
            Directory.CreateDirectory(cacheDir);
            WithLock("RuntimeCache", cacheDir, () => RepairFromCache(root, cacheDir, module, required, pins, vulkan));
            if (required.Any(name => !File.Exists(Installer.Destination(root, name))))
                throw new IOException("仍有启动组件缺失，请重试。");
            Progress("基础运行环境已就绪");
        }

        static void InstallModels(string root, string data)
        {
            Installer.CheckAncestors(root);
            Program.InstallMode(data); // Validate the settings path before touching installation files.
            var module = new JavaScriptSerializer().Deserialize<ReleaseModule>(Resource("ai-models.json"));
            var catalog = Path.Combine(root, "FILES.json");
            Installer.NoLink(catalog);
            if (!File.Exists(catalog) || new FileInfo(catalog).Length > 12 * 1024 * 1024)
                throw new InvalidDataException("找不到本版织形的完整组件清单。");
            var inventory = new JavaScriptSerializer { MaxJsonLength = 12 * 1024 * 1024 }
                .Deserialize<Inventory>(File.ReadAllText(catalog));
            if (inventory == null || inventory.schema != 1 || inventory.files == null)
                throw new InvalidDataException("织形组件清单无效。");
            var entries = inventory.files.Where(item => item != null && item.path != null &&
                Installer.Classify(item.path) == "ai-models").ToArray();
            if (entries.Length != module.file_count || module.members == null ||
                !new HashSet<string>(module.members, StringComparer.Ordinal).SetEquals(
                    entries.Select(item => item.path.Substring(Installer.ModelWeights.Length))) ||
                entries.Any(item => !Installer.SafeRelative(item.path)
                || item.path.Length == Installer.ModelWeights.Length
                || item.path.Substring(Installer.ModelWeights.Length).Contains("/")
                || item.bytes <= 0 || item.sha256 == null || item.sha256.Length != 64)
                || entries.Select(item => item.path).Distinct(StringComparer.OrdinalIgnoreCase).Count() != entries.Length
                || entries.Sum(item => item.bytes) != module.unpacked_bytes)
                throw new InvalidDataException("本版模型清单和官方模型包不匹配。");
            var weights = Installer.Destination(root, Installer.ModelWeights.TrimEnd('/'));
            Installer.CheckAncestors(weights);
            if (!entries.All(item => ModelMatches(Installer.Destination(root, item.path), item)))
            {
                var cacheDir = Path.Combine(data, "runtime-repair", "cache");
                Installer.CheckAncestors(cacheDir);
                Directory.CreateDirectory(cacheDir);
                WithLock("RuntimeCache", cacheDir, () => {
                    string archive = CachedArchive(cacheDir, module, "本地 AI 模型");
                    using (var stream = OpenVerifiedCache(archive, module, "本地 AI 模型"))
                    using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                        PublishModelDirectory(weights, zip, entries);
                });
            }
            Program.SaveInstallMode(data, "full");
            ModelProgress("complete", "本地 AI 模型已校验并安装", module.unpacked_bytes, module.unpacked_bytes);
        }

        static bool ModelMatches(string path, InventoryEntry entry)
        {
            Installer.NoLink(path);
            return File.Exists(path) && new FileInfo(path).Length == entry.bytes &&
                String.Equals(Installer.HashFile(path, Token), entry.sha256, StringComparison.OrdinalIgnoreCase);
        }

        static void PublishModelDirectory(string weights, ZipArchive zip, InventoryEntry[] entries)
        {
            var expected = entries.ToDictionary(item => item.path, StringComparer.Ordinal);
            var names = new HashSet<string>(entries.Select(item => Path.GetFileName(item.path)), StringComparer.OrdinalIgnoreCase);
            if (zip.Entries.Count != expected.Count || zip.Entries.Select(entry => entry.FullName)
                .Distinct(StringComparer.Ordinal).Count() != expected.Count ||
                zip.Entries.Any(entry => !expected.ContainsKey(entry.FullName) ||
                    entry.Length != expected[entry.FullName].bytes))
                throw new InvalidDataException("模型包内容与本版发布清单不一致。");
            CheckSpace(Path.GetDirectoryName(weights), entries.Sum(item => item.bytes), "本地 AI 模型");
            var suffix = Guid.NewGuid().ToString("N");
            var stage = weights + ".stage-" + suffix;
            var backup = weights + ".previous-" + suffix;
            Installer.CheckAncestors(weights);
            Installer.EnsureWritableDirectory(Path.GetDirectoryName(weights), "本地 AI 模型目录");
            Directory.CreateDirectory(stage);
            try
            {
                long completed = 0, total = entries.Sum(item => item.bytes);
                ModelProgress("extract", "正在解包并逐文件校验本地 AI 模型…", completed, total);
                foreach (var entry in zip.Entries)
                {
                    var name = Path.GetFileName(entry.FullName);
                    var target = Path.Combine(stage, name);
                    using (var stream = entry.Open()) Installer.ExpandTo(stream, target, entry.Length, Token);
                    if (!ModelMatches(target, expected[entry.FullName]))
                        throw new InvalidDataException("模型文件校验失败：" + name);
                    completed += entry.Length;
                    ModelProgress("extract", "正在解包并逐文件校验本地 AI 模型…", completed, total);
                }
                Installer.CheckAncestors(weights);
                if (Directory.Exists(weights))
                {
                    // Preserve local add-ons. They aren't part of the official archive.
                    foreach (var file in new DirectoryInfo(weights).EnumerateFileSystemInfos())
                    {
                        Installer.NoLink(file.FullName);
                        if ((file.Attributes & FileAttributes.Directory) != 0)
                            throw new IOException("模型目录内含独立文件夹，无法安全替换：" + file.Name);
                        if (!names.Contains(file.Name)) File.Copy(file.FullName, Path.Combine(stage, file.Name));
                    }
                    Directory.Move(weights, backup);
                }
                try { Directory.Move(stage, weights); }
                catch
                {
                    if (Directory.Exists(backup) && !Directory.Exists(weights)) Directory.Move(backup, weights);
                    throw;
                }
                // The previous official files are superseded. Remove only files in this transaction directory.
                ClearModelStage(backup);
            }
            finally { ClearModelStage(stage); }
        }

        static void ClearModelStage(string folder)
        {
            if (!Directory.Exists(folder)) return;
            try
            {
                Installer.NoLink(folder);
                foreach (var path in Directory.EnumerateFiles(folder))
                {
                    Installer.NoLink(path);
                    File.Delete(path);
                }
                Directory.Delete(folder);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        static void RepairFromCache(string root, string cacheDir, ReleaseModule module, HashSet<string> required,
            Dictionary<string, InventoryEntry> pins, bool vulkan)
        {
            string archive = CachedArchive(cacheDir, module, "基础运行环境");
            using (var stream = OpenVerifiedCache(archive, module, "基础运行环境"))
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                InstallMissing(root, zip, module, required, pins, vulkan);
        }

        static string CachedArchive(string cacheDir, ReleaseModule module, string label)
        {
            var archive = Path.Combine(cacheDir, module.asset_name);
            Installer.NoLink(archive);
            if (!File.Exists(archive))
            {
                CheckSpace(cacheDir, module.size_bytes, label);
                var partial = archive + "." + Guid.NewGuid().ToString("N") + ".part";
                try
                {
                    bool isModels = module.id == "ai-models";
                    if (isModels) ModelProgress("download", "正在下载" + label + "…", 0, module.size_bytes);
                    else Progress("正在下载" + label + "…");
                    var timer = Stopwatch.StartNew();
                    Installer.Download(module, partial, done => {
                        if (timer.ElapsedMilliseconds < 180 && done != module.size_bytes) return;
                        if (isModels) ModelProgress("download", "正在下载" + label + "…", done, module.size_bytes);
                        else Progress("正在下载" + label + "… " + (100 * done / module.size_bytes) + "%");
                        timer.Restart();
                    }, Token);
                    VerifyArchive(partial, module, label);
                    if (!File.Exists(archive)) File.Move(partial, archive);
                }
                finally { File.Delete(partial); }
            }
            if (module.id == "ai-models") ModelProgress("verify", "正在校验" + label + "…", 0, module.size_bytes);
            else Progress("正在校验" + label + "…");
            Installer.NoLink(archive);
            return archive;
        }

        static FileStream OpenVerifiedCache(string path, ReleaseModule module, string label)
        {
            var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            try
            {
                VerifyArchive(path, module, label);
                return stream;
            }
            catch (InvalidDataException)
            {
                stream.Dispose();
                // Only this program's exact cache entry is disposable.
                Installer.NoLink(path);
                File.Delete(path);
                throw;
            }
            catch
            {
                stream.Dispose();
                throw;
            }
        }

        static void VerifyArchive(string path, ReleaseModule module, string label)
        {
            if (new FileInfo(path).Length != module.size_bytes ||
                !String.Equals(Installer.HashFile(path, Token), module.sha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException(label + "校验失败，请重试下载。");
        }

        internal static void CheckSpace(string root, long size, string label)
        {
            string rootPath = Path.GetPathRoot(root);
            if (String.IsNullOrEmpty(rootPath) || rootPath.Length < 2 || rootPath[1] != ':' || !Char.IsLetter(rootPath[0]))
                return;
            var drive = new DriveInfo(rootPath);
            if (drive.IsReady && drive.AvailableFreeSpace < size)
                throw new IOException("磁盘空间不足，无法补装" + label + "。");
        }

        internal static void InstallMissing(string root, ZipArchive zip, ReleaseModule module, HashSet<string> required,
            Dictionary<string, InventoryEntry> pins, bool vulkan)
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var missing = new List<ZipArchiveEntry>();
            var overrideMissing = new List<string>();
            long total = 0;
            foreach (var entry in zip.Entries)
            {
                var name = entry.FullName;
                if (!Installer.SafeRelative(name) || Installer.Classify(name) != "runtime-base" || !seen.Add(name))
                    throw new InvalidDataException("运行包含有无效或重复文件。");
                InventoryEntry pin = null;
                if (pins != null)
                {
                    if (!pins.TryGetValue(name, out pin))
                        throw new InvalidDataException(vulkan
                            ? "通用引擎运行包和本机清单不匹配。"
                            : "基础运行包和本机清单不匹配，请运行 Formloom.Setup.exe 或重新解压最新安装包修复。");
                    if (vulkan && pin.bytes != entry.Length)
                        throw new InvalidDataException("通用引擎运行包和本机清单不匹配。");
                }
                total = checked(total + entry.Length);
                var target = Installer.Destination(root, name);
                Installer.CheckAncestors(Path.GetDirectoryName(target));
                Installer.NoLink(target);
                if (Directory.Exists(target)) throw new IOException("组件文件位置被同名目录占用：" + name);
                if (!File.Exists(target))
                {
                    if (pin != null && !vulkan && pin.bytes != entry.Length)
                        overrideMissing.Add(name);
                    else
                        missing.Add(entry);
                }
            }
            if (seen.Count != module.file_count || total != module.unpacked_bytes || !required.IsSubsetOf(seen))
                throw new InvalidDataException("运行包内容与官方清单不一致。");
            if (pins != null && !vulkan)
            {
                foreach (var kv in pins)
                {
                    if (seen.Contains(kv.Key)) continue;
                    var target = Installer.Destination(root, kv.Key);
                    Installer.CheckAncestors(Path.GetDirectoryName(target));
                    Installer.NoLink(target);
                    if (Directory.Exists(target)) throw new IOException("组件文件位置被同名目录占用：" + kv.Key);
                    if (!File.Exists(target)) overrideMissing.Add(kv.Key);
                }
            }
            if (overrideMissing.Count > 0)
                throw CoreOverrideMissingError(overrideMissing);
            if (missing.Count == 0) return;
            CheckSpace(root, missing.Sum(entry => entry.Length), "基础运行环境");
            Installer.EnsureWritableDirectory(root, "组件目录");
            var stage = Path.Combine(root, ".runtime-" + Guid.NewGuid().ToString("N").Substring(0, 10));
            Directory.CreateDirectory(stage);
            try
            {
                Progress("正在展开基础运行环境…");
                var stagedPaths = new Dictionary<string, string>(StringComparer.Ordinal);
                for (int index = 0; index < missing.Count; index++)
                {
                    var entry = missing[index];
                    string staged = Path.Combine(stage, "f" + index.ToString("x"));
                    using (var input = entry.Open()) Installer.ExpandTo(input, staged, entry.Length, Token);
                    if (pins != null && !ModelMatches(staged, pins[entry.FullName]))
                    {
                        if (vulkan)
                            throw new InvalidDataException("通用引擎组件校验失败：" + entry.FullName);
                        overrideMissing.Add(entry.FullName);
                        continue;
                    }
                    stagedPaths.Add(entry.FullName, staged);
                }
                if (overrideMissing.Count > 0)
                    throw CoreOverrideMissingError(overrideMissing);
                Progress("正在安装基础运行环境…");
                // Probe files are promoted last, so an interrupted install can still be retried.
                foreach (var entry in missing.OrderBy(entry => required.Contains(entry.FullName)))
                {
                    var target = Installer.Destination(root, entry.FullName);
                    Installer.CheckAncestors(Path.GetDirectoryName(target));
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    Installer.NoLink(target);
                    if (!File.Exists(target))
                        Installer.PromoteFile(stagedPaths[entry.FullName], target);
                }
            }
            finally
            {
                try
                {
                    if (Directory.Exists(stage) && !Installer.IsReparseLink(stage))
                        Directory.Delete(stage, true);
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }
}
