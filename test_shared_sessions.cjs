/* Own disposable server, database and browser contexts; never accepts a live URL. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {spawn}=require('node:child_process');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), assert=require('node:assert/strict');
(async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'simple-daw-shared-'));
 let server,browser;
 async function start(){
  server=spawn('python3',['-u','-c',`import serve, http.server, os
serve.SESSION_FILE=os.path.join(os.environ['SIMPLE_DAW_DATA_DIR'],'mirror.json')
serve.COMMANDS_FILE=os.path.join(os.environ['SIMPLE_DAW_DATA_DIR'],'commands.jsonl')
s=http.server.ThreadingHTTPServer(('127.0.0.1',0),serve.H)
print(s.server_port,flush=True)
s.serve_forever()`],{cwd:__dirname,env:{...process.env,SIMPLE_DAW_DATA_DIR:temp},stdio:['ignore','pipe','inherit']});
  const port=await new Promise(resolve=>server.stdout.once('data',x=>resolve(+x.toString().trim())));
  return `http://127.0.0.1:${port}`;
 }
 const idle=p=>p.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
 const saved=p=>p.waitForFunction(()=>document.querySelector('#shared-status').textContent.startsWith('Saved on'));
 async function open(p,name){await p.getByRole('button',{name:'Open shared session '+name,exact:true}).click();await p.locator('#confirm-apply').click();await idle(p)}
 try{
  let url=await start(); browser=await chromium.launch({headless:true, channel:'chrome'});
  const a=await browser.newPage(),b=await browser.newPage();
  await a.goto(url+'/studio.html');await idle(a);
  const wav=Buffer.alloc(44+8820);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(44100,24);wav.writeUInt32LE(88200,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(8820,40);for(let i=0;i<4410;i++)wav.writeInt16LE(Math.round(2000*Math.sin(i*.06)),44+i*2);
  await a.locator('#audio-file').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav});await idle(a);
  await a.locator('#session-name').fill('Synthetic shared');await a.locator('#session-name').press('Tab');
  await a.locator('#side-save').click();await saved(a);
  await b.goto(url+'/studio.html');await idle(b);await open(b,'Synthetic shared');
  let list=await (await fetch(url+'/api/sessions')).json();assert.equal(list.sessions.length,1);
  const id=list.sessions[0].id;
  const bundle=await (await fetch(url+'/api/sessions/'+id)).json();assert.deepEqual(Buffer.from(bundle.bundle.assets[0].data,'base64'),wav);
  await a.locator('#session-name').fill('Newer');await a.locator('#session-name').press('Tab');await a.locator('#side-save').click();await saved(a);
  await b.locator('#session-name').fill('Stale');await b.locator('#session-name').press('Tab');await b.locator('#side-save').click();await idle(b);assert.match(await b.locator('#shared-status').innerText(),/Save conflict/);
  assert.equal((await (await fetch(url+'/api/sessions/'+id)).json()).bundle.project.name,'Newer');
  await b.locator('#shared-copy').click();await saved(b);
  await a.reload();await idle(a);await a.locator('#side-save').click();await saved(a); // revision retained in browser recovery
  const bad=await fetch(url+'/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bundle:{project:bundle.bundle.project,assets:[]}})});assert.equal(bad.status,400);
  const cross=await fetch(url+'/api/sessions',{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://example.com'},body:'{}'});assert.equal(cross.status,403);
  server.kill();await new Promise(r=>server.once('exit',r));url=await start();
  const c=await browser.newPage();await c.goto(url+'/studio.html');await idle(c);await open(c,'Newer');
  const recovered=await (await fetch(url+'/api/sessions/'+id)).json();assert.deepEqual(Buffer.from(recovered.bundle.assets[0].data,'base64'),wav);
  assert.equal((await (await fetch(url+'/api/sessions')).json()).sessions.length,2);
  const fallback=await browser.newPage();
  await fallback.route('**/api/sessions',route=>route.fulfill({status:404,body:'unsupported'}));
  await fallback.goto(url+'/studio.html');await idle(fallback);
  assert.match(await fallback.locator('#shared-status').innerText(),/serve.py/);
  // An old browser draft without server identity saves as a new entry.
  await c.evaluate(()=>new Promise((resolve,reject)=>{const req=indexedDB.open('simple-daw-studio',1);req.onsuccess=()=>{const db=req.result,tx=db.transaction('drafts','readwrite'),store=tx.objectStore('drafts'),r=store.get('current');r.onsuccess=()=>{const draft=r.result;delete draft.sharedReference;store.put(draft,'current')};tx.oncomplete=()=>{db.close();resolve()};tx.onerror=reject}}));
  await c.reload();await idle(c);await c.locator('#side-save').click();await saved(c);
  assert.equal((await (await fetch(url+'/api/sessions')).json()).sessions.length,3);
  console.log('PASS: independent browser contexts, embedded audio, reopen, stale conflict, separate copy, revision reload, missing-media rejection, cross-origin rejection, server restart, static fallback and old-draft import without overwrite.');
 }finally{if(browser)await browser.close();if(server)server.kill();fs.rmSync(temp,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
