//! Bounded artwork pipelines. A local disk lookup never queues behind a CDN request.
use super::{accepted, ArtworkCache};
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
type Pending = Arc<Mutex<HashMap<String, Vec<Reply>>>>;

struct Lookup {
    key: String,
    online: bool,
    reply: Reply,
}

pub struct ArtworkQueue {
    lookups: SyncSender<Lookup>,
}

fn reply_all(mut replies: Vec<Reply>, result: ArtResult) {
    if let Some(last) = replies.pop() {
        for reply in replies {
            reply(result.clone());
        }
        last(result);
    }
}

impl ArtworkQueue {
    pub fn new(cache: Arc<ArtworkCache>, name: &str) -> Self {
        let disk = cache.clone();
        Self::with_sources(name, move |key| disk.cached(key), move |key| cache.get(key, true))
    }

    pub fn submit(&self, key: &str, online: bool, reply: impl FnOnce(ArtResult) + Send + 'static) {
        // Reject overlong input before allocating a queue entry on the UI thread.
        if key.len() >= 80 {
            reply(ArtResult::Missing);
            return;
        }
        let req = Lookup { key: key.to_owned(), online, reply: Box::new(reply) };
        match self.lookups.try_send(req) {
            Ok(()) => {}
            Err(TrySendError::Full(req) | TrySendError::Disconnected(req)) => (req.reply)(ArtResult::Busy),
        }
    }

    fn with_sources(
        name: &str,
        cached: impl Fn(&str) -> Option<Vec<u8>> + Send + 'static,
        download: impl Fn(&str) -> Option<Vec<u8>> + Send + Sync + 'static,
    ) -> Self {
        let (lookups, local) = mpsc::sync_channel::<Lookup>(CAPACITY);
        let (enqueue, network) = mpsc::sync_channel::<String>(CAPACITY);
        let network = Arc::new(Mutex::new(network));
        let download = Arc::new(download);
        let pending = Pending::default();

        for worker in 0..WORKERS {
            let (pending, network, download) = (pending.clone(), network.clone(), download.clone());
            thread::Builder::new()
                .name(format!("artwork-{name}-{worker}"))
                .spawn(move || loop {
                    let request = { network.lock().expect("artwork queue").recv() };
                    let Ok(key) = request else { break };
                    let result = download(&key).map_or(ArtResult::Missing, |bytes| ArtResult::Found(Arc::new(bytes)));
                    let replies = pending.lock().expect("artwork flights").remove(&key).unwrap_or_default();
                    reply_all(replies, result);
                })
                .expect("start artwork worker");
        }

        thread::Builder::new()
            .name(format!("artwork-{name}-cache"))
            .spawn(move || {
                for Lookup { key, online, reply } in local {
                    if !accepted(&key) {
                        reply(ArtResult::Missing);
                        continue;
                    }
                    if let Some(bytes) = cached(&key) {
                        reply(ArtResult::Found(Arc::new(bytes)));
                        continue;
                    }
                    if !online {
                        reply(ArtResult::Missing);
                        continue;
                    }

                    // Attach duplicate URI requests before the download queue; waiters
                    // do not consume worker slots. Ignore cache-busting URL query values.
                    let mut flights = pending.lock().expect("artwork flights");
                    if let Some(waiters) = flights.get_mut(&key) {
                        if waiters.len() < CAPACITY {
                            waiters.push(reply);
                        } else {
                            drop(flights);
                            reply(ArtResult::Busy);
                        }
                        continue;
                    }
                    flights.insert(key.clone(), vec![reply]);
                    if let Err(TrySendError::Full(key) | TrySendError::Disconnected(key)) = enqueue.try_send(key) {
                        let waiters = flights.remove(&key).unwrap_or_default();
                        drop(flights);
                        reply_all(waiters, ArtResult::Busy);
                    }
                }
            })
            .expect("start artwork cache worker");

        Self { lookups }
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
}
