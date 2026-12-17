# User requests (verbatim)

Append-only. Earlier quotes come from trying third-party chat mods (Zoo `claude-chat`, ChmaraX `herdr-chat`, harns `agent-chat`).

1. "I want to switch between chat and terminal. Also chat should have focused input same as terminal, and chat's fonts is too small now" (Zoo)
2. "Ok, you broke it, messages in chat mode just disappear." (Zoo)
3. "This is not what I expected, I wanted to see normal claude code sessions with normal font, markdown, images inline and stuff." (herdr-chat)
4. "But it said it cannot do mermaid without installing chromium, so it's not built in. Also it has the same issue, it looses focus when I switch to other tab and back." (herdr-chat)
5. "I am aiming at working in this "fake chat" mode mostly, having terminal as backup"
6. "Ctrl-Shift-Space is ok"
7. "chat and terminal show different things, looks like this mod is also broken" (agent-chat)
8. "I was switching it myself, hotjey doesn't work" (agent-chat)
9. "Ok, looks like all this mods are broken. Let's uninstall them, and just keep somewhere around for reference. Create a dir ~/projects/my-herdr do git init and let's start our stuff in there. Write a mod that will show chat/terminal. Do not use reference unless I say, do a minimal thing parsing jsonls, should switch with Ctrl-Shift-Space, retain focus, chat should render links, mermain, images, refs to files should be clickable. And we'll go from there. Any my requirements should be written down in /forge-plan style"
10. "also should watch that jsonl files not poll every 2 seconds."
11. "Yeas I see chat suddenly in all my panes/tabs"
12. "DO not switch all the stuff yourself! Create a test tab for yourself and do experiments there"
13. "New tabs also should be terminal not chat"
14. "In a test tab! not a separate herdr-app instance jumping on me!" / "and do tat in background"
15. "No, no artificial panes, that will mess up herdr. This is same pane for everyone, just different way to look at it. All the split pane and other switching should work. E.g. one of those mods didn't split chat view on Alt-Right, at least that was invisible, then I switch to terminal and suddenly see lots of panes 1px width"
16. "Also should have a state chat/terminal at top right like those broken ones"
17. "I want this to be effectively a pane. I.e. if I have split into 3 panes, then some can be terminal and some chat and everything works happily." / "No, chat is way to see a pane"
18. "I don't want pane to be replaced. I want it to be seen differently in client. This is basically a UI change, the server might not even know about it. Although it's useful for those states to be saved"
19. "I want text in input field to be preserved upon mode switch, and text cursor position too" / "But overall go implement it. Can use p1 if it will be long to compile here"
