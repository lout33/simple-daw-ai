/* Requires the read-only server at 127.0.0.1:18094 and agent-browser.
 * All work happens in a fresh, disposable browser session. */
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const name=`many-tracks-${process.pid}`;
const run=(...args)=>execFileSync('agent-browser',['--session',name,...args],{encoding:'utf8'}).trim();
const ev=code=>JSON.parse(run('eval',code));
const scroll=()=>ev('({x:document.getElementById("arrangement-scroll").scrollLeft,y:document.getElementById("arrangement-scroll").scrollTop})');
try {
  run('open','http://127.0.0.1:18094/studio.html');run('set','viewport','1440','900');
  assert.equal(ev('(async()=> (await fetch("/api/commands?since=0")).status)()'),404);
  ev(`(async()=>{const p=StudioCore.blank();for(let i=0;i<24;i++){const t=StudioCore.track('piano',i+1);t.clips.push(StudioCore.region('piano',i*4));p.tracks.push(t);}const d=new DataTransfer();d.items.add(new File([JSON.stringify({...p,assets:[]})],'many-tracks.simpledaw'));const input=document.getElementById('project-file');input.files=d.files;input.dispatchEvent(new Event('change'));while(document.body.hasAttribute('aria-busy')) await new Promise(r=>setTimeout(r,20));return true;})()`);
  ev('(()=>{const s=document.getElementById("arrangement-scroll");s.scrollTop=1100;s.scrollLeft=250;return true;})()');
  const original=scroll();assert.ok(original.y>1000 && original.x>0);
  const target='.track-row:nth-child(11)';
  run('click',target+' .track-controls button:first-child');
  assert.deepEqual(scroll(),original,'Mute changed timeline position');
  assert.equal(ev('document.querySelector(".track-row:nth-child(11) .track-controls button").getAttribute("aria-pressed")'),'true');
  run('click',target+' .track-controls button:nth-child(2)');assert.deepEqual(scroll(),original,'Solo changed timeline position');
  run('click','#undo');assert.deepEqual(scroll(),original,'Undo changed timeline position');
  run('click','#redo');assert.deepEqual(scroll(),original,'Redo changed timeline position');
  run('focus',target+' .track-controls button:first-child');run('press','Enter');assert.deepEqual(scroll(),original,'Keyboard mute changed timeline position');
  run('fill',target+' .track-name','Renamed track');run('press','Tab');assert.deepEqual(scroll(),original,'Rename changed timeline position');
  // Open then collapse an editor; subsequent mix changes must respect that choice.
  ev('document.querySelector(".track-row:nth-child(11) .clip").click()');run('click','#editor-toggle');
  const collapsed=scroll();run('click',target+' .track-controls button:first-child');
  assert.deepEqual(scroll(),collapsed);
  assert.equal(ev('document.getElementById("editor").classList.contains("collapsed")'),true,'Mute reopened the editor');
  const normal=ev('document.getElementById("arrangement-scroll").clientHeight');
  run('click','#timeline-focus');
  assert.ok(ev('document.getElementById("arrangement-scroll").clientHeight')>=normal);
  assert.ok(ev('document.getElementById("arrangement-scroll").clientHeight')>450,'Focused timeline should dominate the window');
  assert.equal(ev('document.getElementById("session-sidebar").offsetParent'),null);
  assert.equal(ev('document.getElementById("editor").offsetParent'),null);
  const focused=scroll();run('click',target+' .track-controls button:first-child');assert.deepEqual(scroll(),focused);
  run('set','viewport','1280','720');
  assert.ok(ev('document.getElementById("arrangement-scroll").clientHeight')>350,'Laptop timeline should remain large');
  run('screenshot','/tmp/simple-daw-many-tracks.png');
  run('click','#edit-region');
  assert.equal(ev('document.body.classList.contains("timeline-focused")'),false);
  assert.equal(ev('document.getElementById("editor").classList.contains("collapsed")'),false);
  assert.equal(run('errors'),'');
  console.log('PASS: 24 tracks; mouse/keyboard mute, solo, rename, undo/redo preserve both scroll axes; editor stays collapsed; timeline focus and explicit edit exit work at desktop/laptop sizes.');
} finally {run('close');}
