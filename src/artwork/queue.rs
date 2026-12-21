//! Bounded artwork pipelines. A local disk lookup never queues behind a CDN request.
use super::{accepted, ArtworkCache};
use crate::artwork_status::{Attempt, Phase, Reason, RequestKey, StatusLedger};
use std::{
    collections::HashMap,
    sync::{
        mpsc::{self, SyncSender, TrySendError},
        Arc, Mutex,
    },
    thread,
};

const CAPACITY: usize = 64;
const WORKERS: usize = 3;

#[derive(Clone)]
pub enum ArtResult {
    Found(Arc<Vec<u8>>),
    Missing,
    Busy,
}

type Reply = Box<dyn FnOnce(ArtResult) + Send>;
type Pending = Arc<Mutex<HashMap<String, Flight>>>;

struct Waiter {
    attempt: Option<Attempt>,
    reply: Reply,
}

struct Flight {
    progress: (Phase, Option<Reason>),
    waiters: Vec<Waiter>,
}

struct Lookup {
    key: String,
    online: bool,
    waiter: Waiter,
}

pub struct ArtworkQueue {
    lookups: SyncSender<Lookup>,
    status: Arc<StatusLedger>,
}

fn record(ledger: &StatusLedger, waiter: &Waiter, phase: Phase, reason: Option<Reason>) {
    if let Some(attempt) = &waiter.attempt { ledger.record(attempt, phase, reason); }
}

fn finish(ledger: &StatusLedger, waiter: Waiter, result: ArtResult, phase: Phase, reason: Option<Reason>) {
    record(ledger, &waiter, phase, reason);
    (waiter.reply)(result);
}

fn reply_all(ledger: &StatusLedger, mut replies: Vec<Waiter>, result: ArtResult, phase: Phase, reason: Option<Reason>) {
    // Publish terminal snapshots for the entire flight before a response
    // callback can reenter the webview or block delivering to another waiter.
    for waiter in &replies { record(ledger, waiter, phase, reason); }
    if let Some(last) = replies.pop() {
        for waiter in replies {
            (waiter.reply)(result.clone());
        }
        (last.reply)(result);
    }
}

impl ArtworkQueue {
    pub fn new(cache: Arc<ArtworkCache>, name: &str, status: Arc<StatusLedger>) -> Self {
        let disk = cache.clone();
        Self::pipeline(name, status, move |key| disk.cached(key), move |key, report| cache.get_reported(key, true, report))
    }

    #[cfg(test)]
    pub fn submit(&self, key: &str, online: bool, reply: impl FnOnce(ArtResult) + Send + 'static) {
        self.submit_tracked(key, online, None, reply);
    }

    pub fn submit_tracked(&self, key: &str, online: bool, request: Option<RequestKey>, reply: impl FnOnce(ArtResult) + Send + 'static) {
        // Reject overlong input before allocating a queue entry on the UI thread.
        if key.len() >= 80 {
            reply(ArtResult::Missing);
            return;
        }
        let waiter = Waiter { attempt: request.and_then(|entry| self.status.begin(entry)), reply: Box::new(reply) };
        let req = Lookup { key: key.to_owned(), online, waiter };
        match self.lookups.try_send(req) {
            Ok(()) => {}
            Err(TrySendError::Full(req) | TrySendError::Disconnected(req)) =>
                finish(&self.status, req.waiter, ArtResult::Busy, Phase::Failed, Some(Reason::QueueBusy)),
        }
    }

    #[cfg(test)]
    fn with_sources(
        name: &str,
        cached: impl Fn(&str) -> Option<Vec<u8>> + Send + 'static,
        download: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static,
    ) -> Self {
        Self::pipeline(name, Arc::new(StatusLedger::default()), cached, move |key, _| download(key))
    }

