use std::collections::VecDeque;
use std::panic::{self, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

struct Task<J> {
    job: J,
    slow: bool,
}

struct State<J> {
    queue: VecDeque<Task<J>>,
    idle: Vec<usize>,
    handed: Vec<Option<Task<J>>>,
    /// Slow jobs running or handed to a worker.
    slow: usize,
    stopping: bool,
}

impl<J> State<J> {
    /// The job that has waited longest, passing over slow ones while the most allowed run.
    fn next(&mut self, most_slow: usize) -> Option<Task<J>> {
        let may_be_slow = self.slow < most_slow;
        let at = (self.queue.iter()).position(|task| may_be_slow || !task.slow)?;
        let task = self.queue.remove(at)?;
        self.slow += usize::from(task.slow);
        Some(task)
    }
}

struct Inner<J> {
    state: Mutex<State<J>>,
    wake: Vec<Condvar>,
    max_queue: usize,
    /// One fewer than the workers, so slow jobs never keep the others waiting. A lone worker
    /// runs both.
    most_slow: usize,
}

pub struct Pool<J> {
    inner: Arc<Inner<J>>,
    workers: Vec<JoinHandle<()>>,
}

pub struct Busy<J>(pub J);

impl<J: Send + 'static> Pool<J> {
    pub fn new<W>(threads: usize, max_queue: usize, work: W) -> std::io::Result<Pool<J>>
    where
        W: Fn(usize, J) + Send + Sync + 'static,
    {
        let threads = threads.max(1);
        let inner = Arc::new(Inner {
            state: Mutex::new(State {
                queue: VecDeque::new(),
                idle: Vec::with_capacity(threads),
                handed: (0..threads).map(|_| None).collect(),
                slow: 0,
                stopping: false,
            }),
            wake: (0..threads).map(|_| Condvar::new()).collect(),
            max_queue,
            most_slow: (threads - 1).max(1),
        });
        let work = Arc::new(work);
        let mut workers = Vec::with_capacity(threads);
        for me in 0..threads {
            let (inner, work) = (inner.clone(), work.clone());
            workers.push(
                thread::Builder::new()
                    .name(format!("lcb-search worker {me}"))
                    .spawn(move || run(&inner, me, &*work))?,
            );
        }
        Ok(Pool { inner, workers })
    }

    pub fn submit(&self, job: J, slow: bool) -> Result<(), Busy<J>> {
        let mut state = self.inner.state.lock().unwrap();
        if state.stopping {
            return Err(Busy(job));
        }
        let may_run = !slow || state.slow < self.inner.most_slow;
        if may_run && let Some(worker) = state.idle.pop() {
            state.slow += usize::from(slow);
            state.handed[worker] = Some(Task { job, slow });
            self.inner.wake[worker].notify_one();
            return Ok(());
        }
        if state.queue.len() >= self.inner.max_queue {
            return Err(Busy(job));
        }
        state.queue.push_back(Task { job, slow });
        Ok(())
    }

    pub fn queued(&self) -> usize {
        self.inner.state.lock().unwrap().queue.len()
    }

    pub fn stop(self) {
        {
            let mut state = self.inner.state.lock().unwrap();
            state.stopping = true;
            state.queue.clear();
            for wake in &self.inner.wake {
                wake.notify_all();
            }
        }
        for worker in self.workers {
            let _ = worker.join();
        }
    }
}

