(() => {
  "use strict";
  const C = window.StudioCore;
  const pane = document.getElementById("midiPane");
  if (!pane || !C) return;

  const resizeHandle = document.getElementById("midiResize");
  const titleEl = document.getElementById("midiTitle");
  const barsInput = document.getElementById("midiBars");
  const gridWrap = document.getElementById("midiGridWrap");
  const gridSel = document.getElementById("midiGrid");
  const zoomWrap = document.getElementById("midiZoomWrap");
  const zoomOutBtn = document.getElementById("midiZoomOut");
  const zoomInBtn = document.getElementById("midiZoomIn");
  const pagerEl = document.getElementById("midiPager");
  const barPrevBtn = document.getElementById("midiBarPrev");
  const barNextBtn = document.getElementById("midiBarNext");
  const barLabelEl = document.getElementById("midiBarLabel");
  const previewBtn = document.getElementById("midiPreview");
  const exportBtn = document.getElementById("midiExportBtn");
  const closeBtn = document.getElementById("closeMidi");

  const pianoWrap = document.getElementById("pianoRollWrap");
  const pianoScroll = document.getElementById("pianoScroll");
  const pianoRuler = document.getElementById("pianoRuler");
  const pianoRulerCanvas = document.getElementById("pianoRulerCanvas");
  const pianoPlayheadCap = document.getElementById("pianoPlayheadCap");
  const pianoCanvas = document.getElementById("pianoCanvas");
  const pianoOverlay = document.getElementById("pianoOverlay");
  const pianoPlayhead = document.getElementById("pianoPlayhead");
  const hintEl = document.getElementById("midiHint");
  const noteControls = document.getElementById("midiNoteControls");
  const notePitchSel = document.getElementById("midiNotePitch");
  const noteBeatInput = document.getElementById("midiNoteBeat");
  const noteDurInput = document.getElementById("midiNoteDur");
  const noteVelInput = document.getElementById("midiNoteVel");
  const noteDelBtn = document.getElementById("midiNoteDelete");

  const drumWrap = document.getElementById("drumRollWrap");
  const drumGrid = document.getElementById("drumGrid");

  const HEIGHT_KEY = "simple-daw-midi-height";
  const DEFAULT_H = 290;
  const MIN_H = 180;
  const KEY_W = 52;
  const BEAT_W = 68;
  const ROW_H = 18;
  const TOP_BAR_H = 20;

  let currentHeight = DEFAULT_H;
  let pianoZoom = 1;
  let gridStep = 0.25;
  let barPage = 0;
  let selectedNoteId = "";
  let lastClipId = "";
  let lastScrolledClipId = "";
  let dragState = null;
  let lastClick = { id: "", at: 0, x: 0, y: 0 };
  let previewNodes = [];
  let previewTimer = 0;
  let previewClock = null;
  let playheadRaf = 0;
  let drumHeadSteps = [];
  let drumStepCols = [];
  let drumPlayheadEl = null;
  let lastDrumStep = -1;
  let lastDrumPlaying = false;
  let rulerDrag = null;

  const host = () => window.workspaceMidiHost;

  function formatSongTime(sec) {
    const s = Math.max(0, sec);
    const mins = Math.floor(s / 60);
    const rem = s - mins * 60;
    const whole = Math.floor(rem);
    const tenths = Math.round((rem - whole) * 10);
    if (tenths === 10) return `${mins}:${String(whole + 1).padStart(2, "0")}`;
    return tenths ? `${mins}:${String(whole).padStart(2, "0")}.${tenths}` : `${mins}:${String(whole).padStart(2, "0")}`;
  }

  for (let p = 127; p >= 0; p--) {
    notePitchSel.add(new Option(C.noteName(p), String(p)));
  }

  function maxHeight() {
    return Math.max(260, Math.round(window.innerHeight * 0.66));
  }

  function applyHeight(h, persist = true) {
    const next = C.clamp(Math.round(h), MIN_H, maxHeight());
    currentHeight = next;
    pane.style.setProperty("--midi-h", `${next}px`);
    resizeHandle?.setAttribute("aria-valuenow", String(next));
    if (persist) {
      try { localStorage.setItem(HEIGHT_KEY, String(next)); } catch {}
    }
    return next;
  }

  try {
    const savedH = Number(localStorage.getItem(HEIGHT_KEY));
    if (Number.isFinite(savedH) && savedH >= MIN_H) currentHeight = savedH;
  } catch {}
  applyHeight(currentHeight, false);

  function selectedTarget() {
    const h = host();
    if (!h) return null;
    const { selected, selectedIds } = h.getSelection();
    if (!selected || selectedIds.length !== 1) return null;
    const proj = h.getProject();
    for (const track of proj.tracks) {
      if (track.kind !== "piano" && track.kind !== "drums") continue;
      const clip = track.clips.find(c => c.id === selected);
      if (clip) return { track, clip, proj };
    }
    return null;
  }

  function stopPreview() {
    clearTimeout(previewTimer);
    previewTimer = 0;
    previewClock = null;
    cancelAnimationFrame(playheadRaf);
    playheadRaf = 0;
    for (const { source, gain } of previewNodes) {
      source.onended = null;
      try { source.stop(); } catch {}
      source.disconnect();
      gain.disconnect();
    }
    previewNodes = [];
    if (previewBtn) {
      previewBtn.setAttribute("aria-pressed", "false");
      previewBtn.textContent = "▶ Preview";
    }
    paintPlayhead();
  }

  async function auditionNote(kind, pitch, durationBeats = 0.5, velocity = 0.8) {
    const h = host();
    if (!h || h.getRecording()) return;
    try {
      await h.ensureAudio();
      const ctx = h.getAudioContext();
      await ctx.resume();
      const proj = h.getProject();
      const len = kind === "drums" ? Math.max(0.5, proj.bpm / 120) : Math.max(0.5, durationBeats + 0.15);
      const samples = C.synth(
        { length: len, notes: [{ pitch, beat: 0, duration: kind === "drums" ? 0.25 : durationBeats, velocity }] },
        kind,
        proj.bpm,
        ctx.sampleRate
      );
      if (!samples.length) return;
      const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
      buf.copyToChannel(samples, 0);
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buf;
      gain.gain.value = 0.85;
      source.connect(gain).connect(h.getListenBus());
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
      };
      source.start();
    } catch {}
  }

  async function togglePreviewClip() {
    const h = host();
    const target = selectedTarget();
    if (!h || !target || h.getRecording()) return;
    if (previewNodes.length) {
      stopPreview();
      return;
    }
    if (!target.clip.notes.length) {
      h.notify("Add notes before previewing this region.");
      return;
    }
    if (h.isRunning()) h.stopPlayback();
    try {
      await h.ensureAudio();
      const ctx = h.getAudioContext();
      await ctx.resume();
      const samples = C.synth(target.clip, target.track.kind, target.proj.bpm, ctx.sampleRate);
      if (!samples.length) return;
      const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
      buf.copyToChannel(samples, 0);
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buf;
      source.loop = true;
      gain.gain.value = C.audible(target.proj, target.track) ? target.track.gain * target.proj.master : target.track.gain;
      source.connect(gain).connect(h.getListenBus());
      const startTime = ctx.currentTime;
      source.start(startTime);
      previewNodes.push({ source, gain });
      previewClock = {
        startTime,
        loopSec: buf.duration,
        lengthBeats: target.clip.length,
        bpm: target.proj.bpm,
        clipId: target.clip.id,
      };
      previewBtn.setAttribute("aria-pressed", "true");
      previewBtn.textContent = "■ Stop";
      syncPreviewLoop();
    } catch (err) {
      stopPreview();
      h.notify(err?.message || "Could not preview MIDI region.");
    }
  }

  function drawMiniature(canvas, track, clip, cssWidth) {
    if (!canvas) return;
    const displayW = cssWidth || canvas.clientWidth || 40;
    const w = (canvas.width = Math.max(1, Math.min(4000, Math.ceil(displayW * devicePixelRatio))));
    const h = (canvas.height = 148);
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, w, h);
    if (!clip.notes.length) return;

    g.fillStyle = track.color || "#b7a3ff";
    if (track.kind === "drums") {
      const laneByPitch = new Map([[36, 3], [38, 2], [42, 1], [39, 0]]);
      const laneH = (h - 16) / 4;
      for (const n of clip.notes) {
        const lane = laneByPitch.get(n.pitch) ?? (n.pitch % 4);
        const x = (n.beat / clip.length) * w;
        const nw = Math.max(3, Math.min(w * 0.08, Math.max(3, (n.duration / clip.length) * w)));
        const y = 8 + lane * laneH + laneH * 0.2;
        g.fillRect(x, y, nw, Math.max(4, laneH * 0.6));
      }
      return;
    }

    let minP = 127;
    let maxP = 0;
    for (const n of clip.notes) {
      if (n.pitch < minP) minP = n.pitch;
      if (n.pitch > maxP) maxP = n.pitch;
    }
    const mid = (minP + maxP) / 2;
    const half = Math.max(6, (maxP - minP) / 2 + 1);
    const lo = Math.max(0, Math.floor(mid - half));
    const hi = Math.min(127, Math.ceil(mid + half));
    const span = Math.max(12, hi - lo + 1);
    const nh = Math.max(4, Math.min(14, ((h - 16) / span) * 1.1));
    for (const n of clip.notes) {
      const x = (n.beat / clip.length) * w;
      const nw = Math.max(3, (n.duration / clip.length) * w - 1);
      const y = h - 8 - ((n.pitch - lo) / span) * (h - 16) - nh * 0.5;
      g.fillRect(x, Math.max(4, Math.min(h - nh - 4, y)), nw, nh);
    }
  }

  function syncNoteControls(target) {
    if (!target || target.track.kind !== "piano") {
      noteControls.hidden = true;
      hintEl.hidden = false;
      return;
    }
    const n = target.clip.notes.find(x => x.id === selectedNoteId);
    if (!n) {
      selectedNoteId = "";
      noteControls.hidden = true;
      hintEl.hidden = false;
      return;
    }
    hintEl.hidden = true;
    noteControls.hidden = false;
    notePitchSel.value = String(n.pitch);
    noteBeatInput.value = String(+(n.beat + 1).toFixed(4));
    noteBeatInput.max = String(+(target.clip.length + 0.99).toFixed(2));
    noteDurInput.value = String(+n.duration.toFixed(4));
    noteDurInput.max = String(+(target.clip.length - n.beat).toFixed(4));
    noteVelInput.value = String(Math.max(1, Math.round(n.velocity * 100)));
  }

  function drawPianoRuler(target, rangeOverride) {
    if (!pianoRuler || !pianoRulerCanvas || pane.hidden || !target || target.track.kind !== "piano") return;
    const { clip } = target;
    const h = host();
    const beatW = BEAT_W * pianoZoom;
    const cssW = Math.ceil(KEY_W + Math.max(4, clip.length) * beatW);
    const dpr = window.devicePixelRatio || 1;
    pianoRuler.style.width = `${cssW}px`;
    pianoRulerCanvas.style.width = `${cssW}px`;
    pianoRulerCanvas.style.height = `${TOP_BAR_H}px`;
    const bw = Math.ceil(cssW * dpr);
    const bh = Math.ceil(TOP_BAR_H * dpr);
    if (pianoRulerCanvas.width !== bw || pianoRulerCanvas.height !== bh) {
      pianoRulerCanvas.width = bw;
      pianoRulerCanvas.height = bh;
    }

    const g = pianoRulerCanvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, TOP_BAR_H);

    // Ruler backdrop & left keyboard header cell
    g.fillStyle = "#171820";
    g.fillRect(0, 0, cssW, TOP_BAR_H);
    g.strokeStyle = "#2f3244";
    g.beginPath();
    g.moveTo(KEY_W, 0);
    g.lineTo(KEY_W, TOP_BAR_H);
    g.stroke();
    g.fillStyle = "#7f84a3";
    g.font = "600 9.5px ui-monospace,SFMono-Regular,Menlo,monospace";
    g.fillText("BAR", 8, 13);

    // Active DAW loop highlight across this MIDI clip
    const loopState = h?.getLoop?.();
    const activeLoop = rangeOverride !== undefined ? rangeOverride : loopState?.loop;
    const isCycle = Boolean(loopState?.cycle);
    if (activeLoop && h) {
      const a = C.clamp(h.beats(activeLoop.start) - clip.start, 0, clip.length);
      const b = C.clamp(h.beats(activeLoop.end) - clip.start, 0, clip.length);
      if (b > a) {
        const lx = KEY_W + a * beatW;
        const lw = (b - a) * beatW;
        g.fillStyle = isCycle ? "rgba(183,163,255,0.22)" : "rgba(183,163,255,0.09)";
        g.fillRect(lx, 0, lw, TOP_BAR_H);
        g.fillStyle = isCycle ? "#b7a3ff" : "rgba(183,163,255,0.42)";
        g.fillRect(lx, TOP_BAR_H - 2, lw, 2);
      }
    }

    // Periodic bar, beat, and sub-beat ticks + song timestamps
    const step = gridStep;
    const totalBeats = Math.ceil(clip.length * 4) / 4;
    for (let b = 0; b <= totalBeats + 1e-6; b += step) {
      const bx = KEY_W + b * beatW;
      const isBar = Math.abs(b % 4) < 1e-6;
      const isBeat = Math.abs(b % 1) < 1e-6;
      g.strokeStyle = isBar ? "#5e6382" : isBeat ? "#4d516b" : "#34374a";
      g.beginPath();
      g.moveTo(bx, isBar ? 0 : isBeat ? 12 : 15);
      g.lineTo(bx, TOP_BAR_H);
      g.stroke();

      if (isBar && b < clip.length) {
        const barLabel = `Bar ${Math.round(b / 4) + 1}`;
        g.fillStyle = "#d3d5ea";
        g.font = "600 10.5px ui-monospace,SFMono-Regular,Menlo,monospace";
        g.fillText(barLabel, bx + 5, 13);
        if (h) {
          const barW = g.measureText(barLabel).width;
          const timeText = formatSongTime(h.seconds(clip.start + b));
          g.font = "9.5px ui-monospace,SFMono-Regular,Menlo,monospace";
          const timeW = g.measureText(timeText).width;
          const nextMajor = beatW >= 48 ? beatW : beatW * 4;
          if (barW + timeW + 14 < nextMajor) {
            g.fillStyle = "#7f84a3";
            g.fillText(timeText, bx + 10 + barW, 13);
          }
        }
      } else if (isBeat && beatW >= 48 && b < clip.length) {
        g.fillStyle = "#7c809c";
        g.font = "10px ui-monospace,SFMono-Regular,Menlo,monospace";
        g.fillText(`${Math.floor(b / 4) + 1}.${(Math.round(b) % 4) + 1}`, bx + 4, 13);
      }
    }

    g.strokeStyle = "#34374a";
    g.beginPath();
    g.moveTo(0, TOP_BAR_H - 0.5);
    g.lineTo(cssW, TOP_BAR_H - 0.5);
    g.stroke();
  }

  function drawPianoRoll(target) {
    const { track, clip } = target;
    const beatW = BEAT_W * pianoZoom;
    const cssW = Math.ceil(KEY_W + Math.max(4, clip.length) * beatW);
    const cssH = TOP_BAR_H + 128 * ROW_H;
    const dpr = window.devicePixelRatio || 1;
    pianoCanvas.style.width = `${cssW}px`;
    pianoCanvas.style.height = `${cssH}px`;
    if (pianoOverlay) {
      pianoOverlay.style.width = `${cssW}px`;
      pianoOverlay.style.height = `${cssH}px`;
    }
    const bw = Math.ceil(cssW * dpr);
    const bh = Math.ceil(cssH * dpr);
    if (pianoCanvas.width !== bw || pianoCanvas.height !== bh) {
      pianoCanvas.width = bw;
      pianoCanvas.height = bh;
    }

    const g = pianoCanvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);

    // Pitch rows & left piano keyboard strip
    for (let r = 0; r < 128; r++) {
      const pitch = 127 - r;
      const y = TOP_BAR_H + r * ROW_H;
      const black = [1, 3, 6, 8, 10].includes(pitch % 12);
      g.fillStyle = black ? "#15161e" : "#1c1e28";
      g.fillRect(KEY_W, y, cssW - KEY_W, ROW_H);
      g.strokeStyle = pitch % 12 === 0 ? "#34374a" : "#242634";
      g.beginPath();
      g.moveTo(KEY_W, y + ROW_H);
      g.lineTo(cssW, y + ROW_H);
      g.stroke();

      g.fillStyle = black ? "#292b36" : "#e2e1ee";
      g.fillRect(0, y, KEY_W, ROW_H - 1);
      g.fillStyle = black ? "#aeb1c6" : "#20212b";
      g.font = pitch % 12 === 0 ? "700 10px ui-monospace,monospace" : "10px system-ui,sans-serif";
      if (pitch % 12 === 0 || pitch === 69) {
        g.fillText(C.noteName(pitch), 8, y + ROW_H - 5);
      }
    }

    // Top bar backdrop behind sticky #pianoRuler & vertical grid lines across roll
    g.fillStyle = "#171820";
    g.fillRect(0, 0, cssW, TOP_BAR_H);
    g.strokeStyle = "#2f3244";
    g.beginPath();
    g.moveTo(0, TOP_BAR_H);
    g.lineTo(cssW, TOP_BAR_H);
    g.stroke();

    const step = gridStep;
    const totalBeats = Math.ceil(clip.length * 4) / 4;
    for (let b = 0; b <= totalBeats + 1e-6; b += step) {
      const bx = KEY_W + b * beatW;
      const isBar = Math.abs(b % 4) < 1e-6;
      const isBeat = Math.abs(b % 1) < 1e-6;
      g.strokeStyle = isBar ? "#5e6384" : isBeat ? "#3b3f57" : "#242636";
      g.beginPath();
      g.moveTo(bx, TOP_BAR_H);
      g.lineTo(bx, cssH);
      g.stroke();
    }

    // Notes
    const baseColor = track.color || "#b7a3ff";
    for (const rawNote of clip.notes) {
      const n = dragState && dragState.noteId === rawNote.id
        ? { ...rawNote, pitch: dragState.curPitch, beat: dragState.curBeat, duration: dragState.curDur }
        : rawNote;
      if (n.pitch < 0 || n.pitch > 127) continue;
      const nx = KEY_W + Math.max(0, n.beat) * beatW + 1;
      const nw = Math.max(4, Math.min(clip.length - n.beat, n.duration) * beatW - 2);
      const ny = TOP_BAR_H + (127 - n.pitch) * ROW_H + 2;
      const nh = ROW_H - 4;
      const isSel = n.id === selectedNoteId;
      g.fillStyle = isSel ? "#ede9ff" : baseColor;
      g.fillRect(nx, ny, nw, nh);
      if (isSel) {
        g.strokeStyle = "#ffffff";
        g.lineWidth = 1.5;
        g.strokeRect(nx + 0.5, ny + 0.5, Math.max(2, nw - 1), nh - 1);
        g.lineWidth = 1;
      } else {
        g.fillStyle = "rgba(0,0,0,0.22)";
        g.fillRect(nx, ny + nh - 2, nw, 2);
      }
    }

    if (lastScrolledClipId !== clip.id) {
      lastScrolledClipId = clip.id;
      const medianPitch = clip.notes.length
        ? clip.notes.reduce((sum, x) => sum + x.pitch, 0) / clip.notes.length
        : 60;
      const targetY = TOP_BAR_H + (127 - Math.round(medianPitch)) * ROW_H - Math.max(60, pianoScroll.clientHeight * 0.45);
      pianoScroll.scrollLeft = 0;
      pianoScroll.scrollTop = C.clamp(targetY, 0, Math.max(0, cssH - pianoScroll.clientHeight));
    }

    drawPianoRuler(target);
    paintPlayhead();
  }

  function toggleDrumStep(drumMidi, beat) {
    const h = host();
    const target = selectedTarget();
    if (!h || !target || target.track.kind !== "drums" || h.isBusy() || h.getRecording()) return;
    const existing = target.clip.notes.filter(
      n => n.pitch === drumMidi && n.beat >= beat - 1e-6 && n.beat < beat + 0.25 - 1e-6
    );
    const adding = existing.length === 0;
    h.change(next => {
      const c = next.tracks.find(t => t.id === target.track.id).clips.find(x => x.id === target.clip.id);
      if (adding) {
        c.notes.push({
          id: C.uid(),
          pitch: drumMidi,
          beat,
          duration: Math.max(0.01, Math.min(0.25, c.length - beat)),
          velocity: 0.85,
        });
      } else {
        const drop = new Set(existing.map(x => x.id));
        c.notes = c.notes.filter(n => !drop.has(n.id));
      }
      next.selectedIds = [c.id];
    });
    if (adding) auditionNote("drums", drumMidi, 0.25, 0.85);
  }

  function renderDrumGrid(target) {
    const { track, clip } = target;
    const totalBars = Math.max(1, Math.ceil(clip.length / 4));
    barPage = C.clamp(barPage, 0, totalBars - 1);
    barLabelEl.textContent = `Bar ${barPage + 1} / ${totalBars}`;
    barPrevBtn.disabled = barPage <= 0;
    barNextBtn.disabled = barPage >= totalBars - 1;

    drumGrid.replaceChildren();
    drumGrid.style.setProperty("--c", track.color || "var(--accent)");

    const head = document.createElement("div");
    head.className = "drum-head";
    const hLabel = document.createElement("span");
    hLabel.textContent = `BAR ${barPage + 1}`;
    head.append(hLabel);
    drumHeadSteps = [];
    drumStepCols = Array.from({ length: 16 }, () => []);
    lastDrumStep = -1;
    lastDrumPlaying = false;
    for (let s = 0; s < 16; s++) {
      const cell = document.createElement("span");
      cell.textContent = s % 4 === 0 ? String(s / 4 + 1) : "·";
      cell.dataset.step = String(s);
      const stepBeat = barPage * 4 + s * 0.25;
      const inClip = stepBeat <= clip.length + 1e-6;
      cell.title = inClip ? `Seek to bar ${barPage + 1}, step ${s + 1}` : "Beyond region end";
      if (inClip) {
        cell.onclick = () => {
          const h = host();
          if (!h || h.isBusy() || h.getRecording()) return;
          stopPreview();
          h.seek(h.seconds(clip.start + Math.min(clip.length, stepBeat)));
        };
      }
      drumHeadSteps.push(cell);
      head.append(cell);
    }
    drumGrid.append(head);

    for (const drum of C.drums) {
      const row = document.createElement("div");
      row.className = "drum-row";
      const lbl = document.createElement("button");
      lbl.type = "button";
      lbl.className = "drum-label";
      lbl.textContent = drum.name;
      lbl.title = `Audition ${drum.name}`;
      lbl.onclick = () => auditionNote("drums", drum.midi, 0.25, 0.85);
      row.append(lbl);

      for (let s = 0; s < 16; s++) {
        const beat = barPage * 4 + s * 0.25;
        const on = clip.notes.some(
          n => n.pitch === drum.midi && n.beat >= beat - 1e-6 && n.beat < beat + 0.25 - 1e-6
        );
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "drum-step" + (s % 4 === 0 ? " beat-start" : "");
        btn.setAttribute("aria-pressed", String(on));
        btn.setAttribute("aria-label", `${drum.name}, bar ${barPage + 1}, step ${s + 1}`);
        btn.dataset.pitch = String(drum.midi);
        btn.dataset.beat = String(beat);
        btn.dataset.step = String(s);
        btn.disabled = beat >= clip.length - 1e-6;
        btn.onclick = () => toggleDrumStep(drum.midi, beat);
        drumStepCols[s].push(btn);
        row.append(btn);
      }
      drumGrid.append(row);
    }

    drumPlayheadEl = document.createElement("div");
    drumPlayheadEl.id = "drumPlayhead";
    drumPlayheadEl.className = "drum-playhead";
    drumPlayheadEl.hidden = true;
    drumGrid.append(drumPlayheadEl);
    paintPlayhead();
  }

  function clearDrumHighlights() {
    if (lastDrumStep >= 0) {
      drumHeadSteps[lastDrumStep]?.classList.remove("is-playing", "is-cursor");
      for (const btn of drumStepCols[lastDrumStep] || []) btn.classList.remove("is-playing");
      lastDrumStep = -1;
    }
    lastDrumPlaying = false;
  }

  function paintPlayhead() {
    if (pane.hidden) return;
    const target = selectedTarget();
    const h = host();
    if (!target || !h) {
      if (pianoPlayhead) pianoPlayhead.hidden = true;
      if (pianoPlayheadCap) pianoPlayheadCap.hidden = true;
      if (drumPlayheadEl) drumPlayheadEl.hidden = true;
      clearDrumHighlights();
      return;
    }

    const { track, clip } = target;
    let isPreview = false;
    let isActive = false;
    let relBeat = 0;

    if (previewClock && previewClock.clipId === clip.id && h.getAudioContext()) {
      const elapsed = Math.max(0, h.getAudioContext().currentTime - previewClock.startTime) % previewClock.loopSec;
      relBeat = (elapsed / previewClock.loopSec) * previewClock.lengthBeats;
      isPreview = true;
      isActive = true;
    } else {
      relBeat = h.beats(h.getPosition()) - clip.start;
      isPreview = false;
      isActive = Boolean(h.isRunning() || h.getRecording());
    }

    const visible = Number.isFinite(relBeat) && relBeat >= -1e-6 && relBeat <= clip.length + 1e-6;

    if (track.kind === "piano") {
      if (drumPlayheadEl) drumPlayheadEl.hidden = true;
      clearDrumHighlights();
      if (!visible || !pianoPlayhead || !pianoPlayheadCap) {
        if (pianoPlayhead) pianoPlayhead.hidden = true;
        if (pianoPlayheadCap) pianoPlayheadCap.hidden = true;
        return;
      }
      const clampedBeat = C.clamp(relBeat, 0, clip.length);
      const beatW = BEAT_W * pianoZoom;
      const cssW = Math.ceil(KEY_W + Math.max(4, clip.length) * beatW);
      const px = C.clamp(KEY_W + clampedBeat * beatW, KEY_W, cssW - 1);
      const mode = isPreview ? "preview" : (isActive ? "playing" : "paused");
      for (const el of [pianoPlayhead, pianoPlayheadCap]) {
        el.hidden = false;
        el.classList.toggle("preview", isPreview);
        el.style.transform = `translateX(${px}px)`;
      }
      pianoPlayhead.dataset.beat = clampedBeat.toFixed(4);
      pianoPlayhead.dataset.mode = mode;
      return;
    }

    if (pianoPlayhead) pianoPlayhead.hidden = true;
    if (pianoPlayheadCap) pianoPlayheadCap.hidden = true;

    const barStart = barPage * 4;
    const barEnd = Math.min(clip.length, barStart + 4);
    const inBar = visible && relBeat >= barStart - 1e-6 && relBeat <= barEnd + 1e-6;
    if (!inBar || !drumPlayheadEl) {
      if (drumPlayheadEl) drumPlayheadEl.hidden = true;
      clearDrumHighlights();
      return;
    }

    const stepFloat = C.clamp((relBeat - barStart) * 4, 0, 16);
    const sIdx = Math.min(15, Math.floor(stepFloat));
    const frac = stepFloat >= 16 ? 1 : (stepFloat - sIdx);
    const cell = drumHeadSteps[sIdx];
    if (!cell || !cell.offsetWidth) {
      drumPlayheadEl.hidden = true;
      clearDrumHighlights();
      return;
    }
    const px = cell.offsetLeft + frac * cell.offsetWidth;
    const mode = isPreview ? "preview" : (isActive ? "playing" : "paused");
    drumPlayheadEl.hidden = false;
    drumPlayheadEl.classList.toggle("preview", isPreview);
    drumPlayheadEl.style.transform = `translateX(${px}px)`;
    drumPlayheadEl.dataset.beat = C.clamp(relBeat, 0, clip.length).toFixed(4);
    drumPlayheadEl.dataset.step = String(sIdx);
    drumPlayheadEl.dataset.mode = mode;

    if (sIdx !== lastDrumStep || isActive !== lastDrumPlaying) {
      if (lastDrumStep >= 0) {
        drumHeadSteps[lastDrumStep]?.classList.remove("is-playing", "is-cursor");
        for (const btn of drumStepCols[lastDrumStep] || []) btn.classList.remove("is-playing");
      }
      if (isActive) {
        drumHeadSteps[sIdx]?.classList.add("is-playing");
        for (const btn of drumStepCols[sIdx] || []) btn.classList.add("is-playing");
      } else {
        drumHeadSteps[sIdx]?.classList.add("is-cursor");
      }
      lastDrumStep = sIdx;
      lastDrumPlaying = isActive;
    }
  }

  function syncPreviewLoop() {
    cancelAnimationFrame(playheadRaf);
    playheadRaf = 0;
    if (pane.hidden || !previewClock) return;
    paintPlayhead();
    const step = () => {
      if (pane.hidden || !previewClock) {
        playheadRaf = 0;
        if (!pane.hidden) paintPlayhead();
        return;
      }
      paintPlayhead();
      playheadRaf = requestAnimationFrame(step);
    };
    playheadRaf = requestAnimationFrame(step);
  }

  function sync() {
    const target = selectedTarget();
    if (!target) {
      stopPreview();
      if (!pane.hidden) close();
      return;
    }
    if (pane.hidden) return;
    if (lastClipId && lastClipId !== target.clip.id) {
      stopPreview();
      selectedNoteId = "";
      barPage = 0;
    } else if (previewClock && (previewClock.clipId !== target.clip.id ||
        Math.abs(previewClock.lengthBeats - target.clip.length) > 1e-5 ||
        previewClock.bpm !== target.proj.bpm)) {
      stopPreview();
    }
    lastClipId = target.clip.id;
    const isDrums = target.track.kind === "drums";
    titleEl.textContent = `${isDrums ? "🥁" : "🎹"} ${target.clip.name}`;
    barsInput.value = String(+(target.clip.length / 4).toFixed(4));
    gridWrap.hidden = isDrums;
    zoomWrap.hidden = isDrums;
    pagerEl.hidden = !isDrums;
    exportBtn.hidden = isDrums;
    pianoWrap.hidden = isDrums;
    drumWrap.hidden = !isDrums;

    if (isDrums) {
      renderDrumGrid(target);
    } else {
      syncNoteControls(target);
      drawPianoRoll(target);
    }
    if (previewClock) syncPreviewLoop();
    const editBtn = document.getElementById("editMidi");
    if (editBtn) editBtn.setAttribute("aria-expanded", "true");
  }

  function open() {
    const target = selectedTarget();
    if (!target) return false;
    pane.hidden = false;
    sync();
    host()?.layout();
    return true;
  }

  function close() {
    stopPreview();
    cancelAnimationFrame(playheadRaf);
    playheadRaf = 0;
    dragState = null;
    rulerDrag = null;
    pane.hidden = true;
    const editBtn = document.getElementById("editMidi");
    if (editBtn) editBtn.setAttribute("aria-expanded", "false");
    host()?.layout();
  }

  function toggle() {
    if (pane.hidden) open();
    else close();
  }

  function deleteSelectedNote() {
    const h = host();
    const target = selectedTarget();
    if (!h || !target || target.track.kind !== "piano" || !selectedNoteId || h.isBusy() || h.getRecording()) {
      return false;
    }
    const removeId = selectedNoteId;
    selectedNoteId = "";
    h.change(next => {
      const c = next.tracks.find(t => t.id === target.track.id).clips.find(x => x.id === target.clip.id);
      c.notes = c.notes.filter(n => n.id !== removeId);
      next.selectedIds = [c.id];
    });
    return true;
  }

  function handleEscape() {
    if (pane.hidden) return false;
    if (dragState) {
      dragState = null;
      sync();
      return true;
    }
    if (selectedNoteId) {
      selectedNoteId = "";
      sync();
      return true;
    }
    close();
    return true;
  }

  function findNoteAt(clip, pitch, x, beatW) {
    const hits = clip.notes.filter(n => {
      if (n.pitch !== pitch) return false;
      const left = KEY_W + n.beat * beatW;
      const right = KEY_W + (n.beat + n.duration) * beatW;
      return x >= left - 2 && x <= right + 3;
    });
    if (!hits.length) return null;
    return hits.find(n => n.id === selectedNoteId) || hits[hits.length - 1];
  }

  function canvasCoords(e) {
    const rect = pianoCanvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function seekFromRulerEvent(e, target) {
    const h = host();
    if (!h || !target || !pianoRuler) return;
    const x = e.clientX - pianoRuler.getBoundingClientRect().left;
    const beatW = BEAT_W * pianoZoom;
    const beat = C.clamp((x - KEY_W) / beatW, 0, target.clip.length);
    h.seek(h.seconds(target.clip.start + beat));
  }

  if (pianoRuler) {
    pianoRuler.onpointerdown = e => {
      const h = host();
      const target = selectedTarget();
      if (e.button !== 0 || !h || !target || target.track.kind !== "piano" || h.isBusy() || h.getRecording()) return;
      const x = e.clientX - pianoRuler.getBoundingClientRect().left;
      if (x < KEY_W) return;
      e.preventDefault();
      stopPreview();
      const wasRunning = h.isRunning();
      seekFromRulerEvent(e, target);
      if (!wasRunning) {
        rulerDrag = { pointerId: e.pointerId };
        try { pianoRuler.setPointerCapture(e.pointerId); } catch {}
      }
    };
    pianoRuler.onpointermove = e => {
      if (!rulerDrag || e.pointerId !== rulerDrag.pointerId) return;
      const target = selectedTarget();
      if (!target || target.track.kind !== "piano") return;
      seekFromRulerEvent(e, target);
    };
    const endRulerDrag = e => {
      if (!rulerDrag || e.pointerId !== rulerDrag.pointerId) return;
      try { pianoRuler.releasePointerCapture(e.pointerId); } catch {}
      rulerDrag = null;
    };
    pianoRuler.onpointerup = endRulerDrag;
    pianoRuler.onpointercancel = endRulerDrag;
  }

  pianoCanvas.onpointerdown = e => {
    const h = host();
    const target = selectedTarget();
    if (e.button !== 0 || !h || !target || target.track.kind !== "piano" || h.isBusy() || h.getRecording()) return;
    pianoCanvas.focus({ preventScroll: true });
    const { x, y } = canvasCoords(e);
    if (y < TOP_BAR_H) return;
    const pitch = C.clamp(127 - Math.floor((y - TOP_BAR_H) / ROW_H), 0, 127);
    if (x < KEY_W) {
      auditionNote("piano", pitch, 0.5, 0.8);
      return;
    }
    const { clip } = target;
    const beatW = BEAT_W * pianoZoom;
    const rawBeat = (x - KEY_W) / beatW;
    if (rawBeat < 0 || rawBeat >= clip.length) return;

    const hit = findNoteAt(clip, pitch, x, beatW);
    if (hit) {
      selectedNoteId = hit.id;
      syncNoteControls(target);
      drawPianoRoll(target);
      auditionNote("piano", hit.pitch, hit.duration, hit.velocity);
      const rightPx = KEY_W + (hit.beat + hit.duration) * beatW;
      const mode = rightPx - x <= 8 && hit.duration * beatW >= 12 ? "resize" : "move";
      dragState = {
        mode,
        noteId: hit.id,
        origPitch: hit.pitch,
        origBeat: hit.beat,
        origDur: hit.duration,
        curPitch: hit.pitch,
        curBeat: hit.beat,
        curDur: hit.duration,
        startBeat: rawBeat,
        downX: x,
        downY: y,
        moved: false,
        pointerId: e.pointerId,
      };
      try { pianoCanvas.setPointerCapture(e.pointerId); } catch {}
      return;
    }

    lastClick = { id: "", at: 0, x: 0, y: 0 };
    const snapped = Math.floor(rawBeat / gridStep + 1e-9) * gridStep;
    const beat = C.clamp(Math.round(snapped * 1000) / 1000, 0, Math.max(0, clip.length - 0.01));
    const dur = Math.max(0.01, Math.min(gridStep, Math.round((clip.length - beat) * 1000) / 1000));
    const note = { id: C.uid(), pitch, beat, duration: dur, velocity: 0.8 };
    selectedNoteId = note.id;
    h.change(next => {
      const c = next.tracks.find(t => t.id === target.track.id).clips.find(cx => cx.id === clip.id);
      c.notes.push(note);
      next.selectedIds = [c.id];
    });
    auditionNote("piano", pitch, dur, 0.8);
  };

  pianoCanvas.onpointermove = e => {
    const target = selectedTarget();
    const { x, y } = canvasCoords(e);
    if (!dragState) {
      if (target && target.track.kind === "piano" && y >= TOP_BAR_H && x >= KEY_W) {
        const beatW = BEAT_W * pianoZoom;
        const pitch = C.clamp(127 - Math.floor((y - TOP_BAR_H) / ROW_H), 0, 127);
        const hit = findNoteAt(target.clip, pitch, x, beatW);
        const rightPx = hit ? KEY_W + (hit.beat + hit.duration) * beatW : 0;
        pianoCanvas.style.cursor = hit
          ? (rightPx - x <= 8 && hit.duration * beatW >= 12 ? "ew-resize" : "grab")
          : "crosshair";
      } else {
        pianoCanvas.style.cursor = x < KEY_W ? "pointer" : "default";
      }
      return;
    }
    if (e.pointerId !== dragState.pointerId || !target) return;
    const beatW = BEAT_W * pianoZoom;
    const dxBeats = (x - KEY_W) / beatW - dragState.startBeat;
    const pitch = C.clamp(127 - Math.floor((y - TOP_BAR_H) / ROW_H), 0, 127);
    if (!dragState.moved && Math.abs(dxBeats * beatW) < 4 && pitch === dragState.origPitch) return;
    dragState.moved = true;
    const { clip } = target;
    if (dragState.mode === "move") {
      const snapped = Math.round((dragState.origBeat + dxBeats) / gridStep) * gridStep;
      dragState.curBeat = C.clamp(Math.round(snapped * 1000) / 1000, 0, Math.max(0, clip.length - dragState.origDur));
      if (pitch !== dragState.curPitch) {
        dragState.curPitch = pitch;
        auditionNote("piano", pitch, 0.35, 0.75);
      }
    } else {
      const minDur = Math.min(gridStep, 0.25);
      const snapped = Math.round((dragState.origDur + dxBeats) / gridStep) * gridStep;
      dragState.curDur = C.clamp(
        Math.round(snapped * 1000) / 1000,
        minDur,
        Math.max(minDur, Math.round((clip.length - dragState.origBeat) * 1000) / 1000)
      );
    }
    drawPianoRoll(target);
  };

  function finishDrag(e, commit = true) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    try { pianoCanvas.releasePointerCapture(e.pointerId); } catch {}
    const d = dragState;
    dragState = null;
    const h = host();
    const target = selectedTarget();
    if (commit && !d.moved) {
      const { x, y } = canvasCoords(e);
      const nowMs = performance.now();
      if (lastClick.id === d.noteId && nowMs - lastClick.at < 350 && Math.hypot(x - lastClick.x, y - lastClick.y) < 6) {
        lastClick = { id: "", at: 0, x: 0, y: 0 };
        selectedNoteId = d.noteId;
        deleteSelectedNote();
        return;
      }
      lastClick = { id: d.noteId, at: nowMs, x, y };
      return;
    }
    lastClick = { id: "", at: 0, x: 0, y: 0 };
    if (commit && d.moved && h && target &&
        (d.curPitch !== d.origPitch || d.curBeat !== d.origBeat || d.curDur !== d.origDur)) {
      h.change(next => {
        const c = next.tracks.find(t => t.id === target.track.id).clips.find(x => x.id === target.clip.id);
        const n = c.notes.find(x => x.id === d.noteId);
        if (!n) return;
        n.pitch = d.curPitch;
        n.beat = d.curBeat;
        n.duration = d.curDur;
        next.selectedIds = [c.id];
      });
    } else if (target) {
      drawPianoRoll(target);
    }
  }

  pianoCanvas.onpointerup = e => finishDrag(e, true);
  pianoCanvas.onpointercancel = e => finishDrag(e, false);

  function commitNoteField() {
    const h = host();
    const target = selectedTarget();
    if (!h || !target || target.track.kind !== "piano" || !selectedNoteId || h.isBusy() || h.getRecording()) return;
    const pitch = Number(notePitchSel.value);
    const beat = Math.max(0, Number(noteBeatInput.value) - 1);
    const dur = Math.max(0.01, Number(noteDurInput.value));
    const vel = C.clamp(Number(noteVelInput.value) / 100, 0.01, 1);
    if (!Number.isInteger(pitch) || !Number.isFinite(beat) || !Number.isFinite(dur) || !Number.isFinite(vel)) {
      syncNoteControls(target);
      return;
    }
    const maxBeat = Math.max(0, target.clip.length - 0.01);
    const safeBeat = C.clamp(Math.round(beat * 10000) / 10000, 0, maxBeat);
    const safeDur = C.clamp(Math.round(dur * 10000) / 10000, 0.01, Math.max(0.01, target.clip.length - safeBeat));
    h.change(next => {
      const c = next.tracks.find(t => t.id === target.track.id).clips.find(x => x.id === target.clip.id);
      const n = c.notes.find(x => x.id === selectedNoteId);
      if (!n) return;
      n.pitch = pitch;
      n.beat = safeBeat;
      n.duration = safeDur;
      n.velocity = Math.round(vel * 1000) / 1000;
      next.selectedIds = [c.id];
    });
  }

  notePitchSel.onchange = commitNoteField;
  noteBeatInput.onchange = commitNoteField;
  noteDurInput.onchange = commitNoteField;
  noteVelInput.onchange = commitNoteField;
  for (const inp of [barsInput, noteBeatInput, noteDurInput, noteVelInput]) {
    inp.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); inp.blur(); }
    });
  }
  noteDelBtn.onclick = deleteSelectedNote;

  barsInput.onchange = () => {
    const h = host();
    const target = selectedTarget();
    if (!h || !target || h.isBusy() || h.getRecording()) return;
    const bars = Number(barsInput.value);
    if (!Number.isFinite(bars) || bars < 0.25 || bars > 64) {
      barsInput.value = String(+(target.clip.length / 4).toFixed(4));
      return h.notify("Region length must be between 0.25 and 64 bars.");
    }
    const nextLen = Math.round(bars * 4 * 100) / 100;
    if (target.clip.notes.some(n => n.beat + n.duration > nextLen + 1e-5)) {
      barsInput.value = String(+(target.clip.length / 4).toFixed(4));
      return h.notify("Move or shorten notes past the new region end first.");
    }
    if (h.seconds(target.clip.start + nextLen) > 600) {
      barsInput.value = String(+(target.clip.length / 4).toFixed(4));
      return h.notify("Sessions are limited to 10 minutes.");
    }
    h.change(next => {
      const c = next.tracks.find(t => t.id === target.track.id).clips.find(x => x.id === target.clip.id);
      c.length = nextLen;
      next.selectedIds = [c.id];
    });
  };

  gridSel.onchange = () => {
    gridStep = Number(gridSel.value) || 0.25;
    const target = selectedTarget();
    if (target && target.track.kind === "piano" && !pane.hidden) drawPianoRoll(target);
  };

  function setZoom(nextZoom) {
    pianoZoom = C.clamp(nextZoom, 0.5, 2);
    zoomOutBtn.disabled = pianoZoom <= 0.5;
    zoomInBtn.disabled = pianoZoom >= 2;
    const target = selectedTarget();
    if (target && target.track.kind === "piano" && !pane.hidden) drawPianoRoll(target);
  }
  zoomOutBtn.onclick = () => setZoom(pianoZoom - 0.25);
  zoomInBtn.onclick = () => setZoom(pianoZoom + 0.25);

  barPrevBtn.onclick = () => {
    if (barPage > 0) {
      barPage--;
      const target = selectedTarget();
      if (target && target.track.kind === "drums") renderDrumGrid(target);
    }
  };
  barNextBtn.onclick = () => {
    const target = selectedTarget();
    if (!target || target.track.kind !== "drums") return;
    const totalBars = Math.max(1, Math.ceil(target.clip.length / 4));
    if (barPage < totalBars - 1) {
      barPage++;
      renderDrumGrid(target);
    }
  };

  previewBtn.onclick = togglePreviewClip;
  exportBtn.onclick = () => {
    const target = selectedTarget();
    if (target) host()?.exportClip(target.clip.id);
  };
  closeBtn.onclick = close;

  if (resizeHandle) {
    resizeHandle.onpointerdown = e => {
      if (e.button !== 0 || host()?.getRecording()) return;
      e.preventDefault();
      document.body.classList.add("resizing-midi");
      const startY = e.clientY;
      const startH = pane.offsetHeight || currentHeight;
      const move = ev => applyHeight(startH + (startY - ev.clientY), true);
      const finish = () => {
        document.body.classList.remove("resizing-midi");
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        host()?.layout();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      window.addEventListener("blur", finish);
    };
    resizeHandle.ondblclick = () => {
      if (host()?.getRecording()) return;
      applyHeight(DEFAULT_H, true);
      host()?.layout();
    };
  }

  window.workspaceMidi = {
    open,
    close,
    toggle,
    sync,
    paintPlayhead,
    paintRuler: range => {
      const target = selectedTarget();
      if (target && target.track.kind === "piano" && !pane.hidden) drawPianoRuler(target, range);
    },
    stopPreview,
    handleEscape,
    deleteSelectedNote,
    drawMiniature,
    auditionNote,
    getState: () => ({
      open: !pane.hidden,
      selectedNoteId,
      gridStep,
      pianoZoom,
      barPage,
    }),
    setSelectedNote: id => {
      selectedNoteId = id || "";
      sync();
    },
  };
})();
