//! The times of the update: unix seconds inside, ISO 8601 (UTC) in the files and on the socket, local time on the screen.

use std::time::{SystemTime, UNIX_EPOCH};

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn fields(secs: i64, local: bool) -> libc::tm {
    let t = secs as libc::time_t;
    // SAFETY: `tm` is plain data; both calls only write into the `tm` given to them.
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        if local {
            libc::localtime_r(&t, &mut tm);
        } else {
            libc::gmtime_r(&t, &mut tm);
        }
        tm
    }
}

/// `2026-12-08T03:04:05Z`.
pub fn iso8601(secs: i64) -> String {
    let t = fields(secs, false);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", t.tm_year + 1900, t.tm_mon + 1, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec)
}

/// Reads `YYYY-MM-DDTHH:MM:SS[.fff]Z`. `None` for any other form.
pub fn parse_iso8601(text: &str) -> Option<i64> {
    let body = text.strip_suffix('Z')?;
    let body = match body.split_once('.') {
        Some((head, frac)) if !frac.is_empty() && frac.bytes().all(|b| b.is_ascii_digit()) => head,
        Some(_) => return None,
        None => body,
    };
    let b = body.as_bytes();
    if b.len() != 19 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i32> {
        b[from..to].iter().try_fold(0, |n, c| c.is_ascii_digit().then(|| n * 10 + i32::from(c - b'0')))
    };
    // SAFETY: `tm` is plain data; `timegm` only reads (and normalizes) it.
    let secs = unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        tm.tm_year = num(0, 4)? - 1900;
        tm.tm_mon = num(5, 7)? - 1;
        tm.tm_mday = num(8, 10)?;
        tm.tm_hour = num(11, 13)?;
        tm.tm_min = num(14, 16)?;
        tm.tm_sec = num(17, 19)?;
        libc::timegm(&mut tm) as i64
    };
    // A date that does not exist (month 13) was normalized to another one: not read.
    (iso8601(secs).as_bytes()[..19] == *b).then_some(secs)
}

/// `12/8 12:30`, in the local time of this Mac.
pub fn local_label(secs: i64) -> String {
    let t = fields(secs, true);
    format!("{}/{} {:02}:{:02}", t.tm_mon + 1, t.tm_mday, t.tm_hour, t.tm_min)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso8601_goes_both_ways() {
        assert_eq!(iso8601(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso8601(1_796_699_045), "2026-12-08T03:04:05Z");
        assert_eq!(parse_iso8601("2026-12-08T03:04:05Z"), Some(1_796_699_045));
        assert_eq!(parse_iso8601("2026-12-08T03:04:05.123Z"), Some(1_796_699_045));
        for bad in ["", "Z", "2026-12-08", "2026-12-08T03:04:05", "2026-13-08T03:04:05Z", "2026-12-08T03:04:05.Z", "2026-12-08 03:04:05Z", "あ026-12-08T03:04:0Z"] {
            assert_eq!(parse_iso8601(bad), None, "{bad}");
        }
    }
}
