//! Conservative projection. Offsets always refer to the unmodified UTF-8 buffer.
use std::ops::Range;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Block {
    pub source: Range<usize>,
    pub content: Range<usize>,
    pub command: &'static str,
    pub number: String,
}

const COMMANDS: &[&str] = &[
    "section",
    "subsection",
    "textbf",
    "textit",
    "underline",
    "emph",
    "title",
    "author",
    "item",
    "chapter",
    "subsubsection",
];
pub(super) const RAW: &str = "raw";

const SPECIAL: &str = "$%#&_{}";

pub(super) fn encode(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str(r"\textbackslash{}"),
            '^' => out.push_str(r"\textasciicircum{}"),
            '~' => out.push_str(r"\textasciitilde{}"),
            c => {
                if SPECIAL.contains(c) {
                    out.push('\\')
                }
                out.push(c)
            }
        }
    }
    out
}

pub(super) fn decode(mut s: &str) -> Option<String> {
    let mut out = String::new();
    while let Some(c) = s.chars().next() {
        s = &s[c.len_utf8()..];
        if c == '\\' {
            if let Some(t) = s.strip_prefix("textbackslash{}") {
                s = t;
                out.push('\\')
            } else if let Some(t) = s.strip_prefix("textasciicircum{}") {
                s = t;
                out.push('^')
            } else if let Some(t) = s.strip_prefix("textasciitilde{}") {
                s = t;
                out.push('~')
            } else {
                let escaped = s.chars().next()?;
                if !SPECIAL.contains(escaped) {
                    return None;
                }
                out.push(escaped);
                s = &s[1..];
            }
        } else if SPECIAL.contains(c) || matches!(c, '^' | '~') {
            return None;
        } else {
            out.push(c)
        }
    }
    Some(out)
}

fn plain(s: &str) -> bool {
    decode(s).is_some()
}

// A mixed paragraph is editable only if every run has an unambiguous source range.
fn inline(line: &str, offset: usize) -> Option<Vec<Block>> {
    let mut runs = Vec::new();
    let mut tail = line;
    while !tail.is_empty() {
        let start = offset + line.len() - tail.len();
        let (command, inner, len) = if let Some(rest) = tail.strip_prefix('\\') {
            let (cmd, arg) = rest.split_once('{')?;
            let command = ["textit", "textbf", "emph", "underline"]
                .into_iter()
                .find(|c| *c == cmd)?;
            let (value, _) = arg.split_once('}')?;
            if !plain(value) {
                return None;
            }
            let pos = start + cmd.len() + 2;
            (command, pos..pos + value.len(), cmd.len() + value.len() + 3)
        } else {
            let len = tail.find('\\').unwrap_or(tail.len());
            if !plain(&tail[..len]) {
                return None;
            }
            ("", start..start + len, len)
        };
        runs.push(Block {
            source: start..start + len,
            content: inner,
            command,
            number: String::new(),
        });
        tail = &tail[len..];
    }
    Some(runs)
}

pub(super) fn project(text: &str) -> Option<Vec<Block>> {
    let mut blocks = Vec::new();
    let mut body = false;
    let mut environments = Vec::new();
    let mut item_numbers = Vec::new();
    let mut display = false;
    let mut conditions = 0usize;
    let mut depth = 0i32;
    let (mut section, mut sub) = (0, 0);
    let mut start = 0;
    for line in text.split_inclusive('\n') {
        let offset = start;
        start += line.len();
        let line = line.trim_end_matches(['\r', '\n']);
        let trimmed = line.trim();
        if !body {
            body = trimmed == r"\begin{document}";
            continue;
        }
        if trimmed == r"\end{document}" && environments.is_empty() && depth == 0 {
            if blocks.is_empty() {
                blocks.push(Block {
                    source: offset..offset,
                    content: offset..offset,
                    command: "",
                    number: String::new(),
                });
            }
            return Some(blocks);
        }
        let source = offset..offset + line.len();
        let mut block = Block {
            source: source.clone(),
            content: source,
            command: RAW,
            number: String::new(),
        };
        let allowed = depth == 0
            && !display
            && conditions == 0
            && environments
                .iter()
                .all(|e| matches!(*e, "itemize" | "enumerate"));
        if allowed && plain(line) && environments.is_empty() {
            block.command = "";
        } else if allowed {
            for &cmd in COMMANDS {
                let Some(rest) = trimmed.strip_prefix('\\').and_then(|x| x.strip_prefix(cmd))
                else {
                    continue;
                };
                let value = if cmd == "item" && !environments.is_empty() {
                    rest.strip_prefix(' ')
                } else if cmd != "item" && environments.is_empty() {
                    rest.strip_prefix('{').and_then(|x| x.strip_suffix('}'))
                } else {
                    None
                };
                if let Some(value) = value.filter(|s| plain(s)) {
                    let pos = offset + line.len() - line.trim_start().len();
                    block.source = pos..pos + trimmed.len();
                    let inner = pos + cmd.len() + 2;
                    block.content = inner..inner + value.len();
                    block.command = cmd;
                    block.number = match cmd {
                        "section" => {
                            section += 1;
                            sub = 0;
                            format!("{section}.")
                        }
                        "subsection" => {
                            sub += 1;
                            format!("{section}.{sub}")
                        }
                        "item" if environments.last() == Some(&"enumerate") => {
                            let n = item_numbers.last_mut()?;
                            *n += 1;
                            format!("{n}.")
                        }
                        "item" => "•".into(),
                        _ => String::new(),
                    };
                    break;
                }
            }
        }
        if trimmed.starts_with(r"\if") {
            conditions += 1
        }
        if trimmed.starts_with(r"\fi") && !trimmed.starts_with(r"\figur") {
            conditions = conditions.saturating_sub(1)
        }
        if trimmed == "$$" {
            display = !display
        }
        if trimmed == r"\[" {
            display = true
        }
        if trimmed == r"\]" {
            display = false
        }
        // Never interpret the interior of an unknown environment or a multiline argument.
        if let Some(name) = trimmed
            .strip_prefix(r"\begin{")
            .and_then(|s| s.split_once('}'))
            .map(|x| x.0)
        {
            environments.push(name);
            item_numbers.push(0usize);
        } else if let Some(name) = trimmed
            .strip_prefix(r"\end{")
            .and_then(|s| s.strip_suffix('}'))
        {
            item_numbers.pop();
            if environments.pop() != Some(name) {
                return None;
            }
        }
        let mut escape = false;
        for c in line.chars() {
            if escape {
                escape = false;
                continue;
            }
            match c {
                '\\' => escape = true,
                '%' => break,
                '{' => depth += 1,
                '}' => depth -= 1,
                _ => (),
            }
            if depth < 0 {
                return None;
            }
        }
        if allowed
            && environments.is_empty()
            && block.command == RAW
            && let Some(runs) = inline(line, offset)
        {
            blocks.extend(runs)
        } else {
            blocks.push(block);
        }
    }
    None
}

