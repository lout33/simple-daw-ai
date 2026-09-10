// Optional local assets. Models and generated bundles never belong in Git.
import { build } from "esbuild";
import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const out = path.join(root, "vendor/melody");
await mkdir(path.join(out, "model"), { recursive: true });
await build({
  absWorkingDir: root, entryPoints: ["melody-worker.js"],
  outfile: path.join(out, "worker.js"), bundle: true, format: "iife",
  platform: "browser", target: "es2020", minify: true, legalComments: "eof",
});
for (const file of ["model.json", "group1-shard1of1.bin"])
  await copyFile(path.join(root, "node_modules/@spotify/basic-pitch/model", file), path.join(out, "model", file));
for (const file of ["tfjs-backend-wasm.wasm", "tfjs-backend-wasm-simd.wasm", "tfjs-backend-wasm-threaded-simd.wasm"])
  await copyFile(path.join(root, "node_modules/@tensorflow/tfjs-backend-wasm/dist", file), path.join(out, file));
const notices = [];
for (const [pkg, file] of [["@spotify/basic-pitch", "LICENSE"], ["@tonejs/midi", "LICENSE.md"]]) {
  const license = await readFile(path.join(root, "node_modules", pkg, file), "utf8");
  notices.push(`${pkg}\n${license}`);
}
notices.push("TensorFlow.js and its WASM backend: Copyright Google LLC, Apache-2.0 (full license above). See worker.js legal notices for included modules.");
await writeFile(path.join(out, "LICENSES.txt"), notices.join("\n\n"));
console.log("Local melody assets built in vendor/melody. No runtime CDN or uploads.");
