// tauri-plugin-updater 2.10.1 の updater.rs（verify_signature）と同じ呼び方で .sig を検証する。
// 使い方: verifier <公開鍵file> <対象file> <対象file.sig>
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};

fn unwrap_base64(text: &str) -> String {
    String::from_utf8(STANDARD.decode(text).expect("base64")).expect("utf8")
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let read = |i: usize| std::fs::read_to_string(&args[i]).expect("read");
    let key = PublicKey::decode(&unwrap_base64(read(1).trim())).expect("public key");
    let signature = Signature::decode(&unwrap_base64(&read(3))).expect("signature");
    let data = std::fs::read(&args[2]).expect("read");
    match key.verify(&data, &signature, true) {
        Ok(()) => println!("OK"),
        Err(e) => {
            println!("NG {e}");
            std::process::exit(1);
        }
    }
}
