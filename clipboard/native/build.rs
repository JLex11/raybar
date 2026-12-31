use std::{env, process::Command};

fn main() {
    for input in [
        "bundle.ts",
        "highlight.ts",
        "search.ts",
        "../worker",
        "../bun.lock",
        "../src/lib/common/codeDetection.ts",
        "../src/lib/misc/searchParser.ts",
    ] {
        println!("cargo:rerun-if-changed={input}");
    }
    let status = Command::new("bun")
        .arg("bundle.ts")
        .arg(env::var_os("OUT_DIR").unwrap())
        .status()
        .expect("Bun is required for packaging the worker");
    assert!(status.success(), "Worker bundle failed");
}