    fn pipeline(
        name: &str,
        status: Arc<StatusLedger>,
        cached: impl Fn(&str) -> Option<Vec<u8>> + Send + 'static,
        download: impl Fn(&str, &dyn Fn(Phase, Option<Reason>)) -> Option<Vec<u8>> + Send + Sync + 'static,
    ) -> Self {
        let (lookups, local) = mpsc::sync_channel::<Lookup>(CAPACITY);
        let (enqueue, network) = mpsc::sync_channel::<String>(CAPACITY);
        let network = Arc::new(Mutex::new(network));
        let download = Arc::new(download);
        let pending = Pending::default();

        for worker in 0..WORKERS {
            let (pending, network, download, status) = (pending.clone(), network.clone(), download.clone(), status.clone());
            thread::Builder::new()
                .name(format!("artwork-{name}-{worker}"))
                .spawn(move || loop {
                    let request = { network.lock().expect("artwork queue").recv() };
                    let Ok(key) = request else { break };
                    let result = download(&key, &|phase, reason| {
                        if let Some(flight) = pending.lock().expect("artwork flights").get_mut(&key) {
                            flight.progress = (phase, reason);
                            for waiter in &flight.waiters { record(&status, waiter, phase, reason); }
                        }
                    }).map_or(ArtResult::Missing, |bytes| ArtResult::Found(Arc::new(bytes)));
                    let flight = pending.lock().expect("artwork flights").remove(&key);
                    if let Some(flight) = flight {
                        let (phase, reason) = match (&result, flight.progress) {
                            (ArtResult::Found(_), _) => (Phase::Ready, None),
                            (_, progress @ (Phase::Failed | Phase::Retry, _)) => progress,
                            _ => (Phase::Failed, Some(Reason::Unavailable)),
                        };
                        reply_all(&status, flight.waiters, result, phase, reason);
                    }
                })
                .expect("start artwork worker");
        }

        let cache_status = status.clone();
        thread::Builder::new()
            .name(format!("artwork-{name}-cache"))
            .spawn(move || {
                for Lookup { key, online, waiter } in local {
                    if !accepted(&key) {
                        finish(&cache_status, waiter, ArtResult::Missing, Phase::Failed, Some(Reason::Unavailable));
                        continue;
                    }
                    record(&cache_status, &waiter, Phase::Cache, None);
                    if let Some(bytes) = cached(&key) {
                        finish(&cache_status, waiter, ArtResult::Found(Arc::new(bytes)), Phase::Ready, None);
                        continue;
                    }
                    if !online {
                        finish(&cache_status, waiter, ArtResult::Missing, Phase::Failed, Some(Reason::OfflineCacheMiss));
                        continue;
                    }

                    // Attach duplicate URI requests before the download queue; waiters
                    // do not consume worker slots. Ignore cache-busting URL query values.
                    let mut flights = pending.lock().expect("artwork flights");
                    if let Some(flight) = flights.get_mut(&key) {
                        if flight.waiters.len() < CAPACITY {
                            record(&cache_status, &waiter, flight.progress.0, flight.progress.1);
                            flight.waiters.push(waiter);
                        } else {
                            drop(flights);
                            finish(&cache_status, waiter, ArtResult::Busy, Phase::Failed, Some(Reason::QueueBusy));
                        }
                        continue;
                    }
                    record(&cache_status, &waiter, Phase::Queued, None);
                    flights.insert(key.clone(), Flight { progress: (Phase::Queued, None), waiters: vec![waiter] });
                    if let Err(TrySendError::Full(key) | TrySendError::Disconnected(key)) = enqueue.try_send(key) {
                        let waiters = flights.remove(&key).map(|flight| flight.waiters).unwrap_or_default();
                        drop(flights);
                        reply_all(&cache_status, waiters, ArtResult::Busy, Phase::Failed, Some(Reason::QueueBusy));
                    }
                }
            })
            .expect("start artwork cache worker");

        Self { lookups, status }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::BTreeSet,
        sync::{
            atomic::{AtomicUsize, Ordering},
            mpsc::Receiver,
            Condvar,
        },
        time::Duration,
    };

    const WAIT: Duration = Duration::from_secs(5);
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x02\0\0\0\x02";
    const FIRST: &str = "lol-centered-Yasuo";
    const PORTRAIT: &str = "lol-portrait-Leona";
    const VAL_ICON: &str = "game-icon-val";
    type Gate = Arc<(Mutex<bool>, Condvar)>;

    fn hold(gate: &Gate) {
        let state = gate.0.lock().unwrap();
        let (state, _) = gate.1.wait_timeout_while(state, WAIT * 4, |open| !*open).unwrap();
        assert!(*state, "test download did not get released");
    }

    fn open(gate: &Gate) {
        *gate.0.lock().unwrap() = true;
        gate.1.notify_all();
    }

