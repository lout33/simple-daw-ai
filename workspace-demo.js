"use strict";
// Procedural multitrack demo session for instant live preview (zero external audio files).
(function setupDemo(){
  const SR=44100, DUR=16;
  let loading=false;

  function stereoWavBlob(buffer){
    const ch=[buffer.getChannelData(0), buffer.numberOfChannels>1?buffer.getChannelData(1):buffer.getChannelData(0)];
    return new Blob([C.wav(ch, buffer.sampleRate)], {type:"audio/wav"});
  }

  function makeNoiseBuffer(engine, sec){
    const len=Math.floor(sec*engine.sampleRate);
    const buf=engine.createBuffer(1,len,engine.sampleRate);
    const data=buf.getChannelData(0);
    let seed=1337;
    for(let i=0;i<len;i++){
      seed=(seed*16807)%2147483647;
      data[i]=((seed-1)/1073741823.5)-1;
    }
    return buf;
  }

  async function renderDrums(){
    const engine=new OfflineAudioContext(2,DUR*SR,SR);
    const noise=makeNoiseBuffer(engine,0.25);
    const master=engine.createGain();
    master.gain.value=0.72;
    master.connect(engine.destination);

    const kick=t=>{
      const osc=engine.createOscillator(), g=engine.createGain();
      osc.type="sine";
      osc.frequency.setValueAtTime(132,t);
      osc.frequency.exponentialRampToValueAtTime(46,t+0.09);
      osc.frequency.exponentialRampToValueAtTime(36,t+0.24);
      g.gain.setValueAtTime(0.0001,t);
      g.gain.linearRampToValueAtTime(0.95,t+0.004);
      g.gain.exponentialRampToValueAtTime(0.001,t+0.27);
      osc.connect(g).connect(master);
      osc.start(t); osc.stop(t+0.28);
    };
    const snare=t=>{
      const src=engine.createBufferSource(), bp=engine.createBiquadFilter(), g=engine.createGain();
      src.buffer=noise;
      bp.type="bandpass"; bp.frequency.value=1900; bp.Q.value=0.8;
      g.gain.setValueAtTime(0.0001,t);
      g.gain.linearRampToValueAtTime(0.52,t+0.004);
      g.gain.exponentialRampToValueAtTime(0.001,t+0.17);
      src.connect(bp).connect(g).connect(master);
      src.start(t); src.stop(t+0.18);
      const body=engine.createOscillator(), bg=engine.createGain();
      body.type="triangle";
      body.frequency.setValueAtTime(210,t);
      body.frequency.exponentialRampToValueAtTime(125,t+0.06);
      bg.gain.setValueAtTime(0.32,t);
      bg.gain.exponentialRampToValueAtTime(0.001,t+0.09);
      body.connect(bg).connect(master);
      body.start(t); body.stop(t+0.1);
    };
    const hat=(t,accent)=>{
      const src=engine.createBufferSource(), hp=engine.createBiquadFilter(), g=engine.createGain();
      src.buffer=noise;
      hp.type="highpass"; hp.frequency.value=7200;
      g.gain.setValueAtTime(accent?0.18:0.09,t);
      g.gain.exponentialRampToValueAtTime(0.001,t+(accent?0.055:0.032));
      src.connect(hp).connect(g).connect(master);
      src.start(t); src.stop(t+0.065);
    };

    for(let bar=0;bar<8;bar++){
      const b0=bar*2.0;
      kick(b0);
      kick(b0+1.0);
      if(bar%2===1) kick(b0+1.75);
      snare(b0+0.5);
      snare(b0+1.5);
      for(let eighth=0;eighth<8;eighth++){
        const swing=eighth%2===1?0.015:0;
        hat(b0+eighth*0.25+swing, eighth%2===0);
      }
    }
    return engine.startRendering();
  }

  async function renderKeys(){
    const engine=new OfflineAudioContext(2,DUR*SR,SR);
    const lp=engine.createBiquadFilter();
    lp.type="lowpass"; lp.frequency.value=2400; lp.Q.value=0.6;
    const master=engine.createGain();
    master.gain.value=0.38;
    lp.connect(master).connect(engine.destination);

    // Am9 -> Fmaj7 -> Cmaj7 -> G6 (2 bars per cycle, repeated twice across 8 bars)
    const chords=[
      [220.00, 261.63, 329.63, 392.00, 493.88],
      [174.61, 220.00, 261.63, 329.63, 392.00],
      [196.00, 261.63, 329.63, 392.00, 493.88],
      [196.00, 246.94, 293.66, 329.63, 440.00],
    ];
    for(let bar=0;bar<8;bar++){
      const notes=chords[bar%4], t0=bar*2.0;
      notes.forEach((freq,i)=>{
        const t=t0+i*0.022;
        for(const [detune,panVal,level] of [[-4,-0.25,0.22],[4,0.25,0.22]]){
          const osc=engine.createOscillator(), g=engine.createGain(), p=engine.createStereoPanner();
          osc.type=i===0?"triangle":"sine";
          osc.frequency.value=freq;
          osc.detune.value=detune;
          p.pan.value=panVal;
          g.gain.setValueAtTime(0.0001,t);
          g.gain.linearRampToValueAtTime(level,t+0.025);
          g.gain.exponentialRampToValueAtTime(level*0.42,t+0.55);
          g.gain.exponentialRampToValueAtTime(0.001,t+1.94);
          osc.connect(g).connect(p).connect(lp);
          osc.start(t); osc.stop(t+1.96);
        }
        // Soft tine harmonic attack
        const tine=engine.createOscillator(), tg=engine.createGain();
        tine.type="sine"; tine.frequency.value=freq*2;
        tg.gain.setValueAtTime(0.0001,t);
        tg.gain.linearRampToValueAtTime(0.07,t+0.008);
        tg.gain.exponentialRampToValueAtTime(0.0005,t+0.24);
        tine.connect(tg).connect(lp);
        tine.start(t); tine.stop(t+0.26);
      });
    }
    return engine.startRendering();
  }

  async function renderLead(clean){
    const len=12;
    const engine=new OfflineAudioContext(2,len*SR,SR);
    let bus=engine.createGain();
    bus.gain.value=clean?0.58:0.42;

    if(clean){
      const hp=engine.createBiquadFilter();
      hp.type="highpass"; hp.frequency.value=120;
      const pres=engine.createBiquadFilter();
      pres.type="peaking"; pres.frequency.value=2900; pres.gain.value=4.5; pres.Q.value=1.1;
      bus.connect(hp).connect(pres).connect(engine.destination);
    }else{
      // Raw take: muffled highs + subtle low room hum
      const lp=engine.createBiquadFilter();
      lp.type="lowpass"; lp.frequency.value=1150; lp.Q.value=0.9;
      bus.connect(lp).connect(engine.destination);
      const hum=engine.createOscillator(), hg=engine.createGain();
      hum.type="sine"; hum.frequency.value=64;
      hg.gain.value=0.045;
      hum.connect(hg).connect(engine.destination);
      hum.start(0); hum.stop(len);
    }

    // Expressive melody across 12s (starting at 4.0s in the timeline)
    const melody=[
      [0.25, 0.70, 523.25], [1.00, 0.45, 587.33], [1.50, 0.85, 659.25], [2.50, 0.95, 587.33],
      [4.25, 0.65, 523.25], [5.00, 0.45, 493.88], [5.50, 1.10, 440.00], [6.75, 0.75, 523.25],
      [8.25, 0.70, 659.25], [9.00, 0.45, 783.99], [9.50, 0.95, 659.25], [10.60, 1.15, 587.33],
    ];
    for(const [t,d,freq] of melody){
      const osc=engine.createOscillator(), sub=engine.createOscillator(), g=engine.createGain();
      osc.type=clean?"triangle":"sine";
      sub.type="sine";
      osc.frequency.setValueAtTime(freq*(clean?1:0.996),t);
      sub.frequency.setValueAtTime(freq*2,t);
      // Gentle vibrato
      const lfo=engine.createOscillator(), lg=engine.createGain();
      lfo.frequency.value=5.2; lg.gain.value=clean?3.2:1.6;
      lfo.connect(lg).connect(osc.frequency);
      const sg=engine.createGain(); sg.gain.value=clean?0.22:0.06;
      g.gain.setValueAtTime(0.0001,t);
      g.gain.linearRampToValueAtTime(0.75,t+0.035);
      g.gain.setValueAtTime(0.65,t+d*0.7);
      g.gain.exponentialRampToValueAtTime(0.001,t+d);
      osc.connect(g).connect(bus);
      sub.connect(sg).connect(g);
      lfo.start(t); lfo.stop(t+d+0.02);
      osc.start(t); osc.stop(t+d+0.02);
      sub.start(t); sub.stop(t+d+0.02);
    }
    return engine.startRendering();
  }

  async function renderPad(){
    const len=8;
    const engine=new OfflineAudioContext(2,len*SR,SR);
    const lp=engine.createBiquadFilter();
    lp.type="lowpass"; lp.frequency.value=1650;
    const master=engine.createGain();
    master.gain.value=0.34;
    lp.connect(master).connect(engine.destination);

    const swells=[
      [0.0, 4.0, [329.63, 493.88, 659.25]],
      [4.0, 4.0, [293.66, 440.00, 587.33]],
    ];
    for(const [t,d,freqs] of swells){
      freqs.forEach((f,i)=>{
        const osc=engine.createOscillator(), g=engine.createGain(), p=engine.createStereoPanner();
        osc.type="sawtooth";
        osc.frequency.value=f;
        p.pan.value=(i-1)*0.45;
        g.gain.setValueAtTime(0.0001,t);
        g.gain.linearRampToValueAtTime(0.16,t+1.1);
        g.gain.setValueAtTime(0.14,t+d-1.0);
        g.gain.exponentialRampToValueAtTime(0.0008,t+d);
        osc.connect(g).connect(p).connect(lp);
        osc.start(t); osc.stop(t+d+0.02);
      });
    }
    return engine.startRendering();
  }

  async function loadDemo(interactive=false){
    if(loading || busy || gesture || (typeof recording!=="undefined" && recording))return false;
    if(interactive && dirty && !confirm("You have unsaved changes. Replace with the demo session?"))return false;
    loading=true;
    busy=true;
    notify("Preparing interactive demo…",true);
    try{
      if(!ctx) ctx=new AudioContext();
      const [drumsBuf, keysBuf, rawBuf, cleanBuf, padBuf]=await Promise.all([
        renderDrums(), renderKeys(), renderLead(false), renderLead(true), renderPad()
      ]);

      const mkAsset=(name,buffer)=>{
        const id=C.uid();
        return {id, name, blob:stereoWavBlob(buffer), buffer, peaks:peaks(buffer)};
      };
      const aDrums=mkAsset("drums-groove.wav",drumsBuf);
      const aKeys=mkAsset("electric-keys.wav",keysBuf);
      const aRaw=mkAsset("lead-raw.wav",rawBuf);
      const aClean=mkAsset("lead-ai-clean.wav",cleanBuf);
      const aPad=mkAsset("harmony-pad.wav",padBuf);

      const tDrums={...newTrack(0), id:C.uid(), name:"Drums", color:"#38bdf8", gain:0.86, pan:0};
      const tKeys={...newTrack(1), id:C.uid(), name:"Electric Keys", color:"#4ade80", gain:0.82, pan:-0.18};
      const tLead={...newTrack(2), id:C.uid(), name:"Lead Melody", color:"#a78bfa", gain:0.94, pan:0};
      const tPad={...newTrack(3), id:C.uid(), name:"Harmony Pad", color:"#f472b6", gain:0.68, pan:0.24};

      const leadClipId=C.uid();
      tDrums.clips=[{id:C.uid(), assetId:aDrums.id, name:"Lo-Fi Groove", start:0, trimStart:0, trimEnd:drumsBuf.duration}];
      tKeys.clips=[{id:C.uid(), assetId:aKeys.id, name:"Rhodes Chords", start:0, trimStart:0, trimEnd:keysBuf.duration}];
      tLead.clips=[{
        id:leadClipId, assetId:aClean.id, name:"Hook Melody", start:beats(4),
        trimStart:0, trimEnd:cleanBuf.duration,
        takes:{
          period:cleanBuf.duration, count:2, index:1, partial:false,
          sources:[
            {assetId:aRaw.id, trimStart:0, trimEnd:rawBuf.duration, label:"Take 1 (Raw)"},
            {assetId:aClean.id, trimStart:0, trimEnd:cleanBuf.duration, label:"AI Clean + Presence"},
          ],
        },
      }];
      tPad.clips=[{id:C.uid(), assetId:aPad.id, name:"Stereo Swell", start:beats(8), trimStart:0, trimEnd:padBuf.duration}];

      const data=C.validate({...C.blank(), name:"Midnight Sketch (Demo)", bpm:120, master:0.72, tracks:[tDrums, tKeys, tLead, tPad]});

      clearTimeout(saveTimer);
      stop(0);
      Object.assign(project, data);
      assets.clear();
      for(const a of [aDrums, aKeys, aRaw, aClean, aPad]) assets.set(a.id, a);
      folder=null; lastManifest=null;
      await window.workspaceDiskSync?.reset(null);
      loop={start:4, end:16}; cycle=true;
      dirty=false; past.length=future.length=0;
      span=0; $("level").value=0;
      main.scrollLeft=main.scrollTop=0;
      selectedIds=[leadClipId]; selected=leadClipId; activeTrack=tLead.id;
      position=4;
      render();
      window.workspaceNotes?.load([
        "# Midnight Sketch",
        "> 120 BPM · Interactive browser demo (100% synthesized locally)",
        "",
        "## Try it now",
        "- Press **Space** to play or pause the loop",
        "- Press **1–4** above the timeline to switch **Quick Mixes** live",
        "- Click **Takes** below to A/B **Take 1 (Raw)** vs **AI Clean + Presence** (or drag a phrase to swipe-comp)",
        "- Drag clip edges to trim, press **R** to record your mic, click **Export** for WAV, or drop your own audio files",
        "",
        "## Sections (click to jump & loop)",
        "`0:00.0 – 0:04.0` Intro — drums & electric keys",
        "`0:04.0 – 0:16.0` Main Hook — multi-take lead enters",
        "`0:08.0 – 0:16.0` Lift — stereo harmony pad joins",
        "- Check the transition at 0:08.0",
      ].join("\n"));
      window.workspaceMixes?.load([{
        label:"Mix",
        options:[
          {label:"Full", key:"1", color:"#a78bfa", on:[tDrums.id, tKeys.id, tLead.id, tPad.id], off:[]},
          {label:"Lead + Pad", key:"2", color:"#f472b6", on:[tLead.id, tPad.id], off:[tDrums.id, tKeys.id]},
          {label:"Instrumental", key:"3", color:"#4ade80", on:[tDrums.id, tKeys.id], off:[tLead.id, tPad.id]},
          {label:"Drums Only", key:"4", color:"#38bdf8", on:[tDrums.id], off:[tKeys.id, tLead.id, tPad.id]},
        ],
      }]);
      select(leadClipId, tLead.id);
      seek(4);
      notify("Demo loaded · Press Space to play");
      return true;
    }catch(error){
      report(error);
      return false;
    }finally{
      loading=false;
      busy=false;
    }
  }

  window.workspaceDemo={load:loadDemo};
  if($("loadDemo")) $("loadDemo").onclick=()=>loadDemo(true);

  const params=new URLSearchParams(location.search);
  const isTestTab=/-test$/i.test(location.hash);
  const isLocalHost=/^(127\.0\.0\.1|localhost)$/.test(location.hostname);
  const shouldAuto=!isTestTab && !params.has("project") && (params.has("demo") || (location.protocol==="https:" && !isLocalHost));
  if(shouldAuto) loadDemo(false);
})();
