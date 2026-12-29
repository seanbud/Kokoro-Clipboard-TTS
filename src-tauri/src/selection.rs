use std::time::Duration;

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_CONTROL: u16 = 0x11;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_C: u16 = 0x43;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_LWIN: u16 = 0x5B;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_RWIN: u16 = 0x5C;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_LSHIFT: u16 = 0xA0;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_RSHIFT: u16 = 0xA1;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_LMENU: u16 = 0xA4;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) const VK_RMENU: u16 = 0xA5;

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const POLL_INTERVAL: Duration = Duration::from_millis(15);
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const POST_CHANGE_SETTLE: Duration = Duration::from_millis(15);
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const MAX_RELEASE_WAIT_POLLS: usize = 8; // 8 * 15ms = 120ms
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const MAX_CLIPBOARD_POLLS: usize = 24; // 24 * 15ms = 360ms

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SelectionCaptureOutcome {
    Captured,
    NoChange,
    OwnWindowForeground,
    ForegroundChanged,
    PartialSendInput {
        sent: u32,
        expected: usize,
    },
    ConcurrentClipboardChange,
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    UnsupportedPlatform,
}

impl SelectionCaptureOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Captured => "captured",
            Self::NoChange => "no_change",
            Self::OwnWindowForeground => "own_window_foreground",
            Self::ForegroundChanged => "foreground_changed",
            Self::PartialSendInput { .. } => "partial_send_input",
            Self::ConcurrentClipboardChange => "concurrent_clipboard_change",
            Self::UnsupportedPlatform => "unsupported_platform",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) struct KeyStroke {
    pub vk: u16,
    pub key_up: bool,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn build_copy_chord_plan(held_interfering_modifiers: &[u16]) -> Vec<KeyStroke> {
    let mut strokes = Vec::with_capacity(held_interfering_modifiers.len() + 4);
    // Press Ctrl BEFORE releasing Win/Shift/Alt so releasing LWin/RWin
    // never triggers the Windows Start Menu.
    strokes.push(KeyStroke {
        vk: VK_CONTROL,
        key_up: false,
    });
    for &vk in held_interfering_modifiers {
        strokes.push(KeyStroke { vk, key_up: true });
    }
    strokes.push(KeyStroke {
        vk: VK_C,
        key_up: false,
    });
    strokes.push(KeyStroke {
        vk: VK_C,
        key_up: true,
    });
    strokes.push(KeyStroke {
        vk: VK_CONTROL,
        key_up: true,
    });
    strokes
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) trait SelectionBackend {
    fn foreground_window(&self) -> Option<isize>;
    fn window_process_id(&self, hwnd: isize) -> Option<u32>;
    fn current_process_id(&self) -> u32;
    fn held_interfering_modifiers(&self) -> Vec<u16>;
    fn clipboard_sequence_number(&self) -> u32;
    fn clipboard_owner_process_id(&self) -> Option<u32>;
    fn send_copy_chord(&mut self, held_modifiers: &[u16]) -> (u32, usize);
    fn sleep(&mut self, duration: Duration);
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn capture_selection_with_backend(
    backend: &mut impl SelectionBackend,
) -> SelectionCaptureOutcome {
    let Some(initial_hwnd) = backend.foreground_window() else {
        return SelectionCaptureOutcome::NoChange;
    };

    let initial_pid = backend.window_process_id(initial_hwnd);
    if initial_pid == Some(backend.current_process_id()) {
        return SelectionCaptureOutcome::OwnWindowForeground;
    }

    // Give the user a brief window to lift shortcut modifiers naturally
    // (e.g., Win+Shift from Win+Shift+Q). Abort immediately if focus leaves
    // the original window before we synthesize Ctrl+C.
    for _ in 0..MAX_RELEASE_WAIT_POLLS {
        if backend.held_interfering_modifiers().is_empty() {
            break;
        }
        if backend.foreground_window() != Some(initial_hwnd) {
            return SelectionCaptureOutcome::ForegroundChanged;
        }
        backend.sleep(POLL_INTERVAL);
    }

    if backend.foreground_window() != Some(initial_hwnd) {
        return SelectionCaptureOutcome::ForegroundChanged;
    }

    let seq_before = backend.clipboard_sequence_number();
    let held = backend.held_interfering_modifiers();
    let (sent, expected) = backend.send_copy_chord(&held);
    if sent as usize != expected {
        return SelectionCaptureOutcome::PartialSendInput { sent, expected };
    }

    for _ in 0..MAX_CLIPBOARD_POLLS {
        let seq_now = backend.clipboard_sequence_number();
        if seq_now != seq_before {
            let owner_pid = backend.clipboard_owner_process_id();
            if let (Some(expected_pid), Some(actual_pid)) = (initial_pid, owner_pid) {
                if actual_pid != expected_pid {
                    return SelectionCaptureOutcome::ConcurrentClipboardChange;
                }
            }
            backend.sleep(POST_CHANGE_SETTLE);
            return SelectionCaptureOutcome::Captured;
        }
        backend.sleep(POLL_INTERVAL);
    }

    SelectionCaptureOutcome::NoChange
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::{
        build_copy_chord_plan, capture_selection_with_backend, SelectionBackend,
        SelectionCaptureOutcome, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_RMENU, VK_RSHIFT, VK_RWIN,
    };
    use std::mem::size_of;
    use std::thread;
    use std::time::Duration;

    pub(super) const INPUT_KEYBOARD: u32 = 1;
    pub(super) const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
    pub(super) const KEYEVENTF_KEYUP: u32 = 0x0002;

    const INTERFERING_MODIFIERS: [u16; 6] =
        [VK_LWIN, VK_RWIN, VK_LSHIFT, VK_RSHIFT, VK_LMENU, VK_RMENU];

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct MouseInput {
        dx: i32,
        dy: i32,
        mouse_data: u32,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct KeybdInput {
        pub(super) w_vk: u16,
        pub(super) w_scan: u16,
        pub(super) dw_flags: u32,
        pub(super) time: u32,
        pub(super) dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct HardwareInput {
        u_msg: u32,
        w_param_l: u16,
        w_param_h: u16,
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) union InputUnion {
        pub(super) mi: MouseInput,
        pub(super) ki: KeybdInput,
        pub(super) hi: HardwareInput,
    }

    #[repr(C)]
    #[derive(Copy, Clone)]
    pub(super) struct Input {
        pub(super) input_type: u32,
        pub(super) anonymous: InputUnion,
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(v_key: i32) -> i16;
        fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
        fn GetClipboardSequenceNumber() -> u32;
        fn GetClipboardOwner() -> isize;
        fn GetForegroundWindow() -> isize;
        fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
    }

    pub(super) fn keyboard_input(vk: u16, key_up: bool) -> Input {
        let mut flags = if key_up { KEYEVENTF_KEYUP } else { 0 };
        if matches!(vk, VK_LWIN | VK_RWIN | VK_RMENU) {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        Input {
            input_type: INPUT_KEYBOARD,
            anonymous: InputUnion {
                ki: KeybdInput {
                    w_vk: vk,
                    w_scan: 0,
                    dw_flags: flags,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        }
    }

    pub(super) fn build_copy_chord_inputs(held_interfering_modifiers: &[u16]) -> Vec<Input> {
        build_copy_chord_plan(held_interfering_modifiers)
            .into_iter()
            .map(|stroke| keyboard_input(stroke.vk, stroke.key_up))
            .collect()
    }

    fn is_key_down(vk: u16) -> bool {
        // High bit (0x8000) is set when the key is currently pressed.
        unsafe { (GetAsyncKeyState(i32::from(vk)) as u16 & 0x8000) != 0 }
    }

    fn window_pid(hwnd: isize) -> Option<u32> {
        if hwnd == 0 {
            return None;
        }
        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        if pid == 0 {
            None
        } else {
            Some(pid)
        }
    }

    struct WindowsSelectionBackend;

    impl SelectionBackend for WindowsSelectionBackend {
        fn foreground_window(&self) -> Option<isize> {
            let hwnd = unsafe { GetForegroundWindow() };
            if hwnd == 0 {
                None
            } else {
                Some(hwnd)
            }
        }

        fn window_process_id(&self, hwnd: isize) -> Option<u32> {
            window_pid(hwnd)
        }

        fn current_process_id(&self) -> u32 {
            std::process::id()
        }

        fn held_interfering_modifiers(&self) -> Vec<u16> {
            INTERFERING_MODIFIERS
                .iter()
                .copied()
                .filter(|&vk| is_key_down(vk))
                .collect()
        }

        fn clipboard_sequence_number(&self) -> u32 {
            unsafe { GetClipboardSequenceNumber() }
        }

        fn clipboard_owner_process_id(&self) -> Option<u32> {
            let owner_hwnd = unsafe { GetClipboardOwner() };
            window_pid(owner_hwnd)
        }

        fn send_copy_chord(&mut self, held_modifiers: &[u16]) -> (u32, usize) {
            let inputs = build_copy_chord_inputs(held_modifiers);
            let expected = inputs.len();
            let sent =
                unsafe { SendInput(expected as u32, inputs.as_ptr(), size_of::<Input>() as i32) };
            (sent, expected)
        }

        fn sleep(&mut self, duration: Duration) {
            thread::sleep(duration);
        }
    }

    /// Synthesize Ctrl+C into the active foreground application on Windows so
    /// the currently highlighted text is copied into the clipboard before TTS
    /// reads it.
    pub(super) fn copy_active_selection() -> SelectionCaptureOutcome {
        let mut backend = WindowsSelectionBackend;
        capture_selection_with_backend(&mut backend)
    }
}

/// Captures the currently selected text in the active application into the
/// clipboard on Windows, reporting a structured outcome so callers can
/// safely fall back to existing clipboard content when nothing changed.
#[cfg(target_os = "windows")]
pub fn copy_active_selection() -> SelectionCaptureOutcome {
    windows_impl::copy_active_selection()
}

/// Non-Windows platforms preserve their existing clipboard-only workflow.
#[cfg(not(target_os = "windows"))]
pub fn copy_active_selection() -> SelectionCaptureOutcome {
    SelectionCaptureOutcome::UnsupportedPlatform
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    struct FakeSelectionBackend {
        current_pid: u32,
        initial_hwnd: Option<isize>,
        foreground_change: Option<(usize, Option<isize>)>,
        window_pids: HashMap<isize, u32>,
        held_modifiers: Vec<u16>,
        modifiers_release_at_tick: Option<usize>,
        initial_seq: u32,
        clipboard_change_after_poll_ticks: Option<usize>,
        clipboard_owner_pid_on_change: Option<u32>,
        forced_sent_count: Option<u32>,

        tick: usize,
        send_tick: Option<usize>,
        sleeps: Vec<Duration>,
        sent_chords: Vec<Vec<KeyStroke>>,
        sent_held_modifiers: Vec<Vec<u16>>,
    }

    impl FakeSelectionBackend {
        fn new() -> Self {
            let mut window_pids = HashMap::new();
            window_pids.insert(100, 42);
            window_pids.insert(200, 77);
            Self {
                current_pid: 999,
                initial_hwnd: Some(100),
                foreground_change: None,
                window_pids,
                held_modifiers: Vec::new(),
                modifiers_release_at_tick: None,
                initial_seq: 10,
                clipboard_change_after_poll_ticks: Some(0),
                clipboard_owner_pid_on_change: Some(42),
                forced_sent_count: None,
                tick: 0,
                send_tick: None,
                sleeps: Vec::new(),
                sent_chords: Vec::new(),
                sent_held_modifiers: Vec::new(),
            }
        }

        fn clipboard_changed(&self) -> bool {
            match (self.send_tick, self.clipboard_change_after_poll_ticks) {
                (Some(send_t), Some(delay_polls)) => self.tick >= send_t + delay_polls,
                _ => false,
            }
        }
    }

    impl SelectionBackend for FakeSelectionBackend {
        fn foreground_window(&self) -> Option<isize> {
            if let Some((change_tick, new_hwnd)) = self.foreground_change {
                if self.tick >= change_tick {
                    return new_hwnd;
                }
            }
            self.initial_hwnd
        }

        fn window_process_id(&self, hwnd: isize) -> Option<u32> {
            self.window_pids.get(&hwnd).copied()
        }

        fn current_process_id(&self) -> u32 {
            self.current_pid
        }

        fn held_interfering_modifiers(&self) -> Vec<u16> {
            if self
                .modifiers_release_at_tick
                .is_some_and(|release_tick| self.tick >= release_tick)
            {
                Vec::new()
            } else {
                self.held_modifiers.clone()
            }
        }

        fn clipboard_sequence_number(&self) -> u32 {
            if self.clipboard_changed() {
                self.initial_seq.wrapping_add(1)
            } else {
                self.initial_seq
            }
        }

        fn clipboard_owner_process_id(&self) -> Option<u32> {
            if self.clipboard_changed() {
                self.clipboard_owner_pid_on_change
            } else {
                None
            }
        }

        fn send_copy_chord(&mut self, held_modifiers: &[u16]) -> (u32, usize) {
            let plan = build_copy_chord_plan(held_modifiers);
            let expected = plan.len();
            self.send_tick = Some(self.tick);
            self.sent_held_modifiers.push(held_modifiers.to_vec());
            self.sent_chords.push(plan);
            let sent = self.forced_sent_count.unwrap_or(expected as u32);
            (sent, expected)
        }

        fn sleep(&mut self, duration: Duration) {
            self.tick += 1;
            self.sleeps.push(duration);
        }
    }

    #[test]
    fn outcome_as_str_returns_stable_snake_case_labels() {
        assert_eq!(SelectionCaptureOutcome::Captured.as_str(), "captured");
        assert_eq!(SelectionCaptureOutcome::NoChange.as_str(), "no_change");
        assert_eq!(
            SelectionCaptureOutcome::OwnWindowForeground.as_str(),
            "own_window_foreground"
        );
        assert_eq!(
            SelectionCaptureOutcome::ForegroundChanged.as_str(),
            "foreground_changed"
        );
        assert_eq!(
            SelectionCaptureOutcome::PartialSendInput {
                sent: 2,
                expected: 4
            }
            .as_str(),
            "partial_send_input"
        );
        assert_eq!(
            SelectionCaptureOutcome::ConcurrentClipboardChange.as_str(),
            "concurrent_clipboard_change"
        );
        assert_eq!(
            SelectionCaptureOutcome::UnsupportedPlatform.as_str(),
            "unsupported_platform"
        );
    }

    #[test]
    fn capture_succeeds_immediately_when_no_modifiers_are_held() {
        let mut backend = FakeSelectionBackend::new();

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::Captured);
        assert_eq!(backend.sent_held_modifiers, vec![Vec::<u16>::new()]);
        assert_eq!(
            backend.sent_chords,
            vec![vec![
                KeyStroke {
                    vk: VK_CONTROL,
                    key_up: false,
                },
                KeyStroke {
                    vk: VK_C,
                    key_up: false,
                },
                KeyStroke {
                    vk: VK_C,
                    key_up: true,
                },
                KeyStroke {
                    vk: VK_CONTROL,
                    key_up: true,
                },
            ]]
        );
        assert_eq!(backend.sleeps, vec![POST_CHANGE_SETTLE]);
    }

    #[test]
    fn capture_waits_bounded_polls_and_presses_ctrl_before_releasing_held_modifiers() {
        let mut backend = FakeSelectionBackend::new();
        backend.held_modifiers = vec![VK_LWIN, VK_LSHIFT];

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::Captured);
        assert_eq!(backend.send_tick, Some(MAX_RELEASE_WAIT_POLLS));
        assert_eq!(backend.sent_held_modifiers, vec![vec![VK_LWIN, VK_LSHIFT]]);
        assert_eq!(
            backend.sent_chords,
            vec![vec![
                KeyStroke {
                    vk: VK_CONTROL,
                    key_up: false,
                },
                KeyStroke {
                    vk: VK_LWIN,
                    key_up: true,
                },
                KeyStroke {
                    vk: VK_LSHIFT,
                    key_up: true,
                },
                KeyStroke {
                    vk: VK_C,
                    key_up: false,
                },
                KeyStroke {
                    vk: VK_C,
                    key_up: true,
                },
                KeyStroke {
                    vk: VK_CONTROL,
                    key_up: true,
                },
            ]]
        );
        let mut expected_sleeps = vec![POLL_INTERVAL; MAX_RELEASE_WAIT_POLLS];
        expected_sleeps.push(POST_CHANGE_SETTLE);
        assert_eq!(backend.sleeps, expected_sleeps);
    }

    #[test]
    fn capture_stops_waiting_early_when_modifiers_release_naturally() {
        let mut backend = FakeSelectionBackend::new();
        backend.held_modifiers = vec![VK_LWIN, VK_LSHIFT];
        backend.modifiers_release_at_tick = Some(2);

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::Captured);
        assert_eq!(backend.send_tick, Some(2));
        assert_eq!(backend.sent_held_modifiers, vec![Vec::<u16>::new()]);
        assert_eq!(
            backend.sent_chords[0],
            build_copy_chord_plan(&[]),
            "released modifiers should result in plain Ctrl+C without extra keyups"
        );
        assert_eq!(
            backend.sleeps,
            vec![POLL_INTERVAL, POLL_INTERVAL, POST_CHANGE_SETTLE]
        );
    }

    #[test]
    fn no_selection_returns_no_change_after_bounded_polling() {
        let mut backend = FakeSelectionBackend::new();
        backend.clipboard_change_after_poll_ticks = None;

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::NoChange);
        assert_eq!(backend.sent_chords.len(), 1);
        assert_eq!(backend.sleeps, vec![POLL_INTERVAL; MAX_CLIPBOARD_POLLS]);
    }

    #[test]
    fn missing_foreground_window_returns_no_change_without_sending_input() {
        let mut backend = FakeSelectionBackend::new();
        backend.initial_hwnd = None;

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::NoChange);
        assert!(backend.sent_chords.is_empty());
        assert!(backend.sleeps.is_empty());
    }

    #[test]
    fn foreground_change_during_modifier_wait_aborts_before_sending_input() {
        let mut backend = FakeSelectionBackend::new();
        backend.held_modifiers = vec![VK_LWIN, VK_LSHIFT];
        backend.foreground_change = Some((1, Some(200)));

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::ForegroundChanged);
        assert!(backend.sent_chords.is_empty());
        assert_eq!(backend.sleeps, vec![POLL_INTERVAL]);
    }

    #[test]
    fn foreground_change_right_when_modifiers_release_aborts_before_sending_input() {
        let mut backend = FakeSelectionBackend::new();
        backend.held_modifiers = vec![VK_LWIN, VK_LSHIFT];
        backend.modifiers_release_at_tick = Some(2);
        backend.foreground_change = Some((2, Some(200)));

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::ForegroundChanged);
        assert!(backend.sent_chords.is_empty());
        assert_eq!(backend.sleeps, vec![POLL_INTERVAL, POLL_INTERVAL]);
    }

    #[test]
    fn own_window_foreground_aborts_without_sending_input() {
        let mut backend = FakeSelectionBackend::new();
        backend.window_pids.insert(100, backend.current_pid);

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::OwnWindowForeground);
        assert!(backend.sent_chords.is_empty());
        assert!(backend.sleeps.is_empty());
    }

    #[test]
    fn partial_or_zero_send_input_aborts_without_polling() {
        let mut partial = FakeSelectionBackend::new();
        partial.forced_sent_count = Some(2);

        let partial_outcome = capture_selection_with_backend(&mut partial);

        assert_eq!(
            partial_outcome,
            SelectionCaptureOutcome::PartialSendInput {
                sent: 2,
                expected: 4
            }
        );
        assert!(partial.sleeps.is_empty());

        let mut zero = FakeSelectionBackend::new();
        zero.forced_sent_count = Some(0);

        let zero_outcome = capture_selection_with_backend(&mut zero);

        assert_eq!(
            zero_outcome,
            SelectionCaptureOutcome::PartialSendInput {
                sent: 0,
                expected: 4
            }
        );
        assert!(zero.sleeps.is_empty());
    }

    #[test]
    fn concurrent_clipboard_change_from_different_pid_is_not_treated_as_capture() {
        let mut backend = FakeSelectionBackend::new();
        backend.clipboard_owner_pid_on_change = Some(777);

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::ConcurrentClipboardChange);
        assert!(backend.sleeps.is_empty());
    }

    #[test]
    fn clipboard_change_with_unknown_owner_still_succeeds() {
        let mut backend = FakeSelectionBackend::new();
        backend.clipboard_owner_pid_on_change = None;

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::Captured);
        assert_eq!(backend.sleeps, vec![POST_CHANGE_SETTLE]);
    }

    #[test]
    fn slow_clipboard_app_captured_on_later_poll_tick() {
        let mut backend = FakeSelectionBackend::new();
        backend.clipboard_change_after_poll_ticks = Some(12);

        let outcome = capture_selection_with_backend(&mut backend);

        assert_eq!(outcome, SelectionCaptureOutcome::Captured);
        let mut expected_sleeps = vec![POLL_INTERVAL; 12];
        expected_sleeps.push(POST_CHANGE_SETTLE);
        assert_eq!(backend.sleeps, expected_sleeps);
    }

    #[cfg(target_os = "windows")]
    mod windows_tests {
        use super::super::windows_impl::{
            build_copy_chord_inputs, Input, INPUT_KEYBOARD, KEYEVENTF_KEYUP,
        };
        use super::super::{VK_C, VK_CONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN};
        use std::mem::size_of;

        fn unpack(inputs: &[Input]) -> Vec<(u16, bool)> {
            inputs
                .iter()
                .map(|input| {
                    assert_eq!(input.input_type, INPUT_KEYBOARD);
                    let ki = unsafe { input.anonymous.ki };
                    (ki.w_vk, (ki.dw_flags & KEYEVENTF_KEYUP) != 0)
                })
                .collect()
        }

        #[test]
        fn win32_input_struct_matches_platform_abi_size() {
            #[cfg(target_pointer_width = "64")]
            assert_eq!(size_of::<Input>(), 40);
            #[cfg(target_pointer_width = "32")]
            assert_eq!(size_of::<Input>(), 28);
        }

        #[test]
        fn copy_chord_with_no_held_modifiers_sends_plain_ctrl_c() {
            let inputs = build_copy_chord_inputs(&[]);
            assert_eq!(
                unpack(&inputs),
                vec![
                    (VK_CONTROL, false),
                    (VK_C, false),
                    (VK_C, true),
                    (VK_CONTROL, true),
                ]
            );
        }

        #[test]
        fn copy_chord_presses_ctrl_before_releasing_held_win_shift_alt() {
            let inputs = build_copy_chord_inputs(&[VK_LWIN, VK_LSHIFT, VK_LMENU]);
            assert_eq!(
                unpack(&inputs),
                vec![
                    (VK_CONTROL, false),
                    (VK_LWIN, true),
                    (VK_LSHIFT, true),
                    (VK_LMENU, true),
                    (VK_C, false),
                    (VK_C, true),
                    (VK_CONTROL, true),
                ]
            );
        }
    }
}
