"""The image viewer: ../FEATURES.md 42."""
import shutil

import pytest
from PIL import Image

from conftest import VIEWER, ink

COPY, SAVE, PATH = 20, 51, 82  # the menu's items, down from where it opened

PINK = (255, 0, 255)


def pink(c):
    """The pink image's box in the screen's own pixels."""
    img = c.shot()
    px = img.load()
    on = [(x, y) for y in range(img.height) for x in range(img.width) if px[x, y] == PINK]
    return min(x for x, _ in on), min(y for _, y in on), max(x for x, _ in on) + 1, max(y for _, y in on) + 1


def size(c):
    x0, y0, x1, y1 = pink(c)
    return x1 - x0, y1 - y0


def scale_width(c):
    """How wide the text in the top right corner is."""
    lines = ink(c.shot(), (400, 4, 699, 40), min_dark=25)
    return sum(x1 - x0 for x0, _, x1, _ in lines)


def test_a_small_image_opens_at_its_own_size(viewer):
    c = viewer(Image.new("RGB", (300, 200), PINK))
    assert (size(c), scale_width(c)) == ((300, 200), 0)


def test_a_big_image_opens_fit_and_tells_its_scale(viewer):
    c = viewer(Image.new("RGB", (4000, 2000), PINK))
    w, h = size(c)
    assert (w < 1400, h < 1000, abs(w - 2 * h) <= 2, scale_width(c) > 10) == (True, True, True, True)


@pytest.mark.parametrize("image", [(300, 200), (4000, 2000)], ids=["small", "big"])
def test_an_image_opens_where_it_stays(viewer, tmp_path, image):
    # Each frame tells where it puts the image: the first is gone before a shot.
    told = shutil.copytree(VIEWER, tmp_path / "told", symlinks=True)
    drawn = '    return v_flex().id("chat-image")'
    before, after = (told / "main.js").read_text().split(drawn)
    (told / "main.js").write_text(before.replace("props, closeOverlay,", "props, run, closeOverlay,") + 'run("drawn", { at: [left, top, w, h].map(Math.round) });\n' + drawn + after)
    c = viewer(Image.new("RGB", image, PINK), size=(1300, 900), mod=told)
    places = [args["at"] for name, args in c.ran if name == "drawn"]
    assert (len(places) > 0, places) == (True, places[-1:] * len(places))


def test_1_is_100_percent_and_0_is_as_opened(viewer):
    c = viewer(Image.new("RGB", (300, 200), PINK))
    c.keys("+")
    # Its edges fall between pixels at 125%.
    w, h = size(c)
    grown = abs(w - 375) <= 1, abs(h - 250) <= 1, scale_width(c) > 10
    c.keys("1")
    one = size(c), scale_width(c)
    c.keys("- 0")
    assert (grown, one, size(c)) == ((True, True, True), ((300, 200), 0), (300, 200))


def test_1_shows_a_big_image_at_100_percent(viewer):
    # Its left half pink: at 100% the middle of the window is still the middle of the image.
    img = Image.new("RGB", (4000, 2000), (0, 0, 255))
    img.paste(PINK, (0, 0, 2000, 2000))
    c = viewer(img)
    c.keys("1")
    assert (pink(c), scale_width(c)) == ((0, 0, 700, 1000), 0)


def test_right_click_copies_the_image(viewer):
    c = viewer(Image.new("RGB", (300, 200), PINK))
    c.rightclick(200, 100)
    c.click(230, 100 + COPY)
    c.wait(500)
    got = Image.open(c.copied)
    assert (open(f"{c.copied}.args").read(), got.size, got.getpixel((5, 5))) == ("--type image/png\n", (300, 200), PINK)


def test_right_click_saves_the_image(viewer):
    c = viewer(Image.new("RGB", (300, 200), PINK), Image.new("RGB", (100, 50), PINK))
    c.keys("right")
    c.rightclick(200, 100)
    c.click(230, 100 + SAVE)
    c.wait(500)
    assert [(f.name, Image.open(f).size) for f in c.saves.iterdir()] == [("1.png", (100, 50))]


def test_right_click_copies_the_path(viewer):
    c = viewer(Image.new("RGB", (300, 200), PINK))
    c.rightclick(200, 100)
    c.click(230, 100 + PATH)
    assert c.clipboard == str(c.home / "cache/chat/0.png")


def test_the_menu_stays_inside_the_window_and_a_click_beside_only_closes_it(viewer):
    c = viewer(Image.new("RGB", (300, 200), PINK))
    c.rightclick(695, 495)
    c.click(600, 480)  # its last item, had it not been moved in: Copy path
    copied = c.clipboard
    c.rightclick(200, 100)
    before = c.shot().crop((400, 200, 780, 400)).tobytes()
    c.click(600, 400)
    assert (copied, before == c.shot().crop((400, 200, 780, 400)).tobytes(), size(c)) == (str(c.home / "cache/chat/0.png"), False, (300, 200))


def test_ctrl_c_and_ctrl_s_copy_and_save(viewer):
    c = viewer(Image.new("RGB", (300, 200), PINK))
    c.keys("ctrl-c ctrl-s")
    c.wait(500)
    assert (Image.open(c.copied).size, [f.name for f in c.saves.iterdir()]) == ((300, 200), ["0.png"])
