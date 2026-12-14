// Disposable local workspace.html#gain-test. No microphone or project folder.
(async()=>{
if(location.hash!=="#gain-test" || project.tracks.length || folder || dirty)throw Error("Use blank test workspace");
const passed=[],check=(ok,msg)=>{if(!ok)throw Error(msg);passed.push(msg)};
ctx=new AudioContext();const rate=ctx.sampleRate;
await load([new File([C.wav([new Float32Array(2*rate).fill(.1)],rate)],"test.wav")]);
const base=assets.values().next().value.buffer.getChannelData(0)[0]*project.tracks[0].gain*project.master;
const read=(b,sec,ch=0)=>b.getChannelData(ch)[Math.round(sec*rate)]/base;
const near=(a,b)=>Math.abs(a-b)<.001;
const renderMix=(range=null)=>renderAudio(project,range,rate);
const initial=await renderMix();
check([0,1].every(i=>near(read(initial,.5,i),1)),"mono centre unchanged");
$("clipAudio").click();
check($("clipPanel").matches(":popover-open"),"clip panel opens");
function adjust(el,value){el.value=value;el.dispatchEvent(new Event("input"));el.dispatchEvent(new Event("change"));}
adjust($("gainDb"),6);
adjust($("fadeIn"),500);
adjust($("fadeOut"),500);
const mix=await renderMix(),amp=10**.3;
check(near(read(mix,1),amp),"6 dB gain");
check(near(read(mix,.25),amp/2)&&near(read(mix,1.75),amp/2),"both fades");
const part=await renderMix({start:.25,end:1.8});
check(near(read(part,0),amp/2),"mid-fade export");
$("clipPanel").hidePopover();
seek(.25);$("cut").click();
const split=await renderMix();
check([.125,.25,.375,.75,1.75].every(t=>near(read(split,t),read(mix,t))),"split preserves ramps");
$("undo").click();
adjust(document.querySelector(".balance input"),-100);
const left=await renderMix();
check(near(read(left,1,1),0)&&read(left,1)>0,"pan left");
$("undo").click();
check(near(read(await renderMix(),1,1),amp),"undo pan");
$("clipAudio").click();$("resetClip").click();
check(near(read(await renderMix(),.125),1),"reset");
$("clipPanel").hidePopover();
const agent=window.workspaceAgent, selection=agent.selection();
const proposal={...selection,levelDb:-6};
const original=JSON.stringify(project);
check(await agent.propose(proposal),"agent preview ready");
listenBus().disconnect();
$("dry").click();$("wet").click();
check($("wet").getAttribute("aria-pressed")==="true","switch A/B");
$("rejectEdit").click();
check(!busy && JSON.stringify(project)===original,"reject preserves source");
await agent.propose(proposal);
$("keepEdit").click();
check(near(read(await renderMix(),1),10**(-6/20)),"accepted edit rendered");
let stale=false;
try{await agent.propose(proposal);}catch{stale=true;}
check(stale,"stale request refused");
$("undo").click();
check(JSON.stringify(project)===original,"undo voice edit");
dirty=false;
return passed;
})()
