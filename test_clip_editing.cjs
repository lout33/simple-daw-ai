"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./studio-core.js");

// 120 BPM unless stated: one beat is half a second.
const audioClip = (over = {}) => ({ id: C.uid(), name: "Take", start: 0, assetId: "asset-a", trimStart: 0, trimEnd: 8, ...over });
const note = (over = {}) => ({ id: C.uid(), pitch: 60, beat: 0, duration: 1, velocity: .8, ...over });
const midiClip = (over = {}) => ({ id: C.uid(), name: "Keys", start: 0, length: 8, notes: [], ...over });
const track = (kind, clips, over = {}) => ({ id: C.uid(), kind, name: kind, gain: .75, mute: false, solo: false, clips, ...over });
const session = (...tracks) => ({ ...C.blank(), tracks });
const ids = (...clips) => clips.map(c => c.id);
const clipsOf = (p, i = 0) => [...p.tracks[i].clips].sort((a, b) => a.start - b.start);
const allIds = p => p.tracks.flatMap(t => t.clips.map(c => c.id));

test("splitting audio keeps the source and puts the cut exactly at the playhead", () => {
  const clip = audioClip({ start: 8, trimStart: 1, trimEnd: 5 });        // 8 beats long at 120 BPM
  const p = session(track("audio", [clip]));
  const before = JSON.stringify(p);
  const { project, created } = C.splitClips(p, ids(clip), 10);
  assert.equal(JSON.stringify(p), before, "input project must not be mutated");
  const [left, right] = clipsOf(project);
  assert.equal(left.id, clip.id, "left piece keeps its ID");
  assert.deepEqual(created, [right.id]);
  assert.equal(left.trimStart, 1); assert.equal(left.trimEnd, 2);         // 2 beats = 1 s
  assert.equal(right.start, 10); assert.equal(right.trimStart, 2); assert.equal(right.trimEnd, 5);
  assert.equal(right.assetId, clip.assetId);
  assert.equal(right.name, "Take (2)");
  assert.equal(C.endBeat(project), C.endBeat(p), "a cut does not change the arrangement length");
});

test("split names count up instead of stacking suffixes", () => {
  const clip = audioClip({ name: "Hook (2)" });
  const { project } = C.splitClips(session(track("audio", [clip])), ids(clip), 4);
  assert.deepEqual(clipsOf(project).map(c => c.name), ["Hook (2)", "Hook (3)"]);
});

test("a group split cuts only regions that span the position", () => {
  const spans = audioClip(), alsoSpans = audioClip({ start: 2 }), before = audioClip({ start: 0, trimEnd: 1 }), unselected = audioClip();
  const p = session(track("audio", [spans, before, unselected]), track("audio", [alsoSpans]));
  const { project, created } = C.splitClips(p, ids(spans, alsoSpans, before), 4);
  assert.equal(created.length, 2);
  assert.equal(project.tracks[0].clips.length, 4, "spans + before + unselected + one new piece");
  assert.equal(project.tracks[0].clips.find(c => c.id === unselected.id).trimEnd, 8, "unselected region untouched");
  assert.equal(project.tracks[0].clips.find(c => c.id === before.id).trimEnd, 1);
});

test("splitting outside a region, or too close to its edge, explains itself", () => {
  const clip = audioClip({ start: 4 });
  const p = session(track("audio", [clip]));
  assert.throws(() => C.splitClips(p, ids(clip), 2), /inside the region you want to split/);
  assert.throws(() => C.splitClips(p, ids(clip), 4), /inside the region you want to split/);
  assert.throws(() => C.splitClips(p, ids(clip), 4 + .002), /too close/);   // 1 ms
  assert.throws(() => C.splitClips(p, ids(clip), 4 + 16 - .002), /too close/);
  assert.doesNotThrow(() => C.splitClips(p, ids(clip), 4 + .01));            // 5 ms is a valid piece
  const roll = midiClip();
  assert.throws(() => C.splitClips(session(track("piano", [roll])), ids(roll), .1), /too close/);
  assert.throws(() => C.splitClips(p, ["missing"], 5), /no longer exist/);
  assert.throws(() => C.splitClips(p, ids(clip), NaN), /where to cut/);
});

