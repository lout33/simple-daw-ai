'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('./studio-core.js');

function fixture() {
  const p = C.blank(); p.bpm = 93.5;
  const t = C.track('piano', 1), c = C.region('piano', 12.125);
  c.notes = [
    { id: C.uid(), pitch: 60, beat: 1 / 3, duration: 2 / 3, velocity: .01 },
    { id: C.uid(), pitch: 60, beat: 1, duration: .12345, velocity: 1 },
    { id: C.uid(), pitch: 67, beat: 1, duration: 1.77777, velocity: .537 },
  ];
  t.clips.push(c, C.region('piano')); t.clips[1].notes = [{ ...c.notes[0], id: C.uid(), pitch: 20 }];
  p.tracks.push(t);
  for (const kind of ['piano', 'drums']) {
    const other = C.track(kind, 2), r = C.region(kind);
    r.notes = [{ ...c.notes[0], id: C.uid(), pitch: 36 }]; other.clips.push(r); p.tracks.push(other);
  }
  return { p, c };
}

// Independent SMF event reader: checks byte lengths, deltas and meta events,
// rather than relying solely on StudioCore's own MIDI importer.
function decode(bytes) {
  const b = Buffer.from(bytes);
  assert.equal(b.toString('ascii', 0, 4), 'MThd');
  assert.equal(b.readUInt32BE(4), 6);
  const format = b.readUInt16BE(8);
  const ntrks = b.readUInt16BE(10);
  const ppqn = b.readUInt16BE(12);
  let pos = 14;
  const tracks = [];
  const vlq = () => { let n = 0, value; do { value = b[pos++]; n = n * 128 + (value & 127); } while (value & 128); return n; };
  for (let trk = 0; trk < ntrks; trk++) {
    assert.equal(b.toString('ascii', pos, pos + 4), 'MTrk');
    const size = b.readUInt32BE(pos + 4);
    pos += 8;
    const end = pos + size;
    let tick = 0;
    const events = [];
    while (pos < end) {
      tick += vlq();
      const status = b[pos++];
      if (status === 255) {
        const type = b[pos++], len = vlq();
        events.push({ tick, status, type, data: [...b.subarray(pos, pos + len)] });
        pos += len;
      } else {
        assert.ok((status & 0xf0) === 0x80 || (status & 0xf0) === 0x90);
        events.push({ tick, status, channel: status & 0x0f, cmd: status & 0xf0, data: [b[pos++], b[pos++]] });
      }
    }
    assert.equal(pos, end);
    tracks.push(events);
  }
  assert.equal(pos, b.length);
  return { format, ntrks, ppqn, tracks, events: tracks[0] };
}

test('MIDI export has standard header, tempo, 4/4, absolute placement, fractional timing and note-off ordering', () => {
  const { p, c } = fixture(), bytes = C.exportMidi(p, c.id), { format, ntrks, ppqn, events } = decode(bytes);
  assert.equal(format, 0);
  assert.equal(ntrks, 1);
  assert.equal(ppqn, 9600);
  assert.deepEqual(events[0], { tick: 0, status: 255, type: 81, data: [...Buffer.from([Math.round(60000000 / p.bpm) >> 16, Math.round(60000000 / p.bpm) >> 8, Math.round(60000000 / p.bpm)])] });
  assert.deepEqual(events[1], { tick: 0, status: 255, type: 88, data: [4, 2, 24, 8] });
  assert.deepEqual(events.filter(e => e.tick === 13.125 * ppqn).map(e => e.status), [128, 144, 144]);
  assert.deepEqual(events.at(-1), { tick: (c.start + c.length) * ppqn, status: 255, type: 47, data: [] });
  const parsed = C.parseMidi(bytes.buffer); assert.equal(parsed.groups.length, 1);
  const actual = parsed.groups[0].notes.sort((a, b) => a.beat - b.beat || a.pitch - b.pitch);
  assert.equal(actual.length, c.notes.length);
  c.notes.forEach((n, i) => {
    assert.equal(actual[i].pitch, n.pitch);
    assert.ok(Math.abs(actual[i].beat - c.start - n.beat) <= .5 / ppqn);
    assert.ok(Math.abs(actual[i].duration - n.duration) <= 1 / ppqn);
    assert.equal(actual[i].velocity, Math.round(n.velocity * 127) / 127);
  });
  assert.ok(Math.abs(60000000 / parsed.bpm - 60000000 / p.bpm) <= .5);
});

test('export is deterministic, ignores mix/loop and other selections, and does not mutate the session', () => {
  const { p, c } = fixture(), before = JSON.stringify(p), a = C.exportMidi(p, c.id);
  assert.equal(JSON.stringify(p), before);
  c.notes.reverse(); assert.deepEqual(C.exportMidi(p, c.id), a);
  p.tracks[0].mute = true; p.tracks[1].solo = true; p.tracks[0].gain = 0; p.loop = { start: 0, end: 1 };
  assert.deepEqual(C.exportMidi(p, c.id), a);
  const other = p.tracks[0].clips[1];
  assert.deepEqual(C.parseMidi(C.exportMidi(p, other.id).buffer).groups[0].notes.map(n => n.pitch), [20]);
});

test('missing, multiple, stale, non-piano, empty and malformed selections fail clearly', () => {
  const { p, c } = fixture();
  for (const id of [null, '', 'stale', [c.id], p.tracks[2].clips[0].id]) assert.throws(() => C.exportMidi(p, id), /Select one piano/);
  c.notes = []; assert.throws(() => C.exportMidi(p, c.id), /empty/);
  c.notes = [{ id: C.uid(), beat: 0, duration: 1, pitch: NaN, velocity: .8 }];
  assert.throws(() => C.exportMidi(p, c.id), /Invalid project/);
});

