// Run in a fresh isolated localhost workspace.html#midi-test tab.
// Tests Piano/Drums track creation, Piano Roll & Drum Grid editing, timeline resize/split/join,
// .mid export & import, mixed Audio+MIDI playback & WAV export, cycle recording over MIDI backing,
// server save/reopen round-trip, and window.workspaceAgent MIDI APIs.
(async () => {
  if (location.hash !== "#midi-test" || project.tracks.length || folder || dirty || recording) {
    throw Error("Use a fresh workspace.html#midi-test tab");
  }
  const checks = [];
  const check = (ok, name) => {
    if (!ok) throw Error(name + " | notice=" + $("notice").textContent);
    checks.push(name);
  };

  const prevMidiH = localStorage.getItem("simple-daw-midi-height");
  const origPrompt = window.prompt;
  const origGUM = navigator.mediaDevices.getUserMedia;
  const streams = [];
  ctx = new AudioContext();
  navigator.mediaDevices.getUserMedia = async () => {
    const src = ctx.createOscillator();
    const sink = ctx.createMediaStreamDestination();
    const g = ctx.createGain();
    g.gain.value = 0.12;
    src.connect(g).connect(sink);
    src.start();
    streams.push(sink.stream);
    return sink.stream;
  };

  function ptr(el, type, x, y) {
    el.dispatchEvent(new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
      pointerId: 1,
    }));
  }

  try {
    // 1. Create Piano track -> opens Piano Roll drawer
    $("addPiano").click();
    check(project.tracks.length === 1 && project.tracks[0].kind === "piano", "create piano track");
    check(!$("midiPane").hidden && !$("pianoRollWrap").hidden && $("drumRollWrap").hidden, "piano roll opens");
    check(!$("editMidi").hidden && $("editMidi").getAttribute("aria-expanded") === "true", "footer Notes button active");

    const pianoClip = () => project.tracks[0].clips[0];
    check(pianoClip().length === 8, "default piano clip 8 beats");

    // 2. Add two notes via Piano Roll canvas clicks (beat 0 C4=60, beat 1 E4=64)
    const canvas = $("pianoCanvas");
    const scroll = $("pianoScroll");
    const KEY_W = 52, BEAT_W = 68, ROW_H = 18, TOP_BAR_H = 20;
    const clickCell = (beat, pitch) => {
      const targetTop = TOP_BAR_H + (127 - pitch) * ROW_H - 90;
      scroll.scrollTop = Math.max(0, targetTop);
      const rect = canvas.getBoundingClientRect();
      const x = rect.left + KEY_W + (beat + 0.1) * BEAT_W;
      const y = rect.top + TOP_BAR_H + (127 - pitch) * ROW_H + 9;
      ptr(canvas, "pointerdown", x, y);
      ptr(canvas, "pointerup", x, y);
    };
    clickCell(0, 60);
    clickCell(1, 64);
    check(pianoClip().notes.length === 2, "canvas clicks add 2 notes");
    check(pianoClip().notes[0].pitch === 60 && pianoClip().notes[1].pitch === 64, "notes have expected pitches");

    // 3. Drag second note horizontally + vertically on canvas, verify 1 undo restores
    const rect = canvas.getBoundingClientRect();
    const n2x = rect.left + KEY_W + 1.1 * BEAT_W;
    const n2y = rect.top + TOP_BAR_H + (127 - 64) * ROW_H + 9;
    const cap = canvas.setPointerCapture, rel = canvas.releasePointerCapture;
    canvas.setPointerCapture = canvas.releasePointerCapture = () => {};
    try {
      ptr(canvas, "pointerdown", n2x, n2y);
      ptr(canvas, "pointermove", n2x + BEAT_W, n2y - 3 * ROW_H); // +1 beat, +3 semitones -> beat 2, pitch 67 (G4)
      ptr(canvas, "pointerup", n2x + BEAT_W, n2y - 3 * ROW_H);
    } finally {
      canvas.setPointerCapture = cap;
      canvas.releasePointerCapture = rel;
    }
    check(pianoClip().notes[1].pitch === 67 && Math.abs(pianoClip().notes[1].beat - 2) < 0.01, "drag moves note pitch & beat");
    $("undo").click();
    check(pianoClip().notes[1].pitch === 64 && Math.abs(pianoClip().notes[1].beat - 1) < 0.01, "undo restores dragged note");
    $("redo").click();
    check(pianoClip().notes[1].pitch === 67, "redo reapplies dragged note");

    // 3b. Drag right edge of note 2 on canvas to resize its duration
    // Note 2 is currently beat 2, dur 0.25 (width 17px >= 12px), pitch 67 -> rightPx = KEY_W + 2.25 * BEAT_W
    scroll.scrollTop = Math.max(0, TOP_BAR_H + (127 - 67) * ROW_H - 90);
    const resizeRect = canvas.getBoundingClientRect();
    const rEdgeX = resizeRect.left + KEY_W + 2.25 * BEAT_W - 2;
    const rEdgeY = resizeRect.top + TOP_BAR_H + (127 - 67) * ROW_H + 9;
    canvas.setPointerCapture = canvas.releasePointerCapture = () => {};
    try {
      ptr(canvas, "pointerdown", rEdgeX, rEdgeY);
      ptr(canvas, "pointermove", rEdgeX + 0.5 * BEAT_W, rEdgeY);
      ptr(canvas, "pointerup", rEdgeX + 0.5 * BEAT_W, rEdgeY);
    } finally {
      canvas.setPointerCapture = cap;
      canvas.releasePointerCapture = rel;
    }
    check(Math.abs(pianoClip().notes[1].duration - 0.75) < 0.01, "drag note right edge resizes duration");
    $("undo").click();
    check(Math.abs(pianoClip().notes[1].duration - 0.25) < 0.01, "undo restores note duration");

    // 4. Backspace inside #midiPane deletes only selected note, NOT the clip
    canvas.focus();
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    check(project.tracks[0].clips.length === 1 && pianoClip().notes.length === 1, "Backspace in MIDI pane deletes only note");
    $("undo").click();
    check(pianoClip().notes.length === 2, "undo restores deleted note");

    // 5. Edit note via inspector controls (#midiNoteDur)
    const n2 = pianoClip().notes[1];
    window.workspaceMidi.setSelectedNote(n2.id);
    $("midiNoteDur").value = "1.5";
    $("midiNoteDur").dispatchEvent(new Event("change", { bubbles: true }));
    check(Math.abs(pianoClip().notes[1].duration - 1.5) < 0.01, "note duration field updates note");

    // 6. Create Drums track -> switches drawer to 16-step Drum Grid
    $("addDrums").click();
    check(project.tracks.length === 2 && project.tracks[1].kind === "drums", "create drums track");
    check(!$("drumRollWrap").hidden && $("pianoRollWrap").hidden && !$("midiPager").hidden, "drum grid visible");
    const stepButtons = () => $("drumGrid").querySelectorAll(".drum-step");
    check(stepButtons().length === 64, "4 drum rows x 16 steps");
    stepButtons()[0].click(); // Kick beat 0
    stepButtons()[16 + 4].click(); // Snare beat 1
    const drumClip = project.tracks[1].clips[0];
    check(drumClip.notes.length === 2 && drumClip.notes[0].pitch === 36 && drumClip.notes[1].pitch === 38, "drum step grid toggles hits");

    // 7. Change BPM -> duration updates + Undo restores
    const dur120 = duration;
    $("bpm").value = "60";
    $("bpm").dispatchEvent(new Event("change", { bubbles: true }));
    check(project.bpm === 60 && Math.abs(duration - dur120 * 2) < 0.05, "BPM scales duration");
    $("undo").click();
    check(project.bpm === 120 && Math.abs(duration - dur120) < 0.05, "undo restores BPM");

    // 8. Timeline right-edge resize, split, and join on piano clip
    const pClipId = project.tracks[0].clips[0].id;
    select(pClipId);
    const pEl = $(pClipId);
    const pEdge = pEl.querySelector('i[data-edge="end"]');
    const pBox = pEdge.getBoundingClientRect();
    const mCap = main.setPointerCapture, mRel = main.releasePointerCapture;
    main.setPointerCapture = main.releasePointerCapture = () => {};
    try {
      ptr(pEdge, "pointerdown", pBox.left + 2, pBox.top + 10);
      ptr(main, "pointermove", pBox.left + 2 + Math.round(seconds(4) * scale), pBox.top + 10);
      ptr(main, "pointerup", pBox.left + 2 + Math.round(seconds(4) * scale), pBox.top + 10);
    } finally {
      main.setPointerCapture = mCap;
      main.releasePointerCapture = mRel;
    }
    check(project.tracks[0].clips[0].length === 12, "timeline edge drag resizes MIDI clip to 12 beats");
    $("undo").click();
    check(project.tracks[0].clips[0].length === 8, "undo restores MIDI clip length");

    // Split piano clip at 1.0s (beat 2) then select both pieces and Join
    seek(seconds(2));
    $("cut").click();
    check(project.tracks[0].clips.length === 2, "split cuts MIDI clip into 2");
    selectMany(project.tracks[0].clips.map(c => c.id));
    check(!$("joinClips").hidden, "Join button visible for 2 MIDI clips");
    $("joinClips").click();
    check(project.tracks[0].clips.length === 1 && project.tracks[0].clips[0].notes.length === 2, "Join merges MIDI clips cleanly");

    // 9. Export single piano clip & all MIDI tracks -> reimport via load([midFile])
    const singleBytes = window.workspaceAgent.exportMidi(project.tracks[0].clips[0].id);
    const allBytes = window.workspaceAgent.exportMidi(null);
    check(singleBytes instanceof Uint8Array && allBytes instanceof Uint8Array, "agent exportMidi returns SMF bytes");
    const parsedAll = C.parseMidi(allBytes.buffer);
    check(parsedAll.groups.length === 2 && parsedAll.groups[0].kind === "piano" && parsedAll.groups[1].kind === "drums", "Type 1 .mid contains both piano & drums");

    await load([new File([allBytes], "roundtrip.mid", { type: "audio/midi" })]);
    check(project.tracks.length === 4, "importing .mid adds 2 MIDI tracks");
    check(project.tracks[2].kind === "piano" && project.tracks[3].kind === "drums", "imported tracks keep piano/drums kinds");
    $("undo").click();
    check(project.tracks.length === 2, "undo removes MIDI import cleanly");

    // 10. Mixed Audio + MIDI playback, WAV export, and recording safety + cycle recording
    const sr = ctx.sampleRate;
    const pcm = new Float32Array(2 * sr);
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.2 * Math.sin(2 * Math.PI * 330 * (i / sr));
    await load([new File([C.wav([pcm], sr)], "lead.wav")]);
    check(project.tracks.length === 3 && project.tracks[2].kind === "audio", "added audio track alongside MIDI");

    $("play").click();
    check(running && voices.length >= 3, "mixed Audio+MIDI playback runs");
    $("play").click();
    check(!running && !voices.length, "playback stops cleanly");

    const wavBlob = await mixWav(project, null);
    check(wavBlob.size > 44100, "mixed Audio+MIDI WAV export produces non-empty WAV");

    // Recording on a MIDI track must refuse without touching mic
    select(null, project.tracks[0].id);
    await toggleRecord();
    check(!recording && !streams.length && $("notice").textContent.includes("audio track"), "record refuses MIDI track");

    // Cycle recording on Audio track with MIDI backing
    const recTrack = project.tracks[2];
    select(null, recTrack.id);
    setLoop({ start: 0, end: 0.4 }, true);
    const cyc = toggleRecord();
    const limit = performance.now() + 5000;
    while ((!recording || !recording.started || recording.captured < recording.passFrames * 1.2) && performance.now() < limit) {
      await new Promise(r => setTimeout(r, 15));
    }
    const backData = recording?.backing?.buffer?.getChannelData(0);
    let backPeak = 0;
    if (backData) for (let i = 0; i < backData.length; i++) backPeak = Math.max(backPeak, Math.abs(backData[i]));
    check(recording?.backing?.loop === true && recording.backing.buffer.length === recording.passFrames && backPeak > 0.01, "cycle recording renders MIDI backing tracks");
    await toggleRecord();
    await cyc;
    check(!recording && recTrack.clips.length >= 1, "cycle recording completes with MIDI backing");

    // 11. window.workspaceAgent MIDI methods
    const pClip = project.tracks[0].clips[0];
    select(pClip.id);
    const sel = window.workspaceAgent.selection();
    check(sel && sel.kind === "piano" && sel.notes.length === 2, "agent selection() returns MIDI clip & notes");
    let proposeErr = false;
    try { await window.workspaceAgent.propose({ id: sel.id, revision: sel.revision, levelDb: -3 }); } catch { proposeErr = true; }
    check(proposeErr, "agent propose() refuses MIDI clip");

    const setRes = window.workspaceAgent.setNotes({
      id: pClip.id,
      revision: sel.revision,
      length: 4,
      notes: [{ pitch: 72, beat: 0, duration: 1, velocity: 0.9 }],
    });
    check(setRes.count === 1 && project.tracks[0].clips[0].notes[0].pitch === 72, "agent setNotes updates MIDI notes");
    const appRes = window.workspaceAgent.apply({
      op: "addNote",
      args: { track: 1, clip: 1, pitch: 76, beat: 1, duration: 1, velocity: 0.85 },
    });
    check(appRes.tracks === 3 && project.tracks[0].clips[0].notes.length === 2, "agent apply() adds MIDI note");

    // 11b. Piano Roll sticky ruler, playhead tracking (paused / playing / preview / out-of-range), and Drum Grid playhead
    const waitMs = ms => new Promise(r => setTimeout(r, ms));
    select(project.tracks[0].clips[0].id);
    window.workspaceMidi.open();
    scroll.scrollTop = Math.max(0, TOP_BAR_H + (127 - 60) * ROW_H - 90);
    await new Promise(r => requestAnimationFrame(r));
    const rulerEl = $("pianoRuler");
    const phEl = $("pianoPlayhead");
    const phCapEl = $("pianoPlayheadCap");
    check(Math.abs(rulerEl.getBoundingClientRect().top - scroll.getBoundingClientRect().top) <= 1, "piano ruler stays sticky when scrolled vertically");

    const rRect = rulerEl.getBoundingClientRect();
    const rCap = rulerEl.setPointerCapture, rRel = rulerEl.releasePointerCapture;
    rulerEl.setPointerCapture = rulerEl.releasePointerCapture = () => {};
    try {
      ptr(rulerEl, "pointerdown", rRect.left + KEY_W + 2 * BEAT_W, rRect.top + 10);
      ptr(rulerEl, "pointerup", rRect.left + KEY_W + 2 * BEAT_W, rRect.top + 10);
    } finally {
      rulerEl.setPointerCapture = rCap;
      rulerEl.releasePointerCapture = rRel;
    }
    check(Math.abs(now() - seconds(2)) < 0.02, "clicking piano ruler seeks transport to beat 2");
    check(!phEl.hidden && !phCapEl.hidden, "piano playhead & cap visible when paused inside clip");
    check(Math.abs(Number(phEl.dataset.beat) - 2) < 0.02 && phEl.dataset.mode === "paused", "piano playhead shows paused beat 2");
    const phX = parseFloat((phEl.style.transform.match(/translateX\(([^p]+)px\)/) || [])[1]);
    check(Math.abs(phX - (KEY_W + 2 * BEAT_W)) < 0.5, "piano playhead transform aligns with beat 2");

    // Expand piano clip temporarily so horizontal scrollLeft is exercised during playback
    $("midiBars").value = "8";
    $("midiBars").dispatchEvent(new Event("change", { bubbles: true }));
    scroll.scrollLeft = 150;
    const lockedScrollX = scroll.scrollLeft;
    seek(seconds(1));
    $("play").click();
    const deadlinePlay = performance.now() + 1500;
    while (performance.now() < deadlinePlay && Number(phEl.dataset.beat) <= 1.05) {
      await waitMs(25);
    }
    check(phEl.dataset.mode === "playing" && Number(phEl.dataset.beat) > 1.05, "piano playhead advances during playback");
    check(scroll.scrollLeft === lockedScrollX && lockedScrollX > 0, "playback does not override piano roll horizontal scroll");
    $("play").click();
    $("undo").click();
    scroll.scrollLeft = 0;

    // Piano preview mode playhead
    seek(0);
    $("midiPreview").click();
    await new Promise(r => requestAnimationFrame(r));
    check(phEl.classList.contains("preview") && phCapEl.classList.contains("preview") && phEl.dataset.mode === "preview", "piano preview activates preview playhead");
    const bStart = Number(phEl.dataset.beat);
    const deadlinePrev = performance.now() + 1500;
    while (performance.now() < deadlinePrev && Number(phEl.dataset.beat) <= bStart + 0.05) {
      await waitMs(25);
    }
    check(Number(phEl.dataset.beat) > bStart + 0.05, "piano preview playhead advances");
    $("midiPreview").click();
    check(!phEl.classList.contains("preview") && !phCapEl.classList.contains("preview") && phEl.dataset.mode === "paused", "stopping piano preview clears preview playhead");

    // Playhead outside shifted clip hides indicator
    change(next => { next.tracks[0].clips[0].start = 4; });
    seek(0);
    check(phEl.hidden && phCapEl.hidden, "piano playhead hides when transport is outside clip");
    $("undo").click();

    // Drum Grid step seek, playback step highlight, and preview playhead
    select(project.tracks[1].clips[0].id);
    await new Promise(r => requestAnimationFrame(r));
    const step4Head = $("drumGrid").querySelector('.drum-head span[data-step="4"]');
    step4Head.click();
    const drumPh = $("drumPlayhead");
    check(Math.abs(now() - seconds(1)) < 0.02, "clicking drum ruler step 4 seeks to beat 1");
    check(drumPh && !drumPh.hidden && drumPh.dataset.step === "4" && step4Head.classList.contains("is-cursor"), "drum playhead shows paused cursor on step 4");

    $("play").click();
    const deadlineDrumPlay = performance.now() + 1500;
    while (performance.now() < deadlineDrumPlay && Number(drumPh.dataset.step) <= 4) {
      await waitMs(25);
    }
    check(!drumPh.hidden && drumPh.dataset.mode === "playing" && Number(drumPh.dataset.step) > 4, "drum playhead advances across steps during playback");
    check($("drumGrid").querySelectorAll(".drum-step.is-playing").length === 4, "drum grid highlights active step column during playback");
    $("play").click();

    seek(0);
    $("midiPreview").click();
    const deadlineDrumPrev = performance.now() + 1500;
    while (performance.now() < deadlineDrumPrev && Number(drumPh.dataset.step) < 1) {
      await waitMs(25);
    }
    check(!drumPh.hidden && drumPh.classList.contains("preview") && drumPh.dataset.mode === "preview" && Number(drumPh.dataset.step) >= 1, "drum preview advances preview playhead");
    $("midiPreview").click();
    check(!drumPh.classList.contains("preview"), "stopping drum preview clears preview class");

    // 12. Server save & reopen round-trip if projectShelf available
    if (window.projectShelf) {
      const label = "MIDI Mix " + C.uid().slice(0, 6);
      window.prompt = () => label;
      await saveProject();
      check(folder?.name === label && !dirty, "server save succeeds with mixed Audio+MIDI");
      const savedDir = folder;
      await replaceProject(false);
      check(!project.tracks.length, "new project clears tracks");
      await replaceProject(true, savedDir);
      check(project.tracks.length === 3 && project.tracks[0].kind === "piano" && project.tracks[1].kind === "drums", "server reopen restores MIDI+Audio");
      check(project.tracks[0].clips[0].notes.length === 2 && project.tracks[1].clips[0].notes.length === 2, "reopen preserves notes");
    }

    return checks;
  } finally {
    window.workspaceMidi?.close?.();
    window.prompt = origPrompt;
    navigator.mediaDevices.getUserMedia = origGUM;
    if (recording) recording.controller.abort();
    streams.forEach(s => s.getTracks().forEach(t => t.stop()));
    if (prevMidiH === null) localStorage.removeItem("simple-daw-midi-height");
    else localStorage.setItem("simple-daw-midi-height", prevMidiH);
  }
})();
