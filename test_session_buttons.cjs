/* Run with Playwright available via PLAYWRIGHT_MODULE or installed locally.
 * Uses fresh browser storage and the read-only test server on port 18094. */
const {webkit, chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict');
(async()=>{
 for(const [name,engine] of [['webkit',webkit],['chromium',chromium]]){
  const browser=await engine.launch();
  try{
   const page=await browser.newPage();
   const errors=[]; page.on('pageerror',e=>errors.push(e.message));
   await page.goto('http://127.0.0.1:18094/studio.html');
   assert.equal((await page.request.get('http://127.0.0.1:18094/api/commands?since=0')).status(),404);
   await page.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
   await page.locator('#sidebar-session-name').fill('Button test');
   await page.locator('#sidebar-session-name').press('Tab');
   await page.locator('#add-piano').click();
   // Reproduce an embedded browser that does not deliver dialog close events.
   await page.evaluate(()=>document.querySelector('#confirm-edit').addEventListener('close',e=>e.stopImmediatePropagation(),true));
   await page.locator('#side-new').click();
   await page.locator('#confirm-apply').click();
   await page.waitForFunction(()=>document.querySelectorAll('.stash-item').length===1 && !document.body.hasAttribute('aria-busy'));
   await page.locator('.stash-rename').click();
   await page.locator('.stash-rename-form input').fill('Renamed button test');
   await page.locator('.stash-rename-form input').press('Enter');
   await page.waitForFunction(()=>!document.querySelector('.stash-rename-form'));
   await page.locator('.stash-delete').click();
   await page.locator('#confirm-cancel').click();
   assert.equal(await page.locator('.stash-item').count(),1);
   // Force a storage write failure: retain the entry and show a local error.
   await page.evaluate(()=>{
    window.originalTransaction=IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction=function(...args){
     if(args[1]==='readwrite')throw new DOMException('Test storage unavailable','InvalidStateError');
     return window.originalTransaction.apply(this,args);
    };
   });
   await page.locator('.stash-delete').click();
   await page.locator('#confirm-apply').click();
   await page.locator('.stash-error').waitFor();
   assert.equal(await page.locator('.stash-item').count(),1);
   await page.evaluate(()=>{IDBDatabase.prototype.transaction=window.originalTransaction;});
   await page.locator('.stash-delete').click();
   await page.locator('#confirm-apply').focus();
   await page.keyboard.press('Enter');
   await page.waitForFunction(()=>!document.querySelector('.stash-item') && !document.body.hasAttribute('aria-busy'));
   await page.reload();
   await page.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
   assert.equal(await page.locator('.stash-item').count(),0);
   assert.deepEqual(errors,[]);
   console.log('PASS '+name+': New, rename, cancel, confirm by mouse/keyboard, missing close event, storage failure/retry, deleted after reload.');
  }finally{await browser.close();}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
