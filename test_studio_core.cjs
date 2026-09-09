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
