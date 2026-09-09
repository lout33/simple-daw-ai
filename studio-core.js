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
  function noteName(n) {
    return ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][n % 12] + (Math.floor(n / 12) - 1);
  }
  // Lightweight, deliberately synthesized piano and drum voices. Identical
  // samples feed live playback and export, including deterministic noise.
  function synth(clip, kind, bpm, sampleRate = 44100) {
    const seconds = clip.length * 60 / bpm;
    const samples = new Float32Array(Math.ceil(seconds * sampleRate));
    for (const n of clip.notes) {
      const offset = Math.round(n.beat * 60 / bpm * sampleRate);
      const duration = n.duration * 60 / bpm;
      const voiceLength = kind === "drums" ? (n.pitch === 42 ? .12 : .5) : duration + .12;
      const count = Math.min(Math.ceil(voiceLength * sampleRate), samples.length - offset);
      let seed = (n.pitch * 997 + Math.round(n.beat * 1000) + 17) >>> 0;
      const frequency = 440 * 2 ** ((n.pitch - 69) / 12);
      for (let i = 0; i < count; i++) {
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
        samples[offset + i] += value * n.velocity;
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
  // SMF types 0/1, PPQN. Tempo-map/time-signature changes are reported, not
  // silently mistaken for time-stretched audio. Notes retain musical beats.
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
    if (tempos.length > 1) warnings.add("Tempo changes are flattened to the session tempo.");
    const result = [...groups.values()].filter(g => g.notes.length);
    if (!result.length) throw new Error("No supported notes found in this MIDI file");
    return { groups: result, bpm: tempos[0]?.bpm || 120, warnings: [...warnings] };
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
    validate, duplicate, noteName, synth, wav, parseMidi, COMMAND_OPS, applyCommand };
});
