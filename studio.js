/* One arrangement, one audio clock. Optional transcription is local and lazy. */
(() => {
  "use strict";
  const C = window.StudioCore, $ = id => document.getElementById(id);
  let project = C.blank(), assets = new Map(), selected = null, noteId = "";
  let checkedTracks = new Set();
  let page = 0, zoom = 32, cursor = 0, undo = [], redo = [], dirty = false;
  let audio, master, analyser, sources = [], trackGains = new Map(), soundCache = new Map();
  let playing = false, looping = false, startTime = 0, startBeat = 0, loopStart = 0, loopEnd = 0;
  let nextCycle = 0, playbackTimer, saveTimer, busy = false, db;
  let playbackRequest = 0;
  let previewRequest = 0, preview = null;
  const MAX_BYTES = 80_000_000, MAX_DECODED_SAMPLES = 100_000_000;
  const report = (text, error = false) => {
    $("status").textContent = text;
    $("status").className = error ? "error" : "";
  };
  const button = (text, action, name = text) => {
    const b = document.createElement("button");
    b.textContent = text; b.setAttribute("aria-label", name);
    b.onclick = action; return b;
  };
  const element = (tag, className, text) => {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const selectedPair = () => {
    for (const t of project.tracks) {
      const clip = t.clips.find(c => c.id === selected);
      if (clip) return { t, clip };
    }
    return null;
  };
  const beatsShown = () => Math.max(32, Math.ceil((C.endBeat(project) + 8) / 4) * 4);
  const secondsLabel = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  const beatLabel = beat => `Bar ${Math.floor(beat / 4) + 1} · Beat ${+(beat % 4 + 1).toFixed(2)}`;
  const snapBeat = (beat, bypass = false) => {
    const step = bypass ? 0 : +$("snap").value;
    return C.clamp(step ? Math.round(beat / step) * step : beat, 0, 4096);
  };
  const usedAssets = (p = project) => new Set(p.tracks.flatMap(t => t.kind === "audio" ? t.clips.map(c => c.assetId) : []));
  const assetSamples = list => [...list].reduce((sum, a) => sum + a.buffer.length * a.buffer.numberOfChannels, 0);

  function context() {
    if (!audio) {
      audio = new AudioContext({ sampleRate: 44100 });
      master = audio.createGain();
      analyser = audio.createAnalyser(); analyser.fftSize = 1024;
      master.connect(analyser); analyser.connect(audio.destination);
    }
    master.gain.value = project.master;
    return audio;
  }
  function remember() {
    undo.push(C.copy(project));
    if (undo.length > 60) undo.shift();
    redo = [];
  }
  function change(fn, message = "Updated. Draft saved on this browser.") {
    if (busy) return;
    const previous = C.copy(project);
    try {
      fn();
      project = C.validate(project);
    } catch (error) {
      project = previous; report(error.message, true); render(); return;
    }
    pause();
    undo.push(previous); if (undo.length > 60) undo.shift();
    redo = []; soundCache.clear(); dirty = true;
    queueSave(); render(); report(message);
  }
  function history(back) {
    if (busy) return;
    const from = back ? undo : redo, to = back ? redo : undo;
    if (!from.length) return;
    pause(); to.push(C.copy(project)); project = from.pop();
    soundCache.clear(); dirty = true; queueSave(); render();
    report(back ? "Undone." : "Redone.");
  }

  async function openDB() {
    db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("simple-daw-studio", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("drafts");
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
  }
  function queueSave() {
    clearTimeout(saveTimer);
    $("save-state").textContent = "Saving local draft…";
    saveTimer = setTimeout(saveDraft, 180);
  }
  async function saveDraft() {
    const snapshot = C.copy(project);
    const media = [...usedAssets(snapshot)].map(id => {
      const a = assets.get(id);
      return { id, name: a.name, type: a.type, bytes: a.bytes };
    });
    // Mirror structure (no audio bytes) to the local server so an agent can
    // read the live session and target commands at real IDs.
    fetch("/api/session", { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: snapshot, assets: media.map(m =>
        ({ id: m.id, name: m.name, type: m.type, duration: assets.get(m.id).buffer.duration })) }) })
      .catch(() => {});
    if (!db) { $("save-state").textContent = "Use Save session to keep your work"; return; }
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("drafts", "readwrite");
        tx.objectStore("drafts").put({ project: snapshot, assets: media }, "current");
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Draft save cancelled"));
      });
      $("save-state").textContent = "Draft saved in this browser";
    } catch {
      $("save-state").textContent = "Draft not saved · download your session";
      report("Browser storage is unavailable or full. Use Save session to keep your work.", true);
    }
  }
  async function decodeAsset(raw) {
    if (!(raw.bytes instanceof ArrayBuffer) || !raw.bytes.byteLength || raw.bytes.byteLength > MAX_BYTES)
      throw new Error("Each audio file must be between 1 byte and 80 MB.");
    const buffer = await context().decodeAudioData(raw.bytes.slice(0));
    if (!buffer.duration || buffer.duration > 600 || buffer.numberOfChannels > 2)
      throw new Error("Use mono/stereo audio up to 10 minutes long.");
    return { ...raw, buffer };
  }
  async function loadBundle(bundle) {
    const next = C.validate(bundle.project);
    if (!Array.isArray(bundle.assets) || bundle.assets.length > 128) throw new Error("Invalid session audio assets.");
    const decoded = new Map(), required = usedAssets(next);
    let bytes = 0;
    for (const raw of bundle.assets) {
      if (typeof raw.id !== "string" || decoded.has(raw.id)) throw new Error("Duplicate or invalid audio asset ID.");
      if (!required.has(raw.id)) continue;
      bytes += raw.bytes?.byteLength || 0;
      if (bytes > MAX_BYTES) throw new Error("Session audio exceeds the 80 MB MVP limit.");
      const a = await decodeAsset(raw);
      if (assetSamples(decoded.values()) + a.buffer.length * a.buffer.numberOfChannels > MAX_DECODED_SAMPLES)
        throw new Error("This session has too much decoded audio for the MVP.");
      decoded.set(raw.id, a);
    }
    for (const t of next.tracks) if (t.kind === "audio") for (const c of t.clips) {
      const a = decoded.get(c.assetId);
      if (!a || c.trimEnd > a.buffer.duration + .00001) throw new Error("Missing audio or trim beyond the source file.");
    }
    return { project: next, assets: decoded };
  }
  async function exclusive(fn) {
    if (busy) return;
    busy = true; document.querySelector("main").inert = true;
    document.querySelector(".topbar").inert = true;
    document.body.setAttribute("aria-busy", "true");
    try { await fn(); } catch (error) { report(error.message || "This operation failed. Your arrangement is unchanged.", true); }
    finally {
      busy = false; document.querySelector("main").inert = false;
      document.querySelector(".topbar").inert = false;
      document.body.removeAttribute("aria-busy");
    }
  }
  function download(blob, filename) {
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = filename; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const filename = extension => (project.name.replace(/[^a-zA-Z0-9 _-]/g, "").trim() || "session") + extension;
  function base64(bytes) {
    const values = new Uint8Array(bytes);
    let text = "";
    for (let i = 0; i < values.length; i += 32768) text += String.fromCharCode(...values.subarray(i, i + 32768));
    return btoa(text);
  }
  async function saveSession() {
    await exclusive(async () => {
      report("Preparing portable session, including your audio…");
      const media = [...usedAssets()].map(id => {
        const a = assets.get(id);
        return { id, name: a.name, type: a.type, data: base64(a.bytes) };
      });
      download(new Blob([JSON.stringify({ ...C.copy(project), assets: media }, null, 2)], { type: "application/json" }), filename(".simpledaw"));
      dirty = false; report("Session download prepared. It includes all audio, notes, and drum steps.");
    });
  }
  async function openSession(file) {
    if (!file) return;
    await exclusive(async () => {
      if (file.size > 115_000_000) throw new Error("Session is too large (115 MB file limit).");
      if (dirty) await stashCurrent("The opened session replaced your draft.");
      report("Opening session…"); pause();
      const raw = JSON.parse(await file.text());
      if (!Array.isArray(raw.assets)) throw new Error("Choose a Simple DAW .simpledaw session.");
      const bundle = {
        project: raw,
        assets: raw.assets.map(a => {
          if (typeof a.data !== "string" || a.data.length > 107_000_000) throw new Error("Invalid embedded audio.");
          const text = atob(a.data);
          return { id: a.id, name: a.name, type: a.type, bytes: Uint8Array.from(text, c => c.charCodeAt(0)).buffer };
        }),
      };
      delete bundle.project.assets;
      const loaded = await loadBundle(bundle);
      clearTimeout(saveTimer);
      project = loaded.project; assets = loaded.assets; checkedTracks.clear(); selected = null; noteId = "";
      undo = []; redo = []; cursor = 0; page = 0; soundCache.clear(); dirty = false;
      render(); await saveDraft(); report("Session opened. Audio, piano, and drums are ready.");
    });
  }

  // Recent sessions: replacing the draft (New, Open, template) stashes the
  // current work here first, so testing a new idea never loses the last one.
  const MAX_STASHES = 8, STASH_LIMIT_BYTES = 240_000_000;
  let stashes = [];
  const stashLabel = bundle => {
    const t = bundle.project.tracks.length;
    const notes = bundle.project.tracks.reduce((sum, tr) =>
      sum + tr.clips.reduce((s, c) => s + (c.notes?.length || 0), 0), 0);
    const audio = bundle.assets.filter(a => a.bytes?.byteLength).length;
    const bits = [`${t} track${t === 1 ? "" : "s"}`];
    if (notes) bits.push(`${notes} note${notes === 1 ? "" : "s"}`);
    if (audio) bits.push("audio");
    bits.push(`${bundle.project.bpm} BPM`);
    return bits.join(" · ");
  };
  function renderStashes() {
    const list = $("stash-list"), empty = $("stash-empty");
    list.replaceChildren();
    empty.hidden = stashes.length > 0;
    stashes.forEach((entry, index) => {
      const li = element("li", "stash-item");
      const open = button(entry.project.name || "Untitled", () => openStash(index),
        `Open stashed session ${entry.project.name || index + 1}`);
      open.className = "stash-open";
      const info = element("span", "stash-info", stashLabel(entry));
      info.title = new Date(entry.at).toLocaleString();
      const del = button("✕", () => removeStash(index), `Delete stashed session ${entry.project.name || index + 1}`);
      del.className = "stash-delete danger";
      li.append(open, info, del);
      list.append(li);
    });
  }
  function readStashBytes(entry) {
    let total = 0;
    for (const a of entry.assets) {
      if (a.bytes instanceof ArrayBuffer) total += a.bytes.byteLength;
      else if (typeof a.bytes?.length === "number") total += a.bytes.length;
      else return Infinity;
    }
    return total;
  }
  function pruneStashes() {
    while (stashes.length > MAX_STASHES ||
           (stashes.length > 1 && stashes.reduce((sum, s) => sum + readStashBytes(s), 0) > STASH_LIMIT_BYTES))
      stashes.pop();
  }
  async function stashCurrent(reason) {
    if (!project.tracks.length) return false;
    const media = [...usedAssets()].map(id => {
      const a = assets.get(id);
      return { id, name: a.name, type: a.type, bytes: a.bytes };
    });
    const entry = { at: Date.now(), project: C.copy(project), assets: media };
    stashes.unshift(entry);
    pruneStashes();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("drafts", "readwrite");
        tx.objectStore("drafts").put(stashes, "stashes");
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Stash save cancelled"));
      });
      renderStashes();
      return true;
    } catch {
      renderStashes();
      report(`Kept your previous session in this tab only (browser storage is full or unavailable). ${reason}`, true);
      return false;
    }
  }
  async function openStash(index) {
    const entry = stashes[index];
    if (!entry || busy) return;
    await exclusive(async () => {
      report("Opening stashed session…"); pause();
      const loaded = await loadBundle({ project: C.copy(entry.project),
        assets: entry.assets.map(a => ({ ...a, bytes: a.bytes instanceof ArrayBuffer ? a.bytes.slice(0) : a.bytes })) });
      clearTimeout(saveTimer);
      project = loaded.project; assets = loaded.assets; checkedTracks.clear(); selected = null; noteId = "";
      undo = []; redo = []; cursor = 0; page = 0; soundCache.clear(); dirty = false;
      render(); await saveDraft(); report(`Reopened ${project.name || "stashed session"}. It stays in the recent list.`);
    });
  }
  async function removeStash(index) {
    const entry = stashes[index];
    if (!entry) return;
    confirmEdit(`Forget "${entry.project.name || "this session"}"?`,
      "The stashed copy is removed from this browser. Your current arrangement and any saved .simpledaw files stay untouched.",
      "Forget session", async () => {
        stashes.splice(index, 1);
        try {
          await new Promise((resolve, reject) => {
            const tx = db.transaction("drafts", "readwrite");
            tx.objectStore("drafts").put(stashes, "stashes");
            tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
          });
        } catch { /* keep the in-memory list accurate even if storage fails */ }
        renderStashes();
        report("Stashed session forgotten.");
      });
  }
  async function loadStashes() {
    if (!db) return;
    try {
      const saved = await new Promise((resolve, reject) => {
        const req = db.transaction("drafts").objectStore("drafts").get("stashes");
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
      });
      if (Array.isArray(saved)) { stashes = saved.filter(s => s?.project && Array.isArray(s.assets)); pruneStashes(); }
    } catch { stashes = []; }
    renderStashes();
  }
  // Quick-start templates: a validated, minimal starting point for trying an idea.
  // Sessions panel toggle: S key or the header button hides/shows the sidebar.
  let panelOpen = true;
  function setPanel(open) {
    panelOpen = open;
    document.body.classList.toggle("panel-closed", !open);
    $("panel-toggle").setAttribute("aria-pressed", String(open));
    $("panel-toggle").title = open ? "Hide the sessions panel (S)" : "Show the sessions panel (S)";
  }
  $("panel-toggle").onclick = () => setPanel(!panelOpen);

  const TEMPLATES = {
    blank: () => ({ project: C.blank(), message: "New blank session. Sidebar keeps your previous work; Undo brings it back until reload." }),
    piano: () => {
      const p = C.blank(); p.name = "Piano sketch";
      const t = C.track("piano", 1); t.clips.push(C.region("piano", 0));
      p.tracks.push(t);
      return { project: p, message: "Piano sketch ready: click the grid to write notes." };
    },
    drums: () => {
      const p = C.blank(); p.name = "Drum beat";
      const t = C.track("drums", 1); t.clips.push(C.region("drums", 0));
      p.tracks.push(t);
      return { project: p, message: "Drum grid ready: click steps to build a beat." };
    },
    beat: () => {
      const p = C.blank(); p.name = "Piano + Drums"; p.bpm = 90;
      const d = C.track("drums", 1); d.clips.push(C.region("drums", 0));
      const k = C.track("piano", 2); k.clips.push(C.region("piano", 0));
      p.tracks.push(d, k);
      return { project: p, message: "Piano + Drums at 90 BPM: write a part over the beat." };
    },
  };
  async function startTemplate(kind, reason) {
    const make = TEMPLATES[kind];
    if (!make || busy) return;
    await exclusive(async () => {
      pause();
      await stashCurrent(reason);
      clearTimeout(saveTimer);
      const { project: next, message } = make();
      // Keep the previous arrangement one Undo away, exactly like New always did.
      if (project.tracks.length) { undo.push(C.copy(project)); if (undo.length > 60) undo.shift(); }
      redo = [];
      // Undo stores project data; keep its immutable source buffers alive too.
      project = C.validate(next); checkedTracks.clear();
      selected = project.tracks[0]?.clips[0]?.id || null; noteId = "";
      cursor = 0; page = 0; soundCache.clear(); dirty = false;
      looping = false; $("loop").setAttribute("aria-pressed", "false");
      render(); await saveDraft();
      $("arrangement-scroll").scrollLeft = 0; drawPlayhead();
      report(`${message} ${stashes.length ? "Previous session is one click away in the sidebar." : ""}`);
    });
  }

  async function importAudio(files) {
    if (!files.length) return;
    await exclusive(async () => {
      if (project.tracks.length + files.length > 32) throw new Error("The MVP supports up to 32 tracks.");
      report("Reading audio locally…");
      const incoming = [], tracks = [];
      let size = [...usedAssets()].reduce((sum, id) => sum + assets.get(id).bytes.byteLength, 0);
      let samples = assetSamples(assets.values());
      for (const file of files) {
        size += file.size;
        if (size > MAX_BYTES) throw new Error("Keep total imported audio under 80 MB.");
        const id = C.uid();
        const a = await decodeAsset({ id, name: file.name, type: file.type, bytes: await file.arrayBuffer() });
        samples += a.buffer.length * a.buffer.numberOfChannels;
        if (samples > MAX_DECODED_SAMPLES) throw new Error("Too much decoded audio. Use shorter clips for this MVP.");
        const t = C.track("audio", project.tracks.length + tracks.length + 1);
        t.name = file.name.replace(/\.[^.]+$/, "").slice(0, 120);
        t.clips.push({ id: C.uid(), name: t.name, start: Math.round(cursor * 4) / 4,
          assetId: id, trimStart: 0, trimEnd: a.buffer.duration });
        tracks.push(t); incoming.push(a);
      }
      const next = C.copy(project); next.tracks.push(...tracks); C.validate(next);
      pause(); remember(); project = next;
      incoming.forEach(a => assets.set(a.id, a));
      checkedTracks.clear(); selected = tracks[0].clips[0].id; page = 0; dirty = true;
      queueSave(); render(); report(`Added ${tracks.length} audio track${tracks.length === 1 ? "" : "s"}. Drag a region to place it.`);
    });
  }
  async function importMidi(files) {
    if (!files.length) return;
    await exclusive(async () => {
      report(`Reading ${files.length} MIDI file${files.length === 1 ? "" : "s"} locally…`);
      let next = C.copy(project);
      const firstTrack = next.tracks.length, wasEmpty = !firstTrack;
      const start = Math.round(cursor * 4) / 4, warnings = new Set();
      for (const file of files) {
        try {
          if (file.size > 2_000_000) throw new Error("Use a MIDI file under 2 MB.");
          const parsed = C.parseMidi(await file.arrayBuffer());
          next = C.appendMidi(next, parsed, file.name, start);
          parsed.warnings.forEach(w => warnings.add(w));
        } catch (error) {
          throw new Error(`${file.name}: ${error.message} No MIDI files were added.`);
        }
      }
      pause(); remember(); project = next; dirty = true;
      checkedTracks.clear(); selected = next.tracks[firstTrack].clips[0]?.id;
      page = 0; noteId = ""; soundCache.clear(); queueSave(); render();
      report(`Added ${files.length} MIDI file${files.length === 1 ? "" : "s"} as ${next.tracks.length - firstTrack} editable track${next.tracks.length - firstTrack === 1 ? "" : "s"} at bar ${start / 4 + 1}. ${wasEmpty ? `Tempo: ${next.bpm} BPM (first file).` : "Original MIDI speed preserved; session tempo kept."} ${[...warnings].join(" ")}`);
    });
  }
  // Keep Stop/Cancel usable in a modal while the existing exclusive edit lock
  // protects the source snapshot, history, tempo, and timeline placement.
  async function audioTask(title, hint, fn) {
    const trigger = document.activeElement, dialog = $("audio-task"), controller = new AbortController();
    await exclusive(async () => {
      $("audio-task-title").textContent = title; $("audio-task-hint").textContent = hint;
      $("audio-task-progress").textContent = "Preparing…";
      $("audio-task-stage").textContent = title === "Record voice" ? "VOICE TO MELODY · RECORD" : "VOICE TO MELODY · EXTRACT";
      dialog.dataset.state = "preparing";
      for (const id of ["record-setup", "record-display", "audio-task-start", "audio-task-bar", "audio-task-error"]) $(id).hidden = true;
      $("audio-task-cancel").textContent = "Cancel";
      $("audio-task-stop").hidden = true; $("audio-task-stop").disabled = true;
      const cancel = () => controller.abort();
      $("audio-task-cancel").onclick = cancel;
      dialog.oncancel = event => { event.preventDefault(); cancel(); };
      dialog.showModal(); $("audio-task-cancel").focus();
      try {
        await fn(controller.signal, text => {
          // Backend names belong in diagnostics, not the recording workflow.
          $("audio-task-progress").textContent = text.replace(/ \((wasm|webgl)\)/g, "");
          if (title !== "Record voice") {
            const percentage = text.match(/(\d+)%/);
            $("audio-task-bar").hidden = false;
            if (percentage) $("audio-task-bar").value = +percentage[1];
            else $("audio-task-bar").removeAttribute("value");
          }
        });
      } catch (error) {
        if (error.name === "AbortError") report("Cancelled. Your arrangement is unchanged.");
        else {
          const message = error.name === "NotAllowedError" ? "Microphone access is blocked. Allow the microphone in your browser’s site settings, then try Record voice again." :
            error.name === "NotFoundError" ? "No microphone found. Connect a microphone, then try again." :
            error.name === "NotReadableError" ? "Your microphone could not open. Check whether another app is using it, then try again." : error.message;
          report(message, true); dialog.dataset.state = "error";
          $("audio-task-stage").textContent = "LET’S TRY THAT AGAIN";
          $("audio-task-progress").textContent = "Your arrangement is unchanged.";
          for (const id of ["audio-task-start", "audio-task-stop", "audio-task-bar", "record-display"]) $(id).hidden = true;
          $("audio-task-error").textContent = message; $("audio-task-error").hidden = false;
          $("audio-task-cancel").textContent = "Back to studio";
          $("audio-task-cancel").focus();
          await new Promise(resolve => {
            $("audio-task-cancel").onclick = resolve;
            dialog.oncancel = event => { event.preventDefault(); resolve(); };
          });
        }
      } finally {
        dialog.close(); $("audio-task-stop").onclick = null; $("audio-task-start").onclick = null; dialog.oncancel = null;
      }
    });
    if (trigger?.isConnected && !trigger.closest("[hidden]")) trigger.focus({ preventScroll: true });
    else if (!$("melody-review").hidden && selectedPair()?.t.melodyExtraction) $("preview-melody").focus({ preventScroll: true });
    else $("undo").focus({ preventScroll: true });
  }
  async function extractMelody() {
    const pair = selectedPair();
    if (!pair || pair.t.kind !== "audio" || busy) return;
    const source = C.copy(pair.clip), buffer = assets.get(source.assetId).buffer;
    await audioTask("Extract melody", `Finding notes in ${ (source.trimEnd - source.trimStart).toFixed(1) } seconds of “${source.name}”. Your original audio stays in place.`,
      async (signal, progress) => {
        if (project.tracks.length >= 32) throw new Error("The studio supports up to 32 tracks.");
        pause();
        const result = await window.StudioMelody.extract(buffer, source.trimStart, source.trimEnd, { signal, progress });
        signal.throwIfAborted();
        const next = C.appendMelody(project, source.id, result.notes);
        remember(); project = next; dirty = true; checkedTracks.clear();
        selected = next.tracks.at(-1).clips[0].id; noteId = ""; page = 0;
        const pitches = next.tracks.at(-1).clips.flatMap(c => c.notes.map(n => n.pitch)).sort((a, b) => a - b);
        const middle = pitches[Math.floor(pitches.length / 2)];
        $("octave").value = [0, 12, 24, 36, 48, 60, 72, 84, 96, 103].reduce((best, base) =>
          Math.abs(base + 12 - middle) < Math.abs(best + 12 - middle) ? base : best, 48);
        page = Math.floor(next.tracks.at(-1).clips[0].notes[0].beat / 4);
        soundCache.clear(); queueSave(); render();
        setEditorFocus(true);
        report(`Melody ready · ${pitches.length} notes. Listen to the original or the notes below, then make it yours.`);
      });
  }
  async function recordVoice() {
    if (busy) return;
    pause();
    const position = Math.round(cursor * 4) / 4;
    await audioTask("Record voice", "Sing or hum one clear melody with your arrangement. Keep the take as audio, then turn it into editable piano notes.",
      async (signal, progress) => {
        if (project.tracks.length >= 32) throw new Error("The studio supports up to 32 tracks.");
        const duration = Math.min(60, 600 - position * 60 / project.bpm);
        if (duration < .1) throw new Error("Move the playhead before the 10-minute session limit.");
        const sampleRate = 44100;
        const size = [...usedAssets()].reduce((sum, id) => sum + assets.get(id).bytes.byteLength, 0);
        if (size + Math.ceil(duration * sampleRate) * 2 + 44 > MAX_BYTES ||
            assetSamples(assets.values()) + Math.ceil(duration * sampleRate) > MAX_DECODED_SAMPLES)
          throw new Error("Not enough session audio capacity for a take. Save your session and record in a new one.");
        $("record-setup").hidden = false;
        $("record-position").textContent = `Bar ${+(position / 4 + 1).toFixed(3)}`;
        $("record-tempo").textContent = `${project.bpm} BPM`;
        $("record-limit").textContent = `${Math.floor(duration)} seconds`;
        $("audio-task").dataset.state = "ready";
        $("audio-task-progress").textContent = "Four count-in beats, then you’re in. Nothing is recording yet.";
        $("audio-task-start").hidden = false; $("audio-task-start").focus();
        await new Promise((resolve, reject) => {
          const abort = () => reject(new DOMException("Recording cancelled.", "AbortError"));
          signal.addEventListener("abort", abort, { once: true });
          $("audio-task-start").onclick = () => { signal.removeEventListener("abort", abort); resolve(); };
          if (signal.aborted) abort();
        });
        signal.throwIfAborted();
        $("audio-task-start").hidden = true; $("record-setup").hidden = true;
        $("audio-task-cancel").focus(); $("audio-task").dataset.state = "permission";
        const ctx = context(); await ctx.resume();
        signal.throwIfAborted(); progress("Allow microphone access in your browser…");
        const capture = await window.StudioCapture.prepare(ctx, signal);
        let timer, samples;
        const wasLooping = looping;
        try {
          signal.throwIfAborted();
          for (const t of project.tracks) for (const clip of t.clips) audioBuffer(ctx, t, clip);
          const beatSeconds = 60 / project.bpm, countAt = ctx.currentTime + .15;
          const recordAt = countAt + 4 * beatSeconds;
          for (let beat = 0; beat < 4; beat++) {
            const tick = ctx.createOscillator(), gain = ctx.createGain(), when = countAt + beat * beatSeconds;
            tick.frequency.value = beat ? 660 : 880; gain.gain.setValueAtTime(.08, when);
            gain.gain.exponentialRampToValueAtTime(.001, when + .06);
            tick.connect(gain); gain.connect(master); tick.start(when); tick.stop(when + .07);
            sources.push(tick); tick.onended = () => { tick.disconnect(); gain.disconnect(); sources = sources.filter(s => s !== tick); };
          }
          looping = false; startBeat = position; startTime = recordAt;
          loopEnd = position + duration / beatSeconds;
          schedule(ctx, master, recordAt, position, Math.min(loopEnd, C.endBeat(project)), true);
          playing = true;
          $("audio-task").dataset.state = "count-in";
          $("record-display").hidden = false; $("record-beats").hidden = false; $("record-input").hidden = false;
          $("record-clock").textContent = "4";
          $("record-level").value = 0;
          $("audio-task-cancel").textContent = "Discard take";
          progress("Get ready…");
          $("audio-task-stop").hidden = false;
          let keeping = false;
          $("audio-task-stop").onclick = () => {
            keeping = true;
            $("audio-task-stop").disabled = true; capture.stop(); progress("Keeping your recording…");
          };
          timer = setInterval(() => {
            const elapsed = ctx.currentTime - recordAt;
            if (keeping) return;
            const level = capture.level();
            $("record-level").value = Math.min(1, level);
            $("record-level-label").textContent = level >= .95 ? "Too loud — move back" : level < .005 ? "Very quiet" : "Signal detected";
            if (elapsed < 0) {
              const remaining = Math.min(4, Math.ceil(-elapsed / beatSeconds));
              $("record-clock").textContent = remaining;
              [...$("record-beats").children].forEach((dot, index) => dot.classList.toggle("active", index === 4 - remaining));
              progress(`Count-in: ${remaining}`);
            }
            else {
              $("audio-task").dataset.state = "recording";
              $("record-beats").hidden = true; $("record-clock").textContent = secondsLabel(elapsed);
              $("audio-task-stop").disabled = false;
              progress(`Recording ${secondsLabel(elapsed)} / ${secondsLabel(duration)}`);
            }
          }, 150);
          samples = await capture.start(recordAt, duration);
        } finally {
          clearInterval(timer); capture.dispose(); pause(); looping = wasLooping;
          cursor = position; drawPlayhead();
        }
        signal.throwIfAborted();
        if (samples.length < ctx.sampleRate * .1) throw new Error("Recording was too short. Try at least 0.1 seconds.");
        const id = C.uid(), name = `Voice ${project.tracks.length + 1}`;
        const a = await decodeAsset({ id, name: `${name}.wav`, type: "audio/wav", bytes: C.wav([samples], ctx.sampleRate) });
        signal.throwIfAborted();
        const t = C.track("audio", project.tracks.length + 1); t.name = name;
        t.clips.push({ id: C.uid(), name, start: position, assetId: id, trimStart: 0, trimEnd: a.buffer.duration });
        const next = C.copy(project); next.tracks.push(t); C.validate(next);
        remember(); project = next; assets.set(id, a); dirty = true; checkedTracks.clear();
        selected = t.clips[0].id; page = 0; noteId = ""; queueSave(); render();
        report("Take kept. Listen to your phrase below, trim it if needed, then Extract melody.");
      });
  }
  function addTrack(kind) {
    change(() => {
      checkedTracks.clear();
      const t = C.track(kind, project.tracks.length + 1), c = C.region(kind, Math.floor(cursor / 4) * 4);
      t.clips.push(c); project.tracks.push(t); selected = c.id; page = 0; noteId = "";
    }, kind === "drums" ? "Click steps to build your beat. Duplicate the region to repeat it." : "Click the piano grid to write notes, or use the note controls below.");
  }
  function selectClip(id) { stopPreview(); setEditorFocus(false); checkedTracks.clear(); selected = id; page = 0; noteId = ""; render(); }
  function confirmEdit(title, description, label, action) {
    const dialog = $("confirm-edit"), trigger = document.activeElement;
    $("confirm-title").textContent = title;
    $("confirm-description").textContent = description;
    $("confirm-apply").textContent = label;
    dialog.returnValue = "";
    dialog.onclose = () => {
      if (dialog.returnValue === "apply") action();
      else if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
    dialog.showModal();
    $("confirm-cancel").focus();
  }
  function removeTracks(ids) {
    const removing = new Set(ids.filter(id => project.tracks.some(t => t.id === id)));
    if (!removing.size) return;
    const apply = () => {
      change(() => {
        project.tracks = project.tracks.filter(t => !removing.has(t.id));
        checkedTracks.clear();
        if (!selectedPair()) { selected = null; noteId = ""; }
      }, `Removed ${removing.size} track${removing.size === 1 ? "" : "s"}. Undo restores everything.`);
      $("undo").focus({ preventScroll: true });
    };
    if (removing.size === 1) apply();
    else confirmEdit(`Remove ${removing.size} tracks?`,
      "Their regions and notes will leave this arrangement. Original files stay untouched. Undo restores the tracks until you reload.",
      `Remove ${removing.size} tracks`, apply);
  }
  function duplicateRegion() {
    const p = selectedPair(); if (!p) return;
    change(() => { const c = C.duplicate(p.clip, p.t.kind, project.bpm); p.t.clips.push(c); selected = c.id; page = 0; noteId = ""; }, "Region duplicated. Drag the copy to place it.");
  }
  function removeRegion() {
    const p = selectedPair(); if (!p) return;
    change(() => { p.t.clips = p.t.clips.filter(c => c.id !== p.clip.id); selected = null; noteId = ""; }, "Region removed. Its track stays available. Undo restores the region.");
    $("undo").focus({ preventScroll: true });
  }
  function removeNote() {
    const p = selectedPair();
    if (!p || p.t.kind !== "piano" || !p.clip.notes.some(n => n.id === noteId)) return;
    change(() => { p.clip.notes = p.clip.notes.filter(n => n.id !== noteId); noteId = ""; },
      "Note removed. The rest of the region is unchanged. Undo restores the note.");
    $("piano-grid").focus({ preventScroll: true });
  }
  function fitSong() {
    const scroll = $("arrangement-scroll");
    const head = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--head"));
    zoom = C.clamp((scroll.clientWidth - head - 20) / beatsShown(), .1, 72);
    $("zoom").value = zoom; scroll.scrollLeft = 0; renderTracks(); drawPlayhead();
  }
  function setZoom(value, anchorX) {
    const scroll = $("arrangement-scroll");
    const head = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--head"));
    const visible = Math.max(0, scroll.clientWidth - head);
    const playheadX = currentBeat() * zoom - scroll.scrollLeft;
    const anchor = anchorX === undefined ? C.clamp(playheadX, 0, visible) : C.clamp(anchorX, 0, visible);
    const beat = (scroll.scrollLeft + anchor) / zoom;
    zoom = C.clamp(value, .1, 72);
    $("zoom").value = zoom;
    renderTracks();
    scroll.scrollLeft = beat * zoom - anchor;
    drawPlayhead();
  }
  function renderSelection() {
    checkedTracks = new Set([...checkedTracks].filter(id => project.tracks.some(t => t.id === id)));
    const count = checkedTracks.size, pair = selectedPair();
    $("select-all-tracks").checked = !!project.tracks.length && count === project.tracks.length;
    $("select-all-tracks").indeterminate = count > 0 && count < project.tracks.length;
    $("select-all-tracks").disabled = !project.tracks.length;
    $("remove-selected").disabled = !count;
    $("remove-selected").hidden = !count;
    $("remove-selected").textContent = count ? `Remove ${count} track${count === 1 ? "" : "s"}` : "Remove selected tracks";
    $("clear-selection").hidden = !count && !pair;
    $("region-actions").hidden = !pair || !!count;
    const canExport = pair?.t.kind === "piano" && !count;
    $("export-midi").hidden = !canExport;
    $("midi-export-hint").hidden = !canExport;
    $("midi-export-hint").textContent = canExport ? (pair.clip.notes.length
      ? "MIDI keeps song position, including leading silence. Return a vocal rendered from bar 1 to beat 0."
      : "Empty piano region: add notes before exporting MIDI.") : "";
    $("selection-label").textContent = count ? `${count} track${count === 1 ? "" : "s"} selected` :
      pair ? `${pair.clip.name} · ${beatLabel(pair.clip.start)}` : "Select a region to edit, or check tracks to manage them.";
  }

  function audioBuffer(ctx, t, clip) {
    if (t.kind === "audio") return assets.get(clip.assetId).buffer;
    const key = `${clip.id}:${project.bpm}`;
    if (!soundCache.has(key)) {
      const samples = C.synth(clip, t.kind, project.bpm);
      const buffer = ctx.createBuffer(1, samples.length, 44100);
      buffer.copyToChannel(samples, 0); soundCache.set(key, buffer);
    }
    return soundCache.get(key);
  }
  // Audition without writing solo/mute, moving regions, or adding undo entries.
  function stopPreview() {
    previewRequest++;
    if (preview) {
      for (const source of preview.sources) { source.onended = null; try { source.stop(); } catch {} source.disconnect(); }
      preview.gain.disconnect(); preview = null;
    }
    for (const [id, text] of [["preview-audio", "Listen to selection"], ["preview-original", "Listen to original"], ["preview-melody", "Listen to notes"]]) {
      $(id).textContent = text; $(id).setAttribute("aria-pressed", "false");
    }
  }
  async function listenPreview(kind) {
    if (busy) return;
    const pair = selectedPair(); if (!pair) return;
    const buttonId = kind === "audio" ? "preview-audio" : kind === "original" ? "preview-original" : "preview-melody";
    if (preview?.buttonId === buttonId) { stopPreview(); return; }
    pause();
    const request = ++previewRequest;
    try {
      const ctx = context(); await ctx.resume();
      if (request !== previewRequest || selectedPair()?.clip.id !== pair.clip.id) return;
      const { t, clip } = pair, parts = [];
      if (kind === "audio" || kind === "original") {
        const source = kind === "audio" ? clip : t.melodyExtraction;
        const asset = source && assets.get(source.assetId);
        if (!asset) throw new Error("The original audio is no longer in this session.");
        parts.push({ buffer: asset.buffer, offset: source.trimStart, duration: source.trimEnd - source.trimStart, at: 0 });
      } else {
        const start = Math.min(...t.clips.map(c => c.start));
        for (const region of t.clips) parts.push({ buffer: audioBuffer(ctx, t, region), offset: 0,
          duration: region.length * 60 / project.bpm, at: (region.start - start) * 60 / project.bpm });
      }
      const originalTrack = kind === "original" && project.tracks.find(track => track.kind === "audio" && track.clips.some(c => c.id === t.melodyExtraction.sourceClipId));
      const gain = ctx.createGain(); gain.gain.value = originalTrack ? originalTrack.gain : t.gain; gain.connect(master);
      preview = { buttonId, clipId: clip.id, gain, sources: [] };
      const at = ctx.currentTime + .03;
      for (const part of parts) {
        const source = ctx.createBufferSource(); source.buffer = part.buffer; source.connect(gain);
        preview.sources.push(source);
        source.onended = () => {
          source.disconnect();
          if (request !== previewRequest || !preview) return;
          preview.sources = preview.sources.filter(s => s !== source);
          if (!preview.sources.length) stopPreview();
        };
        source.start(at + part.at, part.offset, Math.min(part.duration, part.buffer.duration - part.offset));
      }
      $(buttonId).textContent = kind === "audio" ? "Stop selection" : kind === "original" ? "Stop original" : "Stop notes";
      $(buttonId).setAttribute("aria-pressed", "true");
      report("Listening in isolation. Track mute and solo settings stay as you set them.");
    } catch (error) { stopPreview(); report(error.message, true); }
  }
  function schedule(ctx, output, origin, fromBeat, end, live, windowed = false, cycleFrom = fromBeat, cycleEnd = end) {
    const sec = 60 / project.bpm;
    const pending = [];
    for (const t of project.tracks) {
      const gain = (live && trackGains.get(t.id)) || ctx.createGain();
      gain.gain.value = C.audible(project, t) ? t.gain : 0;
      if (!live || !trackGains.has(t.id)) gain.connect(output);
      if (live) trackGains.set(t.id, gain);
      for (const clip of t.clips) {
        // Imported audio is already decoded: start it once per cycle and let
        // its original buffer run continuously. Only MIDI needs small renders.
        const wholeAudio = windowed && t.kind === "audio";
        const finish = Math.min(wholeAudio ? cycleEnd : end, clip.start + C.length(clip, t.kind, project.bpm));
        const begin = Math.max(wholeAudio ? cycleFrom : fromBeat, clip.start);
        if (wholeAudio && (begin < fromBeat || begin >= end)) continue;
        if (finish <= begin) continue;
        const source = ctx.createBufferSource();
        if (windowed && t.kind !== "audio") {
          const samples = C.synth(clip, t.kind, project.bpm, 44100,
            { start: (begin - clip.start) * sec, end: (finish - clip.start) * sec });
          if (!samples.length) continue;
          source.buffer = ctx.createBuffer(1, samples.length, 44100);
          source.buffer.copyToChannel(samples, 0);
        } else source.buffer = audioBuffer(ctx, t, clip);
        source.connect(gain);
        const offset = windowed && t.kind !== "audio" ? 0 :
          (t.kind === "audio" ? clip.trimStart : 0) + (begin - clip.start) * sec;
        pending.push({ source, at: (begin - fromBeat) * sec, offset, duration: (finish - begin) * sec });
        if (live) {
          sources.push(source);
          source.onended = () => { source.disconnect(); sources = sources.filter(s => s !== source); };
        }
      }
    }
    const clock = typeof origin === "function" ? origin() : origin;
    for (const part of pending) part.source.start(clock + part.at, part.offset, part.duration);
  }
  function currentBeat() {
    if (!playing) return cursor;
    const elapsed = Math.max(0, audio.currentTime - startTime) * project.bpm / 60;
    if (looping) {
      const len = Math.max(.25, loopEnd - loopStart);
      return loopStart + (((startBeat - loopStart) + elapsed) % len + len) % len;
    }
    return Math.min(loopEnd, startBeat + elapsed);
  }
  function pause(reset = false) {
    stopPreview();
    playbackRequest++;
    if (playing) cursor = currentBeat();
    playing = false; clearInterval(playbackTimer);
    for (const source of sources) { try { source.stop(); } catch {} source.disconnect(); }
    sources = []; for (const gain of trackGains.values()) gain.disconnect(); trackGains.clear();
    if (reset) cursor = 0;
    $("play").textContent = "▶ Play"; $("play").setAttribute("aria-label", "Play");
    $("play").classList.remove("playing"); $("meter").value = 0; drawPlayhead();
  }
  async function play() {
    if (busy) return;
    if (playing) { pause(); return; }
    stopPreview();
    const end = C.endBeat(project);
    if (!end) { report("Add audio, piano notes, or drums first."); return; }
    const request = ++playbackRequest;
    try {
      const ctx = context(); await ctx.resume();
      // Stop, edits, or another Play may happen while the audio device wakes.
      if (request !== playbackRequest) return;
      if (cursor >= end) cursor = 0;
      const range = looping && project.loop &&
        project.loop.start < project.loop.end && project.loop.start < end ? project.loop : null;
      const ls = range ? range.start : 0, le = range ? Math.min(range.end, end) : end;
      if (looping && (cursor < ls || cursor >= le)) cursor = ls;
      startBeat = cursor; loopStart = ls; loopEnd = le; startTime = ctx.currentTime + .045;
      nextCycle = startTime + (le - cursor) * 60 / project.bpm;
      let queuedBeat = cursor, queuedTime = startTime, cycleFrom = cursor;
      let firstWindow = true;
      const pump = () => {
        // A bounded lookahead keeps long imports off the startup path. Freeze
        // the horizon so an overloaded device cannot trap the UI in this loop.
        const horizon = ctx.currentTime + .35;
        while (queuedTime < horizon) {
          if (queuedBeat >= le) {
            if (!looping) break;
            queuedBeat = ls; cycleFrom = ls;
          }
          const until = Math.min(le, queuedBeat + .25 * project.bpm / 60);
          const origin = firstWindow ? () => {
            // Establish the shared clock after the first small render so even
            // dense opening chords start together, never at times in the past.
            startTime = queuedTime = ctx.currentTime + .045;
            nextCycle = startTime + (le - cursor) * 60 / project.bpm;
            return queuedTime;
          } : queuedTime;
          schedule(ctx, master, origin, queuedBeat, until, true, true, cycleFrom, le);
          firstWindow = false;
          queuedTime += (until - queuedBeat) * 60 / project.bpm;
          queuedBeat = until;
        }
      };
      pump();
      playing = true;
      $("play").textContent = "Ⅱ Pause"; $("play").setAttribute("aria-label", "Pause");
      $("play").classList.add("playing");
      playbackTimer = setInterval(() => {
        try {
          pump();
          if (!looping && audio.currentTime >= nextCycle) pause(true);
        } catch (error) { pause(); report(`Playback failed: ${error.message}`, true); }
      }, 30);
      report(range ? `Looping bars ${ls / 4 + 1}–${le / 4}.` : "Playing audio, piano, and drums together.");
    } catch (error) {
      if (request !== playbackRequest) return;
      pause(); report(`Playback failed: ${error.message}`, true);
    }
  }
  function seek(beat) {
    const resume = playing; pause(); cursor = C.clamp(beat, 0, beatsShown()); drawPlayhead();
    if (resume) void play();
  }
  async function exportWav() {
    await exclusive(async () => {
      const end = C.endBeat(project);
      if (!end || !project.master || !project.tracks.some(t => C.audible(project, t) && t.gain &&
          t.clips.some(c => t.kind === "audio" || c.notes.length)))
        throw new Error("Add audible audio or notes before exporting.");
      pause(); report("Rendering your full arrangement locally…");
      const offline = new OfflineAudioContext(2, Math.ceil(end * 60 / project.bpm * 44100), 44100);
      const gain = offline.createGain(); gain.gain.value = project.master; gain.connect(offline.destination);
      schedule(offline, gain, 0, 0, end, false);
      const rendered = await offline.startRendering();
      const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
      let peak = 0;
      for (const data of channels) for (const v of data) peak = Math.max(peak, Math.abs(v));
      if (!peak) throw new Error("The mix is silent. Add notes, turn up a track, or check mute/solo.");
      if (peak > 1) throw new Error("The mix clips. Lower Master or track volumes, then export again. No levels were changed.");
      download(new Blob([C.wav(channels, 44100)], { type: "audio/wav" }), filename(".wav"));
      report(`WAV ready: ${secondsLabel(rendered.duration)}, stereo 44.1 kHz. Audio, piano, and drums included.`);
    });
  }

  function waveform(canvas, buffer, begin = 0, finish = buffer?.duration || 0) {
    const width = Math.max(1, Math.min(3000, Math.round(canvas.clientWidth || 400)));
    canvas.width = width;
    const ctx = canvas.getContext("2d"), h = canvas.height;
    ctx.clearRect(0, 0, width, h);
    if (!buffer) return;
    const data = buffer.getChannelData(0), from = Math.floor(begin * buffer.sampleRate);
    const to = Math.min(data.length, Math.ceil(finish * buffer.sampleRate));
    ctx.strokeStyle = "#99d9c8"; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      const a = from + Math.floor(x / width * (to - from));
      const b = from + Math.floor((x + 1) / width * (to - from));
      let lo = 0, hi = 0;
      for (let i = a; i < b; i += Math.max(1, Math.floor((b - a) / 64))) {
        lo = Math.min(lo, data[i]); hi = Math.max(hi, data[i]);
      }
      ctx.moveTo(x, h / 2 + lo * h * .44); ctx.lineTo(x, h / 2 + hi * h * .44 + 1);
    }
    ctx.stroke();
  }
  function miniature(canvas, t, clip) {
    if (t.kind === "audio") { waveform(canvas, assets.get(clip.assetId)?.buffer, clip.trimStart, clip.trimEnd); return; }
    canvas.width = Math.max(1, Math.min(3000, Math.round(canvas.clientWidth)));
    const ctx = canvas.getContext("2d"), pitches = clip.notes.map(n => n.pitch);
    const lo = Math.min(48, ...pitches), hi = Math.max(72, ...pitches);
    ctx.fillStyle = t.kind === "drums" ? "#e0d59a" : "#bef264";
    for (const n of clip.notes) {
      const y = (1 - (n.pitch - lo) / (hi - lo)) * 30;
      ctx.fillRect(n.beat / clip.length * canvas.width, y, Math.max(2, n.duration / clip.length * canvas.width), 3);
    }
  }
  function renderTracks() {
    const scroll = $("arrangement-scroll"), scrollTop = scroll.scrollTop, scrollLeft = scroll.scrollLeft;
    const width = beatsShown() * zoom, root = $("tracks");
    $("arrangement").style.width = `calc(var(--head) + ${width}px)`;
    $("ruler").replaceChildren(); root.replaceChildren();
    $("clear-loop").hidden = !project.loop;
    $("zoom-out").disabled = zoom <= .1;
    $("zoom-in").disabled = zoom >= 72;
    let loopDiv = document.querySelector(".loop-region");
    if (!loopDiv) { loopDiv = element("div", "loop-region"); $("arrangement").append(loopDiv); }
    if (project.loop) {
      loopDiv.hidden = false;
      loopDiv.style.left = `calc(var(--head) + ${project.loop.start * zoom}px)`;
      loopDiv.style.width = `${(project.loop.end - project.loop.start) * zoom}px`;
    } else loopDiv.hidden = true;
    $("loop").title = project.loop
      ? `Loop bars ${project.loop.start / 4 + 1}–${project.loop.end / 4} (double-click ruler to clear)`
      : "Loop the full arrangement";
    const rulerStep = Math.max(4, Math.ceil(48 / (zoom * 4)) * 4);
    for (let beat = 0; beat < beatsShown(); beat += rulerStep) {
      const b = button(String(beat / 4 + 1), e => {
        if (e.detail === 0) seek(beat);
      }, `Seek to bar ${beat / 4 + 1}`);
      b.className = "bar-marker"; b.style.left = `${beat * zoom}px`; b.style.width = `${rulerStep * zoom}px`;
      $("ruler").append(b);
    }
    project.tracks.forEach((t, index) => {
      const row = element("div", "track-row" + ((checkedTracks.has(t.id) || t.clips.some(c => c.id === selected)) ? " selected" : ""));
      row.classList.toggle("is-muted", t.mute);
      const head = element("div", "track-column track-head"), title = element("div", "track-title");
      const check = element("input"); check.type = "checkbox"; check.checked = checkedTracks.has(t.id);
      check.setAttribute("aria-label", `Select track ${index + 1}: ${t.name}`); check.dataset.focus = t.id + "select";
      check.onchange = () => {
        if (check.checked) checkedTracks.add(t.id); else checkedTracks.delete(t.id);
        selected = null; noteId = ""; render();
      };
      title.append(check, element("span", "track-number", String(index + 1).padStart(2, "0")));
      const name = element("input", "track-name"); name.value = t.name; name.maxLength = 200;
      name.setAttribute("aria-label", `Rename track ${index + 1}`); name.title = t.name;
      name.dataset.focus = t.id + "name";
      name.onchange = () => change(() => { t.name = name.value.trim() || t.kind; }, "Track renamed.");
      name.onkeydown = e => { if (e.key === "Enter") name.blur(); };
      title.append(name); head.append(title);
      const controls = element("div", "track-controls");
      for (const [key, text] of [["mute", "Mute"], ["solo", "Solo"]]) {
        const b = button(key === "mute" && t.mute ? "Muted" : text, () => change(() => { t[key] = !t[key]; }), `${key === "mute" ? "Mute" : "Solo"} ${t.name}`);
        b.title = `${t[key] ? "Turn off" : "Turn on"} ${key} for ${t.name}`;
        b.setAttribute("aria-pressed", String(t[key])); b.dataset.focus = t.id + key; controls.append(b);
      }
      const volume = element("input"); volume.type = "range"; volume.min = 0; volume.max = 1.5; volume.step = .01;
      volume.value = t.gain; volume.setAttribute("aria-label", `${t.name} volume`); volume.dataset.focus = t.id + "gain";
      volume.onchange = () => change(() => { t.gain = +volume.value; }); controls.append(volume);
      if (t.kind !== "audio") {
        const add = button("+ Region", () => change(() => {
          const start = Math.max(0, ...t.clips.map(c => c.start + c.length));
          const c = C.region(t.kind, start); t.clips.push(c); checkedTracks.clear(); selected = c.id; page = 0; noteId = "";
        }), `Add region to ${t.name}`);
        add.dataset.focus = t.id + "add";
        controls.append(add);
      }
      head.append(controls);
      const actions = element("div", "track-actions");
      const dup = button("Duplicate", () => change(() => {
        const copy = C.duplicateTrack(t);
        project.tracks.splice(project.tracks.findIndex(x => x.id === t.id) + 1, 0, copy);
        checkedTracks.clear(); selected = copy.clips[0]?.id || null;
        page = 0; noteId = "";
      }, "Track duplicated with its regions. Undo restores the previous arrangement."), `Duplicate track ${index + 1}: ${t.name}`);
      dup.disabled = project.tracks.length >= 32;
      dup.dataset.focus = t.id + "duplicate";
      const remove = button("Remove", () => removeTracks([t.id]), `Remove track ${index + 1}: ${t.name}`);
      remove.dataset.focus = t.id + "remove";
      remove.className = "danger";
      actions.append(dup, remove);
      const siblings = C.midiSiblings(project, t);
      if (siblings.length > 1) {
        const group = button("Select MIDI parts", () => {
          checkedTracks = new Set(siblings); selected = null; noteId = ""; render();
          $("remove-selected").focus({ preventScroll: true });
          report(`Selected all ${siblings.length} parts of this MIDI import. Remove selected tracks deletes them together; Undo restores them.`);
        }, `Select all ${siblings.length} parts of ${t.midiImport?.name || t.clips[0].name}`);
        group.dataset.focus = t.id + "group";
        actions.append(group);
      }
      head.append(actions); row.append(head);
      const lane = element("div", "lane"); lane.style.width = `${width}px`;
      const gridBeat = zoom >= 12 ? 1 : rulerStep;
      lane.style.backgroundImage = `repeating-linear-gradient(to right, #303036 0 1px, transparent 1px ${Math.max(4, gridBeat) * zoom}px),repeating-linear-gradient(to right, #202024 0 1px, transparent 1px ${gridBeat * zoom}px)`;
      lane.title = t.kind === "audio" ? "Drag a region to move it" : "Double-click empty space to add a region";
      lane.ondblclick = event => {
        if (event.target !== lane || t.kind === "audio") return;
        const start = Math.floor((event.clientX - lane.getBoundingClientRect().left) / (zoom * 4)) * 4;
        change(() => { const c = C.region(t.kind, start); t.clips.push(c); checkedTracks.clear(); selected = c.id; page = 0; noteId = ""; });
      };
      for (const clip of t.clips) {
        const b = button("", () => { if (!b.dataset.dragged) selectClip(clip.id); }, `${clip.name}, ${t.name}, bar ${(clip.start / 4 + 1).toFixed(2)}`);
        b.className = `clip ${t.kind}${selected === clip.id ? " selected" : ""}`; b.dataset.focus = clip.id;
        b.setAttribute("aria-pressed", String(selected === clip.id));
        b.title = `${clip.name} · ${beatLabel(clip.start)}\nDrag to move · Alt: bypass snap`;
        b.style.left = `${clip.start * zoom}px`; b.style.width = `${Math.max(18, C.length(clip, t.kind, project.bpm) * zoom)}px`;
        b.append(element("span", "clip-label", clip.name));
        const canvas = element("canvas"); canvas.height = 38; canvas.setAttribute("aria-hidden", "true"); b.append(canvas);
        b.onpointerdown = e => {
          if (busy || e.button !== 0) return;
          const x = e.clientX, start = clip.start; let moved = false, position = start;
          b.dataset.dragged = ""; b.setPointerCapture(e.pointerId);
          const finish = () => {
            b.onpointermove = null; b.onpointerup = null; b.onpointercancel = null;
            b.classList.remove("dragging"); $("move-position").hidden = true;
            $("timeline-hint").hidden = false;
          };
          b.onpointermove = move => {
            if (Math.abs(move.clientX - x) < 4 && !moved) return;
            moved = true;
            position = snapBeat(start + (move.clientX - x) / zoom, move.altKey);
            b.style.left = `${position * zoom}px`;
            b.classList.add("dragging"); $("timeline-hint").hidden = true;
            $("move-position").hidden = false;
            $("move-position").textContent = `${clip.name} → ${beatLabel(position)}${move.altKey || !+$("snap").value ? " · Free move" : " · Snapped"}`;
          };
          b.onpointerup = () => {
            finish();
            if (moved && position !== start) { b.dataset.dragged = "yes"; change(() => { clip.start = position; checkedTracks.clear(); selected = clip.id; noteId = ""; }, `${clip.name} moved to ${beatLabel(position)}. Undo restores its position.`); }
          };
          b.onpointercancel = () => { finish(); b.style.left = `${start * zoom}px`; };
        };
        lane.append(b); requestAnimationFrame(() => { if (canvas.isConnected) miniature(canvas, t, clip); });
      }
      row.append(lane); root.append(row);
    });
    $("empty").hidden = project.tracks.length > 0;
    $("import-hint").hidden = project.tracks.length > 0;
    $("track-count").textContent = `${project.tracks.length} track${project.tracks.length === 1 ? "" : "s"}`;
    scroll.scrollTop = scrollTop; scroll.scrollLeft = scrollLeft;
  }
  let editorOpen = false, lastEditorClip = null;
  function setEditorFocus(focused) {
    document.body.classList.toggle("editor-focused", focused);
    $("editor-focus").textContent = focused ? "Back to arrangement" : "Focus editor";
    $("editor-focus").setAttribute("aria-pressed", String(focused));
    document.querySelector(".main-column").scrollTop = 0;
  }
  function setEditor(open) {
    if (!open) { stopPreview(); setEditorFocus(false); }
    editorOpen = open;
    document.getElementById("editor").classList.toggle("collapsed", !open);
    document.getElementById("editor-toggle").setAttribute("aria-expanded", String(open));
    document.getElementById("editor-toggle").textContent = open ? "▾" : "▸";
    if (!open) document.querySelector(".main-column").scrollTop = 0;
  }
  function renderEditor() {
    const pair = selectedPair();
    if (preview && preview.clipId !== pair?.clip.id) stopPreview();
    $("editor-focus").hidden = !pair;
    if (!pair) setEditorFocus(false);
    if (pair && pair.clip.id !== lastEditorClip) setEditor(true);
    lastEditorClip = pair?.clip.id || null;
    $("editor-content").hidden = !pair; $("editor-empty").hidden = !!pair;
    if (!pair) { $("editor-kind").textContent = "REGION EDITOR"; $("editor-title").textContent = "Select a region to make it yours"; return; }
    const { t, clip } = pair;
    $("editor-kind").textContent = t.kind === "audio" ? "AUDIO · NON-DESTRUCTIVE TRIM" : t.kind === "drums" ? "DRUMS · STEP SEQUENCER" : "PIANO · NOTE EDITOR";
    $("editor-title").textContent = clip.name;
    $("track-name").value = t.name; $("clip-name").value = clip.name;
    $("clip-bar").value = +(clip.start / 4 + 1).toFixed(4);
    $("clip-length").value = clip.length || 4; $("length-label").hidden = t.kind === "audio";
    $("audio-editor").hidden = t.kind !== "audio"; $("note-editor").hidden = t.kind === "audio";
    if (t.kind === "audio") {
      $("trim-in").value = +clip.trimStart.toFixed(3); $("trim-out").value = +clip.trimEnd.toFixed(3);
      $("trim-out").max = assets.get(clip.assetId).buffer.duration;
      waveform($("audio-wave"), assets.get(clip.assetId).buffer, clip.trimStart, clip.trimEnd);
      const duration = clip.trimEnd - clip.trimStart;
      $("phrase-duration").textContent = `${duration.toFixed(2)} s selected`;
      const reason = duration > 60 ? "Choose a shorter phrase: 60 seconds maximum." : duration < .1 ? "Choose at least 0.1 seconds of audio." :
        project.tracks.length >= 32 ? "All 32 tracks are in use. Remove a track to make room for notes." : "";
      $("extract-melody").disabled = !!reason;
      $("melody-eligibility").textContent = reason; $("melody-eligibility").hidden = !reason;
      return;
    }
    const extraction = t.kind === "piano" && t.melodyExtraction;
    $("melody-review").hidden = !extraction;
    if (extraction) {
      const count = t.clips.reduce((sum, region) => sum + region.notes.length, 0);
      $("melody-result-title").textContent = `${count} editable note${count === 1 ? "" : "s"}`;
      $("preview-original").disabled = !assets.has(extraction.assetId);
      $("return-source").disabled = !project.tracks.some(track => track.kind === "audio" && track.clips.some(c => c.id === extraction.sourceClipId));
      $("melody-result-hint").textContent = assets.has(extraction.assetId) ? "Compare the phrase, then adjust the notes below. Listening leaves your mix settings alone." : "The original audio is no longer in this session. Your notes are still editable.";
    }
    page = C.clamp(page, 0, Math.ceil(clip.length / 4) - 1);
    $("page-label").textContent = `Bar ${page + 1} of ${Math.ceil(clip.length / 4)}`;
    $("page-prev").disabled = !page; $("page-next").disabled = (page + 1) * 4 >= clip.length;
    $("octave-label").hidden = t.kind === "drums";
    $("piano-editor").hidden = t.kind === "drums"; $("drum-editor").hidden = t.kind !== "drums";
    $("note-instructions").textContent = t.kind === "drums" ? "Each step is a 16th note. Click again to remove." : "Click an empty cell to add. Click a note to edit below.";
    if (t.kind === "drums") { renderDrums(clip); return; }
    const select = $("note-select"); select.replaceChildren(new Option("New note", ""));
    for (const n of [...clip.notes].sort((a, b) => a.beat - b.beat || a.pitch - b.pitch))
      select.add(new Option(`${C.noteName(n.pitch)} · beat ${+(n.beat + 1).toFixed(3)}`, n.id));
    const n = clip.notes.find(n => n.id === noteId);
    if (!n) noteId = "";
    select.value = noteId;
    if (n) {
      $("note-pitch").value = n.pitch; $("note-beat").value = +(n.beat + 1).toFixed(4);
      $("note-length").value = +n.duration.toFixed(4); $("note-velocity").value = Math.round(n.velocity * 100);
    }
    $("note-beat").max = clip.length + .99; $("note-length").max = clip.length;
    $("apply-note").textContent = n ? "Update note" : "Add note"; $("remove-note").disabled = !n;
    drawPiano(clip);
  }
  function drawPiano(clip) {
    const canvas = $("piano-grid"), ctx = canvas.getContext("2d"), w = canvas.width, h = canvas.height;
    const base = +$("octave").value, key = 64, cell = (w - key) / 16, row = h / 25;
    ctx.clearRect(0, 0, w, h);
    for (let r = 0; r < 25; r++) {
      const pitch = base + 24 - r, black = [1, 3, 6, 8, 10].includes(pitch % 12);
      ctx.fillStyle = black ? "#17171b" : "#202024"; ctx.fillRect(key, r * row, w - key, row);
      ctx.fillStyle = black ? "#333339" : "#e4e4e7"; ctx.fillRect(0, r * row, key, row - 1);
      ctx.fillStyle = black ? "#d4d4d8" : "#27272a"; ctx.font = "10px system-ui";
      ctx.fillText(C.noteName(pitch), 8, r * row + 11);
    }
    for (let step = 0; step <= 16; step++) {
      ctx.strokeStyle = step % 4 ? "#333338" : "#55555e"; ctx.beginPath();
      ctx.moveTo(key + step * cell, 0); ctx.lineTo(key + step * cell, h); ctx.stroke();
    }
    for (const n of clip.notes) {
      if (n.beat >= page * 4 + 4 || n.beat + n.duration <= page * 4 || n.pitch < base || n.pitch > base + 24) continue;
      const start = Math.max(n.beat, page * 4), end = Math.min(n.beat + n.duration, page * 4 + 4);
      ctx.fillStyle = n.id === noteId ? "#ecfccb" : "#a3cf59";
      ctx.fillRect(key + (start - page * 4) * cell * 4 + 1, (base + 24 - n.pitch) * row + 1, Math.max(2, (end - start) * cell * 4 - 2), row - 2);
    }
  }
  function renderDrums(clip) {
    const root = $("drum-editor"); root.replaceChildren();
    const counts = element("div", "drum-counts"); counts.append(element("span", "", "16 STEPS / BAR"));
    for (let s = 0; s < 16; s++) counts.append(element("span", "", s % 4 === 0 ? String(s / 4 + 1) : "·"));
    root.append(counts);
    C.drums.forEach(drum => {
      const row = element("div", "drum-row"); row.append(element("span", "", drum.name));
      for (let step = 0; step < 16; step++) {
        const beat = page * 4 + step / 4;
        const matching = clip.notes.filter(n => n.pitch === drum.midi && n.beat >= beat && n.beat < beat + .25);
        const b = button("", () => change(() => {
          if (matching.length) clip.notes = clip.notes.filter(n => !matching.some(m => m.id === n.id));
          else clip.notes.push({ id: C.uid(), pitch: drum.midi, beat, duration: Math.min(.25, clip.length - beat), velocity: .8 });
        }), `${drum.name}, bar ${page + 1}, step ${step + 1}`);
        b.className = "step" + (step % 4 === 0 ? " group-start" : "");
        b.setAttribute("aria-pressed", String(!!matching.length)); b.disabled = beat >= clip.length;
        b.dataset.focus = `${clip.id}-${drum.midi}-${step}`; row.append(b);
      }
      root.append(row);
    });
  }
  function drawPlayhead() {
    const beat = currentBeat();
    $("playhead").style.left = `calc(var(--head) + ${beat * zoom}px)`;
    $("position").textContent = `${Math.floor(beat / 4) + 1}.${Math.floor(beat % 4) + 1}.${String(Math.floor(beat % 1 * 100)).padStart(2, "0")}`;
    $("seek").value = beat;
  }
  function render() {
    const column = document.querySelector(".main-column"), columnTop = column.scrollTop;
    const scroll = $("arrangement-scroll"), scrollTop = scroll.scrollTop, scrollLeft = scroll.scrollLeft;
    const focus = document.activeElement?.dataset.focus;
    $("session-name").value = project.name; $("tempo").value = project.bpm; $("master").value = project.master;
    $("undo").disabled = !undo.length; $("redo").disabled = !redo.length;
    $("seek").max = beatsShown(); $("duration").textContent = secondsLabel(C.endBeat(project) * 60 / project.bpm);
    renderSelection(); renderTracks(); renderEditor(); drawPlayhead();
    if (focus) [...document.querySelectorAll("[data-focus]")].find(e => e.dataset.focus === focus)?.focus({ preventScroll: true });
    column.scrollTop = columnTop;
    scroll.scrollTop = scrollTop; scroll.scrollLeft = scrollLeft;
  }

  $("add-audio").onclick = $("empty-audio").onclick = () => $("audio-file").click();
  $("record-voice").onclick = $("empty-record").onclick = recordVoice;
  $("extract-melody").onclick = extractMelody;
  $("preview-audio").onclick = () => listenPreview("audio");
  $("preview-original").onclick = () => listenPreview("original");
  $("preview-melody").onclick = () => listenPreview("melody");
  $("return-source").onclick = () => {
    const id = selectedPair()?.t.melodyExtraction?.sourceClipId;
    if (id) { selectClip(id); $("preview-audio").focus({ preventScroll: true }); }
  };
  $("audio-file").onchange = e => { void importAudio([...e.target.files]); e.target.value = ""; };
  $("add-piano").onclick = () => addTrack("piano");
  $("add-drums").onclick = () => addTrack("drums");
  $("import-midi").onclick = $("empty-midi").onclick = () => $("midi-file").click();
  $("midi-file").onchange = e => { void importMidi([...e.target.files]); e.target.value = ""; };
  $("side-new").onclick = () => {
    const apply = () => { void startTemplate("blank", "Undo can bring this arrangement back until you reload."); };
    if (!project.tracks.length && !dirty) apply();
    else confirmEdit("Start a new session?",
      "Your current arrangement is stashed in the sidebar first, so nothing is lost. Undo can bring this arrangement back until you reload.",
      "Start new session", apply);
  };
  $("tpl-blank").onclick = () => {
    if (!project.tracks.length && !dirty) void startTemplate("blank", "");
    else confirmEdit("Start a blank session?",
      "Your current arrangement is stashed in the sidebar first, so nothing is lost.",
      "Start blank session", () => void startTemplate("blank", ""));
  };
  $("tpl-piano").onclick = () => {
    if (!project.tracks.length && !dirty) void startTemplate("piano", "");
    else confirmEdit("Start a piano sketch?",
      "Your current arrangement is stashed in the sidebar first, so nothing is lost.",
      "Start piano sketch", () => void startTemplate("piano", ""));
  };
  $("tpl-drums").onclick = () => {
    if (!project.tracks.length && !dirty) void startTemplate("drums", "");
    else confirmEdit("Start a drum beat?",
      "Your current arrangement is stashed in the sidebar first, so nothing is lost.",
      "Start drum beat", () => void startTemplate("drums", ""));
  };
  $("tpl-beat").onclick = () => {
    if (!project.tracks.length && !dirty) void startTemplate("beat", "");
    else confirmEdit("Start Piano + Drums?",
      "Your current arrangement is stashed in the sidebar first, so nothing is lost.",
      "Start piano and drums", () => void startTemplate("beat", ""));
  };
  $("fit-song").onclick = fitSong;
  $("timeline-focus").onclick = () => {
    const focused = document.body.classList.toggle("timeline-focused");
    if (focused) setEditorFocus(false);
    $("timeline-focus").textContent = focused ? "Exit timeline focus" : "Focus timeline";
    $("timeline-focus").setAttribute("aria-pressed", String(focused));
    drawPlayhead();
  };
  $("select-all-tracks").onchange = e => {
    checkedTracks = new Set(e.target.checked ? project.tracks.map(t => t.id) : []);
    selected = null; noteId = ""; render();
  };
  $("remove-selected").onclick = () => removeTracks([...checkedTracks]);
  $("clear-selection").onclick = () => { checkedTracks.clear(); selected = null; noteId = ""; render(); };
  $("quick-duplicate").onclick = duplicateRegion;
  $("export-midi").onclick = () => {
    try {
      if (checkedTracks.size) throw new Error("Select one piano region to export MIDI.");
      const bytes = C.exportMidi(project, selected), pair = selectedPair();
      const name = pair.clip.name.replace(/[^a-zA-Z0-9 _-]/g, "").trim() || "melody";
      download(new Blob([bytes], { type: "audio/midi" }), `${name}-song-position.mid`);
      $("midi-export-hint").textContent = "MIDI download prepared with song position. Render from bar 1 and place the vocal WAV at beat 0.";
      report("Selected piano region exported as MIDI with session tempo and 4/4 meter.");
    } catch (error) {
      $("midi-export-hint").hidden = false;
      $("midi-export-hint").textContent = error.message;
      report(error.message, true);
    }
  };
  $("quick-remove").onclick = removeRegion;
  $("edit-region").onclick = () => {
    if (document.body.classList.contains("timeline-focused")) $("timeline-focus").click();
    setEditor(true);
    document.querySelector(".region-details").open = true;
    document.querySelector(".editor").scrollIntoView({ block: "nearest" }); $("clip-name").focus({ preventScroll: true });
  };
  $("side-save").onclick = saveSession;
  $("side-open").onclick = () => $("project-file").click();
  $("project-file").onchange = e => { void openSession(e.target.files[0]); e.target.value = ""; };
  $("export").onclick = exportWav;
  $("play").onclick = play; $("stop").onclick = () => pause(true); $("rewind").onclick = () => seek(0);
  $("loop").title = "Loop the full arrangement";
  $("loop").onclick = () => {
    const resume = playing; pause(); looping = !looping; $("loop").setAttribute("aria-pressed", String(looping));
    report(looping ? (project.loop ? `Loop on: ${beatLabel(project.loop.start)} to ${beatLabel(project.loop.end)}.` : "Loop on: the whole arrangement repeats.") : "Loop off."); if (resume) void play();
  };
  $("undo").onclick = () => history(true); $("redo").onclick = () => history(false);
  $("seek").oninput = e => seek(+e.target.value);
  $("zoom").oninput = e => setZoom(+e.target.value);
  $("zoom-out").onclick = () => setZoom(zoom / 1.5);
  $("zoom-in").onclick = () => setZoom(zoom * 1.5);
  $("clear-loop").onclick = () => change(() => { project.loop = null; }, "Loop cleared. Loop now covers the whole arrangement.");
  // Ruler: click seeks (bar buttons), drag selects a loop region, double-click clears it.
  const ruler = $("ruler");
  let rulerDrag = null, suppressRulerClick = false;
  ruler.addEventListener("pointerdown", e => {
    if (busy || e.button !== 0) return;
    rulerDrag = { x: e.clientX, rect: ruler.getBoundingClientRect(), moved: false };
    ruler.setPointerCapture(e.pointerId);
  });
  ruler.addEventListener("pointermove", e => {
    if (!rulerDrag) return;
    if (!rulerDrag.moved && Math.abs(e.clientX - rulerDrag.x) < 4) return;
    rulerDrag.moved = true;
    const q = v => C.clamp(Math.round((v - rulerDrag.rect.left) / zoom * 4) / 4, 0, 4096);
    const a = q(rulerDrag.x), b = q(e.clientX);
    rulerDrag.range = { start: Math.min(a, b), end: Math.max(a, b) };
    const loopDiv = document.querySelector(".loop-region");
    if (loopDiv && rulerDrag.range.end > rulerDrag.range.start) {
      loopDiv.hidden = false;
      loopDiv.style.left = `calc(var(--head) + ${rulerDrag.range.start * zoom}px)`;
      loopDiv.style.width = `${(rulerDrag.range.end - rulerDrag.range.start) * zoom}px`;
    }
  });
  ruler.addEventListener("pointerup", () => {
    if (rulerDrag?.moved && rulerDrag.range && rulerDrag.range.end - rulerDrag.range.start >= .25) {
      suppressRulerClick = true;
      const range = rulerDrag.range;
      change(() => { project.loop = range; },
        `Loop selected: bars ${range.start / 4 + 1}–${range.end / 4}. Press Loop to repeat it. Double-click the ruler to clear.`);
    }
    rulerDrag = null;
  });
  ruler.addEventListener("pointercancel", () => { rulerDrag = null; renderTracks(); });
  ruler.addEventListener("click", e => {
    if (suppressRulerClick) { e.stopPropagation(); e.preventDefault(); suppressRulerClick = false; }
    else if (e.detail !== 0) seek(snapBeat((e.clientX - ruler.getBoundingClientRect().left) / zoom, e.altKey));
  }, true);
  ruler.addEventListener("dblclick", () => {
    if (project.loop) change(() => { project.loop = null; }, "Loop cleared. Loop now covers the whole arrangement.");
  });
  $("arrangement-scroll").addEventListener("wheel", e => {
    if (!e.shiftKey) return;
    e.preventDefault();
    const head = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--head"));
    setZoom(zoom * (e.deltaY > 0 ? .9 : 1.1), e.clientX - $("arrangement-scroll").getBoundingClientRect().left - head);
  }, { passive: false });
  $("session-name").onchange = e => change(() => { project.name = e.target.value.trim() || "Untitled session"; });
  $("tempo").onchange = e => change(() => { project.bpm = +e.target.value; }, "Tempo updated. Audio keeps its original duration; notes follow the tempo.");
  $("master").oninput = e => { if (master) master.gain.value = +e.target.value; };
  $("master").onchange = e => change(() => { project.master = +e.target.value; });
  for (const [id, fn] of [
    ["track-name", (p, v) => { p.t.name = v.trim() || p.t.kind; }],
    ["clip-name", (p, v) => { p.clip.name = v.trim() || "Region"; }],
    ["clip-bar", (p, v) => { p.clip.start = (+v - 1) * 4; }],
    ["clip-length", (p, v) => {
      if (p.clip.notes.some(n => n.beat + n.duration > +v + .00001))
        throw new Error("Move or shorten notes beyond the new region end first.");
      p.clip.length = +v;
    }],
    ["trim-in", (p, v) => { p.clip.trimStart = +v; }],
    ["trim-out", (p, v) => {
      if (+v > assets.get(p.clip.assetId).buffer.duration) throw new Error("Trim out cannot exceed the source duration.");
      p.clip.trimEnd = +v;
    }],
  ]) $(id).onchange = e => { const pair = selectedPair(); if (pair) change(() => fn(pair, e.target.value)); };
  $("duplicate").onclick = duplicateRegion;
  $("remove-clip").onclick = removeRegion;
  $("remove-track").onclick = () => { const p = selectedPair(); if (p) removeTracks([p.t.id]); };
  $("page-prev").onclick = () => { page--; renderEditor(); };
  $("page-next").onclick = () => { page++; renderEditor(); };
  $("octave").onchange = () => renderEditor();
  $("editor-toggle").onclick = () => setEditor(!editorOpen);
  $("editor-focus").onclick = () => { setEditor(true); setEditorFocus(!document.body.classList.contains("editor-focused")); };
  $("octave").replaceChildren(...[0, 12, 24, 36, 48, 60, 72, 84, 96, 103].map(base =>
    new Option(`${C.noteName(base)}–${C.noteName(base + 24)}`, base, base === 48, base === 48)));
  for (let pitch = 0; pitch < 128; pitch++) $("note-pitch").add(new Option(C.noteName(pitch), pitch));
  $("note-pitch").value = 60;
  $("note-select").onchange = e => { noteId = e.target.value; renderEditor(); };
  $("apply-note").onclick = () => {
    const p = selectedPair(); if (!p) return;
    change(() => {
      const n = { id: noteId || C.uid(), pitch: +$("note-pitch").value, beat: +$("note-beat").value - 1,
        duration: +$("note-length").value, velocity: +$("note-velocity").value / 100 };
      const index = p.clip.notes.findIndex(n => n.id === noteId);
      if (index < 0) p.clip.notes.push(n); else p.clip.notes[index] = n;
      noteId = n.id;
    });
  };
  $("remove-note").onclick = removeNote;
  $("piano-grid").onclick = e => {
    const p = selectedPair(); if (!p) return;
    $("piano-grid").focus({ preventScroll: true });
    const rect = e.target.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width * e.target.width, y = (e.clientY - rect.top) / rect.height * e.target.height;
    const pitch = +$("octave").value + 24 - Math.floor(y / (e.target.height / 25));
    if (x < 64) {
      const ctx = context(); void ctx.resume();
      const samples = C.synth({ length: 1, notes: [{ pitch, beat: 0, duration: .5, velocity: .75 }] }, "piano", project.bpm);
      const b = ctx.createBuffer(1, samples.length, 44100); b.copyToChannel(samples, 0);
      const source = ctx.createBufferSource(); source.buffer = b; source.connect(master); source.start();
      source.onended = () => source.disconnect(); return;
    }
    const beat = page * 4 + Math.floor((x - 64) / (e.target.width - 64) * 16) / 4;
    if (beat >= p.clip.length) return;
    const existing = p.clip.notes.find(n => n.pitch === pitch && beat >= n.beat && beat < n.beat + n.duration);
    if (existing) { noteId = existing.id; renderEditor(); return; }
    change(() => {
      const n = { id: C.uid(), pitch, beat, duration: Math.min(.5, p.clip.length - beat), velocity: .75 };
      p.clip.notes.push(n); noteId = n.id;
    });
  };
  document.addEventListener("keydown", e => {
    if (busy || $("confirm-edit").open || e.target.closest('input:not([type="checkbox"]),select,textarea,[contenteditable]:not([contenteditable="false"])')) return;
    if (e.key === "Escape") {
      if (noteId && e.target.closest("#piano-editor")) { noteId = ""; renderEditor(); return; }
      checkedTracks.clear(); selected = null; noteId = ""; render(); $("select-all-tracks").focus({ preventScroll: true }); return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      if (e.repeat) { e.preventDefault(); return; }
      if (e.target.closest("#note-editor")) { e.preventDefault(); removeNote(); return; }
      if (checkedTracks.size) { e.preventDefault(); removeTracks([...checkedTracks]); }
      else if (selectedPair()) { e.preventDefault(); removeRegion(); }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); history(!e.shiftKey); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && selectedPair()) { e.preventDefault(); duplicateRegion(); }
    else if (e.code === "Space" && !e.target.closest("button,input")) { e.preventDefault(); void play(); }
    else if (e.key.toLowerCase() === "s" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.target.closest("button,input")) {
      e.preventDefault(); setPanel(!panelOpen);
    }
    else if (e.key.toLowerCase() === "e" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault(); setEditor(!editorOpen);
    }
  });
  const dropZone = document.querySelector(".workspace");
  const isMidi = file => /\.midi?$/i.test(file.name) || /^(audio\/(x-)?midi|application\/x-midi)$/i.test(file.type);
  const isAudio = file => file.type.startsWith("audio/") || /\.(wav|mp3|m4a|ogg|flac|aiff?|aac|webm)$/i.test(file.name);
  let dragDepth = 0;
  const clearDrop = () => { dragDepth = 0; dropZone.classList.remove("file-drag"); };
  dropZone.addEventListener("dragenter", e => {
    if (!busy && [...e.dataTransfer.types].includes("Files")) {
      e.preventDefault(); dragDepth++; dropZone.classList.add("file-drag");
    }
  });
  dropZone.addEventListener("dragleave", () => { if (--dragDepth <= 0) clearDrop(); });
  dropZone.addEventListener("dragover", e => {
    if ([...e.dataTransfer.types].includes("Files")) {
      e.preventDefault(); e.dataTransfer.dropEffect = busy ? "none" : "copy";
    }
  });
  dropZone.addEventListener("drop", e => {
    e.preventDefault(); clearDrop(); if (busy) return;
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    if (files.every(isMidi)) void importMidi(files);
    else if (files.some(isMidi)) report("Drop MIDI files and audio files separately. Nothing was added.", true);
    else if (files.every(isAudio)) void importAudio(files);
    else report("Drop .mid / .midi or audio files here. Use Open session for .simpledaw files.", true);
  });
  // Prevent the browser navigating away if a file misses the arrangement.
  window.addEventListener("dragover", e => {
    if ([...e.dataTransfer.types].includes("Files")) e.preventDefault();
  });
  window.addEventListener("drop", e => {
    if ([...e.dataTransfer.types].includes("Files")) e.preventDefault();
    clearDrop();
  });
  window.addEventListener("dragend", clearDrop);
  window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
  window.addEventListener("resize", () => { renderTracks(); renderEditor(); });
  const meterData = new Float32Array(1024);
  function frame() {
    if (playing) {
      drawPlayhead(); analyser.getFloatTimeDomainData(meterData);
      let peak = 0; for (const v of meterData) peak = Math.max(peak, Math.abs(v));
      $("meter").value = peak;
    }
    requestAnimationFrame(frame);
  }
  render(); requestAnimationFrame(frame);
  // Agent command channel: the local server queues JSON commands; the page
  // applies them live through the same validated change path as the UI.
  let lastSeq = null, polling = false;
  function runAgentCommand(cmd) {
    const a = cmd.args || {};
    if (cmd.op === "select") {
      if (a.clip) { selected = String(a.clip); page = 0; noteId = ""; render(); }
      return;
    }
    if (cmd.op === "seek") { seek(Math.max(0, +a.beat || 0)); return; }
    if (cmd.op === "play") { void play(); return; }
    if (cmd.op === "stop") { pause(true); return; }
    if (cmd.op === "zoom") {
      zoom = C.clamp(+a.px || 32, .1, 72); $("zoom").value = zoom; renderTracks(); drawPlayhead(); return;
    }
    change(() => { project = C.applyCommand(project, cmd); }, `Agent command applied: ${cmd.op}.`);
  }
  async function pollCommands() {
    if (polling || busy) return;
    polling = true;
    try {
      const r = await fetch(`/api/commands?since=${lastSeq ?? 0}`);
      if (busy) return;
      if (r.ok) {
        const d = await r.json();
        const fresh = lastSeq !== null;
        lastSeq = d.latest;
        if (fresh) for (const cmd of d.commands) {
          if (!busy) runAgentCommand(cmd);
        }
      }
    } catch { /* server offline: commands stay disabled, editing still works */ }
    finally { polling = false; }
  }
  setInterval(pollCommands, 800);
  void exclusive(async () => {
    try {
      await openDB();
      await loadStashes();
      const saved = await new Promise((resolve, reject) => {
        const req = db.transaction("drafts").objectStore("drafts").get("current");
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
      });
      if (saved) {
        const loaded = await loadBundle(saved); project = loaded.project; assets = loaded.assets;
        render(); report("Restored your local draft. Use Save session for a portable backup.");
        $("save-state").textContent = "Draft restored from this browser";
      }
    } catch (error) { report(`Draft could not be restored: ${error.message}. Open a saved session or start here.`, true); }
    void saveDraft();
  });
})();
