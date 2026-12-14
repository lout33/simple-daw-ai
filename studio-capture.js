(() => {
  "use strict";
  const workletURL = new URL("capture-worklet.js", document.currentScript.src);
  let moduleReady;
  window.StudioCapture = {
    async prepare(ctx, signal, deviceId = "") {
      if (!navigator.mediaDevices?.getUserMedia || !ctx.audioWorklet)
        throw new Error("Recording needs a modern browser on localhost with microphone access.");
      signal.throwIfAborted();
      const request = navigator.mediaDevices.getUserMedia({ audio: {
        ...(deviceId ? {deviceId: {exact: deviceId}} : {}),
        channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      } });
      // Permission prompts can stay open indefinitely. Cancel must release the
      // UI now, and close any stream that arrives after that cancellation.
      const stream = await new Promise((resolve, reject) => {
        const abort = () => reject(new DOMException("Recording cancelled.", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
        request.then(value => {
          signal.removeEventListener("abort", abort);
          if (signal.aborted) { value.getTracks().forEach(t => t.stop()); abort(); }
          else resolve(value);
        }, error => { signal.removeEventListener("abort", abort); reject(error); });
        if (signal.aborted) abort();
      });
      let input, node, silent, meter;
      const cleanup = () => {
        stream.getTracks().forEach(t => t.stop());
        input?.disconnect(); node?.disconnect(); silent?.disconnect(); meter?.disconnect();
      };
      try {
        signal.throwIfAborted();
        if (!moduleReady) moduleReady = ctx.audioWorklet.addModule(workletURL.href).catch(error => { moduleReady = null; throw error; });
        await moduleReady; signal.throwIfAborted();
        input = ctx.createMediaStreamSource(stream);
        meter = ctx.createAnalyser(); meter.fftSize = 2048;
        input.connect(meter);
        const levelSamples = new Float32Array(meter.fftSize);
        node = new AudioWorkletNode(ctx, "studio-capture");
        silent = ctx.createGain(); silent.gain.value = 0;
        input.connect(node); node.connect(silent); silent.connect(ctx.destination);
        return {
          level() {
            meter.getFloatTimeDomainData(levelSamples);
            let peak = 0;
            for (const sample of levelSamples) peak = Math.max(peak, Math.abs(sample));
            return peak;
          },
          start(time, duration, onChunk) {
            return new Promise((resolve, reject) => {
              const chunks = [];
              let settled = false;
              const finish = error => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout); signal.removeEventListener("abort", abort);
                node.port.onmessage = null;
                stream.getAudioTracks().forEach(track => { track.onended = null; });
                cleanup();
                if (error) { reject(error); return; }
                const result = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
                let offset = 0;
                for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
                resolve(result);
              };
              const abort = () => finish(new DOMException("Recording cancelled.", "AbortError"));
              const timeout = setTimeout(() => finish(new Error("The audio device stopped responding. Recording was not saved.")),
                (Math.max(0, time - ctx.currentTime) + duration + 10) * 1000);
              signal.addEventListener("abort", abort, { once: true });
              node.onprocessorerror = () => finish(new Error("The microphone recorder failed."));
              stream.getAudioTracks().forEach(track => { track.onended = () => finish(new Error("The microphone disconnected.")); });
              node.port.onmessage = ({ data }) => {
                if (data.type === "chunk") { chunks.push(data.samples); onChunk?.(data.samples); }
                if (data.type === "done") finish();
              };
              node.port.postMessage({ type: "start", startFrame: Math.round(time * ctx.sampleRate),
                endFrame: Math.round((time + duration) * ctx.sampleRate) });
              if (signal.aborted) abort();
            });
          },
          stop() { node.port.postMessage({ type: "stop" }); },
          dispose: cleanup,
        };
      } catch (error) { cleanup(); throw error; }
    },
  };
})();
