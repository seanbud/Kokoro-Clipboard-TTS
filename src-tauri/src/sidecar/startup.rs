use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;
use tokio::time::{sleep, Instant};

// One-file extraction on Apple Silicon can take longer than the old 90s cutoff.
const SLOW: Duration = Duration::from_secs(90);
const TIMEOUT: Duration = Duration::from_secs(180);
const STOP: Duration = Duration::from_secs(300);

fn pending(status: &str) -> bool {
    matches!(
        status,
        "starting" | "loading-model" | "warming-engine" | "error:timeout"
    )
}

// Serialize writes and event delivery for one child. A timeout can recover, but
// delayed stdout cannot clear it, and an in-flight probe cannot revive a dead child.
pub(super) fn publish(status: &Mutex<String>, next: &'static str, emit: impl FnOnce(&str)) {
    let mut current = status.lock().unwrap();
    if *current == next || *current == "disconnected" {
        return;
    }
    let process_failed = matches!(next, "error:terminated" | "error:process");
    if !process_failed && (!pending(&current) || (*current == "error:timeout" && next != "ready")) {
        return;
    }
    *current = next.into();
    emit(next);
}

pub(super) async fn poll<F: Future<Output = bool>>(
    status: &Mutex<String>,
    mut probe: impl FnMut() -> F,
    emit: impl Fn(&str),
) {
    let start = Instant::now();
    let mut slow = false;
    while pending(&status.lock().unwrap()) {
        if probe().await {
            publish(status, "ready", &emit);
            return;
        }
        let elapsed = start.elapsed();
        if !slow && elapsed >= SLOW {
            slow = true;
            println!("[Kokoro] Startup exceeded 90s. Still checking sidecar health.");
        }
        if elapsed >= TIMEOUT {
            publish(status, "error:timeout", &emit);
        }
        if elapsed >= STOP {
            eprintln!("[Kokoro] Stopped checking sidecar health after 300s.");
            return;
        }
        let (interval, deadline) = if elapsed >= TIMEOUT {
            (Duration::from_secs(5), STOP)
        } else if slow {
            (Duration::from_secs(2), TIMEOUT)
        } else {
            (Duration::from_millis(500), SLOW)
        };
        sleep(interval.min(deadline - elapsed)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::future::ready;

    async fn simulate(healthy_at: u64) -> (String, Vec<String>, Duration) {
        let state = Mutex::new("starting".to_string());
        let events = RefCell::new(Vec::new());
        let start = Instant::now();
        poll(
            &state,
            || ready(start.elapsed().as_secs() >= healthy_at),
            |value| events.borrow_mut().push(value.to_owned()),
        )
        .await;
        (
            state.into_inner().unwrap(),
            events.into_inner(),
            start.elapsed(),
        )
    }

    #[tokio::test(start_paused = true)]
    async fn normal_and_slow_launches_become_ready_without_an_error() {
        for seconds in [0, 90, 95, 111, 112, 180] {
            let (stored, events, elapsed) = simulate(seconds).await;
            assert_eq!(stored, "ready");
            assert_eq!(events, ["ready"]);
            assert!(elapsed <= Duration::from_secs(seconds + 2));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn timeout_is_reported_once_and_can_recover() {
        let (stored, events, elapsed) = simulate(192).await;
        assert_eq!(events, ["error:timeout", "ready"]);
        assert_eq!(stored, "ready");
        assert_eq!(elapsed, Duration::from_secs(195));
    }

    #[tokio::test(start_paused = true)]
    async fn persistent_failure_is_bounded_and_keeps_diagnostics() {
        let (stored, events, elapsed) = simulate(301).await;
        assert_eq!(stored, "error:timeout");
        assert_eq!(events, ["error:timeout"]);
        assert_eq!(elapsed, STOP);
    }

    #[tokio::test(start_paused = true)]
    async fn time_spent_waiting_for_http_counts_toward_the_deadline() {
        let state = Mutex::new("loading-model".to_string());
        let start = Instant::now();
        poll(
            &state,
            || async {
                sleep(Duration::from_millis(500)).await;
                false
            },
            |s| {
                assert_eq!(s, "error:timeout");
                assert!((TIMEOUT..=TIMEOUT + Duration::from_millis(500)).contains(&start.elapsed()));
            },
        )
        .await;
        assert_eq!(*state.lock().unwrap(), "error:timeout");
        assert!(start.elapsed() <= STOP + Duration::from_millis(500));
    }

    #[tokio::test(start_paused = true)]
    async fn in_flight_success_cannot_override_exit_or_shutdown() {
        for terminal in ["error:terminated", "error:process", "disconnected"] {
            let state = Mutex::new("error:timeout".to_string());
            poll(
                &state,
                || {
                    *state.lock().unwrap() = terminal.into();
                    ready(true)
                },
                |_| panic!("stale event"),
            )
            .await;
            assert_eq!(*state.lock().unwrap(), terminal);
        }
    }

    #[test]
    fn progress_is_stored_but_cannot_mask_a_timeout_or_exit() {
        let state = Mutex::new("starting".to_string());
        publish(&state, "warming-engine", |_| {});
        assert_eq!(*state.lock().unwrap(), "warming-engine");
        publish(&state, "error:timeout", |_| {});
        publish(&state, "loading-model", |_| panic!("late progress"));
        publish(&state, "error:terminated", |_| {});
        publish(&state, "ready", |_| panic!("late health"));
        assert_eq!(*state.lock().unwrap(), "error:terminated");
    }
}
