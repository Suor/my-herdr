import os

import pytest
from records import *

RICH = session(
    user("Fix the parser\nplease, keep the API"),
    think("The parser drops the last token."),
    say("Found it in `src/parse.py:42`: the loop stops **one token early**."),
    tools("Read", "Grep", "Grep"),
    bash("cat src/parse.py", "def parse(s):\n    return s.split()\n"),
    edit("/home/someone/proj/src/parse.py", [" def parse(s):", "-    return s.split()[:-1]", "+    return s.split()", " "], old_start=41),
    write("/home/someone/proj/src/new.py", "\n".join(f"line {i}" for i in range(1, 15))),
    say("Done."),
    done(),
)


@pytest.mark.skipif(not os.environ.get("TALES_OUT"), reason="a picture to look at: TALES_OUT=<png>")
def test_look(chat):
    c = chat(RICH, size=(700, 1100))
    c.shot().save(os.environ["TALES_OUT"])
