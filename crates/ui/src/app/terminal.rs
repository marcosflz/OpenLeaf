//! ConPTY. El hilo propietario mantiene el pseudoterminal hasta que se
//! cierra el canal del panel. El lector sigue drenando al cerrar ConPTY.
use super::*;
use gpui_kit::{ClipboardItem, Hsla, Keystroke, ScrollDelta, ScrollWheelEvent, canvas, rgb};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use std::io::{Read, Write};
use std::sync::mpsc;
use vt100::{Color, Parser};

#[derive(Clone, Copy)]
pub(super) enum Shell {
    PowerShell,
    Cmd,
}
impl Shell {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::PowerShell => "PowerShell",
            Self::Cmd => "CMD",
        }
    }
    fn command(self, root: &std::path::Path) -> CommandBuilder {
        let system =
            PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()))
                .join("System32");
        let (exe, flag) = match self {
            Self::PowerShell => ("WindowsPowerShell\\v1.0\\powershell.exe", "-NoLogo"),
            Self::Cmd => ("cmd.exe", "/D"),
        };
        let mut cmd = CommandBuilder::new(system.join(exe));
        cmd.arg(flag);
        cmd.cwd(root);
        cmd
    }
}
enum Input {
    Keys(String),
    Resize(PtySize),
}
enum Output {
    Data(Vec<u8>),
    End(String),
}
fn size(rows: u16, cols: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn run(
    shell: Shell,
    root: PathBuf,
    rx: mpsc::Receiver<Input>,
    tx: async_channel::Sender<Output>,
) -> Result<String, String> {
    let pair = native_pty_system()
        .openpty(size(24, 80))
        .map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let mut child = pair
        .slave
        .spawn_command(shell.command(&root))
        .map_err(|e| e.to_string())?;
    drop(pair.slave);
    // portable-pty activa PSEUDOCONSOLE_INHERIT_CURSOR. ConPTY espera
    // el informe de posición antes de entregar entrada al proceso.
    let (ready, handshake) = mpsc::channel();

    std::thread::spawn(move || {
        let mut buf = [0; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            if buf[..n].windows(4).any(|s| s == b"\x1b[6n") {
                let _ = ready.send(());
            }

            let _ = tx.send_blocking(Output::Data(buf[..n].to_vec()));
        }
    });
    if handshake.recv_timeout(Duration::from_secs(2)).is_ok() {
        let _ = writer.write_all(b"\x1b[1;1R");
    }
    let result = loop {
        match child.try_wait() {
            Ok(Some(exit)) => break Ok(format!("Proceso terminado · {exit}")),
            Err(e) => break Err(e.to_string()),
            Ok(None) => {}
        }
        match rx.recv_timeout(Duration::from_millis(60)) {
            Ok(Input::Keys(keys)) => {
                if let Err(err) = writer.write_all(keys.as_bytes()) {
                    break Err(err.to_string());
                }
            }
            Ok(Input::Resize(s)) => {
                if let Err(err) = pair.master.resize(s) {
                    break Err(err.to_string());
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break Ok("Terminal cerrada".into()),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    };
    let _ = child.kill();
    drop(writer);
    drop(pair.master);
    let _ = child.wait();
    result
}

pub(super) struct Terminal {
    pub(super) focus: FocusHandle,
    parser: Parser,
    tx: mpsc::Sender<Input>,
    cwd: String,
    status: Option<String>,
    _reader: Task<()>,
    _keyboard: Subscription,
}
impl Terminal {
    pub(super) fn new(
        shell: Shell,
        root: PathBuf,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        let cwd = format!("Inicio · {}", root.display());
        let (tx, rx) = mpsc::channel();
        let (output, data) = async_channel::bounded(64);
        std::thread::spawn(move || {
            let msg = run(shell, root, rx, output.clone())
                .unwrap_or_else(|e| format!("{}: {e}. Prueba la otra consola.", shell.name()));
            let _ = output.send_blocking(Output::End(msg));
        });
        let task = cx.spawn(async move |this, cx| {
            while let Ok(first) = data.recv().await {
                if this
                    .update(cx, |term, cx| {
                        for item in std::iter::once(first)
                            .chain(std::iter::from_fn(|| data.try_recv().ok()).take(15))
                        {
                            match item {
                                Output::Data(bytes) => term.parser.process(&bytes),
                                Output::End(msg) => term.status = Some(msg),
                            }
                        }
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
                cx.background_executor()
                    .timer(Duration::from_millis(12))
                    .await;
            }
        });
        // Los atajos del IDE se resuelven antes de on_key_down.
        let weak = cx.weak_entity();
        let handle = focus.clone();
        let keyboard = cx.intercept_keystrokes(move |event, window, cx| {
            if handle.is_focused(window) {
                let _ = weak.update(cx, |term, cx| term.input(&event.keystroke, window, cx));
            }
        });
        Self {
            _keyboard: keyboard,
            focus,
            parser: Parser::new(24, 80, 4000),
            tx,
            cwd,
            status: None,
            _reader: task,
        }
    }
    fn resize(&mut self, b: Bounds<Pixels>, cx: &mut Context<Self>) {
        let rows = (f32::from(b.size.height) / 18.) as u16;
        let cols = (f32::from(b.size.width) / 7.2) as u16;
        if rows >= 2 && cols >= 10 && self.parser.screen().size() != (rows, cols) {
            self.parser.screen_mut().set_size(rows, cols);
            let _ = self.tx.send(Input::Resize(size(rows, cols)));
            cx.notify();
        }
    }
    fn input(&mut self, k: &Keystroke, window: &mut Window, cx: &mut Context<Self>) {
        let screen = self.parser.screen();
        let text = if k.modifiers.control && k.modifiers.shift && k.key == "c" {
            cx.write_to_clipboard(ClipboardItem::new_string(screen.contents()));
            String::new()
        } else if k.modifiers.control && k.key == "v" {
            let s = cx
                .read_from_clipboard()
                .and_then(|i| i.text())
                .unwrap_or_default();
            if screen.bracketed_paste() {
                format!("\x1b[200~{s}\x1b[201~")
            } else {
                s
            }
        } else {
            encode(k, screen.application_cursor())
        };
        if !text.is_empty() {
            self.parser.screen_mut().set_scrollback(0);
            let _ = self.tx.send(Input::Keys(text));
            cx.notify();
        }
        cx.stop_propagation();
        window.prevent_default();
    }
}

fn encode(k: &Keystroke, application: bool) -> String {
    let key = k.key.as_str();
    let m = k.modifiers;
    if m.control && !m.alt && key.len() == 1 {
        return char::from(key.as_bytes()[0] & 31).to_string();
    }
    let code = match key {
        "enter" => "\r",
        "escape" => "\x1b",
        "backspace" => "\x7f",
        "tab" if m.shift => "\x1b[Z",
        "tab" => "\t",
        "space" => " ",
        "up" | "down" | "right" | "left" | "home" | "end" => {
            let last = match key {
                "up" => "A",
                "down" => "B",
                "right" => "C",
                "left" => "D",
                "home" => "H",
                _ => "F",
            };
            let modifier = 1 + u8::from(m.shift) + 2 * u8::from(m.alt) + 4 * u8::from(m.control);
            if modifier != 1 {
                return format!("\x1b[1;{modifier}{last}");
            }
            return format!("\x1b{}{last}", if application { "O" } else { "[" });
        }
        "f1" => "\x1bOP",
        "f2" => "\x1bOQ",
        "f3" => "\x1bOR",
        "f4" => "\x1bOS",
        "f5" => "\x1b[15~",
        "f6" => "\x1b[17~",
        "f7" => "\x1b[18~",
        "f8" => "\x1b[19~",
        "f9" => "\x1b[20~",
        "f10" => "\x1b[21~",
        "f11" => "\x1b[23~",
        "f12" => "\x1b[24~",
        "delete" => "\x1b[3~",
        "insert" => "\x1b[2~",
        "pageup" => "\x1b[5~",
        "pagedown" => "\x1b[6~",
        _ => k
            .key_char
            .as_deref()
            .unwrap_or(if key.len() == 1 { key } else { "" }),
    };
    if m.alt && !m.control {
        format!("\x1b{code}")
    } else {
        code.to_owned()
    }
}

// Paleta ANSI, cubo de 216 colores y escala de grises xterm.
fn color(value: Color, default: Hsla) -> Hsla {
    let code = match value {
        Color::Default => return default,
        Color::Rgb(r, g, b) => u32::from_be_bytes([0, r, g, b]),
        Color::Idx(n @ 0..=15) => [
            0x171c24, 0xe06c75, 0x98c379, 0xe5c07b, 0x61afef, 0xc678dd, 0x56b6c2, 0xabb2bf,
            0x6a7589, 0xff8994, 0xb6eb96, 0xffda94, 0x88caff, 0xe2a5ff, 0x82e0ec, 0xffffff,
        ][n as usize],
        Color::Idx(n @ 16..=231) => {
            let v = n - 16;
            let c = |i: u8| if i == 0 { 0 } else { 55 + 40 * i };
            u32::from_be_bytes([0, c(v / 36), c(v / 6 % 6), c(v % 6)])
        }
        Color::Idx(n) => u32::from(8 + 10 * (n - 232)) * 0x010101,
    };
    rgb(code).into()
}
impl Render for Terminal {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let fg = cx.theme().foreground;
        let bg = cx.theme().background;
        let mut grid = v_flex()
            .size_full()
            .relative()
            .overflow_hidden()
            .bg(bg)
            .font_family("Consolas")
            .text_size(px(13.))
            .line_height(px(18.))
            .whitespace_nowrap()
            .child(
                canvas(
                    cx.processor(|this: &mut Self, b: Bounds<Pixels>, _, cx| this.resize(b, cx)),
                    |_, _, _, _| {},
                )
                .absolute()
                .size_full(),
            );
        for r in 0..rows {
            let mut line = h_flex().h(px(18.)).flex_shrink_0();
            let mut runs: Vec<(Hsla, Hsla, String, usize)> = vec![];
            for c in 0..cols {
                let Some(cell) = screen.cell(r, c) else {
                    continue;
                };
                if cell.is_wide_continuation() {
                    continue;
                }
                let mut ink = color(cell.fgcolor(), fg);
                let mut paper = color(cell.bgcolor(), bg);
                if cell.inverse() {
                    std::mem::swap(&mut ink, &mut paper);
                }
                if screen.scrollback() == 0
                    && !screen.hide_cursor()
                    && screen.cursor_position() == (r, c)
                {
                    paper = cx.theme().primary;
                    ink = cx.theme().primary_foreground;
                }
                if runs.last().is_none_or(|v| v.0 != ink || v.1 != paper) {
                    runs.push((ink, paper, String::new(), 0));
                }
                if let Some(run) = runs.last_mut() {
                    run.2.push_str(if cell.contents().is_empty() {
                        " "
                    } else {
                        cell.contents()
                    });
                    run.3 += if cell.is_wide() { 2 } else { 1 };
                }
            }
            for (ink, paper, text, len) in runs {
                line = line.child(
                    div()
                        .flex_shrink_0()
                        .w(px(len as f32 * 7.2))
                        .h(px(18.))
                        .text_color(ink)
                        .bg(paper)
                        .child(text),
                );
            }
            grid = grid.child(line);
        }
        v_flex()
            .size_full()
            .p_1()
            .gap_1()
            .track_focus(&self.focus)
            .on_mouse_down(
                gpui_kit::MouseButton::Left,
                cx.listener(|this, _, window, cx| this.focus.focus(window, cx)),
            )
            .on_scroll_wheel(cx.listener(|this, e: &ScrollWheelEvent, _, cx| {
                let dy = match e.delta {
                    ScrollDelta::Lines(d) => d.y,
                    ScrollDelta::Pixels(d) => f32::from(d.y) / 18.,
                };
                let screen = this.parser.screen_mut();
                screen.set_scrollback(
                    screen
                        .scrollback()
                        .saturating_add_signed(dy.round() as isize),
                );
                cx.notify();
            }))
            .child(
                div()
                    .text_xs()
                    .text_color(cx.theme().muted_foreground)
                    .child(self.cwd.clone()),
            )
            .children(
                self.status
                    .clone()
                    .map(|s| div().text_sm().text_color(cx.theme().foreground).child(s)),
            )
            .child(div().flex_1().min_h_0().child(grid))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_keys_and_interrupt() {
        let mut k = Keystroke {
            key: "up".into(),
            ..Default::default()
        };
        assert_eq!(encode(&k, true), "\x1bOA");
        assert_eq!(encode(&k, false), "\x1b[A");
        k.key = "c".into();
        k.modifiers.control = true;
        assert_eq!(encode(&k, false), "\x03");
    }

    #[cfg(windows)]
    #[test]
    fn shells_interactive_in_folder() {
        for shell in [Shell::Cmd, Shell::PowerShell] {
            let root = std::env::temp_dir().join(format!("leaf pty {}", std::process::id()));
            std::fs::create_dir_all(&root).expect("temp");
            // PowerShell enseña la ruta larga aunque `TEMP` venga en la corta (`RUNNER~1`).
            let long = root
                .canonicalize()
                .expect("long path")
                .display()
                .to_string();
            let long = format!("LEAF_{}", long.trim_start_matches(r"\\?\"));
            let (tx, rx) = mpsc::channel();
            let (output, data) = async_channel::unbounded();
            let dir = root.clone();
            let worker = std::thread::spawn(move || run(shell, dir, rx, output));
            tx.send(Input::Resize(size(35, 150))).expect("resize");
            let cmd = match shell {
                Shell::Cmd => "echo LEAF_%CD%\r",
                Shell::PowerShell => "Write-Output ('LEAF_' + (Get-Location).Path)\r",
            };
            tx.send(Input::Keys(cmd.into())).expect("command");
            let start = Instant::now();
            let mut parser = Parser::new(35, 150, 0);
            let short = format!("LEAF_{}", root.display());
            let found = |screen: String| screen.contains(&short) || screen.contains(&long);
            while start.elapsed() < Duration::from_secs(20) {
                if let Ok(Output::Data(bytes)) = data.try_recv() {
                    parser.process(&bytes);
                    if found(parser.screen().contents()) {
                        break;
                    }
                } else if worker.is_finished() {
                    break;
                } else {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            drop(tx);
            worker.join().expect("thread").expect("pty");
            for _ in 0..50 {
                if std::fs::remove_dir(&root).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            assert!(
                found(parser.screen().contents()),
                "{}: {}",
                shell.name(),
                parser.screen().contents()
            );
            assert!(!root.exists(), "shell retained cwd");
        }
    }
}
