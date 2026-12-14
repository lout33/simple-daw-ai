/* Region editing in a real browser: box select, group drag, scissors, split at the
 * playhead, join, keyboard navigation, and audio that must stay bit-identical
 * through cut and join. Requires agent-browser and the read-only static server at
 * 127.0.0.1:18094 (python3 -m http.server 18094 --bind 127.0.0.1, from this folder).
 * It opens fresh, disposable browsers and a generated WAV; it never touches a real
 * song or draft. The mouse is real everywhere except modifier clicks, which
 * agent-browser cannot hold on a pointer, so those are dispatched as DOM events.
 * Run: node test_region_editing_ui.cjs */
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ORIGIN = 'http://127.0.0.1:18094';
const sleep = seconds => execFileSync('sleep', [String(seconds)]);

function browser(session) {
  const cli = (args, input) => execFileSync('agent-browser', ['--session', session, ...args],
    { encoding: 'utf8', input, maxBuffer: 1 << 26 }).trim();
  return {
    run: (...args) => cli(args),
    evaluate: code => JSON.parse(cli(['eval', '--stdin'], code)),
  };
}

// Page-side helpers, installed once per page load.
const HELPERS = `(() => {
  const rows = () => [...document.querySelectorAll(".track-row")];
  const clip = (track, start) => [...rows()[track].querySelectorAll(".clip")].find(c => Math.abs(+c.dataset.start - start) < 1e-6);
  const modifiers = m => ({ shiftKey: !!m.shift, ctrlKey: !!m.ctrl, metaKey: !!m.meta });
  window.__t = {
    tracks: () => rows().map(row => [...row.querySelectorAll(".clip")]
      .map(c => ({ start: +(+c.dataset.start).toFixed(4), end: +(+c.dataset.end).toFixed(4), selected: c.classList.contains("selected") }))
      .sort((a, b) => a.start - b.start || a.end - b.end)),
    rect: (track, start) => { const c = clip(track, start); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; },
    lane: track => { const r = document.querySelectorAll(".lane")[track].getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; },
    ruler: () => { const r = document.getElementById("ruler").getBoundingClientRect(); return { x: r.x, y: r.y, h: r.height }; },
    click: (track, start, m) => { clip(track, start).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...modifiers(m) })); return true; },
    box: (x0, y0, x1, y1, m) => {
      const target = document.elementFromPoint(x0, y0), at = (x, y) => ({ bubbles: true, clientX: x, clientY: y, pointerId: 7, button: 0, ...modifiers(m) });
      target.dispatchEvent(new PointerEvent("pointerdown", at(x0, y0)));
      window.dispatchEvent(new PointerEvent("pointermove", at((x0 + x1) / 2, (y0 + y1) / 2)));
      window.dispatchEvent(new PointerEvent("pointermove", at(x1, y1)));
      window.dispatchEvent(new PointerEvent("pointerup", at(x1, y1)));
      return true;
    },
    view: () => ({
      top: document.querySelector(".track-row")?.getBoundingClientRect().top,
      status: document.getElementById("status").textContent,
      label: document.getElementById("selection-label").textContent,
      tool: document.body.dataset.tool,
      pressed: document.getElementById("tool-scissors").getAttribute("aria-pressed"),
      move: document.getElementById("move-position").hidden ? null : document.getElementById("move-position").textContent,
      marquee: !!document.querySelector(".marquee"),
      guide: (g => g && { left: g.style.left, blocked: g.classList.contains("blocked") })(document.querySelector(".cut-guide")),
      join: !document.getElementById("join-region").disabled,
      duplicate: document.getElementById("quick-duplicate").textContent,
      remove: document.getElementById("quick-remove").textContent,
      edit: !document.getElementById("edit-region").hidden,
      position: document.getElementById("position").textContent,
      undo: !document.getElementById("undo").disabled,
      redo: !document.getElementById("redo").disabled,
    }),
  };
  return true;
})()`;

// The studio keeps its draft in IndexedDB; this reads back what was actually saved.
const READ_DRAFT = `(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open("simple-daw-studio"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const saved = await new Promise((res, rej) => { const r = db.transaction("drafts").objectStore("drafts").get("current"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  db.close();
  return { project: saved.project, assets: saved.assets.map(a => ({ id: a.id, bytes: a.bytes.byteLength })) };
})()`;

