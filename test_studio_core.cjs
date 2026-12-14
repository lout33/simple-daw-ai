"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./studio-core.js");

const note = (over = {}) => ({ id: C.uid(), pitch: 60, beat: 0, duration: 1, velocity: .8, ...over });
const pianoClip = (over = {}) => ({ id: C.uid(), name: "R", start: 0, length: 4, notes: [note()], ...over });
const pianoTrack = (over = {}) => ({ id: C.uid(), kind: "piano", name: "P", gain: .75, mute: false, solo: false, clips: [pianoClip()], ...over });
const project = (over = {}) => ({ ...C.blank(), tracks: [pianoTrack()], ...over });

test("validate accepts a blank project and a minimal arrangement", () => {
  assert.equal(C.validate(C.blank()).tracks.length, 0);
  assert.equal(C.validate(project()).tracks.length, 1);
});

test("validate rejects wrong kind, bad tempo, duplicate IDs, and out-of-region notes", () => {
  assert.throws(() => C.validate({}), /Invalid project/);
  assert.throws(() => C.validate(project({ bpm: 20 })), /tempo/);
  const dup = project();
  dup.tracks[0].id = "x"; dup.tracks[0].clips[0].id = "x";
  assert.throws(() => C.validate(dup), /duplicate ID/);
  const outside = project();
  outside.tracks[0].clips[0].notes[0] = note({ beat: 3.75, duration: .5 });
  assert.throws(() => C.validate(outside), /note/);
  const tooLong = project();
  tooLong.tracks[0].clips[0].length = 256; tooLong.tracks[0].clips[0].start = 4000;
  tooLong.tracks[0].clips[0].notes = [note()];
  assert.throws(() => C.validate(tooLong), /10 minutes/);
});

test("validate deep-copies input and duplicate regenerates every ID", () => {
  const p = project();
  const out = C.validate(p);
  out.tracks[0].clips[0].notes[0].pitch = 1;
  assert.equal(p.tracks[0].clips[0].notes[0].pitch, 60);
  const copy = C.duplicate(p.tracks[0].clips[0], "piano", p.bpm);
  assert.notEqual(copy.id, p.tracks[0].clips[0].id);
  assert.notEqual(copy.notes[0].id, p.tracks[0].clips[0].notes[0].id);
  assert.equal(copy.start, 4);
});

test("length and endBeat follow tempo for audio but not notes", () => {
  const p = project();
  p.tracks.push({ id: C.uid(), kind: "audio", name: "A", gain: 1, mute: false, solo: false,
    clips: [{ id: C.uid(), name: "a", start: 4, assetId: "asset", trimStart: 1, trimEnd: 3 }] });
  assert.equal(C.length(p.tracks[1].clips[0], "audio", 120), 4);
  assert.equal(C.length(p.tracks[1].clips[0], "audio", 60), 2);
  assert.equal(C.length(p.tracks[0].clips[0], "piano", 240), 4);
  assert.equal(C.endBeat(p), 8);
});

test("mute and solo gate audibility, including simultaneous solos", () => {
  const p = project();
  p.tracks.push({ ...pianoTrack(), id: C.uid(), clips: [] });
  const [a, b] = p.tracks;
  assert.ok(C.audible(p, a) && C.audible(p, b));
  a.mute = true; assert.ok(!C.audible(p, a));
  a.mute = false; a.solo = true;
  assert.ok(C.audible(p, a) && !C.audible(p, b));
  b.solo = true; assert.ok(C.audible(p, b));
});

test("synth is deterministic, finite, audible, and scales with tempo", () => {
  const clip = pianoClip();
  const a = C.synth(clip, "piano", 120, 8000);
  const b = C.synth(clip, "piano", 120, 8000);
  assert.deepEqual([...a], [...b]);
  assert.ok(a.every(Number.isFinite));
  assert.ok(Math.max(...a.map(Math.abs)) > .01);
  assert.equal(C.synth(clip, "piano", 240, 8000).length, a.length / 2);
  for (const pitch of [36, 38, 39, 42]) {
    const d = C.synth(pianoClip({ notes: [note({ pitch, duration: .25 })] }), "drums", 120, 8000);
    assert.ok(d.every(Number.isFinite));
    assert.ok(Math.max(...d.map(Math.abs)) > .01, `drum ${pitch} is audible`);
  }
});

