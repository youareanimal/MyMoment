#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
fn main() {
    if let Err(error) = moment::portable_update::apply_worker() {
        println!("error: {error:#}");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("MyMoment portable updater is only available on Windows x64");
    std::process::exit(1);
}
