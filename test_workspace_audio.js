// Use an empty workspace.html#audio-test. Never access physical I/O or save preferences.
(async()=>{
if(location.hash!=="#audio-test" || project.tracks.length || ctx)throw Error("Use a fresh test tab");
const checks=[],check=(ok,name)=>{if(!ok)throw Error(name);checks.push(name)};
const devices=navigator.mediaDevices, enumerate=devices.enumerateDevices, get=devices.getUserMedia;
const save=saveAudioPrefs;
ctx=new AudioContext();
const sink=ctx.createMediaStreamDestination();
let request,route;
try {
 saveAudioPrefs=()=>{};
 devices.enumerateDevices=async()=>[{deviceId:"mic",label:"Test mic",kind:"audioinput"},{deviceId:"phones",label:"Test phones",kind:"audiooutput"}];
 devices.getUserMedia=async options=>{request=options.audio;return sink.stream};
 ctx.setSinkId=async id=>{route=id};
 listenBus().disconnect();
 listenBus().connect(ctx.createMediaStreamDestination());
 await $("settings").onclick();
 await Promise.resolve();
 check($("audioSettings").open && !request && $("audioInput").options.length===2,"devices without mic activation");
 $("audioInput").value="mic";
 $("audioInput").onchange();
 const source=ctx.createOscillator();
 source.connect(sink);source.start();
 await $("testInput").onclick();
 check(request.deviceId.exact==="mic" && !request.autoGainControl,"selected raw input");
 for(let i=0;i<60 && $("inputPeak").value===-60;i++)await new Promise(r=>setTimeout(r,25));
 check($("inputPeak").value>-60,"meter");
 $("audioOutput").value="phones";
 await $("audioOutput").onchange();
 check(route==="phones" && audioPrefs.output===route,"output routing");
 ctx.setSinkId=async()=>{throw Error("Unavailable")};
 $("audioOutput").value="";
 await $("audioOutput").onchange();
 check($("audioOutput").value==="phones" && $("audioMessage").textContent,"output rollback");
 $("listenVolume").value=35;
 $("listenVolume").oninput();
 await $("testOutput").onclick();
 await new Promise(r=>setTimeout(r,150));
 check(Math.abs(listenBus().gain.value-.35)<.01 && !dirty,"monitor volume");
 const closed=new Promise(r=>$("audioSettings").addEventListener("close",r,{once:true}));
 $("closeAudio").click();
 await closed;
 check(!sink.stream.active && !project.tracks.length,"close releases mic without recording");
 source.stop();
 return checks;
}finally{
 devices.enumerateDevices=enumerate;
 devices.getUserMedia=get;
 saveAudioPrefs=save;
 $("audioSettings").close();
 sink.stream.getTracks().forEach(t=>t.stop());
}
})()
