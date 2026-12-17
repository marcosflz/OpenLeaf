//! Caracteres que pdfLaTeX no sabe imprimir. Se declaran en el preámbulo y el texto queda tal
//! cual, para que una flecha o un emoji pegados no impidan crear el PDF.

/// Rangos que ya declaran las codificaciones T1 y TS1 (`t1enc.dfu`, `ts1enc.dfu`).
#[rustfmt::skip]
const KNOWN: &[(u32, u32)] = &[
    (0, 0x17e), (0x192, 0x192), (0x1c4, 0x1d4), (0x1e2, 0x1e3), (0x1e6, 0x1eb), (0x1f0, 0x1f0),
    (0x1f4, 0x1f5), (0x218, 0x21b), (0x232, 0x233), (0x237, 0x237), (0x2c7, 0x2c7),
    (0x2d8, 0x2d9), (0x2db, 0x2db), (0x2dd, 0x2dd), (0xe3f, 0xe3f), (0x1e02, 0x1e03),
    (0x1e20, 0x1e21), (0x1e9e, 0x1e9e), (0x1ef2, 0x1ef3), (0x200c, 0x200c), (0x2010, 0x2016),
    (0x2018, 0x201a), (0x201c, 0x201e), (0x2020, 0x2022), (0x2026, 0x2026), (0x2030, 0x2031),
    (0x2039, 0x203b), (0x203d, 0x203d), (0x2044, 0x2044), (0x2052, 0x2052), (0x20a1, 0x20a1),
    (0x20a4, 0x20a4), (0x20a6, 0x20a6), (0x20a9, 0x20a9), (0x20ab, 0x20ac), (0x20b1, 0x20b1),
    (0x2103, 0x2103), (0x2116, 0x2117), (0x211e, 0x211e), (0x2120, 0x2120), (0x2122, 0x2122),
    (0x2126, 0x2127), (0x212e, 0x212e), (0x2190, 0x2193), (0x2329, 0x232a), (0x25e6, 0x25e6),
    (0x25ef, 0x25ef), (0xfb00, 0xfb06),
];

/// Símbolos corrientes y su comando, siempre de LaTeX sin paquetes.
const SYMBOLS: &str = "\
− - × \\times ≤ \\leq ≥ \\geq ≠ \\neq ≈ \\approx ≡ \\equiv ≅ \\cong ∼ \\sim ∝ \\propto ∞ \\infty \
√ \\surd ∑ \\sum ∏ \\prod ∫ \\int ∂ \\partial ∇ \\nabla ∈ \\in ∉ \\notin ∋ \\ni ⊂ \\subset \
⊃ \\supset ⊆ \\subseteq ⊇ \\supseteq ∪ \\cup ∩ \\cap ∅ \\emptyset ∀ \\forall ∃ \\exists \
∧ \\wedge ∨ \\vee ⊕ \\oplus ⊗ \\otimes ⊥ \\perp ∠ \\angle ∙ \\bullet ⋅ \\cdot ⋯ \\cdots \
↔ \\leftrightarrow ⇒ \\Rightarrow ⇐ \\Leftarrow ⇔ \\Leftrightarrow ⇑ \\Uparrow ⇓ \\Downarrow \
↦ \\mapsto ⟶ \\longrightarrow ➔ \\rightarrow ➜ \\rightarrow ★ \\star ☆ \\star \
● \\bullet ○ \\circ ◆ \\diamond ◇ \\diamond △ \\triangle ▲ \\triangle ▶ \\triangleright ► \\triangleright \
♠ \\spadesuit ♥ \\heartsuit ♦ \\diamondsuit ♣ \\clubsuit ′ ' ″ '' ℝ \\mathbf{R} ℕ \\mathbf{N} ℤ \\mathbf{Z} \
α \\alpha β \\beta γ \\gamma δ \\delta ε \\varepsilon ζ \\zeta η \\eta θ \\theta ι \\iota κ \\kappa \
λ \\lambda μ \\mu ν \\nu ξ \\xi ο o π \\pi ρ \\rho σ \\sigma ς \\varsigma τ \\tau υ \\upsilon \
φ \\varphi χ \\chi ψ \\psi ω \\omega Α A Β B Γ \\Gamma Δ \\Delta Ε E Ζ Z Η H Θ \\Theta Ι I Κ K \
Λ \\Lambda Μ M Ν N Ξ \\Xi Ο O Π \\Pi Ρ P Σ \\Sigma Τ T Υ \\Upsilon Φ \\Phi Χ X Ψ \\Psi Ω \\Omega \
⁴ ^4 ⁵ ^5 ⁶ ^6 ⁷ ^7 ⁸ ^8 ⁹ ^9 ⁰ ^0 ⁻ ^- ⁺ ^+ ⁿ ^n ₀ _0 ₁ _1 ₂ _2 ₃ _3 ₄ _4 ₅ _5 ₆ _6 ₇ _7 ₈ _8 ₉ _9";

