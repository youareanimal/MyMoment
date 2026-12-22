//! Bounded, transient snapshots for the exact artwork requests the UI inspects.
//! Nothing here stores source URLs, paths, response bodies, or error strings.
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    io,
    sync::Mutex,
    time::{Duration, Instant},
};

const CAPACITY: usize = 4096;
const MAX_QUERY: usize = 8;

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestKey {
    pub key: String,
    pub version: u64,
    pub local_only: bool,
}

impl RequestKey {
    pub fn from_uri(key: &str, query: Option<&str>) -> Option<Self> {
        if !valid_key(key) { return None; }
        let mut version = 0;
        let mut local_only = false;
        for value in query.unwrap_or_default().split('&') {
            if let Some(value) = value.strip_prefix("v=") {
                version = value.parse().ok()?;
                if version > 9_007_199_254_740_991 { return None; }
            }
            if value == "local=1" { local_only = true; }
        }
        Some(Self { key: key.to_owned(), version, local_only })
    }
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() < 80 && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Queued,
    Cache,
    Metadata,
    Download,
    Retry,
    Ready,
    Failed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Dns,
    Timeout,
    Network,
    NotFound,
    Forbidden,
    Upstream,
    Metadata,
    SkinMetadata,
    VersionMetadata,
    OfflineCacheMiss,
    QueueBusy,
    InvalidImage,
    TooLarge,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source { LocalCache, Tencent, CommunityDragon, DataDragon, Riot }

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_source: Option<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_reason: Option<Reason>,
}
impl Details {
    pub fn source(source: Source) -> Self { Self { source: Some(source), ..Self::default() } }
}
pub type Reporter<'a> = dyn Fn(Phase, Option<Reason>, Details) + 'a;

#[derive(Clone, Copy, Debug)]
pub struct Fault(pub Reason);

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "artwork {:?}", self.0) }
}

impl std::error::Error for Fault {}

pub fn failure_reason(error: &anyhow::Error, fallback: Reason) -> Reason {
    error.downcast_ref::<Fault>().map(|fault| fault.0)
        .or_else(|| typed_network_failure(error)).unwrap_or(fallback)
}

/// Recognize typed causes only; never infer DNS/timeout by matching raw text.
pub fn typed_network_failure(error: &anyhow::Error) -> Option<Reason> {
    for source in error.chain() {
        if let Some(ureq::Error::Transport(transport)) = source.downcast_ref::<ureq::Error>() {
            if transport.kind() == ureq::ErrorKind::Dns { return Some(Reason::Dns); }
        }
        if source.downcast_ref::<io::Error>().is_some_and(|io| matches!(io.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock)) {
            return Some(Reason::Timeout);
        }
    }
    for source in error.chain() {
        if let Some(request) = source.downcast_ref::<ureq::Error>() {
            return Some(match request {
                ureq::Error::Status(404 | 410, _) => Reason::NotFound,
                ureq::Error::Status(403, _) => Reason::Forbidden,
                ureq::Error::Status(..) => Reason::Upstream,
                ureq::Error::Transport(..) => Reason::Network,
            });
        }
        if source.downcast_ref::<io::Error>().is_some_and(|io| matches!(io.kind(),
            io::ErrorKind::ConnectionRefused | io::ErrorKind::ConnectionReset |
            io::ErrorKind::ConnectionAborted | io::ErrorKind::NotConnected |
            io::ErrorKind::BrokenPipe | io::ErrorKind::UnexpectedEof)) {
            return Some(Reason::Network);
        }
    }
    None
}

#[derive(Clone, Debug, Serialize)]
pub struct Snapshot {
    #[serde(flatten)]
    request: RequestKey,
    phase: Phase,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<Reason>,
    #[serde(flatten)]
    details: Details,
    revision: u64,
}

/// Unique logical submission even if two webview image elements use the same
/// URL. The downloader may combine submissions, but an older waiter cannot
/// replace the snapshot for a newer attempt.
pub struct Attempt { request: RequestKey, sequence: u64 }

struct Entry { attempt: u64, snapshot: Snapshot }

#[derive(Default)]
struct Ledger {
    entries: HashMap<RequestKey, Entry>,
    insertion_order: VecDeque<RequestKey>,
    reloads: HashMap<String, (u64, Instant)>,
    revision: u64,
}

#[derive(Default)]
pub struct StatusLedger(Mutex<Ledger>);

impl StatusLedger {
    pub fn permit_reload(&self, request: &RequestKey) -> bool {
        let Ok(mut state) = self.0.lock() else { return false };
        if request.local_only || !valid_key(&request.key) || request.version == 0
            || request.version > 9_007_199_254_740_991 { return false; }
        let now = Instant::now();
        state.reloads.retain(|_, (_, expires)| *expires > now);
        if state.reloads.len() >= 64 || state.reloads.contains_key(&request.key)
            || state.entries.contains_key(request) { return false; }
        state.reloads.insert(request.key.clone(), (request.version, now + Duration::from_secs(10)));
        true
    }