test("splitting a note region never deletes notes, including one held across the cut", () => {
  const clip = midiClip({ notes: [note({ beat: 0, duration: 1 }), note({ beat: 3, duration: 2, pitch: 64 }), note({ beat: 5, duration: 1, pitch: 67 })] });
  const p = session(track("piano", [clip]));
  const { project } = C.splitClips(p, ids(clip), 4);
  const [left, right] = clipsOf(project);
  assert.equal(left.length, 4); assert.equal(right.length, 4); assert.equal(right.start, 4);
  assert.deepEqual(left.notes.map(n => [n.pitch, n.beat, n.duration]), [[60, 0, 1], [64, 3, 1]]);
  assert.deepEqual(right.notes.map(n => [n.pitch, n.beat, n.duration]).sort(), [[64, 0, 1], [67, 1, 1]].sort());
  const noteIds = project.tracks[0].clips.flatMap(c => c.notes.map(n => n.id));
  assert.equal(new Set(noteIds).size, noteIds.length, "every note keeps a unique ID");
  const heard = c => c.notes.reduce((sum, n) => sum + n.duration, 0);
  assert.equal(heard(left) + heard(right), 4, "total sounding time is preserved: 1 + 2 + 1");
});

test("drum regions split the same way", () => {
  const clip = midiClip({ length: 4, notes: [note({ pitch: 36, beat: 0, duration: .25 }), note({ pitch: 38, beat: 2, duration: .25 })] });
  const { project } = C.splitClips(session(track("drums", [clip])), ids(clip), 2);
  const [left, right] = clipsOf(project);
  assert.deepEqual(left.notes.map(n => n.pitch), [36]);
  assert.deepEqual(right.notes.map(n => [n.pitch, n.beat]), [[38, 0]]);
});

test("cutting then joining audio restores the original region without re-encoding", () => {
  const clip = audioClip({ start: 3, trimStart: .5, trimEnd: 9.5 });
  const p = session(track("audio", [clip]));
  const cut = C.splitClips(p, ids(clip), 7.25).project;
  const pieces = allIds(cut);
  const plan = C.joinPlan(cut, pieces);
  assert.equal(plan.length, 1); assert.equal(plan[0].direct, true);
  const { project, joined } = C.joinClips(cut, pieces);
  assert.equal(project.tracks[0].clips.length, 1);
  const [whole] = project.tracks[0].clips;
  assert.equal(whole.id, clip.id, "the first piece survives, so selection can follow it");
  assert.equal(whole.start, 3); assert.equal(whole.trimStart, .5); assert.ok(Math.abs(whole.trimEnd - 9.5) < 1e-12);
  assert.deepEqual(joined, [{ trackId: p.tracks[0].id, clipId: clip.id, count: 2, direct: true }]);
});

test("many random cuts followed by a join give back exactly one region", () => {
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const clip = audioClip({ trimEnd: 60 });                                    // 120 beats
  let p = session(track("audio", [clip]));
  const cuts = new Set();
  while (cuts.size < 25) cuts.add(1 + Math.floor(random() * 117) * 1);        // whole beats keep pieces >= 1 beat
  for (const at of [...cuts].sort(() => random() - .5)) p = C.splitClips(p, allIds(p), at).project;
  assert.equal(p.tracks[0].clips.length, 26);
  const total = () => p.tracks[0].clips.reduce((s, c) => s + c.trimEnd - c.trimStart, 0);
  assert.ok(Math.abs(total() - 60) < 1e-9, "no audio gained or lost across 25 cuts");
  p = C.joinClips(p, allIds(p)).project;
  assert.equal(p.tracks[0].clips.length, 1);
  assert.equal(p.tracks[0].clips[0].trimStart, 0);
  assert.ok(Math.abs(p.tracks[0].clips[0].trimEnd - 60) < 1e-9);
});

test("audio that is not directly joinable asks for a rendered file", () => {
  const a = audioClip({ start: 0, trimEnd: 4 });                                // beats 0-8
  const otherSource = audioClip({ start: 8, assetId: "asset-b", trimEnd: 2 });  // beats 8-12
  const p = session(track("audio", [a, otherSource]));
  let error;
  try { C.joinClips(p, ids(a, otherSource)); } catch (e) { error = e; }
  assert.match(error.message, /rendered/);
  assert.equal(error.needsRender.length, 1);
  assert.deepEqual(error.needsRender[0].clipIds, ids(a, otherSource));
  assert.equal(error.needsRender[0].start, 0); assert.equal(error.needsRender[0].end, 12);
  const { project, joined } = C.joinClips(p, ids(a, otherSource), { [p.tracks[0].id]: { assetId: "asset-rendered", duration: 6, name: "Both" } });
  assert.equal(project.tracks[0].clips.length, 1);
  const [whole] = project.tracks[0].clips;
  assert.deepEqual([whole.name, whole.start, whole.assetId, whole.trimStart, whole.trimEnd], ["Both", 0, "asset-rendered", 0, 6]);
  assert.equal(joined[0].direct, false);
  assert.equal(C.length(whole, "audio", 120), 12, "the rendered region covers first start to last end");
});

