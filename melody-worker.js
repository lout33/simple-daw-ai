/* Bundled only for the optional melody worker. Never runs on the UI thread. */
import * as tf from "@tensorflow/tfjs";
import { setWasmPaths } from "@tensorflow/tfjs-backend-wasm";
import { BasicPitch, outputToNotesPoly, noteFramesToTime } from "@spotify/basic-pitch";

// tf.js 3.21 bug: tf.signal.frame() pads audio with fill([padLen], padValue)
// and no dtype. The webgl Fill kernel infers the dtype; the wasm one throws
// "Unknown dtype undefined". Patch the wasm kernel to infer it the same way.
function patchWasmFill() {
  const kernelFunc = ({ attrs: { shape, value, dtype }, backend }) => {
    const out = backend.makeOutput(shape, dtype || (typeof value === "number" ? "float32" : "int32"));
    backend.typedArrayFromHeap(out).fill(value);
    return out;
  };
  tf.registerKernel({ kernelName: "Fill", backendName: "wasm", kernelFunc });
}

// Basic Pitch 1.0.1 leaves intermediate tensors alive. End each frame's scope
// before processing the next, retaining the input and loaded model outside it.
class ScopedPitch extends BasicPitch {
  async evaluateSingleFrame(input, index) {
    if (this.frameScope) tf.engine().endScope();
    tf.engine().startScope(); this.frameScope = true;
    return super.evaluateSingleFrame(input, index);
  }
  async evaluateModel(...args) {
    tf.engine().startScope();
    try { return await super.evaluateModel(...args); }
    finally {
      if (this.frameScope) { tf.engine().endScope(); this.frameScope = false; }
      tf.engine().endScope();
    }
  }
}
let modelPromise, running = false;
// Keep note decoding aligned with Spotify's Basic Pitch web demo. These are
// post-processing thresholds, not model settings: changing them changes which
// activations become MIDI notes even when inference is identical.
const NOTE_DECODING = Object.freeze({
  onsetThreshold: .5,
  frameThreshold: .3,
  minNoteFrames: 11,
  inferOnsets: true,
  maxFreq: 3000,
  minFreq: 0,
});
async function load() {
  setWasmPaths("/vendor/melody/");
  patchWasmFill();
  // Prefer WASM: predictable CPU execution, including headless/software-GPU
  // browsers. WebGL is a fallback, not a requirement for recording or editing.
  let ready = false;
  try { ready = await tf.setBackend("wasm"); } catch { /* try graphics backend */ }
  if (!ready && typeof OffscreenCanvas !== "undefined") ready = await tf.setBackend("webgl");
  if (!ready) throw new Error("This browser cannot initialize local transcription.");
  await tf.ready();
  const model = await tf.loadGraphModel("/vendor/melody/model/model.json");
  return new ScopedPitch(Promise.resolve(model));
}
self.onmessage = async ({ data }) => {
  if (running) return;
  running = true;
  try {
    const samples = data.samples;
    if (!(samples instanceof Float32Array) || samples.length < 2205 || samples.length > 22050 * 60)
      throw new Error("Extract between 0.1 and 60 seconds of audio at a time.");
    self.postMessage({ type: "progress", text: "Loading local melody model…" });
    if (!modelPromise) modelPromise = load();
    const pitch = await modelPromise, frames = [], onsets = [];
    const started = performance.now();
    await pitch.evaluateModel(samples, (f, o) => { frames.push(...f); onsets.push(...o); },
      progress => self.postMessage({ type: "progress", text: `Extracting melody… ${Math.round(progress * 100)}% (${tf.getBackend()})` }));
    const notes = frames.length ? noteFramesToTime(outputToNotesPoly(
      frames,
      onsets,
      NOTE_DECODING.onsetThreshold,
      NOTE_DECODING.frameThreshold,
      NOTE_DECODING.minNoteFrames,
      NOTE_DECODING.inferOnsets,
      NOTE_DECODING.maxFreq,
      NOTE_DECODING.minFreq,
    )) : [];
    self.postMessage({ type: "result", notes, backend: tf.getBackend(),
      seconds: (performance.now() - started) / 1000 });
  } catch (error) {
    modelPromise = null;
    self.postMessage({ type: "error", message: error.message || "Local melody extraction failed." });
  } finally { running = false; }
};