// Imports a small piano/drums/piano arrangement with notes, the way a user opens a session file.
const SEED = `(async () => {
  const C = StudioCore, p = C.blank();
  const note = (pitch, beat, duration) => ({ id: C.uid(), pitch, beat, duration, velocity: .8 });
  const lay = (kind, name, spans) => {
    const t = C.track(kind, p.tracks.length + 1); t.name = name;
    for (const [start, length, notes] of spans) { const r = C.region(kind, start); r.length = length; r.notes = notes; t.clips.push(r); }
    p.tracks.push(t);
  };
  lay("piano", "Keys", [[0, 8, [note(60, 0, 2), note(64, 3, 4), note(67, 6, 2)]], [8, 8, [note(62, 1, 1)]], [16, 8, []]]);
  lay("drums", "Kit", [[0, 4, [note(36, 0, .25), note(38, 2, .25)]], [4, 4, [note(42, 1, .25)]]]);
  lay("piano", "Pad", [[0, 8, [note(48, 0, 8)]]]);
  const data = new DataTransfer();
  data.items.add(new File([JSON.stringify({ ...p, assets: [] })], "region-editing.simpledaw"));
  const input = document.getElementById("project-file");
  input.files = data.files; input.dispatchEvent(new Event("change"));
  while (document.body.hasAttribute("aria-busy")) await new Promise(r => setTimeout(r, 20));
  return true;
})()`;

// Captures every WAV the studio exports so its samples can be compared, and stops the
// download itself: only the bytes matter here.
const WAV_HOOK = `(() => {
  window.__wavs = []; window.__snap = {};
  const create = URL.createObjectURL.bind(URL);
  URL.createObjectURL = blob => { window.__wavs.push(blob); return create(blob); };
  HTMLAnchorElement.prototype.click = function () { if (this.download) return; return Element.prototype.click.call(this); };
  window.__capture = async name => {
    const view = new DataView(await window.__wavs.at(-1).arrayBuffer());
    let at = 12, format = null, data = null;
    while (at + 8 <= view.byteLength) {
      const id = String.fromCharCode(...[0, 1, 2, 3].map(i => view.getUint8(at + i))), size = view.getUint32(at + 4, true);
      if (id === "fmt ") format = { channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true) };
      if (id === "data") { data = new Int16Array(view.buffer.slice(at + 8, at + 8 + size)); break; }
      at += 8 + size + (size & 1);
    }
    window.__snap[name] = data;
    return { name, ...format, samples: data.length, peak: data.reduce((m, v) => Math.max(m, Math.abs(v)), 0) };
  };
  window.__diff = (a, b) => {
    const x = window.__snap[a], y = window.__snap[b];
    let max = 0;
    for (let i = 0; i < Math.max(x.length, y.length); i++) max = Math.max(max, Math.abs((x[i] ?? 0) - (y[i] ?? 0)));
    return { lengthA: x.length, lengthB: y.length, max };
  };
  return true;
})()`;

