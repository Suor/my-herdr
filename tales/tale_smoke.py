from records import *


def test_opens_at_the_bottom(chat):
    c = chat(session(*[user(f"question {i}") + say(f"answer {i}\n\n" + "more text " * 40) for i in range(12)]))
    p = c.probe()
    assert p["rows"] == 24
    assert p["stick"] is True
    assert p["scroll"]["y"] + p["scroll"]["h"] >= p["scroll"]["c"] - 1
    assert p["inputFocused"] is True
