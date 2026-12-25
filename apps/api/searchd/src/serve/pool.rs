use std::collections::VecDeque;
use std::panic::{self, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};

struct State<J> {
    queue: VecDeque<J>,
    idle: Vec<usize>,
    handed: Vec<Option<J>>,
    stopping: bool,
}

struct Inner<J> {
    state: Mutex<State<J>>,
    wake: Vec<Condvar>,
    max_queue: usize,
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
                stopping: false,
            }),
            wake: (0..threads).map(|_| Condvar::new()).collect(),
            max_queue,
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

    pub fn submit(&self, job: J) -> Result<(), Busy<J>> {
        let mut state = self.inner.state.lock().unwrap();
        if state.stopping {
            return Err(Busy(job));
        }
        if let Some(worker) = state.idle.pop() {
            state.handed[worker] = Some(job);
            self.inner.wake[worker].notify_one();
            return Ok(());
        }
        if state.queue.len() >= self.inner.max_queue {
            return Err(Busy(job));
        }
        state.queue.push_back(job);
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
        let job = state.handed[me].take().or_else(|| state.queue.pop_front());
        if let Some(job) = job {
            drop(state);
            let _ = panic::catch_unwind(AssertUnwindSafe(|| work(me, job)));
            state = inner.state.lock().unwrap();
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
        assert!(pool.submit(1).is_ok());
        assert_eq!(started.recv_timeout(Duration::from_secs(5)), Ok(1));
        assert!(pool.submit(2).is_ok());
        assert_eq!(pool.queued(), 1);
        assert!(matches!(pool.submit(3), Err(Busy(3))));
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
        assert!(pool.submit(true).is_ok());
        assert!(pool.submit(true).is_ok());
        thread::sleep(Duration::from_millis(50));
        assert!(pool.submit(false).is_ok());
        assert!(pool.submit(false).is_ok());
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
            pool.submit(()).ok().unwrap();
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
}