fn run<J>(inner: &Inner<J>, me: usize, work: &dyn Fn(usize, J)) {
    let mut state = inner.state.lock().unwrap();
    loop {
        let task = (state.handed[me].take()).or_else(|| state.next(inner.most_slow));
        if let Some(Task { job, slow }) = task {
            drop(state);
            let _ = panic::catch_unwind(AssertUnwindSafe(|| work(me, job)));
            state = inner.state.lock().unwrap();
            state.slow -= usize::from(slow);
            continue;
        }
        if state.stopping {
            return;
        }
        state.idle.push(me);
        while state.handed[me].is_none() && !state.stopping {
            state = inner.wake[me].wait(state).unwrap();
        }
        if let Some(at) = state.idle.iter().position(|&w| w == me) {
            state.idle.remove(at);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    use std::time::Duration;

    use super::*;

    #[test]
    fn says_busy_once_the_queue_is_full() {
        let (started_tx, started) = mpsc::channel::<u32>();
        let (release, release_rx) = mpsc::channel::<()>();
        let release_rx = Mutex::new(release_rx);
        let pool = Pool::new(1, 1, move |_, job: u32| {
            started_tx.send(job).unwrap();
            release_rx.lock().unwrap().recv().unwrap();
        })
        .unwrap();
        thread::sleep(Duration::from_millis(20));
        assert!(pool.submit(1, false).is_ok());
        assert_eq!(started.recv_timeout(Duration::from_secs(5)), Ok(1));
        assert!(pool.submit(2, false).is_ok());
        assert_eq!(pool.queued(), 1);
        assert!(matches!(pool.submit(3, false), Err(Busy(3))));
        release.send(()).unwrap();
        assert_eq!(started.recv_timeout(Duration::from_secs(5)), Ok(2));
        release.send(()).unwrap();
        pool.stop();
    }

    #[test]
    fn keeps_every_worker_through_a_panicking_job() {
        let (started_tx, started) = mpsc::channel::<usize>();
        let (release, release_rx) = mpsc::channel::<()>();
        let release_rx = Mutex::new(release_rx);
        let pool = Pool::new(2, 8, move |me, panics: bool| {
            assert!(!panics, "a job that panics");
            started_tx.send(me).unwrap();
            release_rx.lock().unwrap().recv().unwrap();
        })
        .unwrap();
        thread::sleep(Duration::from_millis(20));
        assert!(pool.submit(true, false).is_ok());
        assert!(pool.submit(true, false).is_ok());
        thread::sleep(Duration::from_millis(50));
        assert!(pool.submit(false, false).is_ok());
        assert!(pool.submit(false, false).is_ok());
        let wait = Duration::from_secs(5);
        let mut running = [
            started.recv_timeout(wait).unwrap(),
            started.recv_timeout(wait).unwrap(),
        ];
        running.sort_unstable();
        assert_eq!(running, [0, 1]);
        release.send(()).unwrap();
        release.send(()).unwrap();
        pool.stop();
    }

    #[test]
    fn reuses_the_worker_that_went_idle_last() {
        let (done_tx, done) = mpsc::channel::<usize>();
        let pool = Pool::new(4, 8, move |me, _job: ()| done_tx.send(me).unwrap()).unwrap();
        thread::sleep(Duration::from_millis(50));
        let mut used = Vec::new();
        for _ in 0..20 {
            pool.submit((), false).ok().unwrap();
            used.push(done.recv_timeout(Duration::from_secs(5)).unwrap());
            thread::sleep(Duration::from_millis(5));
        }
        used.dedup();
        assert_eq!(
            used.len(),
            1,
            "one worker served every job one at a time: {used:?}"
        );
        pool.stop();
    }

    #[test]
    fn keeps_a_worker_free_of_slow_jobs() {
        let (started_tx, started) = mpsc::channel::<&str>();
        let (release, release_rx) = mpsc::channel::<()>();
        let release_rx = Mutex::new(release_rx);
        let (go, go_rx) = mpsc::channel::<()>();
        let go_rx = Mutex::new(go_rx);
        let pool = Pool::new(2, 3, move |_, job: &str| {
            started_tx.send(job).unwrap();
            if job == "quick 1" {
                go_rx.lock().unwrap().recv().unwrap();
            }
            if job.starts_with("slow") {
                release_rx.lock().unwrap().recv().unwrap();
                assert_ne!(job, "slow 1", "a slow job that panics");
            }
        })
        .unwrap();
        thread::sleep(Duration::from_millis(20));
        let next = || started.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(pool.submit("slow 1", true).is_ok());
        assert_eq!(next(), "slow 1");
        assert!(pool.submit("slow 2", true).is_ok());
        assert!(pool.submit("slow 3", true).is_ok());
        assert!(pool.submit("quick 1", false).is_ok());
        assert_eq!(next(), "quick 1");
        assert!(pool.submit("quick 2", false).is_ok());
        go.send(()).unwrap();
        assert_eq!(next(), "quick 2");
        release.send(()).unwrap();
        assert_eq!(next(), "slow 2");
        assert_eq!(pool.queued(), 1);
        release.send(()).unwrap();
        assert_eq!(next(), "slow 3");
        assert!(pool.submit("slow 4", true).is_ok());
        let inner = pool.inner.clone();
        let stopping = thread::spawn(move || pool.stop());
        while !inner.state.lock().unwrap().stopping {
            thread::yield_now();
        }
        release.send(()).unwrap();
        stopping.join().unwrap();
        assert!(started.try_recv().is_err(), "a stop drops what waits");
    }

    #[test]
    fn runs_every_job_once_however_slow_ones_fall() {
        use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
        for threads in [1, 2, 4] {
            let (done_tx, done) = mpsc::channel::<usize>();
            let slow_now = Arc::new(AtomicUsize::new(0));
            let most_slow = Arc::new(AtomicUsize::new(0));
            let (now, most) = (slow_now.clone(), most_slow.clone());
            let is_slow = |job: usize| job.is_multiple_of(3) || job % 7 < 2;
            let pool = Pool::new(threads, 3_000, move |_, job: usize| {
                if is_slow(job) {
                    most.fetch_max(now.fetch_add(1, SeqCst) + 1, SeqCst);
                    thread::sleep(Duration::from_micros(50));
                    now.fetch_sub(1, SeqCst);
                }
                done_tx.send(job).unwrap();
                assert!(!job.is_multiple_of(500), "a job that panics");
            })
            .unwrap();
            for job in 0..3_000 {
                assert!(pool.submit(job, is_slow(job)).is_ok());
                if job % 10 == 0 {
                    thread::sleep(Duration::from_micros(100));
                }
            }
            let mut ran: Vec<usize> = (0..3_000)
                .map(|_| done.recv_timeout(Duration::from_secs(10)).unwrap())
                .collect();
            ran.sort_unstable();
            assert!(ran.into_iter().eq(0..3_000), "{threads} workers");
            assert!(most_slow.load(SeqCst) <= (threads - 1).max(1));
            pool.stop();
        }
    }
}