    fn submit(queue: &ArtworkQueue, key: &str, online: bool) -> Receiver<ArtResult> {
        let (tx, rx) = mpsc::channel();
        queue.submit(key, online, move |result| { let _ = tx.send(result); });
        rx
    }

    fn image(rx: Receiver<ArtResult>) -> Vec<u8> {
        match rx.recv_timeout(WAIT).expect("artwork response did not complete") {
            ArtResult::Found(bytes) => (*bytes).clone(),
            _ => panic!("expected artwork bytes"),
        }
    }

    #[test]
    fn saturated_lol_downloads_do_not_delay_cached_narrow_portraits_or_val() {
        let home = tempfile::tempdir().unwrap();
        let cache = Arc::new(ArtworkCache::new(home.path()));
        assert_eq!(cache.get_with(PORTRAIT, true, |_| Ok(Some(PNG.to_vec()))).unwrap(), PNG);
        let gate = Gate::default();
        let (started, active) = mpsc::channel();
        let (disk, block) = (cache.clone(), gate.clone());
        let lol = ArtworkQueue::with_sources("lol-test", move |key| disk.cached(key), move |key| {
            started.send(key.to_owned()).unwrap();
            hold(&block);
            Some(PNG.to_vec())
        });
        let queued = [FIRST, "lol-centered-Elise", "lol-centered-Zed"]
            .map(|key| submit(&lol, key, true));
        for _ in 0..WORKERS {
            active.recv_timeout(WAIT).expect("each worker should have a distinct active request");
        }

        // This models shrinking the app while all LoL CDN workers are busy.
        assert_eq!(image(submit(&lol, PORTRAIT, true)), PNG);
        assert_eq!(image(submit(&lol, PORTRAIT, false)), PNG);
        assert!(matches!(submit(&lol, "lol-portrait-Yunara", false).recv_timeout(WAIT), Ok(ArtResult::Missing)));
        assert!(super::super::is_val_key(VAL_ICON));
        let val = ArtworkQueue::with_sources("val-test", |_| None, |_| Some(PNG.to_vec()));
        assert_eq!(image(submit(&val, VAL_ICON, true)), PNG);
        open(&gate);
        for result in queued {
            assert_eq!(image(result), PNG);
        }
    }

    #[test]
    fn duplicate_requests_share_a_worker_and_distinct_downloads_are_bounded() {
        let gate = Gate::default();
        let (started, begins) = mpsc::channel();
        let (checked, lookups) = mpsc::channel();
        let now = Arc::new(AtomicUsize::new(0));
        let max = Arc::new(AtomicUsize::new(0));
        let (now_worker, peak, block) = (now.clone(), max.clone(), gate.clone());
        let lol = ArtworkQueue::with_sources(
            "bounded-test",
            move |key| { checked.send(key.to_owned()).unwrap(); None },
            move |key| {
                let n = now_worker.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(n, Ordering::SeqCst);
                started.send(key.to_owned()).unwrap();
                hold(&block);
                now_worker.fetch_sub(1, Ordering::SeqCst);
                Some(PNG.to_vec())
            },
        );
        let first = submit(&lol, FIRST, true);
        assert_eq!(begins.recv_timeout(WAIT).unwrap(), FIRST);
        let duplicate = submit(&lol, FIRST, true);
        let second = submit(&lol, PORTRAIT, true);
        let third = submit(&lol, "lol-centered-Elise", true);
        let fourth = submit(&lol, "lol-centered-Zed", true);
        for _ in 0..5 {
            lookups.recv_timeout(WAIT).unwrap();
        }
        let active = [begins.recv_timeout(WAIT).unwrap(), begins.recv_timeout(WAIT).unwrap()]
            .into_iter().collect::<BTreeSet<_>>();
        assert_eq!(active, BTreeSet::from([PORTRAIT.to_owned(), "lol-centered-Elise".to_owned()]));
        assert_eq!(now.load(Ordering::SeqCst), WORKERS);
        assert!(begins.try_recv().is_err());
        open(&gate);
        for result in [first, duplicate, second, third, fourth] {
            assert_eq!(image(result), PNG);
        }
        assert_eq!(begins.recv_timeout(WAIT).unwrap(), "lol-centered-Zed");
        assert!(begins.try_recv().is_err(), "duplicate used an extra download");
        assert_eq!(max.load(Ordering::SeqCst), WORKERS);
    }