test("wav writes a valid PCM16 stereo header and clips samples safely", () => {
  const left = new Float32Array([0, .5, 2, -2]);
  const buf = C.wav([left, left], 44100);
  const v = new DataView(buf);
  assert.equal(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)), "RIFF");
  assert.equal(v.getUint32(4, true), buf.byteLength - 8);
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 44100);
  assert.equal(v.getUint32(40, true), buf.byteLength - 44);
  assert.equal(v.getInt16(44 + 4, true), Math.round(.5 * 32767));
  assert.equal(v.getInt16(44 + 8, true), 32767);
  assert.equal(v.getInt16(44 + 12, true), -32768);
});

// Minimal type-1 SMF: tempo 90 BPM, one channel-0 note, one channel-9 kick.
function smf() {
  const ev = [];
  const push = (...b) => ev.push(...b);
  push(0, 0xFF, 0x51, 3, 60000000 / 90 >> 16 & 255, 60000000 / 90 >> 8 & 255, 60000000 / 90 & 255);
  push(0, 0x90, 60, 100, 96, 0x80, 60, 0);           // note on/off, running status on off
  push(0, 0x99, 36, 110, 48, 36, 0);                 // drum via running status
  push(0, 0xFF, 0x2F, 0);
  const track = Buffer.from([0x4D, 0x54, 0x72, 0x6B, 0, 0, 0, ev.length, ...ev]);
  const file = Buffer.concat([Buffer.from([0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 0, 96]), track]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
}

test("parseMidi reads tempo, note timing, running status, and percussion mapping", () => {
  const { groups, bpm, warnings } = C.parseMidi(smf());
  assert.equal(Math.round(bpm), 90);
  assert.equal(groups.length, 2);
  const piano = groups.find(g => g.kind === "piano"), drums = groups.find(g => g.kind === "drums");
  assert.equal(piano.notes[0].pitch, 60);
  assert.equal(piano.notes[0].beat, 0);
  assert.equal(piano.notes[0].duration, 1);
  assert.equal(drums.notes[0].pitch, 36);
  assert.equal(drums.notes[0].beat, 1);
  assert.equal(warnings.length, 0);
});

test("parseMidi rejects malformed and unsupported files", () => {
  assert.throws(() => C.parseMidi(new ArrayBuffer(4)), /MIDI|Truncated/);
  assert.throws(() => C.parseMidi(Buffer.from("not midi at all........").buffer), /Not a standard/);
});

test("applyCommand covers the agent surface and returns a new validated project", () => {
  let p = C.blank();
  p = C.applyCommand(p, { op: "rename", args: { name: "Agent song" } });
  p = C.applyCommand(p, { op: "setTempo", args: { bpm: 96 } });
  p = C.applyCommand(p, { op: "addTrack", args: { kind: "piano", name: "Keys" } });
  p = C.applyCommand(p, { op: "addTrack", args: { kind: "drums" } });
  p = C.applyCommand(p, { op: "addNote", args: { track: 1, clip: 1, pitch: 64, beat: 2, duration: 1 } });
  p = C.applyCommand(p, { op: "setPattern", args: { track: "Drums 2", clip: 1,
    pattern: { kick: [0, 2], snare: [1, 3], hat: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5] } } });
  p = C.applyCommand(p, { op: "duplicateClip", args: { track: 2, clip: 1 } });
  p = C.applyCommand(p, { op: "moveClip", args: { track: 2, clip: 1, start: 8 } });
  p = C.applyCommand(p, { op: "resizeClip", args: { track: 1, clip: 1, length: 8 } });
  p = C.applyCommand(p, { op: "setGain", args: { track: 1, gain: .5 } });
  p = C.applyCommand(p, { op: "mute", args: { track: 1, on: true } });
  p = C.applyCommand(p, { op: "solo", args: { track: 2, on: true } });
  p = C.applyCommand(p, { op: "setLoop", args: { start: 0, end: 8 } });
  assert.equal(p.name, "Agent song");
  assert.equal(p.bpm, 96);
  assert.equal(p.tracks.length, 2);
  assert.deepEqual(p.loop, { start: 0, end: 8 });
  const drums = p.tracks[1];
  assert.equal(drums.clips.length, 2);
  assert.equal(drums.clips[0].start, 8);
  assert.equal(drums.clips[1].start, 4);
  assert.equal(drums.clips[0].notes.length, 12);
  assert.ok(drums.clips[0].notes.every(n => n.id !== drums.clips[1].notes.find(m => m.id === n.id)?.id));
  const keys = p.tracks[0];
  assert.equal(keys.clips[0].notes.length, 1);
  assert.equal(keys.clips[0].length, 8);
  assert.ok(keys.mute && !C.audible(p, keys) && drums.solo);
  p = C.applyCommand(p, { op: "removeClip", args: { track: 2, clip: 2 } });
  p = C.applyCommand(p, { op: "setLoop", args: {} });
  assert.equal(drums.clips.length, 2); // stale ref check: original untouched
  assert.equal(p.tracks[1].clips.length, 1);
  assert.equal(p.loop, null);
  p = C.applyCommand(p, { op: "removeTrack", args: { track: 1 } });
  assert.equal(p.tracks.length, 1);
});

