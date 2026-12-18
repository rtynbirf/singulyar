import json
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = ROOT / "data/genesis/apo-chemu/ep-001"


class ReaderDialogueParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_line = False
        self.in_who = False
        self.in_say = False
        self.current = {}
        self.rows = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        if tag == "div" and "line" in classes:
            self.in_line = True
            self.current = {"who": "", "line": ""}
        elif self.in_line and tag == "span" and "who" in classes:
            self.in_who = True
        elif self.in_line and tag == "span" and "say" in classes:
            self.in_say = True

    def handle_endtag(self, tag):
        if tag == "span":
            self.in_who = False
            self.in_say = False
        if tag == "div" and self.in_line:
            if self.current["who"] or self.current["line"]:
                self.rows.append(self.current)
            self.in_line = False

    def handle_data(self, data):
        if self.in_who:
            label = data.strip()
            self.current["who"] += ("ЗАКАДРОВЫЙ ГОЛОС" if label == "ГОЛОС" else label)
        elif self.in_say:
            self.current["line"] += data.strip()


class EpisodeParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scenes = json.loads((PACKAGE / "canonical/scenes.json").read_text(encoding="utf-8"))["scenes"]
        cls.story = json.loads((PACKAGE / "derivatives/site-story/ep-001-story.json").read_text(encoding="utf-8"))["episodes"][0]
        parser = ReaderDialogueParser()
        parser.feed((PACKAGE / "derivatives/reader/ep-001-reader.html").read_text(encoding="utf-8"))
        cls.reader_rows = parser.rows

    def canonical_rows(self):
        return [
            {"who": dialogue["who"], "line": dialogue["line"]}
            for scene in self.scenes for dialogue in scene["dialogue"]
        ]

    def story_rows(self):
        return [
            {"who": line["who"], "line": line["text"]}
            for scene in self.story["scenes"] for line in scene["lines"]
        ]

    def test_story_has_same_scene_ids_and_titles_as_canon(self):
        self.assertEqual([s["id"] for s in self.scenes], [s["id"] for s in self.story["scenes"]])
        self.assertEqual([s["title"] for s in self.scenes], [s["title"] for s in self.story["scenes"]])

    def test_story_dialogue_is_exact_canonical_dialogue(self):
        self.assertEqual(self.canonical_rows(), self.story_rows())

    def test_reader_dialogue_is_exact_canonical_dialogue(self):
        self.assertEqual(self.canonical_rows(), self.reader_rows)

    def test_reader_has_all_seven_scene_sections(self):
        html = (PACKAGE / "derivatives/reader/ep-001-reader.html").read_text(encoding="utf-8")
        self.assertEqual(7, len(re.findall(r'class="scene"', html)))
        self.assertEqual([s["title"] for s in self.scenes], re.findall(r'<h2>(.*?)</h2>', html))

    def test_reader_keeps_science_qualifiers(self):
        html = (PACKAGE / "derivatives/reader/ep-001-reader.html").read_text(encoding="utf-8")
        self.assertIn("обычно", html)
        self.assertIn("почти", html)
        self.assertIn("Модель, не увеличенное изображение молекул", html)
        self.assertIn("Планеты почти круглые по другой причине", html)


if __name__ == "__main__":
    unittest.main()
