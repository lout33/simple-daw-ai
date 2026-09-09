const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const V = require("./midi_vocal.js");

function buffer(channels=[[0,.5,-.5,0]], sampleRate=4) {
  return {length:channels[0].length, numberOfChannels:channels.length,
    sampleRate, duration:channels[0].length/sampleRate, getChannelData:c=>Float32Array.from(channels[c])};
}
function context() {
  const nodes=[];
  return {nodes, createBufferSource(){
    const node={connect(){},disconnect(){this.disconnected=true;},stop(){this.stopped=true;},
      start(...args){this.args=args;}};
    nodes.push(node);return node;
  }};
}
const note={id:"original",layer:"lead",midi:60,beat:1,duration:2,velocity:.7,lyric:"hello"};

test("editor inline script compiles and vocal script is included",()=>{
  const html=fs.readFileSync(path.join(__dirname,"midi_editor.html"),"utf8");
  assert.match(html,/<script src="\/midi_vocal.js"><\/script>/);
  new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
});
test("standalone editor starts blank without source songs or external singing apps",()=>{
  const html=fs.readFileSync(path.join(__dirname,"midi_editor.html"),"utf8");
  assert.doesNotMatch(html,/TO_AI_SOURCE|LAB_SOURCE|production_learning_lab|\/openutau/);
  assert.match(html,/simple-daw-midi:/);
  const definition=html.match(/function blankData\(name="untitled"\) \{([\s\S]*?)\n\}/);
  assert.ok(definition);
  const blank=new Function("name",definition[1])("untitled");
  assert.equal(blank.tempo_bpm,120);
  assert.deepEqual(blank.time_signature,[4,4]);
  assert.equal(blank.bars,8);
  assert.deepEqual(blank.notes,[]);
  assert.equal(blank.sound_palette,"basic-synth");
  assert.match(html,/if \(!\(isMidiPath\(currentSource\) && await tryLoadMidiFile\(currentSource\)\)\) \{/);
});
test("audio timeline is independently branded and its script compiles",()=>{
  const html=fs.readFileSync(path.join(__dirname,"editor.html"),"utf8");
  assert.match(html,/<title>Simple DAW — Audio timeline<\/title>/);
  assert.doesNotMatch(html,/Shape of AI|Claude renders real mix/);
  new Function(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
});
test("fingerprint tracks musical changes but ignores selection IDs and ordering",()=>{
  const second={...note,id:"second",beat:3,midi:64};
  const original=V.fingerprint(76,[note,second]);
  assert.equal(original,V.fingerprint(76,[second,{...note,id:"other",label:"display name"}]));
  for(const changed of [{midi:61},{beat:2},{duration:3},{lyric:"goodbye"},{velocity:.8}])
    assert.notEqual(original,V.fingerprint(76,[{...note,...changed},second]));
  assert.notEqual(original,V.fingerprint(80,[note,second]));
});
test("normalization clamps controls and rejects external/traversal paths",()=>{
  for(const value of ["https://example.com/audio.wav","midi_audio/../secret.wav","/private.wav","midi_audio/a/b.wav"])
    assert.equal(V.normalizeClip({path:value}),null);
  const clip=V.normalizeClip({path:"midi_audio/abc.wav",start_seconds:Infinity,gain_db:100});
  assert.equal(clip.start_seconds,0);assert.equal(clip.gain_db,6);
});
test("gain, mute, solo and simultaneous solo have consistent semantics",()=>{
  const normal=V.normalizeMix();
  assert.equal(V.gainValue(normal,normal),1);
  assert.equal(V.gainValue({...normal,muted:true},normal),0);
  assert.equal(V.gainValue(normal,{...normal,solo:true}),0);
  assert.equal(V.gainValue({...normal,solo:true},{...normal,solo:true}),1);
  assert.equal(V.gainValue({...normal,solo:true,muted:true},normal),0);
  assert.ok(Math.abs(V.gainValue({...normal,gain_db:-6},normal)-.501187)<.00001);
});
test("waveform includes transients, final partial bucket and both stereo channels",()=>{
  const peaks=V.buildPeaks(buffer([[0,.9,0,0,-.8],[0,-.9,0,.75,0]]),2);
  assert.equal(peaks.min.length,3);
  assert.ok(peaks.min[0]<-.89);assert.ok(peaks.max[0]>.89);
  assert.equal(peaks.max[1],.75);assert.ok(peaks.min[2]<-.79);
});
test("clip starting later schedules from its beginning on shared audio clock",()=>{
  assert.deepEqual(V.segment(2,10,0,20,100),{when:102,offset:0,duration:10});
});
test("seek inside audio trims source and respects phrase loop end",()=>{
  assert.deepEqual(V.segment(.25,10,3,5,100),{when:100,offset:2.75,duration:2});
});
test("negative alignment trims audio before timeline zero",()=>{
  assert.deepEqual(V.segment(-.5,4,0,8,100),{when:100,offset:.5,duration:3.5});
});
test("non-overlapping and empty regions schedule no audio",()=>{
  assert.equal(V.segment(10,2,0,4,100),null);
  assert.equal(V.segment(0,2,3,4,100),null);
  assert.equal(V.segment(0,2,1,1,100),null);
});
test("schedule creates a fresh source each loop with the same trim and duration",()=>{
  const ctx=context(),buf=buffer();
  const first=V.schedule(ctx,{},buf,0,.25,.75,10);
  const next=V.schedule(ctx,{},buf,0,.25,.75,10.5);
  assert.deepEqual(first.args,[10,.25,.5]);assert.deepEqual(next.args,[10.5,.25,.5]);
  assert.notEqual(first,next);
});
test("track stops old source on seek/replay and includes vocal tail",()=>{
  const track=new V.Track(),ctx=context();
  track.clip=V.normalizeClip({path:"midi_audio/a.wav",start_seconds:2});
  track.buffer=buffer();
  assert.equal(track.end(),3);
  track.play(ctx,{},0,10,100);const first=track.node;
  track.play(ctx,{},2.5,3,101);
  assert.equal(first.stopped,true);assert.equal(first.disconnected,true);
  assert.deepEqual(track.node.args,[101,.5,.5]);
  track.stop();assert.equal(track.node,null);
});
test("serialization preserves placement, mix, provenance and previous takes",()=>{
  const track=new V.Track();
  track.clip=V.normalizeClip({path:"midi_audio/a.wav",name:"Take A",start_seconds:-.2,
    gain_db:-4,muted:true,source_fingerprint:V.fingerprint(76,[note]),
    previous_takes:[{path:"midi_audio/older.wav",name:"Older"}]});
  const saved=track.serialize();assert.deepEqual(V.normalizeClip(saved),saved);
  saved.start_seconds=4;assert.equal(track.clip.start_seconds,-.2);
});
test("load uses offline decoding without creating a realtime context",async t=>{
  const buf=buffer();
  t.mock.method(globalThis,"fetch",async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(8)}));
  const old=globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext=class {decodeAudioData(){return Promise.resolve(buf);}};
  t.after(()=>{globalThis.OfflineAudioContext=old;});
  const track=new V.Track();await track.load({path:"midi_audio/a.wav"});
  assert.equal(track.buffer,buf);assert.ok(track.peaks);assert.equal(track.loading,false);
});
test("missing asset retains saved metadata and reports an actionable error",async t=>{
  t.mock.method(globalThis,"fetch",async()=>({ok:false,status:404}));
  const track=new V.Track();await track.load({path:"midi_audio/missing.wav"});
  assert.equal(track.buffer,null);assert.equal(track.clip.path,"midi_audio/missing.wav");
  assert.match(track.error,/404/);assert.equal(track.loading,false);
});
test("switching projects cancels a pending vocal load",async t=>{
  let complete;
  t.mock.method(globalThis,"fetch",()=>new Promise(resolve=>{complete=resolve;}));
  const old=globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext=class {decodeAudioData(){return Promise.resolve(buffer());}};
  t.after(()=>{globalThis.OfflineAudioContext=old;});
  const track=new V.Track(),pending=track.load({path:"midi_audio/a.wav"});
  track.clear();complete({ok:true,arrayBuffer:async()=>new ArrayBuffer(8)});
  await pending;assert.equal(track.buffer,null);assert.equal(track.clip,null);
});
test("replacement preserves old take, alignment and controls",async t=>{
  const old=globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext=class {decodeAudioData(){return Promise.resolve(buffer());}};
  t.after(()=>{globalThis.OfflineAudioContext=old;});
  t.mock.method(globalThis,"fetch",async()=>({ok:true,json:async()=>({path:"midi_audio/new.wav",name:"new.wav"})}));
  const track=new V.Track();
  track.clip=V.normalizeClip({path:"midi_audio/old.wav",start_seconds:.4,gain_db:-6});
  const result=await track.importFile({name:"new.wav",size:8,arrayBuffer:async()=>new ArrayBuffer(8)},"source");
  assert.equal(result,true);assert.equal(track.clip.start_seconds,.4);assert.equal(track.clip.gain_db,-6);
  assert.equal(track.clip.previous_takes[0].path,"midi_audio/old.wav");
  assert.equal(track.clip.source_fingerprint,"source");
});
test("failed upload leaves the old vocal intact",async t=>{
  const old=globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext=class {decodeAudioData(){return Promise.resolve(buffer());}};
  t.after(()=>{globalThis.OfflineAudioContext=old;});
  t.mock.method(globalThis,"fetch",async()=>({ok:false,status:500}));
  const track=new V.Track();track.clip=V.normalizeClip({path:"midi_audio/old.wav"});
  const result=await track.importFile({name:"new.wav",size:8,arrayBuffer:async()=>new ArrayBuffer(8)},"source");
  assert.equal(result,false);assert.equal(track.clip.path,"midi_audio/old.wav");assert.match(track.error,/500/);
});
