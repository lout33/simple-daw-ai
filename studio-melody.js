/* Lazy worker client. Audio never leaves this origin or touches a hosted API. */
(() => {
  "use strict";
  let worker, active = false, idleTimer;
  function release() { clearTimeout(idleTimer); worker?.terminate(); worker = null; }
  window.StudioMelody = {
    async extract(buffer, trimStart, trimEnd, { signal, progress = () => {} } = {}) {
      if (active) throw new Error("A melody extraction is already running.");
      const duration = trimEnd - trimStart;
      if (duration < .1 || duration > 60)
        throw new Error("Trim the selected region to between 0.1 and 60 seconds before extracting.");
      if (trimStart < 0 || trimEnd > buffer.duration + .00001)
        throw new Error("The trim is outside the original audio.");
      active = true; clearTimeout(idleTimer);
      try {
        signal?.throwIfAborted();
        progress("Preparing selected audio locally…");
        const offline = new OfflineAudioContext(1, Math.ceil(duration * 22050), 22050);
        const source = offline.createBufferSource(); source.buffer = buffer;
        source.connect(offline.destination); source.start(0, trimStart, duration);
        const rendered = await offline.startRendering();
        signal?.throwIfAborted();
        const samples = rendered.getChannelData(0);
        let peak = 0;
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        if (peak < .00001) throw new Error("The selected audio is silent. Record or select a pitched phrase first.");
        if (!worker) {
          const response = await fetch("/vendor/melody/worker.js", { method: "HEAD", signal });
          if (!response.ok) throw new Error("Melody tools are not installed. In the Simple DAW folder run npm ci && npm run build:melody, then retry.");
          worker = new Worker("/vendor/melody/worker.js");
        }
        signal?.throwIfAborted();
        return await new Promise((resolve, reject) => {
          const done = (error, result) => {
            clearTimeout(timeout); signal?.removeEventListener("abort", abort);
            if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null;
            if (error) { release(); reject(error); } else resolve(result);
          };
          const abort = () => done(new DOMException("Melody extraction cancelled.", "AbortError"));
          const timeout = setTimeout(() => done(new Error("Extraction timed out. Try a shorter phrase.")), 300_000);
          signal?.addEventListener("abort", abort, { once: true });
          worker.onerror = event => { event.preventDefault(); done(new Error("The local melody worker failed. Rebuild melody assets or try another browser.")); };
          worker.onmessageerror = () => done(new Error("Could not read the melody worker result."));
          worker.onmessage = ({ data }) => {
            if (data.type === "progress") progress(data.text);
            else if (data.type === "error") done(new Error(data.message));
            else if (data.type === "result") done(null, data);
          };
          worker.postMessage({ samples }, [samples.buffer]);
        });
      } finally {
        active = false;
        if (signal?.aborted) release();
        // Repeated takes reuse the warm model; free it when the tool is idle.
        if (worker) idleTimer = setTimeout(release, 60_000);
      }
    },
  };
})();
