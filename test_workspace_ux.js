// Run in a disposable localhost workspace.html#ux-test tab.
// Tests crop-style clip edge trimming, 1234 pre-roll recording, and resizable track sidebar.
(async()=>{
if(location.hash!=="#ux-test" || project.tracks.length || folder || dirty || recording)
  throw Error("Use a fresh workspace.html#ux-test tab");
const checks=[], check=(ok,name)=>{if(!ok)throw Error(name+" | notice="+$("notice").textContent);checks.push(name);};
const savedSideKey=localStorage.getItem("simple-daw-side-width");
const savedCountKey=localStorage.getItem("simple-daw-count-in");
const originalGetUserMedia=navigator.mediaDevices.getUserMedia;
const streams=[];
ctx=new AudioContext();
navigator.mediaDevices.getUserMedia=async()=>{
  const source=ctx.createOscillator(), sink=ctx.createMediaStreamDestination(), gain=ctx.createGain();
  gain.gain.value=.12; source.connect(gain).connect(sink); source.start();
  streams.push(sink.stream); return sink.stream;
};
function ptr(el,type,x,y){
  el.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==="pointerup"?0:1,clientX:x,clientY:y,pointerId:1}));
}
try{
  // Build a 10s WAV with distinct amplitude blocks so waveform cropping is visually obvious.
  const rate=44100, pcm=new Float32Array(10*rate);
  for(let i=0;i<pcm.length;i++){
    const sec=i/rate;
    const amp=sec<2?.85:sec<4?.18:sec<6?.75:sec<8?.12:.9;
    pcm[i]=Math.sin(2*Math.PI*220*sec)*amp;
  }
  await load([new File([C.wav([pcm,pcm],rate)],"voz-principal-verso-coro-largo.wav")]);
  check(duration===10,"loaded 10s synthetic audio");

  // 1. Resizable track left view (#sideResize)
  const resizer=$("sideResize");
  check(!!resizer && side()===194,"initial side width 194");
  const rBox=resizer.getBoundingClientRect();
  ptr(resizer,"pointerdown",rBox.left+3,rBox.top+100);
  ptr(window,"pointermove",rBox.left+143,rBox.top+100);
  ptr(window,"pointerup",rBox.left+143,rBox.top+100);
  check(side()===334 && localStorage.getItem("simple-daw-side-width")==="334" && !document.body.classList.contains("side-narrow"),"stretch side panel wider");
  const clipLeftWide=document.querySelector(".clip").getBoundingClientRect().left;
  check(Math.abs(clipLeftWide-334)<2,"clip left tracks stretched side");

  // Reduce to min width
  const rBox2=resizer.getBoundingClientRect();
  ptr(resizer,"pointerdown",rBox2.left+3,rBox2.top+100);
  ptr(window,"pointermove",rBox2.left-280,rBox2.top+100);
  ptr(window,"pointerup",rBox2.left-280,rBox2.top+100);
  check(side()===110 && document.body.classList.contains("side-narrow") && document.body.classList.contains("side-tight"),"reduce side panel to minimum");

  // Check resizer stays pinned to side border when timeline is zoomed and scrolled
  zoom(40);
  main.scrollLeft=200;
  const sideRect=$("count").getBoundingClientRect();
  const resizerRect=resizer.getBoundingClientRect();
  check(Math.abs((resizerRect.left+resizerRect.width/2)-sideRect.right)<3,"resizer pinned on horizontal scroll");
  $("fit").click();

  // Double-click resets to default width
  resizer.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
  check(side()===194 && !document.body.classList.contains("side-narrow"),"double-click resets side width");

  // 2. Crop-style clip edge trimming (no waveform compression)
  const cap=main.setPointerCapture, rel=main.releasePointerCapture;
  main.setPointerCapture=main.releasePointerCapture=()=>{};
  try{
    const clipEl=document.querySelector(".clip");
    const canvas=clipEl.querySelector("canvas");
    const endHandle=clipEl.querySelector('i[data-edge="end"]');
    const beforeClipRect=clipEl.getBoundingClientRect();
    const beforeCanvasRect=canvas.getBoundingClientRect();
    const endBox=endHandle.getBoundingClientRect();
    const dragPx=Math.round(4*scale);

    // Drag right edge inward by 4 seconds (hold before releasing)
    ptr(endHandle,"pointerdown",endBox.left+2,endBox.top+20);
    ptr(main,"pointermove",endBox.left+2-dragPx,endBox.top+20);
    const midClipRect=clipEl.getBoundingClientRect();
    const midCanvasRect=canvas.getBoundingClientRect();
    const ghost=document.querySelector(".trim-ghost");
    const badge=document.querySelector(".trim-badge");
    check(clipEl.classList.contains("trimming") && clipEl.dataset.trimEdge==="end","trimming state active on end edge");
    check(!!ghost && Math.abs(ghost.getBoundingClientRect().width-beforeClipRect.width)<2,"ghost marks original clip length");
    check(!!badge && badge.textContent.includes("✂") && badge.textContent.includes("6.00"),"trim badge shows cut duration");
    check(Math.abs(midClipRect.width-(beforeClipRect.width-dragPx))<2,"clip container shortened");
    check(Math.abs(midCanvasRect.width-beforeCanvasRect.width)<2 && Math.abs(midCanvasRect.left-beforeCanvasRect.left)<2,"right-edge trim crops waveform without compressing");

    // Release right-edge trim
    ptr(main,"pointerup",endBox.left+2-dragPx,endBox.top+20);
    check(!document.querySelector(".trim-ghost") && !document.querySelector(".trim-badge"),"trim overlays cleaned up");
    check(Math.abs(project.tracks[0].clips[0].trimEnd-6)<.05,"right trim committed to 6s");
    check(canvas.style.width==="" && canvas.style.transform==="","canvas styles reset after trim");

    // Drag left edge inward by 2 seconds (hold before releasing)
    const clipEl2=document.querySelector(".clip");
    const canvas2=clipEl2.querySelector("canvas");
    const startHandle=clipEl2.querySelector('i[data-edge="start"]');
    const preLeftCanvas=canvas2.getBoundingClientRect();
    const startBox=startHandle.getBoundingClientRect();
    const leftDragPx=Math.round(2*scale);
    ptr(startHandle,"pointerdown",startBox.left+2,startBox.top+20);
    ptr(main,"pointermove",startBox.left+2+leftDragPx,startBox.top+20);
    const midLeftClip=clipEl2.getBoundingClientRect();
    const midLeftCanvas=canvas2.getBoundingClientRect();
    check(clipEl2.classList.contains("trimming") && clipEl2.dataset.trimEdge==="start","trimming state active on start edge");
    check(Math.abs(midLeftCanvas.left-preLeftCanvas.left)<2 && Math.abs(midLeftCanvas.width-preLeftCanvas.width)<2,"left-edge trim keeps waveform stationary without compressing");
    check(midLeftClip.left>preLeftCanvas.left+leftDragPx-4,"clip left border moved inward");
    ptr(main,"pointerup",startBox.left+2+leftDragPx,startBox.top+20);
    check(Math.abs(project.tracks[0].clips[0].trimStart-2)<.05 && Math.abs(seconds(project.tracks[0].clips[0].start)-2)<.05,"left trim committed to 2s");

    // Drag left edge OUTWARD (un-trimming back by 1.5s) then cancel with Escape
    const clipEl3=document.querySelector(".clip");
    const canvas3=clipEl3.querySelector("canvas");
    const startHandle3=clipEl3.querySelector('i[data-edge="start"]');
    const preOutW=canvas3.getBoundingClientRect().width;
    const sBox3=startHandle3.getBoundingClientRect();
    const outPx=Math.round(1.5*scale);
    ptr(startHandle3,"pointerdown",sBox3.left+2,sBox3.top+20);
    ptr(main,"pointermove",sBox3.left+2-outPx,sBox3.top+20);
    check(canvas3.getBoundingClientRect().width>preOutW+outPx-4,"outward trim expands waveform instead of stretching");
    check(document.querySelector(".trim-badge")?.textContent.includes("↔"),"outward trim badge shows extend icon");
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));
    check(!document.querySelector(".trim-ghost") && !gesture && Math.abs(project.tracks[0].clips[0].trimStart-2)<.05,"Escape cancels trim cleanly");

    // Restore original clip via Undo x2
    $("undo").click();
    $("undo").click();
    check(project.tracks[0].clips[0].trimStart===0 && project.tracks[0].clips[0].trimEnd===10,"undo restores full clip");
  }finally{
    main.setPointerCapture=cap;
    main.releasePointerCapture=rel;
  }

  // 3. Logic-style 1234 pre-roll before recording
  const countBtn=$("countIn");
  check(countBtn.getAttribute("aria-pressed")==="false","1234 starts off");
  countBtn.click();
  check(countBtn.getAttribute("aria-pressed")==="true" && localStorage.getItem("simple-daw-count-in")==="1","1234 toggles on");

  $("newTrack").click();
  const recTrackId=activeTrack;
  check($("destination").textContent.includes("1234"),"destination indicates 1234 active");

  // 3a. Start at 6.0s with backing audio present -> jumps back ~4s, no clashing clicks, cancel during pre-roll
  seek(6);
  const abortedPre=toggleRecord();
  const t0=performance.now();
  while(recording && !recording.started && performance.now()-t0<3000)await new Promise(r=>setTimeout(r,20));
  await new Promise(r=>setTimeout(r,80));
  check(recording?.preRoll===4 && Math.abs((recording.when-recording.preWhen)-4)<.002,"pre-roll scheduled 4s ahead");
  check(document.body.classList.contains("preroll") && !$("countOverlay").hidden,"preroll UI and 1234 overlay visible");
  check(!!document.querySelector(".punch-mark"),"punch-in line visible");
  check(position>=1.5 && position<3.2,"playhead jumped ~4s back during pre-roll");
  check(voices.length>=1 && !recording.clicks?.length,"pre-roll plays backing track without clashing clicks");
  document.dispatchEvent(new KeyboardEvent("keydown",{code:"Escape",key:"Escape"}));
  await abortedPre;
  check(!recording && !document.body.classList.contains("preroll") && $("countOverlay").hidden && !document.querySelector(".punch-mark"),"cancel during pre-roll cleans up UI");
  check(Math.abs(position-6)<.01 && !project.tracks[1].clips.length,"cancel restores punch-in position and adds no clip");

  // 3b. Cycle mode with 1234 pre-roll
  setLoop({start:5,end:6},true);
  const cyclePre=toggleRecord();
  const t1=performance.now();
  while(recording && !recording.started && performance.now()-t1<3000)await new Promise(r=>setTimeout(r,20));
  await new Promise(r=>setTimeout(r,80));
  check(recording?.backing?.loop && voices.length>=1 && position>=.5 && position<2.5,"cycle pre-roll rolls from loop.start - 4s");
  await toggleRecord();
  await cyclePre;
  check(!recording && Math.abs(position-5)<.01,"stopping during cycle pre-roll aborts cleanly");
  setLoop(null,false,5);

  // 3c. Full 4s pre-roll -> punch-in -> capture -> clip lands at exact punch-in time (5.0s)
  seek(5);
  const fullTake=toggleRecord();
  const t2=performance.now();
  while(recording && !recording.started && performance.now()-t2<3000)await new Promise(r=>setTimeout(r,20));
  check(recording?.captured===0 && document.body.classList.contains("preroll"),"zero capture during pre-roll");
  const deadline=performance.now()+6500;
  while(recording && (ctx.currentTime<recording.when+.4 || recording.captured<ctx.sampleRate*.25) && performance.now()<deadline)
    await new Promise(r=>setTimeout(r,40));
  check(!document.body.classList.contains("preroll") && $("countOverlay").hidden && recording?.captured>0,"transitions from pre-roll into live capture");
  document.dispatchEvent(new KeyboardEvent("keydown",{code:"Space",key:" "}));
  await fullTake;
  const recordedClip=project.tracks.find(t=>t.id===recTrackId)?.clips[0];
  check(!!recordedClip && Math.abs(seconds(recordedClip.start)-5)<.01,"take placed at exact punch-in time 5.0s");
  check(recordedClip.trimEnd-recordedClip.trimStart>.2,"take has captured audio duration");

  // 3d. Pre-roll at 0:00 (no audio before 0) schedules 4 count clicks
  seek(0);
  const zeroPre=toggleRecord();
  const t3=performance.now();
  while(recording && !recording.started && performance.now()-t3<3000)await new Promise(r=>setTimeout(r,20));
  await new Promise(r=>setTimeout(r,60));
  check(recording?.clicks?.length===4 && position===0,"pre-roll at 0:00 schedules 4 count clicks");
  document.dispatchEvent(new KeyboardEvent("keydown",{code:"Escape",key:"Escape"}));
  await zeroPre;
  check(!recording,"zero pre-roll cancelled cleanly");

  countBtn.click();
  check(countBtn.getAttribute("aria-pressed")==="false","1234 toggles off");
  return checks;
}finally{
  navigator.mediaDevices.getUserMedia=originalGetUserMedia;
  if(recording)recording.controller.abort();
  streams.forEach(s=>s.getTracks().forEach(t=>t.stop()));
  if(savedSideKey===null)localStorage.removeItem("simple-daw-side-width");else localStorage.setItem("simple-daw-side-width",savedSideKey);
  if(savedCountKey===null)localStorage.removeItem("simple-daw-count-in");else localStorage.setItem("simple-daw-count-in",savedCountKey);
}
})()