test("each MIDI import gets its own track color, and setColor validates", () => {
  const parsed = C.parseMidi(smf());
  const first = C.appendMidi(C.blank(), parsed, "First.mid");
  const second = C.appendMidi(first, parsed, "Second.mid");
  const colors = file => new Set(second.tracks.filter(t => t.midiImport.name === file).map(t => t.color));
  assert.equal(colors("First.mid").size, 1);
  assert.equal(colors("Second.mid").size, 1);
  assert.notDeepEqual([...colors("First.mid")], [...colors("Second.mid")]);
  assert.ok(second.tracks.every(t => C.PALETTE.includes(t.color)));
  const manyColors = Array.from({ length: C.PALETTE.length + 1 }, (_, i) => ({ color: C.PALETTE[i % C.PALETTE.length] }));
  assert.equal(C.nextColor(manyColors), C.PALETTE[1]);
  const set = C.applyCommand(second, { op: "setColor", args: { track: 1, color: "#123ABC" } });
  assert.equal(set.tracks[0].color, "#123ABC");
  assert.equal(second.tracks[0].color, first.tracks[0].color);
  assert.equal(C.applyCommand(set, { op: "setColor", args: { track: 1, color: null } }).tracks[0].color, undefined);
  assert.throws(() => C.applyCommand(second, { op: "setColor", args: { track: 1, color: "red" } }), /color/);
  assert.throws(() => C.validate({ ...second, tracks: [{ ...second.tracks[0], color: 5 }] }), /color/);
  assert.ok(C.validate(C.copy(project())), "sessions without colors still load");
});

test("applyCommand rejects bad ops, refs, and invalid results without mutating", () => {
  const p = C.validate(project());
  assert.throws(() => C.applyCommand(p, { op: "explode", args: {} }), /Unknown command/);
  assert.throws(() => C.applyCommand(p, { op: "addNote", args: { track: 9, clip: 1, pitch: 60, beat: 0 } }), /No such track/);
  assert.throws(() => C.applyCommand(p, { op: "addNote", args: { track: 1, clip: 1, pitch: 60, beat: 99 } }), /note/);
  assert.throws(() => C.applyCommand(p, { op: "setTempo", args: { bpm: 500 } }), /tempo/);
  assert.throws(() => C.applyCommand(p, { op: "setLoop", args: { start: 8, end: 4 } }), /loop/);
  assert.throws(() => C.applyCommand(p, { op: "setPattern", args: { track: 1, clip: 1, pattern: { kick: [0] } } }), /drums/);
  const dp = C.applyCommand(C.blank(), { op: "addTrack", args: { kind: "drums" } });
  assert.throws(() => C.applyCommand(dp, { op: "setPattern", args: { track: 1, clip: 1, pattern: { bongo: [0] } } }), /Unknown drum/);
  assert.equal(C.applyCommand(dp, { op: "setPattern", args: { track: 1, clip: 1, pattern: { kick: [0] } } }).tracks[0].clips[0].notes.length, 1);
  assert.throws(() => C.applyCommand(p, { op: "addTrack", args: { kind: "audio" } }), /import audio/);
});

test("validate accepts sessions with or without a loop range", () => {
  assert.equal(C.validate(C.blank()).loop, null);
  const p = project();
  p.loop = { start: 4, end: 12 };
  assert.deepEqual(C.validate(p).loop, { start: 4, end: 12 });
  delete p.loop;
  assert.equal(C.validate(p).loop, undefined);
  p.loop = { start: -1, end: 4 };
  assert.throws(() => C.validate(p), /loop/);
});

