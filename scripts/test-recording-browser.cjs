const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const session='daw-commit-review-'+process.pid;
const run=(...args)=>execFileSync('agent-browser',['--session',session,...args],{encoding:'utf8',timeout:25000}).trim();
const evalCode=code=>execFileSync('agent-browser',['--session',session,'eval','--stdin'],{input:code,encoding:'utf8',timeout:30000}).trim();
(async()=>{try{
 console.log(run('open','http://127.0.0.1:18097/studio.html'));
 run('click','#rewind');
 const read=name=>fs.readFileSync(name,'utf8').replaceAll('http://127.0.0.1:18094','http://127.0.0.1:18097');
 console.log('STUDIO',evalCode(read('test_studio_browser.js')));
 console.log('MELODY',evalCode(read('test_melody_browser.js')));
 let done=false;
 for(let i=0;i<30;i++){
  await new Promise(r=>setTimeout(r,3000));
  const state=JSON.parse(evalCode('JSON.stringify({done:window.melodyTestDone,error:window.melodyTestError,result:window.melodyBrowserResults,progress:document.getElementById("audio-task-progress").textContent})'));
  const result=typeof state==='string'?JSON.parse(state):state;
  if(result.done){if(result.error)throw Error(result.error); console.log('MELODY RESULT',JSON.stringify({passed:result.result.passed,timings:result.result.timings}));done=true;break;}
  console.log('PROGRESS',result.progress);
 }
 if(!done)throw Error('Melody suite timed out');
 run('reload');
 console.log('RELOAD',evalCode(`(async()=>{for(let i=0;i<100&&document.body.hasAttribute('aria-busy');i++)await new Promise(r=>setTimeout(r,25));const db=await new Promise(r=>{const q=indexedDB.open('simple-daw-studio',1);q.onsuccess=()=>r(q.result)});const p=await new Promise(r=>{const q=db.transaction('drafts').objectStore('drafts').get('current');q.onsuccess=()=>r(q.result.project)});db.close();if(JSON.stringify(p)!==sessionStorage.getItem('melody-reload-expected'))throw Error('Reload changed project');return 'identical project restored';})()`));
 run('click','#rewind');
 console.log('PLAYBACK',evalCode(fs.readFileSync('test_playback_browser.js','utf8').replaceAll('http://127.0.0.1:18096','http://127.0.0.1:18097')));
}finally{run('close')}})().catch(e=>{console.error(e.message);process.exitCode=1});
