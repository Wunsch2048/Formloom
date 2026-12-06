param(
    [switch] $Acceptance,
    [switch] $LocalPreview,
    [switch] $SkipFrontend,
    [string] $VisualCpp = $env:FORMLOOM_VCVARS64
)
$ErrorActionPreference = 'Stop'
if ($Acceptance -and $LocalPreview) { throw 'Choose either the host acceptance or local preview build' }
$root = $PSScriptRoot
$toolchain = Join-Path $root '.toolchain'
$env:CARGO_HOME = Join-Path $toolchain 'cargo'
$env:RUSTUP_HOME = Join-Path $toolchain 'rustup'
$env:CARGO_TARGET_DIR = Join-Path $root 'src-tauri/target'
$cargo = Join-Path $env:CARGO_HOME 'bin/cargo.exe'
if (-not (Test-Path -LiteralPath $cargo)) {
    New-Item -ItemType Directory -Path $toolchain -Force | Out-Null
    $installer = Join-Path $toolchain 'rustup-init.exe'
    & curl.exe -fLsS --retry 2 -o $installer 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe'
    if ($LASTEXITCODE -ne 0) { throw 'Rust installer download failed' }
    & $installer -y --no-modify-path --profile minimal --default-host x86_64-pc-windows-msvc --default-toolchain stable
    if ($LASTEXITCODE -ne 0) { throw 'Rust installation failed' }
}
$env:PATH = "$(Join-Path $env:CARGO_HOME 'bin');$env:PATH"

if (-not $VisualCpp) {
    $finder = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    if (Test-Path -LiteralPath $finder) {
        $base = & $finder -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($base) { $VisualCpp = Join-Path $base 'VC/Auxiliary/Build/vcvars64.bat' }
    }
}
if (-not $VisualCpp -or -not (Test-Path -LiteralPath $VisualCpp)) { throw 'MSVC environment not found; pass -VisualCpp or set FORMLOOM_VCVARS64' }
$msvc = & cmd.exe /d /c ('call "' + $VisualCpp + '" >nul && set')
if ($LASTEXITCODE -ne 0) { throw 'MSVC environment initialization failed' }
foreach ($line in $msvc) {
    $name, $value = $line -split '=', 2
    if ($name -match '^[A-Za-z_][A-Za-z0-9_()]*$') {
        [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
}

Push-Location $root
try {
    $cargoArgs = @('build', '--release', '--locked', '--manifest-path', 'src-tauri/Cargo.toml')
    $binary = if ($LocalPreview) { 'formloom-local-preview' } else { 'formloom' }
    if ($Acceptance) {
        $env:TAURI_CONFIG = '{"identifier":"local.formloom.desktop.acceptance","build":{"frontendDist":"../host-acceptance/web"},"app":{"withGlobalTauri":true,"windows":[{"label":"main","title":"Formloom IPC acceptance","visible":false,"create":false}]}}'
        $cargoArgs += @('--features', 'host-acceptance', '--bin', 'formloom-host-smoke')
    } else {
        Remove-Item Env:TAURI_CONFIG -ErrorAction SilentlyContinue
        $cargoArgs += @('--features', 'custom-protocol', '--bin', $binary)
        if (-not $SkipFrontend) {
            & npm.cmd run build
            if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed' }
        }
    }
    & $cargo @cargoArgs
    if ($LASTEXITCODE -ne 0) { throw 'Tauri build failed' }
    $exe = Join-Path $env:CARGO_TARGET_DIR "release/$binary.exe"
    if ($Acceptance) {
        $smoke = Join-Path $root 'host-acceptance/FormloomHostSmoke.exe'
        Copy-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/formloom-host-smoke.exe') -Destination $smoke
        $exe = $smoke
    }
    Get-FileHash -LiteralPath $exe -Algorithm SHA256
} finally {
    Pop-Location
}
