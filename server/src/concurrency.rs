use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GateClosedError;

impl std::fmt::Display for GateClosedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("concurrency gate is closed")
    }
}

impl std::error::Error for GateClosedError {}

#[derive(Debug)]
struct GateState {
    limit: usize,
    active: usize,
    closed: bool,
}

#[derive(Debug)]
pub struct ConcurrencyPermit {
    inner: Arc<(Mutex<GateState>, Notify)>,
}

impl Drop for ConcurrencyPermit {
    fn drop(&mut self) {
        {
            let mut state = self.inner.0.lock().unwrap_or_else(|e| e.into_inner());
            state.active = state.active.saturating_sub(1);
        }
        self.inner.1.notify_one();
    }
}

#[derive(Clone, Debug)]
pub struct ConcurrencyGate {
    inner: Arc<(Mutex<GateState>, Notify)>,
}

impl ConcurrencyGate {
    pub fn new(initial_limit: usize) -> Self {
        Self {
            inner: Arc::new((
                Mutex::new(GateState {
                    limit: initial_limit.max(1),
                    active: 0,
                    closed: false,
                }),
                Notify::new(),
            )),
        }
    }

    pub async fn acquire_owned(&self) -> Result<ConcurrencyPermit, GateClosedError> {
        loop {
            let notified = self.inner.1.notified();
            tokio::pin!(notified);
            {
                let mut state = self.inner.0.lock().unwrap_or_else(|e| e.into_inner());
                if state.closed {
                    return Err(GateClosedError);
                }
                if state.active < state.limit {
                    state.active += 1;
                    return Ok(ConcurrencyPermit {
                        inner: self.inner.clone(),
                    });
                }
                notified.as_mut().enable();
            }
            notified.await;
        }
    }

    pub fn set_limit(&self, new_limit: usize) {
        {
            let mut state = self.inner.0.lock().unwrap_or_else(|e| e.into_inner());
            state.limit = new_limit.max(1);
        }
        self.inner.1.notify_waiters();
    }

    pub fn limit(&self) -> usize {
        self.inner.0.lock().unwrap_or_else(|e| e.into_inner()).limit
    }

    pub fn active(&self) -> usize {
        self.inner.0.lock().unwrap_or_else(|e| e.into_inner()).active
    }

    pub fn close(&self) {
        {
            let mut state = self.inner.0.lock().unwrap_or_else(|e| e.into_inner());
            state.closed = true;
        }
        self.inner.1.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::sync::oneshot;

    use super::*;

    #[tokio::test]
    async fn clamps_limit_and_tracks_active_on_drop() {
        let gate = ConcurrencyGate::new(0);
        assert_eq!(gate.limit(), 1);
        assert_eq!(gate.active(), 0);

        let p1 = gate.acquire_owned().await.unwrap();
        assert_eq!(gate.active(), 1);

        let (acquired_tx, acquired_rx) = oneshot::channel();
        let waiter_gate = gate.clone();
        let waiter = tokio::spawn(async move {
            let permit = waiter_gate.acquire_owned().await.unwrap();
            let _ = acquired_tx.send(waiter_gate.active());
            permit
        });

        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(gate.active(), 1);

        drop(p1);
        let active_when_acquired = tokio::time::timeout(Duration::from_secs(1), acquired_rx)
            .await
            .expect("waiter should acquire after permit drop")
            .unwrap();
        assert_eq!(active_when_acquired, 1);

        let p2 = waiter.await.unwrap();
        assert_eq!(gate.active(), 1);
        drop(p2);
        assert_eq!(gate.active(), 0);

        gate.set_limit(0);
        assert_eq!(gate.limit(), 1);
    }

    #[tokio::test]
    async fn dynamic_limit_increase_wakes_waiters_and_decrease_throttles() {
        let gate = ConcurrencyGate::new(1);
        let p1 = gate.acquire_owned().await.unwrap();
        assert_eq!(gate.active(), 1);

        let (tx2, rx2) = oneshot::channel();
        let gate2 = gate.clone();
        let h2 = tokio::spawn(async move {
            let p = gate2.acquire_owned().await.unwrap();
            let _ = tx2.send(());
            p
        });

        tokio::time::sleep(Duration::from_millis(30)).await;
        gate.set_limit(2);
        assert_eq!(gate.limit(), 2);

        tokio::time::timeout(Duration::from_secs(1), rx2)
            .await
            .expect("waiter should proceed when limit increases")
            .unwrap();
        assert_eq!(gate.active(), 2);

        // Decrease limit back to 1 while 2 permits are active
        gate.set_limit(1);
        assert_eq!(gate.limit(), 1);

        let (tx3, mut rx3) = oneshot::channel();
        let gate3 = gate.clone();
        let h3 = tokio::spawn(async move {
            let p = gate3.acquire_owned().await.unwrap();
            let _ = tx3.send(());
            p
        });

        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(rx3.try_recv().is_err(), "third waiter must stay blocked while active=2 limit=1");

        // Dropping only one permit leaves active=1 == limit=1, so waiter must still block
        drop(p1);
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(gate.active(), 1);
        assert!(rx3.try_recv().is_err(), "third waiter must stay blocked while active=1 limit=1");

        // Dropping the second permit drops active to 0 < 1, waking the third waiter
        let p2 = h2.await.unwrap();
        drop(p2);
        tokio::time::timeout(Duration::from_secs(1), rx3)
            .await
            .expect("third waiter should proceed once active < limit")
            .unwrap();
        let p3 = h3.await.unwrap();
        assert_eq!(gate.active(), 1);
        drop(p3);
        assert_eq!(gate.active(), 0);
    }

    #[tokio::test]
    async fn close_unblocks_waiters_and_rejects_future_acquires() {
        let gate = ConcurrencyGate::new(1);
        let p1 = gate.acquire_owned().await.unwrap();

        let gate_w = gate.clone();
        let waiter = tokio::spawn(async move { gate_w.acquire_owned().await });

        tokio::time::sleep(Duration::from_millis(30)).await;
        gate.close();

        let res = tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("waiter should wake on close")
            .unwrap();
        assert!(res.is_err());
        assert!(gate.acquire_owned().await.is_err());

        drop(p1);
        assert_eq!(gate.active(), 0);
        assert!(gate.acquire_owned().await.is_err());
    }
}
