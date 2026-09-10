/* Capture only microphone PCM, gated by the same sample clock as playback. */
class StudioCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.startFrame = Infinity; this.endFrame = Infinity; this.done = false;
    this.chunk = new Float32Array(4096); this.used = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === "start") { this.startFrame = data.startFrame; this.endFrame = data.endFrame; }
      if (data.type === "stop") this.endFrame = currentFrame;
    };
  }
  flush() {
    if (!this.used) return;
    const data = this.chunk.slice(0, this.used);
    this.port.postMessage({ type: "chunk", samples: data }, [data.buffer]); this.used = 0;
  }
  process(inputs) {
    if (this.done) return false;
    const channels = inputs[0], frames = channels[0]?.length || 128;
    for (let i = 0; i < frames; i++) {
      const at = currentFrame + i;
      if (at >= this.endFrame) {
        this.flush(); this.port.postMessage({ type: "done" }); this.done = true; return false;
      }
      if (at < this.startFrame) continue;
      let sample = 0;
      for (const channel of channels) sample += channel[i] || 0;
      this.chunk[this.used++] = channels.length ? sample / channels.length : 0;
      if (this.used === this.chunk.length) this.flush();
    }
    return true;
  }
}
registerProcessor("studio-capture", StudioCapture);
