# my-herdr

- Don't disturb the user's herdr-app while testing: mods here are linked into it and reload live on every save. Work on a copy (`cp -r mods/chat <scratch>/`), test the copy headless, and copy it back only once it is done.
- Test a mod headless before showing it to the user: `./shot.sh <out.png> [props-json] [WxH] [ms] [mod-dir] [do-json]` runs it on p1 with no window (the `mods::shot` test in `~/projects/herdr-app/src/mods.rs`), with the user's own settings and themes. For the chat, `{"transcript": "<local .jsonl>"}` shows that transcript with no terminal behind it; cut a few hundred lines around what changed rather than a whole session. Try a narrow width too (500–600) for wrapping.
- Check behaviour, not only looks: `do-json` drives it like a person would, `[["drag",x1,y1,x2,y2], ["click",x,y], ["wheel",x,y,dy], ["keys","ctrl-c h i"], ["wait",ms]]` in window pixels (half the PNG's), and prints the clipboard after. Go through every interaction the change touches: select and copy, typing after it, clicks, wheel over it.
- The shot runs the herdr-app built on p1, so build there first after a herdr-app change: `cargo test --release --bin herdr-app --no-run`.
