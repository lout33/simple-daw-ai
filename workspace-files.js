"use strict";
// Only the active manifest is rewritten. Media stays immutable across history.
let folder=null, lastManifest=null, dirty=false, saving=false, revision=0, saveTimer;
project.name="Sin título";
function fileStatus() {
  $("projectName").textContent=project.name;
  document.title=(dirty?"• ":"")+project.name+" · Simple DAW";
  $("info").textContent=stamp(duration)+" · "+(saving?"Guardando…":dirty?"Cambios sin guardar":folder?"Guardado en "+folder.name:"Proyecto local");
  $("export").disabled=$("exportMix").disabled=!duration;
  $("exportRange").disabled=!loop;
}
function markDirty() {
  revision++;
  dirty=true;
  fileStatus();
  updateDiskBanner();
  clearTimeout(saveTimer);
  if(folder && !window.workspaceDiskSync?.isChanged()) saveTimer=setTimeout(()=>saveProject(false,true),1300);
}
async function existing(dir,name) {
  try {return await (await dir.getFileHandle(name)).getFile();}
  catch(error) {if(error.name==="NotFoundError")return null;throw error;}
}
async function write(dir,name,content) {
  const handle=await dir.getFileHandle(name,{create:true});
  const stream=await handle.createWritable();
  try {await stream.write(content);await stream.close();}
  catch(error){await stream.abort().catch(()=>{});throw error;}
}
async function copyScriptsDir(srcRoot,dstRoot) {
  let src;
  try {src=await srcRoot.getDirectoryHandle("scripts");}
  catch(error){if(error.name==="NotFoundError")return;throw error;}
  if(typeof src.entries!=="function")return;
  const dst=await dstRoot.getDirectoryHandle("scripts",{create:true});
  async function walk(from,to) {
    for await (const [name,handle] of from.entries()) {
      if(name.startsWith(".") || name==="__pycache__" || /\.(pyc|pyo)$/i.test(name))continue;
      if(handle.kind==="directory") await walk(handle,await to.getDirectoryHandle(name,{create:true}));
      else if(handle.kind==="file") await write(to,name,await handle.getFile());
    }
  }
  await walk(src,dst);
}
function* clipSources(clips) {
  for(const clip of clips) {
    yield clip;
    if(clip.takes?.sources)yield* clip.takes.sources;
    if(clip.previous)yield* clipSources(clip.previous);
  }
}
function used(tracks) {
  return new Set(tracks.flatMap(t=>Array.from(clipSources(t.clips),c=>c.assetId)));
}
async function saveFolder(dir,expected,data,range,enabled) {
  const previous=await existing(dir,"project.json");
  if((previous?await previous.text():null)!==expected)
    throw Error("Ya existe otro proyecto o cambió en disco. Usa Guardar como en una carpeta nueva.");
  const media=await dir.getDirectoryHandle("assets",{create:true});
  const same=folder && !folder.server && await dir.isSameEntry(folder);
  const entries=[];
  for(const id of used(data.tracks)) {
    const a=assets.get(id);
    const ext=a.name.match(/\.[a-z0-9]{1,8}$/i)?.[0]||".audio";
    let filename=a.filename||C.uid()+ext;
    let stored=await existing(media,filename);
    if(stored && (!same || stored.size!==a.blob.size || stored.lastModified!==a.modified)) {
      filename=C.uid()+ext;
      stored=null;
    }
    if(!stored) {
      await write(media,filename,a.blob);
      stored=await existing(media,filename);
      if(stored.size!==a.blob.size)throw Error("Copia incompleta de "+a.name);
    }
    entries.push({id,name:a.name,path:"assets/"+filename,size:stored.size,modified:stored.lastModified});
  }
  const notes=window.workspaceNotes?.get()||"";
  const mixes=window.workspaceMixes?.get()||[];
  const payload={format:"simple-daw-workspace",version:1,project:data,range,cycle:enabled,...(notes?{notes}:{}),...(mixes.length?{mixes}:{}),assets:entries};
  const json=JSON.stringify(payload,null,2);
  const current=await existing(dir,"project.json");
  if((current?await current.text():null)!==expected)throw Error("Proyecto modificado en otra ventana. Usa Guardar como.");
  await write(dir,"project.json",json);
  if(folder && !same && !folder.server) await copyScriptsDir(folder,dir);
  for(const a of entries) Object.assign(assets.get(a.id),{filename:a.path.slice(7),modified:a.modified});
  return json;
}
function report(error) {
  if(error.name!=="AbortError") notify(error.message || String(error));
}
async function choose(mode) {
  if(!window.showDirectoryPicker) throw Error("Abre este archivo en Chrome o BrowserOS para elegir una carpeta.");
  return showDirectoryPicker({mode,id:"simple-daw"});
}
async function saveProject(as=false,auto=false) {
  if(saving || busy || gesture) {
    if(auto && dirty && folder) saveTimer=setTimeout(()=>saveProject(false,true),1300);
    return;
  }
  if (window.projectShelf && (as || !folder || folder.server))
    return window.projectShelf.save(as,auto);
  clearTimeout(saveTimer);
  saving=true;fileStatus();
  try {
    const dir=as || !folder ? await choose("readwrite") : folder;
    const same=folder && await dir.isSameEntry(folder);
    const data=C.validate(project),version=revision;
    if(!same && data.name==="Sin título")data.name=dir.name.slice(0,200);
    const json=await saveFolder(dir,same?lastManifest:null,data,loop,cycle);
    folder=dir;lastManifest=json;
    await resetDiskSync(json);
    if(version===revision) {project.name=data.name;dirty=false;}
    else markDirty();
    if(!auto)notify("Guardado en "+dir.name+"/project.json");
  } catch(error) {report(error);}
  finally {saving=false;fileStatus();}
}
async function readFolder(dir) {
  const file=dir.server?await dir.file("project.json"):await existing(dir,"project.json");
  if(!file)throw Error("Elige la carpeta que contiene project.json.");
  const raw=await file.text(), doc=JSON.parse(raw);
  if(doc.format!=="simple-daw-workspace" || doc.version!==1 || !Array.isArray(doc.assets))
    throw Error("Formato de proyecto incompatible.");
  const data=C.validate(doc.project);
  if(data.tracks.some(t=>t.kind!=="audio"))throw Error("Esta vista solo admite audio.");
  for(const track of data.tracks) for(const item of [track,...track.clips])
    if(!/^[0-9a-f-]{36}$/i.test(item.id))throw Error("Identificador de pista o clip inválido.");
  if(doc.notes!==undefined && (typeof doc.notes!=="string" || doc.notes.length>200000))
    throw Error("Notas inválidas.");
  const mixes=validateMixes(doc.mixes);
  const r=doc.range;
  if(r && (!Number.isFinite(r.start)||!Number.isFinite(r.end)||r.start<0||r.end>600.00001||r.end-r.start<.04999))
    throw Error("Rango de bucle inválido.");
  const media=dir.server?null:await dir.getDirectoryHandle("assets"), loaded=new Map();
  await ensureAudio();
  for(const id of used(data.tracks)) {
    const a=doc.assets.find(item=>item.id===id);
    if(!a || typeof a.name!=="string" || !/^assets\/[\w.-]+$/.test(a.path))throw Error("Referencia de audio inválida.");
    const filename=a.path.slice(7), source=dir.server?await dir.file(a.path):await existing(media,filename);
    if(!source || source.size!==a.size)throw Error("Audio ausente o incompleto: "+a.name);
    const bytes=await source.arrayBuffer(), blob=new Blob([bytes],{type:source.type});
    const buffer=await ctx.decodeAudioData(bytes);
    loaded.set(id,{id,name:a.name,filename,modified:source.lastModified,buffer,blob,peaks:peaks(buffer)});
  }
  for(const t of data.tracks) for(const c of clipSources(t.clips)) {
    if(c.takes)validateTakes(c,loaded.get(c.assetId).buffer.duration);
    if(c.trimEnd>loaded.get(c.assetId).buffer.duration+.005)throw Error("Audio más corto que el clip "+c.name);
  }
  return {data,loaded,raw,range:r,enabled:!!(r&&doc.cycle),notes:doc.notes||"",mixes};
}
function validateMixes(mixes) {
  if(mixes===undefined)return [];
  if(!Array.isArray(mixes) || mixes.length>8)throw Error("Mezclas rápidas inválidas.");
  const uuidRe=/^[0-9a-f-]{36}$/i, hexRe=/^#[0-9a-f]{6}$/i;
  return mixes.map(g=>{
    if(!g || typeof g!=="object" || typeof g.label!=="string" || !g.label.trim() || g.label.length>40)
      throw Error("Grupo de mezcla inválido.");
    if(!Array.isArray(g.options) || g.options.length<2 || g.options.length>8)
      throw Error("Opciones de mezcla inválidas.");
    const options=g.options.map(o=>{
      if(!o || typeof o!=="object" || typeof o.label!=="string" || !o.label.trim() || o.label.length>40)
        throw Error("Opción de mezcla inválida.");
      const on=Array.isArray(o.on)?o.on:[], off=Array.isArray(o.off)?o.off:[];
      if(!on.every(id=>typeof id==="string" && uuidRe.test(id)) || !off.every(id=>typeof id==="string" && uuidRe.test(id)))
        throw Error("Pista inválida en mezcla rápida.");
      if(o.key!==undefined && (typeof o.key!=="string" || !/^[1-9]$/.test(o.key)))
        throw Error("Tecla inválida en mezcla rápida.");
      if(o.color!==undefined && (typeof o.color!=="string" || !hexRe.test(o.color)))
        throw Error("Color inválido en mezcla rápida.");
      return {label:o.label.trim(),...(o.key?{key:o.key}:{}),...(o.color?{color:o.color}:{}),on:[...on],off:[...off]};
    });
    return {label:g.label.trim(),options};
  });
}
async function replaceProject(open,source=null) {
  if(busy||saving||gesture)return notify("Termina la operación actual antes de cambiar de proyecto.");
  if(dirty && !confirm("Hay cambios sin guardar. ¿Descartarlos al cambiar de proyecto?"))return;
  busy=true;
  const version=revision;
  try {
    const dir=source || (open?await choose("readwrite"):null);
    const next=dir?.legacy?await window.projectShelf.legacy(dir):dir?await readFolder(dir):{data:{...C.blank(),name:"Sin título"},loaded:new Map()};
    if(revision!==version)throw Error("La sesión cambió durante la carga. Inténtalo de nuevo.");
    clearTimeout(saveTimer);
    stop(0);
    Object.assign(project,next.data);
    assets.clear();
    next.loaded.forEach((value,id)=>assets.set(id,value));
    folder=dir?.legacy?null:dir;lastManifest=next.raw??null;
    await resetDiskSync(lastManifest);
    loop=next.range||null;cycle=!!next.enabled;
    dirty=false;past.length=future.length=0;
    selectedIds=[];selected=null;activeTrack=null;span=0;$("level").value=0;
    main.scrollLeft=main.scrollTop=0;
    render();
    window.workspaceNotes?.load(next.notes||"");
    window.workspaceMixes?.load(next.mixes||[]);
    window.projectShelf?.changed(dir);
    if(dir?.legacy) markDirty();
    notify(dir?.legacy?"Copia abierta · Guarda para crear un proyecto nuevo":dir?"Proyecto abierto":"Nuevo proyecto");
    return true;
  } catch(error){if(source)throw error;report(error);}
  finally{busy=false;}
}
// The cycle backing and export share the identical gain, trim and solo path.
async function renderAudio(data,range,rate,exclude=null) {
  const sec=b=>b*60/data.bpm;
  const from=range?.start??0,to=range?.end??sec(C.activeEndBeat(data));
  if(to<=from)throw Error("No hay pistas audibles.");
  const engine=new OfflineAudioContext(2,Math.round((to-from)*rate),rate);
  for(const t of C.activeTracks(data)) {
    if(t.id===exclude)continue;
    const gain=engine.createGain();
    gain.gain.value=t.gain*data.master;
    gain.connect(trackPan(engine,t,engine.destination));
    for(const c of t.clips) {
      const start=sec(c.start), a=Math.max(from,start), b=Math.min(to,start+c.trimEnd-c.trimStart);
      if(b<=a)continue;
      const source=engine.createBufferSource();
      source.buffer=assets.get(c.assetId).buffer;
      clipNode(engine,c,source,gain,Math.round((a-from)*rate)/rate,a-start);
      playSlice(source,rate,a-from,b-from,c.trimStart+(a-start));
    }
  }
  return engine.startRendering();
}
async function mixWav(data,range) {
  const rate=44100, output=await renderAudio(data,range,rate);
  const channels=[output.getChannelData(0),output.getChannelData(1)];
  let peak=0;
  for(const ch of channels)for(let i=0;i<ch.length;i++)peak=Math.max(peak,Math.abs(ch[i]));
  if(!peak)throw Error("La mezcla está en silencio. Revisa el tramo y los botones M y S.");
  if(peak>1.00001)throw Error("La mezcla satura. Baja el volumen de las pistas antes de exportar.");
  return new Blob([C.wav(channels,rate)],{type:"audio/wav"});
}
async function exportWav(range) {
  if(busy||gesture)return;
  busy=true;
  try {
    const data=C.validate(project);
    notify("Preparando WAV…",true);
    const blob=await mixWav(data,range);
    const link=document.createElement("a");
    link.download=data.name.replace(/[^\p{L}\p{N} ._-]/gu,"_")+(range?" - tramo":"")+".wav";
    link.href=URL.createObjectURL(blob);
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    notify("Descarga solicitada · "+link.download);
  }catch(error){report(error);}
  finally{busy=false;}
}
$("menu").addEventListener("click",e=>{if(e.target.closest("button"))$("menu").hidePopover();});
$("save").onclick=()=>saveProject();
$("saveAs").onclick=()=>saveProject(true);
$("newProject").onclick=()=>replaceProject(false);
$("openProject").onclick=()=>replaceProject(true);
$("rename").onclick=()=>{
  const name=prompt("Nombre del proyecto",project.name)?.trim();
  if(name){project.name=name.slice(0,200);markDirty();}
};
$("importAudio").onclick=()=>$("add").click();
$("export").onclick=$("exportMix").onclick=()=>exportWav(null);
$("exportRange").onclick=()=>exportWav(loop);
document.addEventListener("keydown",e=>{
  if($("library")?.open)return;
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="s"){
    e.preventDefault();
    if(!e.repeat)saveProject(e.shiftKey);
  }
});
let diskRevision=null, seenDiskRevision=null, dismissedDiskRevision=null, diskChecking=false;
async function hashManifest(raw) {
  if(typeof raw!=="string")return null;
  if(crypto?.subtle) {
    const bytes=new TextEncoder().encode(raw);
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
      v=>v.toString(16).padStart(2,"0")).join("");
  }
  return raw;
}
function updateDiskBanner() {
  const bar=$("diskSync");
  if(!bar)return;
  const changed=!!(seenDiskRevision && diskRevision && seenDiskRevision!==diskRevision);
  const show=changed && seenDiskRevision!==dismissedDiskRevision;
  bar.hidden=!show;
  if(show && $("diskSyncText")) {
    $("diskSyncText").textContent=dirty
      ?"El proyecto cambió en disco · tienes cambios sin guardar"
      :"El proyecto cambió en disco";
  }
}
async function resetDiskSync(raw=lastManifest) {
  diskRevision=await hashManifest(raw);
  seenDiskRevision=diskRevision;
  dismissedDiskRevision=null;
  updateDiskBanner();
}
async function checkDiskSync() {
  if(diskChecking || !folder || folder.legacy || busy || saving || gesture ||
      (typeof recording!=="undefined" && recording))return false;
  if(!diskRevision && lastManifest) diskRevision=await hashManifest(lastManifest);
  if(!diskRevision)return false;
  diskChecking=true;
  try {
    let current=null;
    if(folder.server && window.projectShelf?.status) {
      const info=await window.projectShelf.status(folder.id);
      current=info?.revision||null;
    } else if(!folder.server && typeof folder.getFileHandle==="function") {
      const file=await existing(folder,"project.json");
      if(file) current=await hashManifest(await file.text());
    }
    if(!current)return false;
    seenDiskRevision=current;
    if(current===diskRevision) dismissedDiskRevision=null;
    updateDiskBanner();
    return current!==diskRevision;
  } catch {
    return false;
  } finally {
    diskChecking=false;
  }
}
async function reloadFromDisk() {
  if(!folder || folder.legacy || busy || saving || gesture ||
      (typeof recording!=="undefined" && recording))return false;
  const target=folder;
  const pos=now(), scrollX=main.scrollLeft, scrollY=main.scrollTop;
  const zoomLevel=Number($("level").value), prevSpan=span;
  const prevTrack=activeTrack, prevSelected=[...selectedIds];
  const ok=await replaceProject(true,target);
  if(!ok)return false;
  if(duration) {
    span=Math.max(prevSpan||0,duration,loop?.end||0);
    $("level").value=String(zoomLevel);
    layout();
    main.scrollLeft=scrollX;
    main.scrollTop=scrollY;
    seek(Math.min(pos,duration));
    const validIds=prevSelected.filter(id=>project.tracks.some(t=>t.clips.some(c=>c.id===id)));
    const validTrack=project.tracks.some(t=>t.id===prevTrack)?prevTrack:null;
    if(validIds.length)selectMany(validIds,validTrack);
    else if(validTrack)select(null,validTrack);
  }
  notify("Proyecto recargado desde disco");
  return true;
}
window.workspaceDiskSync={
  check:checkDiskSync,
  reset:resetDiskSync,
  reload:reloadFromDisk,
  isChanged:()=>!!(seenDiskRevision && diskRevision && seenDiskRevision!==diskRevision)
};
if($("diskReload"))$("diskReload").onclick=()=>reloadFromDisk();
if($("diskDismiss"))$("diskDismiss").onclick=()=>{dismissedDiskRevision=seenDiskRevision;updateDiskBanner();};
window.addEventListener("focus",()=>{checkDiskSync();});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)checkDiskSync();});
setInterval(()=>{if(!document.hidden)checkDiskSync();},2500);
fileStatus();
