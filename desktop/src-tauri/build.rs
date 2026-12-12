fn main() {
    #[cfg(windows)]
    compile_runtime_repair();
    pin_upgrade_helper();
    tauri_build::build();
}

fn pin_upgrade_helper() {
    use sha2::{Digest, Sha256};
    use std::{env, fs, path::PathBuf};

    println!("cargo:rerun-if-env-changed=FORMLOOM_UPGRADE_HELPER_PATH");
    // Local debug-only builds can run without an installed updater.
    let required = env::var("PROFILE").as_deref() == Ok("release")
        && env::var_os("CARGO_FEATURE_CUSTOM_PROTOCOL").is_some()
        && env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let helper = match env::var_os("FORMLOOM_UPGRADE_HELPER_PATH") {
        Some(path) => PathBuf::from(path),
        None if !required => return,
        None => panic!("Release requires FORMLOOM_UPGRADE_HELPER_PATH pointing to the installed helper built by build_upgrade.py"),
    };
    let receipt = helper.with_file_name("Formloom.Upgrade.exe.sha256");
    println!("cargo:rerun-if-changed={}", helper.display());
    println!("cargo:rerun-if-changed={}", receipt.display());
    assert!(helper.file_name().and_then(|name| name.to_str()) == Some("Formloom.Upgrade.exe"),
        "Release helper must be named Formloom.Upgrade.exe");
    let metadata = fs::symlink_metadata(&helper).expect("Release upgrade helper is missing");
    assert!(metadata.is_file() && metadata.len() <= 2 * 1024 * 1024,
        "Invalid installed upgrade helper file");
    let data = fs::read(&helper).expect("Could not read the release upgrade helper");
    let digest = format!("{:x}", Sha256::digest(&data));
    let pinned = fs::read_to_string(&receipt).expect("Installed upgrade helper build receipt is missing");
    assert!(data.starts_with(b"MZ") && pinned.trim() == digest,
        "Installed upgrade helper differs from its build receipt");
    println!("cargo:rustc-env=FORMLOOM_UPGRADE_HELPER_PIN=formloom-upgrade-helper-sha256:{digest}");
}

fn compile_runtime_repair() {
    use std::{env, path::PathBuf, process::Command};
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap())
        .join("../../tools/portable-first-run");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("Formloom.RuntimeRepair.exe");
    let system = PathBuf::from(env::var_os("SystemRoot").expect("Windows SystemRoot"));
    let mut compiler = Command::new(system.join("Microsoft.NET/Framework64/v4.0.30319/csc.exe"));
    compiler.args(["/nologo", "/target:exe", "/platform:x64", "/optimize+", "/codepage:65001",
        "/main:Formloom.Portable.RuntimeRepair"]);
    compiler.arg(format!("/out:{}", output.display()));
    for assembly in ["System.Windows.Forms", "System.Drawing", "System.Web.Extensions",
                     "System.Net.Http", "System.IO.Compression", "System.IO.Compression.FileSystem"] {
        compiler.arg(format!("/r:{assembly}.dll"));
    }
    let probes = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("runtime-vulkan-required.txt");
    println!("cargo:rerun-if-changed={}", probes.display());
    compiler.arg(format!("/resource:{},runtime-vulkan-required.txt", probes.display()));
    for resource in ["runtime-base.json", "runtime-required.txt", "runtime-vulkan.json", "ai-models.json"] {
        let path = root.join(resource);
        println!("cargo:rerun-if-changed={}", path.display());
        compiler.arg(format!("/resource:{},{}", path.display(), resource));
    }
    for source in ["RuntimeRepair.cs", "Installer.cs", "Program.cs", "Wizard.cs", "EngineProbe.cs"] {
        let path = root.join(source);
        println!("cargo:rerun-if-changed={}", path.display());
        compiler.arg(path);
    }
    let status = compiler.status().expect("could not launch the Windows .NET Framework compiler");
    assert!(status.success() && output.is_file(), "could not compile the portable runtime installer");
}
