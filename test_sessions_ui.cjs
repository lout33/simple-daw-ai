/* Disposable browser only, against the read-only fixture server. */
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const session='sessions-ui-'+process.pid;
const run=(...args)=>execFileSync('agent-browser',['--session',session,...args],{encoding:'utf8'}).trim();
const ev=code=>JSON.parse(run('eval',code));
const idle=()=>ev('(async()=>{while(document.body.hasAttribute("aria-busy"))await new Promise(r=>setTimeout(r,20));return true})()');
try{
 run('open','http://127.0.0.1:18094/studio.html');run('set','viewport','1440','900');
 assert.equal(ev('(async()=> (await fetch("/api/commands?since=0")).status)()'),404);
 run('fill','#sidebar-session-name','First idea');run('press','Tab');
 run('click','#add-piano');
 run('click','#side-new');run('click','#confirm-apply');idle();
 assert.equal(ev('document.querySelector(".stash-open").firstChild.textContent'),'First idea');
 run('fill','#sidebar-session-name','Second idea');run('press','Tab');run('click','#add-drums');
 run('click','.stash-rename');run('fill','.stash-rename-form input','Cancelled name');run('click','.stash-rename-form button[type=button]');
 assert.equal(ev('document.querySelector(".stash-open").firstChild.textContent'),'First idea');
 run('click','.stash-rename');run('fill','.stash-rename-form input','Morning sketch');run('click','.stash-rename-form button[type=submit]');
 assert.equal(ev('document.querySelector(".stash-open").firstChild.textContent'),'Morning sketch');
 run('reload');idle();
 assert.equal(ev('document.querySelector(".stash-open").firstChild.textContent'),'Morning sketch');
 run('click','.stash-open');idle();
 assert.equal(ev('document.getElementById("session-name").value'),'Morning sketch');
 assert.ok(ev('[...document.querySelectorAll(".stash-open")].some(e=>e.textContent.includes("Second idea"))'));
 run('click','.stash-delete');run('click','#confirm-cancel');
 assert.equal(ev('document.querySelectorAll(".stash-item").length'),2);
 run('click','.stash-delete');run('click','#confirm-apply');
 assert.equal(ev('document.querySelectorAll(".stash-item").length'),1);
 run('reload');idle();assert.equal(ev('document.querySelectorAll(".stash-item").length'),1);
 run('screenshot','/tmp/simple-daw-sessions-desktop.png');
 for(const [w,h] of [[1280,720],[768,900],[390,844]]){
  run('set','viewport',String(w),String(h));
  assert.ok(ev('document.documentElement.scrollWidth<=innerWidth'),'Page overflow at '+w);
  assert.ok(ev('document.getElementById("side-new").getBoundingClientRect().width>140'));
 }
 run('screenshot','/tmp/simple-daw-sessions-mobile.png');
 assert.equal(run('errors'),'');
 console.log('PASS: create, rename, reload, preserve work on switch, cancel deletion, persisted deletion; desktop/tablet/mobile.');
}finally{run('close');}
