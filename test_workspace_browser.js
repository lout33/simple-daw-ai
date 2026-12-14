// Run only in a disposable workspace.html#workspace-test tab. Uses synthetic
// stereo WAVs and memory-backed FileSystemDirectoryHandle test doubles.
(async()=>{
if(location.hash!=="#workspace-test" || project.tracks.length || folder || dirty)throw Error("Use a fresh workspace.html#workspace-test tab");
const checks=[],test=(value,name)=>{if(!value)throw Error(name); checks.push(name)};
ctx=new AudioContext();
const files=[4,8,12].map(n=>new File([C.wav([new Float32Array(n*44100).fill(.12),new Float32Array(n*44100).fill(.12)],44100)],'test-'+n+'.wav'));
await load(files);
test(duration===12,'WAV');
const fitted=scale;
$("minus").click();
test(scale<fitted && $("sheet").clientWidth>=main.clientWidth,'wider timeline');
zoom(-60);
test(Math.abs(scale*8-fitted)<.01 && $("minus").disabled,'8x zoom out');
$("fit").click();
test(scale===fitted && !$("minus").disabled,'fit restores scale');
$("newTrack").click();
test(project.tracks.length===4,'add');
const active=()=>document.querySelector('.active-track')?.id;
const press=key=>document.dispatchEvent(new KeyboardEvent("keydown",{key}));
test(active()===project.tracks[3].id && !selected,'new track focus');
const name=document.querySelector('.name'), before=C.copy(project);
name.click();
test(active()===project.tracks[0].id && name.getAttribute("aria-pressed")==="true",'header selects');
name.click();
test(!active() && !selected,'header deselects');
press("ArrowDown");press("ArrowDown");
test(active()===project.tracks[1].id,'keyboard navigation');
press("Escape");
test(!active() && JSON.stringify(before)===JSON.stringify(project),'selection leaves mix alone');
function drag(el,x,y,dx,dy){
 const capture=main.setPointerCapture,release=main.releasePointerCapture;
 main.setPointerCapture=main.releasePointerCapture=()=>{};
 for(const [type,a,b] of [['pointerdown',x,y],['pointermove',x+dx,y+dy],['pointerup',x+dx,y+dy]]) el.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:a,clientY:b,pointerId:1}));
 main.setPointerCapture=capture;main.releasePointerCapture=release;
}
const trackId=project.tracks[0].id, originalGain=project.tracks[0].gain;
select(project.tracks[0].clips[0].id);
const keep=selected, grip=$(trackId).querySelector('.name');
const box=grip.getBoundingClientRect();
grip.setPointerCapture=()=>{};
drag(grip,box.left+10,box.top+10,0,2.3*$(trackId).offsetHeight);
test(project.tracks[2].id===trackId && selected===keep && activeTrack===trackId && !gesture,'drag track preserves selected clip');
$("undo").click();
test(project.tracks[0].id===trackId && !document.querySelector('.track-drop'),'undo track drag');
document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',altKey:true}));
test(project.tracks[1].id===trackId && activeTrack===trackId,'keyboard reorder');
$("undo").click();
$(trackId).querySelector('.name').dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
const edit=document.querySelector('.track-edit');
edit.value="Voz";
edit.dispatchEvent(new KeyboardEvent("keydown",{key:"Backspace",bubbles:true}));
edit.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
test(project.tracks[0].name==="Voz" && project.tracks[0].clips.length===1,'rename safely');
$("undo").click();
const slider=$(trackId).querySelector('.tools input');
for(const value of [.53,.29]){slider.value=value;slider.dispatchEvent(new Event("input"))}
slider.dispatchEvent(new Event("change"));
$("undo").click();
test(project.tracks[0].gain===originalGain && JSON.stringify(before)===JSON.stringify(project),'one undo per fader gesture');
select(null);
const first=document.querySelector('.clip').getBoundingClientRect();
const rowHeight=document.querySelector('.row').offsetHeight;
const y=first.top+first.height/2;
drag($("rows").firstChild,first.right+10,y,-scale-10,rowHeight);
const countSelected=()=>document.querySelectorAll('.clip.selected').length;
test(countSelected()===2 && !document.querySelector('.marquee'),'drag from empty space across tracks');
drag(document.querySelector('.clip'),first.left+25,y,scale,rowHeight);
test(countSelected()===2 && [1,2].every(i=>project.tracks[i].clips.some(c=>Math.abs(seconds(c.start)-1)<.02)),'move group');
press('Backspace');
test(project.tracks.flatMap(t=>t.clips).length===1,'delete group');
$("undo").click();
test(countSelected()===2,'undo restores group');
$("copy").click();
test(countSelected()===2 && project.tracks.flatMap(t=>t.clips).length===5,'duplicate group');
$("undo").click();
seek(2);$("cut").click();
test(countSelected()===2 && project.tracks.flatMap(t=>t.clips).length===5,'split group');
$("undo").click();$("undo").click();
test(JSON.stringify(before)===JSON.stringify(project),'undo group edits');
select(null);
const clip=document.querySelector('.clip');
drag(clip,240,150,scale,348);
test(project.tracks[3].clips.length===1 && Math.abs(seconds(project.tracks[3].clips[0].start)-1)<.02,'drag');
test(active()===project.tracks[3].id && selected===clip.id,'selection follows moved clip');
seek(3);$("cut").click();test(project.tracks[3].clips.length===2,'cut');
$("copy").click();test(project.tracks[3].clips.length===3,'duplicate');
$("remove").click();$("undo").click();test(project.tracks[3].clips.length===3,'undo');
$("redo").click();test(project.tracks[3].clips.length===2,'redo');
drag($("ticks"),side()+scale,88,scale*2,0);
test(cycle && Math.abs(loop.end-3)<.02,'loop');
$("play").click();test(running && voices.length>=3,'schedule');
$("play").click();
document.querySelector('.remove-track').click();test(project.tracks.length===3,'remove track');
$("undo").click();test(project.tracks.length===4,'restore');
function directory(){const files=new Map();return {name:"test",isSameEntry:async d=>d.files===files,files,
getDirectoryHandle:async name=>{if(!files.has(name))files.set(name,directory());return files.get(name)},
getFileHandle:async(name,opt)=>{if(!opt?.create&&!files.has(name))throw new DOMException("missing","NotFoundError");return {getFile:async()=>files.get(name),createWritable:async()=>({write:async data=>files.set(name,new File([data],name)),close:async()=>{}})}}}}
const dir=directory();
const raw=await saveFolder(dir,null,C.validate(project),loop,cycle);
const next=await readFolder(dir);
test(next.loaded.size===3&&next.data.tracks.length===4&&next.enabled,'readback');
const mix=await mixWav(next.data,null),part=await mixWav(next.data,loop);
test(mix.size===44+12*44100*4,'full mix');
test(part.size===44+4*Math.round((loop.end-loop.start)*44100),'range');
test(new DataView(await part.arrayBuffer()).getInt16(44,true)>0,'signal');
folder=dir;lastManifest=raw;
await saveProject();
test(!dirty && JSON.parse(lastManifest).assets[0].path===JSON.parse(raw).assets[0].path,'resave');
const stale=lastManifest;
dir.files.set("project.json",new File(["changed elsewhere"],"project.json"));
let refused=false;
try {await saveFolder(dir,stale,C.validate(project),loop,cycle);} catch {refused=true;}
test(refused && await dir.files.get("project.json").text()==="changed elsewhere","conflict");
folder=null;
return checks;
})()
