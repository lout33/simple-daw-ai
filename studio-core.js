/* Readable arrangement model and deterministic sound generation.
 * Beats are quarter notes; audio trims are seconds. No source audio is modified. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.StudioCore = api;
})(globalThis, function () {
  "use strict";
  const uid = () => globalThis.crypto.randomUUID();
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const copy = value => JSON.parse(JSON.stringify(value));
  const drums = [
    { name: "Kick", midi: 36 }, { name: "Snare", midi: 38 },
    { name: "Closed hat", midi: 42 }, { name: "Clap", midi: 39 },
  ];
  function blank() {
    return { kind: "simple-daw", version: 1, name: "Untitled session", bpm: 120,
      master: 0.8, loop: null, tracks: [] };
  }
  function track(kind, index) {
    return { id: uid(), kind, name: `${kind === "piano" ? "Piano" : kind === "drums" ? "Drums" : "Audio"} ${index}`,
      gain: 0.75, mute: false, solo: false, clips: [] };
  }
  function region(kind, start = 0) {
    return { id: uid(), name: kind === "drums" ? "Beat" : "Piano idea",
      start, length: kind === "drums" ? 4 : 8, notes: [] };
  }
  function length(clip, kind, bpm) {
    return kind === "audio" ? (clip.trimEnd - clip.trimStart) * bpm / 60 : clip.length;
  }
  function endBeat(project) {
    return Math.max(0, ...project.tracks.flatMap(t =>
      t.clips.map(c => c.start + length(c, t.kind, project.bpm))));
  }
  function audible(project, t) {
    return !t.mute && (!project.tracks.some(x => x.solo) || t.solo);
  }
  function validate(raw) {
    const fail = msg => { throw new Error(`Invalid project: ${msg}`); };
    const number = (n, lo, hi) => typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi;
    const text = s => typeof s === "string" && s.length <= 200;
    if (!raw || raw.kind !== "simple-daw" || raw.version !== 1) fail("expected a Simple DAW v1 session");
    if (!text(raw.name) || !number(raw.bpm, 40, 240) || !number(raw.master, 0, 1)) fail("name, tempo, or master volume");
    if (raw.loop !== undefined && raw.loop !== null) {
      if (typeof raw.loop !== "object" || !number(raw.loop.start, 0, 4096) ||
          !number(raw.loop.end, raw.loop.start + .001, 4096)) fail("loop range");
    }
    if (!Array.isArray(raw.tracks) || raw.tracks.length > 32) fail("up to 32 tracks supported");
    const ids = new Set();
    function id(s) {
      if (!text(s) || !s || ids.has(s)) fail("missing or duplicate ID");
      ids.add(s);
    }
    for (const t of raw.tracks) {
      id(t.id);
      if (!["audio", "piano", "drums"].includes(t.kind) || !text(t.name) ||
          !number(t.gain, 0, 1.5) || typeof t.mute !== "boolean" || typeof t.solo !== "boolean" ||
          !Array.isArray(t.clips) || t.clips.length > 128) fail("track settings");
      for (const c of t.clips) {
        id(c.id);
        if (!text(c.name) || !number(c.start, 0, 4096)) fail("region position");
        if (t.kind === "audio") {
          if (!text(c.assetId) || !number(c.trimStart, 0, 600) ||
              !number(c.trimEnd, c.trimStart + 0.001, 600)) fail("audio trim");
        } else {
          if (!number(c.length, .25, 256) || !Array.isArray(c.notes) || c.notes.length > 4096) fail("note region");
          for (const n of c.notes) {
            id(n.id);
            if (!number(n.pitch, 0, 127) || !Number.isInteger(n.pitch) ||
                !number(n.beat, 0, c.length - .001) ||
                !number(n.duration, .01, c.length - n.beat + .00001) ||
                !number(n.velocity, .01, 1)) fail("note timing or pitch");
          }
        }
      }
    }
    if (endBeat(raw) * 60 / raw.bpm > 600) fail("MVP sessions are limited to 10 minutes");
    return copy(raw);
  }
  function duplicate(clip, kind, bpm) {
    const c = copy(clip);
    c.id = uid();
    c.start += length(clip, kind, bpm);
    if (c.notes) c.notes.forEach(n => { n.id = uid(); });
    return c;
  }
  function duplicateTrack(source) {
    const t = copy(source);
    t.id = uid(); t.name = (source.name + " (copy)").slice(0, 200);
    // Explicitly opt out of import grouping, including legacy filename matching.
    // Missing metadata means an older session; null means an independent copy.
    t.midiImport = null;
    for (const c of t.clips) {
      c.id = uid();
      if (c.notes) c.notes.forEach(n => { n.id = uid(); });
    }
    return t;
  }
  function midiSiblings(project, source) {
    if (source.midiImport?.id)
      return project.tracks.filter(t => t.midiImport?.id === source.midiImport.id).map(t => t.id);
    if (source.midiImport !== undefined) return [];
    // Older sessions have no import ID; recognize their original MIDI region names.
    const name = source.clips[0]?.name;
    if (!name || !/\.midi?$/i.test(name)) return [];
    return project.tracks.filter(t => t.midiImport === undefined && t.clips.length &&
      t.clips.every(c => c.name === name)).map(t => t.id);
  }
  function noteName(n) {
    return ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][n % 12] + (Math.floor(n / 12) - 1);
  }
  // Lightweight, deliberately synthesized piano and drum voices. Identical
  // samples feed live playback and export, including deterministic noise.
  function synth(clip, kind, bpm, sampleRate = 44100, range) {
    const seconds = clip.length * 60 / bpm;
    const total = Math.ceil(seconds * sampleRate);
    const first = range ? Math.max(0, Math.round(range.start * sampleRate)) : 0;
    const last = range ? Math.min(total, Math.round(range.end * sampleRate)) : total;
    const samples = new Float32Array(Math.max(0, last - first));
    for (const n of clip.notes) {
      const offset = Math.round(n.beat * 60 / bpm * sampleRate);
      const duration = n.duration * 60 / bpm;
      const voiceLength = kind === "drums" ? (n.pitch === 42 ? .12 : .5) : duration + .12;
      const count = Math.min(Math.ceil(voiceLength * sampleRate), total - offset);
      const begin = Math.max(0, first - offset), finish = Math.min(count, last - offset);
      if (finish <= begin) continue;
      let seed = (n.pitch * 997 + Math.round(n.beat * 1000) + 17) >>> 0;
      // Preserve the exact noise sequence when seeking into a drum's tail.
      if (kind === "drums") for (let i = 0; i < begin; i++) seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const frequency = 440 * 2 ** ((n.pitch - 69) / 12);
      for (let i = begin; i < finish; i++) {
        const s = i / sampleRate;
        let value;
        if (kind === "piano") {
          const attack = Math.min(1, s / .004);
          const release = s <= duration ? 1 : Math.max(0, 1 - (s - duration) / .12);
          value = (Math.sin(2 * Math.PI * frequency * s) * Math.exp(-s * 1.7) +
            .32 * Math.sin(2 * Math.PI * frequency * 2.002 * s) * Math.exp(-s * 4) +
            .12 * Math.sin(2 * Math.PI * frequency * 3.005 * s) * Math.exp(-s * 7)) * attack * release * .27;
        } else {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const noise = seed / 2147483648 - 1;
          if (n.pitch === 36) {
            const phase = 2 * Math.PI * (48 * s + 105 * .028 * (1 - Math.exp(-s / .028)));
            value = Math.sin(phase) * Math.exp(-s * 11) * .8;
          } else if (n.pitch === 42) {
            value = noise * Math.exp(-s * 48) * .25;
          } else if (n.pitch === 39) {
            const bursts = s < .035 ? .4 + .6 * Math.sin(s * 650) ** 2 : Math.exp(-(s - .035) * 22);
            value = noise * bursts * .4;
          } else {
            value = (noise * .65 + Math.sin(2 * Math.PI * 185 * s) * .35) * Math.exp(-s * 17) * .6;
          }
          value *= Math.min(1, s / .001) * Math.min(1, (count - i) / (sampleRate * .005));
        }
        samples[offset + i - first] += value * n.velocity;
      }
    }
    return samples;
  }
  function wav(channels, sampleRate) {
    const frames = channels[0].length;
    const buffer = new ArrayBuffer(44 + frames * channels.length * 2);
    const view = new DataView(buffer);
    const str = (offset, value) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    str(0, "RIFF"); view.setUint32(4, buffer.byteLength - 8, true); str(8, "WAVE");
    str(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, channels.length, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels.length * 2, true);
    view.setUint16(32, channels.length * 2, true); view.setUint16(34, 16, true);
    str(36, "data"); view.setUint32(40, buffer.byteLength - 44, true);
    let p = 44;
    for (let i = 0; i < frames; i++) for (const channel of channels) {
      const v = clamp(channel[i], -1, 1);
      view.setInt16(p, Math.round(v * (v < 0 ? 32768 : 32767)), true); p += 2;
    }
    return buffer;
  }
  // Type 0 SMF, one melody on channel 1. Absolute arrangement beats retain
  // leading silence; importing/rendering from song origin preserves alignment.
  function exportMidi(project, clipId) {
    if (typeof clipId !== "string" || !clipId) throw new Error("Select one piano region to export MIDI.");
    const checked = validate(project);
    const t = checked.tracks.find(t => t.clips.some(c => c.id === clipId));
    if (!t || t.kind !== "piano") throw new Error("Select one piano region to export MIDI.");
    const clip = t.clips.find(c => c.id === clipId);
    if (!clip.notes.length) throw new Error("This piano region is empty. Add notes before exporting MIDI.");
    const ppqn = 9600, events = [], ends = new Map();
    const notes = clip.notes.map(n => ({ ...n,
      on: Math.round((clip.start + n.beat) * ppqn),
      off: Math.round((clip.start + n.beat + n.duration) * ppqn),
    })).sort((a, b) => a.on - b.on || a.pitch - b.pitch || a.off - b.off || a.velocity - b.velocity);
    for (const n of notes) {
      // Same-pitch overlap has ambiguous note-off pairing in MIDI receivers.
      if ((ends.get(n.pitch) ?? -1) > n.on)
        throw new Error("Overlapping notes of the same pitch cannot be exported reliably. Shorten or move those notes first.");
      ends.set(n.pitch, n.off);
      events.push({ tick: n.on, order: 1, pitch: n.pitch, data: [0x90, n.pitch, Math.max(1, Math.round(n.velocity * 127))] });
      events.push({ tick: n.off, order: 0, pitch: n.pitch, data: [0x80, n.pitch, 0] });
    }
    events.sort((a, b) => a.tick - b.tick || a.order - b.order || a.pitch - b.pitch);
    const tempo = Math.round(60000000 / checked.bpm);
    const bytes = [0, 0xff, 0x51, 3, tempo >>> 16, (tempo >>> 8) & 255, tempo & 255,
      0, 0xff, 0x58, 4, 4, 2, 24, 8];
    const vlq = value => {
      const result = [value & 127];
      while ((value = Math.floor(value / 128))) result.unshift((value & 127) | 128);
      return result;
    };
    let tick = 0;
    for (const e of events) { bytes.push(...vlq(e.tick - tick), ...e.data); tick = e.tick; }
    bytes.push(...vlq(Math.max(tick, Math.round((clip.start + clip.length) * ppqn)) - tick), 0xff, 0x2f, 0);
    const out = new Uint8Array(22 + bytes.length), view = new DataView(out.buffer);
    out.set([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, ppqn >>> 8, ppqn & 255, 77, 84, 114, 107]);
    view.setUint32(18, bytes.length); out.set(bytes, 22);
    return out;
  }
  // SMF types 0/1, PPQN. Retain the tempo map for accurate import timing.
  function parseMidi(buffer) {
    const v = new DataView(buffer);
    let p = 0;
    const need = n => { if (p + n > v.byteLength) throw new Error("Truncated MIDI file"); };
    const u8 = () => { need(1); return v.getUint8(p++); };
    const u16 = () => (u8() << 8) | u8();
    const u32 = () => (u16() * 65536) + u16();
    const str = () => String.fromCharCode(u8(), u8(), u8(), u8());
    const vlq = () => {
      let x = 0;
      for (let i = 0; i < 4; i++) { const b = u8(); x = x * 128 + (b & 127); if (!(b & 128)) return x; }
      throw new Error("Invalid MIDI variable-length value");
    };
    if (str() !== "MThd") throw new Error("Not a standard MIDI file");
    const header = u32();
    if (header < 6) throw new Error("Invalid MIDI header");
    const format = u16(), count = u16(), division = u16();
    if (format > 1 || !division || division & 0x8000) throw new Error("Use type 0/1 MIDI with beat-based timing (PPQN)");
    if (count > 128) throw new Error("MIDI has too many tracks");
    need(header - 6); p += header - 6;
    const groups = new Map(), tempos = [], warnings = new Set();
    for (let t = 0; t < count; t++) {
      if (str() !== "MTrk") throw new Error("Missing MIDI track");
      const size = u32(); need(size); const end = p + size;
      let tick = 0, running = 0;
      const active = new Map();
      const close = (key, at) => {
        const queue = active.get(key);
        if (!queue?.length) return;
        const n = queue.shift();
        const duration = (at - n.tick) / division;
        if (duration <= 0) return;
        const isDrum = n.channel === 9;
        const groupKey = `${t}:${n.channel}`;
        if (!groups.has(groupKey)) groups.set(groupKey, { kind: isDrum ? "drums" : "piano", notes: [] });
        let pitch = n.pitch;
        if (isDrum) {
          if ([35, 36].includes(pitch)) pitch = 36;
          else if ([38, 40].includes(pitch)) pitch = 38;
          else if ([42, 44, 46].includes(pitch)) pitch = 42;
          else if (pitch !== 39) { warnings.add("Unsupported percussion notes were skipped."); return; }
        }
        groups.get(groupKey).notes.push({ id: uid(), pitch, beat: n.tick / division, duration, velocity: n.velocity / 127 });
      };
      while (p < end) {
        tick += vlq();
        let status = u8();
        if (status < 128) {
          if (!running) throw new Error("Invalid MIDI running status");
          p--; status = running;
        } else if (status < 240) running = status;
        if (status === 255) {
          const type = u8(), len = vlq(); need(len);
          if (type === 81 && len === 3) {
            const micros = v.getUint8(p) * 65536 + v.getUint8(p + 1) * 256 + v.getUint8(p + 2);
            if (micros) tempos.push({ tick, bpm: 60000000 / micros });
          }
          if (type === 88 && len >= 2 && (v.getUint8(p) !== 4 || v.getUint8(p + 1) !== 2))
            warnings.add("The studio displays a 4/4 grid.");
          p += len;
        } else if (status === 240 || status === 247) {
          const len = vlq(); need(len); p += len; running = 0;
        } else {
          if (status >= 240) throw new Error("Unsupported MIDI system event");
          const cmd = status >> 4, channel = status & 15, a = u8();
          const b = [12, 13].includes(cmd) ? 0 : u8();
          if (a > 127 || b > 127) throw new Error("Invalid MIDI event data");
          const key = `${channel}:${a}`;
          if (cmd === 9 && b) {
            if (!active.has(key)) active.set(key, []);
            active.get(key).push({ pitch: a, tick, velocity: b, channel });
          } else if (cmd === 8 || cmd === 9) close(key, tick);
        }
        if (p > end) throw new Error("MIDI event crosses track boundary");
      }
      for (const [key, queue] of active) while (queue.length) close(key, tick);
    }
    tempos.sort((a, b) => a.tick - b.tick);
    const tempoMap = [{ beat: 0, bpm: 120 }];
    for (const tempo of tempos) {
      const entry = { beat: tempo.tick / division, bpm: tempo.bpm };
      if (tempoMap[tempoMap.length - 1].beat === entry.beat) tempoMap.pop();
      tempoMap.push(entry);
    }
    if (tempoMap.length > 1) warnings.add("MIDI tempo changes preserved in note timing.");
    const result = [...groups.values()].filter(g => g.notes.length);
    if (!result.length) throw new Error("No supported notes found in this MIDI file");
    return { groups: result, bpm: tempoMap[0].bpm, tempoMap, warnings: [...warnings] };
  }
  // Convert source beats through every tempo segment to seconds, then to the
  // session grid. Importing into an existing song must not change its speed.
  function midiBeatToSeconds(beat, tempoMap) {
    let seconds = 0, previous = 0, bpm = 120;
    for (const entry of tempoMap) {
      if (entry.beat > beat) break;
      seconds += (entry.beat - previous) * 60 / bpm;
      previous = entry.beat; bpm = entry.bpm;
    }
    return seconds + (beat - previous) * 60 / bpm;
  }
  // Build the complete import before committing it to the browser's undo history.
  function appendMidi(project, parsed, filename, start = 0) {
    const next = copy(project);
    if (!next.tracks.length) next.bpm = clamp(Math.round(parsed.bpm), 40, 240);
    if (next.tracks.length + parsed.groups.length > 32)
      throw new Error("The studio supports up to 32 tracks. Import fewer MIDI parts.");
    const importId = uid();
    const tempoMap = parsed.tempoMap || [{ beat: 0, bpm: parsed.bpm }];
    for (const source of parsed.groups) {
      const group = { ...source, notes: source.notes.map(n => {
        const beat = midiBeatToSeconds(n.beat, tempoMap) * next.bpm / 60;
        const end = midiBeatToSeconds(n.beat + n.duration, tempoMap) * next.bpm / 60;
        return { ...n, beat, duration: Math.max(.01, end - beat), velocity: Math.max(.01, n.velocity) };
      }) };
      const t = track(group.kind, next.tracks.length + 1);
      t.midiImport = { id: importId, name: filename.slice(0, 200) };
      t.name = filename.replace(/\.[^.]+$/, "").slice(0, 100) +
        ` · ${group.kind} ${next.tracks.length + 1}`;
      const end = group.notes.reduce((end, n) => Math.max(end, n.beat + n.duration), 0);
      if ((start + end) * 60 / next.bpm > 600)
        throw new Error("MVP sessions are limited to 10 minutes.");
      // Group onsets into 16-bar regions, allowing sustained notes to extend
      // beyond a group boundary rather than retriggering or creating tiny tails.
      for (let offset = 0; offset < end; offset += 64) {
        const notes = group.notes.filter(n => n.beat >= offset && n.beat < offset + 64)
          .map(n => ({ ...n, id: uid(), beat: n.beat - offset }));
        if (!notes.length) continue;
        const r = region(group.kind, offset + start);
        const regionEnd = notes.reduce((end, n) => Math.max(end, n.beat + n.duration), .25);
        r.length = Math.max(.25, Math.ceil(regionEnd * 4) / 4);
        r.notes = notes; r.name = filename.slice(0, 120); t.clips.push(r);
      }
      next.tracks.push(t);
    }
    return validate(next);
  }
  // Transcription times are relative to the trimmed audio, not the playhead.
  // Keep the source and session tempo unchanged; never quantize a performance.
  function appendMelody(project, sourceId, events) {
    const next = validate(project);
    const source = next.tracks.flatMap(t => t.kind === "audio" ? t.clips : []).find(c => c.id === sourceId);
    if (!source) throw new Error("Select an audio region first.");
    if (next.tracks.length >= 32) throw new Error("The studio supports up to 32 tracks.");
    const seconds = source.trimEnd - source.trimStart, scale = next.bpm / 60;
    if (seconds < .1 || seconds > 60) throw new Error("Extract between 0.1 and 60 seconds at a time.");
    if (!Array.isArray(events) || events.length > 10000) throw new Error("Invalid or oversized melody result.");
    const notes = events.map(event => {
      const { startTimeSeconds: start, durationSeconds: duration, pitchMidi: pitch, amplitude } = event;
      if (![start, duration, pitch, amplitude].every(Number.isFinite) ||
          !Number.isInteger(pitch) || pitch < 0 || pitch > 127 || duration <= 0)
        throw new Error("Invalid note in melody result.");
      const begin = Math.max(0, start), end = Math.min(seconds, start + duration);
      return { beat: begin * scale, duration: (end - begin) * scale, pitch, velocity: clamp(amplitude, .01, 1) };
    }).filter(n => n.duration >= .01 && n.beat < seconds * scale)
      .sort((a, b) => a.beat - b.beat || a.pitch - b.pitch);
    if (!notes.length) throw new Error("No pitched notes found. Try a clearer solo vocal or instrument; the original audio is unchanged.");
    const t = track("piano", next.tracks.length + 1);
    t.name = `${source.name} · melody`.slice(0, 200);
    t.melodyExtraction = { sourceClipId: source.id, assetId: source.assetId,
      trimStart: source.trimStart, trimEnd: source.trimEnd, sourceStart: source.start,
      model: "@spotify/basic-pitch@1.0.1", onsetThreshold: .25, frameThreshold: .25, minNoteFrames: 5 };
    const total = seconds * scale;
    for (let offset = 0; offset < total; offset += 64) {
      const size = Math.min(64, total - offset);
      // Group onsets, keeping each held note intact across region boundaries.
      // Splitting a sustain would restart its attack during playback/export.
      const group = notes.filter(n => n.beat >= offset && n.beat < offset + size)
        .map(n => ({ ...n, id: uid(), beat: n.beat - offset }));
      if (!group.length) continue;
      const r = region("piano", source.start + offset);
      r.name = t.name;
      r.length = group.reduce((end, n) => Math.max(end, n.beat + n.duration), Math.max(.25, size));
      r.notes = group; t.clips.push(r);
    }
    if (!t.clips.length) throw new Error("No usable notes found. The original audio is unchanged.");
    next.tracks.push(t);
    return validate(next);
  }
  // Agent command engine. applyCommand(project, {op, args}) returns a new,
  // validated project or throws. Track refs: id string or 1-based index.
  // Clip refs: id string or 1-based index within the resolved track.
  const DRUM_NAMES = { kick: 36, snare: 38, hat: 42, clap: 39 };
  const COMMAND_OPS = ["setTempo", "setMaster", "rename", "setLoop", "addTrack",
    "addRegion", "addNote", "setPattern", "moveClip", "resizeClip", "trimClip",
    "setGain", "mute", "solo", "removeClip", "removeTrack", "duplicateClip"];
  function refTrack(p, ref) {
    const t = typeof ref === "number" ? p.tracks[ref - 1]
      : p.tracks.find(t => t.id === ref || t.name === ref);
    if (!t) throw new Error(`No such track: ${ref}`);
    return t;
  }
  function refClip(t, ref) {
    const c = typeof ref === "number" ? t.clips[ref - 1]
      : t.clips.find(c => c.id === ref || c.name === ref);
    if (!c) throw new Error(`No such region: ${ref}`);
    return c;
  }
  function num(v, name) {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${name} must be a number`);
    return v;
  }
  function applyCommand(project, cmd) {
    if (!cmd || typeof cmd.op !== "string" || !COMMAND_OPS.includes(cmd.op) ||
        !cmd.args || typeof cmd.args !== "object")
      throw new Error(`Unknown command. Use one of: ${COMMAND_OPS.join(", ")}`);
    const p = validate(project), a = cmd.args;
    const trackOf = () => refTrack(p, a.track);
    const clipOf = () => { const t = trackOf(); return { t, c: refClip(t, a.clip) }; };
    switch (cmd.op) {
      case "setTempo": p.bpm = num(a.bpm, "bpm"); break;
      case "setMaster": p.master = num(a.gain, "gain"); break;
      case "rename":
        if (typeof a.name !== "string" || !a.name.trim()) throw new Error("name must be text");
        if (a.track !== undefined) trackOf().name = a.name.trim();
        else p.name = a.name.trim().slice(0, 200);
        break;
      case "setLoop":
        p.loop = a == null || a.start == null ? null : { start: num(a.start, "start"), end: num(a.end, "end") };
        break;
      case "addTrack": {
        if (!["piano", "drums"].includes(a.kind)) throw new Error("kind must be piano or drums; import audio in the browser");
        const t = track(a.kind, p.tracks.length + 1);
        if (typeof a.name === "string" && a.name.trim()) t.name = a.name.trim().slice(0, 200);
        if (a.region !== false) t.clips.push(region(a.kind, Math.max(0, num(a.start ?? 0, "start"))));
        p.tracks.push(t);
        break;
      }
      case "addRegion": {
        const t = trackOf();
        if (t.kind === "audio") throw new Error("Audio regions come from imported files");
        const r = region(t.kind, Math.max(0, num(a.start ?? 0, "start")));
        if (a.length !== undefined) r.length = num(a.length, "length");
        if (typeof a.name === "string" && a.name.trim()) r.name = a.name.trim().slice(0, 200);
        t.clips.push(r);
        break;
      }
      case "addNote": {
        const { t, c } = clipOf();
        if (t.kind === "audio") throw new Error("Audio regions have no notes");
        c.notes.push({ id: uid(), pitch: num(a.pitch, "pitch"), beat: num(a.beat, "beat"),
          duration: num(a.duration ?? .5, "duration"), velocity: num(a.velocity ?? .8, "velocity") });
        break;
      }
      case "setPattern": {
        const { t, c } = clipOf();
        if (t.kind !== "drums") throw new Error("setPattern needs a drums region");
        if (!a.pattern || typeof a.pattern !== "object") throw new Error("pattern must be an object like {kick:[0,2], snare:[1,3]}");
        const notes = [];
        for (const [name, beats] of Object.entries(a.pattern)) {
          const pitch = DRUM_NAMES[name.toLowerCase()];
          if (!pitch) throw new Error(`Unknown drum "${name}". Use: ${Object.keys(DRUM_NAMES).join(", ")}`);
          if (!Array.isArray(beats)) throw new Error(`Beats for ${name} must be a list`);
          for (const beat of beats) notes.push({ id: uid(), pitch, beat: num(beat, "beat"),
            duration: .25, velocity: .8 });
        }
        c.notes = notes;
        break;
      }
      case "moveClip": clipOf().c.start = Math.max(0, num(a.start, "start")); break;
      case "resizeClip": {
        const { t, c } = clipOf();
        if (t.kind === "audio") throw new Error("Use trimClip for audio regions");
        c.length = num(a.length, "length");
        break;
      }
      case "trimClip": {
        const { t, c } = clipOf();
        if (t.kind !== "audio") throw new Error("trimClip only applies to audio regions");
        if (a.trimStart !== undefined) c.trimStart = num(a.trimStart, "trimStart");
        if (a.trimEnd !== undefined) c.trimEnd = num(a.trimEnd, "trimEnd");
        break;
      }
      case "setGain": trackOf().gain = num(a.gain, "gain"); break;
      case "mute": { const t = trackOf(); t.mute = a.on !== false; break; }
      case "solo": { const t = trackOf(); t.solo = a.on !== false; break; }
      case "removeClip": { const { t, c } = clipOf(); t.clips = t.clips.filter(x => x.id !== c.id); break; }
      case "removeTrack": p.tracks = p.tracks.filter(t => t.id !== trackOf().id); break;
      case "duplicateClip": {
        const { t, c } = clipOf();
        t.clips.push(duplicate(c, t.kind, p.bpm));
        break;
      }
    }
    return validate(p);
  }

  return { uid, clamp, copy, drums, blank, track, region, length, endBeat, audible,
    validate, duplicate, duplicateTrack, midiSiblings, noteName, synth, wav, exportMidi, parseMidi, midiBeatToSeconds, appendMidi, appendMelody, COMMAND_OPS, applyCommand };
});
