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
await toggleRecord();
ok(!recording && !streams.length,"no track, no microphone");
$("newTrack").click();
const firstId=activeTrack;
const pending=toggleRecord();
const deadline=performance.now()+4000;
while(recording && (!recording.started || ctx.currentTime-anchor<.5) && performance.now()<deadline)await new Promise(r=>setTimeout(r,25));
ok(recording?.started && $("live")?.closest(".row").id===firstId && project.tracks.length===1,"live preview");
document.dispatchEvent(new KeyboardEvent("keydown",{code:"Space",key:" "}));
await pending;
ok(duration>.3 && assets.size===1 && Math.max(...[...assets.values()][0].peaks)>.05,"PCM");
ok(!streams[0].active && !busy,"mic release");
ok(project.tracks.length===1 && activeTrack===firstId,"record in place");
$("newTrack").click();
const secondId=activeTrack;
project.tracks[1].solo=true;
project.tracks[0].solo=true;
project.tracks[0].gain=0;
setLoop({start:.1,end:.35},true);
const looping=toggleRecord();
const limit=performance.now()+6000;
while(recording && (!recording.started || recording.captured<recording.passFrames*3.35) && performance.now()<limit)
  await new Promise(r=>setTimeout(r,10));
ok(recording?.backing.loop && recording.backing.buffer.length===recording.passFrames,"native backing loop");
await toggleRecord();
await looping;
const t=project.tracks[1], c=t.clips[0];
ok(project.tracks.length===2 && t.id===secondId && t.solo && seconds(c.start)===.1 && Math.abs(c.trimEnd-c.trimStart-.25)<.001,"loop placement");
ok(c.takes.count>=3 && t.clips.length===1 && !streams[1].active,"multiple passes in one region");
const n=c.takes.index;
ok(n>=2 && n===c.takes.count-1-Number(c.takes.partial),"last full take");
ok((await mixWav(project,loop)).size===44100+44,"WAV");
$("undo").click();ok(project.tracks.length===2 && !project.tracks[1].clips.length,"undo");
$("redo").click();ok(project.tracks.length===2,"redo");
const picker=document.querySelector(".take-control select");
picker.value="0";picker.dispatchEvent(new Event("change"));
ok(project.tracks[1].clips[0].trimStart===0,"switch");
$("undo").click();ok(project.tracks[1].clips[0].takes.index===n,"undo switch");
seek(.2);$("cut").click();
$(selected).querySelector(".take-control button").click();
const [left,right]=project.tracks[1].clips;
ok(left.takes.index===n && right.takes.index===n-1 && Math.abs(right.trimStart-(n-1)*.25-.1)<.00001,"split comp");
project.tracks[1].gain=0;
const escaped=toggleRecord();
const until=performance.now()+6000;
while(recording && (!recording.started || recording.captured<recording.passFrames*2.25) && performance.now()<until)
  await new Promise(r=>setTimeout(r,10));
document.dispatchEvent(new KeyboardEvent("keydown",{code:"Escape",key:"Escape"}));
await escaped;
const kept=project.tracks[1]?.clips.find(c=>c.id===selected)?.takes;
ok(project.tracks.length===2 && kept?.count>=2 && !kept.partial && kept.index===kept.count-1,"Escape keeps completed passes");
$("undo").click();
const cancelled=toggleRecord();
await toggleRecord(true);await cancelled;
ok(!busy&&!recording&&project.tracks.length===2,"cancel keeps previous takes");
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
