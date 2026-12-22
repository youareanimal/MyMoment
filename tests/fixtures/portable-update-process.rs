//! Windows CI fixture: a substitute process, not a real MyMoment install.
use std::{
    env, fs, thread,
    time::{Duration, Instant},
};

fn main() {
    let exe = env::current_exe().unwrap();
    if let Some(job) = env::var_os("MYMOMENT_PORTABLE_UPDATE_HANDOFF") {
        if option_env!("MOMENT_FIXTURE_ROLE") == Some("new") {
            if env::var_os("MOMENT_FIXTURE_EXIT_EARLY").is_some() {
                std::process::exit(1);
            }
            fs::write(exe.with_file_name("new-started"), "").unwrap();
            fs::write(env::temp_dir().join(job).join("started"), "9.8.7").unwrap();
            thread::sleep(Duration::from_secs(2));
        } else {
            fs::write(exe.with_file_name("old-restarted"), "").unwrap();
        }
        return;
    }
    fs::write(exe.with_file_name("old-running"), "").unwrap();
    let until = Instant::now() + Duration::from_secs(60);
    while Instant::now() < until && !exe.with_file_name("old-exit").exists() {
        thread::sleep(Duration::from_millis(50));
    }
}
