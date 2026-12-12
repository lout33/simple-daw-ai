// Run in a fresh localhost workspace.html#record-test tab. The microphone
// is replaced with a synthetic oscillator. No physical input is requested.
(async()=>{
if(project.tracks.length || recording || location.hash!="#record-test")return "wrong tab";
ctx=new AudioContext();
window.streams=[];
const original=navigator.mediaDevices.getUserMedia;
navigator.mediaDevices.getUserMedia=async()=>{
 const source=ctx.createOscillator(),sink=ctx.createMediaStreamDestination(),gain=ctx.createGain();
 gain.gain.value=.1;source.connect(gain).connect(sink);source.start();
 streams.push(sink.stream);return sink.stream;
};

try {
if(!window.streams)return 'missing fake';
const check=[], ok=(v,k)=>{if(!v)throw Error(k+" "+$("notice").textContent);check.push(k)};
const pending=toggleRecord();
const deadline=performance.now()+4000;
while(recording && (!recording.started || ctx.currentTime-anchor<.5) && performance.now()<deadline)await new Promise(r=>setTimeout(r,25));
ok(recording?.started && $("live"),"live preview");
document.dispatchEvent(new KeyboardEvent("keydown",{code:"Space",key:" "}));
await pending;
ok(duration>.3 && assets.size===1 && Math.max(...[...assets.values()][0].peaks)>.05,"PCM");
ok(!streams[0].active && !busy,"mic release");
project.tracks[0].solo=true;
project.tracks[0].gain=0;
setLoop({start:.1,end:.35},true);
await toggleRecord();
const t=project.tracks[1], c=t.clips[0];
ok(t.solo && seconds(c.start)===.1 && Math.abs(c.trimEnd-.25)<.001,"loop placement");
ok((await mixWav(project,loop)).size===44100+44,"WAV");
$("undo").click();ok(project.tracks.length===1,"undo");
$("redo").click();ok(project.tracks.length===2,"redo");
navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException("Denied","NotAllowedError")};
await toggleRecord();ok(!busy&&!recording&&project.tracks.length===2&&$("notice").textContent.includes('Permite'),"denied");
let release;
navigator.mediaDevices.getUserMedia=()=>new Promise(resolve=>release=resolve);
const waiting=toggleRecord();
await toggleRecord(true);
await waiting;
const stream=ctx.createMediaStreamDestination().stream;
release(stream);
await Promise.resolve();
ok(!stream.active&&!busy&&!recording,"late permission cleanup");
return check
} finally {
 navigator.mediaDevices.getUserMedia=original;
 if(recording)recording.controller.abort();
 streams.forEach(s=>s.getTracks().forEach(t=>t.stop()));
}
})()
