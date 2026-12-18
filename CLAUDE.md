# my-herdr

- Look at a mod headless before showing it to the user: `./shot.sh <out.png> [props-json] [WxH] [ms] [mod]` draws it on p1 with no window (the `mods::shot` test in `~/projects/herdr-app/src/mods.rs`), with the user's own settings and themes. For the chat, `{"transcript": "<local .jsonl>"}` shows that transcript with no terminal behind it; cut a few hundred lines around what changed rather than a whole session. Try a narrow width too (500–600) for wrapping.
- The shot runs the herdr-app built on p1, so build there first after a herdr-app change: `cargo test --release --bin herdr-app --no-run`.
