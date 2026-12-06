use std::sync::atomic::{AtomicBool, Ordering};

static PICKING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn cancel_screen_color() {
    CANCEL.store(true, Ordering::Release);
}

#[tauri::command]
pub async fn pick_screen_color() -> Result<Option<[u8; 3]>, String> {
    if PICKING.swap(true, Ordering::AcqRel) {
        return Err("屏幕吸管已打开".into());
    }
    CANCEL.store(false, Ordering::Release);
    let result = tauri::async_runtime::spawn_blocking(platform_pick).await;
    PICKING.store(false, Ordering::Release);
    result.map_err(|error| error.to_string())?
}

#[cfg(not(windows))]
fn platform_pick() -> Result<Option<[u8; 3]>, String> {
    Err("当前系统不支持屏幕吸管".into())
}

#[cfg(windows)]
fn platform_pick() -> Result<Option<[u8; 3]>, String> {
    use std::cell::Cell;
    use std::ptr::null_mut;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetPixel,
        ReleaseDC, SelectObject, CAPTUREBLT, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetSystemMetrics, PeekMessageW, SetWindowsHookExW,
        UnhookWindowsHookEx, HHOOK, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, PM_REMOVE,
        SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_SYSKEYDOWN,
    };

    thread_local! {
        static PRESSED: Cell<bool> = const { Cell::new(false) };
        static POINT: Cell<Option<(i32, i32)>> = const { Cell::new(None) };
    }
    unsafe extern "system" fn click(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 && lparam != 0 {
            if wparam as u32 == WM_LBUTTONDOWN {
                PRESSED.set(true);
                return 1;
            }
            if wparam as u32 == WM_LBUTTONUP && PRESSED.replace(false) {
                let event = &*(lparam as *const MSLLHOOKSTRUCT);
                POINT.set(Some((event.pt.x, event.pt.y)));
                return 1;
            }
        }
        CallNextHookEx(null_mut(), code, wparam, lparam)
    }

    unsafe extern "system" fn escape(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 && lparam != 0 && matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
            let key = &*(lparam as *const KBDLLHOOKSTRUCT);
            if key.vkCode == u32::from(VK_ESCAPE) {
                CANCEL.store(true, Ordering::Release);
            }
        }
        CallNextHookEx(null_mut(), code, wparam, lparam)
    }

    struct Hook(HHOOK);
    impl Drop for Hook {
        fn drop(&mut self) {
            unsafe { UnhookWindowsHookEx(self.0) };
        }
    }

    struct DesktopPixels {
        dc: HDC,
        bitmap: HBITMAP,
        previous: HGDIOBJ,
        left: i32,
        top: i32,
        width: i32,
        height: i32,
    }
    impl Drop for DesktopPixels {
        fn drop(&mut self) {
            unsafe {
                if !self.previous.is_null() {
                    SelectObject(self.dc, self.previous);
                }
                if !self.bitmap.is_null() {
                    DeleteObject(self.bitmap);
                }
                if !self.dc.is_null() {
                    DeleteDC(self.dc);
                }
            }
        }
    }
    impl DesktopPixels {
        fn capture() -> Result<Self, String> {
            // Read the desktop at activation so a hardware or software cursor
            // moving to the sample point cannot alter the sampled pixel.
            unsafe {
                let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
                let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
                let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
                let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
                if width <= 0 || height <= 0 || i64::from(width) * i64::from(height) > 64_000_000 {
                    return Err("屏幕尺寸超出吸管范围".into());
                }
                let screen = GetDC(null_mut());
                if screen.is_null() {
                    return Err("无法读取屏幕".into());
                }
                let dc = CreateCompatibleDC(screen);
                let bitmap = CreateCompatibleBitmap(screen, width, height);
                let mut desktop = Self { dc, bitmap, previous: null_mut(), left, top, width, height };
                let copied = if !dc.is_null() && !bitmap.is_null() {
                    desktop.previous = SelectObject(dc, bitmap);
                    !desktop.previous.is_null() &&
                        BitBlt(dc, 0, 0, width, height, screen, left, top, SRCCOPY | CAPTUREBLT) != 0
                } else {
                    false
                };
                ReleaseDC(null_mut(), screen);
                if copied { Ok(desktop) } else { Err("无法读取屏幕".into()) }
            }
        }
        fn pick(&self, x: i32, y: i32) -> Result<[u8; 3], String> {
            let (x, y) = (x - self.left, y - self.top);
            if !(0..self.width).contains(&x) || !(0..self.height).contains(&y) {
                return Err("所选位置超出屏幕".into());
            }
            let color = unsafe { GetPixel(self.dc, x, y) };
            if color == u32::MAX {
                return Err("无法读取所选屏幕像素".into());
            }
            Ok([color as u8, (color >> 8) as u8, (color >> 16) as u8])
        }
    }

    let desktop = DesktopPixels::capture()?;
    let module = unsafe { GetModuleHandleW(null_mut()) };
    let mouse = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(click), module, 0) };
    if mouse.is_null() {
        return Err("无法启动 Windows 屏幕吸管".into());
    }
    let _mouse = Hook(mouse);
    let keyboard = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(escape), module, 0) };
    if keyboard.is_null() {
        return Err("无法监听吸管取消键".into());
    }
    let _keyboard = Hook(keyboard);
    PRESSED.set(false);
    POINT.set(None);
    let mut message = MSG::default();
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline && !CANCEL.load(Ordering::Acquire) {
        unsafe {
            while PeekMessageW(&mut message, null_mut(), 0, 0, PM_REMOVE) != 0 {
                DispatchMessageW(&message);
            }
            if CANCEL.load(Ordering::Acquire) {
                return Ok(None);
            }
            if let Some((x, y)) = POINT.take() {
                return desktop.pick(x, y).map(Some);
            }
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    Ok(None)
}
