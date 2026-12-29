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

let loop = null, cycle = false, nextCycle = 0, timer, midiPending = [];
let activeTrack = null, selected = null, selectedIds = [], span = 0, busy = false, gesture = null;
const past = [], future = [];
const seconds = beats => beats * 60 / project.bpm;
const beats = time => time * project.bpm / 60;
const isAudioTrack = t => t?.kind === "audio";
const isMidiTrack = t => t?.kind === "piano" || t?.kind === "drums";
const clipDurationSec = (c, t) => isAudioTrack(t) ? (c.trimEnd - c.trimStart) : seconds(c.length);
const isMidiFile = f => /\.midi?$/i.test(f.name) || /^(audio\/(x-)?midi|application\/x-midi)$/i.test(f.type);
const timeAt = e => Math.max(0,(main.scrollLeft + e.clientX - side()) / scale);
function now() {
  if (!running) return position;
  const t = Math.max(position,ctx.currentTime-anchor);
  if (cycle && t >= loop.end) return loop.start + (t-loop.end) % (loop.end-loop.start);
  return cycle?t:Math.min(duration,t);
}
function paintTime() {
  const t = now();
  $("clock").value = stamp(t) + "." + String(Math.floor(t*1000)%1000).padStart(3,"0");
  $("head").style.transform = "translateX(" + t*scale + "px)";
  window.workspaceMidi?.paintPlayhead?.();
}
let followPlayhead = true, expectedScrollLeft = null, lastScrollLeft = 0;
function autoScrollX(left) {
  const maxScroll = Math.max(0, main.scrollWidth - main.clientWidth);
  const clamped = C.clamp(Math.round(left), 0, maxScroll);
  if (Math.abs(main.scrollLeft - clamped) < 1) return;
  expectedScrollLeft = clamped;
  main.scrollLeft = clamped;
  lastScrollLeft = main.scrollLeft;
}
main.addEventListener("scroll", () => {
  const cur = main.scrollLeft;
  const movedX = Math.abs(cur - lastScrollLeft) > 0.5;
  lastScrollLeft = cur;
  if (expectedScrollLeft !== null && Math.abs(cur - expectedScrollLeft) <= 2) {
    expectedScrollLeft = null;
    return;
  }
  expectedScrollLeft = null;
  if ((running || recording) && movedX) followPlayhead = false;
}, { passive: true });
main.addEventListener("wheel", e => {
  if ((running || recording) && !e.ctrlKey && !e.metaKey &&
      (Math.abs(e.deltaX) > 0 || (e.shiftKey && Math.abs(e.deltaY) > 0))) {
    followPlayhead = false;
  }
}, { passive: true });
function tick() {
  const x = now()*scale;
  if (!cycle && now() >= duration) {
    const shouldReset = followPlayhead;
    stop(0);
    if (shouldReset) autoScrollX(0);
    return;
  }
  paintTime();
  if (followPlayhead && !gesture && (x < main.scrollLeft || x > main.scrollLeft + main.clientWidth - side()))
    autoScrollX(x - 30);
  animation = requestAnimationFrame(tick);
}
function stop(at = now()) {
  clearInterval(timer);
  midiPending = [];
  cancelAnimationFrame(animation);
  window.workspaceMidi?.stopPreview?.();
  for (const {source, gain, pan} of voices) {
    source.onended=null;
    try {source.stop();} catch {}
    source.disconnect();
    gain.disconnect();
    pan?.disconnect();
  }
  voices = [];
  running = false;
  position = at;
  $("play").classList.remove("on");
  $("play").title = "Play (Space)";
  paintTime();
}
function levels() {
  for (const t of project.tracks) $(t.id).classList.toggle("quiet", !C.audible(project,t));
  for (const {track, gain,pan} of voices) {
    pan.pan.setTargetAtTime(track.pan || 0,ctx.currentTime,.006);
    const value = C.audible(project,track) ? track.gain * project.master : 0;
    gain.gain.setTargetAtTime(value, ctx.currentTime, .006);
  }
  window.workspaceMixes?.sync();
}
// Quantize both boundaries independently on the output clock. A duration
// rounded separately can make adjoining slices play the same sample twice.
function playSlice(source,rate,start,end,offset) {
  const a=Math.round(start*rate), b=Math.round(end*rate);
  if(b<=a){source.disconnect();return false;}
  source.start(a/rate,Math.round(offset*source.buffer.sampleRate)/source.buffer.sampleRate);
  source.stop(b/rate);
  return true;
}
// Same stereo path for playback, cycle backing and WAV. Upmix mono before
// panning so a centred mic keeps its original level in both channels.
function trackPan(engine,track,destination){
  const pan=engine.createStereoPanner();
  pan.channelCountMode="explicit";
  pan.pan.value=track.pan || 0;
  pan.connect(destination);
  return pan;
}
function clipEnvelope(c){
  const length=c.trimEnd-c.trimStart,fi=c.fadeIn||0,fo=c.fadeOut||0;
  const left=c.fadeInOffset||0,right=c.fadeOutOffset||0;
  const scale=10**((c.gainDb||0)/20);
  const value=x=>scale*Math.max(0,Math.min(1,fi?(x+left)/fi:1,fo?(length-x+right)/fo:1));
  const corners=[fi-left,length-fo+right];
  if(fi && fo && corners[0]>corners[1])corners.splice(0,2,(fi*(length+right)-fo*left)/(fi+fo));
  return {value,corners:[...corners.filter(x=>x>0 && x<length),length]};
}
function automateClip(param,c,when,offset){
  const env=clipEnvelope(c);
  param.cancelScheduledValues(when);
  param.setValueAtTime(env.value(offset),when);
  for(const x of env.corners)if(x>offset && x<=c.trimEnd-c.trimStart)
    param.linearRampToValueAtTime(env.value(x),when+(x-offset));
}
function clipNode(engine,c,source,target,when,offset){
  const node=engine.createGain();
  automateClip(node.gain,c,when,offset);
  let tail=source;
  const fx=c.voiceEdit;
  if(fx){
    if(fx.lowCut){
      const filter=engine.createBiquadFilter();
      filter.type="highpass";
      filter.frequency.value=fx.lowCut;
      filter.Q.value=0;
      tail=tail.connect(filter);
    }
    if(fx.presenceDb){
      const filter=engine.createBiquadFilter();
      filter.type="peaking";
      filter.frequency.value=3000;
      filter.gain.value=fx.presenceDb;
      tail=tail.connect(filter);
    }
    const level=engine.createGain();
    level.gain.value=10**(fx.levelDb/20);
    tail=tail.connect(level);
  }
  tail.connect(node).connect(target);
  return node;
}
function scheduleMidiRange(from,to,when,exclude=null,only=null) {
  for (const track of project.tracks) {
    if (!isMidiTrack(track) || track.id===exclude || (only && track.id!==only)) continue;
    for (const clip of track.clips) {
      if (!clip.notes.length) continue;
      const begin = seconds(clip.start), a = Math.max(begin,from);
      const b = Math.min(to,begin + seconds(clip.length));
      if (b<=a) continue;
      const samples = C.synth(clip,track.kind,project.bpm,ctx.sampleRate,{start:a-begin,end:b-begin});
      if (!samples.length) continue;
      const buffer = ctx.createBuffer(1,samples.length,ctx.sampleRate);
      buffer.copyToChannel(samples,0);
      const source = ctx.createBufferSource(), gain = ctx.createGain();
      source.buffer = buffer;
      gain.gain.value = C.audible(project,track) ? track.gain * project.master : 0;
      const pan = trackPan(ctx,track,listenBus());
      source.connect(gain).connect(pan);
      const at = Math.round((when+a-from)*ctx.sampleRate)/ctx.sampleRate;
      source.onended = () => {
        source.disconnect(); gain.disconnect(); pan.disconnect();
        voices = voices.filter(v=>v.source!==source);
      };
      source.start(at);
      voices.push({source,gain,track,pan,clip});
    }
  }
}
function pumpMidi() {
  if (!ctx || !midiPending.length) return;
  const horizon = ctx.currentTime + 3.0;
  for (let i = midiPending.length - 1; i >= 0; i--) {
    const job = midiPending[i];
    while (job.cursor < job.to) {
      const whenAtCursor = job.baseWhen + (job.cursor - job.from);
      if (whenAtCursor >= horizon) break;
      const nextEnd = Math.min(job.to, job.cursor + 2.5);
      scheduleMidiRange(job.cursor, nextEnd, whenAtCursor, job.exclude, job.only);
      job.cursor = nextEnd;
    }
    if (job.cursor >= job.to) midiPending.splice(i, 1);
  }
}
// Schedule only the intersection of each clip with this pass through the ruler.
function schedule(from,to,when,exclude=null,only=null) {
  let hasMidi = false;
  for (const track of project.tracks) {
    if(track.id===exclude || (only && track.id!==only))continue;
    if(!isAudioTrack(track)){
      if(track.clips.some(c=>c.notes.length && seconds(c.start)<to && seconds(c.start+c.length)>from)) hasMidi=true;
      continue;
    }
    for (const clip of track.clips) {
      const begin = seconds(clip.start), a = Math.max(begin,from);
      const b = Math.min(to,begin + clip.trimEnd-clip.trimStart);
      if (b<=a) continue;
      const source = ctx.createBufferSource(), gain = ctx.createGain();
      source.buffer = assets.get(clip.assetId).buffer;
      gain.gain.value = C.audible(project,track) ? track.gain * project.master : 0;
      const pan=trackPan(ctx,track,listenBus());
      gain.connect(pan);
      const at=Math.round((when+a-from)*ctx.sampleRate)/ctx.sampleRate;
      const region=clipNode(ctx,clip,source,gain,at,a-begin);
      source.onended = () => {
        source.disconnect(); gain.disconnect();
        voices = voices.filter(v=>v.source!==source);
      };
      if(!playSlice(source,ctx.sampleRate,when+(a-from),when+(b-from),clip.trimStart+(a-begin))){gain.disconnect();continue;}
      voices.push({source,gain,track,pan,clip,region,at,offset:a-begin});
    }
  }
  if (hasMidi) {
    midiPending.push({from,to,cursor:from,baseWhen:when,exclude,only});
    pumpMidi();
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
function start(fromCycleStart = false) {
  if (!duration || running) return;
  window.workspaceMidi?.stopPreview?.();
  if (position >= duration) position = 0;
  if (cycle && (fromCycleStart || position<loop.start || position>=loop.end)) {
    position=loop.start;
    paintTime();
  }
  const viewW = Math.max(0, main.clientWidth - side());
  const startX = position * scale;
  followPlayhead = startX >= main.scrollLeft - 2 && startX <= main.scrollLeft + viewW + 2;
  ctx.resume().catch(() => { stop(); notify("Could not start audio output."); });
  const when = ctx.currentTime + .035;
  anchor = when-position;
  schedule(position,cycle ? loop.end : duration,when);
  if (cycle) {
    nextCycle = anchor + loop.end;
    queueLoops();
    timer = setInterval(() => { queueLoops(); pumpMidi(); }, 100);
  } else if (midiPending.length) {
    timer = setInterval(pumpMidi, 100);
  }
  running = true;
  $("play").classList.add("on");
  $("play").title = "Pause (Space)";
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
  $("cycle").disabled=!loop && duration<.05;
  $("cycle").setAttribute("aria-pressed",cycle);
  recordHint();
  const el=$("range");
  el.hidden=!range;
  if (!range) { window.workspaceMidi?.paintRuler?.(range); return; }
  el.classList.toggle("off",!cycle && range===loop);
  el.style.left=range.start*scale+"px";
  el.style.width=(range.end-range.start)*scale+"px";
  el.title=range.start.toFixed(3)+" – "+range.end.toFixed(3)+" s · C to toggle";
  window.workspaceMidi?.paintRuler?.(range);
}
$("cycle").onclick=()=>setLoop(loop || {start:0,end:duration},!cycle);
$("play").onclick = () => running ? stop() : start(true);
$("home").onclick = () => { const target = cycle ? loop.start : 0; followPlayhead = true; autoScrollX(target * scale); seek(target); };
document.onkeydown = e => {
  if ($("library")?.open || $("review").open) return;
  if (!recording && e.target?.matches?.("textarea,input:not([type=range]),[contenteditable]")) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  if(e.target?.tagName==="SELECT" && e.key!==" " && e.key!=="Escape")return;
  if(e.key==="Escape" && !$("passes").hidden && !gesture){
    closePasses();
    return;
  }
  if(e.key==="Escape" && !$("midiPane")?.hidden && !gesture){
    if(window.workspaceMidi?.handleEscape?.()) return;
  }
  if((e.key==="Backspace" || e.key==="Delete") && e.target?.closest?.("#midiPane")){
    e.preventDefault();
    window.workspaceMidi?.deleteSelectedNote?.();
    return;
  }
  if (recording || (e.code==="KeyR" && !e.metaKey && !e.ctrlKey && !e.altKey)) {
    if (["KeyR","Space","Escape"].includes(e.code)) {
      e.preventDefault();
      if (!e.repeat) toggleRecord(e.code==="Escape");
    }
    return;
  }
  if(e.target?.matches?.(".track-edit") || $("clipPanel")?.matches(":popover-open") && e.key==="Escape")return;
  if (gesture) { if(e.key==="Escape") cancelDrag(); return; }
  const mod=e.metaKey||e.ctrlKey, key=e.key.toLowerCase();
  if(!mod && !$("menu").matches(":popover-open") && activeTrack && !e.target.matches?.("input,textarea,select,[contenteditable]")){
    if(e.altKey && ["arrowup","arrowdown"].includes(key)){
      e.preventDefault();
      moveTrack(activeTrack,project.tracks.findIndex(t=>t.id===activeTrack)+(key==="arrowup"?-1:1));
      return;
    }
    if(key==="f2"){e.preventDefault();renameTrack(activeTrack);return;}
  }
  if (!mod && !e.altKey && !$("menu").matches(":popover-open")) {
    if (key==="escape") { select(null,null); return; }
    if ((key==="arrowup" || key==="arrowdown") && project.tracks.length &&
        !e.target.matches?.("input,textarea,select,[contenteditable]")) {
      e.preventDefault();
      const i=project.tracks.findIndex(t=>t.id===activeTrack);
      const down=key==="arrowdown", last=project.tracks.length-1;
      const index=i<0 ? (down?0:last) : C.clamp(i+(down?1:-1),0,last);
      select(null,project.tracks[index].id);
      $(activeTrack).scrollIntoView({block:"nearest",inline:"nearest"});
      return;
    }
  }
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
function draw(canvas, values, color, clip, cssWidth) {
  const env=clip && clipEnvelope(clip);
  const displayW = cssWidth || canvas.clientWidth;
  const w = canvas.width = Math.max(1, Math.min(16000, Math.ceil(displayW*devicePixelRatio)));
  const h = canvas.height = 148, g = canvas.getContext("2d");
  g.fillStyle = color;
  for (let x = 0; x < w; x++) {
    let v = 0;
    for (let j = Math.floor(x*values.length/w); j < (x+1)*values.length/w && j < values.length; j++)
      v = Math.max(v,values[j]);
    if(env)v*=env.value(x/w*(clip.trimEnd-clip.trimStart));
    const r = Math.max(1, v*h*.47);
    g.fillRect(x,h/2-r,1,2*r);
  }
}
function layout() {
  const width = Math.max(1,main.clientWidth-side()-16);
  const control=$("level"), factor=2**(Number(control.value)/20);
  scale = width / (span || 30) * factor;
  // Keep all lanes full width when the audio takes up only part of the ruler.
  $("sheet").style.width = side() + width * Math.max(1,factor) + 16 + "px";
  control.title=Math.round(factor*1000)/10+"%";
  control.setAttribute("aria-valuetext",control.title);
  $("minus").disabled=control.value===control.min;
  $("plus").disabled=control.value===control.max;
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
    const el=$(clip.id);
    el.style.left=side()+seconds(clip.start)*scale+"px";
    if(!isAudioTrack(t)){
      const width=Math.max(6,seconds(clip.length)*scale);
      el.style.width=width+"px";
      const count=clip.notes.length;
      el.querySelector(".clip-name").textContent=clip.name+(count?" · "+count+(count===1?" note":" notes"):" · empty");
      el.title=clip.name+" · "+seconds(clip.start).toFixed(3)+" s · "+clip.length+" beats";
      window.workspaceMidi?.drawMiniature?.(el.querySelector("canvas"),t,clip,width);
      continue;
    }
    const asset=assets.get(clip.assetId);
    const width=Math.max(3,(clip.trimEnd-clip.trimStart)*scale);
    el.style.width=width+"px";
    const db=clip.gainDb;
    el.querySelector(".clip-name").textContent=(db?(db>0?"+":"")+db+" dB · ":"")+clip.name;
    if(clip.takes){
      el.classList.toggle("tiny-take",width<58);
      el.classList.toggle("align-end",seconds(clip.start)*scale+90>$("sheet").clientWidth-side());
    }
    const ratio=asset.peaks.length/asset.buffer.duration;
    draw(el.querySelector("canvas"),asset.peaks.subarray(Math.floor(clip.trimStart*ratio),Math.ceil(clip.trimEnd*ratio)),t.color,clip);
  }
  paintRange();
  paintTime();
}
function zoom(level, x = C.clamp(now()*scale-main.scrollLeft,0,main.clientWidth-side())) {
  const t = (main.scrollLeft+x)/scale;
  $("level").value = level;
  layout();
  autoScrollX(t*scale-x);
}
$("level").oninput = e => zoom(e.target.value);
$("plus").onclick = () => zoom(+$("level").value+10);
$("minus").onclick = () => zoom(+$("level").value-10);
$("fit").onclick = () => {span=Math.max(duration,loop?.end||0);zoom(0);};
main.addEventListener("wheel", e => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  zoom(+$("level").value-Math.sign(e.deltaY)*3, Math.max(0,e.clientX-side()));
},{passive:false});
const SIDE_DEFAULT = 194, SIDE_MIN = 110, SIDE_MAX = 480;
let preferredSide = SIDE_DEFAULT;
function sideLimit() {
  const avail = main.clientWidth || window.innerWidth;
  return Math.min(SIDE_MAX, Math.max(220, Math.round(avail * .55)));
}
function applySideWidth(width, persist = false) {
  const limit = sideLimit();
  const w = C.clamp(Math.round(width), SIDE_MIN, limit);
  document.documentElement.style.setProperty("--side", w + "px");
  document.body.classList.toggle("side-narrow", w < 160);
  document.body.classList.toggle("side-tight", w < 135);
  const resizer = $("sideResize");
  if (resizer) {
    resizer.setAttribute("aria-valuenow", String(w));
    resizer.setAttribute("aria-valuemax", String(limit));
  }
  if (persist) {
    preferredSide = w;
    try { localStorage.setItem("simple-daw-side-width", String(w)); } catch {}
  }
  return w;
}
try {
  const savedSide = Number(localStorage.getItem("simple-daw-side-width"));
  if (savedSide >= SIDE_MIN && savedSide <= SIDE_MAX) {
    preferredSide = savedSide;
    applySideWidth(savedSide, false);
  }
} catch {}
if ($("sideResize")) {
  const resizer = $("sideResize");
  let sideFrame = 0;
  resizer.onpointerdown = e => {
    if (e.button !== 0 || busy || gesture || recording) return;
    e.preventDefault();
    document.body.classList.add("resizing-side");
    const startX = e.clientX, startW = side();
    const move = ev => {
      applySideWidth(startW + (ev.clientX - startX), true);
      if (!sideFrame) sideFrame = requestAnimationFrame(() => { sideFrame = 0; layout(); });
    };
    const finish = () => {
      document.body.classList.remove("resizing-side");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
      if (sideFrame) { cancelAnimationFrame(sideFrame); sideFrame = 0; }
      layout();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
  };
  resizer.ondblclick = () => {
    if (busy || gesture || recording) return;
    applySideWidth(SIDE_DEFAULT, true);
    layout();
  };
}
new ResizeObserver(() => {
  if (document.documentElement.style.getPropertyValue("--side")) applySideWidth(preferredSide, false);
  layout();
}).observe(main);

// Clip edits always follow the clip's owner. Selecting a track alone never
// selects its contents or changes which tracks can be heard.
function select(id, trackId=activeTrack) {
  selectMany(id ? [id] : [],trackId);
}
function selectMany(ids,trackId=activeTrack) {
  const owners=new Map();
  for(const t of project.tracks) for(const c of t.clips) owners.set(c.id,t);
  const group=new Set(ids.filter(id=>owners.has(id)));
  selectedIds=[...group];
  selected=selectedIds.at(-1) ?? null;
  const owner=owners.get(selected);
  activeTrack=owner?.id ?? project.tracks.find(t=>t.id===trackId)?.id ?? null;
  for (const row of $("rows").children) {
    const active=row.id===activeTrack;
    row.classList.toggle("active-track",active);
    const name=row.querySelector(".name");
    if(name)name.setAttribute("aria-pressed",String(active));
    for(const el of row.querySelectorAll(".clip")) el.classList.toggle("selected",group.has(el.id));
  }
  $("actions").hidden=!selected;
  const selectedList=project.tracks.flatMap(t=>t.clips.filter(c=>group.has(c.id)).map(c=>({t,c})));
  const allAudio=selectedList.length>0 && selectedList.every(x=>isAudioTrack(x.t));
  const single=selectedList.length===1 ? selectedList[0] : null;
  const singleMidi=Boolean(single && isMidiTrack(single.t));
  const singlePiano=Boolean(single && single.t.kind==="piano");
  const canJoinMidi=selectedList.length>=2 && selectedList.every(x=>isMidiTrack(x.t)) &&
    C.joinPlan(project,selectedIds).some(p=>p.direct && p.kind!=="audio");
  $("clipAudio").hidden=!allAudio;
  if($("editMidi")){
    $("editMidi").hidden=!singleMidi;
    $("editMidi").setAttribute("aria-expanded",String(Boolean(singleMidi && !$("midiPane").hidden)));
  }
  if($("exportMidi")) $("exportMidi").hidden=!singlePiano;
  if($("joinClips")) $("joinClips").hidden=!canJoinMidi;
  if($("midiPane") && !$("midiPane").hidden){
    if(singleMidi) window.workspaceMidi?.sync?.();
    else window.workspaceMidi?.close?.();
  }
  const current=group.size===1 && owner?.clips.find(c=>c.id===selected);
  $("comparePasses").hidden=!current?.takes;
  if(!$("passes").hidden){
    if(current?.takes)showPasses(current);
    else closePasses();
  }
  if($("clipPanel")?.matches(":popover-open"))$("clipPanel").hidePopover();
  $("recoverAudio").hidden=group.size!==1 || !owner?.clips.find(c=>c.id===selected)?.previous?.length;
  recordHint();
}
function render() {
  duration=seconds(C.endBeat(project));
  if(span && duration>span && +$("level").value<0) {
    // Keep the same seconds per pixel when moving into exposed empty space.
    $("level").value=Math.min(0,+$("level").value+20*Math.log2(duration/span));
  }
  span=Math.max(span,duration);
  if (!duration) span=0;
  if(loop)span=Math.max(span,loop.end);
  position=Math.min(position,cycle?loop.end:duration);
  $("rows").replaceChildren();
  project.tracks.forEach(rowFor);
  const n=project.tracks.length;
  $("total").textContent=n===1?"1 track":n+" tracks";
  $("empty").hidden=!!n;
  if($("emptyActions"))$("emptyActions").hidden=!!n;
  if($("bpm"))$("bpm").value=String(+project.bpm.toFixed(2));
  $("play").disabled=$("home").disabled=$("head").hidden=!duration;
  $("cycle").disabled=duration<.05;
  $("undo").disabled=!past.length;
  $("redo").disabled=!future.length;
  fileStatus();
  selectMany(selectedIds);
  levels();
  layout();
  window.workspaceMidi?.sync?.();
}
function snapshot() {return {name:project.name,bpm:project.bpm,master:project.master,tracks:C.copy(project.tracks),selectedIds:[...selectedIds],activeTrack,loop,cycle};}
function apply(state) {
  const resume=running;
  stop();
  if(state.name!==undefined)project.name=state.name;
  if(state.bpm!==undefined)project.bpm=state.bpm;
  if(state.master!==undefined)project.master=state.master;
  project.tracks=state.tracks;
  ({selectedIds,activeTrack,loop,cycle}=state);
  render();
  markDirty();
  if(resume) start();
}
function change(operation) {
  if (busy || gesture) return;
  const next=snapshot();
  try {
    operation(next);
    C.validate({...project,name:next.name,bpm:next.bpm,master:next.master,tracks:next.tracks});
  } catch(e) {notify(e.message);return;}
  rememberEdit();
  apply(next);
}
function rememberEdit(){
  past.push(snapshot());
  if(past.length>80)past.shift();
  future.length=0;
  $("undo").disabled=false;
  $("redo").disabled=true;
}
function historyStep(from,to) {
  if(!busy && !gesture && from.length) {to.push(snapshot());apply(from.pop());}
}
$("undo").onclick=()=>historyStep(past,future);
$("redo").onclick=()=>historyStep(future,past);
function clipAction(fn) {
  if(!selected) return;
  change(next=>{
    const result=fn(project,selectedIds,beats(now()));
    if(fn===C.splitClips) {
      const ends=new Map(project.tracks.flatMap(t=>t.clips.map(c=>[c.id,c.trimEnd])));
      for(const track of result.project.tracks)for(const c of track.clips) {
        if(c.takes && ends.has(c.id) && c.trimEnd!==ends.get(c.id))delete c.takes.restoreEnd;
      }
    }
    next.tracks=result.project.tracks;
    next.selectedIds=result.created || [];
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
  change(next=>{
    const track=newTrack(next.tracks.length);
    next.tracks.push(track);
    next.activeTrack=track.id;
    next.selectedIds=[];
  });
  main.scrollTop=main.scrollHeight;
};
// Keep live track objects attached to their playing voices during a reorder.
function moveTrack(id,to){
  const tracks=project.tracks,from=tracks.findIndex(t=>t.id===id);
  if(busy || gesture || from<0 || from===to || to<0 || to>=tracks.length)return;
  rememberEdit();
  tracks.splice(to,0,tracks.splice(from,1)[0]);
  render();
  markDirty();
  $(id).scrollIntoView({block:"nearest",inline:"nearest"});
}
function renameTrack(id){
  const t=project.tracks.find(t=>t.id===id);
  if(!t || busy || gesture)return;
  const name=$(id).querySelector(".name");
  if(!name)return;
  const edit=document.createElement("input");
  edit.className="track-edit";
  edit.setAttribute("aria-label","Track name");
  edit.maxLength=200;
  edit.value=t.name;
  name.hidden=true;
  name.after(edit);
  edit.onkeydown=e=>{
    e.stopPropagation();
    if(e.key==="Escape")edit.value=t.name;
    if(!e.isComposing && ["Escape","Enter"].includes(e.key)){e.preventDefault();edit.blur();}
  };
  edit.onblur=()=>{
    const value=edit.value.trim();
    edit.remove();
    name.hidden=false;
    if(!value || value===t.name || !name.isConnected)return;
    rememberEdit();
    t.name=value;
    labelTrack(name,t);
    recordHint();
    markDirty();
  };
  edit.focus();
  edit.select();
}
function labelTrack(name,t){
  name.textContent=t.name;
  name.title=t.name+" · Drag to reorder · Double-click to rename";
  name.setAttribute("aria-label","Select track "+t.name);
}
function trackTarget(g){
  const rows=$("rows"),h=g.row.offsetHeight;
  // Follow the centre of the dragged row even when grabbed near its top.
  const delta=g.yNow-g.y+main.scrollTop-g.top;
  g.to=C.clamp(g.index+Math.round(delta/h),0,rows.childElementCount-1);
  const slot=g.to>g.index?g.to+1:g.to;
  g.marker.style.top=rows.offsetTop+slot*h+"px";
  g.marker.hidden=g.to===g.index;
}
function scrollTracks(g){
  const rect=main.getBoundingClientRect();
  const dy=g.yNow<rect.top+$("scale").offsetHeight+24?-9:g.yNow>rect.bottom-24?9:0;
  if(dy){main.scrollTop+=dy;trackTarget(g);}
  g.frame=requestAnimationFrame(()=>scrollTracks(g));
}
function rowFor(t,index) {
  const row=document.createElement("div");
  row.className="row";
  row.id=t.id;
  row.dataset.index=index;
  row.dataset.kind=t.kind;
  row.style.setProperty("--c",t.color);
  row.innerHTML='<div class="side"><div class="title"><button class="name" type="button" aria-pressed="false"></button><button class="remove-track" title="Remove track (⌘Z to undo)">×</button></div><div class="tools"><button title="Mute">M</button><button title="Solo">S</button><input type="range" aria-label="Volume" min="0" max="1" step=".01"></div></div>';
  const name=row.querySelector(".name");
  labelTrack(name,t);
  if(!isAudioTrack(t)){
    const kindTag=document.createElement("span");
    kindTag.className="track-kind";
    kindTag.textContent=t.kind==="drums"?"DRUMS":"MIDI";
    row.querySelector(".remove-track").before(kindTag);
    row.ondblclick=e=>{
      if(busy || gesture || recording || e.target.closest(".side,.clip"))return;
      const beat=Math.max(0,Math.round(beats(timeAt(e))*4)/4);
      const maxStart=Math.max(0,Math.floor((beats(600)-.25)*4)/4);
      const r=C.region(t.kind,Math.min(beat,maxStart));
      if(seconds(r.start+r.length)>600)r.length=Math.max(.25,Math.floor((beats(600)-r.start)*4)/4);
      change(next=>{
        const target=next.tracks.find(x=>x.id===t.id);
        target.clips.push(r);
        target.clips.sort((a,b)=>a.start-b.start);
        next.activeTrack=t.id;
        next.selectedIds=[r.id];
      });
      window.workspaceMidi?.open?.();
    };
  }
  name.ondblclick=()=>{if(!busy && !gesture){select(null,t.id);renameTrack(t.id);}};
  name.onpointerdown=e=>{
    if(busy || gesture || e.button!==0 || project.tracks.length<2)return;
    gesture={row,index,id:e.pointerId,y:e.clientY,top:main.scrollTop};
    name.setPointerCapture(e.pointerId);
  };
  row.querySelector(".side").onclick=e=>{
    if(gesture || busy || (e.target.closest("button,input") && !e.target.closest(".name")))return;
    select(null,activeTrack===t.id ? null : t.id);
  };
  row.querySelector(".remove-track").onclick=()=>change(next=>next.tracks.splice(index,1));
  row.querySelectorAll(".tools button").forEach((button,i)=>{
    const prop=i?"solo":"mute";
    button.setAttribute("aria-pressed",t[prop]);
    button.onclick=()=>{
      if(busy || gesture)return;
      rememberEdit();
      t[prop]=!t[prop];
      markDirty();
      button.setAttribute("aria-pressed",t[prop]);
      levels();
    };
  });
  const slider=row.querySelector("input");
  slider.value=t.gain;
  let adjusting=false;
  slider.oninput=()=>{
    if(busy || gesture){slider.value=t.gain;return;}
    if(!adjusting)rememberEdit();
    adjusting=true;
    t.gain=+slider.value;
    levels();
    markDirty();
  };
  slider.onchange=slider.onblur=()=>{adjusting=false;};
  const balance=document.createElement("div");
  balance.className="balance";
  balance.innerHTML='<span>Pan</span><input type="range" aria-label="Pan" min="-100" max="100" step="1"><span></span>';
  const pan=balance.querySelector("input");
  pan.value=Math.round((t.pan||0)*100);
  const showPan=()=>{
    const value=+pan.value;
    balance.lastChild.textContent=value?(value<0?"L":"R")+Math.abs(value):"C";
    pan.title="Pan · Double-click to center";
  };
  showPan();
  pan.oninput=()=>{
    if(busy||gesture){pan.value=(t.pan||0)*100;return;}
    if(!adjusting)rememberEdit();
    adjusting=true;
    t.pan=+pan.value/100;
    showPan();
    levels();
    markDirty();
  };
  pan.onchange=pan.onblur=slider.onchange;
  pan.ondblclick=()=>{pan.value=0;pan.oninput();pan.onchange();};
  row.querySelector(".side").append(balance);
  for(const c of t.clips) {
    const el=document.createElement("div");
    el.className="clip"; el.id=c.id;
    if(!isAudioTrack(t)){
      el.classList.add("midi-clip");
      el.dataset.kind=t.kind;
      el.innerHTML='<div><span class="clip-name"></span></div><canvas></canvas><i data-edge="end"></i>';
      el.querySelector(".clip-name").textContent=c.name;
      el.title=c.name+" · "+seconds(c.start).toFixed(3)+" s";
      el.ondblclick=e=>{
        e.stopPropagation();
        if(busy || gesture || recording)return;
        select(c.id);
        window.workspaceMidi?.open?.();
      };
      row.append(el);
      continue;
    }
    el.innerHTML='<div></div><canvas></canvas><i data-edge="start"></i><i data-edge="end"></i>';
    const header=el.querySelector("div");
    if(c.takes){
      el.classList.add("multi-take");
      header.append(takeControl(t,c));
    }
    const label=document.createElement("span");
    label.className="clip-name";
    label.textContent=c.name;
    header.append(label);
    el.title=c.name+" · "+seconds(c.start).toFixed(3)+" s";
    row.append(el);
  }
  $("rows").append(row);
}
main.onpointerdown=e=>{
  if(e.button!==0 || busy || gesture || e.target.closest(".side,button,.take-control") || e.clientX<side()) return;
  const el=e.target.closest(".clip"), ruler=e.target.closest("#ticks");
  const row=e.target.closest(".row"), index=Number(row?.dataset.index);
  const clip=el && project.tracks[index].clips.find(c=>c.id===el.id);
  const prior={ids:selectedIds,track:activeTrack};
  if(el && !e.target.dataset.edge && selectedIds.includes(el.id))
    selectMany([...selectedIds.filter(id=>id!==el.id),el.id]);
  else if(el) select(el.id);
  else if(!ruler) select(null,row?.id ?? null);
  if(!duration&&!ruler)return;
  gesture={prior,top:main.scrollTop,x:e.clientX,y:e.clientY,id:e.pointerId,el,index,clip,
    isMidi:Boolean(clip && !isAudioTrack(project.tracks[index])),ruler,edge:e.target.dataset.edge,
    moveRange:e.target.closest("#range") && !e.shiftKey, at:timeAt(e),scroll:main.scrollLeft};
  if(clip) {
    const group=new Set(selectedIds);
    const members=project.tracks.flatMap((t,i)=>t.clips.filter(c=>group.has(c.id))
      .map(c=>({el:$(c.id),index:i,start:seconds(c.start)})));
    gesture.members=members;
    gesture.first=Math.min(...members.map(m=>m.start));
    gesture.minShift=-Math.min(...members.map(m=>m.index));
    gesture.maxShift=project.tracks.length-1-Math.max(...members.map(m=>m.index));
  }
  main.setPointerCapture(e.pointerId);
  e.preventDefault();
};
function marquee(g,e) {
  const sheet=$("sheet"), bounds=sheet.getBoundingClientRect();
  if(!g.box) {
    g.box=document.createElement("div");
    g.box.className="marquee";
    g.boxes=Array.from(sheet.querySelectorAll(".clip"),el=>{
      const r=el.getBoundingClientRect();
      return {id:el.id,left:r.left-bounds.left,right:r.right-bounds.left,
        top:r.top-bounds.top,bottom:r.bottom-bounds.top};
    });
    sheet.append(g.box);
  }
  const x=g.x-bounds.left+g.scroll-main.scrollLeft, y=g.y-bounds.top+g.top-main.scrollTop;
  const endX=C.clamp(e.clientX-bounds.left,main.scrollLeft+side(),bounds.width);
  const endY=C.clamp(e.clientY-bounds.top,main.scrollTop+$("scale").offsetHeight,bounds.height);
  const left=Math.min(x,endX),top=Math.min(y,endY),right=Math.max(x,endX),bottom=Math.max(y,endY);
  Object.assign(g.box.style,{left:left+"px",top:top+"px",width:right-left+"px",height:bottom-top+"px"});
  const hits=g.boxes.filter(r=>r.right>=left && r.left<=right && r.bottom>=top && r.top<=bottom);
  if(hits.length===selectedIds.length && hits.every((r,i)=>r.id===selectedIds[i]))return;
  selectMany(hits.map(r=>r.id),project.tracks[g.index]?.id ?? null);
}
main.onpointermove=e=>{
  const g=gesture;
  if(!g || e.pointerId!==g.id) return;
  if(g.pass)return;
  if(g.row){
    if(!g.marker){
      if(Math.abs(e.clientY-g.y)<5)return;
      g.marker=document.createElement("div");
      g.marker.className="track-drop";
      $("sheet").append(g.marker);
      g.row.classList.add("moving-track");
      main.setPointerCapture(g.id);
      g.frame=requestAnimationFrame(()=>scrollTracks(g));
    }
    g.yNow=e.clientY;
    trackTarget(g);
    return;
  }
  if(!g.drag && Math.hypot(e.clientX-g.x,e.clientY-g.y)<4) return;
  g.drag=true;
  const delta=(e.clientX-g.x+main.scrollLeft-g.scroll)/scale;
  if(g.ruler) {
    const limit=Math.max(duration||30,loop?.end||0,.05);
    const t=C.clamp(timeAt(e),0,limit);
    let start=Math.min(g.at,t),end=Math.min(limit,Math.max(g.at,t));
    if(g.edge==="start") {start=Math.min(t,loop.end-.05); end=loop.end;}
    else if(g.edge==="end") {end=Math.max(t,loop.start+.05);start=loop.start;}
    else if(g.moveRange) {
      const d=C.clamp(delta,-loop.start,limit-loop.end);
      start=loop.start+d;end=loop.end+d;
    }
    start=C.clamp(start,0,limit-.05);
    g.range={start,end:Math.max(start+.05,end)};
    paintRange(g.range);
    return;
  }
  if(!g.clip) return marquee(g,e);
  const c=g.clip, begin=seconds(c.start);
  if(g.edge && g.isMidi) {
    const minRaw=Math.max(.25,...c.notes.map(n=>n.beat+n.duration));
    const minLen=Math.ceil(minRaw*4-1e-9)/4;
    const maxLen=Math.min(256,Math.max(minLen,Math.floor((beats(600)-c.start)*4)/4));
    const newLen=C.clamp(Math.round((c.length+beats(delta))*4)/4,minLen,maxLen);
    g.newLength=newLen;
    g.el.style.width=Math.max(6,seconds(newLen)*scale)+"px";
    if(!g.trimBadge){
      g.el.classList.add("trimming");
      g.el.dataset.trimEdge="end";
      const badge=document.createElement("div");
      badge.className="trim-badge";
      $("sheet").append(badge);
      g.trimBadge=badge;
    }
    const rowEl=g.el.parentElement;
    const edgeX=C.clamp(side()+seconds(c.start+newLen)*scale,main.scrollLeft+side()+54,main.scrollLeft+main.clientWidth-54);
    g.trimBadge.style.left=edgeX+"px";
    g.trimBadge.style.top=Math.max(main.scrollTop+36,rowEl.offsetTop+4)+"px";
    g.trimBadge.textContent="↔ "+newLen+" beats ("+(+(newLen/4).toFixed(2))+" bars)";
    return;
  }
  const length=c.trimEnd-c.trimStart;
  let x=delta,dy=0;
  if(g.edge) {
    const left=g.edge==="start";
    const [lo,hi]=takeBounds(c);
    const minLength=Math.min(length,.01);
    x=left?C.clamp(x,-Math.min(begin,c.trimStart-lo),length-minLength):
      C.clamp(x,minLength-length,hi-c.trimEnd);
    const previewStart=left?c.trimStart+x:c.trimStart;
    const previewEnd=left?c.trimEnd:c.trimEnd+x;
    const previewLen=previewEnd-previewStart;
    if(!g.trimInit){
      g.trimInit=true;
      g.canvas=g.el.querySelector("canvas");
      g.drawnStart=c.trimStart;
      g.drawnEnd=c.trimEnd;
      g.origCanvasW=g.canvas.clientWidth;
      g.canvas.style.maxWidth="none";
      g.canvas.style.width=g.origCanvasW+"px";
      g.el.classList.add("trimming");
      g.el.dataset.trimEdge=g.edge;
      const ghost=document.createElement("div");
      ghost.className="trim-ghost";
      ghost.style.left=g.el.style.left;
      ghost.style.width=g.el.style.width;
      const gc=document.createElement("canvas");
      gc.width=g.canvas.width;
      gc.height=g.canvas.height;
      gc.style.top=g.canvas.offsetTop+"px";
      gc.style.width=g.origCanvasW+"px";
      gc.style.height=g.canvas.offsetHeight+"px";
      if(g.canvas.width && g.canvas.height) gc.getContext("2d").drawImage(g.canvas,0,0);
      ghost.append(gc);
      g.el.before(ghost);
      g.ghost=ghost;
      const badge=document.createElement("div");
      badge.className="trim-badge";
      $("sheet").append(badge);
      g.trimBadge=badge;
    }
    if(previewStart<g.drawnStart-1e-6 || previewEnd>g.drawnEnd+1e-6){
      const asset=assets.get(c.assetId), ratio=asset.peaks.length/asset.buffer.duration;
      if((hi-lo)*scale<=8000){
        g.drawnStart=lo;
        g.drawnEnd=hi;
      }else{
        const pad=Math.max(previewLen,(main.clientWidth-side())/scale);
        g.drawnStart=Math.max(lo,Math.min(g.drawnStart,previewStart-pad));
        g.drawnEnd=Math.min(hi,Math.max(g.drawnEnd,previewEnd+pad));
      }
      const spanW=Math.max(1,(g.drawnEnd-g.drawnStart)*scale);
      g.canvas.style.width=spanW+"px";
      draw(g.canvas,asset.peaks.subarray(Math.floor(g.drawnStart*ratio),Math.ceil(g.drawnEnd*ratio)),
        project.tracks[g.index].color,c.gainDb?{trimStart:g.drawnStart,trimEnd:g.drawnEnd,gainDb:c.gainDb}:null,spanW);
    }
    g.canvas.style.transform="translateX("+((g.drawnStart-previewStart)*scale)+"px)";
    g.el.style.width=Math.max(3,previewLen*scale)+"px";
    g.delta=x;
    const tx=left?x*scale:0;
    g.el.style.transform="translate("+tx+"px,0px)";
    const cutDelta=previewLen-length;
    const sign=cutDelta<0?"−":"+";
    const edgeTime=left?begin+x:begin+previewLen;
    const rowEl=g.el.parentElement;
    const edgeX=C.clamp(side()+edgeTime*scale,main.scrollLeft+side()+54,main.scrollLeft+main.clientWidth-54);
    g.trimBadge.style.left=edgeX+"px";
    g.trimBadge.style.top=Math.max(main.scrollTop+36,rowEl.offsetTop+4)+"px";
    g.trimBadge.textContent=(cutDelta<=0?"✂ ":"↔ ")+previewLen.toFixed(2)+" s ("+sign+Math.abs(cutDelta).toFixed(2)+" s)";
    return;
  } else {
    const h=$(project.tracks[g.index].id).offsetHeight;
    const target=Math.floor((e.clientY-$("rows").getBoundingClientRect().top)/h);
    g.shift=C.clamp(target-g.index,g.minShift,g.maxShift);
    dy=g.shift*h;
    g.delta=x=Math.max(-g.first,x);
  }
  for(const {el} of g.members) {
    el.classList.add("drag");
    el.style.transform="translate("+x*scale+"px,"+dy+"px)";
  }
};
function cancelDrag(commit=false){
  const g=gesture;
  gesture=null;
  if(g?.pass){g.pass.querySelector("i").hidden=true;return;}
  if(g?.row){
    if(!commit)main.scrollTop=g.top;
    cancelAnimationFrame(g.frame);
    g.marker?.remove();
    g.row.classList.remove("moving-track");
    if(main.hasPointerCapture(g.id))main.releasePointerCapture(g.id);
    return;
  }
  if(g) main.releasePointerCapture(g.id);
  g?.box?.remove();
  g?.ghost?.remove();
  g?.trimBadge?.remove();
  if(g?.canvas){g.canvas.style.width="";g.canvas.style.maxWidth="";g.canvas.style.transform="";}
  if(g?.el){g.el.classList.remove("trimming");delete g.el.dataset.trimEdge;g.el.style.transform="";}
  for(const {el} of g?.members || []) {el.classList.remove("drag");el.style.transform="";}
  if(g && !commit)selectMany(g.prior.ids,g.prior.track);
  layout();
}
main.onpointercancel=()=>cancelDrag();
window.addEventListener("blur",()=>{if(gesture)cancelDrag();});
main.onpointerup=e=>{
  const g=gesture;
  if(!g || e.pointerId!==g.id) return;
  cancelDrag(true);
  if(g.row){
    if(g.marker)moveTrack(g.row.id,g.to);
    return;
  }
  if(g.box)return;
  if(!g.drag && g.clip)select(g.clip.id);
  if(g.range) return setLoop(g.range,true,g.range.start);
  if(!g.drag || !g.clip) {
    const at=Math.min(timeAt(e),duration);
    if(cycle && (at<loop.start || at>=loop.end)) setLoop(loop,false,at);
    else seek(at);
    return;
  }
  change(next=>{
    if(!g.edge) {
      next.tracks=C.moveClips(project,selectedIds,beats(g.delta),g.shift).project.tracks;
      return;
    }
    const clip=next.tracks[g.index].clips.find(c=>c.id===g.clip.id);
    if(g.isMidi){
      if(Number.isFinite(g.newLength))clip.length=g.newLength;
      return;
    }
    if(g.edge==="start") {
      clip.start=Math.max(0,clip.start+beats(g.delta));
      clip.trimStart=Math.max(0,clip.trimStart+g.delta);
    } else {
      clip.trimEnd+=g.delta;
      if(clip.takes)delete clip.takes.restoreEnd;
    }
  });
};
async function load(files,target) {
  if(!files.length || busy || gesture) return;
  busy=true;
  $("add").disabled=true;
  const failed=[],loaded=[],midiParsed=[];
  try {
    const audioFiles=files.filter(f=>!isMidiFile(f));
    const midiFiles=files.filter(isMidiFile);
    if(audioFiles.length) await ensureAudio();
    for(const file of audioFiles) {
      notify("Opening "+file.name,true);
      try {
        const bytes=await file.arrayBuffer();
        const blob=new Blob([bytes],{type:file.type});
        const buffer=await ctx.decodeAudioData(bytes);
        if(buffer.duration<.01 || buffer.duration>600) throw Error("duration must be between 0.01 and 600 s");
        const id=C.uid(),name=file.name.slice(0,200);
        loaded.push({id,name,blob,buffer,peaks:peaks(buffer)});
      } catch(err){failed.push(file.name+" ("+err.message+")");}
    }
    for(const file of midiFiles) {
      notify("Opening "+file.name,true);
      try {
        if(file.size>2_000_000) throw Error("use a MIDI file under 2 MB");
        const parsed=C.parseMidi(await file.arrayBuffer());
        midiParsed.push({file,parsed});
      } catch(err){failed.push(file.name+" ("+err.message+")");}
    }
    busy=false;
    const warnings=new Set();
    if(loaded.length || midiParsed.length) {
      const prevTrackCount=project.tracks.length;
      change(next=>{
        let draft={...project,bpm:next.bpm,tracks:next.tracks};
        const audioClips=[], midiClips=[];
        for(const asset of loaded) {
          const t=draft.tracks.find(t=>t.id===target && t.kind==="audio" && !t.clips.length) || newTrack(draft.tracks.length);
          if(!draft.tracks.includes(t)) draft.tracks.push(t);
          t.name=asset.name.replace(/\.[^.]+$/,"")||asset.name;
          const clip={id:C.uid(),assetId:asset.id,name:asset.name,start:0,trimStart:0,trimEnd:asset.buffer.duration};
          t.clips.push(clip);
          audioClips.push(clip.id);
        }
        for(const {file,parsed} of midiParsed) {
          for(const w of parsed.warnings||[]) warnings.add(w);
          const beforeLen=draft.tracks.length;
          draft=C.appendMidi(draft,parsed,file.name,0);
          for(let i=beforeLen;i<draft.tracks.length;i++) {
            draft.tracks[i].color=colors[i%colors.length];
            for(const c of draft.tracks[i].clips) midiClips.push(c.id);
          }
        }
        C.validate(draft);
        next.bpm=draft.bpm;
        next.tracks=draft.tracks;
        next.selectedIds=audioClips.length ? audioClips.slice(-1) : midiClips.slice(0,1);
        for(const a of loaded) assets.set(a.id,a);
      });
      if(failed.length) notify(failed.join(", "));
      else if(warnings.size) notify([...warnings].join(" "));
      else if(midiParsed.length && !loaded.length) {
        const addedTracks=project.tracks.length-prevTrackCount;
        notify(`Imported ${midiParsed.length} MIDI file${midiParsed.length===1?"":"s"} (${addedTracks} track${addedTracks===1?"":"s"}) · Double-click a region to edit notes`);
      } else notify("");
    } else {
      notify(failed.join(", "));
    }
  } finally {busy=false;$("add").disabled=false;}
}
function addMidiTrack(kind){
  if(busy || gesture || recording) return;
  const startBeat=Math.max(0,Math.round(beats(now())*4)/4);
  const safeStart=seconds(startBeat+4)>600 ? 0 : startBeat;
  change(next=>{
    const idx=next.tracks.length;
    const t=C.track(kind,idx+1);
    t.color=colors[idx%colors.length];
    const r=C.region(kind,safeStart);
    if(seconds(r.start+r.length)>600) r.length=Math.max(.25,Math.floor((beats(600)-r.start)*4)/4);
    t.clips.push(r);
    next.tracks.push(t);
    next.activeTrack=t.id;
    next.selectedIds=[r.id];
  });
  if(activeTrack) $(activeTrack)?.scrollIntoView({block:"nearest",inline:"nearest"});
  window.workspaceMidi?.open?.();
}
if($("midiMenu")){
  $("midiMenu").addEventListener("beforetoggle",e=>{
    if(e.newState!=="open")return;
    const r=$("newMidi").getBoundingClientRect();
    $("midiMenu").style.inset=`${r.bottom+6}px auto auto ${Math.max(8,Math.min(innerWidth-190,r.left))}px`;
  });
  $("midiMenu").addEventListener("click",e=>{if(e.target.closest("button"))$("midiMenu").hidePopover();});
}
if($("addPiano"))$("addPiano").onclick=()=>addMidiTrack("piano");
if($("addDrums"))$("addDrums").onclick=()=>addMidiTrack("drums");
if($("menuAddPiano"))$("menuAddPiano").onclick=()=>addMidiTrack("piano");
if($("menuAddDrums"))$("menuAddDrums").onclick=()=>addMidiTrack("drums");
if($("emptyPiano"))$("emptyPiano").onclick=()=>addMidiTrack("piano");
if($("emptyDrums"))$("emptyDrums").onclick=()=>addMidiTrack("drums");
if($("importMidiQuick"))$("importMidiQuick").onclick=()=>$("midiFiles").click();
if($("importMidi"))$("importMidi").onclick=()=>$("midiFiles").click();
if($("emptyMidi"))$("emptyMidi").onclick=()=>$("midiFiles").click();
if($("midiFiles"))$("midiFiles").onchange=e=>{load([...e.target.files]);e.target.value="";};
if($("editMidi"))$("editMidi").onclick=()=>window.workspaceMidi?.toggle?.();
if($("joinClips"))$("joinClips").onclick=()=>{
  if(!selectedIds.length)return;
  change(next=>{
    const res=C.joinClips(project,selectedIds);
    next.tracks=res.project.tracks;
    next.selectedIds=res.joined.map(j=>j.clipId);
  });
};
if($("bpm")){
  const commitBpm=()=>{
    const raw=Number($("bpm").value);
    if(!Number.isFinite(raw) || raw<40 || raw>240){
      $("bpm").value=String(+project.bpm.toFixed(2));
      return notify("Tempo must be between 40 and 240 BPM.");
    }
    const nextBpm=Math.round(raw*100)/100;
    if(nextBpm===project.bpm)return;
    change(next=>{next.bpm=nextBpm;});
  };
  $("bpm").onchange=commitBpm;
  $("bpm").onkeydown=e=>{
    if(e.key==="Enter"){e.preventDefault();$("bpm").blur();}
    else if(e.key==="Escape"){$("bpm").value=String(+project.bpm.toFixed(2));$("bpm").blur();}
  };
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
window.onbeforeunload = e => { if (dirty || saving || recording) { e.preventDefault(); e.returnValue = true; } };
for (let i = -26; i <= 26; i++) {
  const h = 1 + Math.exp(-i*i/180)*(8+32*Math.cos(i*.81)**2);
  const line = document.createElementNS("http://www.w3.org/2000/svg","path");
  line.setAttribute("d","M"+(140+i*5)+" "+(45-h)+"v"+(h*2));
  line.setAttribute("opacity",1-Math.abs(i)/31);
  $("wave").append(line);
}

// Capture is separate from playback transport so a take can extend past the
// last backing clip. Both are scheduled against the same AudioContext frame.
const PRE_ROLL_SECONDS=4;
let recording=null, countIn=false;
function setCountIn(on){
  countIn=!!on;
  const button=$("countIn");
  if(button){
    button.setAttribute("aria-pressed",String(countIn));
    button.title=countIn
      ?"1234 pre-roll on · Rolls back 4 s before recording"
      :"1234 pre-roll · Rolls back 4 s before recording";
  }
  try{localStorage.setItem("simple-daw-count-in",countIn?"1":"0");}catch{}
  recordHint();
}
try{if(localStorage.getItem("simple-daw-count-in")==="1")countIn=true;}catch{}
if($("countIn")){
  setCountIn(countIn);
  $("countIn").onclick=()=>{if(!busy && !gesture && !recording)setCountIn(!countIn);};
}
function hasAudibleAudio(from,to){
  if(to<=from)return false;
  for(const track of project.tracks){
    if(!C.audible(project,track) || track.gain*project.master<=0)continue;
    for(const clip of track.clips){
      if(!isAudioTrack(track) && !clip.notes.length)continue;
      const s=seconds(clip.start), e=s+clipDurationSec(clip,track);
      if(Math.min(to,e)>Math.max(from,s))return true;
    }
  }
  return false;
}
function scheduleCountClicks(preWhen,count){
  const nodes=[];
  for(let i=0;i<count;i++){
    const t=preWhen+i;
    const osc=ctx.createOscillator(), gain=ctx.createGain();
    osc.frequency.value=i===0?880:660;
    gain.gain.setValueAtTime(0,t);
    gain.gain.linearRampToValueAtTime(.09,t+.004);
    gain.gain.exponentialRampToValueAtTime(.0001,t+.04);
    osc.connect(gain).connect(listenBus());
    osc.start(t);
    osc.stop(t+.045);
    nodes.push({osc,gain});
  }
  return nodes;
}
function recordMode(active) {
  document.body.classList.toggle("capturing",active);
  for(const el of document.querySelectorAll("header > :not(.transport),.transport button:not(#record),.transport .bpm-box,main,footer,#midiPane"))
    el.inert=active;
  const button=$("record");
  button.setAttribute("aria-pressed",active);
  if(active)button.title="Stop (R or Space)";else recordHint();
  button.setAttribute("aria-label",active?"Stop recording":"Record");
}
function recordHint(){
  if(recording)return;
  const t=project.tracks.find(track=>track.id===activeTrack);
  if(t && !isAudioTrack(t)){
    $("destination").textContent=(t.kind==="drums"?"🥁 ":"🎹 ")+t.name+" · "+(t.kind==="drums"?"Drums":"MIDI");
    $("destination").title="Select an audio track to record microphone audio";
    $("record").title="Select an audio track to record (R)";
    return;
  }
  const range=cycle?stamp(loop.start)+" – "+stamp(loop.end):"playhead";
  const pre=countIn?" · 1234":"";
  $("destination").textContent=t?"● "+t.name+" · "+range+pre:"Select a track";
  $("destination").title=t?"Recording on "+t.name+" · "+(cycle?loop.start.toFixed(3)+" – "+loop.end.toFixed(3)+" s":range)+(countIn?" · 4 s pre-roll":""):"";
  $("record").title=t?"Record on "+t.name+(cycle?" · Cycle":" · From playhead")+(countIn?" · 4 s pre-roll":"")+" (R)":"Select a track to record (R)";
}
function liveRow(take) {
  const row=$(take.trackId), sidePanel=row.querySelector(".side");
  row.classList.add("record-target");
  const status=document.createElement("div");
  status.id="live";
  status.innerHTML='<span>● Recording</span><meter aria-label="Input level" min="0" max="1" high=".95" optimum=".5"></meter>';
  sidePanel.append(status);
  const canvas=document.createElement("canvas"), meter=status.querySelector("meter");
  canvas.className="live-wave";
  row.append(canvas);
  $("head").hidden=false;
  row.scrollIntoView({block:"nearest",inline:"nearest"});
  canvas.width=2048;canvas.height=100;
  const g=canvas.getContext("2d");
  if(take.preRoll>0){
    take.inPreRoll=true;
    canvas.hidden=true;
    const mark=document.createElement("div");
    mark.className="punch-mark";
    mark.style.left=side()+take.at*scale+"px";
    $("sheet").append(mark);
    take.punchMark=mark;
  }
  let last=0;
  followPlayhead=true;
  function frame(){
    if(recording!==take)return;
    const remaining=take.when-ctx.currentTime;
    if(take.inPreRoll && remaining>0){
      document.body.classList.add("preroll");
      position=Math.max(0,take.at-remaining);
      const beat=C.clamp(Math.floor(take.preRoll-remaining)+1,1,4);
      if(take.displayBeat!==beat){
        take.displayBeat=beat;
        status.querySelector("span").textContent="1234 · "+beat+" / 4";
        const overlay=$("countOverlay");
        if(overlay){
          overlay.hidden=false;
          overlay.innerHTML=[1,2,3,4].map(n=>'<span class="'+(n===beat?"now":n<beat?"done":"")+'">'+n+"</span>").join("");
        }
      }
      $("info").textContent="Pre-roll "+beat+"/4 · Recording in "+remaining.toFixed(1)+" s · Esc to cancel";
      paintTime();
      const x=position*scale;
      if(followPlayhead && (x<main.scrollLeft || x>main.scrollLeft+main.clientWidth-side()-8))autoScrollX(x-60);
      meter.value=Math.sqrt(take.mic.level());
      if(take.punchMark)take.punchMark.style.left=side()+take.at*scale+"px";
      take.frame=requestAnimationFrame(frame);
      return;
    }
    if(take.inPreRoll){
      take.inPreRoll=false;
      document.body.classList.remove("preroll");
      if($("countOverlay"))$("countOverlay").hidden=true;
      take.punchMark?.remove();
      take.punchMark=null;
      canvas.hidden=false;
      status.querySelector("span").textContent=take.period?"● Take 1":"● Recording";
      $("info").textContent=take.period
        ?"● Take 1 · Space to finish · Esc discards only the current pass"
        :"● "+take.name+" · Space to finish · Esc to cancel";
    }
    const elapsed=Math.max(0,ctx.currentTime-take.when);
    const pass=take.period?Math.floor(elapsed/take.period):0;
    position=take.at+Math.min(take.end-take.at,elapsed-pass*(take.period||0));
    if(take.period && pass!==take.displayPass){
      take.displayPass=pass;
      status.querySelector("span").textContent="● Take "+(pass+1);
      $("info").textContent="● Take "+(pass+1)+" · Space to finish · Esc discards only the current pass";
      last=-1;
    }
    if(position>(span||30)){span=Math.min(600,position+30);layout();}
    paintTime();
    const x=position*scale;
    if(followPlayhead && (x<main.scrollLeft || x>main.scrollLeft+main.clientWidth-side()-8))autoScrollX(x-60);
    meter.value=Math.sqrt(take.mic.level());
    canvas.style.left=side()+take.at*scale+"px";
    canvas.style.width=Math.max(3,(position-take.at)*scale)+"px";
    const peaks=take.envelopePass===pass?take.envelope:[];
    if(last!==peaks.length){
      last=peaks.length;
      g.clearRect(0,0,canvas.width,100);
      g.fillStyle="#ff8293";
      const dx=canvas.width/Math.max(1,last);
      for(let i=0;i<last;i++){
        const h=Math.max(1,peaks[i]*49);
        g.fillRect(i*dx,50-h,Math.ceil(dx),2*h);
      }
    }
    take.frame=requestAnimationFrame(frame);
  }
  frame();
}
// Intersect a clip with a time window without modifying its source.
// Previous audio is stored relative to the punch point, so it follows moves.
function sliceForPunch(c,from,to,shift=0) {
  const start=seconds(c.start), end=start+(c.trimEnd-c.trimStart);
  const a=Math.max(start,from), b=Math.min(end,to);
  if(b-a<.001)return null;
  const part=C.copy(c);
  part.id=C.uid();
  part.start=beats(Math.max(0,a+shift));
  part.trimStart=c.trimStart+(a-start);
  part.trimEnd=c.trimEnd-(end-b);
  if(c.fadeIn)part.fadeInOffset=Math.min(c.fadeIn,(c.fadeInOffset||0)+(a-start));
  if(c.fadeOut)part.fadeOutOffset=Math.min(c.fadeOut,(c.fadeOutOffset||0)+(end-b));
  if(part.takes && b<end)delete part.takes.restoreEnd;
  return part;
}
// Cycle passes can share a WAV. Separate presses of Record reference
// different assets. Both use the same picker and the same local time axis.
function passAsset(c,index){
  return c.takes?.sources?.[index]?.assetId ?? c.assetId;
}
function passOffset(c){
  return Math.max(0,c.trimStart-takeBounds(c)[0]);
}
function sourcesFor(c){
  if(!c.takes)return [{assetId:c.assetId,trimStart:c.trimStart,trimEnd:c.trimEnd}];
  const offset=passOffset(c),length=c.trimEnd-c.trimStart;
  const sources=[];
  for(let i=0;i<c.takes.count;i++){
    const [a,b]=takeBounds(c,i);
    const start=a+offset,end=Math.min(b,start+length);
    if(end-start>=.001)sources.push({assetId:passAsset(c,i),trimStart:start,trimEnd:end,active:i===c.takes.index});
  }
  return sources;
}
function punch(track,clip) {
  const a=seconds(clip.start),b=a+(clip.trimEnd-clip.trimStart);
  const keep=[],overlaps=[],edges=[a,b];
  for(const old of track.clips){
    const start=seconds(old.start),end=start+(old.trimEnd-old.trimStart);
    if(Math.min(b,end)-Math.max(a,start)<.001){keep.push(old);continue;}
    overlaps.push(old);
    if(start>a+.001)edges.push(start);
    if(end<b-.001)edges.push(end);
    const left=sliceForPunch(old,0,a),right=sliceForPunch(old,b,Infinity);
    if(left)keep.push(left);
    if(right)keep.push(right);
  }
  if(!overlaps.length){track.clips.push(clip);track.clips.sort((x,y)=>x.start-y.start);return clip;}
  // Split at existing boundaries so a short punch never erases either tail.
  const cuts=[a];
  for(const v of edges.sort((x,y)=>x-y))
    if(v-cuts.at(-1)>=.001 && b-v>=.001)cuts.push(v);
  cuts.push(b);
  let focus;
  for(let i=1;i<cuts.length;i++){
    const start=cuts[i-1],end=cuts[i];
    const part=sliceForPunch(clip,start,end);
    const under=overlaps.map(old=>sliceForPunch(old,start,end)).filter(Boolean);
    if(under.length){
      const prior=under.flatMap(sourcesFor),fresh=sourcesFor(part);
      const active=Math.max(0,fresh.findIndex(s=>s.active));
      const sources=prior.concat(fresh);
      for(const source of sources)delete source.active;
      const period=end-start;
      part.takes={sources,period,index:prior.length+active,count:sources.length,
        partial:sources.at(-1).trimEnd-sources.at(-1).trimStart<period-.000001};
      // Gain, fades and processing belong to the region, across performances.
      for(const key of ["gainDb","fadeIn","fadeOut","fadeInOffset","fadeOutOffset","voiceEdit"])
        if(under[0][key]!==undefined)part[key]=under[0][key];
      // Keep old projects' recovery history relative to this new segment.
      if(under[0].previous){
        const from=passOffset(under[0]);
        part.previous=under[0].previous.map(x=>sliceForPunch(x,from,from+period,-from)).filter(Boolean);
      }
      part.name=track.name;
      focus??=part;
    }
    keep.push(part);
  }
  track.clips=keep.sort((x,y)=>x.start-y.start);
  return focus;
}
const recoverAudio=document.createElement("button");
recoverAudio.id="recoverAudio";
recoverAudio.hidden=true;
recoverAudio.textContent="Restore previous";
recoverAudio.title="Restore the audio that was in this section before recording";
$("actions").append(recoverAudio);
recoverAudio.onclick=()=>change(next=>{
  const t=next.tracks.find(t=>t.id===activeTrack);
  const c=t.clips.find(x=>x.id===selected);
  const a=passOffset(c);
  const b=a+(c.trimEnd-c.trimStart);
  const restored=c.previous.map(old=>sliceForPunch(old,a,b,seconds(c.start)-a)).filter(Boolean);
  t.clips=t.clips.filter(x=>x.id!==selected).concat(restored).sort((x,y)=>x.start-y.start);
  next.selectedIds=restored.slice(0,1).map(c=>c.id);
});
function insertTake(take,samples) {
  const buffer=ctx.createBuffer(1,samples.length,ctx.sampleRate);
  buffer.copyToChannel(samples,0);
  const id=C.uid(), name=take.name+".wav";
  const blob=new Blob([C.wav([samples],ctx.sampleRate)],{type:"audio/wav"});
  const t=project.tracks.find(track=>track.id===take.trackId);
  const clip={id:C.uid(),assetId:id,name,start:beats(take.at),trimStart:0,trimEnd:buffer.duration};
  if(take.period){
    const whole=Math.floor(samples.length/take.passFrames);
    const rest=samples.length-whole*take.passFrames;
    // Do not select a stray tail when Space lands just after the wrap.
    const partial=rest>=Math.min(.04*ctx.sampleRate,take.passFrames*.5);
    const count=whole+Number(partial);
    if(whole){
      const index=whole-1;
      clip.trimStart=index*take.period;
      clip.trimEnd=whole*take.period;
      if(count>1){
        clip.takes={period:take.period,count,index,partial};
        clip.name=t.name;
      }
    }
  }
  assets.set(id,{id,name,blob,buffer,peaks:peaks(buffer)});
  change(next=>{
    const added=punch(next.tracks.find(track=>track.id===take.trackId),clip);
    next.selectedIds=[added.id];
  });
  const added=project.tracks.find(track=>track.id===take.trackId)?.clips.find(c=>c.id===selected && c.assetId===id);
  if(!added){assets.delete(id);render();return;}
  $(take.trackId).scrollIntoView({block:"nearest",inline:"nearest"});
  const peak=Math.max(...assets.get(id).peaks);
  if(peak<.0001)notify("Silent take. Check your microphone input.");
  else if(peak>=.999)notify("Possible clipping. Lower your microphone gain.");
  else if(added.takes)notify(added.takes.count+" takes · Take "+(added.takes.index+1)+" active · Space to listen");
  else notify(t.name+" · "+(clip.trimEnd-clip.trimStart).toFixed(2)+" s · Space to listen");
}
async function toggleRecord(cancel=false) {
  if(recording){
    if(!recording.started || (recording.preRoll && ctx.currentTime<recording.when) || (cancel&&!recording.period))recording.controller.abort();
    else {
      recording.fullOnly=cancel;
      recording.mic.stop();
    }
    return;
  }
  if(cancel || busy || gesture)return;
  $("clipPanel")?.hidePopover();
  const target=project.tracks.find(t=>t.id===activeTrack);
  if(!target)return notify(project.tracks.length?"Select a track to record.":"Create a track with ＋ Track to record.");
  if(target.kind!=="audio")return notify("Select an audio track to record microphone audio.");
  const at=cycle?loop.start:now(),end=cycle?loop.end:600;
  if(end-at<.04999)return notify("Choose a position before the 10-minute limit.");
  // Refuse before requesting the mic if a punch could exceed the core clip limit.
  const startsInside=target.clips.filter(c=>seconds(c.start)<at && seconds(c.start)+c.trimEnd-c.trimStart>at).length;
  // A new slice can start at each distinct old start before the punch
  // ends. An old end replaces a region already counted in the track.
  const starts=new Set(target.clips.map(c=>seconds(c.start)).filter(s=>s>at && s<end));
  for(const c of target.clips)starts.delete(seconds(c.start)+(c.trimEnd-c.trimStart));
  if(target.clips.length+startsInside+starts.size+1>128)return notify("This track has reached the clip limit.");
  let n=1;
  const names=new Set([...assets.values()].map(a=>a.name));
  while(names.has("Take "+n+".wav"))n++;
  const take={trackId:target.id,at,end,name:"Take "+n,controller:new AbortController(),envelope:[]};
  const {signal}=take.controller;
  recording=take;
  busy=true;
  stop(at);
  closePasses();
  window.workspaceMidi?.close?.();
  recordMode(true);
  $("info").textContent="Waiting for microphone · Esc to cancel";
  notify("Use headphones so backing audio does not bleed into the microphone.",true);
  let samples,error;
  try{
    if(!ctx || routing)await ensureAudio();
    const resume=ctx.resume();
    take.mic=await StudioCapture.prepare(ctx,signal,audioPrefs.input);
    await resume;
    signal.throwIfAborted();
    // Render once and loop in the audio engine. No timers, microphone restarts
    // or accumulated rounding error at the boundary, even in background tabs.
    const backing=cycle?await renderAudio(project,{start:at,end},ctx.sampleRate,take.trackId):null;
    signal.throwIfAborted();
    const preRoll=countIn?PRE_ROLL_SECONDS:0;
    const preWhen=Math.ceil((ctx.currentTime+.10)*ctx.sampleRate)/ctx.sampleRate;
    const when=Math.round((preWhen+preRoll)*ctx.sampleRate)/ctx.sampleRate;
    take.preRoll=preRoll;
    take.preWhen=preWhen;
    take.when=when;
    take.envelopePass=0;
    take.captured=0;
    anchor=when-at;
    const audioPreStart=Math.max(0,at-preRoll);
    const audioPreWhen=Math.round((when-(at-audioPreStart))*ctx.sampleRate)/ctx.sampleRate;
    if(backing){
      take.passFrames=backing.length;
      take.period=take.passFrames/ctx.sampleRate;
      if(preRoll>0 && audioPreStart<at) schedule(audioPreStart,at,audioPreWhen);
      const source=ctx.createBufferSource();
      source.buffer=backing;
      source.loop=true;
      source.connect(listenBus());
      take.backing=source;
      source.start(when);
      source.stop(when+600);
    }else if(preRoll>0 && audioPreStart<at){
      schedule(audioPreStart,end,audioPreWhen,take.trackId);
      schedule(audioPreStart,at,audioPreWhen,null,take.trackId);
    }else schedule(at,end,when,take.trackId);
    if(!cycle && midiPending.length){
      clearInterval(timer);
      timer=setInterval(pumpMidi,100);
    }
    if(preRoll>0 && !hasAudibleAudio(audioPreStart,at))
      take.clicks=scheduleCountClicks(preWhen,PRE_ROLL_SECONDS);
    $("info").textContent=preRoll>0
      ?"Pre-roll 1/4 · Recording in "+preRoll.toFixed(1)+" s · Esc to cancel"
      :"● "+take.name+" · Space to finish · Esc to cancel";
    notify("");
    liveRow(take);
    take.started=true;
    const frames=cycle?600*ctx.sampleRate:Math.floor((end-at)*ctx.sampleRate);
    samples=await take.mic.start(when,frames/ctx.sampleRate,chunk=>{
      // A worklet chunk can straddle a wrap. Split the preview at exactly
      // the same sample as the saved take, even for very short cycles.
      let offset=0;
      while(offset<chunk.length){
        const pass=Math.floor(take.captured/(take.passFrames||frames));
        if(pass!==take.envelopePass){
          take.envelopePass=pass;
          take.envelope=[];
        }
        const n=Math.min(chunk.length-offset,take.passFrames?take.passFrames-take.captured%take.passFrames:chunk.length);
        let peak=0;
        for(let i=0;i<n;i++)peak=Math.max(peak,Math.abs(chunk[offset+i]));
        take.envelope.push(peak);
        take.captured+=n;offset+=n;
      }
    });
    if(samples.length>frames)samples=samples.subarray(0,frames);
    if(take.fullOnly) {
      samples=samples.subarray(0,Math.floor(samples.length/take.passFrames)*take.passFrames);
      if(!samples.length)error=new DOMException("Cancelled","AbortError");
    }
  }catch(e){error=e;}
  finally{
    cancelAnimationFrame(take.frame);
    document.body.classList.remove("preroll");
    if($("countOverlay"))$("countOverlay").hidden=true;
    take.punchMark?.remove();
    for(const {osc,gain} of take.clicks || []){try{osc.stop();}catch{}osc.disconnect();gain.disconnect();}
    if(take.backing){take.backing.stop();take.backing.disconnect();}
    take.mic?.dispose();
    stop(at);
    recording=null;
    busy=false;
    recordMode(false);
  }
  if(samples?.length>=ctx?.sampleRate*.04){
    insertTake(take,samples);
    return;
  }
  render();
  const messages={
    NotAllowedError:"Allow microphone access in site settings and macOS System Settings.",
    OverconstrainedError:"Check the input in Audio settings. The selected microphone is unavailable.",
    NotFoundError:"No microphone found.",
    NotReadableError:"Could not open microphone. Check your input device.",
    AbortError:"Recording cancelled."
  };
  notify(messages[error?.name] || error?.message || "Take too short.");
}
$("record").onclick=()=>toggleRecord();
window.addEventListener("pagehide",()=>recording?.controller.abort());

// Read both legacy single-WAV loops and multi-recording take folders.
function validateTakes(clip,duration) {
  const {period,count,index,partial,restoreEnd}=clip.takes;
  const sources=clip.takes.sources;
  if(sources!==undefined){
    const source=sources?.[index];
    if(!Array.isArray(sources)||sources.length!==count||count<2||!Number.isInteger(index)||
       !Number.isFinite(period)||period<.001||period>600||!source||source.assetId!==clip.assetId||
       clip.trimStart<source.trimStart-.001||clip.trimEnd>source.trimEnd+.001||
       sources.some(s=>!Number.isFinite(s.trimStart)||s.trimStart<0||!Number.isFinite(s.trimEnd)||
         s.trimEnd-s.trimStart<.00099||s.trimEnd-s.trimStart>period+.001))
      throw Error("Invalid take sources.");
    return;
  }
  if(!Number.isFinite(period)||period<.049||!Number.isInteger(count)||count<2||
     !Number.isInteger(index)||index<0||index>=count||typeof partial!=="boolean"||
     (count-Number(partial))*period>duration+.001||(count-1)*period>=duration||
     clip.trimStart<index*period-.001||clip.trimEnd>(index+1)*period+.001||
     (restoreEnd!==undefined&&(!Number.isFinite(restoreEnd)||restoreEnd<0||restoreEnd>period+.001)))
    throw Error("Invalid take folder.");
}
function takeBounds(c,index=c.takes?.index){
  const source=c.takes?.sources?.[index];
  if(source)return [source.trimStart,source.trimEnd];
  const duration=assets.get(c.assetId).buffer.duration;
  if(!c.takes)return [0,duration];
  const p=c.takes.period;
  return [index*p, Math.min((index+1)*p,duration)];
}
function takeLabel(c,i){
  const t=c.takes;
  const source=t.sources?.[i];
  const partial=source?source.trimEnd-source.trimStart<t.period-.000001:t.partial&&i===t.count-1;
  const tag=typeof source?.label==="string"&&source.label.trim()?" · "+source.label.trim().slice(0,32):"";
  return "Take "+(i+1)+" / "+t.count+tag+(partial?" · partial":"");
}
function takeControl(track,c){
  const picker=document.createElement("span");
  picker.className="take-control";
  picker.innerHTML='<button title="Previous take" aria-label="Previous take">‹</button><select aria-label="Choose take"></select><button title="Next take" aria-label="Next take">›</button>';
  picker.dataset.clip=c.id;
  const {index,count}=c.takes;
  const offset=passOffset(c);
  const finish=c.takes.restoreEnd??(offset+c.trimEnd-c.trimStart);
  const [prev,menu,next]=picker.children;
  const available=i=>{
    if(i<0||i>=count)return false;
    const [a,b]=takeBounds(c,i);
    return b-a-offset>=.001;
  };
  function choose(i){
    if(i===index||!available(i))return;
    change(state=>{
      const target=state.tracks.find(t=>t.id===track.id).clips.find(x=>x.id===c.id);
      const [a,b]=takeBounds(c,i);
      target.assetId=passAsset(c,i);
      target.trimStart=a+offset;
      target.trimEnd=Math.min(b,a+finish);
      target.takes.index=i;
      if(a+finish>b+.000001)target.takes.restoreEnd=finish;
      else delete target.takes.restoreEnd;
      state.selectedIds=[c.id];
    });
  }
  const options=document.createDocumentFragment();
  for(let i=0;i<count;i++){
    const option=new Option(takeLabel(c,i),String(i));
    option.disabled=!available(i);
    options.append(option);
  }
  menu.append(options);
  const badge=document.createElement("span");
  badge.className="take-label";
  badge.setAttribute("aria-hidden","true");
  badge.dataset.short=(index+1)+"/"+count;
  badge.textContent=takeLabel(c,index);
  picker.append(badge);
  picker.onpointerdown=()=>select(c.id);
  menu.value=String(index);
  menu.title=takeLabel(c,index);
  menu.onchange=()=>choose(Number(menu.value));
  prev.disabled=!available(index-1);
  next.disabled=!available(index+1);
  prev.onclick=()=>choose(index-1);
  next.onclick=()=>choose(index+1);
  return picker;
}

// Audio preferences stay on this browser. Offline renders bypass the listen bus.
const audioPrefs={input:"",output:"",volume:100};
const audioKey="simple-daw.audio.v1";
try {
  const saved=JSON.parse(localStorage.getItem(audioKey));
  for(const k of ["input","output"])if(typeof saved?.[k]==="string")audioPrefs[k]=saved[k];
  if(Number.isFinite(saved?.volume))audioPrefs.volume=C.clamp(saved.volume,0,100);
} catch {}
function saveAudioPrefs(){
  try {localStorage.setItem(audioKey,JSON.stringify(audioPrefs));}
  catch { $("audioMessage").textContent="Settings will only last for this session."; }
}
let monitorGain, routing;
function listenBus(){
  if(!monitorGain){
    monitorGain=ctx.createGain();
    monitorGain.gain.value=audioPrefs.volume/100;
    monitorGain.connect(ctx.destination);
  }
  return monitorGain;
}
async function ensureAudio(){
  if(!ctx){
    ctx=new AudioContext();
    if(audioPrefs.output){
      routing=Promise.resolve().then(()=>ctx.setSinkId(audioPrefs.output)).catch(()=>{
        audioPrefs.output="";
        saveAudioPrefs();
        notify("Saved output unavailable. Using system default.");
      }).finally(()=>{routing=null;});
    }
  }
  await routing;
}

if($("audioSettings")) {
  const dialog=$("audioSettings"), devices=navigator.mediaDevices;
  const input=$("audioInput"), output=$("audioOutput"), message=$("audioMessage");
  const volume=$("listenVolume"), test=$("testInput");
  let controller, probe, frame, tone, revision=0;
  const hint=$("inputHint").textContent;
  function engineInfo(){
    const ms=Math.round((ctx.outputLatency||0)*1000);
    $("engineInfo").textContent=(ctx.sampleRate/1000)+" kHz · Mono input"+(ms?" · Output ≈ "+ms+" ms":"");
  }
  function options(select,list,kind,value){
    const available=list.filter(d=>d.kind===kind && d.deviceId);
    const system=available.find(d=>d.deviceId==="default");
    select.replaceChildren(new Option(system?.label || "System default",""));
    for(const d of available)if(d.deviceId!=="default")
      select.add(new Option(d.label || "Device "+select.length,d.deviceId));
    select.value=value;
    if(select.selectedIndex<0){
      select.add(new Option("Saved device · No access or disconnected",value));
      select.value=value;
    }
  }
  async function refresh(){
    if(!dialog.open)return;
    const id=++revision;
    let list=[];
    try {list=await devices.enumerateDevices();}
    catch {message.textContent="The browser could not list audio devices.";}
    if(id!==revision || !dialog.open)return;
    options(input,list,"audioinput",audioPrefs.input);
    options(output,list,"audiooutput",audioPrefs.output);
    $("inputHint").textContent=list.some(d=>d.kind==="audioinput" && d.label)
      ?"The test measures signal level without recording. Avoid hitting 0 dB.":hint;
    output.disabled=!ctx.setSinkId || $("testOutput").disabled;
    if(output.disabled)$("outputHint").textContent="Choose output in your system settings. Volume only affects monitoring.";
    engineInfo();
  }
  function stopProbe(){
    controller?.abort();
    controller=null;
    probe?.dispose();
    probe=null;
    cancelAnimationFrame(frame);
    $("inputPeak").value=-60;
    $("peakValue").textContent="−∞ dB";
    test.textContent="Test input";
  }
  function measure(){
    const db=20*Math.log10(probe.level());
    $("inputPeak").value=Math.max(-60,db);
    $("peakValue").textContent=(db < -60 ? "−∞" : db.toFixed(1))+" dB";
    frame=requestAnimationFrame(measure);
  }
  test.onclick=async()=>{
    if(controller)return stopProbe();
    message.textContent="";
    controller=new AbortController();
    const {signal}=controller;
    test.textContent="Cancel";
    try {
      await ctx.resume();
      const mic=await StudioCapture.prepare(ctx,signal,audioPrefs.input);
      if(signal.aborted){mic.dispose();return;}
      probe=mic;
      test.textContent="Stop test";
      measure();
      refresh();
    } catch(error){
      if(signal.aborted)return;
      stopProbe();
      message.textContent=error.name==="NotAllowedError"?"Allow microphone access in your browser and system settings.":"Could not open input. Try the system default.";
    }
  };
  input.onchange=()=>{
    stopProbe();
    message.textContent="";
    audioPrefs.input=input.value;
    saveAudioPrefs();
  };
  output.onchange=async()=>{
    const value=output.value;
    output.disabled=$("testOutput").disabled=true;
    message.textContent="";
    try {
      const pending=ctx.setSinkId(value);
      routing=pending.catch(()=>{});
      await pending;
      audioPrefs.output=value;
      saveAudioPrefs();
      engineInfo();
    } catch {
      output.value=audioPrefs.output;
      message.textContent="Could not switch output. Check your device and permissions.";
    } finally {
      routing=null;
      output.disabled=$("testOutput").disabled=false;
    }
  };
  volume.oninput=()=>{
    audioPrefs.volume=Number(volume.value);
    $("listenValue").textContent=volume.value+" %";
    listenBus().gain.setTargetAtTime(audioPrefs.volume/100,ctx.currentTime,.01);
    saveAudioPrefs();
  };
  $("testOutput").onclick=async()=>{
    message.textContent="";
    try {
      await ctx.resume();
      if(!dialog.open)return;
      tone?.stop();
      tone=ctx.createOscillator();
      const level=ctx.createGain(), t=ctx.currentTime;
      tone.connect(level).connect(listenBus());
      level.gain.setValueAtTime(0,t);
      level.gain.linearRampToValueAtTime(.08,t+.025);
      level.gain.exponentialRampToValueAtTime(.0001,t+.65);
      tone.start(t);
      tone.stop(t+.66);
      engineInfo();
    } catch {message.textContent="Could not play test tone.";}
  };
  $("settings").onclick=async()=>{
    if(busy || gesture)return;
    await ensureAudio();
    volume.value=audioPrefs.volume;
    $("listenValue").textContent=volume.value+" %";
    message.textContent="";
    dialog.showModal();
    refresh();
  };
  $("refreshAudio").onclick=refresh;
  $("closeAudio").onclick=()=>dialog.close();
  dialog.onclose=()=>{stopProbe();tone?.stop();tone=null;};
  window.addEventListener("pagehide",stopProbe);
  devices?.addEventListener("devicechange",refresh);
  document.addEventListener("keydown",e=>{
    if(dialog.open)e.stopImmediatePropagation();
  },true);
}

if($("clipPanel")){
  const panel=$("clipPanel"), keys=["gainDb","fadeIn","fadeOut"];
  let clips=[],editing=null;
  function display(key){
    const input=$(key),v=+input.value;
    input.nextElementSibling.textContent=key==="gainDb" ? (v>0?"+":"")+v+" dB"
      : v>=1000 ? (v/1000).toFixed(2)+" s" : v+" ms";
  }
  function syncControls(){
    const max=Math.min(10000,...clips.map(c=>Math.floor(1000*(c.trimEnd-c.trimStart))));
    $("clipCount").textContent=clips.length===1?"Clip audio":clips.length+" clips";
    for(const key of keys){
      const input=$(key);
      const values=clips.map(c=>key==="gainDb"?c.gainDb||0:Math.round(1000*Math.max(0,(c[key]||0)-(c[key+"Offset"]||0))));
      if(key!=="gainDb")input.max=Math.max(1,max);
      input.value=values[0];
      display(key);
      if(values.some(v=>v!==values[0]))input.nextElementSibling.textContent="Mixed";
    }
  }
  panel.onbeforetoggle=e=>{
    editing=null;
    if(e.newState==="closed")return;
    const ids=new Set(selectedIds);
    clips=project.tracks.flatMap(t=>t.clips.filter(c=>ids.has(c.id)));
    if(!clips.length || busy || gesture)return e.preventDefault();
    syncControls();
    panel.style.left=C.clamp($("clipAudio").getBoundingClientRect().left,8,Math.max(8,innerWidth-362))+"px";
  };
  function update(keysToSet,reset=false){
    if(busy||gesture)return;
    if(!editing)rememberEdit();
    for(const c of clips)for(const key of keysToSet){
      if(reset)delete c[key];
      else c[key]=+$(key).value/(key==="gainDb"?1:1000);
      if(key!=="gainDb")delete c[key+"Offset"];
    }
    for(const v of voices)if(v.region && clips.includes(v.clip)){
      const when=Math.max(ctx.currentTime,v.at);
      automateClip(v.region.gain,v.clip,when,v.offset+(when-v.at));
    }
    markDirty();
  }
  for(const key of keys){
    const input=$(key);
    input.oninput=()=>{
      update([key]);
      editing=key;
      display(key);
    };
    input.onchange=input.onblur=()=>{if(editing){editing=null;layout();}};
    input.ondblclick=()=>{input.value=0;input.oninput();input.onchange();};
  }
  $("resetClip").onclick=()=>{update(keys,true);syncControls();layout();};
}

$("heightMode").onclick=()=>{
  if(busy||gesture)return;
  const modes=["normal","compact","large"];
  const i=(modes.indexOf(document.body.dataset.height||"normal")+1)%3;
  document.body.dataset.height=modes[i];
  $("heightMode").title="Track height · "+["Normal","Compact","Large"][i];
  layout();
  if(activeTrack)$(activeTrack).scrollIntoView({block:"nearest",inline:"nearest"});
};
let passObserver;
function closePasses(){
  passObserver?.disconnect();
  $("passes").hidden=true;
  $("passList").replaceChildren();
  $("comparePasses").setAttribute("aria-expanded","false");
}
$("closePasses").onclick=closePasses;
$("comparePasses").onclick=()=>{
  if(gesture||busy)return;
  if(!$("passes").hidden)return closePasses();
  const c=project.tracks.find(t=>t.id===activeTrack)?.clips.find(c=>c.id===selected);
  if(c?.takes)showPasses(c);
};

// Use the existing clip model so one swipe is one undoable edit, including
// both cuts. A short final pass can only replace the audio it contains.
function usePass(c,index,left,right){
  if(index===c.takes.index || busy || gesture || selected!==c.id)return;
  const length=c.trimEnd-c.trimStart,offset=passOffset(c);
  const [a,b]=takeBounds(c,index);
  if(left<.003)left=0;
  if(length-right<.003 && b-a-offset>=length-.000001)right=length;
  if(right-left<.003 || (length-right>0 && length-right<.003))
    return notify("Choose a longer phrase or drag to the edge of the clip.");
  change(next=>{
    let data=project,id=c.id;
    if(right<length)data=C.splitClips(data,[id],c.start+beats(right)).project;
    if(left>0){
      const split=C.splitClips(data,[id],c.start+beats(left));
      data=split.project;
      id=split.created[0];
    }
    const track=(data===project?next.tracks:data.tracks).find(t=>t.id===activeTrack);
    const piece=track.clips.find(x=>x.id===id);
    piece.assetId=passAsset(c,index);
    piece.trimStart=Math.max(a,a+offset+left);
    piece.trimEnd=Math.min(b,a+offset+right);
    piece.takes.index=index;
    if(right<length)delete piece.takes.restoreEnd;
    const original=track.clips.find(x=>x.id===c.id);
    if(original!==piece)delete original.takes.restoreEnd;
    track.clips.sort((x,y)=>x.start-y.start);
    next.tracks=next.tracks.map(t=>t.id===track.id?track:t);
    next.selectedIds=[id];
  });
}
function showPasses(c){
  const panel=$("passes"),list=$("passList");
  const length=c.trimEnd-c.trimStart,offset=passOffset(c);
  panel.hidden=false;
  $("comparePasses").setAttribute("aria-expanded","true");
  $("passTitle").textContent=c.name+" · "+length.toFixed(2)+" s";
  const scroll=list.scrollTop;
  passObserver?.disconnect();
  list.replaceChildren();
  // Only allocate waveform bitmaps for visible passes in long recordings.
  passObserver=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const canvas=entry.target;
      if(entry.isIntersecting)canvas.paint();
      else canvas.width=0;
    }
  },{root:list,rootMargin:"80px"});
  for(let i=0;i<c.takes.count;i++){
    const [a,b]=takeBounds(c,i),available=C.clamp(b-a-offset,0,length);
    const row=document.createElement("div");
    row.className="passRow"+(i===c.takes.index?" active":"");
    row.innerHTML='<button></button><div class="passWave"><canvas></canvas><i hidden></i></div>';
    const button=row.firstChild,wave=row.lastChild,canvas=wave.firstChild,mark=wave.lastChild;
    const source=c.takes.sources?.[i];
    const tag=typeof source?.label==="string"&&source.label.trim()?" · "+source.label.trim().slice(0,24):"";
    button.textContent=(i===c.takes.index?"✓ ":"")+"Take "+(i+1)+tag+(available<length-.000001?" · partial":"");
    button.title=button.textContent;
    button.disabled=available<.003;
    button.onclick=()=>usePass(c,i,0,available);
    list.append(row);
    canvas.style.width=100*available/length+"%";
    if(button.disabled)continue;
    const asset=assets.get(passAsset(c,i));
    const ratio=asset.peaks.length/asset.buffer.duration;
    canvas.paint=()=>draw(canvas,asset.peaks.subarray(Math.floor((a+offset)*ratio),Math.ceil((a+offset+available)*ratio)),i===c.takes.index?"#b7a3ff":"#83869b");
    passObserver.observe(canvas);
    const time=e=>C.clamp((e.clientX-canvas.getBoundingClientRect().left)/canvas.getBoundingClientRect().width,0,1)*available;
    canvas.onpointerdown=e=>{
      if(busy||gesture||e.button!==0)return;
      gesture={pass:wave,id:e.pointerId,start:time(e),x:e.clientX};
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove=e=>{
      if(gesture?.pass!==wave||gesture.id!==e.pointerId)return;
      mark.hidden=false;
      mark.style.left=100*Math.min(gesture.start,time(e))/length+"%";
      mark.style.width=100*Math.abs(gesture.start-time(e))/length+"%";
    };
    canvas.onpointerup=e=>{
      if(gesture?.pass!==wave||gesture.id!==e.pointerId)return;
      const {start,x}=gesture,end=time(e);
      cancelDrag();
      if(Math.abs(x-e.clientX)<4)button.click();
      else usePass(c,i,Math.min(start,end),Math.max(start,end));
    };
    canvas.onpointercancel=()=>cancelDrag();
  }
  list.scrollTop=scroll;
}

// Local agent entry point. The user auditions two aligned renders, then
// explicitly accepts a single reversible change. The source asset stays intact.
window.workspaceAgent=Object.freeze({
  selection(){
    const track=project.tracks.find(t=>t.id===activeTrack);
    const clip=track?.clips.find(c=>c.id===selected);
    if(!clip || selectedIds.length!==1)return null;
    if(!isAudioTrack(track)){
      return {revision,kind:track.kind,trackId:track.id,track:track.name,id:clip.id,name:clip.name,
        startBeat:clip.start,start:seconds(clip.start),lengthBeats:clip.length,duration:seconds(clip.length),
        bpm:project.bpm,notes:C.copy(clip.notes)};
    }
    return {revision,kind:"audio",trackId:track.id,track:track.name,id:clip.id,name:clip.name,start:seconds(clip.start),
      duration:clip.trimEnd-clip.trimStart,voiceEdit:C.copy(clip.voiceEdit||{})};
  },
  state(){
    return {revision,name:project.name,bpm:project.bpm,master:project.master,duration,tracks:C.copy(project.tracks)};
  },
  apply(cmd){
    if(busy||gesture||saving||recording||document.querySelector("dialog[open]"))
      throw Error("Finish the current operation before applying edits.");
    const result=C.applyCommand(project,cmd);
    for(const [i,t] of result.tracks.entries())if(!t.color)t.color=colors[i%colors.length];
    change(next=>{
      next.name=result.name;
      next.bpm=result.bpm;
      next.master=result.master;
      next.tracks=result.tracks;
      if(result.loop && !project.loop || !result.loop && project.loop ||
         (result.loop && project.loop && (Math.abs(seconds(result.loop.start)-project.loop.start)>1e-6 || Math.abs(seconds(result.loop.end)-project.loop.end)>1e-6))){
        next.loop=result.loop?{start:seconds(result.loop.start),end:seconds(result.loop.end)}:null;
        next.cycle=Boolean(next.loop);
      }
      const validIds=new Set(result.tracks.flatMap(t=>t.clips.map(c=>c.id)));
      next.selectedIds=next.selectedIds.filter(id=>validIds.has(id));
      if(!result.tracks.some(t=>t.id===next.activeTrack)) next.activeTrack=result.tracks.at(-1)?.id??null;
    });
    return {revision,bpm:project.bpm,tracks:project.tracks.length};
  },
  setNotes({id,revision:expected,notes,length}){
    if(busy||gesture||saving||recording||document.querySelector("dialog[open]")||
        !id||expected!==revision||!Array.isArray(notes))
      throw Error("Select a valid MIDI region revision and pass a notes array.");
    let foundTrack=null, foundClip=null;
    for(const t of project.tracks)for(const c of t.clips)if(c.id===id){foundTrack=t;foundClip=c;}
    if(!foundClip || !isMidiTrack(foundTrack)) throw Error("MIDI region not found.");
    const nextLen=length!==undefined?Number(length):foundClip.length;
    const normalized=notes.map(n=>({
      id:typeof n.id==="string"&&n.id?n.id:C.uid(),
      pitch:Number(n.pitch),
      beat:Number(n.beat),
      duration:n.duration!==undefined?Number(n.duration):0.5,
      velocity:n.velocity!==undefined?Number(n.velocity):0.8,
    }));
    change(next=>{
      const clip=next.tracks.find(t=>t.id===foundTrack.id).clips.find(c=>c.id===id);
      clip.length=nextLen;
      clip.notes=normalized;
      next.activeTrack=foundTrack.id;
      next.selectedIds=[id];
    });
    const updated=project.tracks.find(t=>t.id===foundTrack.id)?.clips.find(c=>c.id===id);
    return {revision,id,count:updated?.notes.length??0};
  },
  exportMidi(clipId=selected){
    return clipId===null ? C.exportMidiAll(project) : C.exportMidi(project,clipId);
  },
  async propose({id,revision:expected,lowCut=0,presenceDb=0,levelDb=0}){
    if(busy||gesture||saving||document.querySelector("dialog[open]")||
        !id||selected!==id||selectedIds.length!==1||expected!==revision)
      throw Error("Select a clip and verify its revision.");
    const track=project.tracks.find(t=>t.id===activeTrack);
    if(!track || track.kind!=="audio") throw Error("Voice proposals only apply to audio clips.");
    const clip=track.clips.find(c=>c.id===id);
    const voiceEdit={lowCut,presenceDb,levelDb};
    const variant=c=>C.validate({...project,tracks:[{...track,mute:false,solo:false,clips:[{...c,start:0}]}]});
    const a=variant(clip),b=variant({...clip,voiceEdit});
    const range={start:0,end:clip.trimEnd-clip.trimStart};
    const dialog=$("review"),buttons=[$("dry"),$("wet")];
    stop();
    busy=true;
    const nodes=[];
    function finish(keep){
      if(!dialog.open)return;
      for(const {source,gain} of nodes){source.stop();source.disconnect();gain.disconnect();}
      dialog.close();
      busy=false;
      if(keep && expected===revision && selected===id)change(next=>{
        next.tracks.find(t=>t.id===track.id).clips.find(c=>c.id===id).voiceEdit=voiceEdit;
      });
    }
    $("reviewClip").textContent=track.name+" · "+clip.name+" · "+range.end.toFixed(2)+" s";
    $("rejectEdit").onclick=()=>finish(false);
    const accept=()=>finish(true);
    $("keepEdit").onclick=accept;
    dialog.oncancel=e=>{e.preventDefault();finish(false);};
    dialog.onkeydown=e=>e.stopPropagation();
    for(const button of buttons){button.disabled=true;button.setAttribute("aria-pressed","false");}
    $("keepEdit").disabled=true;
    dialog.showModal();
    try{
      const buffers=await Promise.all([a,b].map(data=>renderAudio(data,range,ctx.sampleRate)));
      if(!dialog.open || $("keepEdit").onclick!==accept)return false;
      for(const [i,button] of buttons.entries()){
        button.disabled=false;
        button.onclick=()=>{
          ctx.resume();
          const when=ctx.currentTime;
          if(!nodes.length)for(const buffer of buffers){
            const source=ctx.createBufferSource(),gain=ctx.createGain();
            source.buffer=buffer;
            source.loop=true;
            gain.gain.value=0;
            source.connect(gain).connect(listenBus());
            source.start(when+.025);
            nodes.push({source,gain});
          }
          nodes.forEach(({gain},j)=>{
            gain.gain.setTargetAtTime(i===j?1:0,when,.005);
            buttons[j].setAttribute("aria-pressed",String(i===j));
          });
        };
      }
      $("keepEdit").disabled=false;
      return true;
    }catch(error){if($("keepEdit").onclick===accept)finish(false);throw error;}
  }
});

if($("notesPane")){
  const pane=$("notesPane"), view=$("notesView"), input=$("notesInput"),
        toggle=$("toggleNotes"), modeBtn=$("notesMode"), resizer=$("notesResize");
  const PLACEHOLDER="Write lyrics, timestamps (e.g. 1:24.5), or ranges (e.g. 1:20 – 1:36)…";
  let text="", frontmatter="", lines=[""], activeLine=-1, activeEditor=null,
      sourceMode=false, fontSize=14, pendingClick=null, suppressBlur=false;
  let history=[], future=[], lastSnapAt=0, lastSnapLine=-1;
  try{
    const savedSize=Number(localStorage.getItem("simple-daw-notes-size"));
    if(savedSize>=11 && savedSize<=24)fontSize=savedSize;
    const savedW=Number(localStorage.getItem("simple-daw-notes-width"));
    if(savedW>=240 && savedW<=760)pane.style.setProperty("--notes-w",savedW+"px");
  }catch{}
  pane.style.setProperty("--notes-size",fontSize+"px");

  function splitDoc(raw){
    const s=typeof raw==="string"?raw:"";
    const m=s.match(/^(---\r?\n[\s\S]*?\r?\n---\r?\n*)/);
    frontmatter=m?m[1]:"";
    const body=m?s.slice(m[1].length):s;
    lines=body.length?body.split(/\r?\n/):[""];
  }
  function joinDoc(){
    const body=lines.join("\n");
    return (!frontmatter && !body)?"":frontmatter+body;
  }
  function syncText(dirtyMark=true){
    text=joinDoc();
    input.value=text;
    if(dirtyMark && typeof markDirty==="function")markDirty();
  }
  function snapshot(pos){
    return {lines:lines.slice(),activeLine,pos:pos??(activeEditor?activeEditor.selectionStart:0)};
  }
  function pushHistory(force=false,pos){
    const now=Date.now();
    if(!force && activeLine===lastSnapLine && now-lastSnapAt<600)return;
    history.push(snapshot(pos));
    if(history.length>100)history.shift();
    future=[];
    lastSnapAt=now;
    lastSnapLine=activeLine;
  }
  function restoreSnap(snap){
    lines=snap.lines.length?snap.lines.slice():[""];
    syncText(true);
    activeLine=-1;activeEditor=null;
    renderAll();
    if(snap.activeLine>=0 && snap.activeLine<lines.length){
      openLine(snap.activeLine,Math.min(snap.pos,lines[snap.activeLine].length));
    }
  }
  function parseStamp(s){
    const parts=s.split(":");
    return Number(parts[0])*60+Number(parts[1]);
  }
  function makeStampNode(tok){
    if(/[–-]/.test(tok)){
      const [a,b]=tok.split(/[–-]/).map(x=>parseStamp(x.trim()));
      if(Number.isFinite(a) && Number.isFinite(b) && b>a){
        const btn=document.createElement("button");
        btn.type="button";btn.className="note-range";btn.textContent=tok;
        btn.title="Loop and jump to "+tok;
        btn.onpointerdown=btn.onmousedown=e=>e.stopPropagation();
        btn.onclick=e=>{
          e.stopPropagation();
          if(!duration)return;
          const s=Math.min(a,duration), en=Math.min(b,duration);
          if(en>s+.05)setLoop({start:s,end:en},true);
          followPlayhead=true;
          autoScrollX(s*scale-48);
          seek(s);
        };
        return btn;
      }
    }else{
      const t=parseStamp(tok);
      if(Number.isFinite(t)){
        const btn=document.createElement("button");
        btn.type="button";btn.className="note-cue";btn.textContent=tok;
        btn.title="Jump to "+tok;
        btn.onpointerdown=btn.onmousedown=e=>e.stopPropagation();
        btn.onclick=e=>{
          e.stopPropagation();
          if(!duration)return;
          const target=Math.min(t,duration);
          followPlayhead=true;
          autoScrollX(target*scale-64);
          seek(target);
        };
        return btn;
      }
    }
    return null;
  }
  const RANGE_EXACT=/^\d{1,2}:\d{2}(?:\.\d{1,2})?\s*[–-]\s*\d{1,2}:\d{2}(?:\.\d{1,2})?$/;
  const CUE_EXACT=/^\d{1,2}:\d{2}(?:\.\d{1,2})?$/;
  function appendInline(el, line){
    const re=/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\b\d{1,2}:\d{2}(?:\.\d{1,2})?\s*[–-]\s*\d{1,2}:\d{2}(?:\.\d{1,2})?\b|\b\d{1,2}:\d{2}(?:\.\d{1,2})?\b|\[[^\]\n]{1,64}\])/g;
    let last=0, m;
    while((m=re.exec(line))){
      if(m.index>last)el.append(line.slice(last,m.index));
      const tok=m[0];
      if(tok.startsWith("`") && tok.endsWith("`")){
        const inner=tok.slice(1,-1).trim();
        if(inner==="|"){
          const bar=document.createElement("span");
          bar.className="note-bar";bar.textContent="|";
          el.append(bar);
        }else if(RANGE_EXACT.test(inner) || CUE_EXACT.test(inner)){
          el.append(makeStampNode(inner)||inner);
        }else{
          const code=document.createElement("span");
          code.className="note-code";code.textContent=tok.slice(1,-1);
          el.append(code);
        }
      }else if(tok.startsWith("**") && tok.endsWith("**") && tok.length>4){
        const b=document.createElement("strong");
        appendInline(b,tok.slice(2,-2));
        el.append(b);
      }else if(tok.startsWith("*") && tok.endsWith("*") && tok.length>2){
        const em=document.createElement("em");
        appendInline(em,tok.slice(1,-1));
        el.append(em);
      }else if(tok.startsWith("[")){
        const s=document.createElement("span");
        s.className="note-role";s.textContent=tok;
        el.append(s);
      }else{
        el.append(makeStampNode(tok)||tok);
      }
      last=re.lastIndex;
    }
    if(last<line.length)el.append(line.slice(last));
  }
  function classifyLine(raw){
    const trimmed=raw.trim();
    if(!trimmed)return {cls:"note-row note-gap",content:"",prefixLen:0,kind:"gap"};
    if(trimmed==="---" || trimmed==="***")return {cls:"note-row note-hr",content:"",prefixLen:0,kind:"hr"};
    if(trimmed.startsWith("```"))return {cls:"note-row note-fence",content:raw,prefixLen:0,kind:"fence"};
    let m=raw.match(/^(\s*###+\s+)(.*)$/);
    if(m)return {cls:"note-row note-h3",content:m[2],prefixLen:m[1].length,kind:"h3"};
    m=raw.match(/^(\s*##\s+)(.*)$/);
    if(m)return {cls:"note-row note-h2",content:m[2],prefixLen:m[1].length,kind:"h2"};
    m=raw.match(/^(\s*#\s+)(.*)$/);
    if(m)return {cls:"note-row note-h1",content:m[2],prefixLen:m[1].length,kind:"h1"};
    m=raw.match(/^(\s*>\s?)(.*)$/);
    if(m)return {cls:"note-row note-line note-meta",content:m[2],prefixLen:m[1].length,kind:"meta"};
    return {cls:"note-row note-line",content:raw,prefixLen:0,kind:"line"};
  }
  function isDocEmpty(){
    return lines.length===1 && !lines[0].trim();
  }
  function renderRowDisplay(row, idx){
    const raw=lines[idx]??"";
    const info=classifyLine(raw);
    row.className=info.cls;
    row.dataset.line=String(idx);
    row.replaceChildren();
    if(idx===0 && isDocEmpty())row.setAttribute("data-placeholder",PLACEHOLDER);
    else row.removeAttribute("data-placeholder");
    if(info.kind==="hr" || info.kind==="gap")return;
    appendInline(row,info.content);
  }
  function autoSize(ed){
    if(!ed)return;
    ed.style.height="0px";
    ed.style.height=Math.max(ed.scrollHeight,Math.ceil(fontSize*1.55))+"px";
  }
  let mirror=null;
  function isOnVisualEdge(ed, edge){
    const pos=ed.selectionStart;
    if(pos!==ed.selectionEnd)return false;
    if(!ed.value.length)return true;
    const cs=getComputedStyle(ed);
    const lh=parseFloat(cs.lineHeight)||fontSize*1.55;
    if(ed.scrollHeight<=lh*1.55)return true;
    if(!mirror){
      mirror=document.createElement("div");
      mirror.setAttribute("aria-hidden","true");
      Object.assign(mirror.style,{position:"fixed",left:"-9999px",top:"0",visibility:"hidden",pointerEvents:"none",whiteSpace:"pre-wrap",wordBreak:"break-word"});
      document.body.append(mirror);
    }
    mirror.style.width=ed.clientWidth+"px";
    mirror.style.font=cs.font;
    mirror.style.lineHeight=cs.lineHeight;
    mirror.style.letterSpacing=cs.letterSpacing;
    mirror.textContent=ed.value.slice(0,pos)+"\u200b";
    const preH=mirror.offsetHeight;
    if(edge==="top")return preH<=lh*1.35;
    mirror.textContent=ed.value+"\u200b";
    const fullH=mirror.offsetHeight;
    return fullH-preH<lh*0.65;
  }
  function clickOffsetInRow(row, x, y){
    let node=null, offset=0;
    if(document.caretPositionFromPoint){
      const p=document.caretPositionFromPoint(x,y);
      if(p){node=p.offsetNode;offset=p.offset;}
    }else if(document.caretRangeFromPoint){
      const r=document.caretRangeFromPoint(x,y);
      if(r){node=r.startContainer;offset=r.startOffset;}
    }
    if(!node || !row.contains(node))return Infinity;
    let total=0;
    if(node.nodeType===Node.TEXT_NODE){
      const w=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
      let cur;
      while((cur=w.nextNode())){
        if(cur===node)return total+offset;
        total+=cur.nodeValue.length;
      }
      return total;
    }
    const stop=node.childNodes[offset]||null;
    const w=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
    let cur;
    while((cur=w.nextNode())){
      if(stop && (cur===stop || stop.contains(cur)))return total;
      total+=cur.nodeValue.length;
    }
    return total;
  }
  function rowEl(idx){
    return view.querySelector(`.note-row[data-line="${idx}"]`);
  }
  function reindexRows(){
    let idx=0;
    for(const child of view.children){
      if(child.classList.contains("note-row"))child.dataset.line=String(idx++);
    }
  }
  function closeLine(){
    if(activeLine<0)return;
    const prev=activeLine, ed=activeEditor;
    activeLine=-1;
    activeEditor=null;
    suppressBlur=true;
    if(ed && document.activeElement===ed)ed.blur();
    const row=rowEl(prev);
    if(row && prev<lines.length)renderRowDisplay(row,prev);
    suppressBlur=false;
  }
  function openLine(idx, pos=Infinity){
    if(sourceMode)return;
    if(idx<0 || idx>=lines.length)return;
    if(activeLine===idx && activeEditor){
      const clamped=Math.max(0,Math.min(lines[idx].length,pos));
      activeEditor.focus({preventScroll:true});
      activeEditor.setSelectionRange(clamped,clamped);
      return;
    }
    suppressBlur=true;
    const old=activeLine;
    activeLine=idx;
    if(old>=0 && old<lines.length){
      const oldRow=rowEl(old);
      if(oldRow)renderRowDisplay(oldRow,old);
    }
    const row=rowEl(idx);
    if(!row){suppressBlur=false;activeLine=-1;return;}
    const raw=lines[idx];
    const info=classifyLine(raw);
    row.className=info.cls+" is-editing";
    row.removeAttribute("data-placeholder");
    row.replaceChildren();
    const ed=document.createElement("textarea");
    ed.className="note-editor";
    ed.rows=1;
    ed.spellcheck=false;
    ed.setAttribute("aria-label","Line "+(idx+1));
    if(idx===0 && isDocEmpty())ed.placeholder=PLACEHOLDER;
    ed.value=raw;
    row.append(ed);
    activeEditor=ed;
    autoSize(ed);
    const clamped=Math.max(0,Math.min(raw.length,pos));
    ed.focus({preventScroll:true});
    ed.setSelectionRange(clamped,clamped);
    suppressBlur=false;

    ed.oninput=()=>{
      pushHistory(false,Math.max(0,ed.selectionStart-1));
      lines[activeLine]=ed.value;
      const nextInfo=classifyLine(ed.value);
      row.className=nextInfo.cls+" is-editing";
      autoSize(ed);
      syncText(true);
    };
    ed.onpaste=e=>{
      const clip=e.clipboardData?.getData("text/plain");
      if(!clip || !/\r?\n/.test(clip))return;
      e.preventDefault();
      pushHistory(true,ed.selectionStart);
      const parts=clip.split(/\r?\n/);
      const s=ed.selectionStart, en=ed.selectionEnd;
      const before=ed.value.slice(0,s), after=ed.value.slice(en);
      const inserted=[before+parts[0],...parts.slice(1,-1),parts[parts.length-1]+after];
      const targetLine=activeLine+inserted.length-1;
      const targetPos=parts[parts.length-1].length;
      lines.splice(activeLine,1,...inserted);
      syncText(true);
      activeLine=-1;activeEditor=null;
      renderAll();
      openLine(targetLine,targetPos);
    };
    ed.onkeydown=e=>{
      const mod=e.metaKey||e.ctrlKey;
      if(mod && e.key.toLowerCase()==="z"){
        e.preventDefault();e.stopPropagation();
        if(e.shiftKey){
          if(future.length){history.push(snapshot());restoreSnap(future.pop());}
        }else if(history.length){
          future.push(snapshot());restoreSnap(history.pop());
        }
        return;
      }
      if(mod && e.key.toLowerCase()==="y"){
        e.preventDefault();e.stopPropagation();
        if(future.length){history.push(snapshot());restoreSnap(future.pop());}
        return;
      }
      if(e.key==="Escape" && !recording){
        e.preventDefault();e.stopPropagation();
        closeLine();
        return;
      }
      if(e.key==="Enter" && !e.shiftKey){
        e.preventDefault();
        pushHistory(true,ed.selectionStart);
        const s=ed.selectionStart, en=ed.selectionEnd;
        const before=ed.value.slice(0,s), after=ed.value.slice(en);
        const cur=activeLine;
        lines[cur]=before;
        lines.splice(cur+1,0,after);
        syncText(true);
        const newRow=document.createElement("div");
        renderRowDisplay(newRow,cur+1);
        row.after(newRow);
        reindexRows();
        openLine(cur+1,0);
        return;
      }
      if(e.key==="Backspace" && ed.selectionStart===0 && ed.selectionEnd===0 && activeLine>0){
        e.preventDefault();
        pushHistory(true,0);
        const cur=activeLine;
        const prevLen=lines[cur-1].length;
        lines[cur-1]+=ed.value;
        lines.splice(cur,1);
        syncText(true);
        suppressBlur=true;
        row.remove();
        activeLine=-1;activeEditor=null;
        reindexRows();
        suppressBlur=false;
        openLine(cur-1,prevLen);
        return;
      }
      if(e.key==="Delete" && ed.selectionStart===ed.value.length && ed.selectionEnd===ed.value.length && activeLine<lines.length-1){
        e.preventDefault();
        pushHistory(true,ed.selectionStart);
        const cur=activeLine, keepPos=ed.value.length;
        const nextRow=rowEl(cur+1);
        lines[cur]+=lines[cur+1];
        lines.splice(cur+1,1);
        syncText(true);
        if(nextRow)nextRow.remove();
        reindexRows();
        ed.value=lines[cur];
        ed.setSelectionRange(keepPos,keepPos);
        autoSize(ed);
        return;
      }
      if(e.key==="ArrowUp" && activeLine>0 && isOnVisualEdge(ed,"top")){
        e.preventDefault();
        const col=ed.selectionStart;
        openLine(activeLine-1,Math.min(col,lines[activeLine-1].length));
        return;
      }
      if(e.key==="ArrowDown" && activeLine<lines.length-1 && isOnVisualEdge(ed,"bottom")){
        e.preventDefault();
        const col=ed.selectionStart;
        openLine(activeLine+1,Math.min(col,lines[activeLine+1].length));
        return;
      }
      if(e.key==="ArrowLeft" && ed.selectionStart===0 && ed.selectionEnd===0 && activeLine>0){
        e.preventDefault();
        openLine(activeLine-1,lines[activeLine-1].length);
        return;
      }
      if(e.key==="ArrowRight" && ed.selectionStart===ed.value.length && ed.selectionEnd===ed.value.length && activeLine<lines.length-1){
        e.preventDefault();
        openLine(activeLine+1,0);
      }
    };
    ed.onblur=()=>{
      if(suppressBlur)return;
      closeLine();
    };
  }
  function renderAll(){
    view.replaceChildren();
    for(let i=0;i<lines.length;i++){
      const div=document.createElement("div");
      renderRowDisplay(div,i);
      view.append(div);
    }
    const tail=document.createElement("div");
    tail.className="note-tail";
    view.append(tail);
  }
  view.addEventListener("mousedown",e=>{
    pendingClick=null;
    if(e.button!==0 || sourceMode)return;
    if(e.target.closest(".note-cue,.note-range,.note-editor"))return;
    const row=e.target.closest(".note-row");
    if(row){
      const idx=Number(row.dataset.line);
      const info=classifyLine(lines[idx]||"");
      const visOff=clickOffsetInRow(row,e.clientX,e.clientY);
      const rawOff=Number.isFinite(visOff)?Math.min((lines[idx]||"").length,visOff+info.prefixLen):Infinity;
      pendingClick={idx,pos:rawOff};
    }else if(e.target===view || e.target.classList.contains("note-tail")){
      pendingClick={tail:true};
    }
  });
  view.addEventListener("click",e=>{
    if(sourceMode)return;
    if(e.target.closest(".note-cue,.note-range,.note-editor"))return;
    const sel=window.getSelection();
    if(sel && !sel.isCollapsed){pendingClick=null;return;}
    const click=pendingClick;
    pendingClick=null;
    if(click && click.tail){
      const last=lines.length-1;
      if(lines[last].trim()){
        pushHistory(true);
        lines.push("");
        syncText(true);
        const newRow=document.createElement("div");
        renderRowDisplay(newRow,last+1);
        const tail=view.querySelector(".note-tail");
        if(tail)tail.before(newRow);else view.append(newRow);
        reindexRows();
        openLine(last+1,0);
      }else{
        openLine(last,0);
      }
      return;
    }
    if(click && Number.isInteger(click.idx)){
      openLine(click.idx,click.pos);
      return;
    }
    const row=e.target.closest(".note-row");
    if(row){
      const idx=Number(row.dataset.line);
      openLine(idx,Infinity);
    }
  });

  document.addEventListener("pointerdown",e=>{
    if(!pane.contains(e.target)){
      if(activeLine>=0)closeLine();
      if(document.activeElement===input)input.blur();
    }else if(e.target.closest?.(".note-cue,.note-range")){
      if(activeLine>=0)closeLine();
    }
  },true);

  function setOpen(open){
    pane.hidden=!open;
    toggle.setAttribute("aria-pressed",String(open));
    if(open && !sourceMode){
      if(!view.children.length)renderAll();
      if(isDocEmpty())openLine(0,0);
    }
    requestAnimationFrame(()=>{
      if(activeEditor)autoSize(activeEditor);
      if(duration)layout();
    });
  }
  function setMode(rawMode){
    sourceMode=!!rawMode;
    if(sourceMode){
      closeLine();
      input.value=text;
    }else{
      splitDoc(input.value);
      text=joinDoc();
      renderAll();
    }
    view.hidden=sourceMode;
    input.hidden=!sourceMode;
    modeBtn.textContent=sourceMode?"Preview":"Source";
    modeBtn.setAttribute("aria-pressed",String(sourceMode));
    if(sourceMode)input.focus();
  }
  function bumpFont(delta){
    fontSize=C.clamp(fontSize+delta,11,24);
    pane.style.setProperty("--notes-size",fontSize+"px");
    if(activeEditor)autoSize(activeEditor);
    try{localStorage.setItem("simple-daw-notes-size",String(fontSize));}catch{}
  }
  toggle.onclick=()=>setOpen(pane.hidden);
  $("closeNotes").onclick=()=>{closeLine();setOpen(false);};
  modeBtn.onclick=()=>setMode(!sourceMode);
  $("notesSmaller").onclick=()=>bumpFont(-1);
  $("notesLarger").onclick=()=>bumpFont(+1);
  input.oninput=()=>{
    text=input.value;
    splitDoc(text);
    if(typeof markDirty==="function")markDirty();
  };
  resizer.onpointerdown=e=>{
    e.preventDefault();
    pane.classList.add("resizing");
    const startX=e.clientX, startW=pane.offsetWidth;
    const move=ev=>{
      const w=C.clamp(Math.round(startW+(startX-ev.clientX)),240,Math.min(760,Math.round(window.innerWidth*.6)));
      pane.style.setProperty("--notes-w",w+"px");
      if(activeEditor)autoSize(activeEditor);
      try{localStorage.setItem("simple-daw-notes-width",String(w));}catch{}
    };
    const up=()=>{
      pane.classList.remove("resizing");
      window.removeEventListener("pointermove",move);
      window.removeEventListener("pointerup",up);
      if(duration)layout();
    };
    window.addEventListener("pointermove",move);
    window.addEventListener("pointerup",up);
  };
  window.workspaceNotes={
    get:()=>text,
    load(nextText){
      text=typeof nextText==="string"?nextText:"";
      splitDoc(text);
      input.value=text;
      activeLine=-1;activeEditor=null;history=[];future=[];
      if(sourceMode)setMode(false);
      else renderAll();
      if(text.trim())setOpen(true);
      else setOpen(false);
    }
  };
  renderAll();
}
if($("mixes")){
  const bar=$("mixes");
  let groups=[], bindings=[];
  function resolveIds(ids){
    const byId=new Map(project.tracks.map(t=>[t.id,t]));
    return (ids||[]).map(id=>byId.get(id)).filter(Boolean);
  }
  function isOptionActive(opt){
    const on=resolveIds(opt.on), off=resolveIds(opt.off);
    return on.length>0 && on.every(t=>!t.mute) && off.every(t=>t.mute);
  }
  function applyOption(opt){
    if(busy || gesture || recording)return false;
    const on=resolveIds(opt.on), off=resolveIds(opt.off);
    if(!on.length && !off.length)return false;
    const transferSolo=off.some(t=>t.solo) && !on.some(t=>t.solo);
    const changed=on.some(t=>t.mute || (transferSolo && !t.solo))
      || off.some(t=>!t.mute || t.solo);
    if(!changed)return false;
    rememberEdit();
    for(const t of on){
      t.mute=false;
      if(transferSolo)t.solo=true;
    }
    for(const t of off){
      t.mute=true;
      t.solo=false;
    }
    for(const t of [...on,...off]){
      const row=$(t.id);
      if(!row)continue;
      const [m,s]=row.querySelectorAll(".tools button");
      if(m)m.setAttribute("aria-pressed",String(t.mute));
      if(s)s.setAttribute("aria-pressed",String(t.solo));
    }
    markDirty();
    levels();
    return true;
  }
  function sync(){
    for(const {button,opt} of bindings){
      const hasTracks=resolveIds(opt.on).length>0 || resolveIds(opt.off).length>0;
      button.disabled=!hasTracks;
      button.setAttribute("aria-pressed",String(hasTracks && isOptionActive(opt)));
    }
  }
  function draw(){
    bar.replaceChildren();
    bindings=[];
    bar.hidden=!groups.length;
    for(const g of groups){
      const wrap=document.createElement("div");
      wrap.className="mix-group";
      wrap.setAttribute("role","group");
      wrap.setAttribute("aria-label",g.label);
      const lbl=document.createElement("span");
      lbl.className="mix-label";
      lbl.textContent=g.label;
      wrap.append(lbl);
      for(const opt of g.options){
        const btn=document.createElement("button");
        btn.type="button";
        btn.className="mix-btn";
        btn.setAttribute("aria-pressed","false");
        if(opt.color)btn.style.setProperty("--tone",opt.color);
        btn.title=g.label+": "+opt.label+(opt.key?" (Key "+opt.key+")":"");
        if(opt.key){
          const k=document.createElement("span");
          k.className="mix-key";
          k.textContent=opt.key;
          btn.append(k);
        }
        btn.append(document.createTextNode(opt.label));
        btn.onclick=()=>applyOption(opt);
        wrap.append(btn);
        bindings.push({button:btn,opt});
      }
      bar.append(wrap);
    }
    sync();
  }
  document.addEventListener("keydown",e=>{
    if(bar.hidden || e.metaKey || e.ctrlKey || e.altKey)return;
    if(document.querySelector("dialog[open]") || e.target?.matches?.("input,textarea,select,[contenteditable]"))return;
    const hit=bindings.find(b=>b.opt.key===e.key);
    if(!hit || hit.button.disabled)return;
    e.preventDefault();
    applyOption(hit.opt);
  });
  window.workspaceMixes={
    get:()=>C.copy(groups),
    load(nextGroups){
      groups=Array.isArray(nextGroups)?C.copy(nextGroups):[];
      draw();
    },
    sync,
    apply:applyOption,
  };
}
window.workspaceMidiHost={
  getProject:()=>project,
  getSelection:()=>({selected,selectedIds,activeTrack}),
  getAudioContext:()=>ctx,
  ensureAudio,
  getListenBus:()=>listenBus(),
  isRunning:()=>running,
  getPosition:()=>now(),
  getRecording:()=>recording,
  getLoop:()=>({loop,cycle}),
  isBusy:()=>Boolean(busy||gesture),
  seconds,
  beats,
  seek:at=>{
    const clamped=C.clamp(at,0,duration);
    if(cycle && (clamped<loop.start || clamped>=loop.end)) setLoop(loop,false,clamped);
    else seek(clamped);
  },
  change,
  notify,
  layout,
  stopPlayback:()=>stop(),
  select:(id,trackId)=>select(id,trackId),
  exportClip:id=>exportMidiClip(id),
};