    pub fn take_reload(&self, request: &RequestKey) -> bool {
        let Ok(mut state) = self.0.lock() else { return false };
        if request.local_only || !state.reloads.get(&request.key)
            .is_some_and(|(version, expires)| *version == request.version && *expires > Instant::now()) { return false; }
        state.reloads.remove(&request.key);
        true
    }

    pub fn begin(&self, request: RequestKey) -> Option<Attempt> {
        let mut state = self.0.lock().ok()?;
        if !state.entries.contains_key(&request) {
            if state.entries.len() >= CAPACITY {
                if let Some(old) = state.insertion_order.pop_front() { state.entries.remove(&old); }
            }
            state.insertion_order.push_back(request.clone());
        }
        state.revision += 1;
        let sequence = state.revision;
        state.entries.insert(request.clone(), Entry { attempt: sequence, snapshot: Snapshot {
            request: request.clone(), phase: Phase::Queued, reason: None, details: Details::default(), revision: sequence,
        }});
        Some(Attempt { request, sequence })
    }

    #[cfg(test)]
    pub fn record(&self, attempt: &Attempt, phase: Phase, reason: Option<Reason>) {
        self.record_details(attempt, phase, reason, Details::default());
    }

    pub fn record_details(&self, attempt: &Attempt, phase: Phase, reason: Option<Reason>, details: Details) {
        let Ok(mut state) = self.0.lock() else { return };
        let Some(previous) = state.entries.get(&attempt.request) else { return; };
        if previous.attempt != attempt.sequence || (previous.snapshot.phase == phase && previous.snapshot.reason == reason && previous.snapshot.details == details) { return; }
        state.revision += 1;
        let revision = state.revision;
        if let Some(entry) = state.entries.get_mut(&attempt.request) {
            entry.snapshot.phase = phase;
            entry.snapshot.reason = reason;
            entry.snapshot.details = details;
            entry.snapshot.revision = revision;
        }
    }

    pub fn snapshots(&self, requests: &[RequestKey]) -> Vec<Snapshot> {
        let Ok(state) = self.0.lock() else { return vec![] };
        requests.iter().take(MAX_QUERY).filter_map(|request| state.entries.get(request).map(|entry| entry.snapshot.clone())).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_request_snapshots_are_ordered_and_only_emit_safe_codes() {
        let ledger = StatusLedger::default();
        let request = RequestKey::from_uri("lol-centered-skin-134006", Some("v=3&local=1")).unwrap();
        let remote = RequestKey { local_only: false, ..request.clone() };
        let attempt = ledger.begin(request.clone()).unwrap();
        ledger.record(&attempt, Phase::Cache, None);
        let early = ledger.snapshots(&[request.clone()])[0].revision;
        ledger.record(&attempt, Phase::Failed, Some(Reason::OfflineCacheMiss));
        let existing = ledger.snapshots(&[request.clone(), remote]);
        assert_eq!(existing.len(), 1);
        assert!(existing[0].revision > early);
        assert_eq!(serde_json::to_value(&existing[0]).unwrap(), serde_json::json!({
            "key": "lol-centered-skin-134006", "version": 3, "localOnly": true,
            "phase": "failed", "reason": "offline_cache_miss", "revision": early + 1,
        }));
        assert!(RequestKey::from_uri("../../private/db", None).is_none());
        assert!(RequestKey::from_uri("lol-centered-skin-134006", Some("v=9007199254740992")).is_none());
    }

    #[test]
    fn history_and_result_size_are_bounded() {
        let ledger = StatusLedger::default();
        let requests: Vec<_> = (0..=CAPACITY).map(|version| RequestKey {
            key: "lol-portrait-Syndra".into(), version: version as u64, local_only: false,
        }).collect();
        for request in &requests { ledger.begin(request.clone()).unwrap(); }
        assert_eq!(ledger.0.lock().unwrap().entries.len(), CAPACITY);
        assert!(ledger.snapshots(&requests[..1]).is_empty());
        assert_eq!(ledger.snapshots(&requests[1..]).len(), MAX_QUERY);
    }

    #[test]
    fn old_attempt_does_not_replace_new_progress_for_identical_uri() {
        let ledger = StatusLedger::default();
        let request = RequestKey::from_uri("lol-portrait-Syndra", Some("v=7")).unwrap();
        let old = ledger.begin(request.clone()).unwrap();
        let new = ledger.begin(request.clone()).unwrap();
        ledger.record(&new, Phase::Metadata, None);
        let before = ledger.snapshots(&[request.clone()])[0].revision;
        ledger.record(&old, Phase::Failed, Some(Reason::Dns));
        let latest = &ledger.snapshots(&[request])[0];
        assert_eq!(latest.phase, Phase::Metadata);
        assert_eq!(latest.reason, None);
        assert_eq!(latest.revision, before);
    }

    #[test]
    fn errors_are_classified_from_typed_causes_not_message_text() {
        let timeout = anyhow::Error::new(io::Error::new(io::ErrorKind::TimedOut, "private details"));
        assert_eq!(typed_network_failure(&timeout), Some(Reason::Timeout));
        assert_eq!(typed_network_failure(&anyhow::anyhow!("DNS/timed out")), None);
    }
}
