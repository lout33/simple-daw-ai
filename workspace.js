"use strict";
const $ = id => document.getElementById(id);
const main = document.querySelector("main");
const C = StudioCore, project = C.blank(), assets = new Map();
const colors = ["#bca6ff","#68dcca","#ffa586","#83bbff","#f69dcd","#e6cf79"];
let ctx, running = false, anchor = 0, position = 0, duration = 0, scale = 1;
let voices = [], animation, dragDepth = 0, noticeTimer;
const side = () => $("count").offsetWidth;
const stamp = time => [Math.floor(time/60), Math.floor(time%60)].map(x => String(x).padStart(2,"0")).join(":");

function notify(message, persistent = false) {
  clearTimeout(noticeTimer);
  $("notice").textContent = message;
  $("notice").hidden = !message;
  if (!persistent) noticeTimer = setTimeout(() => $("notice").hidden = true, 6000);
}

let loop = null, cycle = false, nextCycle = 0, timer;
let selected = null, span = 0, busy = false, gesture = null;
const past = [], future = [];
const seconds = beats => beats * 60 / project.bpm;
const beats = time => time * project.bpm / 60;
const timeAt = e => Math.max(0,(main.scrollLeft + e.clientX - side()) / scale);
function now() {
  if (!running) return position;
  const t = Math.max(position,ctx.currentTime-anchor);
  if (cycle && t >= loop.end) return loop.start + (t-loop.end) % (loop.end-loop.start);
  return Math.min(duration,t);
}
function paintTime() {
  const t = now();
  $("clock").value = stamp(t) + "." + String(Math.floor(t*1000)%1000).padStart(3,"0");
  $("head").style.transform = "translateX(" + t*scale + "px)";
}
function tick() {
  const x = now()*scale;
  if (!cycle && now() >= duration) { stop(0); main.scrollLeft=0; return; }
  paintTime();
  if (!gesture && (x < main.scrollLeft || x > main.scrollLeft + main.clientWidth - side()))
    main.scrollLeft = x - 30;
  animation = requestAnimationFrame(tick);
}
function stop(at = now()) {
  clearInterval(timer);
  cancelAnimationFrame(animation);
  for (const {source, gain} of voices) {
    source.onended=null;
    source.stop();
    source.disconnect();
    gain.disconnect();
  }
  voices = [];
  running = false;
  position = at;
  $("play").classList.remove("on");
  $("play").title = "Reproducir (Espacio)";
  paintTime();
}
function levels() {
  for (const t of project.tracks) $(t.id).classList.toggle("quiet", !C.audible(project,t));
  for (const {track, gain} of voices) {
    const value = C.audible(project,track) ? track.gain * project.master : 0;
    gain.gain.setTargetAtTime(value, ctx.currentTime, .006);
  }
}
// Schedule only the intersection of each clip with this pass through the ruler.
function schedule(from,to,when) {
  for (const track of project.tracks) for (const clip of track.clips) {
    const begin = seconds(clip.start), a = Math.max(begin,from);
    const b = Math.min(to,begin + clip.trimEnd-clip.trimStart);
    if (b<=a) continue;
    const source = ctx.createBufferSource(), gain = ctx.createGain();
    source.buffer = assets.get(clip.assetId).buffer;
    gain.gain.value = C.audible(project,track) ? track.gain * project.master : 0;
    source.connect(gain).connect(ctx.destination);
    source.onended = () => {
      source.disconnect(); gain.disconnect();
      voices = voices.filter(v=>v.source!==source);
    };
    source.start(when+(a-from),clip.trimStart+(a-begin),b-a);
    voices.push({source,gain,track});
  }
}
function queueLoops() {
  const length = loop.end-loop.start;
  const clock = ctx.currentTime;
  if (nextCycle < clock) nextCycle += Math.floor((clock-nextCycle)/length)*length;
  while (nextCycle < clock+1.25) {
    const late = Math.max(0,clock-nextCycle);
    schedule(loop.start+late,loop.end,nextCycle+late);
    nextCycle += length;
  }
}
function start() {
  if (!duration || running) return;
  if (position >= duration) position = 0;
  if (cycle && (position<loop.start || position>=loop.end)) position=loop.start;
  ctx.resume().catch(() => { stop(); notify("No se pudo activar la salida de audio."); });
  const when = ctx.currentTime + .035;
  anchor = when-position;
  schedule(position,cycle ? loop.end : duration,when);
  if (cycle) {
    nextCycle = anchor + loop.end;
    queueLoops();
    timer = setInterval(queueLoops,100);
  }
  running = true;
  $("play").classList.add("on");
  $("play").title = "Pausar (Espacio)";
  tick();
}
function seek(t) {
  const resume = running;
  stop(C.clamp(t,0,duration));
  if (resume) start();
}
function setLoop(range,on,at=now()) {
  const resume = running;
  stop(at);
  loop = range;
  cycle = !!range && on;
  if (cycle && (position<range.start || position>=range.end)) position=range.start;
  paintRange();
  markDirty();
  paintTime();
  if (resume) start();
}
function paintRange(range=loop) {
  $("cycle").setAttribute("aria-pressed",cycle);
  const el=$("range");
  el.hidden=!range;
  if (!range) return;
  el.classList.toggle("off",!cycle && range===loop);
  el.style.left=range.start*scale+"px";
  el.style.width=(range.end-range.start)*scale+"px";
  el.title=range.start.toFixed(3)+" – "+range.end.toFixed(3)+" s · C para alternar";
}
$("cycle").onclick=()=>setLoop(loop || {start:0,end:duration},!cycle);
$("play").onclick = () => running ? stop() : start();
$("home").onclick = () => { seek(cycle?loop.start:0); main.scrollLeft=position*scale; };
document.onkeydown = e => {
  if (gesture) { if(e.key==="Escape") cancelDrag(); return; }
  const mod=e.metaKey||e.ctrlKey, key=e.key.toLowerCase();
  let id;
  if (mod && key==="z") id=e.shiftKey?"redo":"undo";
  else if (mod && key==="d" && selected) id="copy";
  else if (!mod) id=({c:"cycle",s:"cut",home:"home"," ":"play",backspace:"remove",delete:"remove"})[key];
  if (id) { e.preventDefault(); if(!e.repeat) $(id).click(); }
};
// Cache channel peaks once so zoom and resize never scan the full recording.
function peaks(buffer) {
  const bins = Math.min(32000, buffer.length), values = new Float32Array(bins);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < bins; i++) {
      const end = Math.floor((i+1)*data.length/bins);
      let peak = values[i];
      for (let j = Math.floor(i*data.length/bins); j < end; j++) peak = Math.max(peak, Math.abs(data[j]));
      values[i] = peak;
    }
  }
  return values;
}
function draw(canvas, values, color) {
  const w = canvas.width = Math.min(16000, Math.ceil(canvas.clientWidth*devicePixelRatio));
  const h = canvas.height = 148, g = canvas.getContext("2d");
  g.fillStyle = color;
  for (let x = 0; x < w; x++) {
    let v = 0;
    for (let j = Math.floor(x*values.length/w); j < (x+1)*values.length/w && j < values.length; j++)
      v = Math.max(v,values[j]);
    const r = Math.max(1, v*h*.47);
    g.fillRect(x,h/2-r,1,2*r);
  }
}
function layout() {
  const width = Math.max(1,main.clientWidth-side()-16);
  scale = width / (span || 30) * 2**(Number($("level").value)/20);
  $("sheet").style.width = side() + width * 2**(Number($("level").value)/20) + 16 + "px";
  const base = 10**Math.floor(Math.log10(84/scale));
  const step = [1,2,5,10].map(n => n*base).find(n => n*scale >= 83.99);
  $("sheet").style.setProperty("--step", step*scale+"px");
  $("marks").replaceChildren();
  for (let i = 0; i*step*scale < $("ticks").clientWidth-44; i++) {
    const label = document.createElement("span"), t = i*step;
    label.textContent = step < 1 ? +t.toFixed(4)+"s" : stamp(t);
    label.style.left = t*scale+"px";
    $("marks").append(label);
  }
  for(const t of project.tracks) for(const clip of t.clips) {
    const el=$(clip.id), asset=assets.get(clip.assetId);
    el.style.left=side()+seconds(clip.start)*scale+"px";
    el.style.width=Math.max(3,(clip.trimEnd-clip.trimStart)*scale)+"px";
    const ratio=asset.peaks.length/asset.buffer.duration;
    draw(el.querySelector("canvas"),asset.peaks.subarray(Math.floor(clip.trimStart*ratio),Math.ceil(clip.trimEnd*ratio)),t.color);
  }
  paintRange();
  paintTime();
}
function zoom(level, x = C.clamp(now()*scale-main.scrollLeft,0,main.clientWidth-side())) {
  const t = (main.scrollLeft+x)/scale;
  $("level").value = level;
  layout();
  main.scrollLeft = t*scale-x;
}
$("level").oninput = e => zoom(e.target.value);
$("plus").onclick = () => zoom(+$("level").value+10);
$("minus").onclick = () => zoom(+$("level").value-10);
$("fit").onclick = () => {span=duration;zoom(0);};
main.addEventListener("wheel", e => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  zoom(+$("level").value-Math.sign(e.deltaY)*3, Math.max(0,e.clientX-side()));
},{passive:false});
new ResizeObserver(layout).observe(main);

