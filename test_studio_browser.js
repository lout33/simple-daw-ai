/* Run with agent-browser eval --stdin in a FRESH, isolated browser at
 * http://127.0.0.1:18094/studio.html, served by Python's read-only http.server.
 * Never run against the live DAW: these checks edit the test browser's draft.
 * Click Return to start with agent-browser before evaluating to unlock audio.
 * No packages, real songs, or writable backend are needed. */
(async () => {
  "use strict";
  const $ = id => document.getElementById(id), C = window.StudioCore;
  const assert = (value, message) => { if (!value) throw new Error(message); };
  assert(location.origin === "http://127.0.0.1:18094", "Use the isolated test origin on port 18094.");
  assert(document.querySelectorAll(".track-row").length === 0, "Use a fresh test browser with an empty draft.");
  assert(navigator.userActivation.hasBeenActive, "Click Return to start with agent-browser before running to unlock audio.");
  const probe = await fetch("/api/commands?since=0");
  assert(probe.status === 404, "Use a read-only Python static server, never the live DAW backend.");
  const waitFor = async predicate => {
    const deadline = performance.now() + 8000;
    while (!predicate()) {
      assert(performance.now() < deadline, `Timed out: ${$("status").textContent}`);
      await new Promise(requestAnimationFrame);
    }
  };
  await waitFor(() => !document.body.hasAttribute("aria-busy"));
  const rows = () => [...document.querySelectorAll(".track-row")];
  const clips = () => [...document.querySelectorAll(".clip")];
  const click = id => $(id).click();
  const field = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event("change", { bubbles: true })); };
  const key = (target, value, extra = {}) => target.dispatchEvent(new KeyboardEvent("keydown",
    { key: value, bubbles: true, cancelable: true, ...extra }));
  const checkTrack = (index, checked = true) => {
    const input = rows()[index].querySelector('input[type="checkbox"]');
    input.checked = checked; input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const draft = async () => {
    await waitFor(() => $("save-state").textContent === "Draft saved in this browser");
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("simple-daw-studio", 1);
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const req = db.transaction("drafts").objectStore("drafts").get("current");
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
      });
    } finally { db.close(); }
  };
  const upload = async (id, files) => {
    const transfer = new DataTransfer(); files.forEach(file => transfer.items.add(file));
    $(id).files = transfer.files; $(id).dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => !document.body.hasAttribute("aria-busy"));
    assert(!$("status").classList.contains("error"), $("status").textContent);
  };
  const closeDialog = async apply => {
    assert($("confirm-edit").open, "Expected a confirmation dialog.");
    await new Promise(resolve => {
      $("confirm-edit").addEventListener("close", resolve, { once: true });
      click(apply ? "confirm-apply" : "confirm-cancel");
    });
    // Session-replacing actions (New/Open/templates) are async: wait for the
    // exclusive busy window to close before asserting on the arrangement.
    await waitFor(() => !document.body.hasAttribute("aria-busy"));
    await new Promise(requestAnimationFrame);
  };
  const passed = [];
  const test = async (name, fn) => { await fn(); passed.push(name); };

  await test("Note Delete is scoped to the piano editor and cannot cascade into region removal", async () => {
    click("add-piano"); click("apply-note");
    $("piano-grid").focus(); key($("piano-grid"), "Delete");
    assert(clips().length === 1 && $("note-select").options.length === 1, "Delete should remove only the note.");
    key($("piano-grid"), "Delete", { repeat: true });
    key($("piano-grid"), "Delete");
    assert(clips().length === 1, "Delete with no note selected must not remove the region.");
    click("undo");
    assert($("note-select").options.length === 2, "Undo must restore the note.");
    key($("note-beat"), "Backspace");
    assert(clips().length === 1, "Typing must not delete regions.");
  });
  await test("Track selection clears when adding a region and region removal keeps an editable empty track", async () => {
    checkTrack(0);
    rows()[0].querySelector(".track-controls button:last-child").click();
    assert(!$("region-actions").hidden && !rows()[0].querySelector('input[type="checkbox"]').checked,
      "Adding a region must clear track selection.");
    click("quick-remove"); clips()[0].click(); click("quick-remove");
    assert(rows().length === 1 && clips().length === 0, "Region removal should keep the track.");
    const name = rows()[0].querySelector(".track-name");
    name.value = "Empty keys"; name.dispatchEvent(new Event("change", { bubbles: true }));
    assert(rows()[0].querySelector(".track-name").value === "Empty keys", "Empty tracks must be renamable.");
    rows()[0].querySelector(".track-actions .danger").click();
    assert(rows().length === 0, "Empty tracks must be removable.");
    click("undo"); assert(rows().length === 1, "Undo must restore the empty track.");
    click("redo"); assert(rows().length === 0, "Redo must remove it again.");
  });
  await test("Repeated filenames have separate MIDI selection groups and keep 70 BPM timing", async () => {
    const micros = Math.round(60_000_000 / 70);
    const events = [0,255,81,3,micros >> 16 & 255,micros >> 8 & 255,micros & 255,
      0,144,60,100,96,128,60,0,0,153,36,100,96,137,36,0,0,255,47,0];
    const bytes = Uint8Array.from([77,84,104,100,0,0,0,6,0,1,0,1,0,96,
      77,84,114,107,0,0,0,events.length,...events]);
    await upload("midi-file", [new File([bytes], "Synthetic.mid"), new File([bytes], "Synthetic.mid")]);
    assert(rows().length === 4 && +$("tempo").value === 70, "Both MIDI imports must be present at source tempo.");
    rows()[0].querySelector(".track-actions button:last-child").click();
    assert(document.querySelectorAll('.track-title input:checked').length === 2, "Only one file's two parts should be selected.");
    const saved = await draft(), note = saved.project.tracks[0].clips[0].notes[0];
    assert(Math.abs(note.duration * 60 / saved.project.bpm - micros / 1_000_000) < 1e-6, "70 BPM note timing changed.");
    click("remove-selected");
    assert(document.activeElement === $("confirm-cancel"), "Confirmation must initially focus Cancel.");
    key($("confirm-cancel"), "Delete"); assert(rows().length === 4, "Shortcuts must not edit behind the dialog.");
    await closeDialog(false);
    assert(rows().length === 4 && document.activeElement === $("remove-selected"), "Cancel should preserve tracks and restore focus.");
    click("remove-selected"); await closeDialog(true);
    assert(rows().length === 2, "Only the selected MIDI import should be removed.");
    click("undo"); assert(rows().length === 4, "Undo must restore the whole MIDI group.");
    click("redo"); assert(rows().length === 2, "Redo must remove that group again.");
    click("undo");
  });
  await test("Duplicate track creates independent notes; duplicate region and shortcuts remain undoable", async () => {
    rows()[0].querySelector(".track-actions button").click();
    assert(rows().length === 5, "Track duplicate missing.");
    const saved = await draft(), [original, duplicate] = saved.project.tracks;
    assert(original.clips[0].notes[0].id !== duplicate.clips[0].notes[0].id, "Duplicate notes share IDs.");
    assert(original.clips[0].start === duplicate.clips[0].start, "Track copies should stay at the same position.");
    const count = clips().length;
    key(document.body, "d", { ctrlKey: true });
    assert(clips().length === count + 1, "Duplicate region shortcut failed.");
    key(document.body, "z", { ctrlKey: true });
    assert(clips().length === count, "Undo shortcut failed.");
    key(document.body, "z", { ctrlKey: true, shiftKey: true });
    assert(clips().length === count + 1, "Redo shortcut failed.");
    key(document.body, "Delete"); assert(clips().length === count, "Arrangement Delete failed.");
    key(document.body, "Delete", { repeat: true }); assert(clips().length === count, "Held Delete removed another region.");
  });
  await test("Fit song fits the full arrangement and New session can cancel or undo", async () => {
    click("fit-song");
    assert($("arrangement").getBoundingClientRect().width <= $("arrangement-scroll").clientWidth + 1,
      "Fit song leaves the timeline wider than its viewport.");
    const count = rows().length;
    click("side-new"); await closeDialog(false);
    assert(rows().length === count, "Cancel New session changed the arrangement.");
    click("side-new"); await closeDialog(true);
    assert(rows().length === 0 && $("position").textContent === "1.1.00", "New session must be empty and rewind.");
    click("undo"); assert(rows().length === count, "Undo must restore the previous arrangement.");
    click("redo"); assert(rows().length === 0, "Redo should restore the new blank session.");
  });
  await test("New session stashes current work in the sidebar before clearing", async () => {
    const samples = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i * Math.PI * 2 * 220 / 4000) * .1);
    await upload("audio-file", [new File([C.wav([samples], 4000)], "Stash.wav", { type: "audio/wav" })]);
    const before = rows().length;
    assert(before > 0, "Expected an arrangement to stash.");
    const stashCountBefore = $("stash-list").children.length;
    click("side-new"); await closeDialog(true);
    await waitFor(() => $("stash-list").children.length === stashCountBefore + 1);
    assert(rows().length === 0, "New session must clear the arrangement.");
    assert($("stash-list").children.length === stashCountBefore + 1, "Sidebar must gain one stashed session.");
    const stashLabel = $("stash-list").firstElementChild.querySelector(".stash-info").textContent;
    assert(/track/.test(stashLabel), `Stash label should describe the tracks: ${stashLabel}`);
    // Reopen the stash and confirm the arrangement returns.
    $("stash-list").firstElementChild.querySelector(".stash-open").click();
    await waitFor(() => rows().length === before);
    await waitFor(() => !$("status").classList.contains("error"));
    // Clean up: forget the stash so later reload checks stay deterministic.
    $("stash-list").firstElementChild.querySelector(".stash-delete").click();
    assert($("confirm-edit").open, "Deleting a stash must confirm first.");
    click("confirm-apply");
    await waitFor(() => $("stash-list").children.length === stashCountBefore);
  });
  await test("Sidebar templates start validated quick sessions", async () => {
    const stashCount = $("stash-list").children.length;
    click("tpl-drums"); await closeDialog(true);
    await waitFor(() => rows().length === 1);
    assert(!$("drum-editor").hidden && $("drum-editor").querySelectorAll(".step").length === 64, "Drum editor should show the four drum rows.");
    assert($("stash-list").children.length === stashCount + 1, "Template start stashes the reopened session.");
    const bpm = +$("tempo").value;
    click("tpl-beat"); await closeDialog(true);
    await waitFor(() => rows().length === 2);
    assert(+$("tempo").value === 90, "Piano + Drums template should start at 90 BPM.");
    assert($("stash-list").children.length === stashCount + 2, "Each template start stashes the previous work.");
    // Restore the original BPM draft for the reload check below.
    click("side-new"); await closeDialog(true);
    await waitFor(() => rows().length === 0);
    // Forgive the stashes created by this test; keep the list short.
    while ($("stash-list").children.length) {
      const previous = $("stash-list").children.length;
      $("stash-list").firstElementChild.querySelector(".stash-delete").click();
      await closeDialog(true);
      await waitFor(() => $("stash-list").children.length < previous);
    }
    assert(bpm === 120 || bpm === 90, "Tempo field must hold a valid value.");
  });
  await test("Sessions panel hides and shows via header button and S key", async () => {
    assert(document.getElementById("session-sidebar").offsetParent !== null, "Panel should start visible.");
    click("panel-toggle");
    assert(document.body.classList.contains("panel-closed"), "Header toggle must hide the panel.");
    assert(document.getElementById("session-sidebar").offsetParent === null, "Sidebar must leave layout when hidden.");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
    assert(!document.body.classList.contains("panel-closed"), "S key must show the panel again.");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
    assert(document.body.classList.contains("panel-closed"), "S key must hide the panel again.");
    click("panel-toggle");
    assert(document.getElementById("session-sidebar").offsetParent !== null, "Panel must return for later tests.");
    assert(!$("export").closest("nav").querySelector("#new, #open, #save"), "Header must not duplicate sidebar session actions.");
  });
  await test("Audio removal and duplication preserve original samples through undo", async () => {
    const samples = Float32Array.from({ length: 8000 }, (_, i) => Math.sin(i * Math.PI * 2 * 220 / 8000) * .1);
    await upload("audio-file", [new File([C.wav([samples], 8000)], "Synthetic.wav", { type: "audio/wav" })]);
    const original = await draft();
    rows()[0].querySelector(".track-actions button").click();
    const duplicated = await draft();
    assert(duplicated.assets.length === 1 && duplicated.project.tracks.length === 2, "Audio copies should share immutable media.");
    rows()[1].querySelector(".track-actions .danger").click(); click("undo");
    const restored = await draft();
    assert(restored.assets[0].bytes.byteLength === original.assets[0].bytes.byteLength, "Undo lost original audio bytes.");
    assert(JSON.stringify(restored.project) === JSON.stringify(duplicated.project), "Undo did not restore the audio arrangement.");
    click("play"); await waitFor(() => $("play").classList.contains("playing"));
    click("side-new"); await closeDialog(true);
    assert(!$("play").classList.contains("playing"), "New session must stop the previous playback.");
    click("undo");
    const recovered = await draft();
    assert(JSON.stringify(recovered.project) === JSON.stringify(duplicated.project), "New session Undo lost audio regions.");
    assert(recovered.assets[0].bytes.byteLength === original.assets[0].bytes.byteLength, "New session Undo lost recording bytes.");
    click("play"); await waitFor(() => $("play").classList.contains("playing")); click("stop");
  });
  await test("Portable session save/reopen keeps the arrangement and embedded audio", async () => {
    const createURL = URL.createObjectURL, anchorClick = HTMLAnchorElement.prototype.click;
    let captured;
    URL.createObjectURL = blob => { captured = blob; return createURL.call(URL, blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      const before = await draft();
      click("side-save"); await waitFor(() => !document.body.hasAttribute("aria-busy"));
      assert(captured, "Save did not prepare a session.");
      const raw = JSON.parse(await captured.text());
      assert(raw.assets.length === 1 && raw.assets[0].data, "Portable session has no embedded audio.");
      await upload("project-file", [new File([captured], "Regression.simpledaw")]);
      const reopened = await draft();
      assert(JSON.stringify(reopened.project) === JSON.stringify(before.project), "Session reopen changed the arrangement.");
    } finally {
      URL.createObjectURL = createURL; HTMLAnchorElement.prototype.click = anchorClick;
    }
  });
  await test("Live audio starts and WAV export contains finite, non-silent PCM", async () => {
    const createURL = URL.createObjectURL, anchorClick = HTMLAnchorElement.prototype.click;
    const sourceStart = AudioBufferSourceNode.prototype.start;
    let captured, scheduled = [];
    AudioBufferSourceNode.prototype.start = function (...args) { scheduled.push(args); return sourceStart.apply(this, args); };
    URL.createObjectURL = blob => { captured = blob; return createURL.call(URL, blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      click("play"); await waitFor(() => $("play").classList.contains("playing"));
      await waitFor(() => $("position").textContent !== "1.1.00");
      // Playback queues short windows. Each window must contain both copies
      // exactly once, with matching source offsets and no overlapping windows.
      assert(scheduled.length >= 2 && scheduled.length % 2 === 0, "Playback must schedule both audio copies.");
      for (let i = 0; i < scheduled.length; i += 2) {
        assert(JSON.stringify(scheduled[i]) === JSON.stringify(scheduled[i + 1]), "Audio copies lost their shared timing.");
        assert(scheduled[i][2] > 0, "Scheduled audio must have positive duration.");
        if (i) assert(scheduled[i][1] >= scheduled[i - 2][1] + scheduled[i - 2][2] - .00001,
          "Playback windows repeat source audio.");
      }
      click("stop"); click("export-wav");
      await waitFor(() => !document.body.hasAttribute("aria-busy"));
      assert(captured && $("status").textContent.startsWith("WAV ready:"), "WAV export failed.");
      const view = new DataView(await captured.arrayBuffer());
      assert(view.getUint32(24, true) === 44100 && view.getUint16(22, true) === 2, "Wrong WAV format.");
      let peak = 0;
      for (let i = 44; i < view.byteLength; i += 2) peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
      assert(peak > 100 && peak < 32767, "Export is silent or clipped.");
    } finally {
      URL.createObjectURL = createURL; HTMLAnchorElement.prototype.click = anchorClick;
      AudioBufferSourceNode.prototype.start = sourceStart;
    }
  });
  await test("Stop cancels playback while the audio device is still waking up", async () => {
    const resume = AudioContext.prototype.resume;
    let release;
    AudioContext.prototype.resume = () => new Promise(resolve => { release = resolve; });
    try {
      click("play");
      assert(release, "Expected playback to wait for the audio device.");
      click("stop"); release();
      await new Promise(requestAnimationFrame);
      assert(!$("play").classList.contains("playing"), "Playback restarted after Stop.");
    } finally { AudioContext.prototype.resume = resume; }
  });
  window.studioBrowserResults = { passed, reloadExpected: (await draft()).project };
  return { passed: passed.length, checks: passed, reloadCheck: "Reload and compare the restored draft separately." };
})();
