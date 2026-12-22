//! Downloaded packages may replace only the three known portable binaries.
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::{fs, io::Read, path::Path};

const RESULT_FILE: &str = "portable-update-result.json";

#[derive(Debug, Deserialize, Serialize)]
pub struct Outcome {
    pub success: bool,
    pub message: String,
}

pub fn last_result(home: &Path) -> Option<Outcome> {
    let path = home.join(RESULT_FILE);
    if !crate::safe_directory(home) || !crate::regular(&path) {
        return None;
    }
    serde_json::from_reader(fs::File::open(path).ok()?.take(8_192)).ok()
}

#[cfg(any(windows, test))]
mod files {
    use super::*;
    use anyhow::{ensure, Context};
    use sha2::{Digest, Sha256};
    use std::{
        collections::HashSet,
        fs::{File, OpenOptions},
        io::{self, Seek, SeekFrom},
        path::PathBuf,
    };
    use tempfile::TempDir;

    // The new app is installed last. Docs in the ZIP are allowed but not copied.
    pub const BINARIES: [&str; 3] = ["moment-scan.exe", "updater.exe", "MyMoment.exe"];
    const DOCS: [&str; 3] = ["README.md", "THIRD-PARTY.md", "ARTWORK-NOTICES.md"];
    const EXE_LIMIT: u64 = 80 * 1024 * 1024;
    pub const ROLLBACK_PREFIX: &str = ".mymoment-rollback-";

