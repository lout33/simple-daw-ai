/* Real-pointer checks. Requires agent-browser and the read-only static server
 * at 127.0.0.1:18094. Uses a unique isolated browser, never a real song draft.
 * Run: node test_timeline_ui.cjs */
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const session = `timeline-check-${process.pid}`;
const run = (...args) => execFileSync('agent-browser', ['--session', session, ...args], { encoding: 'utf8' }).trim();
const evaluate = code => JSON.parse(run('eval', code));
const box = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
const start = () => evaluate('(()=>{const m=[...document.querySelectorAll(".bar-marker")]; const px=parseFloat(m[1].style.left)/((+m[1].textContent-1)*4);return parseFloat(document.querySelector(".clip").style.left)/px;})()');
const drag = delta => {
  const b = box('.clip');
  run('mouse', 'move', String(b.x + 15), String(b.y + 22)); run('mouse', 'down');
  run('mouse', 'move', String(b.x + 15 + delta), String(b.y + 22));
  const hint = evaluate('document.getElementById("move-position").textContent');
  run('mouse', 'up'); return hint;
};
(async () => {
  try {
    run('open', 'http://127.0.0.1:18094/studio.html');
    run('set', 'viewport', '1440', '900');
    assert.equal(evaluate('(async()=> (await fetch("/api/commands?since=0")).status)()'), 404);
    assert.equal(evaluate('document.querySelectorAll(".clip").length'), 0);
    run('click', '#add-piano');
    run('select', '#snap', '4');
    assert.match(drag(94), /Bar 2.*Snapped/);
    assert.equal(start(), 4, 'Bar snap must move to bar 2');
    run('click', '#undo'); assert.equal(start(), 0);
    run('click', '#redo'); assert.equal(start(), 4);
    run('select', '#snap', '1'); drag(39); assert.equal(start(), 5);
    run('select', '#snap', '.25'); drag(11); assert.equal(start(), 5.25);
    run('select', '#snap', '0'); drag(11); assert.equal(start(), 5.59375);
    assert.equal(evaluate('document.getElementById("move-position").hidden'), true);
    // Cancel a real captured drag without changing the saved placement.
    const beforeCancel = start(), cb = box('.clip');
    run('mouse', 'move', String(cb.x + 15), String(cb.y + 22)); run('mouse', 'down');
    run('mouse', 'move', String(cb.x + 60), String(cb.y + 22));
    evaluate('document.querySelector(".clip").dispatchEvent(new PointerEvent("pointercancel"))');
    run('mouse', 'up'); assert.equal(start(), beforeCancel);
    run('select', '#snap', '.25');
    const r = box('#ruler');
    run('mouse', 'move', String(r.x + 48), String(r.y + 15)); run('mouse', 'down'); run('mouse', 'up');
    assert.equal(evaluate('document.getElementById("position").textContent'), '1.2.50', 'Seek should use the clicked beat, not the beginning of the bar');
    run('focus', '.bar-marker'); run('press', 'Enter');
    assert.equal(evaluate('document.getElementById("position").textContent'), '1.1.00');
    run('mouse', 'move', String(r.x + 32), String(r.y + 15)); run('mouse', 'down');
    run('mouse', 'move', String(r.x + 160), String(r.y + 15)); run('mouse', 'up');
    assert.equal(evaluate('document.getElementById("clear-loop").hidden'), false);
    run('click', '#loop'); assert.match(evaluate('document.getElementById("status").textContent'), /Bar 1.*Bar 2/);
    run('click', '#clear-loop'); assert.equal(evaluate('document.querySelector(".loop-region").hidden'), true);
    run('click', '#undo'); assert.equal(evaluate('document.querySelector(".loop-region").hidden'), false);
    run('click', '#loop');
    evaluate('(()=>{const s=document.getElementById("seek");s.value=12;s.dispatchEvent(new Event("input"));document.getElementById("arrangement-scroll").scrollLeft=128;return true;})()');
    const anchor = box('#playhead').x;
    run('click', '#zoom-in'); assert.equal(evaluate('+document.getElementById("zoom").value'), 48);
    assert.ok(Math.abs(box('#playhead').x-anchor)<1, 'Zoom must keep the visible playhead in place');
    run('click', '#zoom-out'); assert.equal(evaluate('+document.getElementById("zoom").value'), 32);
    run('click', '#fit-song');
    assert.ok(evaluate('document.getElementById("arrangement-scroll").scrollWidth <= document.getElementById("arrangement-scroll").clientWidth + 1'));
    run('click', '.clip'); run('click', '#editor-toggle'); run('click', '#edit-region');
    assert.equal(evaluate('document.getElementById("editor").classList.contains("collapsed")'), false);
    assert.equal(evaluate('document.activeElement.id'), 'clip-name');
    // Test saved project state across a real page reload.
    await new Promise(resolve => setTimeout(resolve, 500));
    const saved = start(); run('reload');
    run('wait', '.clip'); assert.ok(Math.abs(start() - saved) < .001);
    for (const [w, h] of [[1280, 720], [768, 1024], [390, 844]]) {
      run('set', 'viewport', String(w), String(h));
      assert.ok(evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), `Page overflows horizontally at ${w}px`);
      assert.ok(box('#arrangement-scroll').height >= 100, `Timeline is unusably short at ${w}px`);
      assert.ok(box('#zoom-in').right <= w, `Zoom control off screen at ${w}px`);
    }
    assert.equal(run('errors'), '', 'Browser reported runtime errors');
    console.log('PASS: real-pointer snap (bar/beat/1⁄16/off), move feedback, cancellation, undo/redo, precise and keyboard seeking, loop/clear/undo, zoom/fit, edit disclosure, draft reload, three viewport sizes.');
  } finally { run('close'); }
})().catch(error => { console.error(error); process.exitCode = 1; });