function select(id) {
  selected=id;
  for (const el of document.querySelectorAll(".clip")) el.classList.toggle("selected",el.id===id);
  $("actions").hidden=!id;
}
function render() {
  duration=seconds(C.endBeat(project));
  span=Math.max(span,duration);
  if (!duration) { span=0; loop=null; cycle=false; }
  if (loop && loop.end>duration) {
    if (duration-loop.start>=.05) loop={...loop,end:duration};
    else { loop=null; cycle=false; }
  }
  position=Math.min(position,duration);
  $("rows").replaceChildren();
  project.tracks.forEach(rowFor);
  const n=project.tracks.length;
  $("total").textContent=n===1?"1 pista":n+" pistas";
  $("empty").hidden=!!n;
  $("play").disabled=$("home").disabled=$("head").hidden=!duration;
  $("cycle").disabled=duration<.05;
  $("undo").disabled=!past.length;
  $("redo").disabled=!future.length;
  fileStatus();
  select(selected && $(selected) ? selected : null);
  levels();
  layout();
}
function snapshot() {return {tracks:C.copy(project.tracks),selected,loop,cycle};}
function apply(state) {
  const resume=running;
  stop();
  project.tracks=state.tracks;
  ({selected,loop,cycle}=state);
  render();
  markDirty();
  if(resume) start();
}
function change(operation) {
  if (busy || gesture) return;
  const next=snapshot();
  try {
    operation(next);
    C.validate({...project,tracks:next.tracks});
  } catch(e) {notify(e.message);return;}
  past.push(snapshot());
  if(past.length>80) past.shift();
  future.length=0;
  apply(next);
}
function historyStep(from,to) {
  if(!busy && !gesture && from.length) {to.push(snapshot());apply(from.pop());}
}
$("undo").onclick=()=>historyStep(past,future);
$("redo").onclick=()=>historyStep(future,past);
function clipAction(fn) {
  if(!selected) return;
  change(next=>{
    const result=fn(project,[selected],beats(now()));
    next.tracks=result.project.tracks;
    next.selected=result.created?.[0] || null;
  });
}
$("cut").onclick=()=>clipAction(C.splitClips);
$("copy").onclick=()=>clipAction(C.duplicateClips);
$("remove").onclick=()=>clipAction(C.removeClips);
function newTrack(index) {
  const t=C.track("audio",index+1);
  t.color=colors[index%colors.length];
  return t;
}
$("newTrack").onclick=()=>{
  change(next=>next.tracks.push(newTrack(next.tracks.length)));
  main.scrollTop=main.scrollHeight;
};
function rowFor(t,index) {
  const row=document.createElement("div");
  row.className="row";
  row.id=t.id;
  row.dataset.index=index;
  row.style.setProperty("--c",t.color);
  row.innerHTML='<div class="side"><div class="title"><div class="name"></div><button title="Quitar pista (⌘Z para recuperar)">×</button></div><div class="tools"><button title="Silenciar">M</button><button title="Solo">S</button><input type="range" aria-label="Volumen" min="0" max="1" step=".01"></div></div>';
  const name=row.querySelector(".name");
  name.title=name.textContent=t.name;
  row.querySelector(".title button").onclick=()=>change(next=>next.tracks.splice(index,1));
  row.querySelectorAll(".tools button").forEach((button,i)=>{
    const prop=i?"solo":"mute";
    button.setAttribute("aria-pressed",t[prop]);
    button.onclick=()=>{
      past.push(snapshot()); if(past.length>80) past.shift(); future.length=0;
      $("undo").disabled=false; $("redo").disabled=true;
      t[prop]=!t[prop];
      markDirty();
      button.setAttribute("aria-pressed",t[prop]);
      levels();
    };
  });
  const slider=row.querySelector("input");
  slider.value=t.gain;
  slider.oninput=()=>{t.gain=+slider.value; levels();markDirty();};
  for(const c of t.clips) {
    const el=document.createElement("div");
    el.className="clip"; el.id=c.id;
    el.innerHTML='<div></div><canvas></canvas><i data-edge="start"></i><i data-edge="end"></i>';
    el.querySelector("div").textContent=c.name;
    el.title=c.name+" · "+seconds(c.start).toFixed(3)+" s";
    row.append(el);
  }
  $("rows").append(row);
}
main.onpointerdown=e=>{
  if(e.button!==0 || busy || gesture || e.target.closest(".side,button") || !duration || e.clientX<side()) return;
  const el=e.target.closest(".clip"), ruler=e.target.closest("#ticks");
  const row=e.target.closest(".row"), index=Number(row?.dataset.index);
  const clip=el && project.tracks[index].clips.find(c=>c.id===el.id);
  if(el) select(el.id);
  else if(!ruler) select(null);
  gesture={x:e.clientX,y:e.clientY,id:e.pointerId,el,index,clip,ruler,edge:e.target.dataset.edge,
    moveRange:e.target.closest("#range") && !e.shiftKey, at:timeAt(e),scroll:main.scrollLeft};
  main.setPointerCapture(e.pointerId);
  e.preventDefault();
};
main.onpointermove=e=>{
  const g=gesture;
  if(!g || e.pointerId!==g.id) return;
  if(!g.drag && Math.hypot(e.clientX-g.x,e.clientY-g.y)<4) return;
  g.drag=true;
  const delta=(e.clientX-g.x+main.scrollLeft-g.scroll)/scale;
  if(g.ruler && duration>=.05) {
    const t=C.clamp(timeAt(e),0,duration);
    let start=Math.min(g.at,t),end=Math.min(duration,Math.max(g.at,t));
    if(g.edge==="start") {start=Math.min(t,loop.end-.05); end=loop.end;}
    else if(g.edge==="end") {end=Math.max(t,loop.start+.05);start=loop.start;}
    else if(g.moveRange) {
      const d=C.clamp(delta,-loop.start,duration-loop.end);
      start=loop.start+d;end=loop.end+d;
    }
    start=C.clamp(start,0,duration-.05);
    g.range={start,end:Math.max(start+.05,end)};
    paintRange(g.range);
  }
  if(!g.clip) return;
  const c=g.clip, begin=seconds(c.start), length=c.trimEnd-c.trimStart;
  let x=delta,dy=0;
  if(g.edge) {
    const left=g.edge==="start";
    x=left?C.clamp(x,-Math.min(begin,c.trimStart),length-.01):
      C.clamp(x,.01-length,assets.get(c.assetId).buffer.duration-c.trimEnd);
    g.el.style.width=Math.max(3,(length+(left?-x:x))*scale)+"px";
    g.delta=x;
    if(!left)x=0;
  } else {
    const h=$(project.tracks[g.index].id).offsetHeight;
    const target=Math.floor((e.clientY-$("rows").getBoundingClientRect().top)/h);
    g.shift=C.clamp(target,0,project.tracks.length-1)-g.index;
    dy=g.shift*h;
    g.delta=x=Math.max(-begin,x);
  }
  g.el.classList.add("drag");
  g.el.style.transform="translate("+x*scale+"px,"+dy+"px)";
};
function cancelDrag(){
  const g=gesture;
  gesture=null;
  if(g) main.releasePointerCapture(g.id);
  if(g?.el){g.el.classList.remove("drag");g.el.style.transform="";}
  layout();
}
main.onpointercancel=cancelDrag;
main.onpointerup=e=>{
  const g=gesture;
  if(!g || e.pointerId!==g.id) return;
  cancelDrag();
  if(g.range) return setLoop(g.range,true,g.range.start);
  if(!g.drag || !g.clip) {
    const at=Math.min(timeAt(e),duration);
    if(cycle && (at<loop.start || at>=loop.end)) setLoop(loop,false,at);
    else seek(at);
    return;
  }
  change(next=>{
    if(!g.edge) {
      next.tracks=C.moveClips(project,[g.clip.id],beats(g.delta),g.shift).project.tracks;
      return;
    }
    const clip=next.tracks[g.index].clips.find(c=>c.id===g.clip.id);
    if(g.edge==="start") {
      clip.start=Math.max(0,clip.start+beats(g.delta));
      clip.trimStart=Math.max(0,clip.trimStart+g.delta);
    } else clip.trimEnd+=g.delta;
  });
};
async function load(files,target) {
  if(!files.length || busy || gesture) return;
  busy=true;
  $("add").disabled=true;
  const failed=[],loaded=[];
  try {
    ctx ||=new AudioContext();
    for(const file of files) {
      notify("Abriendo "+file.name,true);
      try {
        const bytes=await file.arrayBuffer();
        const blob=new Blob([bytes],{type:file.type});
        const buffer=await ctx.decodeAudioData(bytes);
        if(buffer.duration<.01 || buffer.duration>600) throw Error("duración entre 0.01 y 600 s");
        const id=C.uid(),name=file.name.slice(0,200);
        loaded.push({id,name,blob,buffer,peaks:peaks(buffer)});
      } catch(err){failed.push(file.name+" ("+err.message+")");}
    }
    busy=false;
    notify(failed.join(", "));
    if(loaded.length) change(next=>{
      for(const asset of loaded) {
        const t=next.tracks.find(t=>t.id===target && !t.clips.length) || newTrack(next.tracks.length);
        if(!next.tracks.includes(t)) next.tracks.push(t);
        t.name=asset.name.replace(/\.[^.]+$/,"")||asset.name;
        const clip={id:C.uid(),assetId:asset.id,name:asset.name,start:0,trimStart:0,trimEnd:asset.buffer.duration};
        t.clips.push(clip);
        next.selected=clip.id;
      }
      C.validate({...project,tracks:next.tracks});
      for(const a of loaded) assets.set(a.id,a);
    });
  } finally {busy=false;$("add").disabled=false;}
}
$("add").onclick = $("empty").onclick = () => $("files").click();
$("files").onchange = e => { load([...e.target.files]); e.target.value = ""; };
document.ondragenter = e => { e.preventDefault(); dragDepth++; document.body.classList.add("drop"); };
document.ondragover = e => e.preventDefault();
document.ondragleave = () => { if (--dragDepth <= 0) document.body.classList.remove("drop"); };
document.ondrop = e => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("drop");
  load([...e.dataTransfer.files],e.target.closest(".row")?.id);
};
window.onbeforeunload = e => { if (dirty || saving) { e.preventDefault(); e.returnValue = true; } };
for (let i = -26; i <= 26; i++) {
  const h = 1 + Math.exp(-i*i/180)*(8+32*Math.cos(i*.81)**2);
  const line = document.createElementNS("http://www.w3.org/2000/svg","path");
  line.setAttribute("d","M"+(140+i*5)+" "+(45-h)+"v"+(h*2));
  line.setAttribute("opacity",1-Math.abs(i)/31);
  $("wave").append(line);
}