pub(super) fn format_block(
    text: &str,
    b: &Block,
    selection: Range<usize>,
    cmd: &str,
) -> Option<(Range<usize>, String)> {
    if b.command == RAW {
        return None;
    }
    let inner = text.get(b.content.clone())?;
    if matches!(cmd, "textbf" | "textit" | "underline")
        && !selection.is_empty()
        && selection.len() != inner.len()
    {
        let value = inner.get(selection.clone())?;
        return Some((
            b.content.start + selection.start..b.content.start + selection.end,
            format!("\\{cmd}{{{value}}}"),
        ));
    }
    if b.command == "item" {
        return None;
    }
    let replacement = match cmd {
        "" => inner.to_owned(),
        "enumerate" | "itemize" => format!("\\begin{{{cmd}}}\n\\item {inner}\n\\end{{{cmd}}}"),
        _ => format!("\\{cmd}{{{inner}}}"),
    };
    Some((b.source.clone(), replacement))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn literal_characters_and_protected_regions() {
        let value = r"50% de A&B: $100 #1 _{} \ ^ ~";
        assert_eq!(decode(&encode(value)).as_deref(), Some(value));
        let text = "\\begin{document}\n\\[\nE=mc\n\\]\n\\iffalse\noculto\n\\fi\n\\begin{enumerate}\n\\item uno\n\\item dos\n\\end{enumerate}\n\\end{document}";
        let blocks = project(text).unwrap();
        assert!(blocks[..7].iter().all(|b| b.command == RAW));
        assert_eq!(blocks[8].number, "2.");
    }
    #[test]
    fn preserves_opaque_bytes() {
        let input = "﻿% cabecera\r\n\\begin{document}\r\n  \\section{Árbol}  \r\n\\custom{\r\nintacto\r\n}\r\n\\begin{tikzpicture}\r\nopaque\r\n\\end{tikzpicture}\r\n\\end{document}\r\n";
        let blocks = project(input).unwrap();
        assert!(blocks[1..].iter().all(|b| b.command == RAW));
        let (range, replacement) = format_block(input, &blocks[0], 0..0, "subsection").unwrap();
        let mut result = input.to_owned();
        result.replace_range(range, &replacement);
        assert_eq!(result, input.replace("\\section", "\\subsection"));
    }
    #[test]
    fn only_selected_bytes() {
        let input = "\\begin{document}\n¡Hola mundo!\n\\end{document}";
        let blocks = project(input).unwrap();
        let (r, s) = format_block(input, &blocks[0], 2..6, "textbf").unwrap();
        assert_eq!(&input[r], "Hola");
        assert_eq!(s, r"\textbf{Hola}");
        let styled = input.replace("Hola", &s);
        let runs = project(&styled).unwrap();
        assert_eq!(runs.len(), 3);
        assert_eq!(runs[1].command, "textbf");
        assert_eq!(&styled[runs[1].content.clone()], "Hola");
        assert_eq!(&styled[runs[2].content.clone()], " mundo!");
        assert!(project(&input[..30]).is_none());
    }
}
