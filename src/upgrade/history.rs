//! Published notes are informational. They never select or authorize an installer.
use super::{compare, is_newer, safe_version};
use std::cmp::Ordering;

pub(super) const PER_PAGE: usize = 100;
pub(super) const MAX_PAGES: usize = 5;

pub(super) fn body(text: &str) -> String {
    let mut chars = text.trim().chars();
    let mut out: String = chars.by_ref().take(4_000).collect();
    if chars.next().is_some() {
        out.push_str("\n（本条说明过长，完整内容见 GitHub Releases。）");
    }
    out
}

#[derive(Default)]
pub(super) struct History(Vec<(String, bool, String)>);

impl History {
    pub(super) fn add(&mut self, tag: &str, draft: bool, preview: bool, notes: &str, current: &str) {
        if draft || !is_newer(tag, current) { return; }
        // is_newer has already validated the version.
        if let Some(version) = safe_version(tag) {
            self.0.push((version.to_owned(), preview, body(notes)));
        }
    }

    pub(super) fn render(mut self, target: &str, preview: bool, target_notes: &str, partial: bool, blocked: Option<&str>) -> String {
        // Always use the *chosen* release's notes at the top, even when the list
        // moves during pagination or a different tag compares equal numerically.
        self.0.retain(|(v, _, _)| compare(v, target) == Some(Ordering::Less));
        self.0.sort_by(|a, b| compare(&b.0, &a.0).unwrap_or(Ordering::Equal));
        self.0.dedup_by(|a, b| compare(&a.0, &b.0) == Some(Ordering::Equal));
        let mut sections = Vec::new();
        if partial {
            sections.push(format!("部分历史版本的更新说明未能载入；可在 GitHub Releases 查看完整历史。{}",
                blocked.map(|reason| format!("\n{reason}")).unwrap_or_default()));
        }
        for (v, p, text) in std::iter::once((target.to_owned(), preview, target_notes.to_owned())).chain(self.0) {
            let kind = if p { "预览版" } else { "正式版" };
            let text = if text.trim().is_empty() { "该版本未填写更新说明。" } else { text.trim() };
            sections.push(format!("v{v}（{kind}）\n{text}"));
        }
        sections.join("\n\n")
    }
}
