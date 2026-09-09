import os
import unittest

import serve


class MidiPathTests(unittest.TestCase):
    def test_collapses_paths_into_midi_dir(self):
        root = os.path.realpath(serve.MIDI_DIR)
        escaped = serve.midi_rel("../secret.json")
        self.assertIsNotNone(escaped)
        self.assertEqual(os.path.dirname(escaped), root)
        self.assertEqual(os.path.basename(escaped), "secret.json")
        self.assertIsNone(serve.midi_rel("..json"))
        self.assertIsNone(serve.midi_rel(".json"))
        self.assertIsNone(serve.midi_rel(""))

    def test_accepts_simple_name(self):
        path = serve.midi_rel("sketch-01.json")
        self.assertIsNotNone(path)
        self.assertEqual(os.path.basename(path), "sketch-01.json")
        self.assertEqual(os.path.dirname(path), os.path.realpath(serve.MIDI_DIR))

    def test_slug(self):
        self.assertEqual(serve.slug_midi_name("My Tune"), "My-Tune.json")
        self.assertEqual(serve.slug_midi_name("sketch-01.json"), "sketch-01.json")
        self.assertEqual(serve.slug_midi_name(""), "")


if __name__ == "__main__":
    unittest.main()
