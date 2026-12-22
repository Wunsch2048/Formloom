using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Formloom.Portable
{
    // Keep the install-time checks in sync with gpu_platform.py, H2 mixed_backend.py
    // and device_select.py. The service still runs its own shader and buffer tests.
    internal sealed class EngineProbe
    {
        internal sealed class Adapter
        {
            // Empty issue means the module can use this device. Null is a broken report.
            public string Name { get; set; }
            public int Type { get; set; }
            public string PortraitIssue { get; set; }
            public string MarkIssue { get; set; }

            internal static Adapter Unavailable(string issue)
            {
                return new Adapter { Name = "", PortraitIssue = issue, MarkIssue = issue };
            }
        }

        internal readonly Adapter Cuda, Portrait, Mark;
        internal bool HasCuda { get { return Cuda.PortraitIssue.Length == 0; } }
        internal bool HasVulkan { get { return Portrait.PortraitIssue.Length == 0 || Mark.MarkIssue.Length == 0; } }
        internal string Recommended { get { return HasCuda ? "cuda" : HasVulkan ? "vulkan" : "none"; } }

        internal EngineProbe(Adapter[] cuda, Adapter[] vulkan)
        {
            Cuda = cuda.FirstOrDefault(d => d.PortraitIssue.Length == 0) ?? cuda.First();
            var preferred = vulkan.OrderByDescending(d => d.Type == 2).ToArray();
            Portrait = preferred.FirstOrDefault(d => d.PortraitIssue.Length == 0) ?? preferred[0];
            Mark = preferred.FirstOrDefault(d => d.MarkIssue.Length == 0) ?? preferred[0];
        }

        internal string Caption(string selected)
        {
            string device = selected == "cuda" ? Cuda.Name :
                (Portrait.PortraitIssue.Length > 0 ? Mark.Name : Portrait.Name);
            if (String.IsNullOrWhiteSpace(device))
                device = new[] { Cuda.Name, Portrait.Name, Mark.Name }.FirstOrDefault(s => s.Length > 0);
            return String.IsNullOrWhiteSpace(device) ? "计算引擎 · 暂无可用显卡" : "计算引擎 · " + device;
        }

        internal string Explain(string selected)
        {
            string vk = Portrait.PortraitIssue.Length == 0 ? "" : "立绘生图" + Portrait.PortraitIssue;
            if (Mark.MarkIssue.Length > 0)
                vk = Portrait.PortraitIssue == Mark.MarkIssue ? Mark.MarkIssue :
                    (vk.Length > 0 ? vk + "，" : "") + "车标字标" + Mark.MarkIssue;
            if (selected == "none")
                return Cuda.PortraitIssue + "。" + vk + "。\n完整模式仍可使用选车排雷、抠图配色、CPU 车标、打包导出与贴图/涂装编辑。";
            if (selected == "cuda" && !HasCuda)
                return "当前目录使用标准引擎。" + Cuda.PortraitIssue + "。切换引擎请选择新目录。";
            if (selected == "vulkan" && !HasVulkan)
                return "当前目录使用通用引擎。" + vk + "。\n完整模式仍可使用选车排雷、抠图配色、CPU 车标、打包导出与贴图/涂装编辑。";
            string first = HasCuda ? "标准版画质与速度更佳。" : Cuda.PortraitIssue + "。";
            if (!HasVulkan) return first + vk + "。";
            string text = first + "通用版跨显卡支持（AMD / Intel / NVIDIA）且更省显存。";
            if (vk.Length > 0) text += "\n通用版 " + vk + "。";
            if (Portrait.Type == 1 || Mark.Type == 1)
                text += (vk.Length == 0 ? "\n" : "") + "核显可运行但耗时较长。";
            return text;
        }

        internal static async Task<EngineProbe> Detect()
        {
            // A broken driver must not close setup or mask the other API's result.
            var cuda = Task.Run(() => ReadChild("cuda", "CUDA"));
            var vulkan = Task.Run(() => ReadChild("vulkan", "Vulkan"));
            await Task.WhenAll(cuda, vulkan).ConfigureAwait(false);
            return new EngineProbe(cuda.Result, vulkan.Result);
        }

        internal static Adapter[] ParseReport(string json)
        {
            var devices = new JavaScriptSerializer().Deserialize<Adapter[]>(json);
            if (devices == null || devices.Length == 0 || devices.Length > 64 ||
                devices.Any(d => d == null || d.Name == null || d.PortraitIssue == null || d.MarkIssue == null ||
                    (String.IsNullOrWhiteSpace(d.Name) && (d.PortraitIssue == "" || d.MarkIssue == ""))))
                throw new InvalidDataException("显卡探测结果不完整。");
            return devices;
        }

        static Adapter[] ReadChild(string argument, string label)
        {
            try
            {
                var info = new ProcessStartInfo(Application.ExecutablePath, "--probe-engine " + argument)
                {
                    UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
                };
                using (var process = Process.Start(info))
                {
                    var output = process.StandardOutput.ReadToEndAsync();
                    if (!process.WaitForExit(15000))
                    {
                        try { process.Kill(); } catch (InvalidOperationException) { }
                        return new[] { Adapter.Unavailable(label + " 驱动检测超时") };
                    }
                    if (process.ExitCode == 0 && output.Wait(1000))
                        return ParseReport(output.Result);
                }
            }
            catch (Exception) { /* Driver, child process or malformed reply. */ }
            return new[] { Adapter.Unavailable(label + " 检测失败，请检查显卡驱动") };
        }

        internal static int RunChild(string api)
        {
            if (api != "cuda" && api != "vulkan") return 2;
            Adapter[] report;
            try
            {
                SetErrorMode(0x0001 | 0x0002); // Avoid driver failure dialogs in this child process only.
                report = api == "cuda" ? ReadCuda() : ReadVulkan();
            }
            catch (DllNotFoundException)
            {
                report = new[] { Adapter.Unavailable(api == "cuda" ? "未检测到 NVIDIA CUDA 驱动" : "缺少 Vulkan 1.2 驱动") };
            }
            catch (EntryPointNotFoundException)
            {
                report = new[] { Adapter.Unavailable(api == "cuda" ? "需更新 NVIDIA 驱动以支持 CUDA 12" : "需更新驱动以支持 Vulkan 1.2") };
            }
            catch (Exception) { return 1; }
            var buffer = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(report));
            using (var stream = Console.OpenStandardOutput()) stream.Write(buffer, 0, buffer.Length);
            return 0;
        }

        [DllImport("kernel32.dll")] static extern uint SetErrorMode(uint flags);
        const DllImportSearchPath SystemOnly = DllImportSearchPath.System32;
        const string CudaDriver = "nvcuda.dll", VulkanLoader = "vulkan-1.dll";
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(CudaDriver)] static extern int cuInit(uint flags);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(CudaDriver)] static extern int cuDriverGetVersion(out int version);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(CudaDriver)] static extern int cuDeviceGetCount(out int count);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(CudaDriver)] static extern int cuDeviceGet(out int device, int index);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(CudaDriver)] static extern int cuDeviceGetName([Out] byte[] name, int len, int device);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(CudaDriver)] static extern int cuDeviceGetAttribute(out int value, int attribute, int device);

        internal static Adapter CudaAdapter(string name, int driver, int major, int minor)
        {
            string issue = name.IndexOf("RTX", StringComparison.OrdinalIgnoreCase) < 0 ? "标准版需要 NVIDIA RTX 独显" :
                driver < 12000 ? "需更新 NVIDIA 驱动以支持 CUDA 12" :
                (major < 7 || (major == 7 && minor < 5)) ? "标准版需要 CUDA 算力 7.5 及以上" : "";
            return new Adapter { Name = name, Type = 2, PortraitIssue = issue, MarkIssue = issue };
        }

        static string DeviceName(byte[] buffer, int offset)
        {
            return Encoding.UTF8.GetString(buffer, offset, 256).Split('\0')[0].Trim();
        }

        static Adapter[] ReadCuda()
        {
            int driver, count;
            if (Environment.GetEnvironmentVariable("FORMLOOM_DISABLE_CUDA") == "1")
                return new[] { Adapter.Unavailable("当前环境已禁用 CUDA") };
            if (cuDriverGetVersion(out driver) != 0 || cuInit(0) != 0)
                return new[] { Adapter.Unavailable(driver > 0 && driver < 12000 ?
                    "需更新 NVIDIA 驱动以支持 CUDA 12" : "未能启动 NVIDIA CUDA 驱动") };
            if (cuDeviceGetCount(out count) != 0 || count < 1 || count > 64)
                return new[] { Adapter.Unavailable("未检测到可用的 NVIDIA 独显") };
            var result = new List<Adapter>();
            for (int i = 0; i < count; i++)
            {
                int device, major, minor;
                var bytes = new byte[256];
                if (cuDeviceGet(out device, i) == 0 && cuDeviceGetName(bytes, bytes.Length, device) == 0 &&
                    cuDeviceGetAttribute(out major, 75, device) == 0 && cuDeviceGetAttribute(out minor, 76, device) == 0)
                    result.Add(CudaAdapter(DeviceName(bytes, 0), driver, major, minor));
            }
            return result.Count > 0 ? result.ToArray() : new[] { Adapter.Unavailable("无法读取 CUDA 设备信息") };
        }

        // The setup target is Windows x64. Vk* layouts match the frozen worker's
        // CFFI declarations. Unused extension and layer fields remain zero.
        const uint Vulkan12 = (1u << 22) | (2u << 12);
        [StructLayout(LayoutKind.Explicit, Size = 48)]
        struct ApplicationInfo { [FieldOffset(44)] public uint ApiVersion; }
        [StructLayout(LayoutKind.Explicit, Size = 64)]
        struct InstanceInfo
        {
            [FieldOffset(0)] public uint Type;
            [FieldOffset(24)] public IntPtr Application;
        }
        [StructLayout(LayoutKind.Explicit, Size = 40)]
        struct QueueInfo
        {
            [FieldOffset(0)] public uint Type;
            [FieldOffset(20)] public uint Family;
            [FieldOffset(24)] public uint Count;
            [FieldOffset(32)] public IntPtr Priorities;
        }
        [StructLayout(LayoutKind.Explicit, Size = 72)]
        struct DeviceInfo
        {
            [FieldOffset(0)] public uint Type;
            [FieldOffset(20)] public uint Count;
            [FieldOffset(24)] public IntPtr Queues;
        }
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern int vkEnumerateInstanceVersion(out uint version);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern int vkCreateInstance(ref InstanceInfo info, IntPtr allocator, out IntPtr instance);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern void vkDestroyInstance(IntPtr instance, IntPtr allocator);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern int vkEnumeratePhysicalDevices(IntPtr instance, ref uint count, [Out] IntPtr[] devices);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern void vkGetPhysicalDeviceProperties(IntPtr physical, [Out] byte[] properties);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern void vkGetPhysicalDeviceQueueFamilyProperties(IntPtr physical, ref uint count, [Out] byte[] families);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern int vkCreateDevice(IntPtr physical, ref DeviceInfo info, IntPtr allocator, out IntPtr device);
        [DefaultDllImportSearchPaths(SystemOnly), DllImport(VulkanLoader)] static extern void vkDestroyDevice(IntPtr device, IntPtr allocator);

        static int ComputeQueue(IntPtr physical)
        {
            uint count = 0;
            vkGetPhysicalDeviceQueueFamilyProperties(physical, ref count, null);
            if (count < 1 || count > 256) return -1;
            var queues = new byte[24 * count]; // sizeof(VkQueueFamilyProperties)
            vkGetPhysicalDeviceQueueFamilyProperties(physical, ref count, queues);
            for (int i = 0; i < count; i++)
                if ((BitConverter.ToUInt32(queues, 24 * i) & 2) != 0 && BitConverter.ToUInt32(queues, 24 * i + 4) > 0)
                    return i;
            return -1;
        }

        static bool CanOpen(IntPtr physical, int family)
        {
            var priority = GCHandle.Alloc(new[] { 1f }, GCHandleType.Pinned);
            try
            {
                var queue = GCHandle.Alloc(new QueueInfo { Type = 2, Family = (uint)family,
                    Count = 1, Priorities = priority.AddrOfPinnedObject() }, GCHandleType.Pinned);
                try
                {
                    var info = new DeviceInfo { Type = 3, Count = 1, Queues = queue.AddrOfPinnedObject() };
                    IntPtr device;
                    if (vkCreateDevice(physical, ref info, IntPtr.Zero, out device) != 0) return false;
                    vkDestroyDevice(device, IntPtr.Zero);
                    return true;
                }
                finally { queue.Free(); }
            }
            finally { priority.Free(); }
        }

        // Offsets within the x64 VkPhysicalDeviceLimits member of VkPhysicalDeviceProperties.
        const int Limits = 296, StorageRange = 28, PushBytes = 32, StoragePerStage = 76,
            StoragePerSet = 108, SharedMemory = 216, GroupCountX = 220, Invocations = 232,
            GroupSizeX = 236, GroupSizeY = 240;

        internal static Adapter VulkanAdapter(byte[] properties, int family)
        {
            uint version = BitConverter.ToUInt32(properties, 0);
            var result = new Adapter { Type = BitConverter.ToInt32(properties, 16), Name = DeviceName(properties, 20) };
            Func<int, uint> limit = offset => BitConverter.ToUInt32(properties, Limits + offset);
            uint descriptors = Math.Min(limit(StoragePerStage), limit(StoragePerSet));
            string shared = result.Type == 4 ? "仅检测到软件 Vulkan 设备" :
                version < Vulkan12 ? "显卡不支持 Vulkan 1.2" : family < 0 ? "缺少 Vulkan 计算队列" :
                descriptors < 10 ? "显卡存储描述符不足 10 个" :
                limit(PushBytes) < 32 ? "显卡推送常量不足 32 字节" : "";
            result.MarkIssue = shared;
            // H2 portrait-vulkan/shaders/{binds,buffers}.json: largest descriptor set
            // and single storage buffer; the mark solver has its own smaller limits.
            result.PortraitIssue = shared != "" ? shared :
                descriptors < 14 ? "存储描述符不足 14 个" :
                limit(StorageRange) < 44800000 ? "存储缓冲区不足 44.8 MB" :
                limit(PushBytes) < 56 ? "推送常量不足 56 字节" :
                limit(Invocations) < 256 || limit(GroupSizeX) < 256 ||
                    limit(GroupSizeY) < 16 || limit(GroupCountX) < 3500 ? "计算工作组规格不足" :
                limit(SharedMemory) < 24576 ? "共享内存不足 24 KiB" : "";
            return result;
        }

        static Adapter[] ReadVulkan()
        {
            if (Environment.GetEnvironmentVariable("FORMLOOM_DISABLE_VULKAN") == "1")
                return new[] { Adapter.Unavailable("当前环境已禁用 Vulkan") };
            uint version;
            if (vkEnumerateInstanceVersion(out version) != 0 || version < Vulkan12)
                return new[] { Adapter.Unavailable("驱动不支持 Vulkan 1.2") };
            IntPtr instance;
            var app = GCHandle.Alloc(new ApplicationInfo { ApiVersion = Vulkan12 }, GCHandleType.Pinned);
            try
            {
                var info = new InstanceInfo { Type = 1, Application = app.AddrOfPinnedObject() };
                if (vkCreateInstance(ref info, IntPtr.Zero, out instance) != 0)
                    return new[] { Adapter.Unavailable("无法启动 Vulkan 1.2，请更新显卡驱动") };
            }
            finally { app.Free(); }
            try
            {
                uint count = 0;
                if (vkEnumeratePhysicalDevices(instance, ref count, null) != 0 || count == 0 || count > 64)
                    return new[] { Adapter.Unavailable("未找到 Vulkan 1.2 设备") };
                var devices = new IntPtr[count];
                if (vkEnumeratePhysicalDevices(instance, ref count, devices) != 0 || count == 0)
                    return new[] { Adapter.Unavailable("无法读取 Vulkan 设备信息") };
                var adapters = new List<Adapter>();
                for (int i = 0; i < count; i++)
                {
                    var properties = new byte[824]; // sizeof(VkPhysicalDeviceProperties)
                    vkGetPhysicalDeviceProperties(devices[i], properties);
                    int family = ComputeQueue(devices[i]);
                    var adapter = VulkanAdapter(properties, family);
                    if (adapter.MarkIssue == "" && !CanOpen(devices[i], family))
                        adapter.PortraitIssue = adapter.MarkIssue = "无法启用 Vulkan 计算队列";
                    adapters.Add(adapter);
                }
                return adapters.ToArray();
            }
            finally { vkDestroyInstance(instance, IntPtr.Zero); }
        }
    }
}
