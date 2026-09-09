/* One arrangement, one audio clock. No libraries, uploads, or source-file writes. */
(() => {
  "use strict";
  const C = window.StudioCore, $ = id => document.getElementById(id);
  let project = C.blank(), assets = new Map(), selected = null, noteId = "";
  let page = 0, zoom = 32, cursor = 0, undo = [], redo = [], dirty = false;
  let audio, master, analyser, sources = [], trackGains = new Map(), soundCache = new Map();
  let playing = false, looping = false, startTime = 0, startBeat = 0, loopStart = 0, loopEnd = 0;
  let nextCycle = 0, cycleSeconds = 0, playbackTimer, saveTimer, busy = false, db;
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
      if (dirty && !confirm("Replace this draft? Save session first if you want to keep a separate copy.")) return;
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
      project = loaded.project; assets = loaded.assets; selected = null; noteId = "";
      undo = []; redo = []; cursor = 0; page = 0; soundCache.clear(); dirty = false;
      render(); await saveDraft(); report("Session opened. Audio, piano, and drums are ready.");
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
      selected = tracks[0].clips[0].id; page = 0; dirty = true;
      queueSave(); render(); report(`Added ${tracks.length} audio track${tracks.length === 1 ? "" : "s"}. Drag a region to place it.`);
    });
  }
  async function importMidi(file) {
    if (!file) return;
    await exclusive(async () => {
      if (file.size > 2_000_000) throw new Error("Use a MIDI file under 2 MB.");
      const parsed = C.parseMidi(await file.arrayBuffer()), next = C.copy(project);
      const wasEmpty = !next.tracks.length;
      if (wasEmpty) next.bpm = C.clamp(Math.round(parsed.bpm), 40, 240);
      for (const group of parsed.groups) {
        const t = C.track(group.kind, next.tracks.length + 1);
        t.name = file.name.replace(/\.[^.]+$/, "").slice(0, 110) + (group.kind === "drums" ? " · drums" : " · piano");
        // Split long files into readable 16-bar regions, splitting held notes at boundaries.
        const end = Math.max(...group.notes.map(n => n.beat + n.duration));
        for (let offset = 0; offset < end; offset += 64) {
          const notes = group.notes.filter(n => n.beat < offset + 64 && n.beat + n.duration > offset)
            .map(n => ({ ...n, id: C.uid(), beat: Math.max(n.beat, offset) - offset,
              duration: Math.min(n.beat + n.duration, offset + 64) - Math.max(n.beat, offset) }));
          if (!notes.length) continue;
          const r = C.region(group.kind, offset + Math.round(cursor * 4) / 4);
          r.length = Math.max(.25, Math.ceil(Math.min(64, end - offset) * 4) / 4);
          r.notes = notes; r.name = file.name.slice(0, 120); t.clips.push(r);
        }
        next.tracks.push(t);
      }
      C.validate(next); pause(); remember(); project = next; dirty = true;
      selected = next.tracks[next.tracks.length - parsed.groups.length].clips[0]?.id;
      page = 0; noteId = ""; soundCache.clear(); queueSave(); render();
      report(`MIDI imported as editable notes. ${wasEmpty ? `Tempo: ${next.bpm} BPM.` : "Existing session tempo kept."} ${parsed.warnings.join(" ")}`);
    });
  }
  function addTrack(kind) {
    change(() => {
      const t = C.track(kind, project.tracks.length + 1), c = C.region(kind, Math.floor(cursor / 4) * 4);
      t.clips.push(c); project.tracks.push(t); selected = c.id; page = 0; noteId = "";
    }, kind === "drums" ? "Click steps to build your beat. Duplicate the region to repeat it." : "Click the piano grid to write notes, or use the note controls below.");
  }
  function selectClip(id) { selected = id; page = 0; noteId = ""; render(); }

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
  function schedule(ctx, output, origin, fromBeat, end, live) {
    const sec = 60 / project.bpm;
    for (const t of project.tracks) {
      const gain = ctx.createGain(); gain.gain.value = C.audible(project, t) ? t.gain : 0;
      gain.connect(output); if (live) trackGains.set(t.id, gain);
      for (const clip of t.clips) {
        const finish = Math.min(end, clip.start + C.length(clip, t.kind, project.bpm));
        const begin = Math.max(fromBeat, clip.start);
        if (finish <= begin) continue;
        const source = ctx.createBufferSource(); source.buffer = audioBuffer(ctx, t, clip);
        source.connect(gain);
        const offset = (t.kind === "audio" ? clip.trimStart : 0) + (begin - clip.start) * sec;
        source.start(origin + (begin - fromBeat) * sec, offset, (finish - begin) * sec);
        if (live) {
          sources.push(source);
          source.onended = () => { source.disconnect(); sources = sources.filter(s => s !== source); };
        }
      }
    }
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
    if (playing) cursor = currentBeat();
    playing = false; clearInterval(playbackTimer);
    for (const source of sources) { try { source.stop(); } catch {} source.disconnect(); }
    sources = []; trackGains.clear();
    if (reset) cursor = 0;
    $("play").textContent = "▶ Play"; $("play").setAttribute("aria-label", "Play");
    $("play").classList.remove("playing"); $("meter").value = 0; drawPlayhead();
  }
  async function play() {
    if (busy) return;
    if (playing) { pause(); return; }
    const end = C.endBeat(project);
    if (!end) { report("Add audio, piano notes, or drums first."); return; }
    try {
      const ctx = context(); await ctx.resume();
      if (cursor >= end) cursor = 0;
      // Build buffers before establishing the clock, so synthesis cannot shift timing.
      for (const t of project.tracks) for (const clip of t.clips) audioBuffer(ctx, t, clip);
      const range = looping && project.loop &&
        project.loop.start < project.loop.end && project.loop.start < end ? project.loop : null;
      const ls = range ? range.start : 0, le = range ? Math.min(range.end, end) : end;
      if (looping && (cursor < ls || cursor >= le)) cursor = ls;
      startBeat = cursor; loopStart = ls; loopEnd = le; startTime = ctx.currentTime + .045;
      cycleSeconds = Math.max(.1, (le - ls) * 60 / project.bpm);
      schedule(ctx, master, startTime, cursor, le, true);
      nextCycle = startTime + (le - cursor) * 60 / project.bpm;
      playing = true;
      $("play").textContent = "Ⅱ Pause"; $("play").setAttribute("aria-label", "Pause");
      $("play").classList.add("playing");
      playbackTimer = setInterval(() => {
        if (looping) {
          while (nextCycle < audio.currentTime + .2) {
            schedule(audio, master, nextCycle, ls, le, true); nextCycle += cycleSeconds;
          }
        } else if (audio.currentTime >= nextCycle) pause(true);
      }, 30);
      report(range ? `Looping bars ${ls / 4 + 1}–${le / 4}.` : "Playing audio, piano, and drums together.");
    } catch (error) { pause(); report(`Playback failed: ${error.message}`, true); }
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
    const width = beatsShown() * zoom, root = $("tracks");
    $("arrangement").style.width = `calc(var(--head) + ${width}px)`;
    $("ruler").replaceChildren(); root.replaceChildren();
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
    for (let beat = 0; beat < beatsShown(); beat += 4) {
      const b = button(String(beat / 4 + 1), () => seek(beat), `Seek to bar ${beat / 4 + 1}`);
      b.className = "bar-marker"; b.style.left = `${beat * zoom}px`; b.style.width = `${4 * zoom}px`;
      $("ruler").append(b);
    }
    project.tracks.forEach((t, index) => {
      const row = element("div", "track-row" + (t.clips.some(c => c.id === selected) ? " selected" : ""));
      const head = element("div", "track-column track-head"), title = element("div", "track-title");
      title.append(element("span", "track-number", String(index + 1).padStart(2, "0")));
      const name = button(t.name, () => {
        if (t.clips.length) selectClip(t.clips[0].id);
        $("track-name").focus();
      }, `Edit ${t.name}`);
      name.className = "track-name"; title.append(name); head.append(title);
      const controls = element("div", "track-controls");
      for (const [key, text] of [["mute", "M"], ["solo", "S"]]) {
        const b = button(text, () => change(() => { t[key] = !t[key]; }), `${key === "mute" ? "Mute" : "Solo"} ${t.name}`);
        b.setAttribute("aria-pressed", String(t[key])); b.dataset.focus = t.id + key; controls.append(b);
      }
      const volume = element("input"); volume.type = "range"; volume.min = 0; volume.max = 1.5; volume.step = .01;
      volume.value = t.gain; volume.setAttribute("aria-label", `${t.name} volume`); volume.dataset.focus = t.id + "gain";
      volume.onchange = () => change(() => { t.gain = +volume.value; }); controls.append(volume);
      if (t.kind !== "audio") {
        const add = button("+", () => change(() => {
          const start = Math.max(0, ...t.clips.map(c => c.start + c.length));
          const c = C.region(t.kind, start); t.clips.push(c); selected = c.id; page = 0; noteId = "";
        }), `Add region to ${t.name}`);
        controls.append(add);
      }
      head.append(controls); row.append(head);
      const lane = element("div", "lane"); lane.style.width = `${width}px`;
      lane.style.backgroundImage = `repeating-linear-gradient(to right, #303036 0 1px, transparent 1px ${zoom * 4}px),repeating-linear-gradient(to right, #202024 0 1px, transparent 1px ${zoom}px)`;
      lane.ondblclick = event => {
        if (event.target !== lane || t.kind === "audio") return;
        const start = Math.floor((event.clientX - lane.getBoundingClientRect().left) / (zoom * 4)) * 4;
        change(() => { const c = C.region(t.kind, start); t.clips.push(c); selected = c.id; page = 0; });
      };
      for (const clip of t.clips) {
        const b = button("", () => { if (!b.dataset.dragged) selectClip(clip.id); }, `${clip.name}, ${t.name}, bar ${(clip.start / 4 + 1).toFixed(2)}`);
        b.className = `clip ${t.kind}${selected === clip.id ? " selected" : ""}`; b.dataset.focus = clip.id;
        b.style.left = `${clip.start * zoom}px`; b.style.width = `${Math.max(18, C.length(clip, t.kind, project.bpm) * zoom)}px`;
        b.append(element("span", "clip-label", clip.name));
        const canvas = element("canvas"); canvas.height = 38; canvas.setAttribute("aria-hidden", "true"); b.append(canvas);
        b.onpointerdown = e => {
          if (busy || e.button !== 0) return;
          const x = e.clientX, start = clip.start; let moved = false, position = start;
          b.dataset.dragged = ""; b.setPointerCapture(e.pointerId);
          b.onpointermove = move => {
            if (Math.abs(move.clientX - x) < 4 && !moved) return;
            moved = true;
            position = C.clamp(Math.round((start + (move.clientX - x) / zoom) * 4) / 4, 0, 4096);
            b.style.left = `${position * zoom}px`;
          };
          b.onpointerup = () => {
            b.onpointermove = null; b.onpointerup = null;
            if (moved) { b.dataset.dragged = "yes"; change(() => { clip.start = position; selected = clip.id; }); }
          };
          b.onpointercancel = () => { b.onpointermove = null; b.onpointerup = null; b.style.left = `${start * zoom}px`; };
        };
        lane.append(b); requestAnimationFrame(() => { if (canvas.isConnected) miniature(canvas, t, clip); });
      }
      row.append(lane); root.append(row);
    });
    $("empty").hidden = project.tracks.length > 0;
    $("track-count").textContent = `${project.tracks.length} track${project.tracks.length === 1 ? "" : "s"}`;
  }
  function renderEditor() {
    const pair = selectedPair();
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
      return;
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
    const focus = document.activeElement?.dataset.focus;
    $("session-name").value = project.name; $("tempo").value = project.bpm; $("master").value = project.master;
    $("undo").disabled = !undo.length; $("redo").disabled = !redo.length;
    $("seek").max = beatsShown(); $("duration").textContent = secondsLabel(C.endBeat(project) * 60 / project.bpm);
    renderTracks(); renderEditor(); drawPlayhead();
    if (focus) [...document.querySelectorAll("[data-focus]")].find(e => e.dataset.focus === focus)?.focus({ preventScroll: true });
  }

  $("add-audio").onclick = $("empty-audio").onclick = () => $("audio-file").click();
  $("audio-file").onchange = e => { void importAudio([...e.target.files]); e.target.value = ""; };
  $("add-piano").onclick = () => addTrack("piano");
  $("add-drums").onclick = () => addTrack("drums");
  $("import-midi").onclick = () => $("midi-file").click();
  $("midi-file").onchange = e => { void importMidi(e.target.files[0]); e.target.value = ""; };
  $("save").onclick = saveSession; $("open").onclick = () => $("project-file").click();
  $("project-file").onchange = e => { void openSession(e.target.files[0]); e.target.value = ""; };
  $("export").onclick = exportWav;
  $("play").onclick = play; $("stop").onclick = () => pause(true); $("rewind").onclick = () => seek(0);
  $("loop").title = "Loop the full arrangement";
  $("loop").onclick = () => {
    const resume = playing; pause(); looping = !looping; $("loop").setAttribute("aria-pressed", String(looping));
    report(looping ? "Loop on: the whole arrangement repeats." : "Loop off."); if (resume) void play();
  };
  $("undo").onclick = () => history(true); $("redo").onclick = () => history(false);
  $("seek").oninput = e => seek(+e.target.value);
  $("zoom").oninput = e => { zoom = +e.target.value; renderTracks(); drawPlayhead(); };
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
  }, true);
  ruler.addEventListener("dblclick", () => {
    if (project.loop) change(() => { project.loop = null; }, "Loop cleared. Loop now covers the whole arrangement.");
  });
  $("arrangement-scroll").addEventListener("wheel", e => {
    if (!e.shiftKey) return;
    e.preventDefault();
    zoom = C.clamp(zoom * (e.deltaY > 0 ? .9 : 1.1), 16, 72);
    $("zoom").value = zoom; renderTracks(); drawPlayhead();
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
  $("duplicate").onclick = () => {
    const p = selectedPair(); if (!p) return;
    change(() => { const c = C.duplicate(p.clip, p.t.kind, project.bpm); p.t.clips.push(c); selected = c.id; page = 0; });
  };
  $("remove-clip").onclick = () => {
    const p = selectedPair(); if (!p) return;
    change(() => { p.t.clips = p.t.clips.filter(c => c.id !== p.clip.id); selected = null; }, "Region removed from the arrangement. Undo restores it; the source audio is untouched.");
  };
  $("remove-track").onclick = () => {
    const p = selectedPair(); if (!p) return;
    change(() => { project.tracks = project.tracks.filter(t => t.id !== p.t.id); selected = null; }, "Track removed from the arrangement. Undo restores it.");
  };
  $("page-prev").onclick = () => { page--; renderEditor(); };
  $("page-next").onclick = () => { page++; renderEditor(); };
  $("octave").onchange = () => renderEditor();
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
  $("remove-note").onclick = () => {
    const p = selectedPair(); if (!p || !noteId) return;
    change(() => { p.clip.notes = p.clip.notes.filter(n => n.id !== noteId); noteId = ""; });
  };
  $("piano-grid").onclick = e => {
    const p = selectedPair(); if (!p) return;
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
    if (busy || e.target.closest("input,select,textarea,[contenteditable=true]")) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); history(!e.shiftKey); }
    else if (e.code === "Space" && e.target.tagName !== "BUTTON") { e.preventDefault(); void play(); }
  });
  $("arrangement-scroll").ondragover = e => { e.preventDefault(); };
  $("arrangement-scroll").ondrop = e => {
    e.preventDefault(); if (!busy) void importAudio([...e.dataTransfer.files]);
  };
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
      zoom = C.clamp(+a.px || 32, 16, 72); $("zoom").value = zoom; renderTracks(); drawPlayhead(); return;
    }
    change(() => { project = C.applyCommand(project, cmd); }, `Agent command applied: ${cmd.op}.`);
  }
  async function pollCommands() {
    if (polling) return;
    polling = true;
    try {
      const r = await fetch(`/api/commands?since=${lastSeq ?? 0}`);
      if (r.ok) {
        const d = await r.json();
        const fresh = lastSeq !== null;
        lastSeq = d.latest;
        if (fresh) for (const cmd of d.commands) {
          if (!busy) runAgentCommand(cmd);
        }
      }
    } catch { /* server offline: commands stay disabled, editing still works */ }
    polling = false;
  }
  setInterval(pollCommands, 800);
  void exclusive(async () => {
    try {
      await openDB();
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