/// Cuadrados y marcas que LaTeX no tiene sin paquetes.
fn drawing(c: char) -> Option<&'static str> {
    Some(match c {
        '■' | '▪' | '◼' => r"\rule{0.9ex}{0.9ex}",
        '□' | '▫' | '☐' | '◻' => r"{\fboxsep0pt\fbox{\rule{0pt}{1.3ex}\rule{1.3ex}{0pt}}}",
        '✓' | '✔' | '☑' | '✅' => r"\ensuremath{\surd}",
        '✗' | '✘' | '❌' | '☒' => r"\ensuremath{\times}",
        '\u{2002}' => r"\enspace{}",
        '\u{2003}' => r"\quad{}",
        '\u{2009}' | '\u{202f}' => r"\,",
        // Variantes, direcciones y anchos nulos no se ven.
        '\u{200b}'
        | '\u{200d}'..='\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{2064}'
        | '\u{fe00}'..='\u{fe0f}'
        | '\u{1f3fb}'..='\u{1f3ff}'
        | '\u{feff}' => "",
        _ => return None,
    })
}

/// Línea del preámbulo que permite imprimir `c`, o `None` si no hace falta.
pub(crate) fn declaration(c: char) -> Option<String> {
    let code = u32::from(c);
    let known = KNOWN.iter().any(|(from, to)| (*from..=*to).contains(&code));
    if known || c.is_control() {
        return None;
    }
    let body = if let Some(drawing) = drawing(c) {
        drawing.to_string()
    } else {
        let mut words = SYMBOLS.split(' ');
        let mut symbol = None;
        while let (Some(found), Some(command)) = (words.next(), words.next()) {
            if found.chars().eq([c]) {
                symbol = Some(command);
                break;
            }
        }
        // Sin equivalente: un recuadro vacío, como hace Windows.
        symbol.map_or_else(
            || r"{\fboxsep1pt\fbox{\phantom{x}}}".to_string(),
            |command| format!(r"\ensuremath{{{command}}}"),
        )
    };
    Some(format!(
        r"\ifdefined\DeclareUnicodeCharacter\DeclareUnicodeCharacter{{{code:04X}}}{{{body}}}\fi % {c}"
    ))
}

/// El preámbulo ya se ocupa de `c`.
pub(crate) fn handled(preamble: &str, c: char) -> bool {
    let other_script = match c {
        '\u{370}'..='\u{3ff}' => ["LGR", "greek"],
        '\u{400}'..='\u{4ff}' => ["T2", "russian"],
        '\u{2e80}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}' => ["CJK", "ctex"],
        _ => ["fontspec", "fontspec"],
    };
    preamble.contains(c)
        || preamble.contains("fontspec")
        || other_script.iter().any(|name| preamble.contains(name))
        || preamble.contains(&format!("{{{:04X}}}", u32::from(c)))
}
