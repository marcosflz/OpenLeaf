//! Diseños de acoplamiento de Windows 11 con barra de título propia.
//!
//! Windows solo muestra el menú si el ratón está sobre un área que responde
//! `HTMAXBUTTON`. WebView2 no puede responderlo, así que una ventana hija invisible cubre
//! el botón dibujado por la página (la misma técnica que usa Windows Terminal).

use std::ptr::null_mut;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use tauri::{AppHandle, Emitter, EventTarget};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Controls::WM_MOUSELEAVE;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, GetParent, HTMAXBUTTON, HWND_TOP, IsZoomed, PostMessageW,
    RegisterClassW, SC_MAXIMIZE, SC_RESTORE, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SetWindowPos,
    ShowWindow, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP,
    WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_SYSCOMMAND, WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS,
    WS_EX_NOREDIRECTIONBITMAP,
};

static APP: OnceLock<AppHandle> = OnceLock::new();
static OVERLAYS: Mutex<Vec<Overlay>> = Mutex::new(Vec::new());

/// Área de maximizar de una ventana de la app.
struct Overlay {
    window: String,
    handle: isize,
    hover: bool,
}

fn overlays() -> MutexGuard<'static, Vec<Overlay>> {
    OVERLAYS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Rectángulo en píxeles físicos respecto al área cliente.
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

fn set_hover(handle: HWND, hover: bool) {
    let window = {
        let mut overlays = overlays();
        let Some(overlay) = overlays
            .iter_mut()
            .find(|overlay| overlay.handle == handle as isize && overlay.hover != hover)
        else {
            return;
        };
        overlay.hover = hover;
        overlay.window.clone()
    };
    if let Some(app) = APP.get() {
        let _ = app.emit_to(EventTarget::webview_window(window), "maximize-hover", hover);
    }
}

/// La ventana se cerró y Windows ya destruyó su área.
pub fn forget(window: &str) {
    overlays().retain(|overlay| overlay.window != window);
}

/// # Safety
/// Solo la invoca Windows como procedimiento de la ventana superpuesta.
unsafe extern "system" fn procedure(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    // SAFETY: `window` es válida durante el mensaje y los punteros son locales.
    unsafe {
        match message {
            WM_NCHITTEST => HTMAXBUTTON as LRESULT,
            WM_NCMOUSEMOVE => {
                let mut track = TRACKMOUSEEVENT {
                    cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: window,
                    dwHoverTime: 0,
                };
                TrackMouseEvent(&raw mut track);
                set_hover(window, true);
                // Windows necesita el mensaje para abrir el menú de acoplamiento.
                DefWindowProcW(window, message, wparam, lparam)
            }
            WM_NCMOUSELEAVE | WM_MOUSELEAVE => {
                set_hover(window, false);
                0
            }
            // El comportamiento por defecto dibujaría un botón clásico.
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => 0,
            WM_NCLBUTTONUP => {
                let parent = GetParent(window);
                let command = if IsZoomed(parent) != 0 {
                    SC_RESTORE
                } else {
                    SC_MAXIMIZE
                };
                PostMessageW(parent, WM_SYSCOMMAND, command as WPARAM, 0);
                0
            }
            _ => DefWindowProcW(window, message, wparam, lparam),
        }
    }
}

/// Coloca (o esconde, con `None`) el área de maximizar. Debe llamarse en el hilo principal.
pub fn place(app: &AppHandle, window: &str, parent: isize, rect: Option<Rect>) {
    let parent = parent as HWND;
    let known = overlays()
        .iter()
        .find(|overlay| overlay.window == window)
        .map(|overlay| overlay.handle);
    let mut overlay = known.unwrap_or_default() as HWND;
    // SAFETY: llamadas Win32 en el hilo dueño de `parent`; la clase y el nombre son estáticos.
    unsafe {
        let Some(rect) = rect else {
            if !overlay.is_null() {
                ShowWindow(overlay, SW_HIDE);
                set_hover(overlay, false);
            }
            return;
        };
        if overlay.is_null() {
            let _ = APP.set(app.clone());
            let class: Vec<u16> = "OpenLeafMaximize\0".encode_utf16().collect();
            let instance = GetModuleHandleW(null_mut());
            let definition = WNDCLASSW {
                lpfnWndProc: Some(procedure),
                hInstance: instance,
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            RegisterClassW(&raw const definition);
            overlay = CreateWindowExW(
                WS_EX_NOREDIRECTIONBITMAP,
                class.as_ptr(),
                class.as_ptr(),
                WS_CHILD | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                parent,
                null_mut(),
                instance,
                null_mut(),
            );
            if overlay.is_null() {
                return;
            }
            overlays().push(Overlay {
                window: window.into(),
                handle: overlay as isize,
                hover: false,
            });
        }
        SetWindowPos(
            overlay,
            HWND_TOP,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}