function arrangementPhase() {
  const { run, evaluate } = browser(`region-edit-${process.pid}`);
  const view = () => evaluate('__t.view()');
  const tracks = () => evaluate('__t.tracks()');
  const layout = () => tracks().map(t => t.map(r => `${r.start}-${r.end}`).join(' '));
  const picked = () => tracks().flatMap((t, i) => t.filter(r => r.selected).map(r => `${i + 1}:${r.start}-${r.end}`));
  const rect = (track, start) => { const r = evaluate(`__t.rect(${track}, ${start})`); assert.ok(r, `No region on track ${track + 1} at beat ${start}`); return r; };
  const lane = track => evaluate(`__t.lane(${track})`);
  const center = r => [r.x + r.w / 2, r.y + r.h / 2];
  const move = (x, y) => run('mouse', 'move', String(Math.round(x)), String(Math.round(y)));
  const clickAt = (x, y) => { move(x, y); run('mouse', 'down'); run('mouse', 'up'); };
  const key = name => run('press', name);
  const modifiedClick = (track, start, mods) => evaluate(`__t.click(${track}, ${start}, ${JSON.stringify(mods)})`);
  const drag = (from, stops) => { move(...from); run('mouse', 'down'); for (const stop of stops) move(...stop); };
  const release = () => run('mouse', 'up');
  const undo = () => run('click', '#undo');
  const seekTo = (beat, px) => { const r = evaluate('__t.ruler()'); clickAt(lane(0).x + beat * px, r.y + r.h / 2); };
  const draft = () => { sleep(.5); return evaluate(READ_DRAFT); };
  const notesOf = clip => clip.notes.map(n => [n.pitch, n.beat, n.duration]);
  const byStart = list => [...list].sort((a, b) => a.start - b.start);
  const base = ['0-8 8-16 16-24', '0-4 4-8', '0-8'];
  try {
    run('open', `${ORIGIN}/studio.html`); run('set', 'viewport', '1440', '900');
    assert.equal(evaluate('(async()=> (await fetch("/api/commands?since=0")).status)()'), 404, 'Use the isolated static origin, never the live DAW');
    evaluate(SEED); evaluate(HELPERS);
    assert.deepEqual(layout(), base);
    const px = rect(0, 0).w / 8;
    assert.equal(px, 32, 'Tests assume the default zoom');
    const row0 = lane(0), row1 = lane(1);

    // 1. Box select. The timeline must not move under the pointer while it selects.
    const top = view().top;
    drag([row0.x + 25 * px, row0.y + 20], [[row0.x + 22 * px, row0.y + 40], [row0.x + 20 * px, row0.y + 60]]);
    assert.equal(view().marquee, true, 'The selection box should be visible while dragging');
    assert.deepEqual(picked(), ['1:16-24']);
    assert.equal(view().top, top, 'Rows moved under the box when it reached a single piano region');
    move(row0.x + 7.3 * px, row1.y + 30);
    assert.deepEqual(picked(), ['1:0-8', '1:8-16', '1:16-24', '2:4-8']);
    assert.equal(view().top, top);
    release();
    let v = view();
    assert.equal(v.marquee, false);
    assert.match(v.label, /^4 regions selected on 2 tracks/);
    assert.deepEqual([v.join, v.edit, v.duplicate, v.remove], [true, false, 'Duplicate 4 regions', 'Remove 4 regions']);

    // 2. Dragging any selected region moves the whole group, and undo restores it.
    let grab = center(rect(0, 8));
    drag(grab, [[grab[0] + 10, grab[1]], [grab[0] + 2 * px, grab[1]]]);
    assert.match(view().move, /^4 regions .*Snapped$/);
    release();
    assert.deepEqual(layout(), ['2-10 10-18 18-26', '0-4 6-10', '0-8']);
    assert.equal(picked().length, 4);
    assert.match(view().status, /^4 regions moved\./);
    undo(); assert.deepEqual(layout(), base);
    run('click', '#redo'); assert.deepEqual(layout(), ['2-10 10-18 18-26', '0-4 6-10', '0-8']);
    undo(); assert.deepEqual(layout(), base);

    // 3. Dragging a region outside the selection moves only that region and selects it.
    key('Escape');
    grab = center(rect(1, 0));
    drag(grab, [[grab[0] + 10, grab[1]], [grab[0] + px, grab[1]]]); release();
    assert.deepEqual(layout(), ['0-8 8-16 16-24', '1-5 4-8', '0-8']);
    assert.deepEqual(picked(), ['2:1-5']);
    undo(); assert.deepEqual(layout(), base);

    // 4. Click selects one; Shift or Ctrl toggles; clicking empty lane space clears.
    key('Escape');
    clickAt(...center(rect(0, 0)));
    assert.deepEqual(picked(), ['1:0-8']);
    modifiedClick(1, 0, { shift: true }); assert.deepEqual(picked(), ['1:0-8', '2:0-4']);
    modifiedClick(0, 0, { shift: true }); assert.deepEqual(picked(), ['2:0-4'], 'Shift-click on a selected region removes it');
    modifiedClick(2, 0, { ctrl: true }); assert.deepEqual(picked(), ['2:0-4', '3:0-8']);
    clickAt(...center(rect(2, 0))); assert.deepEqual(picked(), ['3:0-8'], 'A plain click narrows the selection to one region');
    clickAt(row0.x + 26 * px, lane(0).y + 20); assert.deepEqual(picked(), [], 'Clicking empty space clears the selection');
    clickAt(...center(rect(2, 0)));
    evaluate(`__t.box(${row0.x + 25 * px}, ${lane(0).y + 20}, ${row0.x + 20 * px}, ${lane(0).y + 60}, { shift: true })`);
    assert.deepEqual(picked(), ['1:16-24', '3:0-8'], 'Shift plus a box adds to the selection');
    key('Control+a'); assert.equal(picked().length, 6);
    assert.match(view().label, /^6 regions selected on 3 tracks/);
    key('Escape'); assert.deepEqual(picked(), []);

    // 5. The track number selects a track's regions. A group only lands on tracks of its own kind.
    run('click', '.track-row:nth-child(1) .track-number');
    assert.deepEqual(picked(), ['1:0-8', '1:8-16', '1:16-24']);
    grab = center(rect(0, 16));
    drag(grab, [[grab[0], grab[1] + 20], [grab[0], lane(1).y + 45]]);
    assert.doesNotMatch(view().move, /Track/, 'A piano group must not land on the drum track');
    move(grab[0], lane(2).y + 45);
    assert.match(view().move, /Track 3/);
    release();
    assert.deepEqual(layout(), ['', '0-4 4-8', '0-8 0-8 8-16 16-24']);
    undo(); assert.deepEqual(layout(), base);
    key('Escape'); clickAt(...center(rect(1, 0)));
    grab = center(rect(1, 0));
    drag(grab, [[grab[0], grab[1] - 20], [grab[0], lane(0).y + 45]]);
    assert.doesNotMatch(view().move, /Track/, 'A drum region must not land on a piano track');
    release(); assert.deepEqual(layout(), base);

    // 6. Split at the playhead cuts what is selected, or everything under the playhead.
    key('Escape'); seekTo(5, px);
    assert.equal(view().position, '2.2.00');
    key('Control+e');
    assert.deepEqual(layout(), ['0-5 5-8 8-16 16-24', '0-4 4-5 5-8', '0-5 5-8']);
    assert.deepEqual(picked(), ['1:5-8', '2:5-8', '3:5-8'], 'The new right-hand pieces are selected');
    assert.match(view().status, /^3 regions split at Bar 2 · Beat 2\. Undo restores the originals\.$/);
    let saved = draft().project, keys = byStart(saved.tracks[0].clips);
    assert.deepEqual([keys[0].start, keys[0].length, keys[1].start, keys[1].length], [0, 5, 5, 3]);
    assert.deepEqual(notesOf(keys[0]), [[60, 0, 2], [64, 3, 2]], 'A note held across the cut ends at the cut');
    assert.deepEqual(notesOf(keys[1]), [[64, 0, 2], [67, 1, 2]], 'and restarts in the right piece');
    key('Delete'); assert.deepEqual(layout(), ['0-5 8-16 16-24', '0-4 4-5', '0-5'], 'Delete removes the selected tails');
    undo(); assert.deepEqual(layout(), ['0-5 5-8 8-16 16-24', '0-4 4-5 5-8', '0-5 5-8']);
    undo(); assert.deepEqual(layout(), base);
    key('Escape'); clickAt(...center(rect(0, 0))); key('Control+e');
    assert.deepEqual(layout(), ['0-5 5-8 8-16 16-24', '0-4 4-8', '0-8'], 'Only the selected region is cut');
    undo(); key('Escape'); seekTo(26, px); key('Control+e');
    assert.match(view().status, /^Place the playhead inside the region you want to split\.$/);
    assert.deepEqual(layout(), base);

    // 7. Scissors: a guide follows the pointer, a click cuts, the tool stays until Esc or V.
    key('Escape'); key('c');
    v = view(); assert.deepEqual([v.tool, v.pressed], ['scissors', 'true']);
    const pad = lane(2);
    move(pad.x + 3.5 * px, pad.y + 45);
    assert.deepEqual(view().guide, { left: `${3.5 * px}px`, blocked: false });
    move(pad.x + .1 * px, pad.y + 45);
    assert.equal(view().guide.blocked, true, 'A cut at the very edge is shown as blocked');
    clickAt(pad.x + 3.5 * px, pad.y + 45);
    assert.deepEqual(layout(), ['0-8 8-16 16-24', '0-4 4-8', '0-3.5 3.5-8']);
    assert.deepEqual(picked(), ['3:3.5-8']);
    assert.equal(view().tool, 'scissors', 'The scissors stay active for the next cut');
    key('Escape'); assert.equal(view().tool, 'pointer');
    undo(); assert.deepEqual(layout(), base);
    key('Escape'); clickAt(...center(rect(0, 0))); modifiedClick(2, 0, { shift: true });
    assert.deepEqual(picked(), ['1:0-8', '3:0-8']);
    key('c'); clickAt(lane(0).x + 4 * px, rect(0, 0).y + 30);
    assert.deepEqual(layout(), ['0-4 4-8 8-16 16-24', '0-4 4-8', '0-4 4-8'], 'A scissors click cuts every selected region it crosses');
    assert.deepEqual(picked(), ['1:4-8', '3:4-8']);
    key('v');

    // 8. Join: notes survive, each track joins on its own, and regions on different tracks are refused.
    key('Escape'); clickAt(...center(rect(0, 0))); modifiedClick(0, 4, { shift: true });
    assert.equal(view().join, true);
    key('Control+j');
    assert.deepEqual(layout(), ['0-8 8-16 16-24', '0-4 4-8', '0-4 4-8']);
    assert.match(view().status, /^Joined 2 regions into one\. Undo restores the originals\.$/);
    assert.deepEqual(notesOf(byStart(draft().project.tracks[0].clips)[0]), [[60, 0, 2], [64, 3, 1], [64, 4, 3], [67, 6, 2]]);
    undo(); assert.deepEqual(layout(), ['0-4 4-8 8-16 16-24', '0-4 4-8', '0-4 4-8']);
    undo(); assert.deepEqual(layout(), base);
    key('Escape'); clickAt(...center(rect(0, 0))); modifiedClick(1, 0, { shift: true });
    key('Control+j');
    assert.match(view().status, /two or more regions on the same track/);
    assert.deepEqual(layout(), base);

    // 9. Keyboard: arrows move between regions, Shift extends, Alt nudges or changes track.
    key('Escape'); clickAt(...center(rect(0, 0)));
    for (const [press, expected] of [
      ['ArrowDown', ['2:0-4']], ['ArrowRight', ['2:4-8']], ['ArrowDown', ['3:0-8']], ['ArrowUp', ['2:0-4']],
      ['ArrowUp', ['1:0-8']], ['Shift+ArrowRight', ['1:0-8', '1:8-16']],
    ]) { key(press); assert.deepEqual(picked(), expected, press); }
    key('Alt+ArrowRight');
    assert.deepEqual(layout(), ['0.25-8.25 8.25-16.25 16-24', '0-4 4-8', '0-8']);
    key('Alt+ArrowLeft'); assert.deepEqual(layout(), base);
    key('Alt+ArrowDown');
    assert.deepEqual(layout(), ['16-24', '0-4 4-8', '0-8 0-8 8-16'], 'Alt+Down skips the drum track to the next piano track');
    undo(); assert.deepEqual(layout(), base);
    key('Alt+ArrowUp');
    assert.match(view().status, /^No track of the same type above to move to\.$/);
    key('Escape'); key('Control+a'); key('Control+d');
    assert.deepEqual(layout(), ['0-8 8-16 16-24 24-32 32-40 40-48', '0-4 4-8 24-28 28-32', '0-8 24-32']);
    assert.equal(picked().length, 6, 'The copies become the selection');
    undo(); assert.deepEqual(layout(), base);
    key('Control+a'); key('Delete'); assert.deepEqual(layout(), ['', '', '']);
    undo(); assert.deepEqual(layout(), base);
    assert.equal(run('errors'), '', 'Browser reported runtime errors');
  } finally { run('close'); }
}

