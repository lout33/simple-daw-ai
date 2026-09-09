/* Shared vocal timing and waveform helpers. No realtime AudioContext on load. */
(function(root) {
  "use strict";
  const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  function fingerprint(tempo, notes) {
    const events = notes.map(n => [n.layer || "lead", Number(n.midi), Number(n.beat),
      Number(n.duration), Number(n.velocity ?? .7), n.lyric || ""])
      .sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return JSON.stringify([Number(tempo), events]);
  }

  function normalizeMix(value = {}) {
    return { gain_db:clamp(finite(value.gain_db, 0), -36, 6),
      muted:value.muted === true, solo:value.solo === true };
  }

  function normalizeClip(value) {
    if (!value || typeof value.path !== "string" ||
        !/^\/?midi_audio\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value.path)) return null;
    return {
      path:value.path.replace(/^\//, ""),
      name:typeof value.name === "string" ? value.name : value.path.split("/").pop(),
      start_seconds:clamp(finite(value.start_seconds, 0), -3600, 3600),
      ...normalizeMix(value),
      source_fingerprint:typeof value.source_fingerprint === "string" ? value.source_fingerprint : "",
      imported_at:typeof value.imported_at === "string" ? value.imported_at : "",
      previous_takes:Array.isArray(value.previous_takes)
        ? value.previous_takes.map(t => normalizeClip({...t, previous_takes:[]})).filter(Boolean) : []
    };
  }

  function gainValue(mix, other) {
    return mix.muted || (other.solo && !mix.solo) ? 0 : Math.pow(10, mix.gain_db / 20);
  }

  // Min/max across every channel preserves transients and opposite-polarity stereo.
  function buildPeaks(buffer, bucketSize = 256) {
    const count = Math.ceil(buffer.length / bucketSize);
    const min = new Float32Array(count), max = new Float32Array(count);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const samples = buffer.getChannelData(c);
      for (let i = 0; i < samples.length; i++) {
        const bucket = Math.floor(i / bucketSize);
        min[bucket] = Math.min(min[bucket], samples[i]);
        max[bucket] = Math.max(max[bucket], samples[i]);
      }
    }
    return {min, max, secondsPerBucket:bucketSize / buffer.sampleRate};
  }

  // All units here are seconds. MIDI is converted at the shared transport boundary.
  function segment(clipStart, duration, from, until, clock) {
    const begin = Math.max(from, clipStart);
    const end = Math.min(until, clipStart + duration);
    if (end <= begin) return null;
    return {when:clock + begin - from, offset:begin - clipStart, duration:end - begin};
  }

  function schedule(context, destination, buffer, clipStart, from, until, clock) {
    const part = segment(clipStart, buffer.duration, from, until, clock);
    if (!part) return null;
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(destination);
    node.onended = () => node.disconnect();
    node.start(part.when, part.offset, part.duration);
    return node;
  }

  async function decode(bytes) {
    const Offline = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!Offline) throw new Error("This browser cannot decode audio for the waveform.");
    return new Offline(1, 1, 44100).decodeAudioData(bytes.slice(0));
  }

  class Track {
    constructor(onChange = () => {}) {
      this.onChange = onChange;
      this.clip = null;
      this.buffer = null;
      this.peaks = null;
      this.node = null;
      this.loading = false;
      this.error = "";
      this.version = 0;
    }
    stop() {
      if (this.node) {
        try { this.node.stop(); } catch (_) {}
        this.node.disconnect();
        this.node = null;
      }
    }
    clear() {
      this.version++;
      this.stop();
      this.clip = this.buffer = this.peaks = null;
      this.loading = false;
      this.error = "";
    }
    async load(value) {
      this.clear();
      this.clip = normalizeClip(value);
      if (!this.clip) {
        if (value) this.error = "Invalid saved vocal path. Import the audio again.";
        this.onChange();
        return;
      }
      const version = this.version;
      this.loading = true;
      this.onChange();
      try {
        const response = await fetch("/" + this.clip.path);
        if (!response.ok) throw new Error(`Audio file: HTTP ${response.status}. Re-import to recover.`);
        const buffer = await decode(await response.arrayBuffer());
        if (version !== this.version) return;
        this.buffer = buffer;
        this.peaks = buildPeaks(buffer);
      } catch (error) {
        if (version === this.version) this.error = error.message;
      } finally {
        if (version === this.version) { this.loading = false; this.onChange(); }
      }
    }
    async importFile(file, sourceFingerprint) {
      if (!file || !/\.(wav|mp3|m4a|aif|aiff|ogg|flac)$/i.test(file.name))
        throw new Error("Choose a WAV, MP3, M4A, AIFF, OGG, or FLAC audio file.");
      if (!file.size || file.size > 80_000_000) throw new Error("Audio must be between 1 byte and 80 MB.");
      const version = ++this.version;
      this.loading = true;
      this.error = "";
      this.onChange();
      try {
        const bytes = await file.arrayBuffer();
        const buffer = await decode(bytes);
        if (version !== this.version) return false;
        const response = await fetch("/midi_audio?name=" + encodeURIComponent(file.name),
          {method:"POST", headers:{"Content-Type":"application/octet-stream"}, body:bytes});
        if (!response.ok) throw new Error(`Audio upload: HTTP ${response.status}. Is the updated server running?`);
        const result = await response.json();
        if (version !== this.version) return false;
        const previous = this.clip;
        const clip = normalizeClip({
          ...previous, path:result.path, name:result.name || file.name,
          source_fingerprint:sourceFingerprint, imported_at:new Date().toISOString(),
          previous_takes:previous
            ? [...previous.previous_takes, {...previous, previous_takes:[]}] : []
        });
        if (!clip) throw new Error("The server returned an invalid audio path.");
        this.stop();
        this.clip = clip;
        this.buffer = buffer;
        this.peaks = buildPeaks(buffer);
        return true;
      } catch (error) {
        if (version === this.version) this.error = error.message;
        return false;
      } finally {
        if (version === this.version) { this.loading = false; this.onChange(); }
      }
    }
    serialize() { return this.clip ? JSON.parse(JSON.stringify(this.clip)) : null; }
    play(context, destination, from, until, clock) {
      this.stop();
      if (this.buffer && this.clip)
        this.node = schedule(context, destination, this.buffer, this.clip.start_seconds, from, until, clock);
    }
    end() { return this.clip && this.buffer ? Math.max(0, this.clip.start_seconds + this.buffer.duration) : 0; }
  }

  function draw(canvas, track, view) {
    const {width, dpr, left, top, ppb, scroll, beatSeconds, cursor, loop} = view;
    const height = 152;
    const pixelWidth = Math.round(width * dpr), pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth; canvas.height = pixelHeight;
    }
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    const g = canvas.getContext("2d");
    g.setTransform(dpr,0,0,dpr,0,0);
    g.fillStyle = "#0f1319"; g.fillRect(0,0,width,height);
    const xAt = seconds => left + seconds / beatSeconds * ppb - scroll;
    if (loop) {
      g.fillStyle = "#78d6ae12";
      g.fillRect(xAt(loop.start * beatSeconds), 0, (loop.end - loop.start) * ppb, height);
    }
    const first = Math.max(0, Math.floor((scroll - left) / ppb));
    for (let b=first; left+b*ppb-scroll<width; b++) {
      const x = left+b*ppb-scroll;
      g.fillStyle = "#28313d"; g.fillRect(x,0,1,height);
      g.fillStyle = "#a1afbf"; g.font = "10px -apple-system,sans-serif";
      if (x >= left && b % Math.max(1,Math.ceil(78/ppb)) === 0)
        g.fillText(`${b} · ${(b*beatSeconds).toFixed(1)}s`,x+4,18);
    }
    if (track.buffer && track.clip) {
      const start = track.clip.start_seconds;
      const x0 = xAt(start), x1 = xAt(start+track.buffer.duration);
      g.fillStyle = "#192b40"; g.fillRect(x0,top,x1-x0,height-top-12);
      g.strokeStyle = "#82b7ff"; g.strokeRect(x0+.5,top+.5,x1-x0,height-top-12);
      const mid = top+(height-top-12)/2, scale = (height-top-24)/2, peaks = track.peaks;
      g.fillStyle = "#82b7ff";
      for (let x=Math.max(left,Math.floor(x0)); x<Math.min(width,x1); x++) {
        const t0=(x+scroll-left)/ppb*beatSeconds-start;
        const t1=t0+beatSeconds/ppb;
        const a=Math.max(0,Math.floor(t0/peaks.secondsPerBucket));
        const b=Math.min(peaks.min.length,Math.max(a+1,Math.ceil(t1/peaks.secondsPerBucket)));
        let lo=0, hi=0;
        for(let i=a;i<b;i++){lo=Math.min(lo,peaks.min[i]);hi=Math.max(hi,peaks.max[i]);}
        g.fillRect(x,mid-hi*scale,1,Math.max(1,(hi-lo)*scale));
      }
    } else {
      g.fillStyle = "#a1afbf"; g.font = "13px -apple-system,sans-serif";
      g.fillText(track.loading ? "Loading waveform…" : "Drop exported vocal audio here, or use Import audio.",left+14,88);
    }
    g.fillStyle = "#0b1016"; g.fillRect(0,0,left,height);
    g.fillStyle = "#a1afbf"; g.font = "10px -apple-system,sans-serif"; g.fillText("audio",8,18);
    const playhead = left+cursor*ppb-scroll;
    if(playhead>=left && playhead<=width){g.fillStyle="#ff5c5c";g.fillRect(playhead,0,2,height);}
  }

  const api = {fingerprint, normalizeMix, normalizeClip, gainValue, buildPeaks, segment, schedule, Track, draw};
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MidiVocal = api;
})(typeof window !== "undefined" ? window : globalThis);
