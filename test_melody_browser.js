/* Run after test_studio_browser.js in the SAME isolated browser/static server.
 * Uses real Basic Pitch weights and AudioWorklet, but synthetic microphone PCM.
 * Never run on the live DAW or a personal browser profile. */
window.melodyTestDone = false;
window.melodyTestError = null;
window.melodyTestRun = (async () => {
  const $ = id => document.getElementById(id), C = StudioCore;
  const assert = (v, m) => { if (!v) throw new Error(m); };
  assert(location.origin === "http://127.0.0.1:18094", "Use isolated port 18094.");
  assert((await fetch("/api/commands")).status === 404, "Use the read-only static server.");
  const wait = async (predicate, ms = 120000) => {
    const until = performance.now() + ms;
    while (!predicate()) {
      assert(performance.now() < until, `Timed out: ${$("status").textContent} / ${$("audio-task-progress").textContent}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const idle = () => wait(() => !document.body.hasAttribute("aria-busy"));
  const click = id => $(id).click();
  const field = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event("change", { bubbles: true })); };
  const draft = async () => {
    await wait(() => $("save-state").textContent === "Draft saved in this browser");
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("simple-daw-studio", 1);
      open.onsuccess = () => {
        const db = open.result, req = db.transaction("drafts").objectStore("drafts").get("current");
        req.onsuccess = () => { db.close(); resolve(req.result); }; req.onerror = () => reject(req.error);
      };
    });
  };
  const passed = [], timings = [];
  await idle();
  click("side-new");
  if ($("confirm-edit").open) { click("confirm-apply"); await wait(() => !document.querySelector(".track-row")); }
  assert(!performance.getEntriesByType("resource").some(r => r.name.includes("/vendor/melody/")),
    "Ordinary editing loaded the optional model.");
  passed.push("No model or worker assets loaded during ordinary editing");
  const samples = C.synth({ length: 8, notes: [60, 64, 67, 72].map((pitch, i) =>
    ({ pitch, beat: i * 2, duration: 1.5, velocity: .85 })) }, "piano", 120);
  const transfer = new DataTransfer();
  transfer.items.add(new File([C.wav([samples, samples], 44100)], "Melody-fixture.wav", { type: "audio/wav" }));
  $("audio-file").files = transfer.files; $("audio-file").dispatchEvent(new Event("change", { bubbles: true }));
  await idle(); field("clip-bar", 5); field("trim-in", .5); field("trim-out", 3.5);
  field("trim-out", .55);
  assert($("extract-melody").disabled && $("melody-eligibility").textContent.includes("0.1"), "Short phrase must explain why extraction is disabled.");
  field("trim-out", 3.5);
  assert(!$("extract-melody").disabled && $("phrase-duration").textContent.includes("3.00"), "Valid phrase must show its selected duration.");
  passed.push("Phrase duration and inline extraction eligibility follow the trim");
  const original = await draft(), originalClip = original.project.tracks[0].clips[0];
  click("extract-melody");
  assert($("audio-task").open && document.activeElement === $("audio-task-cancel"), "Extraction needs a focused cancel dialog.");
  let pulses = 0;
  const pulse = setInterval(() => pulses++, 50), at = performance.now();
  await idle(); clearInterval(pulse);
  timings.push({ phase: "cold", seconds: (performance.now() - at) / 1000, status: $("status").textContent });
  assert(!$("status").classList.contains("error"), $("status").textContent);
  let saved = await draft();
  assert(saved.project.tracks.length === 2, "Real inference did not add a note track.");
  assert(JSON.stringify(saved.project.tracks[0]) === JSON.stringify(original.project.tracks[0]), "Extraction modified original audio.");
  const melody = saved.project.tracks[1], clip = melody.clips[0];
  assert(clip.start === 16 && clip.notes.length > 0, "Notes are not at the trimmed audio's position.");
  assert(clip.notes.some(n => [60, 64, 67, 72].includes(n.pitch)), "Model failed to detect a fixture pitch.");
  assert(pulses > 1, "UI timers did not advance during model inference.");
  assert(JSON.stringify(saved.assets.map(a => [...new Uint8Array(a.bytes)])) ===
    JSON.stringify(original.assets.map(a => [...new Uint8Array(a.bytes)])), "Source bytes changed.");
  passed.push("Real model inference, stereo resampling, trim placement, original bytes, and responsive UI");
  assert(!$("melody-review").hidden && $("melody-result-title").textContent.includes(String(clip.notes.length)), "Result should hand off to editable notes and comparison.");
  assert(document.body.classList.contains("editor-focused"), "A new melody should open the focused note editor.");
  click("editor-focus"); assert(!document.body.classList.contains("editor-focused"), "Back to arrangement must restore the timeline.");
  click("editor-focus"); assert(document.body.classList.contains("editor-focused"), "Focus editor must be reversible.");
  assert(clip.notes.some(n => n.pitch >= +$("octave").value && n.pitch <= +$("octave").value + 24), "Extracted notes must be in the visible octave.");
  const startSource = AudioBufferSourceNode.prototype.start, scheduled = [];
  try {
    AudioBufferSourceNode.prototype.start = function (...args) { scheduled.push({ args, buffer: this.buffer }); return startSource.apply(this, args); };
    click("preview-original"); await wait(() => $("preview-original").getAttribute("aria-pressed") === "true");
    assert(scheduled.at(-1).args[1] === .5 && scheduled.at(-1).args[2] === 3, "Original preview must use the extracted trim.");
    click("preview-melody"); await wait(() => $("preview-melody").getAttribute("aria-pressed") === "true");
    assert($("preview-original").getAttribute("aria-pressed") === "false", "Switching preview must stop the original.");
    const expected = C.synth(clip, "piano", saved.project.bpm), actual = scheduled.at(-1).buffer.getChannelData(0);
    assert(actual.length === expected.length && actual.every((v, i) => v === expected[i]), "Note preview must use the arrangement synth audio.");
    click("stop"); assert($("preview-melody").getAttribute("aria-pressed") === "false", "Transport Stop must stop the preview.");
    const afterListening = await draft();
    assert(JSON.stringify(afterListening.project) === JSON.stringify(saved.project), "Comparison must preserve mix settings and project data.");
  } finally { AudioBufferSourceNode.prototype.start = startSource; }
  passed.push("Result handoff, visible octave, original/notes audio scheduling, isolated comparison, Stop, and unchanged mix");
  click("undo"); assert(document.querySelectorAll(".track-row").length === 1, "Undo did not remove only melody.");
  click("redo"); assert(document.querySelectorAll(".track-row").length === 2, "Redo did not restore melody.");
  passed.push("Extraction undo/redo");
  document.querySelector(".clip.audio").click();
  const warm = performance.now(); click("extract-melody"); await idle();
  assert(!$("status").classList.contains("error"), $("status").textContent);
  timings.push({ phase: "warm", seconds: (performance.now() - warm) / 1000, status: $("status").textContent });
  assert(document.querySelectorAll(".track-row").length === 3, "Repeat inference failed.");
  passed.push("Repeat inference reuses the worker without tensor-disposal failures");
  document.querySelector(".clip.audio").click();
  click("extract-melody"); click("audio-task-cancel"); await idle();
  assert(document.querySelectorAll(".track-row").length === 3, "Cancellation changed arrangement.");
  assert($("status").textContent.startsWith("Cancelled"), "Cancellation did not report its result.");
  passed.push("Cancellation is non-destructive");

  const getMedia = navigator.mediaDevices.getUserMedia;
  const ctx = new AudioContext({ sampleRate: 44100 }); await ctx.resume();
  let mic, oscillator, lateResolve;
  try {
    let requests = 0;
    navigator.mediaDevices.getUserMedia = () => { requests++; return Promise.reject(new DOMException("Test microphone denied", "NotAllowedError")); };
    click("record-voice");
    assert($("audio-task").dataset.state === "ready" && !$("audio-task-start").hidden && requests === 0, "Recording must wait for an explicit Start before opening the microphone.");
    assert(document.activeElement === $("audio-task-start"), "Start should receive focus in recording setup.");
    click("audio-task-cancel"); await idle();
    assert(requests === 0 && document.querySelectorAll(".track-row").length === 3, "Cancelling setup must not access the microphone or edit the project.");
    passed.push("Recording setup, explicit Start, focus, and cancellation before microphone access");
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Test microphone denied", "NotAllowedError"));
    click("record-voice"); click("audio-task-start"); await wait(() => !$("audio-task-error").hidden);
    assert($("status").classList.contains("error") && document.querySelectorAll(".track-row").length === 3,
      "Denied microphone should fail without edits.");
    assert($("audio-task-error").textContent.includes("site settings") && $("audio-task").open, "Microphone error should stay beside the action with recovery guidance.");
    click("audio-task-cancel"); await idle();
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { lateResolve = resolve; });
    click("record-voice"); click("audio-task-start"); await wait(() => lateResolve);
    click("audio-task-cancel"); await idle();
    mic = ctx.createMediaStreamDestination(); const late = mic.stream;
    lateResolve(late); await wait(() => late.getTracks().every(t => t.readyState === "ended"));
    passed.push("Permission denial and cancellation during a pending permission request release the UI and microphone");
    mic = ctx.createMediaStreamDestination(); oscillator = ctx.createOscillator();
    oscillator.frequency.value = 330;
    const gain = ctx.createGain(); gain.gain.value = .15;
    oscillator.connect(gain); gain.connect(mic); oscillator.start();
    navigator.mediaDevices.getUserMedia = async () => mic.stream;
    click("record-voice"); click("audio-task-start"); await wait(() => $("audio-task").dataset.state === "count-in");
    click("audio-task-cancel"); await idle();
    assert(mic.stream.getTracks().every(t => t.readyState === "ended") && document.querySelectorAll(".track-row").length === 3,
      "Discard during count-in must release microphone and leave the arrangement unchanged.");
    gain.disconnect(); mic = ctx.createMediaStreamDestination(); gain.connect(mic);
    passed.push("Discard during count-in releases the microphone without adding a take");
    $("seek").value = 8; $("seek").dispatchEvent(new Event("input", { bubbles: true }));
    click("record-voice"); click("audio-task-start"); await wait(() => $("audio-task").dataset.state === "count-in");
    assert(!$("record-display").hidden && $("audio-task-stop").disabled, "Count-in must be visible and cannot keep an empty take.");
    await wait(() => !$("audio-task-stop").disabled);
    await new Promise(resolve => setTimeout(resolve, 650));
    assert($("record-level").value > .05 && $("record-level-label").textContent === "Signal detected", "Live meter must reflect the synthetic microphone signal.");
    assert($("audio-task").dataset.state === "recording", "Recording must show an explicit active state.");
    click("audio-task-stop"); await idle();
    assert(!$("status").classList.contains("error"), $("status").textContent);
    saved = await draft();
    const recording = saved.project.tracks.at(-1).clips[0];
    assert(recording.start === 8 && recording.trimEnd > .5 && recording.trimEnd < 2, "Recorded timing or placement is wrong.");
    const raw = saved.assets.find(a => a.id === recording.assetId);
    const pcm = await ctx.decodeAudioData(raw.bytes.slice(0));
    assert(pcm.getChannelData(0).some(v => Math.abs(v) > .05), "Captured microphone fixture is silent.");
    assert(mic.stream.getTracks().every(t => t.readyState === "ended"), "Recorder left the microphone active.");
    assert(JSON.stringify(saved.project.tracks[0].clips[0]) === JSON.stringify(originalClip), "Recording changed source region.");
    click("undo"); assert(document.querySelectorAll(".track-row").length === 3, "Recorded take isn't undoable.");
    click("redo"); assert(document.querySelectorAll(".track-row").length === 4, "Recording redo failed.");
    passed.push("Real AudioWorklet count-in, synthetic microphone recording, Stop, timeline placement, mic release, undo/redo");
  } finally {
    navigator.mediaDevices.getUserMedia = getMedia;
    oscillator?.stop(); mic?.stream.getTracks().forEach(t => t.stop()); await ctx.close();
  }
  // Save/reopen and reload exercise the same bundle model for inferred notes and recorded bytes.
  const createURL = URL.createObjectURL, anchorClick = HTMLAnchorElement.prototype.click;
  let portable, reopened;
  try {
    URL.createObjectURL = blob => { portable = blob; return createURL.call(URL, blob); };
    HTMLAnchorElement.prototype.click = function () {};
    const before = await draft();
    click("side-save"); await idle();
    const files = new DataTransfer(); files.items.add(new File([portable], "Melody.simpledaw"));
    $("project-file").files = files.files; $("project-file").dispatchEvent(new Event("change", { bubbles: true }));
    await idle();
    reopened = await draft();
    assert(JSON.stringify(reopened.project) === JSON.stringify(before.project), "Portable round-trip lost notes or recording.");
    assert(reopened.assets.length === 2, "Portable round-trip lost audio assets.");
    sessionStorage.setItem("melody-reload-expected", JSON.stringify(reopened.project));
    passed.push("Portable save/reopen preserves inferred notes, provenance, and microphone audio");
  } finally { URL.createObjectURL = createURL; HTMLAnchorElement.prototype.click = anchorClick; }
  window.melodyBrowserResults = { passed, timings, reloadExpected: reopened.project };
  return { passed: passed.length, checks: passed, timings };
})();
window.melodyTestRun.then(() => { window.melodyTestDone = true; },
  error => { window.melodyTestError = error.message; window.melodyTestDone = true; });
"Started melody browser checks. Wait for window.melodyTestDone, then inspect melodyTestError and melodyBrowserResults.";
