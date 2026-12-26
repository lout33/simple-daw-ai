"use strict";
// Optional loopback catalog. Direct-file and static-server sessions keep the
// original browser folder picker and use the same on-disk project format.
(async function setupProjects(){
  if(!/^https?:$/.test(location.protocol) || !/^(127\.0\.0\.1|localhost)$/.test(location.hostname))return;
  const dialog=$("library"), list=$("catalog"), filter=$("filterProjects");
  let items=[];
  const api="/api/projects";
  const path=(id,file)=>api+"/"+encodeURIComponent(id)+"/"+file.split("/").map(encodeURIComponent).join("/");
  async function request(url,options){
    const result=await fetch(url,options);
    if(!result.ok)throw Error(await result.json().catch(()=>"Local server is not responding."));
    return result;
  }
  async function refresh(){
    items=await (await request(api)).json();
    if(!Array.isArray(items))throw Error("Project catalog unavailable");
    drawList();
  }
  function directory(item){
    return {...item,server:true,async file(rel){
      const blob=await (await request(path(item.id,rel))).blob();
      return new File([blob],rel,{type:blob.type});
    }};
  }
  function drawList(){
    list.replaceChildren();
    const q=filter.value.toLocaleLowerCase().trim();
    for(const item of items){
      if(![item.name,item.id].join(" ").toLocaleLowerCase().includes(q))continue;
      const row=document.createElement("button");
      row.innerHTML='<span class="art" aria-hidden="true"></span><span class="details"><strong></strong><small></small></span><em></em>';
      row.querySelector("strong").textContent=item.name;
      const date=new Date(item.modified*1000).toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"});
      const scriptsMeta=item.scripts?" · "+item.scripts+(item.scripts===1?" script":" scripts"):"";
      row.querySelector("small").textContent=item.count+(item.count===1?" track":" tracks")+scriptsMeta+" · "+date+" · "+item.id;
      const current=item.id===folder?.id;
      row.querySelector("em").textContent=current?"Current":item.legacy?"Open copy":"Open";
      for(const [i,height] of [9,18,26,13,21].entries()){
        const bar=document.createElement("i");
        bar.style.height=height+"px";bar.style.background=colors[(i+item.count)%colors.length];
        row.firstChild.append(bar);
      }
      row.onclick=()=>current?dialog.close():openItem(item);
      list.append(row);
    }
    $("libMessage").textContent=list.childElementCount?"":q?"No matches":"Create your first project or open a folder.";
  }
  async function openItem(item){
    if(busy||saving)return;
    dialog.showModal();
    $("libMessage").textContent="Opening "+item.name+"…";
    list.inert=true;
    try{
      if(await replaceProject(true,directory(item)))dialog.close();
      $("libMessage").textContent="";
    }catch(error){$("libMessage").textContent=error.message;}
    finally{list.inert=false;}
  }
  async function show(){
    if(busy||saving||gesture)return notify("Wait for the current operation to finish.");
    filter.value="";
    dialog.showModal();
    filter.focus();
    try{await refresh();}catch(e){$("libMessage").textContent=e.message;}
  }
  async function legacy(dir){
    const old=JSON.parse(await (await dir.file("timeline.json")).text());
    const data=C.blank(),loaded=new Map(),ids=new Map();
    data.name=dir.name;
    if(!Number.isInteger(old.n_tracks)||old.n_tracks<1||old.n_tracks>32)throw Error("Incompatible track count");
    data.tracks=Array.from({length:old.n_tracks},(_,i)=>newTrack(i));
    await ensureAudio();
    for(const c of old.clips){
      const track=data.tracks[c.track], name=c.stem;
      if(!ids.has(name)){
        const blob=await dir.file(old.stems[name]),id=C.uid();
        const buffer=await ctx.decodeAudioData(await blob.arrayBuffer());
        ids.set(name,id);
        loaded.set(id,{id,blob,buffer,name:old.stems[name].split("/").pop(),peaks:peaks(buffer)});
      }
      const assetId=ids.get(name);
      track.name=name;
      track.clips.push({id:C.uid(),name,assetId,start:c.start*data.bpm/60,trimStart:0,trimEnd:loaded.get(assetId).buffer.duration});
    }
    return {data:C.validate(data),loaded};
  }
  async function save(as,auto){
    clearTimeout(saveTimer);
    const fresh=as||!folder?.server;
    const prevId=as&&folder?.server?folder.id:null;
    const name=fresh?prompt("Project name",(project.name==="Untitled"||project.name==="Sin título")?"":project.name+(as?" copy":""))?.trim():project.name;
    if(!name)return;
    const id=fresh?name.replace(/[/\\:\x00-\x1f]/g,"-").replace(/^\.+/,"").trim():folder.id;
    if(!id||name.length>200)return notify("Choose a shorter name that does not start with a dot.");
    const version=revision, data=C.validate({...project,name}), range=loop,enabled=cycle;
    saving=true;fileStatus();
    try{
      const headers={"X-DAW":"workspace"};
      if(fresh)headers["X-Staging"]=C.uid();
      const entries=[];
      for(const key of used(data.tracks)){
        const a=assets.get(key);
        let filename=a.filename;
        if(fresh||!filename){
          filename=C.uid()+(a.name.match(/\.(wav|mp3|m4a|flac|ogg|aac|aiff?|opus|webm|mp4)$/i)?.[0]||".audio");
          await request(path(id,"assets/"+filename),{method:"PUT",headers,body:a.blob});
        }
        entries.push({id:key,name:a.name,path:"assets/"+filename,size:a.blob.size,modified:a.modified||Date.now()});
      }
      const notes=window.workspaceNotes?.get()||"";
      const mixes=window.workspaceMixes?.get()||[];
      const raw=JSON.stringify({format:"simple-daw-workspace",version:1,project:data,range,cycle:enabled,...(notes?{notes}:{}),...(mixes.length?{mixes}:{}),assets:entries},null,2);
      const hash=fresh?"new":Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(lastManifest))),v=>v.toString(16).padStart(2,"0")).join("");
      const manifestHeaders={...headers,"X-Revision":hash};
      if(fresh&&prevId)manifestHeaders["X-Copy-Scripts-From"]=encodeURIComponent(prevId);
      await request(path(id,"project.json"),{method:"PUT",headers:manifestHeaders,body:raw});
      for(const a of entries)Object.assign(assets.get(a.id),{filename:a.path.slice(7),modified:a.modified});
      folder=directory({id,name});lastManifest=raw;
      await window.workspaceDiskSync?.reset(raw);
      if(version===revision){project.name=name;dirty=false;}else markDirty();
      history.replaceState(null,"","/?project="+encodeURIComponent(id));
      if(!auto)notify("Saved to projects/"+id);
    }catch(error){report(error);}
    finally{saving=false;fileStatus();}
  }
  function changed(dir){
    history.replaceState(null,"",dir?.server&&!dir.legacy?"/?project="+encodeURIComponent(dir.id):"/workspace.html");
  }
  async function status(id){
    return (await request(path(id,"status"))).json();
  }
  try{await refresh();}catch{return;}
  window.projectShelf={save,legacy,changed,status};
  $("browse").hidden=$("browseMenu").hidden=false;
  $("browse").onclick=$("browseMenu").onclick=$("refresh").onclick=show;
  $("dismiss").onclick=()=>dialog.close();
  $("external").onclick=()=>{dialog.close();$("openProject").click();};
  $("createProject").onclick=()=>{dialog.close();$("newProject").click();};
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  filter.oninput=drawList;
  filter.onkeydown=e=>{if(e.key==="Enter")list.firstElementChild?.click();};
  document.addEventListener("keydown",e=>{
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="o"){e.preventDefault();show();}
  });
  const id=new URLSearchParams(location.search).get("project");
  const item=items.find(x=>x.id===id);
  if(item)await openItem(item);
  else if(location.pathname==="/")await show();
})();
