// Run on /workspace.html#catalog-test with workspace_server.py --port 18096
// and --projects pointing to a disposable folder. Creates one test project.
(async()=>{
if(location.port!=="18096"||location.hash!=="#catalog-test"||dirty||folder||project.tracks.length||!window.projectShelf)throw Error("Use isolated test port");
const results=[],assert=(v,msg)=>{if(!v)throw Error(msg+" "+$("notice").textContent);results.push(msg)};
const label="Prueba Ñ "+C.uid().slice(0,6);
const original=window.prompt;
try {
window.prompt=()=>label;
await load([new File([C.wav([new Float32Array(44100).fill(.2)],44100)],"voz.wav")]);
await saveProject();
assert(folder?.name===label&&!dirty,"first save");
const raw=lastManifest;
$("newTrack").click();await saveProject();
assert(!dirty && lastManifest!==raw,"second save");
const item=(await (await fetch('/api/projects')).json()).find(i=>i.name===label);
assert(item?.count===2,"listed");
const dir=folder;
await replaceProject(false);
assert(!project.tracks.length,"new");
await replaceProject(true,dir);
assert(project.tracks.length===2&&assets.size===1&&duration===1,"reopened");
const ref=project.tracks[0].id, other=project.tracks[1].id;
workspaceMixes.load([{label:"Versión",options:[{label:"A",key:"1",on:[ref],off:[other]},{label:"B",key:"2",on:[other],off:[ref]}]}]);
moveTrack(ref,1);
await saveProject();
await replaceProject(false);
assert(!workspaceMixes.get().length,"new project clears quick mixes");
await replaceProject(true,dir);
document.querySelector("#mixes .mix-btn").click();
assert(project.tracks[1].id===ref && !project.tracks[1].mute && project.tracks[0].mute,"reopen reordered quick mix");
const stale=await fetch("/api/projects/"+encodeURIComponent(dir.id)+"/project.json",{method:"PUT",headers:{"X-DAW":"workspace","X-Revision":"new"},body:raw});
assert(stale.status===409,"stale write refused");
const guarded=await fetch("/api/projects/"+encodeURIComponent(dir.id)+"/project.json",{method:"PUT",body:raw});
assert(guarded.status===403,"request guard");
return results;
}finally{window.prompt=original}
})()
