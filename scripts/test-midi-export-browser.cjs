/* Run a read-only static server first:
 * python3 -m http.server 18104 --bind 127.0.0.1
 * Then: node scripts/test-midi-export-browser.cjs
 * Requires agent-browser. Uses a unique browser and temporary synthetic files. */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict'), C = require('../studio-core.js');
const session = `midi-export-${process.pid}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daw-midi-export-'));
const run = (...args) => execFileSync('agent-browser', ['--session', session, ...args], { encoding: 'utf8', timeout: 30000 }).trim();
const evaluate = code => JSON.parse(run('eval', code));
const ready = () => evaluate(`(async()=>{for(let i=0;i<200;i++){if(!document.body.hasAttribute('aria-busy'))return true;await new Promise(r=>setTimeout(r,25))}throw Error('busy timeout')})()`);
const state = () => evaluate(`({selection:document.querySelector('.clip.selected')?.dataset.focus,note:document.getElementById('note-select').value,undo:document.getElementById('undo').disabled,redo:document.getElementById('redo').disabled,save:document.getElementById('save-state').textContent})`);
const draft = () => evaluate(`(async()=>{for(let i=0;i<200&&document.getElementById('save-state').textContent!=='Draft saved in this browser';i++)await new Promise(r=>setTimeout(r,25));const db=await new Promise(r=>{const q=indexedDB.open('simple-daw-studio',1);q.onsuccess=()=>r(q.result)});const p=await new Promise(r=>{const q=db.transaction('drafts').objectStore('drafts').get('current');q.onsuccess=()=>r(q.result.project)});db.close();return p})()`);
try {
  const p = C.blank(); p.bpm = 96; p.name = 'Synthetic MIDI export';
  const melody = C.track('piano', 1), clip = C.region('piano', 8.125);
  clip.name = 'Vocal melody'; clip.notes = [
    { id:C.uid(), pitch:60, beat:1/3, duration:2/3, velocity:.01 },
    { id:C.uid(), pitch:60, beat:1, duration:.5, velocity:.8 },
  ];
  melody.clips.push(clip, C.region('piano', 20)); p.tracks.push(melody);
  for(const kind of ['piano','drums']) { const t=C.track(kind,2), c=C.region(kind);c.notes=[{id:C.uid(),pitch:36,beat:0,duration:1,velocity:1}];t.clips.push(c);p.tracks.push(t); }
  const fixture = path.join(dir,'fixture.simpledaw'), exported = path.join(dir,'melody.mid');
  fs.writeFileSync(fixture, JSON.stringify({...p,assets:[]}));
  run('open','http://127.0.0.1:18104/studio.html'); ready(); run('set','viewport','1280','900');
  assert.equal(evaluate(`document.querySelectorAll('.clip').length`),0,'fresh browser required');
  assert.equal(evaluate(`(async()=>(await fetch('/api/commands?since=0')).status)()`),404,'static server required');
  run('upload','#project-file',fixture); ready();
  run('click',`.clip[data-focus="${clip.id}"]`);
  // Establish both undo and redo entries before export.
  evaluate(`(()=>{const x=document.getElementById('clip-name');for(const name of ['First edit','Second edit']){x.value=name;x.dispatchEvent(new Event('change',{bubbles:true}))}document.getElementById('undo').click()})()`);
  run('select','#note-select',clip.notes[0].id);
  const before = draft(), selection = state(); assert.equal(selection.undo,false); assert.equal(selection.redo,false);
  assert.match(evaluate(`document.getElementById('midi-export-hint').textContent`),/leading silence/);
  run('download','#export-midi',exported);
  assert.deepEqual(fs.readFileSync(exported),Buffer.from(C.exportMidi(before,clip.id)));
  assert.deepEqual(state(),selection,'export preserves note/region selection and undo/redo controls');
  assert.deepEqual(draft(),before,'export preserves draft');
  run('click','#redo'); assert.equal(draft().tracks[0].clips[0].name,'Second edit');
  run('click','#undo'); assert.equal(draft().tracks[0].clips[0].name,'First edit');
  // Real download bytes go through the normal file input at song origin.
  run('click','#rewind'); run('upload','#midi-file',exported); ready();
  const imported = draft(); assert.equal(imported.tracks.length,4);
  assert.deepEqual(imported.tracks.slice(0,3),before.tracks);
  const notes=imported.tracks[3].clips.flatMap(c=>c.notes.map(n=>({...n,beat:c.start+n.beat})));
  assert.equal(notes.length,2); assert.deepEqual(notes.map(n=>n.pitch),[60,60]);
  assert.ok(Math.abs(notes[0].beat-(clip.start+1/3))<.0001); assert.ok(Math.abs(notes[0].duration-2/3)<.0002);
  run('click','#undo'); assert.deepEqual(draft(),before,'reimport undo removes only imported melody');
  run('click',`.clip[data-focus="${melody.clips[1].id}"]`);
  const emptyState=state(); run('click','#export-midi');
  assert.match(evaluate(`document.getElementById('midi-export-hint').textContent`),/empty/i);
  assert.deepEqual(state(),emptyState);
  run('focus',`.clip[data-focus="${p.tracks[2].clips[0].id}"]`); run('press','Enter');
  assert.equal(evaluate(`document.getElementById('export-midi').hidden`),true);
  run('check','#select-all-tracks'); assert.equal(evaluate(`document.getElementById('export-midi').hidden`),true);
  run('click','#clear-selection'); assert.equal(evaluate(`document.getElementById('export-midi').hidden`),true);
  // Return to melody and capture the bounded UI for inspection.
  run('click',`.clip[data-focus="${clip.id}"]`); run('set','viewport','1280','800');
  run('screenshot',path.join(dir,'export-ui.png'));
  assert.equal(evaluate(`document.documentElement.scrollWidth<=innerWidth`),true);
  run('set','viewport','600','800');
  assert.equal(evaluate(`document.documentElement.scrollWidth<=innerWidth`),true);
  console.log(JSON.stringify({passed:['real MIDI download matches serializer','selected melody only','fractional timing reimport','draft and note/region selection preserved','undo and redo survive export','import undo','empty error','drum/batch/missing action hidden','1280 and 600px layout'],artifacts:dir}));
} finally { run('close'); }
