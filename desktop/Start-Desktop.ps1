param(
    [string] $ServiceRoot = $env:FORMLOOM_SERVICE_ROOT,
    [string] $DataDirectory,
    [string] $Exe = (Join-Path $PSScriptRoot 'src-tauri/target/release/formloom.exe')
)
$ErrorActionPreference = 'Stop'
if (-not $ServiceRoot) { $ServiceRoot = Join-Path (Split-Path -Parent $Exe) 'service' }
try {
    $serviceLauncher = Join-Path $ServiceRoot 'Start-Formloom.ps1'
} catch {
    [Console]::Error.WriteLine("无法访问统一本机服务目录：$ServiceRoot。请检查 -ServiceRoot。")
    exit 1
}
if (-not (Test-Path -LiteralPath $serviceLauncher -PathType Leaf)) {
    [Console]::Error.WriteLine("找不到统一本机服务启动脚本：$serviceLauncher。请检查服务安装目录或指定 -ServiceRoot。")
    exit 1
}
if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
    [Console]::Error.WriteLine("找不到织形桌面端发行文件：$Exe。请先运行 Build-Desktop.ps1 或指定 -Exe。")
    exit 1
}
$env:FORMLOOM_SERVICE_ROOT = (Resolve-Path -LiteralPath $ServiceRoot).Path
if ($DataDirectory) { $env:FORMLOOM_DATA_ROOT = [IO.Path]::GetFullPath($DataDirectory) }
$exePath = (Resolve-Path -LiteralPath $Exe).Path
Start-Process -FilePath $exePath -WorkingDirectory (Split-Path -Parent $exePath)