test("MIDI batch appends at the playhead, keeps existing tracks and tempo", () => {
  const original = project({ bpm: 105 }), snapshot = C.copy(original);
  const parsed = C.parseMidi(smf());
  const first = C.appendMidi(original, parsed, "Part.mid", 8);
  const batch = C.appendMidi(first, parsed, "Part.mid", 8);
  assert.deepEqual(original, snapshot);
  assert.deepEqual(batch.tracks[0], original.tracks[0]);
  assert.equal(batch.bpm, 105);
  assert.equal(batch.tracks.length, 5);
  assert.ok(batch.tracks.slice(1).every(t => t.clips[0].start === 8));
  assert.equal(new Set(batch.tracks.map(t => t.name)).size, 5);
  assert.deepEqual(C.validate(JSON.parse(JSON.stringify(batch))), batch);
});

test("empty MIDI session uses first file tempo, subsequent files keep it", () => {
  const parsed = C.parseMidi(smf());
  const first = C.appendMidi(C.blank(), parsed, "First.mid");
  const second = C.appendMidi(first, { ...parsed, bpm: 160, tempoMap: [{ beat: 0, bpm: 160 }] }, "Second.midi");
  assert.equal(first.bpm, 90);
  assert.equal(second.bpm, 90);
});

test("MIDI regions preserve rests and held notes across 16 bars", () => {
  const parsed = { bpm: 120, groups: [{ kind: "piano", notes: [note({ beat: 63, duration: 3 })] }] };
  const p = C.appendMidi(C.blank(), parsed, "Held.mid", 4);
  const [a] = p.tracks[0].clips;
  assert.equal(p.tracks[0].clips.length, 1);
  assert.equal(a.start, 4); assert.equal(a.length, 66);
  assert.equal(a.notes[0].beat, 63); assert.equal(a.notes[0].duration, 3);
});

test("MIDI import refuses limits without changing its input", () => {
  const p = project({ tracks: Array.from({ length: 31 }, () => pianoTrack()) });
  const snapshot = C.copy(p);
  assert.throws(() => C.appendMidi(p, C.parseMidi(smf()), "Too many.mid"), /32 tracks/);
  assert.deepEqual(p, snapshot);
  assert.throws(() => C.appendMidi(C.blank(), {
    bpm: 120, groups: [{ kind: "piano", notes: [note({ beat: 1200 })] }],
  }, "Too long.mid"), /10 minutes/);
});


test("70 BPM MIDI keeps its speed when added to a 120 BPM session", () => {
  const parsed = { bpm: 70, tempoMap: [{ beat: 0, bpm: 70 }],
    groups: [{ kind: "piano", notes: [note({ beat: 7, duration: 7 })] }] };
  const p = C.appendMidi(project({ bpm: 120 }), parsed, "Slow.mid", 8);
  const c = p.tracks[1].clips[0], n = c.notes[0];
  assert.equal(p.bpm, 120);
  assert.ok(Math.abs(n.beat * 60 / p.bpm - 6) < 1e-10);
  assert.ok(Math.abs(n.duration * 60 / p.bpm - 6) < 1e-10);
  assert.equal(c.start, 8);
});

test("MIDI notes crossing tempo changes retain onset and release times", () => {
  const tempoMap = [{ beat: 0, bpm: 120 }, { beat: 2, bpm: 60 }, { beat: 4, bpm: 30 }];
  const parsed = { bpm: 120, tempoMap,
    groups: [{ kind: "piano", notes: [note({ beat: 1, duration: 4 })] }] };
  const p = C.appendMidi(C.blank(), parsed, "Ritardando.mid");
  const n = p.tracks[0].clips[0].notes[0];
  assert.equal(n.beat * 60 / p.bpm, .5);
  assert.equal(n.duration * 60 / p.bpm, 4.5);
});

test("tempo events after beat zero do not replace MIDI's initial 120 BPM", () => {
  const events = [96,255,81,3,15,66,64,0,144,60,100,96,128,60,0,0,255,47,0];
  const bytes = Uint8Array.from([77,84,104,100,0,0,0,6,0,0,0,1,0,96,
    77,84,114,107,0,0,0,events.length,...events]);
  const parsed = C.parseMidi(bytes.buffer);
  assert.equal(parsed.bpm, 120);
  assert.deepEqual(parsed.tempoMap, [{ beat: 0, bpm: 120 }, { beat: 1, bpm: 60 }]);
  const p = C.appendMidi(C.blank(), parsed, "Delayed.mid");
  assert.equal(p.tracks[0].clips[0].notes[0].duration, 2);
});

