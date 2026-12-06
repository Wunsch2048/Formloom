#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    std::panic::set_hook(Box::new(|error| {
        if let Some(path) = std::env::var_os("FORMLOOM_SMOKE_RESULT") {
            let path = std::path::PathBuf::from(path).with_extension("panic.log");
            let _ = std::fs::write(path, error.to_string());
        }
    }));
    formloom::run();
}
