//! Bounded, transient snapshots for the exact artwork requests the UI inspects.
//! Nothing here stores source URLs, paths, response bodies, or error strings.
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    io,
    sync::Mutex,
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
    Upstream,
    Metadata,
    SkinMetadata,
    VersionMetadata,
    OfflineCacheMiss,
    QueueBusy,
    InvalidImage,
    Unavailable,
}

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
        if source.downcast_ref::<io::Error>().is_some_and(|io| io.kind() == io::ErrorKind::TimedOut) {
            return Some(Reason::Timeout);
        }
    }
    for source in error.chain() {
        if let Some(request) = source.downcast_ref::<ureq::Error>() {
            return Some(match request {
                ureq::Error::Status(404 | 410, _) => Reason::NotFound,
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
    revision: u64,
}

#[derive(Default)]
struct Ledger {
    entries: HashMap<RequestKey, Snapshot>,
    insertion_order: VecDeque<RequestKey>,
    revision: u64,
}

#[derive(Default)]
pub struct StatusLedger(Mutex<Ledger>);

impl StatusLedger {
    pub fn record(&self, request: &RequestKey, phase: Phase, reason: Option<Reason>) {
        let Ok(mut state) = self.0.lock() else { return };
        let previous = state.entries.get(request);
        if previous.is_some_and(|status| status.phase == phase && status.reason == reason) { return; }
        if previous.is_none() {
            if state.entries.len() >= CAPACITY {
                if let Some(old) = state.insertion_order.pop_front() { state.entries.remove(&old); }
            }
            state.insertion_order.push_back(request.clone());
        }
        state.revision += 1;
        let revision = state.revision;
        state.entries.insert(request.clone(), Snapshot { request: request.clone(), phase, reason, revision });
    }

    pub fn snapshots(&self, requests: &[RequestKey]) -> Vec<Snapshot> {
        let Ok(state) = self.0.lock() else { return vec![] };
        requests.iter().take(MAX_QUERY).filter_map(|request| state.entries.get(request).cloned()).collect()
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
        ledger.record(&request, Phase::Cache, None);
        let early = ledger.snapshots(&[request.clone()])[0].revision;
        ledger.record(&request, Phase::Failed, Some(Reason::OfflineCacheMiss));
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
        for request in &requests { ledger.record(request, Phase::Ready, None); }
        assert_eq!(ledger.0.lock().unwrap().entries.len(), CAPACITY);
        assert!(ledger.snapshots(&requests[..1]).is_empty());
        assert_eq!(ledger.snapshots(&requests[1..]).len(), MAX_QUERY);
    }

    #[test]
    fn errors_are_classified_from_typed_causes_not_message_text() {
        let timeout = anyhow::Error::new(io::Error::new(io::ErrorKind::TimedOut, "private details"));
        assert_eq!(typed_network_failure(&timeout), Some(Reason::Timeout));
        assert_eq!(typed_network_failure(&anyhow::anyhow!("DNS/timed out")), None);
    }
}