    #[test]
    fn exact_statuses_follow_shared_flight_without_labeling_cache_only_as_network_failure() {
        let status = Arc::new(StatusLedger::default());
        let gate = Gate::default();
        let block = gate.clone();
        let (pending, starts) = mpsc::channel();
        let queue = ArtworkQueue::pipeline("diagnostics", status.clone(), |_| None, move |_, report| {
            report(Phase::Metadata, None);
            pending.send(()).unwrap();
            hold(&block);
            report(Phase::Download, None);
            report(Phase::Failed, Some(Reason::Dns));
            None
        });
        let request = |version, local_only| RequestKey { key: FIRST.to_owned(), version, local_only };
        let (finished, results) = mpsc::channel();
        for (version, local_only) in [(1, false), (2, false), (2, true)] {
            let finished = finished.clone();
            queue.submit_tracked(FIRST, !local_only, Some(request(version, local_only)), move |result| {
                finished.send((version, local_only, result)).unwrap();
            });
        }
        starts.recv_timeout(WAIT).unwrap();
        assert!(matches!(results.recv_timeout(WAIT), Ok((2, true, ArtResult::Missing))));
        let during = serde_json::to_value(status.snapshots(&[request(1, false), request(2, false), request(2, true)])).unwrap();
        assert_eq!(during[0]["phase"], "metadata");
        assert_eq!(during[1]["phase"], "metadata");
        assert_eq!(during[2]["reason"], "offline_cache_miss");
        open(&gate);
        for _ in 0..2 {
            assert!(matches!(results.recv_timeout(WAIT), Ok((_, false, ArtResult::Missing))));
        }
        let after = serde_json::to_value(status.snapshots(&[request(1, false), request(2, false)])).unwrap();
        assert_eq!(after[0]["phase"], "failed");
        assert_eq!(after[1]["reason"], "dns");
        assert!(starts.try_recv().is_err());
    }

    #[test]
    fn delayed_reply_from_old_flight_cannot_replace_new_same_uri_download() {
        let status = Arc::new(StatusLedger::default());
        let old_download = Gate::default();
        let old_callback = Gate::default();
        let new_download = Gate::default();
        let (old_gate, new_gate) = (old_download.clone(), new_download.clone());
        let (download_started, downloads) = mpsc::channel();
        let counter = AtomicUsize::new(0);
        let queue = ArtworkQueue::pipeline("attempts", status.clone(),
            |key| (key == PORTRAIT).then(|| PNG.to_vec()),
            move |_, report| {
                let order = counter.fetch_add(1, Ordering::SeqCst);
                if order == 0 {
                    report(Phase::Metadata, None);
                    download_started.send(order).unwrap();
                    hold(&old_gate);
                    None
                } else {
                    report(Phase::Download, None);
                    download_started.send(order).unwrap();
                    hold(&new_gate);
                    Some(PNG.to_vec())
                }
            });
        let request = RequestKey { key: FIRST.to_owned(), version: 4, local_only: false };
        let (old_reply_started, old_reply) = mpsc::channel();
        let held = old_callback.clone();
        queue.submit_tracked(FIRST, true, Some(request.clone()), move |_| {
            old_reply_started.send(()).unwrap();
            hold(&held);
        });
        assert_eq!(downloads.recv_timeout(WAIT).unwrap(), 0);
        let (second_old_done, second_old) = mpsc::channel();
        queue.submit_tracked(FIRST, true, Some(request.clone()), move |result| second_old_done.send(result).unwrap());
        // The cache worker must have attached the second old waiter before it
        // services this independent fast cache hit.
        assert_eq!(image(submit(&queue, PORTRAIT, false)), PNG);
        open(&old_download);
        old_reply.recv_timeout(WAIT).unwrap();
        let (new_done, new_reply) = mpsc::channel();
        queue.submit_tracked(FIRST, true, Some(request.clone()), move |result| new_done.send(result).unwrap());
        assert_eq!(downloads.recv_timeout(WAIT).unwrap(), 1);
        let before = serde_json::to_value(status.snapshots(&[request.clone()])).unwrap();
        assert_eq!(before[0]["phase"], "download");
        open(&old_callback);
        assert!(matches!(second_old.recv_timeout(WAIT), Ok(ArtResult::Missing)));
        assert_eq!(serde_json::to_value(status.snapshots(&[request])).unwrap(), before);
        open(&new_download);
        assert_eq!(image(new_reply), PNG);
    }
}
