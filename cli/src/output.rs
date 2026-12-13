//! Output: raw API JSON with `--json` (what agents should use), short aligned
//! tables otherwise. Ids are printed in the exact form the next command takes.

use serde_json::Value;

use crate::ctx::Ctx;

/// Print `value` as JSON, or the human rendering of it.
pub fn emit(ctx: &Ctx, value: &Value, human: impl FnOnce(&Value) -> String) {
    if ctx.json {
        println!(
            "{}",
            serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
        );
    } else {
        let text = human(value);
        let text = text.trim_end();
        if !text.is_empty() {
            println!("{text}");
        }
    }
}

/// A string field, or `""`.
pub fn s<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

pub fn num(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

pub fn int(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(Value::as_i64)
}

pub fn flag(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

pub fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

/// Decimal units, like the sizes indexers advertise.
pub fn bytes(n: f64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = n.max(0.0);
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{value:.0} B")
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

pub fn opt_bytes(value: &Value, key: &str) -> String {
    num(value, key).map(bytes).unwrap_or_else(|| "-".into())
}

pub fn title_year(value: &Value, title_key: &str) -> String {
    match int(value, "year") {
        Some(year) => format!("{} ({year})", s(value, title_key)),
        None => s(value, title_key).to_string(),
    }
}

/// Left-aligned columns separated by two spaces; the last column is not padded.
pub fn table(headers: &[&str], rows: &[Vec<String>]) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let columns = headers.len();
    let mut widths: Vec<usize> = headers.iter().map(|h| h.chars().count()).collect();
    for row in rows {
        for (i, cell) in row.iter().enumerate().take(columns) {
            widths[i] = widths[i].max(cell.chars().count());
        }
    }
    let mut out = String::new();
    let mut line = |cells: &mut dyn Iterator<Item = &str>| {
        let mut text = String::new();
        for (i, cell) in cells.enumerate() {
            if i + 1 == columns {
                text.push_str(cell);
            } else {
                text.push_str(cell);
                text.push_str(&" ".repeat(widths[i] - cell.chars().count() + 2));
            }
        }
        out.push_str(text.trim_end());
        out.push('\n');
    };
    line(&mut headers.iter().copied());
    for row in rows {
        line(&mut row.iter().map(String::as_str));
    }
    out
}

/// Parse `40GB`, `1.5TB`, `500 MB` or a plain byte count.
pub fn parse_size(input: &str) -> Option<u64> {
    let text = input.trim().to_ascii_uppercase().replace(' ', "");
    let split = text
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(text.len());
    let (number, unit) = text.split_at(split);
    let number: f64 = number.parse().ok()?;
    let multiplier = match unit {
        "" | "B" => 1.0,
        "K" | "KB" => 1e3,
        "M" | "MB" => 1e6,
        "G" | "GB" => 1e9,
        "T" | "TB" => 1e12,
        "KIB" => 1024.0,
        "MIB" => 1024.0 * 1024.0,
        "GIB" => 1024.0 * 1024.0 * 1024.0,
        "TIB" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    let bytes = number * multiplier;
    (bytes >= 1.0 && bytes.is_finite()).then_some(bytes.round() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_bytes() {
        assert_eq!(bytes(512.0), "512 B");
        assert_eq!(bytes(4_700_000_000.0), "4.7 GB");
        assert_eq!(bytes(1_500_000_000_000.0), "1.5 TB");
    }

    #[test]
    fn parses_sizes() {
        assert_eq!(parse_size("40GB"), Some(40_000_000_000));
        assert_eq!(parse_size("1.5 tb"), Some(1_500_000_000_000));
        assert_eq!(parse_size("1GiB"), Some(1_073_741_824));
        assert_eq!(parse_size("123"), Some(123));
        assert_eq!(parse_size("lots"), None);
        assert_eq!(parse_size("0"), None);
    }

    #[test]
    fn aligns_tables() {
        let out = table(
            &["ID", "TITLE"],
            &[
                vec!["1".into(), "Alien".into()],
                vec!["123".into(), "Heat".into()],
            ],
        );
        assert_eq!(out, "ID   TITLE\n1    Alien\n123  Heat\n");
    }
}
