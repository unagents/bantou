//! Stub of `bantou-pty-wrapper`, which 0.1.102 removed. The update path of 0.1.101 and earlier requires this file in
//! `bantou-center.app/Contents/MacOS/`, so it stays in the bundle. Nothing from 0.1.102 on starts it.

use std::io::Write;
use std::process::ExitCode;

/// The one line written to stderr when somebody starts the stub.
pub const MESSAGE: &str = "bantou-pty-wrapper: not used since 0.1.102 (this is a stub kept for updaters of 0.1.101 and earlier)";

fn main() -> ExitCode {
    let _ = writeln!(std::io::stderr(), "{MESSAGE}");
    ExitCode::from(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_is_one_line_and_names_the_version() {
        assert!(!MESSAGE.contains('\n'));
        assert!(MESSAGE.contains("0.1.102"));
    }
}