test('same-pitch overlaps fail instead of changing note-off pairing; touching notes work', () => {
  const { p, c } = fixture(); c.notes[0].duration = 1;
  assert.throws(() => C.exportMidi(p, c.id), /Overlapping notes/);
  c.notes[0].duration = 2 / 3; assert.doesNotThrow(() => C.exportMidi(p, c.id));
});

test('reimport at beat zero retains arrangement timing, even beyond the first 64-beat region', () => {
  const { p, c } = fixture(); p.bpm = 120; c.start = 260.125;
  const parsed = C.parseMidi(C.exportMidi(p, c.id).buffer), target = C.appendMidi(C.blank(), parsed, 'melody.mid', 0);
  const notes = target.tracks.flatMap(t => t.clips.flatMap(r => r.notes.map(n => ({ ...n, beat: r.start + n.beat }))));
  assert.equal(notes.length, 3); assert.equal(target.bpm, 120);
  assert.ok(Math.abs(notes[0].beat - c.start - c.notes[0].beat) <= .5 / 9600);
});

test('exportMidiAll creates SMF Type 1 with conductor, piano channel 0, drums channel 9, ignoring audio', () => {
  const p = C.blank();
  p.name = 'Mixed Song';
  p.bpm = 110;
  const audio = C.track('audio', 1);
  audio.clips.push({ id: C.uid(), name: 'Vocals', assetId: 'a1', start: 0, trimStart: 0, trimEnd: 4 });
  const piano = C.track('piano', 2);
  const pr1 = C.region('piano', 0); pr1.length = 4;
  pr1.notes = [{ id: C.uid(), pitch: 60, beat: 0, duration: 1, velocity: .8 }];
  const pr2 = C.region('piano', 8); pr2.length = 4;
  pr2.notes = [{ id: C.uid(), pitch: 64, beat: .5, duration: 1.5, velocity: .7 }];
  piano.clips.push(pr1, pr2);
  const drums = C.track('drums', 3);
  const dr = C.region('drums', 4); dr.length = 4;
  dr.notes = [
    { id: C.uid(), pitch: 36, beat: 0, duration: .25, velocity: .9 },
    { id: C.uid(), pitch: 38, beat: 1, duration: .25, velocity: .85 },
  ];
  drums.clips.push(dr);
  const emptyPiano = C.track('piano', 4);
  emptyPiano.clips.push(C.region('piano', 0));
  p.tracks.push(audio, piano, drums, emptyPiano);

  const bytes = C.exportMidiAll(p);
  const { format, ntrks, ppqn, tracks } = decode(bytes);
  assert.equal(format, 1);
  assert.equal(ntrks, 3); // conductor + piano + drums
  assert.equal(ppqn, 9600);
  // Conductor track: tempo, 4/4, project name, EOT
  assert.equal(tracks[0][0].type, 81);
  assert.equal(tracks[0][1].type, 88);
  assert.equal(Buffer.from(tracks[0][2].data).toString('utf8'), 'Mixed Song');
  // Piano on channel 0
  const pianoNotes = tracks[1].filter(e => e.cmd === 0x90);
  assert.equal(pianoNotes.length, 2);
  assert.ok(pianoNotes.every(e => e.channel === 0));
  // Drums on channel 9
  const drumNotes = tracks[2].filter(e => e.cmd === 0x90);
  assert.equal(drumNotes.length, 2);
  assert.ok(drumNotes.every(e => e.channel === 9));

  // Round-trip via parseMidi + appendMidi
  const parsed = C.parseMidi(bytes.buffer);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[0].kind, 'piano');
  assert.equal(parsed.groups[1].kind, 'drums');
  const reimported = C.appendMidi(C.blank(), parsed, 'mixed.mid', 0);
  assert.equal(reimported.bpm, 110);
  assert.equal(reimported.tracks.length, 2);
  const allPianoNotes = reimported.tracks[0].clips.flatMap(r => r.notes.map(n => ({ ...n, absBeat: r.start + n.beat })));
  assert.deepEqual(allPianoNotes.map(n => [n.pitch, Math.round(n.absBeat * 100) / 100]), [[60, 0], [64, 8.5]]);
  const allDrumNotes = reimported.tracks[1].clips.flatMap(r => r.notes.map(n => ({ ...n, absBeat: r.start + n.beat })));
  assert.deepEqual(allDrumNotes.map(n => [n.pitch, Math.round(n.absBeat * 100) / 100]), [[36, 4], [38, 5]]);
});

test('exportMidiAll rejects empty MIDI projects and same-pitch overlaps', () => {
  const empty = C.blank();
  assert.throws(() => C.exportMidiAll(empty), /No MIDI notes/);
  const t = C.track('piano', 1);
  const r1 = C.region('piano', 0); r1.length = 4;
  r1.notes = [{ id: C.uid(), pitch: 60, beat: 0, duration: 2, velocity: .8 }];
  const r2 = C.region('piano', 1); r2.length = 4;
  r2.notes = [{ id: C.uid(), pitch: 60, beat: 0, duration: 1, velocity: .8 }];
  t.clips.push(r1, r2);
  empty.tracks.push(t);
  assert.throws(() => C.exportMidiAll(empty), /Overlapping notes/);
});
