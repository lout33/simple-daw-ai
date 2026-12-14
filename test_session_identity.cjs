/* Fresh browser storage; read-only fixture server on port 18094. */
const {webkit}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict');
(async()=>{
const b=await webkit.launch(); const p=await b.newPage();
const idle=()=>p.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
const count=async n=>{await p.waitForFunction(n=>document.querySelectorAll('.stash-item').length===n,n)};
const create=async()=>{await p.locator('#side-new').click();if(await p.locator('#confirm-edit').isVisible())await p.locator('#confirm-apply').click();await idle()};
const rename=async name=>{await p.locator('#sidebar-session-name').fill(name);await p.locator('#sidebar-session-name').press('Tab');await p.waitForTimeout(250)};
try {
await p.goto('http://127.0.0.1:18094/studio.html');await idle();
await rename('A');await p.locator('#add-piano').click();await create();await count(1);
await p.locator('.stash-open').click();await idle();
await rename('A renamed');await count(1);assert.match(await p.locator('.stash-open').innerText(),/A renamed/);
await p.locator('.stash-open').click();await count(1);
await p.locator('.stash-rename').click();await p.locator('.stash-rename-form input').fill('A renamed again');await p.locator('.stash-rename-form button[type=submit]').click();
await p.waitForFunction(()=>document.querySelector('#session-name').value==='A renamed again');
await create();await count(1);await p.reload();await idle();await count(1);
await p.locator('.stash-open').click();await idle();await p.locator('.stash-delete').click();await p.locator('#confirm-apply').click();await idle();await count(0);
await rename('Deleted stays deleted');await p.reload();await idle();await create();await count(0);
await rename('First');await p.locator('#add-piano').click();await create();
await rename('Second');await p.locator('#add-drums').click();await create();
await rename('Third');await p.locator('#add-piano').click();await create();await count(3);
const order=()=>p.locator('.stash-open').evaluateAll(nodes=>nodes.map(n=>n.firstChild.textContent));
const initial=await order();
for(const name of ['First','Third','Second','First']){
 await p.getByRole('button',{name:'Open stashed session '+name,exact:true}).click();await idle();
 assert.deepEqual(await order(),initial,'Opening '+name+' reordered sessions');
}
await rename('First renamed');
assert.deepEqual(await order(),initial.map(n=>n==='First'?'First renamed':n));
await p.reload();await idle();
assert.deepEqual(await order(),initial.map(n=>n==='First'?'First renamed':n),'Reload reordered sessions');
console.log('PASS stable session order across repeated switching, rename and reload.');
console.log('PASS identity: repeated open, both rename paths, switch/reload remain one entry; deleted active session stays removed after edit/reload/switch.');
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
