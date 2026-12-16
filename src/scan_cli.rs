use anyhow::{bail, Context, Result};
use moment::*;
use std::path::PathBuf;
fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let mut home = default_home()?;
    let mut extra = vec![];
    let mut duplicates = false;
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--library") => home = PathBuf::from(args.next().context("请指定索引目录")?),
            Some("--duplicates") => duplicates = true,
            Some("--lol" | "--val") => extra.push((
                arg.to_string_lossy()[2..].to_owned(),
                PathBuf::from(args.next().context("请指定录像目录")?),
            )),
            Some("--help") => {
                println!("moment-scan [--library INDEX_DIR] [--lol DIRECTORY] [--val DIRECTORY] [--duplicates]");
                return Ok(());
            }
            _ => bail!("参数无效，请使用 --help"),
        }
    }
    let mut db = open(&home)?;
    for (game, p) in extra {
        add_source(&db, &game, &p)?;
    }
    let report = scan(&mut db, &Environment::system()?)?;
    println!("{}", serde_json::to_string_pretty(&report)?);
    if duplicates {
        println!(
            "{}",
            serde_json::to_string_pretty(&find_duplicates(&mut db)?)?
        );
    }
    Ok(())
}
