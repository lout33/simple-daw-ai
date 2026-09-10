/* Evaluate in a task-owned browser tab at http://127.0.0.1:18096/studio.html,
 * served by a read-only static server. Click Return to start first to unlock
 * audio. Replaces only this isolated origin's disposable test arrangement. */
(async () => {
  const $ = id => document.getElementById(id), C = StudioCore;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  assert(location.origin === "http://127.0.0.1:18096", "Use the isolated test origin.");
  assert((await fetch("/api/commands?since=0")).status === 404, "Use a read-only server.");
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const upload = async (id, file) => {
    const transfer = new DataTransfer(); transfer.items.add(file);
    $(id).files = transfer.files; $(id).dispatchEvent(new Event("change"));
    for (let i = 0; i < 100 && document.body.hasAttribute("aria-busy"); i++) await sleep(20);
    assert(!document.body.hasAttribute("aria-busy"), "Import timed out.");
    assert(!$("status").classList.contains("error"), $("status").textContent);
  };
  const session = p => upload("project-file", new File([JSON.stringify({ ...p, assets: [] })], "test.simpledaw"));
  await session(C.blank());
  const vlq = n => { const b = [n & 127]; while (n >>= 7) b.unshift((n & 127) | 128); return b; };
  const events = [];
  for (let i = 0; i < 2400; i++) events.push(...vlq(i ? 24 : 0), 144, 48 + i % 24, 90,
    ...vlq(24), 128, 48 + i % 24, 0);
  events.push(0, 255, 47, 0);
  const n = events.length;
  const bytes = new Uint8Array([77,84,104,100,0,0,0,6,0,0,0,1,0,96,77,84,114,107,
    (n >>> 24) & 255,(n >>> 16) & 255,(n >>> 8) & 255,n & 255,...events]);
  await upload("midi-file", new File([bytes], "long-test.mid", { type: "audio/midi" }));
  const start = AudioBufferSourceNode.prototype.start;
  let calls = [], clicked = 0;
  AudioBufferSourceNode.prototype.start = function (...args) {
    calls.push({ ms: performance.now() - clicked, at: args[0], now: this.context.currentTime, length: this.buffer.length });
    return start.apply(this, args);
  };
  try {
    clicked = performance.now(); $("play").click(); await sleep(1000);
    assert(calls.length >= 4, "Playback did not continue scheduling.");
    assert(calls[0].ms < 250, `Startup took ${calls[0].ms} ms.`);
    assert(calls.every(c => c.length <= 11026), "Playback rendered a whole MIDI region.");
    assert(calls.every(c => c.at >= c.now), "Audio was scheduled late.");
    const startupMs = calls[0].ms;
    $("play").click(); const count = calls.length; await sleep(400);
    assert(calls.length === count, "Pause kept scheduling.");
    $("seek").value = 100; $("seek").dispatchEvent(new Event("input"));
    calls = []; clicked = performance.now(); $("play").click(); await sleep(100);
    assert(calls.length && calls[0].ms < 250, "Seeking did not start promptly.");
    $("stop").click(); $("play").click(); $("stop").click(); await sleep(100);
    assert(!$("play").classList.contains("playing"), "Stop did not cancel startup.");
    const p = C.blank(); p.bpm = 120; p.loop = { start: .25, end: 1.25 };
    p.tracks = [{ id: "t", name: "Loop", kind: "piano", gain: .5, mute: false, solo: false,
      clips: [{ id: "c", name: "Sustain", start: 0, length: 2,
        notes: [{ id: "n", beat: 0, duration: 2, pitch: 60, velocity: .7 }] }] }];
    await session(p);
    if ($("loop").getAttribute("aria-pressed") !== "true") $("loop").click();
    calls = []; clicked = performance.now(); $("play").click(); await sleep(1600);
    assert(calls.length >= 7, "Loop did not repeat.");
    assert(calls.every((c, i) => c.at >= c.now && (!i || Math.abs(c.at - calls[i-1].at - .25) < 1e-8)),
      "Loop windows have a gap, overlap, or late start.");
    return { startupMs, checks: ["long MIDI", "bounded synthesis", "pause", "seek", "cancel startup", "loop continuity"] };
  } finally { $("stop").click(); AudioBufferSourceNode.prototype.start = start; }
})();
