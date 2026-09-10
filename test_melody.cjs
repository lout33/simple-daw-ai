const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const C = require("./studio-core.js");

function fixture(bpm = 90, duration = 5) {
  const p = C.blank(); p.bpm = bpm;
  const t = C.track("audio", 1);
  t.clips.push({ id: C.uid(), name: "Synthetic voice", assetId: "test-audio", start: 12.25,
    trimStart: 2, trimEnd: 2 + duration });
  p.tracks.push(t);
  return p;
}
const event = (start = .3, duration = 1.2, pitch = 60) =>
  ({ startTimeSeconds: start, durationSeconds: duration, pitchMidi: pitch, amplitude: .7 });

test("Extraction keeps original audio and places unquantized notes relative to the trimmed region", () => {
  const p = fixture(), before = C.copy(p), id = p.tracks[0].clips[0].id;
  const next = C.appendMelody(p, id, [event()]);
  assert.deepEqual(p, before); assert.deepEqual(next.tracks[0], p.tracks[0]);
  assert.equal(next.bpm, 90);
  const clip = next.tracks[1].clips[0], note = clip.notes[0];
  assert.equal(clip.start, 12.25);
  assert.ok(Math.abs(note.beat * 60 / next.bpm - .3) < 1e-10);
  assert.ok(Math.abs(note.duration * 60 / next.bpm - 1.2) < 1e-10);
  assert.equal(next.tracks[1].melodyExtraction.trimStart, 2);
  assert.deepEqual(C.validate(JSON.parse(JSON.stringify(next))), next);
});
test("Extraction clamps note boundaries without extending beyond source audio", () => {
  const p = fixture(), id = p.tracks[0].clips[0].id;
  const next = C.appendMelody(p, id, [event(-.1, .5), event(4.5, 2), event(8, 1)]);
  const notes = next.tracks[1].clips[0].notes;
  assert.equal(notes.length, 2);
  assert.equal(notes[0].beat, 0);
  assert.ok(Math.abs(notes[0].duration - .6) < 1e-10);
  assert.equal(notes[1].beat + notes[1].duration, 7.5);
});
test("Long sustained notes cross region boundaries without retriggering", () => {
  const p = fixture(240, 60), id = p.tracks[0].clips[0].id;
  const next = C.appendMelody(p, id, [event(0, 60)]);
  const clips = next.tracks[1].clips;
  assert.equal(clips.length, 1);
  assert.equal(clips.reduce((sum, c) => sum + c.notes[0].duration, 0), 240);
  assert.equal(clips.at(-1).start + clips.at(-1).length, 252.25);
  assert.equal(new Set(clips.flatMap(c => c.notes.map(n => n.id))).size, 1);
  const crossing = C.appendMelody(p, id, [event(15, 3), event(17, 1, 64)]).tracks[1].clips;
  assert.equal(crossing.length, 2);
  assert.equal(crossing[0].notes[0].duration, 12);
  assert.equal(crossing[0].length, 72);
  assert.equal(crossing[1].notes.length, 1);
  assert.equal(crossing[1].notes[0].pitch, 64);
});
test("Invalid, empty, missing-source, overlong, and full-session results fail atomically", () => {
  const p = fixture(), before = C.copy(p), id = p.tracks[0].clips[0].id;
  for (const bad of [[], [event(8)], [{ ...event(), pitchMidi: NaN }], [{ ...event(), durationSeconds: -1 }], null])
    assert.throws(() => C.appendMelody(p, id, bad));
  assert.throws(() => C.appendMelody(p, "missing", [event()]), /audio region/);
  assert.deepEqual(p, before);
  const long = fixture(120, 61);
  assert.throws(() => C.appendMelody(long, long.tracks[0].clips[0].id, [event()]), /60 seconds/);
  while (p.tracks.length < 32) p.tracks.push(C.track("piano", p.tracks.length + 1));
  assert.throws(() => C.appendMelody(p, id, [event()]), /32 tracks/);
});
test("Capture worklet gates PCM on the shared clock, mixes mono, and stops precisely", () => {
  let Processor;
  const messages = [];
  const sandbox = {
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: m => messages.push(m) }; } },
    registerProcessor: (name, cls) => { Processor = cls; }, currentFrame: 0, Float32Array,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("./capture-worklet.js"), "utf8"), sandbox);
  const p = new Processor();
  p.port.onmessage({ data: { type: "start", startFrame: 64, endFrame: 200 } });
  assert.equal(p.process([[new Float32Array(128).fill(.2), new Float32Array(128).fill(.6)]]), true);
  sandbox.currentFrame = 128;
  assert.equal(p.process([[new Float32Array(128).fill(.2), new Float32Array(128).fill(.6)]]), false);
  const pcm = messages.find(m => m.type === "chunk").samples;
  assert.equal(pcm.length, 136);
  assert.ok(pcm.every(v => Math.abs(v - .4) < 1e-6));
  assert.equal(messages.at(-1).type, "done");
});
test("Capture stop during count-in returns no samples rather than a misplaced take", () => {
  let Processor;
  const messages = [];
  const sandbox = {
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: m => messages.push(m) }; } },
    registerProcessor: (_, cls) => { Processor = cls; }, currentFrame: 0, Float32Array,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("./capture-worklet.js"), "utf8"), sandbox);
  const p = new Processor();
  p.port.onmessage({ data: { type: "start", startFrame: 1000, endFrame: 2000 } });
  p.port.onmessage({ data: { type: "stop" } });
  assert.equal(p.process([[new Float32Array(128)]]), false);
  assert.equal(messages.length, 1); assert.equal(messages[0].type, "done");
});