test("neighbours from one source that do not touch are not a direct join", () => {
  const a = audioClip({ start: 0, trimEnd: 4 });                              // 0-8 beats
  const gap = audioClip({ start: 8.5, trimStart: 4, trimEnd: 8 });            // same source, 0.25 s late
  const overlapSource = audioClip({ start: 8, trimStart: 3, trimEnd: 8 });    // touching in time, source rewinds
  assert.equal(C.joinPlan(session(track("audio", [a, gap])), ids(a, gap))[0].direct, false);
  assert.equal(C.joinPlan(session(track("audio", [a, overlapSource])), ids(a, overlapSource))[0].direct, false);
});

test("note regions join across gaps and keep every note", () => {
  const a = midiClip({ start: 0, length: 4, name: "A", notes: [note({ beat: 1 })] });
  const b = midiClip({ start: 8, length: 4, name: "B", notes: [note({ beat: 0, pitch: 62 }), note({ beat: 3, pitch: 64 })] });
  const other = midiClip({ start: 16, length: 4, notes: [note()] });
  const p = session(track("piano", [a, b, other]));
  const { project } = C.joinClips(p, ids(b, a));                              // order of IDs does not matter
  const whole = project.tracks[0].clips.find(c => c.id === a.id);
  assert.equal(project.tracks[0].clips.length, 2);
  assert.equal(whole.name, "A"); assert.equal(whole.start, 0); assert.equal(whole.length, 12);
  assert.deepEqual(whole.notes.map(n => [n.pitch, n.beat]), [[60, 1], [62, 8], [64, 11]]);
});

test("join works per track and leaves a lone selected region alone", () => {
  const a1 = midiClip({ length: 4 }), a2 = midiClip({ start: 4, length: 4 });
  const b1 = audioClip({ trimEnd: 2 }), b2 = audioClip({ start: 4, trimStart: 2, trimEnd: 4 });   // touching: 2 s = 4 beats
  const lone = midiClip({ start: 12, length: 4 });
  const p = session(track("piano", [a1, a2]), track("audio", [b1, b2]), track("drums", [lone]));
  const { project, joined } = C.joinClips(p, [a1.id, a2.id, b1.id, b2.id, lone.id]);
  assert.equal(joined.length, 2);
  assert.deepEqual(project.tracks.map(t => t.clips.length), [1, 1, 1]);
  assert.throws(() => C.joinClips(p, ids(lone)), /two or more regions on the same track/);
  assert.throws(() => C.joinClips(p, [a1.id, b1.id]), /two or more regions on the same track/);
});

test("a joined note region refuses to exceed the region limits", () => {
  const a = midiClip({ start: 0, length: 4 }), b = midiClip({ start: 300, length: 4 });
  assert.throws(() => C.joinClips(session(track("piano", [a, b])), ids(a, b)), /64 bars/);
});

test("moving a group keeps its spacing and stops at the start of the song", () => {
  const a = audioClip({ start: 2, trimEnd: 2 }), b = audioClip({ start: 6, trimEnd: 2 });
  const p = session(track("audio", [a]), track("audio", [b]));
  const moved = C.moveClips(p, ids(a, b), 3.5);
  assert.deepEqual([moved.project.tracks[0].clips[0].start, moved.project.tracks[1].clips[0].start], [5.5, 9.5]);
  const wall = C.moveClips(p, ids(a, b), -100);
  assert.equal(wall.shift, -2);
  assert.deepEqual([wall.project.tracks[0].clips[0].start, wall.project.tracks[1].clips[0].start], [0, 4]);
  assert.equal(p.tracks[0].clips[0].start, 2, "input project must not be mutated");
});

test("a track shift that lands any region on another kind is refused whole", () => {
  const a = audioClip({ trimEnd: 2 }), b = audioClip({ start: 4, trimEnd: 2 });
  const p = session(track("audio", [a]), track("audio", [b]), track("piano", []));
  assert.throws(() => C.moveClips(p, ids(a, b), 0, 1), /same type/);
  assert.throws(() => C.moveClips(p, ids(a), 0, -1), /no track in that direction/);
  const ok = C.moveClips(p, ids(a), 1, 1).project;
  assert.deepEqual(ok.tracks.map(t => t.clips.length), [0, 2, 0]);
  assert.equal(ok.tracks[1].clips.find(c => c.id === a.id).start, 1);
  assert.throws(() => C.moveClips(p, ids(a), 0, .5), /Invalid move/);
});