    fn unpack(zip: &Path, into: &Path, version: &str, expected_digest: &str) -> Result<()> {
        ensure!(crate::regular(zip), "更新包不是普通文件");
        let mut archive_file = File::open(zip)?;
        ensure!(
            (1..=crate::upgrade::ZIP_LIMIT).contains(&archive_file.metadata()?.len()),
            "更新包大小不符"
        );
        let mut sha = Sha256::new();
        let measured = io::copy(
            &mut (&archive_file).take(crate::upgrade::ZIP_LIMIT + 1),
            &mut sha,
        )?;
        ensure!(
            measured <= crate::upgrade::ZIP_LIMIT && hex::encode(sha.finalize()) == expected_digest,
            "更新包 SHA-256 校验失败，未修改程序"
        );
        archive_file.seek(SeekFrom::Start(0))?;
        let mut archive = zip::ZipArchive::new(archive_file).context("无法解读更新 ZIP")?;
        ensure!(
            archive.len() <= BINARIES.len() + DOCS.len() + 1,
            "更新包含有未知文件"
        );
        let root = format!("MyMoment-{version}-win64/");
        let mut seen = HashSet::new();
        for n in 0..archive.len() {
            let entry = archive.by_index(n)?;
            let name = std::str::from_utf8(entry.name_raw())?;
            ensure!(seen.insert(name.to_owned()), "更新包包含重复文件");
            let mode = entry.unix_mode().unwrap_or(0) & 0o170000;
            if name == root && entry.is_dir() && matches!(mode, 0 | 0o040000) {
                continue;
            }
            let leaf = name
                .strip_prefix(&root)
                .context("更新包路径不属于本版本的便携目录")?;
            ensure!(
                matches!(mode, 0 | 0o100000) && !entry.is_dir(),
                "更新包包含不支持的文件类型"
            );
            if DOCS.contains(&leaf) {
                continue;
            }
            ensure!(BINARIES.contains(&leaf), "更新包含有未知文件");
            let size = entry.size();
            ensure!(
                (2..=EXE_LIMIT).contains(&size),
                "更新包中的程序文件大小不符"
            );
            // Do not use the entry's raw path for writing; only these fixed names
            // can be created under the fresh transaction directory.
            let dest = into.join(leaf);
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&dest)?;
            ensure!(
                io::copy(&mut entry.take(size + 1), &mut file)? == size,
                "更新包中的程序文件不完整"
            );
            file.sync_all()?;
            drop(file);
            let mut magic = [0; 2];
            File::open(&dest)?.read_exact(&mut magic)?;
            ensure!(magic == *b"MZ", "更新包不是 Windows 便携程序");
        }
        ensure!(
            BINARIES.iter().all(|file| crate::regular(&into.join(file))),
            "更新包缺少必要程序，请下载完整便携包"
        );
        Ok(())
    }

    pub struct Transaction {
        install: PathBuf,
        work: TempDir,
    }

    #[derive(Debug)]
    pub struct ApplyFailure {
        pub message: String,
        pub safe_to_restart: bool,
    }

    fn copy_new(from: &Path, to: &Path) -> Result<()> {
        ensure!(crate::regular(from), "缺少普通程序文件 {}", from.display());
        let mut source = File::open(from)?;
        ensure!(
            (1..=EXE_LIMIT).contains(&source.metadata()?.len()),
            "当前程序文件大小不符"
        );
        let mut output = OpenOptions::new().write(true).create_new(true).open(to)?;
        let copied = io::copy(&mut (&mut source).take(EXE_LIMIT + 1), &mut output)?;
        ensure!(
            (1..=EXE_LIMIT).contains(&copied),
            "无法完整备份当前程序文件"
        );
        output.sync_all()?;
        Ok(())
    }

    impl Transaction {
        pub fn prepare(install: &Path, zip: &Path, version: &str, expected: &str) -> Result<Self> {
            ensure!(crate::safe_directory(install), "安装目录不是本机普通目录");
            let work = tempfile::Builder::new()
                .prefix(ROLLBACK_PREFIX)
                .tempdir_in(install)
                .context("更新器无法写入便携目录。请把完整便携包解压到可写目录")?;
            let staged = work.path().join("new");
            let previous = work.path().join("previous");
            fs::create_dir(&staged)?;
            fs::create_dir(&previous)?;
            unpack(zip, &staged, version, expected)?;
            for file in BINARIES {
                copy_new(&install.join(file), &previous.join(file))?;
            }
            Ok(Self {
                install: install.to_owned(),
                work,
            })
        }

        pub fn apply(
            self,
            boot: impl FnOnce() -> Result<()>,
        ) -> std::result::Result<(), ApplyFailure> {
            let mut replaced = Vec::with_capacity(BINARIES.len());
            let path = self.work.path();
            let result = (|| -> Result<()> {
                ensure!(
                    crate::safe_directory(&self.install) && crate::safe_directory(path),
                    "安装目录已变化"
                );
                for file in BINARIES {
                    let target = self.install.join(file);
                    ensure!(crate::regular(&target), "程序文件已变化");
                    fs::rename(path.join("new").join(file), &target).with_context(|| {
                        format!("无法替换 {file}，请确认没有其他 MyMoment 或扫描程序在运行")
                    })?;
                    replaced.push(file);
                }
                boot()
            })();
            let Err(error) = result else {
                return Ok(());
            };

            let mut failed = Vec::new();
            for file in replaced.into_iter().rev() {
                if fs::rename(path.join("previous").join(file), self.install.join(file)).is_err() {
                    failed.push(file);
                }
            }
            if failed.is_empty() {
                return Err(ApplyFailure {
                    message: format!("更新失败，已保留或恢复原版本：{error:#}"),
                    safe_to_restart: true,
                });
            }
            let preserved = self.work.keep();
            Err(ApplyFailure {
                message: format!(
                    "更新失败，未能恢复 {}。备份保留在 {}：{error:#}",
                    failed.join("、"),
                    preserved.join("previous").display()
                ),
                safe_to_restart: false,
            })
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use anyhow::bail;
        use std::io::Write;

        fn fixture() -> (TempDir, PathBuf, PathBuf) {
            let root = tempfile::tempdir().unwrap();
            let install = root.path().join("install");
            let zip = root.path().join("release.zip");
            fs::create_dir(&install).unwrap();
            for file in BINARIES {
                fs::write(install.join(file), "old").unwrap();
            }
            fs::write(install.join("MyMoment-appearance.json"), "personal-config").unwrap();
            fs::write(install.join("library.db"), "personal-db").unwrap();
            (root, install, zip)
        }

        fn archive(zip: &Path, extra: Option<&str>) -> String {
            let mut writer = zip::ZipWriter::new(File::create(zip).unwrap());
            for file in BINARIES {
                writer
                    .start_file(
                        format!("MyMoment-1.0.0-win64/{file}"),
                        zip::write::SimpleFileOptions::default()
                            .compression_method(zip::CompressionMethod::Deflated),
                    )
                    .unwrap();
                writer.write_all(b"MZ new version").unwrap();
            }
            if let Some(name) = extra {
                writer
                    .start_file(name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(b"not a program file").unwrap();
            }
            writer.finish().unwrap();
            hex::encode(Sha256::digest(fs::read(zip).unwrap()))
        }

        #[test]
        fn installs_only_program_binaries_and_retains_user_data() {
            let (_root, install, zip) = fixture();
            let hash = archive(&zip, Some("MyMoment-1.0.0-win64/README.md"));
            Transaction::prepare(&install, &zip, "1.0.0", &hash)
                .unwrap()
                .apply(|| {
                    assert_eq!(fs::read(install.join("MyMoment.exe"))?, b"MZ new version");
                    Ok(())
                })
                .unwrap();
            assert_eq!(
                fs::read(install.join("MyMoment-appearance.json")).unwrap(),
                b"personal-config"
            );
            assert_eq!(
                fs::read(install.join("library.db")).unwrap(),
                b"personal-db"
            );
            assert!(!install.join("README.md").exists());
            assert_eq!(install.read_dir().unwrap().count(), 5);
        }

        #[test]
        fn failed_boot_rolls_back_all_swaps() {
            let (_root, install, zip) = fixture();
            let hash = archive(&zip, None);
            let failure = Transaction::prepare(&install, &zip, "1.0.0", &hash)
                .unwrap()
                .apply(|| bail!("fixture refused startup"))
                .unwrap_err();
            assert!(failure.safe_to_restart);
            for file in BINARIES {
                assert_eq!(fs::read(install.join(file)).unwrap(), b"old");
            }
            assert_eq!(
                fs::read(install.join("library.db")).unwrap(),
                b"personal-db"
            );
        }

        #[test]
        fn partial_replacement_failure_rolls_back_previous_swaps() {
            let (_root, install, zip) = fixture();
            let hash = archive(&zip, None);
            let work = Transaction::prepare(&install, &zip, "1.0.0", &hash).unwrap();
            fs::remove_file(work.work.path().join("new").join("updater.exe")).unwrap();
            assert!(
                work.apply(|| panic!("failed swap must not restart"))
                    .unwrap_err()
                    .safe_to_restart
            );
            for file in BINARIES {
                assert_eq!(fs::read(install.join(file)).unwrap(), b"old");
            }
        }

        #[test]
        fn untrusted_digest_and_noncanonical_paths_fail_before_replacing_any_files() {
            for beyond in [
                "MyMoment-1.0.0-win64/../MyMoment.exe",
                "../library.db",
                "MyMoment-1.0.0-win64/MyMoment.exe:config",
                "MyMoment-1.0.0-win64/MYMOMENT.EXE",
                "MyMoment-1.0.0-win64/MyMoment-appearance.json",
                "MyMoment-1.0.0-win64\\\\updater.exe",
            ] {
                let (_root, install, zip) = fixture();
                let digest = archive(&zip, Some(beyond));
                assert!(
                    Transaction::prepare(&install, &zip, "1.0.0", &digest).is_err(),
                    "{beyond}"
                );
                assert_eq!(fs::read(install.join("MyMoment.exe")).unwrap(), b"old");
                assert_eq!(
                    fs::read(install.join("library.db")).unwrap(),
                    b"personal-db"
                );
            }
            let (_root, install, zip) = fixture();
            archive(&zip, None);
            assert!(Transaction::prepare(&install, &zip, "1.0.0", &"0".repeat(64)).is_err());
        }
    }
}

#[cfg(windows)]
#[path = "portable_update/windows.rs"]
mod windows;
#[cfg(windows)]
pub use windows::{acknowledge_startup, apply_worker, prepare, support_error, PreparedUpdate};
#[cfg(not(windows))]
pub fn support_error() -> Option<String> {
    Some("在线安装仅支持 Windows x64 便携版。".into())
}
#[cfg(not(windows))]
pub fn acknowledge_startup() {}
#[cfg(not(windows))]
pub struct PreparedUpdate;
#[cfg(not(windows))]
impl PreparedUpdate {
    pub fn launch(self) -> Result<()> {
        anyhow::bail!("在线安装仅支持 Windows x64 便携版")
    }
}
#[cfg(not(windows))]
pub fn prepare(_: &crate::upgrade::UpdateInfo, _: &dyn Fn(crate::upgrade::Progress)) -> Result<PreparedUpdate> {
    anyhow::bail!("在线安装仅支持 Windows x64 便携版")
}