function audioPhase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-daw-regions-'));
  const wav = path.join(dir, 'sweep.wav');
  // Four seconds of a rising tone, so every part of the file is different.
  const rate = 44100, count = rate * 4, file = Buffer.alloc(44 + count * 2);
  file.write('RIFF', 0); file.writeUInt32LE(36 + count * 2, 4); file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22); file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28); file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) file.writeInt16LE(Math.round(Math.sin(2 * Math.PI * (220 + 110 * i / rate) * i / rate) * .4 * 32767), 44 + i * 2);
  fs.writeFileSync(wav, file);
  const { run, evaluate } = browser(`region-edit-audio-${process.pid}`);
  const tracks = () => evaluate('__t.tracks()');
  const layout = () => tracks()[0].map(r => `${r.start}-${r.end}`).join(' ');
  const rect = start => evaluate(`__t.rect(0, ${start})`);
  const move = (x, y) => run('mouse', 'move', String(Math.round(x)), String(Math.round(y)));
  const clickAt = (x, y) => { move(x, y); run('mouse', 'down'); run('mouse', 'up'); };
  const exportMix = name => {
    const before = evaluate('window.__wavs.length');
    run('click', '#export-wav'); run('wait', '--fn', `window.__wavs.length === ${before + 1}`);
    return evaluate(`window.__capture(${JSON.stringify(name)})`);
  };
  const differ = (a, b) => evaluate(`window.__diff(${JSON.stringify(a)}, ${JSON.stringify(b)})`);
  const status = () => evaluate('document.getElementById("status").textContent');
  const cutAt = (beats, px) => {
    run('press', 'c');
    for (const beat of beats) { const lane = evaluate('__t.lane(0)'); clickAt(lane.x + beat * px, lane.y + 45); }
    run('press', 'v');
  };
  try {
    run('open', `${ORIGIN}/studio.html`); run('set', 'viewport', '1440', '900');
    assert.equal(evaluate('(async()=> (await fetch("/api/commands?since=0")).status)()'), 404, 'Use the isolated static origin, never the live DAW');
    evaluate(HELPERS); evaluate(WAV_HOOK);
    run('upload', '#audio-file', wav); run('wait', '.clip.audio');
    assert.equal(layout(), '0-8');
    const px = rect(0).w / 8;
    const whole = exportMix('whole');
    assert.deepEqual([whole.channels, whole.rate, whole.bits], [2, 44100, 16]);
    assert.ok(whole.peak > 5000, 'The imported tone should be audible in the export');

    // Cutting changes only where playback starts and stops, never the sound.
    cutAt([2, 6], px);
    assert.equal(layout(), '0-2 2-6 6-8');
    exportMix('cut');
    assert.equal(differ('whole', 'cut').max, 0, 'Cutting audio changed the exported sound');

    // Neighbouring cuts of one file join back without a new file.
    run('click', '.track-row:nth-child(1) .track-number'); run('press', 'Control+j');
    assert.equal(layout(), '0-8');
    assert.match(status(), /^Joined 3 regions into one\. Undo restores the originals\.$/, 'A direct join must not render a new file');
    exportMix('joined');
    assert.equal(differ('whole', 'joined').max, 0, 'Joining neighbouring cuts changed the exported sound');
    assert.equal(differ('whole', 'joined').lengthA, differ('whole', 'joined').lengthB);

    // Cut, remove the middle, then join across the gap: this renders one new file.
    cutAt([2, 6], px);
    clickAt(...(r => [r.x + r.w / 2, r.y + r.h / 2])(rect(2)));
    run('press', 'Delete');
    assert.equal(layout(), '0-2 6-8');
    exportMix('gap');
    run('click', '.track-row:nth-child(1) .track-number'); run('press', 'Control+j');
    run('wait', '--fn', 'document.getElementById("status").textContent.includes("rendered into a new file")');
    assert.equal(layout(), '0-8');
    assert.equal(evaluate('document.body.hasAttribute("aria-busy")'), false, 'The studio must be usable again after the render');
    const rendered = exportMix('rendered');
    assert.ok(differ('gap', 'rendered').max <= 1, `Rendered join differs from the gap it replaced by ${differ('gap', 'rendered').max}/32768`);
    run('click', '#undo');
    assert.equal(layout(), '0-2 6-8');
    exportMix('undone'); assert.equal(differ('gap', 'undone').max, 0, 'Undo did not restore the separate regions exactly');
    run('click', '#redo');
    assert.equal(layout(), '0-8');
    exportMix('redone'); assert.equal(differ('rendered', 'redone').max, 0, 'Redo lost the rendered audio');
    assert.equal(rendered.samples, whole.samples);

    // The saved draft carries the rendered file, so it survives a reload.
    sleep(.5);
    const saved = evaluate(READ_DRAFT), clip = saved.project.tracks[0].clips[0];
    assert.equal(saved.project.tracks[0].clips.length, 1);
    const asset = saved.assets.find(a => a.id === clip.assetId);
    assert.ok(asset && asset.bytes > 300000, 'The joined region must reference audio stored in the draft');
    assert.equal(run('errors'), '', 'Browser reported runtime errors');
  } finally { run('close'); fs.rmSync(dir, { recursive: true, force: true }); }
}

try {
  arrangementPhase();
  audioPhase();
  console.log('PASS: real-pointer box select without layout shift, group drag and cross-track moves (kind rules), Shift/Ctrl toggles, track select, split at playhead with held notes, scissors with guide and group cut, join with notes and refusals, keyboard navigation/nudge/duplicate/delete with undo; audio cut, direct join and rendered join keep the exported WAV identical through undo/redo and the saved draft.');
} catch (error) { console.error(error); process.exitCode = 1; }