test("duplicating a group repeats its layout right after the group", () => {
  const a = audioClip({ start: 2, trimEnd: 2 }), b = audioClip({ start: 6, trimEnd: 4 });   // 2..6 and 6..14 beats
  const p = session(track("audio", [a]), track("audio", [b]));
  const { project, created } = C.duplicateClips(p, ids(a, b));
  assert.equal(created.length, 2);
  const copyOf = (t, src) => project.tracks[t].clips.find(c => c.id !== src.id);
  assert.equal(copyOf(0, a).start, 2 + 12); assert.equal(copyOf(1, b).start, 6 + 12);
  assert.equal(copyOf(0, a).assetId, a.assetId, "copies share the untouched source audio");
  const one = midiClip({ start: 4, length: 4, notes: [note()] });
  const single = C.duplicateClips(session(track("piano", [one])), ids(one)).project.tracks[0].clips;
  const viaDuplicate = C.duplicate(one, "piano", 120);
  assert.equal(single[1].start, viaDuplicate.start, "one region behaves like the old Duplicate");
  assert.notEqual(single[1].notes[0].id, one.notes[0].id, "copied notes get new IDs");
});

test("removing regions keeps their tracks", () => {
  const a = audioClip(), b = audioClip({ start: 20 }), keep = audioClip({ start: 40 });
  const p = session(track("audio", [a, b, keep]));
  const { project, removed } = C.removeClips(p, ids(a, b));
  assert.equal(removed, 2);
  assert.deepEqual(project.tracks[0].clips.map(c => c.id), [keep.id]);
  const { project: empty } = C.removeClips(project, ids(keep));
  assert.equal(empty.tracks.length, 1); assert.equal(empty.tracks[0].clips.length, 0);
});

test("keyboard neighbours walk along a track and hop between tracks", () => {
  // Every region is 4 beats long (2 s at 120 BPM). Track 2 is empty.
  const a = audioClip({ start: 0, trimEnd: 2 }), b = audioClip({ start: 4, trimEnd: 2 }), c = audioClip({ start: 9, trimEnd: 2 });
  const d = audioClip({ start: 3, trimEnd: 2 }), e = audioClip({ start: 10, trimEnd: 2 });   // d covers 3-7, e covers 10-14
  const p = session(track("audio", [c, a, b]), track("audio", []), track("audio", [e, d]));
  assert.equal(C.neighbor(p, a.id, "right"), b.id);
  assert.equal(C.neighbor(p, b.id, "right"), c.id, "order follows time, not array order");
  assert.equal(C.neighbor(p, c.id, "right"), null);
  assert.equal(C.neighbor(p, a.id, "left"), null);
  assert.equal(C.neighbor(p, b.id, "down"), d.id, "skips the empty track and picks the region covering beat 4");
  assert.equal(C.neighbor(p, c.id, "down"), e.id, "nothing covers beat 9, so the nearest start (10) beats d (3)");
  assert.equal(C.neighbor(p, d.id, "up"), a.id, "beat 3 is inside a (0-4); b starts later");
  assert.equal(C.neighbor(p, a.id, "up"), null);
  assert.equal(C.neighbor(p, a.id, "down"), d.id, "beat 0 is not covered, and d (start 3) is nearer than e (start 10)");
});

test("clipNear prefers the region under the playhead and falls back to the closest", () => {
  const a = audioClip({ start: 0, trimEnd: 2 }), b = audioClip({ start: 10, trimEnd: 2 });   // a covers 0-4, b covers 10-14
  const p = session(track("audio", [a]), track("audio", [b]));
  assert.equal(C.clipNear(p, 1), a.id, "under the playhead");
  assert.equal(C.clipNear(p, 5), a.id, "1 beat past a, 5 before b");
  assert.equal(C.clipNear(p, 8), b.id, "4 past a, 2 before b");
  assert.equal(C.clipNear(p, 20), b.id, "after everything");
  assert.equal(C.clipNear(C.blank(), 3), null);
});

test("a full track explains the region limit instead of blaming settings", () => {
  const many = Array.from({ length: 129 }, (_, i) => audioClip({ start: i * 2, trimEnd: 1 }));
  assert.throws(() => C.validate(session(track("audio", many))), /up to 128 regions/);
});

test("splitting into a full track is refused cleanly and leaves the project intact", () => {
  const many = Array.from({ length: 128 }, (_, i) => audioClip({ start: i * 2, trimEnd: 1 }));
  const p = session(track("audio", many));
  assert.throws(() => C.splitClips(p, ids(many[0]), .5), /128 regions/);
  assert.equal(p.tracks[0].clips.length, 128);
});