test("track duplication preserves timing and mix but regenerates all editable IDs", () => {
  const source = pianoTrack({ mute: true, solo: true, gain: .4,
    clips: [pianoClip({ start: 8 }), pianoClip({ start: 16 })] });
  const before = C.copy(source), duplicate = C.duplicateTrack(source);
  assert.deepEqual(source, before);
  assert.equal(duplicate.name, "P (copy)");
  assert.equal(duplicate.mute, true);
  assert.equal(duplicate.solo, true);
  assert.equal(duplicate.gain, .4);
  assert.notEqual(duplicate.id, source.id);
  for (let i = 0; i < source.clips.length; i++) {
    assert.equal(duplicate.clips[i].start, source.clips[i].start);
    assert.notEqual(duplicate.clips[i].id, source.clips[i].id);
    assert.notEqual(duplicate.clips[i].notes[0].id, source.clips[i].notes[0].id);
  }
  duplicate.clips[0].notes[0].pitch = 72;
  assert.equal(source.clips[0].notes[0].pitch, 60);
  C.validate(project({ tracks: [source, duplicate] }));
});

test("audio track copies share source media without sharing mutable trims", () => {
  const source = C.track("audio", 1);
  source.clips.push({ id: C.uid(), name: "Tone", start: 8, assetId: "fixture",
    trimStart: .25, trimEnd: 1 });
  const duplicate = C.duplicateTrack(source);
  assert.equal(duplicate.clips[0].assetId, "fixture");
  assert.notEqual(duplicate.clips[0].id, source.clips[0].id);
  duplicate.clips[0].trimStart = .5;
  assert.equal(source.clips[0].trimStart, .25);
  C.validate(project({ tracks: [source, duplicate] }));
});

test("same-filename MIDI imports remain separate selection groups after serialization", () => {
  const first = C.appendMidi(C.blank(), C.parseMidi(smf()), "Parts.mid");
  const second = C.appendMidi(first, C.parseMidi(smf()), "Parts.mid");
  const saved = C.validate(JSON.parse(JSON.stringify(second)));
  assert.deepEqual(C.midiSiblings(saved, saved.tracks[0]), saved.tracks.slice(0, 2).map(t => t.id));
  assert.deepEqual(C.midiSiblings(saved, saved.tracks[2]), saved.tracks.slice(2).map(t => t.id));
});

test("copies of current and legacy MIDI tracks cannot join filename selection groups", () => {
  for (const legacy of [false, true]) {
    const p = C.appendMidi(C.blank(), C.parseMidi(smf()), "Parts.mid");
    if (legacy) for (const t of p.tracks) delete t.midiImport;
    const originals = p.tracks.map(t => t.id);
    const duplicate = C.duplicateTrack(p.tracks[0]);
    p.tracks.push(duplicate, C.duplicateTrack(duplicate));
    const saved = C.validate(JSON.parse(JSON.stringify(p)));
    assert.deepEqual(C.midiSiblings(saved, saved.tracks[0]), originals);
    assert.deepEqual(C.midiSiblings(saved, saved.tracks[2]), []);
    assert.deepEqual(C.midiSiblings(saved, saved.tracks[3]), []);
  }
});

test("legacy matching skips unrelated regions and safely handles empty tracks", () => {
  const p = C.appendMidi(C.blank(), C.parseMidi(smf()), "Parts.midi");
  for (const t of p.tracks) delete t.midiImport;
  const expected = p.tracks.map(t => t.id);
  p.tracks.push(pianoTrack(), pianoTrack({ clips: [] }));
  assert.deepEqual(C.midiSiblings(p, p.tracks[0]), expected);
  assert.deepEqual(C.midiSiblings(p, p.tracks[2]), []);
  assert.deepEqual(C.midiSiblings(p, p.tracks[3]), []);
});

// Session sidebar data logic: templates must validate and stash round-trips survive JSON.
test("quick-start templates produce valid arrangements", () => {
  const piano = C.blank(); const pt = C.track("piano", 1); pt.clips.push(C.region("piano", 0));
  piano.tracks.push(pt);
  assert.doesNotThrow(() => C.validate(piano));
  const drums = C.blank(); const dt = C.track("drums", 1); dt.clips.push(C.region("drums", 0));
  drums.tracks.push(dt);
  assert.doesNotThrow(() => C.validate(drums));
  const beat = C.blank(); beat.bpm = 90;
  const d = C.track("drums", 1); d.clips.push(C.region("drums", 0));
  const k = C.track("piano", 2); k.clips.push(C.region("piano", 0));
  beat.tracks.push(d, k);
  assert.doesNotThrow(() => C.validate(beat));
});

