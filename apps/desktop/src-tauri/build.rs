//! `generate_context!` exige `dist/`. Sin haber compilado la interfaz se crea una página
//! mínima para que `cargo clippy/test --workspace` no dependan de npm.

fn main() {
    let dist = std::path::Path::new("../dist");
    if !dist.join("index.html").exists() {
        let page = "<!doctype html><meta charset=utf-8><p>Ejecuta <code>npm run build</code> \
                    en apps/desktop.</p>";
        std::fs::create_dir_all(dist).expect("crear dist");
        std::fs::write(dist.join("index.html"), page).expect("escribir dist/index.html");
    }
    tauri_build::build();
}
