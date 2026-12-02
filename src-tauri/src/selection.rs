#[cfg(target_os = "windows")]
mod windows_impl {
    use std::mem::size_of;
    use std::thread;
    use std::time::{Duration, Instant};

    pub(super) const INPUT_KEYBOARD: u32 = 1;
    pub(super) const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
    pub(super) const KEYEVENTF_KEYUP: u32 = 0x0002;

    pub(super) const VK_CONTROL: u16 = 0x11;
    pub(super) const VK_C: u16 = 0x43;
    pub(super) const VK_LWIN: u16 = 0x5B;
    pub(super) const VK_RWIN: u16 = 0x5C;
    pub(super) const VK_LSHIFT: u16 = 0xA0;
    pub(super) const VK_RSHIFT: u16 = 0xA1;
    pub(super) const VK_LMENU: u16 = 0xA4;
    pub(super) const VK_RMENU: u16 = 0xA5;

    pub(super) const INTERFERING_MODIFIERS: [u16; 6] =
        [VK_LWIN, VK_RWIN, VK_LSHIFT, VK_RSHIFT, VK_LMENU, VK_RMENU];

    const RELEASE_WAIT_TIMEOUT: Duration = Duration::from_millis(120);
    const CLIPBOARD_POLL_TIMEOUT: Duration = Duration::from_millis(260);
    const POLL_INTERVAL: Duration = Duration::from_millis(15);
    const POST_CHANGE_SETTLE: Duration = Duration::from_millis(15);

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
        let mut inputs = Vec::with_capacity(held_interfering_modifiers.len() + 4);
        // Press Ctrl BEFORE releasing Win/Shift/Alt so releasing LWin/RWin
        // never triggers the Windows Start Menu.
        inputs.push(keyboard_input(VK_CONTROL, false));
        for &vk in held_interfering_modifiers {
            inputs.push(keyboard_input(vk, true));
        }
        inputs.push(keyboard_input(VK_C, false));
        inputs.push(keyboard_input(VK_C, true));
        inputs.push(keyboard_input(VK_CONTROL, true));
        inputs
    }

    fn is_key_down(vk: u16) -> bool {
        // High bit (0x8000) is set when the key is currently pressed.
        unsafe { (GetAsyncKeyState(i32::from(vk)) as u16 & 0x8000) != 0 }
    }

    fn held_interfering_modifiers() -> Vec<u16> {
        INTERFERING_MODIFIERS
            .iter()
            .copied()
            .filter(|&vk| is_key_down(vk))
            .collect()
    }

    fn foreground_belongs_to_current_process() -> bool {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd == 0 {
                return false;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            pid == std::process::id()
        }
    }

    /// Synthesize Ctrl+C into the active foreground application on Windows so
    /// the currently highlighted text is copied into the clipboard before TTS
    /// reads it. Returns `true` if the clipboard sequence number changed.
    pub(super) fn copy_active_selection() -> bool {
        if foreground_belongs_to_current_process() {
            return false;
        }

        // Give the user a brief window to lift shortcut modifiers naturally
        // (e.g., Win+Shift from Win+Shift+Q). If still held, we release them
        // cleanly inside the SendInput batch below.
        let wait_deadline = Instant::now() + RELEASE_WAIT_TIMEOUT;
        while Instant::now() < wait_deadline && !held_interfering_modifiers().is_empty() {
            thread::sleep(POLL_INTERVAL);
        }

        let seq_before = unsafe { GetClipboardSequenceNumber() };
        let held = held_interfering_modifiers();
        let inputs = build_copy_chord_inputs(&held);

        let sent = unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                size_of::<Input>() as i32,
            )
        };
        if sent == 0 {
            return false;
        }

        let poll_deadline = Instant::now() + CLIPBOARD_POLL_TIMEOUT;
        while Instant::now() < poll_deadline {
            let seq_now = unsafe { GetClipboardSequenceNumber() };
            if seq_now != seq_before {
                thread::sleep(POST_CHANGE_SETTLE);
                return true;
            }
            thread::sleep(POLL_INTERVAL);
        }

        false
    }
}

/// Captures the currently selected text in the active application into the
/// clipboard on Windows. Returns `true` when new selection content was copied,
/// or `false` when nothing changed (allowing callers to fall back to the
/// existing clipboard content).
#[cfg(target_os = "windows")]
pub fn copy_active_selection() -> bool {
    windows_impl::copy_active_selection()
}

/// Non-Windows platforms preserve their existing clipboard-only workflow.
#[cfg(not(target_os = "windows"))]
pub fn copy_active_selection() -> bool {
    false
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::windows_impl::{
        build_copy_chord_inputs, Input, INPUT_KEYBOARD, KEYEVENTF_KEYUP, VK_C, VK_CONTROL,
        VK_LMENU, VK_LSHIFT, VK_LWIN,
    };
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