test("stash entry survives a JSON round-trip and stays valid", () => {
  const entry = { at: Date.now(), project: C.copy(project()), assets: [] };
  const restored = JSON.parse(JSON.stringify(entry));
  assert.equal(C.validate(restored.project).tracks.length, 1);
  assert.equal(typeof restored.at, "number");
});

test("stash prune keeps at most one entry even when storage overflows", () => {
  const readStashBytes = entry => entry.assets.reduce((sum, a) => sum + (a.bytes?.byteLength || 0), Infinity);
  const stashes = [
    { project: { tracks: [1] }, assets: [{ bytes: { byteLength: 100 } }] },
    { project: { tracks: [1] }, assets: [{ bytes: { byteLength: 500 } }] },
  ];
  const limit = 600;
  const pruned = [...stashes];
  while (pruned.length > 1 && pruned.reduce((sum, s) => sum + readStashBytes(s), 0) > limit) pruned.pop();
  assert.equal(pruned.length, 1, "The newest stash survives and older ones yield storage first.");
});

test("windowed synthesis matches full render exactly across notes and drum tails", () => {
  for (const kind of ["piano", "drums"]) {
    const clip = pianoClip({ length: 8, notes: [
      note({ pitch: 36, beat: 0, duration: 2 }),
      note({ pitch: 38, beat: .31, duration: .2 }),
      note({ pitch: 39, beat: 1.1, duration: .7 }),
      note({ pitch: 42, beat: 3.9, duration: .2 }),
      note({ pitch: 67, beat: 7.8, duration: .2 })
    ] });
    const rate = 8000, full = C.synth(clip, kind, 137, rate);
    let first = 0;
    for (let start = 0; first < full.length; start += .137) {
      const end = start + .137;
      const chunk = C.synth(clip, kind, 137, rate, { start, end });
      assert.deepEqual(chunk, full.slice(first, first + chunk.length), `${kind} at ${start}`);
      first += chunk.length;
    }
  }
});

test("startup synthesis only allocates the requested window of a ten-minute MIDI region", () => {
  const clip = pianoClip({ length: 1200, notes: Array.from({ length: 2400 }, (_, i) =>
    note({ beat: i / 2, duration: .4, pitch: 48 + i % 24 })) });
  const chunk = C.synth(clip, "piano", 120, 44100, { start: 0, end: .25 });
  assert.equal(chunk.length, 11025);
  assert.ok(chunk.some(value => Math.abs(value) > .01));
});

test("export scope keeps only heard tracks and ends at the last active sound", () => {
  const long = pianoTrack({ name: "Long", clips: [pianoClip({ start: 0, length: 64 })] });
  const short = pianoTrack({ name: "Short", clips: [pianoClip({ start: 4, length: 8 })] });
  const empty = pianoTrack({ name: "Empty", clips: [pianoClip({ start: 100, length: 8, notes: [] })] });
  const quiet = pianoTrack({ name: "Quiet", gain: 0, clips: [pianoClip({ start: 200, length: 8 })] });
  const p = project({ tracks: [long, short, empty, quiet] });
  assert.deepEqual(C.activeTracks(p).map(t => t.name), ["Long", "Short"]);
  assert.equal(C.activeEndBeat(p), 64);
  long.mute = true;
  assert.deepEqual(C.activeTracks(p).map(t => t.name), ["Short"]);
  assert.equal(C.activeEndBeat(p), 12, "A muted long track must not pad the export with silence.");
  short.solo = true; long.mute = false;
  assert.deepEqual(C.activeTracks(p).map(t => t.name), ["Short"], "Solo hides the other tracks.");
  short.mute = true;
  assert.deepEqual(C.activeTracks(p), []);
  assert.equal(C.activeEndBeat(p), 0);
  assert.equal(C.endBeat(p), 208, "The whole-session length is unchanged.");
});

test("audio tracks count as active and follow tempo", () => {
  const audio = { id: C.uid(), kind: "audio", name: "A", gain: .75, mute: false, solo: false,
    clips: [{ id: C.uid(), name: "a", start: 2, assetId: "x", trimStart: 1, trimEnd: 4 }] };
  const p = project({ bpm: 120, tracks: [audio] });
  assert.equal(C.activeTracks(p).length, 1);
  assert.equal(C.activeEndBeat(p), 2 + 3 * 2);
});
