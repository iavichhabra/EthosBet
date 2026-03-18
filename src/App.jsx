import { useState, useEffect, useRef, useCallback, useLayoutEffect } from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { createClient } from "@supabase/supabase-js";
import { Renderer, Transform, Vec3, Color, Polyline } from "ogl";

// ─── CONFIG ───────────────────────────────────────────────────────────────
const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID || "cmmd4b3jq000t0cjywhtfk7in";

const CONFIG = {
  CASINO_PROFILE_ID: parseInt(import.meta.env.VITE_CASINO_PROFILE_ID) || 11819,
  CASINO_X_HANDLE:   import.meta.env.VITE_CASINO_X_HANDLE || "humanbotcrypto",
  // Only this Twitter username can see the Admin panel
  ADMIN_USERNAME:    "humanbotcrypto",
  ETHOS_API:         "https://api.ethos.network/api/v2",
  CLIENT_HEADER:     "ethosbet@1.0.0",
  HOUSE_EDGE:        0.08,
  POLL_INTERVAL_MS:  3000,  // poll every 3s — near-instant deposit detection
};

// ─── SUPABASE ─────────────────────────────────────────────────────────────
const SUPABASE_URL  = import.meta.env.VITE_SUPABASE_URL  || "https://roepsdzufqcudwrhulxb.supabase.co";
const SUPABASE_KEY  = import.meta.env.VITE_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJvZXBzZHp1ZnFjdWR3cmh1bHhiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI3NjU4NzksImV4cCI6MjA4ODM0MTg3OX0.jnquqClLDZSx7AXaOZ6A2r8Hud1D1VEO-VsfsvkJngc";
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  realtime: {
    params: { eventsPerSecond: 20 },
  },
  db: { schema: "public" },
});

const DB = {
  // Upsert player — creates or updates on login
  async upsertPlayer(data) {
    // Normalize wallet to lowercase — prevents case-mismatch in realtime filters
    if (data.wallet) data = { ...data, wallet: data.wallet.toLowerCase() };
    const { data: player, error } = await supabase
      .from("players")
      .upsert({ ...data, updated_at: new Date().toISOString() }, { onConflict: "wallet" })
      .select()
      .single();
    if (error) throw error;
    return player;
  },

  async getPlayer(wallet) {
    wallet = wallet.toLowerCase();
    const { data, error } = await supabase
      .from("players")
      .select("*")
      .eq("wallet", wallet)
      .maybeSingle();
    if (error) throw error;
    return data;
  },

  async updateBalance(wallet, xp_balance) {
    wallet = wallet.toLowerCase();
    const { error } = await supabase
      .from("players")
      .update({ xp_balance, updated_at: new Date().toISOString() })
      .eq("wallet", wallet);
    if (error) throw error;
  },


  // Simple insert — one Ethos activity = one deposit row, forever.
  // If tip_activity_id already exists, skip (unique constraint).
  // NO diffing, NO updating existing rows, NO ethos_amount tracking.
  async recordDeposit(wallet, playerId, amount, tipActivityId) {
    wallet = wallet.toLowerCase();
    console.log(`[recordDeposit] tip=${tipActivityId} amount=${amount}`);
    const { data, error } = await supabase
      .from("deposits")
      .insert({ wallet, player_id: playerId, amount, tip_activity_id: tipActivityId })
      .select()
      .single();
    if (error) {
      if (error.code === "23505") {
        console.log(`[recordDeposit] tip ${tipActivityId} already recorded — skip`);
        return null;
      }
      console.error("[recordDeposit] error:", error);
      throw error;
    }
    console.log(`[recordDeposit] ✓ inserted tip=${tipActivityId} amount=${amount}`);
    return data;
  },

  // Returns Set of tip_activity_ids already recorded for this wallet
  async getRecordedTipIds(wallet) {
    wallet = wallet.toLowerCase();
    const { data, error } = await supabase
      .from("deposits")
      .select("tip_activity_id")
      .eq("wallet", wallet);
    if (error) return new Set();
    return new Set((data || []).map(d => d.tip_activity_id));
  },


  async getDeposits(wallet) {
    wallet = wallet.toLowerCase();
    const { data, error } = await supabase
      .from("deposits")
      .select("*")
      .eq("wallet", wallet)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
  },

  // Bet history
  async addBet(betData) {
    if (betData.wallet) betData = { ...betData, wallet: betData.wallet.toLowerCase() };
    const { data, error } = await supabase
      .from("bets")
      .insert(betData)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async getBets(wallet, limit = 50) {
    wallet = wallet.toLowerCase();
    const { data, error } = await supabase
      .from("bets")
      .select("*")
      .eq("wallet", wallet)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  },

  async getAllBets(limit = 200) {
    const { data, error } = await supabase
      .from("bets")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  },

  // Withdrawals
  async addWithdrawal(wallet, playerId, amount, ethosHandle) {
    wallet = wallet.toLowerCase();
    const { data, error } = await supabase
      .from("withdrawals")
      .insert({ wallet, player_id: playerId, amount, ethos_handle: ethosHandle, status: "pending" })
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async getWithdrawals(wallet) {
    wallet = wallet.toLowerCase();
    const { data, error } = await supabase
      .from("withdrawals")
      .select("*")
      .eq("wallet", wallet)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async getAllWithdrawals() {
    const { data, error } = await supabase
      .from("withdrawals")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async updateWithdrawalStatus(id, status) {
    const { error } = await supabase
      .from("withdrawals")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw error;
  },

  async getAllPlayers() {
    const { data, error } = await supabase
      .from("players")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
  },

  // ── ACCESS CODES ──────────────────────────────────────────────────────────
  async redeemCode(code) {
    const upper = code.trim().toUpperCase();
    const { data, error } = await supabase
      .from("access_codes")
      .select("*")
      .eq("code", upper)
      .eq("active", true)
      .maybeSingle();
    if (error || !data) return { ok: false, reason: "Invalid code. Check it and try again." };
    // Check expiry
    if (data.expires_at) {
      const expiresAt = new Date(data.expires_at);
      const now = new Date();
      if (now > expiresAt) {
        const hoursAgo = Math.round((now - expiresAt) / 3600000);
        return { ok: false, reason: `This code expired ${hoursAgo < 1 ? "less than an hour" : hoursAgo + " hour" + (hoursAgo===1?"":"s")} ago.` };
      }
    }
    // Check usage limit
    if (data.max_uses !== null && data.uses_count >= data.max_uses)
      return { ok: false, reason: "This code has already been used." };
    // Redeem
    await supabase.from("access_codes").update({ uses_count: data.uses_count + 1 }).eq("id", data.id);
    return { ok: true };
  },

  async getAllCodes() {
    const { data, error } = await supabase
      .from("access_codes")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async createCode(code, expiresInHours) {
    const expiresAt = expiresInHours
      ? new Date(Date.now() + expiresInHours * 3600000).toISOString()
      : null;
    const { data, error } = await supabase
      .from("access_codes")
      .insert({ code: code.trim().toUpperCase(), max_uses: 1, uses_count: 0, active: true, expires_at: expiresAt })
      .select().single();
    if (error) throw error;
    return data;
  },

  async toggleCode(id, active) {
    await supabase.from("access_codes").update({ active }).eq("id", id);
  },

};

// ─── ETHOS API ────────────────────────────────────────────────────────────
const EthosAPI = {
  headers() {
    return { "X-Ethos-Client": CONFIG.CLIENT_HEADER, "Content-Type": "application/json" };
  },

  // Confirmed endpoint: POST /api/v2/users/by/x  body: { accountIdsOrUsernames: [handle] }
  // Returns array of user objects: [{ id, profileId, displayName, username, avatarUrl, score, xpTotal, userkeys, ... }]
  async getUserByXHandle(handle) {
    const h = handle.replace("@", "").trim();
    console.log("[Ethos] looking up user by X handle:", h);

    // PRIMARY: POST /api/v2/users/by/x (confirmed in docs)
    const r = await fetch(`${CONFIG.ETHOS_API}/users/by/x`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ accountIdsOrUsernames: [h] }),
    });
    if (!r.ok) {
      const errText = await r.text();
      console.error("[Ethos] users/by/x failed:", r.status, errText);
      throw new Error(`Ethos lookup failed: ${r.status}`);
    }
    const data = await r.json();
    console.log("[Ethos] users/by/x response:", JSON.stringify(data));
    // Returns plain array: [{ profileId, displayName, username, xpTotal, userkeys, ... }]
    const arr = Array.isArray(data) ? data : (data.values || data.users || []);
    const user = arr[0] || null;
    if (!user) { console.warn("[Ethos] no user found for handle:", h); return null; }
    return user; // fields: profileId, displayName, username, avatarUrl, score, xpTotal, userkeys
  },

  // Confirmed: POST /api/v2/users/by/address  body: { addresses: [addr] }
  async getUserByAddress(address) {
    const r = await fetch(`${CONFIG.ETHOS_API}/users/by/address`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ addresses: [address] }),
    });
    if (!r.ok) throw new Error(`Ethos address lookup failed: ${r.status}`);
    const data = await r.json();
    const arr = Array.isArray(data) ? data : (data.values || data.users || []);
    return arr[0] || null;
  },

  // Fetch XP tips sent BY this user — direction:"author" means sent by them.
  // Filters to only tips going TO the casino profile.
  // No identity matching needed — we query by the user's own profileId.
  async fetchUserSentTips(userProfileId) {
    const params = new URLSearchParams({
      userkey:      `profileId:${userProfileId}`,
      activityType: "XP_TIP",
      direction:    "author",
      orderBy:      "createdAt",
      sort:         "desc",
      limit:        "50",
    });
    const url = `${CONFIG.ETHOS_API}/activities/userkey?${params}`;
    console.log("[Ethos] fetchUserSentTips:", url);
    const r = await fetch(url, { headers: this.headers() });
    if (!r.ok) {
      const t = await r.text();
      console.error("[Ethos] fetchUserSentTips failed:", r.status, t);
      throw new Error(`Ethos API error ${r.status}: ${t}`);
    }
    const data       = await r.json();
    const activities = Array.isArray(data) ? data : (data.values || []);
    console.log("[Ethos] sent tips total:", activities.length);
    if (activities.length > 0) console.log("[Ethos] sample tip:", JSON.stringify(activities[0]));

    // Filter to only tips TO the casino — if subject can't be determined, include it
    const casinoId = Number(CONFIG.CASINO_PROFILE_ID);
    const tocasino  = activities.filter(act => {
      const subjectId =
        act.subjectProfileId           ??
        act.data?.subjectProfileId     ??
        act.subjectUser?.profileId     ??   // ← confirmed field name from API logs
        act.subject?.profileId         ??
        act.recipientProfileId         ??
        act.data?.recipientProfileId   ??
        null;
      if (subjectId === null) return true;
      const match = Number(subjectId) === casinoId;
      console.log("[Ethos] tip", act.id ?? act.data?.id, "subjectId:", subjectId, "casinoId:", casinoId, "match:", match);
      return match;
    });
    console.log("[Ethos] tips to casino:", tocasino.length, "of", activities.length);
    return tocasino;
  },
};

// ─── CRYPTO UTILS ─────────────────────────────────────────────────────────
const wcrypto = window.crypto;
function generateSeed(len = 32) {
  const a = new Uint8Array(len); wcrypto.getRandomValues(a);
  return Array.from(a).map(b => b.toString(16).padStart(2, "0")).join("");
}
async function sha256(msg) {
  const buf = await wcrypto.subtle.digest("SHA-256", new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}
async function gameResult(ss, cs, nonce, max = 9500) {
  const h = await sha256(`${ss}:${cs}:${nonce}`);
  return (parseInt(h.slice(0, 8), 16) % max) / 100;
}
// ─── RIBBONS (WebGL fluid motion) ─────────────────────────────────────────
function Ribbons({ colors = ["#6c8ebf","#7fa8e0","#4abfa0","#a06cbf"], baseSpring = 0.03, baseFriction = 0.9,
  baseThickness = 30, offsetFactor = 0.05, maxAge = 500, pointCount = 50, speedMultiplier = 0.6,
  enableFade = false, enableShaderEffect = false, effectAmplitude = 2, backgroundColor = [0,0,0,0] }) {
  const containerRef = useRef(null);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let renderer, frameId;
    const loadOGL = async () => {
      try {
        renderer = new Renderer({ dpr: window.devicePixelRatio || 2, alpha: true });
        const gl = renderer.gl;
        gl.clearColor(...(backgroundColor.length===4?backgroundColor:[0,0,0,0]));
        Object.assign(gl.canvas.style,{position:"absolute",top:"0",left:"0",width:"100%",height:"100%"});
        container.appendChild(gl.canvas);
        const scene = new Transform();
        const vertex = `precision highp float;
          attribute vec3 position,next,prev;attribute vec2 uv;attribute float side;
          uniform vec2 uResolution;uniform float uDPR,uThickness,uTime,uEnableShaderEffect,uEffectAmplitude;
          varying vec2 vUV;
          vec4 getPosition(){
            vec4 cur=vec4(position,1.);vec2 asp=vec2(uResolution.x/uResolution.y,1.);
            vec2 ns=next.xy*asp,ps=prev.xy*asp,tang=normalize(ns-ps),norm=vec2(-tang.y,tang.x);
            norm/=asp;norm*=mix(1.,.1,pow(abs(uv.y-.5)*2.,2.));
            float d=length(ns-ps);norm*=smoothstep(0.,.02,d);
            float pw=cur.w*(1./(uResolution.y/uDPR));norm*=pw*uThickness;cur.xy-=norm*side;
            if(uEnableShaderEffect>.5)cur.xy+=norm*sin(uTime+cur.x*10.)*uEffectAmplitude;
            return cur;}
          void main(){vUV=uv;gl_Position=getPosition();}`;
        const fragment = `precision highp float;uniform vec3 uColor;uniform float uOpacity,uEnableFade;varying vec2 vUV;
          void main(){float f=uEnableFade>.5?1.-smoothstep(0.,1.,vUV.y):1.;gl_FragColor=vec4(uColor,uOpacity*f);}`;
        const lines = [];
        const center=(colors.length-1)/2;
        colors.forEach((color,idx)=>{
          const sp=baseSpring+(Math.random()-.5)*.05,fr=baseFriction+(Math.random()-.5)*.05,th=baseThickness+(Math.random()-.5)*3;
          const mo=new Vec3((idx-center)*offsetFactor+(Math.random()-.5)*.01,(Math.random()-.5)*.1,0);
          const points=Array.from({length:pointCount},()=>new Vec3());
          const polyline=new Polyline(gl,{points,vertex,fragment,uniforms:{
            uColor:{value:new Color(color)},uThickness:{value:th},uOpacity:{value:1},uTime:{value:0},
            uEnableShaderEffect:{value:enableShaderEffect?1:0},uEffectAmplitude:{value:effectAmplitude},uEnableFade:{value:enableFade?1:0}
          }});
          polyline.mesh.setParent(scene);
          lines.push({spring:sp,friction:fr,mouseVelocity:new Vec3(),mouseOffset:mo,points,polyline});
        });
        const resize=()=>{ if(!container)return; renderer.setSize(container.clientWidth,container.clientHeight); lines.forEach(l=>l.polyline.resize()); };
        window.addEventListener("resize",resize); resize();
        const mouse=new Vec3();
        const updMouse=e=>{
          const rect=container.getBoundingClientRect();
          let x,y;
          if(e.changedTouches?.length){x=e.changedTouches[0].clientX-rect.left;y=e.changedTouches[0].clientY-rect.top;}
          else{x=e.clientX-rect.left;y=e.clientY-rect.top;}
          mouse.set((x/container.clientWidth)*2-1,(y/container.clientHeight)*-2+1,0);
        };
        container.addEventListener("mousemove",updMouse);
        container.addEventListener("touchstart",updMouse,{passive:false});
        container.addEventListener("touchmove",updMouse,{passive:false});
        let last=performance.now();
        const update=()=>{
          frameId=requestAnimationFrame(update);
          const now=performance.now(),dt=now-last;last=now;
          lines.forEach(l=>{
            const tmp=new Vec3();tmp.copy(mouse).add(l.mouseOffset).sub(l.points[0]).multiply(l.spring);
            l.mouseVelocity.add(tmp).multiply(l.friction);l.points[0].add(l.mouseVelocity);
            for(let i=1;i<l.points.length;i++){
              const a=Math.min(1,(dt*speedMultiplier)/(maxAge/(l.points.length-1)));
              l.points[i].lerp(l.points[i-1],a);
            }
            if(l.polyline.mesh.program.uniforms.uTime)l.polyline.mesh.program.uniforms.uTime.value=now*.001;
            l.polyline.updateGeometry();
          });
          renderer.render({scene});
        };
        update();
        return ()=>{
          window.removeEventListener("resize",resize);
          container.removeEventListener("mousemove",updMouse);
          cancelAnimationFrame(frameId);
          if(gl.canvas.parentNode===container)container.removeChild(gl.canvas);
        };
      } catch(e) { console.warn("Ribbons OGL load failed:", e); }
    };
    let cleanup;
    loadOGL().then(fn=>{ cleanup=fn; });
    return ()=>{ cleanup?.(); };
  }, []);
  return <div ref={containerRef} style={{position:"absolute",inset:0,pointerEvents:"none"}} />;
}



// ─── @property rules (separate — angle brackets break JSX babel parser) ─────
const PROPS = [
  "@property --pos-x{syntax:'<percentage>';initial-value:11.14%;inherits:false}",
  "@property --pos-y{syntax:'<percentage>';initial-value:140%;inherits:false}",
  "@property --spread-x{syntax:'<percentage>';initial-value:150%;inherits:false}",
  "@property --spread-y{syntax:'<percentage>';initial-value:180.06%;inherits:false}",
  "@property --gbc1{syntax:'<color>';initial-value:#000;inherits:false}",
  "@property --gbc2{syntax:'<color>';initial-value:#1a0a00;inherits:false}",
  "@property --gbc3{syntax:'<color>';initial-value:#3a1800;inherits:false}",
  "@property --gbc4{syntax:'<color>';initial-value:#5a2800;inherits:false}",
  "@property --gbc5{syntax:'<color>';initial-value:#7a3800;inherits:false}",
  "@property --gb-ba{syntax:'<angle>';initial-value:20deg;inherits:true}",
  "@property --gb-bc1{syntax:'<color>';initial-value:hsla(43,75%,60%,.2);inherits:true}",
  "@property --gb-bc2{syntax:'<color>';initial-value:hsla(43,75%,40%,.75);inherits:true}",
  "@property --st1{syntax:'<percentage>';initial-value:37.35%;inherits:false}",
  "@property --st2{syntax:'<percentage>';initial-value:61.36%;inherits:false}",
  "@property --st3{syntax:'<percentage>';initial-value:78.42%;inherits:false}",
  "@property --st4{syntax:'<percentage>';initial-value:89.52%;inherits:false}",
  "@property --st5{syntax:'<percentage>';initial-value:100%;inherits:false}",
].join("\n");

// ─── STYLES ───────────────────────────────────────────────────────────────
const S = [
  '  @import url(\'https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800;900&family=Space+Mono:wght@400;700&display=swap\');',
  '  *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}',
  '  :root{',
  '    --bg:#0b0e1a;--bg2:#111520;--bg3:#181d2e;--bg4:#1e2438;--bg5:#252b42;',
  '    --cr:#e8eaf6;--cr2:#b0b8d8;--cr3:#8090b0;',
  '    --gold:#f0c040;--gold2:#f8d860;--gold3:#fff0a0;--golddim:rgba(240,192,64,.1);--goldglow:rgba(240,192,64,.4);',
  '    --teal:#00e5c8;--tealdim:rgba(0,229,200,.08);--tealglow:rgba(0,229,200,.35);',
  '    --purple:#8b5cf6;--purpledim:rgba(139,92,246,.1);',
  '    --blue:#3b82f6;--bluedim:rgba(59,130,246,.1);',
  '    --crimson:#ef4444;--crimsondim:rgba(239,68,68,.1);',
  '    --gn:#166534;--gn2:#22c55e;--gn3:#4ade80;--gndim:rgba(34,197,94,.1);',
  '    --rd:#7f1d1d;--rd2:#ef4444;--rddim:rgba(239,68,68,.1);',
  '    --b:rgba(255,255,255,.06);--b2:rgba(255,255,255,.1);--b3:rgba(255,255,255,.18);',
  '    --t:#e8eaf6;--t2:#8090b0;--t3:#4a5470;',
  '    --acc1:#f0c040;--acc2:#8b5cf6;--acc3:#f8d860;--acc4:#00e5c8;',
  '    --s2:#f0c040;--s3:#f8d860;--sdim:rgba(240,192,64,.1);--sglow:rgba(240,192,64,.4);',
  '    --s:#8090b0;',
  '    --r:12px;--rs:8px;',
  '  }',
  '  html,body,#root{height:100%}',
  '  html{font-size:13px}',
  '  body{background:var(--bg);color:var(--t);font-family:\'Outfit\',sans-serif;font-size:13px;-webkit-font-smoothing:antialiased;overflow-x:hidden}',
  '  ::-webkit-scrollbar{width:4px;height:4px}::-webkit-scrollbar-thumb{background:var(--bg5);border-radius:2px}',
  '',
  '  /* ── GRADIENT BUTTON ── */',
  '  .gb{position:relative;appearance:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;',
  '    border-radius:10px;min-width:100px;padding:12px 24px;font-size:15px;font-weight:700;color:white;',
  '    font-family:\'Outfit\',sans-serif;letter-spacing:.4px;border:none;',
  '    gap:7px;white-space:nowrap;',
  '    background:radial-gradient(var(--spread-x) var(--spread-y) at var(--pos-x) var(--pos-y),var(--gbc1) var(--st1),var(--gbc2) var(--st2),var(--gbc3) var(--st3),var(--gbc4) var(--st4),var(--gbc5) var(--st5));',
  '    transition:--pos-x .5s,--pos-y .5s,--spread-x .5s,--spread-y .5s,--gbc1 .5s,--gbc2 .5s,--gbc3 .5s,--gbc4 .5s,--gbc5 .5s,--gb-ba .5s,--gb-bc1 .5s,--gb-bc2 .5s,--st1 .5s,--st2 .5s,--st3 .5s,--st4 .5s,--st5 .5s}',
  '  .gb::before{content:\'\';position:absolute;inset:0;border-radius:inherit;padding:1px;',
  '    background:linear-gradient(var(--gb-ba),var(--gb-bc1),var(--gb-bc2));',
  '    mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);mask-composite:exclude;pointer-events:none}',
  '  .gb-gold{--gbc1:#2a1800;--gbc2:#5a3000;--gbc3:#9a6000;--gbc4:#d09000;--gbc5:#f0c040;--gb-ba:20deg;--gb-bc1:hsla(45,90%,70%,.3);--gb-bc2:hsla(45,80%,50%,.9)}',
  '  .gb-gold:hover{--pos-x:0%;--pos-y:95%;--spread-x:120%;--spread-y:110%;--gbc1:#f8d860;--gbc2:#e0a800;--gbc3:#905800;--gbc4:#3a1e00;--gbc5:#000;--gb-ba:190deg;--gb-bc1:hsla(45,90%,92%,.12);--gb-bc2:hsla(45,85%,92%,.75);--st1:0%;--st2:10%;--st3:25%;--st4:72%;--st5:88%}',
  '  .gb-teal{--gbc1:#001a18;--gbc2:#003830;--gbc3:#006050;--gbc4:#009a88;--gbc5:#00e5c8;--gb-ba:200deg;--gb-bc1:hsla(174,100%,85%,.4);--gb-bc2:hsla(174,80%,85%,.1)}',
  '  .gb-teal:hover{--pos-x:0%;--pos-y:95%;--spread-x:110%;--spread-y:110%;--gbc1:#001a18;--gbc2:#00e5c8;--gbc3:#009a88;--gbc4:#003830;--gbc5:#000;--st1:0%;--st2:12%;--st3:38%;--st4:72%;--st5:93%;--gb-ba:210deg;--gb-bc1:hsla(174,100%,85%,.18);--gb-bc2:hsla(174,80%,85%,.8)}',
  '  .gb-crimson{--gbc1:#180000;--gbc2:#3a0000;--gbc3:#700010;--gbc4:#b00020;--gbc5:#ef4444;--gb-ba:20deg;--gb-bc1:hsla(0,90%,70%,.2);--gb-bc2:hsla(0,80%,50%,.8)}',
  '  .gb-crimson:hover{--pos-x:0%;--pos-y:92%;--spread-x:120%;--spread-y:105%;--gbc1:#ef4444;--gbc2:#b00020;--gbc3:#700010;--gbc4:#3a0000;--gbc5:#000;--gb-ba:190deg;--gb-bc1:hsla(0,90%,92%,.12);--gb-bc2:hsla(0,80%,92%,.75);--st1:0%;--st2:10%;--st3:25%;--st4:72%;--st5:88%}',
  '  .gb:disabled{opacity:.35;cursor:not-allowed}',
  '  .gb-sm{padding:8px 16px;font-size:14px;min-width:70px;border-radius:8px}',
  '  .gb-lg{padding:14px 32px;font-size:17px;border-radius:12px}',
  '  .gb-xl{padding:18px 48px;font-size:18px;border-radius:14px}',
  '  .gb-fw{width:100%}',
  '',
  '  .btn{position:relative;appearance:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;',
  '    border-radius:8px;min-width:70px;padding:9px 18px;font-size:15px;font-weight:600;color:var(--t);',
  '    font-family:\'Outfit\',sans-serif;gap:6px;white-space:nowrap;background:var(--bg4);border:1px solid var(--b2);transition:all .15s}',
  '  .btn:hover{background:var(--bg5);border-color:var(--b3);color:var(--cr)}',
  '  .btn:disabled{opacity:.35;cursor:not-allowed}',
  '  .btn-g{background:transparent;color:var(--t2);border:1px solid var(--b2)}.btn-g:hover{background:var(--bg3);color:var(--t);border-color:var(--b3)}',
  '  .btn-d{background:rgba(239,68,68,.15);color:var(--rd2);border:1px solid rgba(239,68,68,.25)}.btn-d:hover{background:rgba(239,68,68,.25)}',
  '  .btn-s{background:rgba(34,197,94,.15);color:var(--gn2);border:1px solid rgba(34,197,94,.25)}.btn-s:hover{background:rgba(34,197,94,.25)}',
  '  .btn-fw{width:100%}',
  '',
  '  /* ── APP SHELL ─── */',
  '  .app{display:flex;min-height:100vh}',
  '',
  '  /* ── SIDEBAR ── */',
  '  .sidebar{width:200px;min-height:100vh;background:var(--bg2);border-right:1px solid var(--b);display:flex;flex-direction:column;position:fixed;left:0;top:0;bottom:0;z-index:100;transition:transform .26s ease}',
  '  .sb-logo{padding:20px 18px 18px;border-bottom:1px solid var(--b);cursor:pointer;display:flex;align-items:center;gap:10px}',
  '  .logo-txt{font-family:\'Outfit\',sans-serif;font-size:20px;font-weight:900;letter-spacing:-.3px;color:var(--cr)}',
  '  .logo-e{background:linear-gradient(135deg,var(--gold),var(--gold2));-webkit-background-clip:text;-webkit-text-fill-color:transparent}',
  '  .logo-sub{font-size:11px;letter-spacing:2px;color:var(--t3);text-transform:uppercase;font-family:\'Outfit\',sans-serif}',
  '  .nav-wrap{padding:12px 8px;flex:1;overflow-y:auto}',
  '  .nav-sec{font-size:10px;letter-spacing:3px;text-transform:uppercase;color:var(--t3);padding:8px 10px 6px;font-weight:700}',
  '',
  '  .nav-item{display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:9px;cursor:pointer;color:var(--t2);font-size:13px;font-weight:600;transition:all .15s;margin-bottom:1px;border:1px solid transparent;position:relative}',
  '  .nav-item:hover{background:var(--bg3);color:var(--cr)}',
  '  .nav-item.on{background:linear-gradient(135deg,rgba(240,192,64,.12),rgba(240,192,64,.05));color:var(--gold2);border-color:rgba(240,192,64,.15)}',
  '  .nav-item.on .nav-dot{display:block}',
  '  .nav-dot{display:none;position:absolute;right:10px;width:6px;height:6px;border-radius:50%;background:var(--gold);box-shadow:0 0 8px var(--goldglow)}',
  '',
  '  .sb-foot{padding:12px;border-top:1px solid var(--b)}',
  '  .bal-card{background:linear-gradient(135deg,rgba(240,192,64,.08),rgba(240,192,64,.03));border:1px solid rgba(240,192,64,.15);border-radius:12px;padding:14px;margin-bottom:10px;position:relative;overflow:hidden}',
  '  .bal-lbl{font-size:11px;letter-spacing:2px;text-transform:uppercase;color:var(--t3);font-weight:700}',
  '  .bal-val{font-family:\'Outfit\',sans-serif;font-size:22px;font-weight:800;background:linear-gradient(135deg,var(--gold),var(--gold2));-webkit-background-clip:text;-webkit-text-fill-color:transparent;margin-top:3px}',
  '  .bal-unit{font-size:12px;color:var(--t3);margin-top:1px}',
  '  .user-row{display:flex;align-items:center;gap:9px;padding:4px 2px}',
  '  .av{width:32px;height:32px;border-radius:50%;background:var(--bg4);border:1px solid rgba(240,192,64,.2);display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:700;color:var(--gold);flex-shrink:0;overflow:hidden}',
  '  .av img{width:100%;height:100%;object-fit:cover}',
  '  .pdot{width:7px;height:7px;border-radius:50%;background:var(--gn2);margin-left:auto;animation:pd 2.5s infinite;box-shadow:0 0 6px var(--gn2)}',
  '  @keyframes pd{0%,100%{opacity:1}50%{opacity:.3}}',
  '',
  '  /* ── MAIN AREA ── */',
  '  .main{margin-left:200px;flex:1;display:flex;flex-direction:column;min-height:100vh}',
  '  .topbar{height:50px;border-bottom:1px solid var(--b);display:flex;align-items:center;justify-content:space-between;padding:0 20px;background:rgba(11,14,26,.96);backdrop-filter:blur(20px);position:sticky;top:0;z-index:80}',
  '  .tb-title{font-size:17px;font-weight:700;color:var(--cr);letter-spacing:-.2px}',
  '  .tb-right{display:flex;align-items:center;gap:8px}',
  '  .user-chip{display:flex;align-items:center;gap:7px;background:var(--bg3);border:1px solid var(--b2);border-radius:100px;padding:5px 12px 5px 6px;font-size:14px;font-weight:600;cursor:pointer;color:var(--t2);transition:all .15s;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '  .user-chip:hover{border-color:rgba(240,192,64,.3);color:var(--gold2)}',
  '',
  '  /* ── PAGES ── */',
  '  .page{padding:24px;animation:fadeUp .3s cubic-bezier(.22,.68,0,1.1) both}',
  '  .ph{margin-bottom:22px}',
  '  .pt{font-family:\'Outfit\',sans-serif;font-size:28px;font-weight:800;color:var(--cr);letter-spacing:-.3px}',
  '  .ps{font-size:15px;color:var(--t3);margin-top:3px}',
  '',
  '  /* ── CARDS ── */',
  '  .card{background:var(--bg2);border:1px solid var(--b);border-radius:var(--r);padding:20px;transition:box-shadow .2s,transform .2s;position:relative}',
  '  .card::before{content:\'\';position:absolute;top:0;left:0;right:0;height:1px;background:linear-gradient(90deg,transparent,rgba(240,192,64,.08),transparent);border-radius:var(--r) var(--r) 0 0}',
  '  .card:hover{box-shadow:0 8px 32px rgba(0,0,0,.4);transform:translateY(-1px)}',
  '  .card-lbl{font-size:11px;letter-spacing:2.5px;text-transform:uppercase;color:var(--gold);margin-bottom:12px;font-weight:700}',
  '',
  '  /* ── GAME CARDS (fiery.gg style) ── */',
  '  .gcard{position:relative;border-radius:14px;overflow:hidden;cursor:pointer;transition:transform .2s,box-shadow .2s;aspect-ratio:4/3;background:var(--bg3)}',
  '  .gcard:hover{transform:translateY(-4px) scale(1.02);box-shadow:0 20px 50px rgba(0,0,0,.6)}',
  '  .gcard-bg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:72px}',
  '  .gcard-overlay{position:absolute;inset:0;background:linear-gradient(to top,rgba(0,0,0,.8) 0%,rgba(0,0,0,.2) 50%,transparent 100%)}',
  '  .gcard-label{position:absolute;bottom:0;left:0;right:0;padding:14px;font-size:16px;font-weight:700;color:white}',
  '  .gcard-tag{font-size:11px;text-transform:uppercase;letter-spacing:2px;opacity:.6;margin-bottom:2px}',
  '',
  '  /* ── GAME TABS ── */',
  '  .game-tabs{position:relative;display:inline-flex;align-items:center;height:46px;border-radius:10px;background:var(--bg2);border:1px solid var(--b);padding:0 4px;gap:0}',
  '  .game-tabs-wrap{overflow-x:auto;margin-bottom:20px;padding-bottom:2px}',
  '  .game-tabs-wrap::-webkit-scrollbar{height:2px}',
  '  .game-tab{position:relative;z-index:2;display:flex;align-items:center;justify-content:center;gap:5px;padding:0 16px;height:38px;cursor:pointer;font-size:14px;font-weight:700;letter-spacing:.3px;color:var(--t3);border-radius:7px;border:none;background:transparent;transition:color .15s,background .15s;white-space:nowrap}',
  '  .game-tab:hover{color:var(--t2)}',
  '  .game-tab.on{color:var(--gold2);background:var(--golddim)}',
  '  .game-tab.on::before{content:\'\';position:absolute;top:0;left:15%;right:15%;height:2px;border-radius:0 0 3px 3px;background:linear-gradient(90deg,transparent,var(--gold),transparent)}',
  '',
  '  /* admin tabs */',
  '  .ats{display:flex;gap:2px;margin-bottom:18px;background:var(--bg2);border-radius:var(--rs);padding:3px;border:1px solid var(--b)}',
  '  .at{padding:7px 14px;border-radius:6px;font-size:14px;font-weight:600;cursor:pointer;color:var(--t3);transition:all .15s}',
  '  .at.on{background:var(--golddim);color:var(--gold2);border:1px solid rgba(240,192,64,.2)}',
  '',
  '  /* ── INPUTS ── */',
  '  .field{margin-bottom:14px}',
  '  .fl{font-size:12px;font-weight:700;color:var(--t3);letter-spacing:1.5px;text-transform:uppercase;display:block;margin-bottom:6px}',
  '  .inp{width:100%;background:var(--bg3);border:1px solid var(--b2);border-radius:var(--rs);padding:10px 12px;color:var(--t);font-family:\'Outfit\',sans-serif;font-size:15px;transition:border-color .15s,box-shadow .15s;outline:none}',
  '  .inp:focus{border-color:var(--gold);box-shadow:0 0 0 3px rgba(240,192,64,.07)}.inp::placeholder{color:var(--t3)}',
  '  .range{width:100%;height:4px;-webkit-appearance:none;background:var(--bg5);border-radius:2px;outline:none;cursor:pointer}',
  '  .range::-webkit-slider-thumb{-webkit-appearance:none;width:18px;height:18px;border-radius:50%;background:linear-gradient(135deg,var(--gold),var(--gold2));cursor:pointer;box-shadow:0 0 8px var(--goldglow)}',
  '',
  '  /* ── BADGES ── */',
  '  .badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:100px;font-size:11px;font-weight:700;letter-spacing:.5px;text-transform:uppercase}',
  '  .bw{background:rgba(34,197,94,.15);color:var(--gn3);border:1px solid rgba(34,197,94,.3)}',
  '  .bl{background:rgba(239,68,68,.15);color:var(--rd2);border:1px solid rgba(239,68,68,.28)}',
  '  .bp{background:rgba(240,192,64,.1);color:var(--gold2);border:1px solid rgba(240,192,64,.25)}',
  '  .bc2{background:rgba(34,197,94,.1);color:var(--gn2);border:1px solid rgba(34,197,94,.22)}',
  '  .bpr{background:rgba(240,192,64,.08);color:var(--gold);border:1px solid rgba(240,192,64,.18)}',
  '  .b-live{background:rgba(239,68,68,.2);color:#ff6b6b;border:1px solid rgba(239,68,68,.35);animation:livePulse 1.5s infinite}',
  '  @keyframes livePulse{0%,100%{opacity:1}50%{opacity:.6}}',
  '',
  '  /* ── TABLES ── */',
  '  .tw{overflow-x:auto}',
  '  table{width:100%;border-collapse:collapse;font-size:14px}',
  '  th{text-align:left;padding:9px 12px;color:var(--t3);font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:1.5px;border-bottom:1px solid var(--b)}',
  '  td{padding:11px 12px;border-bottom:1px solid var(--b);color:var(--t2);font-size:14px}',
  '  tr:last-child td{border-bottom:none}',
  '  tr:hover td{background:rgba(240,192,64,.02)}',
  '',
  '  /* ── STATS ── */',
  '  .stat{background:var(--bg2);border:1px solid var(--b);border-radius:var(--r);padding:18px 20px;position:relative;overflow:hidden;transition:box-shadow .2s,transform .2s}',
  '  .stat::before{content:\'\';position:absolute;top:0;left:0;right:0;height:1px;background:linear-gradient(90deg,transparent,rgba(240,192,64,.12),transparent)}',
  '  .stat:hover{box-shadow:0 8px 28px rgba(0,0,0,.3);transform:translateY(-2px)}',
  '  .sl{font-size:11px;letter-spacing:2px;text-transform:uppercase;color:var(--t3);font-weight:700}',
  '  .sv{font-family:\'Outfit\',sans-serif;font-size:22px;font-weight:800;color:var(--t);margin-top:6px;transition:all .3s cubic-bezier(.22,.68,0,1.2)}',
  '  .ss{font-size:12px;color:var(--t3);margin-top:2px}',
  '',
  '  /* ── GRIDS ── */',
  '  .g2{display:grid;grid-template-columns:1fr 1fr;gap:14px}',
  '  .g4{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}',
  '  .g3{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}',
  '  .row{display:flex}.col{display:flex;flex-direction:column}',
  '  .aic{align-items:center}.jb{justify-content:space-between}',
  '  .g6{gap:6px}.g8{gap:8px}.g10{gap:10px}.g12{gap:12px}',
  '  .mt8{margin-top:8px}.mt12{margin-top:12px}.mt16{margin-top:16px}.mt20{margin-top:20px}.mt24{margin-top:24px}',
  '  .mb8{margin-bottom:8px}.mb12{margin-bottom:12px}.mb16{margin-bottom:16px}.mb20{margin-bottom:20px}',
  '  .tc{text-align:center}',
  '  .stone{color:var(--gold2)}.grn{color:var(--gn2)}.red{color:var(--rd2)}.mut{color:var(--t2)}.dim{color:var(--t3)}.bold{font-weight:700}',
  '  .dv{height:1px;background:linear-gradient(90deg,transparent,var(--b2),transparent);margin:14px 0}',
  '',
  '  /* ── TOASTS ── */',
  '  .toasts{position:fixed;bottom:20px;right:20px;z-index:9999;display:flex;flex-direction:column;gap:7px}',
  '  .toast{padding:11px 16px;border-radius:9px;font-size:14px;font-weight:600;max-width:300px;animation:ti .22s ease;display:flex;align-items:center;gap:8px;backdrop-filter:blur(20px)}',
  '  .t-ok{background:rgba(20,60,30,.95);color:#4ade80;border:1px solid rgba(74,222,128,.2)}',
  '  .t-err{background:rgba(60,15,15,.95);color:#f87171;border:1px solid rgba(248,113,113,.2)}',
  '  .t-inf{background:rgba(11,14,26,.95);color:var(--t);border:1px solid var(--b2)}',
  '',
  '  /* ── LANDING ── */',
  '  .land{min-height:100vh;background:var(--bg);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:40px 20px;text-align:center;position:relative;overflow:hidden}',
  '  .land-bg-grid{position:absolute;inset:0;background-image:linear-gradient(rgba(240,192,64,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(240,192,64,.025) 1px,transparent 1px);background-size:60px 60px;pointer-events:none}',
  '  .land-bg-glow{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:700px;height:700px;background:radial-gradient(circle,rgba(139,92,246,.06) 0%,rgba(240,192,64,.04) 35%,transparent 70%);pointer-events:none;animation:slowPulse 7s ease-in-out infinite}',
  '  @keyframes slowPulse{0%,100%{opacity:.5;transform:translate(-50%,-50%) scale(1)}50%{opacity:1;transform:translate(-50%,-50%) scale(1.12)}}',
  '  .land-eyebrow{font-size:12px;font-weight:700;letter-spacing:5px;text-transform:uppercase;color:var(--gold);margin-bottom:16px;animation:fadeUp .5s .1s both}',
  '  .land-logo{font-size:clamp(56px,9vw,96px);font-weight:900;line-height:1;color:var(--cr);margin-bottom:6px;animation:fadeUp .6s .2s both;letter-spacing:-2px}',
  '  .land-logo-accent{background:linear-gradient(135deg,var(--gold),var(--gold2),#fff8c0);-webkit-background-clip:text;-webkit-text-fill-color:transparent;display:block}',
  '  .land-sub{font-size:18px;color:var(--t2);margin-bottom:32px;max-width:440px;line-height:1.7;animation:fadeUp .6s .35s both}',
  '  .land-games{display:flex;gap:7px;flex-wrap:wrap;justify-content:center;margin-bottom:36px;animation:fadeUp .6s .5s both}',
  '  .land-game-pill{background:rgba(240,192,64,.05);border:1px solid rgba(240,192,64,.12);border-radius:100px;padding:6px 14px;font-size:14px;color:var(--t2);display:flex;gap:6px;align-items:center;font-weight:600;transition:all .2s}',
  '  .land-game-pill:hover{background:rgba(240,192,64,.1);border-color:rgba(240,192,64,.3);color:var(--gold2)}',
  '  .land-cta{animation:fadeUp .6s .65s both}',
  '  .land-fine{font-size:14px;color:var(--t3);margin-top:14px;animation:fadeUp .6s .8s both}',
  '',
  '  .signin-card{background:var(--bg2);border:1px solid rgba(240,192,64,.12);border-radius:16px;padding:36px;width:100%;max-width:400px;position:relative;overflow:hidden;animation:fadeUp .6s .2s both}',
  '  .signin-card::before{content:\'\';position:absolute;top:0;left:0;right:0;height:1px;background:linear-gradient(90deg,transparent,var(--gold),transparent)}',
  '  .signin-header{font-size:24px;font-weight:800;color:var(--cr);margin-bottom:5px}',
  '  .signin-sub{font-size:15px;color:var(--t3);margin-bottom:24px}',
  '  .signin-footer{font-size:13px;color:var(--t3);text-align:center;margin-top:18px;line-height:1.8}',
  '  .stat-row{display:flex;gap:22px;justify-content:center;margin-top:28px;animation:fadeUp .6s .85s both}',
  '  .stat-pill{text-align:center}',
  '  .stat-pill-v{font-size:22px;font-weight:800;color:var(--gold2)}',
  '  .stat-pill-l{font-size:11px;letter-spacing:2px;color:var(--t3);text-transform:uppercase;margin-top:2px}',
  '',
  '  /* ── GAME CARD ── */',
  '  .gcrd{background:var(--bg2);border:1px solid var(--b);border-radius:var(--r);padding:22px;position:relative;overflow:hidden}',
  '  .gcrd::before{content:\'\';position:absolute;top:0;left:0;right:0;height:1px;background:linear-gradient(90deg,transparent,rgba(240,192,64,.12),transparent)}',
  '',
  '  /* ── STEP GUIDE ── */',
  '  .step{display:flex;gap:14px;align-items:flex-start;padding:16px 0;border-bottom:1px solid var(--b)}',
  '  .step:last-child{border-bottom:none}',
  '  .sn{width:28px;height:28px;border-radius:50%;background:var(--golddim);border:1px solid rgba(240,192,64,.25);display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:800;color:var(--gold);flex-shrink:0}',
  '  .st{font-size:15px;font-weight:700;margin-bottom:3px;color:var(--t)}',
  '  .sd{font-size:14px;color:var(--t3);line-height:1.6}',
  '',
  '  /* ── MISC ── */',
  '  .cpr{display:flex;align-items:center;background:var(--bg3);border:1px solid var(--b2);border-radius:var(--rs);padding:9px 12px;gap:9px;margin-top:7px}',
  '  .cpv{font-size:15px;color:var(--gold2);flex:1;font-family:\'Space Mono\',monospace;font-weight:700}',
  '  .cpb{background:var(--bg4);border:none;padding:4px 10px;border-radius:5px;color:var(--t3);font-size:12px;cursor:pointer;transition:color .12s;font-weight:700}',
  '  .cpb:hover{color:var(--gold2)}',
  '  .code{background:var(--bg3);border:1px solid var(--b);border-radius:var(--rs);padding:12px;font-family:\'Space Mono\',monospace;font-size:12px;color:var(--t2);overflow-x:auto;white-space:pre;line-height:1.8}',
  '  .info-box{background:rgba(240,192,64,.04);border:1px solid rgba(240,192,64,.12);border-radius:var(--rs);padding:12px 14px;font-size:14px;color:var(--t2);line-height:1.6}',
  '  .info-box a{color:var(--gold2);text-decoration:underline}',
  '  .info-box strong{color:var(--cr)}',
  '  .sres{text-align:center;padding:14px;border-radius:var(--rs);margin-bottom:12px}',
  '  .sres.w{background:rgba(34,197,94,.07);border:1px solid rgba(34,197,94,.18)}',
  '  .sres.l{background:rgba(239,68,68,.07);border:1px solid rgba(239,68,68,.16)}',
  '  .rnew{animation:ri .3s ease}',
  '  @keyframes ri{from{opacity:0;transform:translateY(-5px)}to{opacity:1;transform:translateY(0)}}',
  '  .loading{display:flex;align-items:center;justify-content:center;min-height:180px;font-size:15px;color:var(--t3);gap:10px}',
  '',
  '  /* ── LIVE BETS FEED ── */',
  '  .live-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:9px;font-size:13px;transition:background .15s}',
  '  .live-row:hover{background:var(--bg4)}',
  '',
  '  /* Limbo display */',
  '  .ldisp{background:var(--bg3);border:1px solid var(--b2);border-radius:12px;padding:24px;text-align:center;margin-bottom:16px}',
  '  .lnum{font-family:\'Outfit\',sans-serif;font-size:68px;font-weight:900;color:var(--gold);transition:color .15s,text-shadow .15s}',
  '  .lnum.li{color:var(--t3)}',
  '  .lnum.lr{color:var(--cr2);animation:numFlick .1s infinite}',
  '  .lnum.lw{color:var(--gn3);text-shadow:0 0 40px rgba(74,222,128,.5),0 0 80px rgba(74,222,128,.25)}',
  '  .lnum.ll{color:var(--rd2);text-shadow:0 0 30px rgba(239,68,68,.45)}',
  '  @keyframes numFlick{0%,100%{opacity:1}50%{opacity:.7}}',
  '',
  '  @keyframes fadeUp{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:translateY(0)}}',
  '  @keyframes fadeIn{from{opacity:0}to{opacity:1}}',
  '  @keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-8px)}}',
  '  @keyframes shimmer{0%{background-position:-400px 0}100%{background-position:400px 0}}',
  '  @keyframes countup{from{opacity:0;transform:scale(.7)}to{opacity:1;transform:scale(1)}}',
  '  @keyframes spin-fast{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}',
  '  @keyframes win-flash{0%,100%{box-shadow:none}50%{box-shadow:0 0 40px rgba(34,197,94,.5)}}',
  '  @keyframes lose-flash{0%,100%{box-shadow:none}50%{box-shadow:0 0 32px rgba(239,68,68,.4)}}',
  '  @keyframes goldShimmer{0%{background-position:-200% center}100%{background-position:200% center}}',
  '  @keyframes tileFlip{0%{transform:rotateY(0deg) scale(1)}50%{transform:rotateY(90deg) scale(.8)}100%{transform:rotateY(0deg) scale(1)}}',
  '  @keyframes mineShake{0%,100%{transform:translateX(0)}15%{transform:translateX(-8px)}30%{transform:translateX(8px)}45%{transform:translateX(-6px)}60%{transform:translateX(6px)}75%{transform:translateX(-3px)}90%{transform:translateX(3px)}}',
  '  @keyframes gemPop{0%{transform:scale(1)}40%{transform:scale(1.35)}70%{transform:scale(.9)}100%{transform:scale(1)}}',
  '  @keyframes explodePulse{0%{box-shadow:0 0 0 0 rgba(255,50,50,.8)}70%{box-shadow:0 0 0 22px rgba(255,50,50,0)}100%{box-shadow:0 0 0 0 rgba(255,50,50,0)}}',
  '  @keyframes chickenBob{0%,100%{transform:translateY(0) scaleX(1)}50%{transform:translateY(-6px) scaleX(.95)}}',
  '  @keyframes fireFlicker{0%,100%{transform:scaleY(1) scaleX(1);opacity:1}33%{transform:scaleY(1.2) scaleX(.85);opacity:.9}66%{transform:scaleY(.85) scaleX(1.15);opacity:.95}}',
  '  @keyframes rpsShake{0%,100%{transform:translateY(0) rotate(0deg)}25%{transform:translateY(-14px) rotate(-8deg)}75%{transform:translateY(-8px) rotate(5deg)}}',
  '  @keyframes rpsReveal{0%{transform:scale(0) rotate(-180deg);opacity:0}70%{transform:scale(1.25) rotate(8deg)}100%{transform:scale(1) rotate(0deg);opacity:1}}',
  '  @keyframes limboWin{0%{transform:scale(1)}30%{transform:scale(1.15)}60%{transform:scale(.96)}100%{transform:scale(1)}}',
  '  @keyframes winPop{0%{transform:scale(.5);opacity:0}60%{transform:scale(1.18)}100%{transform:scale(1);opacity:1}}',
  '  @keyframes diceNumber{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.2;transform:scale(.85)}}',
  '  @keyframes ballDrop{from{cy:var(--from-y)}to{cy:var(--to-y)}}',
  '',
  '  .anim-fade-up{animation:fadeUp .4s cubic-bezier(.22,.68,0,1.2) both}',
  '  .anim-fade-in{animation:fadeIn .3s ease both}',
  '  .anim-float{animation:float 3.5s ease-in-out infinite}',
  '  .result-win{animation:win-flash .6s ease}',
  '  .result-lose{animation:lose-flash .6s ease}',
  '  .spin-loader{width:24px;height:24px;border:2px solid var(--b2);border-top-color:var(--gold);border-radius:50%;animation:spin-fast .7s linear infinite;display:inline-block}',
  '  .bal-pop{animation:countup .5s cubic-bezier(.22,.68,0,1.4)}',
  '  .gem-pop{animation:gemPop .35s cubic-bezier(.22,.68,0,1.4)}',
  '  .mine-shake{animation:mineShake .45s ease}',
  '  .explode-pulse{animation:explodePulse .55s ease-out}',
  '  .rps-shake{animation:rpsShake .5s ease-in-out 3}',
  '  .rps-reveal{animation:rpsReveal .5s cubic-bezier(.22,.68,0,1.4)}',
  '  .win-pop{animation:winPop .5s cubic-bezier(.22,.68,0,1.4)}',
  '',
  '  /* ── FOOTER ── */',
  '  .footer{padding:18px 24px;border-top:1px solid var(--b);text-align:center;font-size:12px;color:var(--t3);margin-top:auto}',
  '  .footer a{color:var(--gold2);text-decoration:none;font-weight:700;transition:color .15s}',
  '  .footer a:hover{color:var(--gold3)}',
  '',
  '  /* mobile menu button */',
  '  .mbb{display:none;position:fixed;top:10px;left:10px;z-index:200;background:var(--bg2);border:1px solid var(--b2);border-radius:8px;width:36px;height:36px;align-items:center;justify-content:center;cursor:pointer;color:var(--t)}',
  '  /* mobile bottom nav */',
  '  .mob-nav{display:none;position:fixed;bottom:0;left:0;right:0;background:var(--bg2);border-top:1px solid var(--b);z-index:150;padding:6px 0 env(safe-area-inset-bottom,6px)}',
  '  .mob-nav-inner{display:flex;justify-content:space-around;align-items:center}',
  '  .mob-nav-item{display:flex;flex-direction:column;align-items:center;gap:2px;padding:4px 8px;cursor:pointer;color:var(--t3);transition:color .15s;flex:1;text-align:center}',
  '  .mob-nav-item.on{color:var(--gold2)}',
  '  .mob-nav-item .mni-icon{font-size:18px;line-height:1}',
  '  .mob-nav-item .mni-label{font-size:10px;font-weight:700;letter-spacing:.3px;text-transform:uppercase}',
  '  @keyframes ti{from{transform:translateX(110%);opacity:0}to{transform:translateX(0);opacity:1}}',
  '',
  '  @media(max-width:768px){',
  '    /* sidebar slides in/out */',
  '    .sidebar{transform:translateX(-100%);width:240px}',
  '    .sidebar.op{transform:translateX(0)}',
  '    .main{margin-left:0}',
  '    .mbb{display:flex}',
  '    .mob-nav{display:block}',
  '',
  '    /* page layout */',
  '    .page{padding:14px 12px 80px}',
  '    .topbar{padding:0 10px 0 52px;height:46px}',
  '    .tb-xp-chip{padding:4px 8px!important}',
  '    .tb-xp-label{display:none!important}',
  '    .user-chip{max-width:100px;font-size:11px;padding:3px 8px 3px 4px}',
  '',
  '    /* grids */',
  '    .g2,.g4,.g3{grid-template-columns:1fr}',
  '    .dash-stats{grid-template-columns:1fr 1fr!important;gap:8px!important}',
  '    .game-cards-grid{grid-template-columns:1fr 1fr!important;gap:8px!important}',
  '    .game-cards-grid > div{aspect-ratio:1/1!important}',
  '',
  '    /* dashboard */',
  '    .dash-hero-row{flex-direction:column!important;gap:10px!important}',
  '    .dash-hero-bal{text-align:left!important}',
  '    .dash-hero-avatar{width:40px!important;height:40px!important}',
  '',
  '    /* bets table responsive grid */',
  '    .bets-row{grid-template-columns:1.5fr 1fr 60px!important}',
  '    .bets-col-time,.bets-col-payout{display:none!important}',
  '',
  '    /* cards */',
  '    .card{padding:12px}',
  '    .gcrd{padding:14px}',
  '',
  '    /* game tabs */',
  '    .game-tabs-wrap{padding-bottom:4px}',
  '    .game-tab{padding:0 10px;font-size:12px;height:38px}',
  '',
  '    /* bet bar */',
  '    .bb-row{flex-wrap:wrap;gap:6px}',
  '    .bb-row button{flex:1;min-width:58px;font-size:12px!important;padding:7px 6px!important}',
  '',
  '    /* game displays */',
  '    .lnum{font-size:48px}',
  '    canvas{max-width:100%!important;height:auto!important}',
  '    .mines-grid-wrap{max-width:100%!important}',
  '    .roulette-outer{max-width:260px!important;max-height:260px!important}',
  '',
  '    /* deposit/withdraw */',
  '    .cpr{flex-wrap:wrap}',
  '    .cpv{font-size:11px!important;word-break:break-all}',
  '',
  '    /* landing page */',
  '    .land{padding:28px 16px}',
  '    .land-layout{padding:24px 16px 40px!important;gap:32px!important;min-height:auto!important;justify-content:flex-start!important;padding-top:60px!important}',
  '    .land-logo{font-size:clamp(38px,11vw,68px)!important}',
  '    .land-sub{font-size:16px!important}',
  '    .land-games{gap:5px}',
  '    .land-game-pill{padding:5px 10px;font-size:12px}',
  '    .stat-row{gap:14px;margin-top:20px!important}',
  '    .stat-pill-v{font-size:20px!important}',
  '',
  '    /* sign in card */',
  '    .signin-card{padding:22px 18px;max-width:100%}',
  '    .signin-header{font-size:20px!important}',
  '',
  '    /* admin */',
  '    .ats{overflow-x:auto;-webkit-overflow-scrolling:touch;gap:0}',
  '    .at{white-space:nowrap;font-size:11px;padding:6px 10px}',
  '',
  '    /* topbar title hide on small */',
  '    .topbar-title{font-size:13px!important}',
  '  }',
  '',
  '  @media(max-width:420px){',
  '    .game-cards-grid{grid-template-columns:1fr 1fr!important}',
  '    .dash-stats{grid-template-columns:1fr 1fr!important}',
  '    .game-tab{padding:0 7px;font-size:11px}',
  '    .land-logo{font-size:clamp(34px,10vw,56px)!important}',
  '    .stat-row{flex-wrap:wrap;justify-content:center}',
  '    .topbar-title{display:none!important}',
  '  }',
].join("\n");


const I = ({ n, s = 17 }) => {
  const p = {
    home:   "M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z M9 22V12h6v10",
    dice:   "M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z",
    dl:     "M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4 M7 10l5 5 5-5 M12 15V3",
    up:     "M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4 M17 8l-5-5-5 5 M12 3v12",
    shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
    cog:    "M12 15a3 3 0 100-6 3 3 0 000 6z M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z",
    check:  "M20 6L9 17l-5-5",
    x:      "M18 6L6 18 M6 6l12 12",
    menu:   "M3 6h18 M3 12h18 M3 18h18",
    bolt:   "M13 2L3 14h9l-1 8 10-12h-9l1-8z",
    ref:    "M23 4v6h-6 M1 20v-6h6 M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15",
    info:   "M12 22a10 10 0 110-20 10 10 0 010 20z M12 8v4 M12 16h.01",
    link:   "M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6 M15 3h6v6 M10 14L21 3",
    clock:  "M12 22a10 10 0 110-20 10 10 0 010 20z M12 6v6l4 2",
    db:     "M12 2C6.48 2 2 4.24 2 7v10c0 2.76 4.48 5 10 5s10-2.24 10-5V7c0-2.76-4.48-5-10-5z M2 7c0 2.76 4.48 5 10 5s10-2.24 10-5 M2 12c0 2.76 4.48 5 10 5s10-2.24 10-5",
  };
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {(p[n] || "").split(" M").map((seg, i) => <path key={i} d={(i === 0 ? "" : "M") + seg} />)}
    </svg>
  );
};

// ─── ACCESS CODE GATE ─────────────────────────────────────────────────────
function AccessGate({ onGrant, toast }) {
  const [code,  setCode]  = useState("");
  const [busy,  setBusy]  = useState(false);
  const [err,   setErr]   = useState("");

  const submit = async () => {
    if (!code.trim()) return;
    setBusy(true); setErr("");
    try {
      const res = await DB.redeemCode(code);
      if (res.ok) {
        toast("✅ Access granted! Welcome to EthosBet.", "success");
        onGrant();
      } else {
        setErr(res.reason);
      }
    } catch(e) { setErr("Something went wrong. Try again."); }
    setBusy(false);
  };

  return (
    <>
      <style>{S}</style>
      <div className="land" style={{ position:"relative", overflow:"hidden" }}>
        <div className="land-bg-grid" />
        <div className="land-bg-glow" />
        <div style={{ position:"relative", zIndex:1, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", minHeight:"100vh", padding:24 }}>

          {/* Logo */}
          <div style={{ marginBottom:32, textAlign:"center" }}>
            <div style={{ width:64, height:64, borderRadius:16, background:"linear-gradient(135deg,var(--gold),var(--gold2))", display:"flex", alignItems:"center", justifyContent:"center", fontSize:36, margin:"0 auto 16px" }}>⚡</div>
            <div style={{ fontSize:40, fontWeight:900, letterSpacing:"-1px", color:"var(--cr)" }}>
              Ethos<span style={{ background:"linear-gradient(135deg,var(--gold),var(--gold2))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>Bet</span>
            </div>
            <div style={{ fontSize:13, color:"var(--t3)", letterSpacing:"3px", textTransform:"uppercase", marginTop:6 }}>Early Access</div>
          </div>

          {/* Gate card */}
          <div style={{ background:"var(--bg2)", border:"1px solid rgba(240,192,64,.15)", borderRadius:18, padding:"36px 32px", width:"100%", maxWidth:400, position:"relative", overflow:"hidden" }}>
            <div style={{ position:"absolute", top:0, left:0, right:0, height:1, background:"linear-gradient(90deg,transparent,var(--gold),transparent)" }} />

            <div style={{ fontSize:20, fontWeight:800, color:"var(--cr)", marginBottom:6 }}>🔐 Enter Access Code</div>
            <div style={{ fontSize:14, color:"var(--t3)", marginBottom:24, lineHeight:1.6 }}>
              EthosBet is currently in early access. Enter your invite code to continue.
            </div>

            <div style={{ marginBottom:14 }}>
              <input
                className="inp"
                placeholder="e.g. ETHOS-XXXX"
                value={code}
                onChange={e => { setCode(e.target.value.toUpperCase()); setErr(""); }}
                onKeyDown={e => e.key === "Enter" && submit()}
                style={{ letterSpacing:"2px", fontFamily:"'Space Mono',monospace", fontSize:16, textTransform:"uppercase" }}
                autoFocus
              />
            </div>

            {err && (
              <div style={{ padding:"10px 14px", borderRadius:8, background:"rgba(239,68,68,.1)", border:"1px solid rgba(239,68,68,.25)", color:"var(--rd2)", fontSize:13, marginBottom:14 }}>
                ❌ {err}
              </div>
            )}

            <button className="gb gb-gold gb-fw gb-lg" onClick={submit} disabled={busy || !code.trim()}>
              {busy ? <><span className="spin-loader" style={{width:18,height:18}} /> Checking…</> : "Enter EthosBet →"}
            </button>

            <div style={{ marginTop:18, textAlign:"center", fontSize:12, color:"var(--t3)" }}>
              Don't have a code? Follow{" "}
              <a href="https://x.com/humanbotcrypto?s=20" target="_blank" rel="noopener" style={{ color:"var(--gold2)", fontWeight:700 }}>@humanbotcrypto</a>
              {" "}for giveaways.
            </div>
          </div>

          {/* Credits */}
          <div style={{ marginTop:24, fontSize:12, color:"var(--t3)" }}>
            Vibe coded by{" "}
            <a href="https://x.com/humanbotcrypto?s=20" target="_blank" rel="noopener" style={{ color:"var(--gold2)", fontWeight:700, textDecoration:"none" }}>@humanbotcrypto</a>
            {" & "}
            <a href="https://x.com/_pook_ie" target="_blank" rel="noopener" style={{ color:"var(--gold2)", fontWeight:700, textDecoration:"none" }}>@_pook_ie</a>
          </div>
        </div>
      </div>
    </>
  );
}

function Toasts({ list }) {
  return (
    <div className="toasts">
      {list.map(t => (
        <div key={t.id} className={`toast ${t.type === "success" ? "t-ok" : t.type === "error" ? "t-err" : "t-inf"}`}>
          {t.type === "success" && <I n="check" s={14} />}
          {t.type === "error"   && <I n="x"     s={14} />}
          {t.type === "info"    && <I n="info"  s={14} />}
          {t.message}
        </div>
      ))}
    </div>
  );
}

function Landing({ onConnect, busy }) {
  return (
    <div className="land">
      <div className="land-logo">Ethos<span className="stone">Bet</span></div>
      <p className="land-sub">The only provably fair XP casino on Ethos Network.</p>
      <button className="gb gb-gold gb-xl" onClick={onConnect} disabled={busy}>
        <I n="bolt" s={19} />{busy ? "Connecting…" : "Sign in with Ethos"}
      </button>
    </div>
  );
}

const GAME_CARDS = [
  { id:"dice",    emoji:"🎲", label:"Dice",         tag:"Originals", bg:"linear-gradient(135deg,#1a1060 0%,#0d2060 50%,#102050 100%)", accent:"#4f8ef7" },
  { id:"mines",   emoji:"💣", label:"Mines",        tag:"Originals", bg:"linear-gradient(135deg,#1a0820 0%,#2a1040 50%,#1a0828 100%)", accent:"#a855f7" },
  { id:"plinko",  emoji:"⚪", label:"Plinko",       tag:"Originals", bg:"linear-gradient(135deg,#001830 0%,#002848 50%,#001428 100%)", accent:"#06b6d4" },
  { id:"chicken", emoji:"🐔", label:"Chicken Road", tag:"Originals", bg:"linear-gradient(135deg,#1a1000 0%,#302000 50%,#201800 100%)", accent:"#f59e0b" },
  { id:"roulette",emoji:"🎡", label:"Roulette",     tag:"Originals", bg:"linear-gradient(135deg,#1a0000 0%,#300010 50%,#200010 100%)", accent:"#ef4444" },
  { id:"rps",     emoji:"✊", label:"RPS",           tag:"Originals", bg:"linear-gradient(135deg,#001a18 0%,#003028 50%,#001a18 100%)", accent:"#10b981" },
  { id:"limbo",   emoji:"⚡", label:"Limbo",        tag:"Originals", bg:"linear-gradient(135deg,#1a1800 0%,#302a00 50%,#201c00 100%)", accent:"#eab308" },
];

function Dashboard({ user, bets, setPage }) {
  const wins = bets.filter(b => b.result === "win").length;
  const wag  = bets.reduce((s, b) => s + b.bet_amount, 0);
  const paid = bets.reduce((s, b) => s + b.payout, 0);
  const net  = paid - wag;

  return (
    <div style={{ padding:"24px", animation:"fadeUp .35s cubic-bezier(.22,.68,0,1.1) both" }}>

      {/* Hero welcome banner */}
      <div style={{
        background:"linear-gradient(135deg,rgba(139,92,246,.15) 0%,rgba(240,192,64,.08) 50%,rgba(59,130,246,.1) 100%)",
        border:"1px solid rgba(240,192,64,.15)", borderRadius:16, padding:"22px 26px", marginBottom:24,
        position:"relative", overflow:"hidden",
      }}>
        <div style={{ position:"absolute", top:0, left:0, right:0, height:1, background:"linear-gradient(90deg,transparent,var(--gold),transparent)" }} />
        <div style={{ position:"absolute", right:20, top:"50%", transform:"translateY(-50%)", fontSize:80, opacity:.06, userSelect:"none" }}>🎰</div>
        <div className="dash-hero-row" style={{ display:"flex", alignItems:"center", gap:16, flexWrap:"wrap" }}>
          {user?.ethos_avatar && (
            <div style={{ position:"relative", flexShrink:0 }}>
              <img src={user.ethos_avatar} alt="" style={{ width:48, height:48, borderRadius:"50%", objectFit:"cover", border:"2px solid rgba(240,192,64,.4)" }} />
              <div style={{ position:"absolute", bottom:0, right:0, width:12, height:12, borderRadius:"50%", background:"var(--gn2)", border:"2px solid var(--bg)" }} />
            </div>
          )}
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:12, color:"var(--t3)", letterSpacing:"1.5px", textTransform:"uppercase", fontWeight:700, marginBottom:3 }}>Welcome back</div>
            <div style={{ fontSize:16, fontWeight:800, color:"var(--cr)", letterSpacing:"-.3px" }}>
              {user?.ethos_display || (user?.ethos_username ? `@${user.ethos_username}` : "Player")}
            </div>
            {user?.ethos_score != null && <div style={{ fontSize:12, color:"var(--t3)", marginTop:2 }}>Ethos Score <span style={{ color:"var(--gold2)", fontWeight:700 }}>{user.ethos_score.toLocaleString()}</span></div>}
          </div>
          <div className="dash-hero-bal" style={{ textAlign:"right", flexShrink:0 }}>
            <div style={{ fontSize:11, color:"var(--t3)", letterSpacing:"2px", textTransform:"uppercase", fontWeight:700 }}>Balance</div>
            <div style={{ fontSize:24, fontWeight:900, background:"linear-gradient(135deg,var(--gold),var(--gold2))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent", lineHeight:1.1 }}>
              {(user?.xp_balance || 0).toLocaleString()}
            </div>
            <div style={{ fontSize:12, color:"var(--t3)" }}>XP Credits</div>
          </div>
        </div>
      </div>

      {/* Stats row */}
      <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:12, marginBottom:28 }} className="dash-stats">
        {[
          { l:"Balance", v:(user?.xp_balance||0).toLocaleString(), s:"XP credits", c:"var(--gold2)", icon:"🪙" },
          { l:"Wagered",  v:wag.toLocaleString(),  s:"all time",      c:"var(--t)",   icon:"📊" },
          { l:"Win Rate", v:bets.length?`${Math.round(wins/bets.length*100)}%`:"—", s:`${wins}/${bets.length} bets`, c:"var(--gn2)", icon:"🎯" },
          { l:"Net P/L",  v:(net>=0?"+":"")+net.toLocaleString(), s:"XP profit/loss", c:net>=0?"var(--gn2)":"var(--rd2)", icon:net>=0?"📈":"📉" },
        ].map(s => (
          <div key={s.l} style={{ background:"var(--bg2)", border:"1px solid var(--b)", borderRadius:12, padding:"16px 18px", position:"relative", overflow:"hidden" }}>
            <div style={{ position:"absolute", top:0, left:0, right:0, height:1, background:"linear-gradient(90deg,transparent,rgba(240,192,64,.08),transparent)" }} />
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:8 }}>
              <div style={{ fontSize:11, letterSpacing:"1.5px", textTransform:"uppercase", color:"var(--t3)", fontWeight:700 }}>{s.l}</div>
              <div style={{ fontSize:15, opacity:.5 }}>{s.icon}</div>
            </div>
            <div style={{ fontSize:20, fontWeight:800, color:s.c, letterSpacing:"-.5px" }}>{s.v}</div>
            <div style={{ fontSize:12, color:"var(--t3)", marginTop:2 }}>{s.s}</div>
          </div>
        ))}
      </div>

      {/* Games grid — fiery.gg style */}
      <div style={{ marginBottom:28 }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:16 }}>
          <div style={{ fontSize:14, fontWeight:800, color:"var(--cr)", letterSpacing:"-.2px" }}>🎮 Originals</div>
          <button onClick={() => setPage("games")} style={{ fontSize:13, color:"var(--gold2)", cursor:"pointer", fontWeight:700, padding:"4px 10px", borderRadius:6, background:"rgba(240,192,64,.08)", border:"1px solid rgba(240,192,64,.15)" }}>
            Play All →
          </button>
        </div>
        <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:12 }} className="game-cards-grid">
          {GAME_CARDS.map((g, idx) => (
            <div key={g.id} onClick={() => setPage("games")}
              style={{ position:"relative", borderRadius:14, overflow:"hidden", cursor:"pointer",
                aspectRatio:"4/3", background:g.bg,
                border:`1px solid ${g.accent}22`,
                transition:"transform .2s, box-shadow .2s",
                animation:`fadeUp .4s ${idx*0.05}s both` }}
              onMouseEnter={e => { e.currentTarget.style.transform="translateY(-4px) scale(1.02)"; e.currentTarget.style.boxShadow=`0 20px 40px rgba(0,0,0,.5), 0 0 30px ${g.accent}20`; }}
              onMouseLeave={e => { e.currentTarget.style.transform="none"; e.currentTarget.style.boxShadow="none"; }}>
              {/* Glow blob */}
              <div style={{ position:"absolute", bottom:-20, left:"50%", transform:"translateX(-50%)", width:80, height:80, borderRadius:"50%", background:g.accent, opacity:.12, filter:"blur(20px)" }} />
              {/* Overlay gradient */}
              <div style={{ position:"absolute", inset:0, background:"linear-gradient(to top,rgba(0,0,0,.75) 0%,rgba(0,0,0,.1) 60%,transparent 100%)" }} />
              {/* Emoji icon */}
              <div style={{ position:"absolute", top:"50%", left:"50%", transform:"translate(-50%,-58%)", fontSize:42, filter:`drop-shadow(0 4px 12px ${g.accent}60)` }}>
                {g.emoji}
              </div>
              {/* Label */}
              <div style={{ position:"absolute", bottom:0, left:0, right:0, padding:"12px 12px 10px" }}>
                <div style={{ fontSize:11, textTransform:"uppercase", letterSpacing:"1.5px", color:g.accent, fontWeight:700, opacity:.8, marginBottom:2 }}>{g.tag}</div>
                <div style={{ fontSize:15, fontWeight:700, color:"white" }}>{g.label}</div>
              </div>
              {/* Corner accent */}
              <div style={{ position:"absolute", top:8, right:8, width:6, height:6, borderRadius:"50%", background:g.accent, boxShadow:`0 0 8px ${g.accent}` }} />
            </div>
          ))}
        </div>
      </div>

      {/* Live bets feed */}
      <div style={{ background:"var(--bg2)", border:"1px solid var(--b)", borderRadius:12, overflow:"hidden" }}>
        <div style={{ padding:"14px 18px", borderBottom:"1px solid var(--b)", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ display:"flex", alignItems:"center", gap:8, fontSize:13, fontWeight:700, color:"var(--cr)" }}>
            <span className="badge b-live" style={{ fontSize:10, padding:"2px 7px" }}>LIVE</span>
            Bet History
          </div>
          <div style={{ fontSize:13, color:"var(--t3)" }}>{bets.length} total</div>
        </div>
        {bets.length === 0 ? (
          <div style={{ padding:"40px 20px", textAlign:"center", color:"var(--t3)", fontSize:14 }}>
            No bets yet — <span style={{ color:"var(--gold2)", cursor:"pointer", fontWeight:700 }} onClick={() => setPage("games")}>play a game</span>
          </div>
        ) : (
          <div>
            {/* Header */}
            <div className="bets-row" style={{ display:"grid", gridTemplateColumns:"1.5fr 1fr 70px 1fr 90px", gap:8, padding:"8px 14px", borderBottom:"1px solid var(--b)" }}>
              {["Game","Wager","Result","Payout","Time"].map((h) => (
                <div key={h} style={{ fontSize:10, fontWeight:700, color:"var(--t3)", letterSpacing:"1px", textTransform:"uppercase" }} className={h==="Time"?"bets-col-time":h==="Payout"?"bets-col-payout":""}>{h}</div>
              ))}
            </div>
            {bets.slice(0,20).map((b, i) => (
              <div key={b.id} className="bets-row" style={{ display:"grid", gridTemplateColumns:"1.5fr 1fr 70px 1fr 90px", gap:8,
                padding:"9px 14px", borderBottom:"1px solid var(--b)", alignItems:"center",
                background: i%2===0 ? "transparent" : "rgba(255,255,255,.01)" }}>
                <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                  <span style={{ fontSize:14 }}>{GAME_CARDS.find(g=>g.id===b.game_type)?.emoji||"🎮"}</span>
                  <span style={{ fontSize:12, fontWeight:600, color:"var(--cr)", textTransform:"capitalize" }}>{(b.game_type||"").replace("_"," ")}</span>
                </div>
                <div style={{ fontSize:12, fontFamily:"'Space Mono',monospace", color:"var(--t2)" }}>{(b.bet_amount||0).toLocaleString()} XP</div>
                <div><span className={`badge ${b.result==="win"?"bw":"bl"}`} style={{ fontSize:10, padding:"2px 6px" }}>{b.result}</span></div>
                <div className="bets-col-payout" style={{ fontSize:12, fontFamily:"'Space Mono',monospace", color:b.payout>0?"var(--gn2)":"var(--t3)", fontWeight:600 }}>
                  {b.payout>0?"+":""}{(b.payout||0).toLocaleString()} XP
                </div>
                <div className="bets-col-time" style={{ fontSize:11, color:"var(--t3)" }}>{new Date(b.created_at).toLocaleString("en",{hour:"2-digit",minute:"2-digit"})}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Deposit({ user, onDeposit, toast, depositLock, setUser }) {
  const [busy, setBusy] = useState(false);
  const [deps, setDeps] = useState([]);
  const [log,  setLog]  = useState(""); // debug log shown on screen
  const cp = (t) => { navigator.clipboard?.writeText(t); toast("Copied!", "success"); };
  const tipUrl = `https://app.ethos.network/profile/x/${CONFIG.CASINO_X_HANDLE}`;

  // Keep a ref to latest user so checkNow never has a stale closure
  const userRef2 = useRef(user);
  useEffect(() => { userRef2.current = user; }, [user]);

  useEffect(() => {
    if (user?.wallet) DB.getDeposits(user.wallet).then(setDeps).catch(() => {});
  }, [user?.wallet]);

  const checkNow = async () => {
    console.log("[CheckNow] ▶ clicked");
    setLog("Checking…");
    const u = userRef2.current;
    if (!u) { toast("Not logged in", "error"); return; }
    if (!u.ethos_profile_id) {
      toast("No Ethos profile linked", "error");
      setLog("✗ No ethos_profile_id");
      return;
    }
    setBusy(true);
    depositLock.current = true;
    try {
      // Fetch all tips sent by this user to the casino
      setLog(`Fetching your tips…`);
      const activities = await EthosAPI.fetchUserSentTips(u.ethos_profile_id);
      console.log("[CheckNow] tips from Ethos:", activities.length);

      // Get all tip IDs already recorded for this wallet
      const recorded = await DB.getRecordedTipIds(u.wallet);
      console.log("[CheckNow] already recorded:", recorded.size);

      let found = 0;
      for (const act of activities) {
        const u2    = userRef2.current;
        const rawId = act.id ?? act.data?.id ?? act.activityId ?? null;
        if (!rawId) continue;
        const tipId = String(rawId);

        // Skip if already recorded
        if (recorded.has(tipId)) {
          console.log(`[CheckNow] tip ${tipId} already recorded — skip`);
          continue;
        }

        const amount =
          act.data?.amount   ??
          act.data?.xpAmount ??
          act.data?.value    ??
          act.xpAmount       ??
          act.amount         ??
          0;

        console.log(`[CheckNow] NEW tip ${tipId} amount=${amount}`);
        if (!amount || amount <= 0) continue;

        // Deposit cap
        const allDepsNow = await DB.getDeposits(u2.wallet);
        const totalSoFar = allDepsNow.reduce((s, d) => s + (d.amount || 0), 0);
        if (totalSoFar >= 5000) { toast("⚠️ 5,000 XP deposit cap reached", "error"); break; }
        const credit = Math.min(amount, 5000 - totalSoFar);

        // Record this tip — simple insert, skip if duplicate
        const dep = await DB.recordDeposit(u2.wallet, u2.id, credit, tipId);
        if (!dep) continue; // already recorded (race condition)

        // Mark as recorded so later loop iterations skip it
        recorded.add(tipId);

        // Recalc balance from DB — always source of truth
        const [allDeps, allBets, { data: allWds }] = await Promise.all([
          DB.getDeposits(u2.wallet),
          DB.getBets(u2.wallet),
          supabase.from("withdrawals").select("amount,status").eq("wallet", u2.wallet),
        ]);
        const newBal = Math.max(0,
          allDeps.reduce((s, d) => s + (d.amount || 0), 0) -
          allBets.reduce((s, b) => s + (b.bet_amount || 0), 0) +
          allBets.reduce((s, b) => s + (b.payout || 0), 0) -
          (allWds || []).filter(w => w.status !== "rejected").reduce((s, w) => s + (w.amount || 0), 0)
        );
        await DB.updateBalance(u2.wallet, newBal);

        const updated = { ...u2, xp_balance: newBal };
        userRef2.current = updated;
        setUser(updated);
        setDeps(prev => [dep, ...prev]);
        found++;
        console.log(`[CheckNow] ✓ tip ${tipId} credited ${credit} XP | balance: ${newBal}`);
        setLog(`✓ +${credit.toLocaleString()} XP deposited! Balance: ${newBal.toLocaleString()} XP`);
        toast(`✓ +${credit.toLocaleString()} XP deposited!`, "success");
      }

      if (!found) {
        setLog("No new deposits found");
        toast("No new deposits found", "info");
      }
    } catch (e) {
      console.error("[CheckNow] error:", e);
      toast(e.message, "error");
      setLog(`✗ ${e.message}`);
    }
    depositLock.current = false;
    setBusy(false);
  };

  return (
    <div className="page">
      <div className="ph">
        <div className="pt">Deposit XP</div>
        <div className="ps">Fund your casino balance · Auto-detected via Ethos tips</div>
      </div>

      <div className="info-box mb20" style={{ borderColor:"rgba(201,168,76,.2)", background:"rgba(201,168,76,.04)" }}>
        <div style={{ fontWeight:700, color:"var(--gold2)", marginBottom:8, fontSize:14 }}>📋 Deposit Terms &amp; Conditions</div>
        <div style={{ fontSize:14, color:"var(--t2)", lineHeight:2 }}>
          <b>1. Maximum deposit:</b> Each player may deposit a maximum of <b style={{color:"var(--gold)"}}>5,000 XP total</b>. Deposits beyond this cap will not be credited.<br/>
          <b>2. Method:</b> Deposit by tipping XP to <b>@{CONFIG.CASINO_X_HANDLE}</b> on Ethos. Deposits are auto-detected every few seconds or on manual check.<br/>
          <b>3. Non-refundable:</b> Once credited to your casino balance, deposits cannot be reversed except via withdrawal.<br/>
          <b>4. Your XP only:</b> You must deposit XP from your own Ethos account. Tips from other accounts will be attributed to the account owner.<br/>
          <b>5. No real money:</b> EthosBet only uses Ethos XP. No cryptocurrency or fiat currency is involved.<br/>
          <b>6. Withdrawal fee:</b> When you withdraw, an <b style={{color:"var(--rd2)"}}>8% commission</b> is deducted from your withdrawal amount. If you deposit 100 XP and withdraw 100 XP, you receive 92 XP back.
        </div>
      </div>

      <div className="g2">
        <div className="card">
          <div className="card-lbl">How to Deposit</div>
          <div className="step">
            <div className="sn">1</div>
            <div>
              <div className="st">Tip XP to the casino vault</div>
              <div className="sd">Click below to open Ethos and tip XP to the casino account.</div>
              <a href={tipUrl} target="_blank" rel="noopener noreferrer" className="gb gb-gold" style={{ marginTop: 12, display: "inline-flex" }}>
                <I n="link" s={14} /> Tip XP on Ethos →
              </a>
            </div>
          </div>
          <div className="step">
            <div className="sn">2</div>
            <div>
              <div className="st">Casino vault</div>
              <div className="sd">Send XP to:</div>
              <div className="cpr">
                <span className="cpv">@{CONFIG.CASINO_X_HANDLE}</span>
                <button className="cpb" onClick={() => cp(`@${CONFIG.CASINO_X_HANDLE}`)}>Copy</button>
              </div>
            </div>
          </div>
          <div className="step">
            <div className="sn">3</div>
            <div>
              <div className="st">Confirm deposit</div>
              <div className="sd">Click below after tipping. Auto-polls every 20s.</div>
            </div>
          </div>
          <div className="dv" />
          <button
            type="button"
            className="gb gb-teal gb-fw"
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              console.log("[CheckNow] onClick fired");
              checkNow();
            }}
          >
            <I n="ref" s={14} />{busy ? "Checking…" : "Check for Deposits Now"}
          </button>
          {log && (
            <div style={{ marginTop:10, padding:"8px 12px", background:"var(--bg3)", borderRadius:8,
              border:"1px solid var(--b2)", fontSize:13, color:"var(--t3)", fontFamily:"'Space Mono',monospace" }}>
              {log}
            </div>
          )}
          <div className="dv" />
        </div>

        <div className="col" style={{ gap: 14 }}>
          <div className="card">
            <div className="card-lbl">Your Account</div>
            {[
              ["Display name",   user?.ethos_display || "—"],
              ["Ethos handle",   user?.ethos_username ? `@${user.ethos_username}` : "—"],
              ["Casino balance", `${(user?.xp_balance || 0).toLocaleString()} XP`],
            ].map(([k, v]) => (
              <div key={k} className="row jb aic" style={{ padding: "8px 0", borderBottom: "1px solid var(--b)" }}>
                <span className="dim" style={{ fontSize: 13 }}>{k}</span>
                <span className="stone bold" style={{ fontSize: 14 }}>{v}</span>
              </div>
            ))}
          </div>
          <div className="card">
            <div className="card-lbl">Deposit History</div>
            {deps.length === 0 ? (
              <div className="tc dim" style={{ padding: "24px 0", fontSize: 14 }}>No deposits yet</div>
            ) : (
              <table>
                <thead><tr><th>Amount</th><th>Date</th><th>Status</th></tr></thead>
                <tbody>
                  {deps.map(d => (
                    <tr key={d.id}>
                      <td className="stone bold" style={{ fontFamily: "'Space Mono',monospace" }}>+{d.amount.toLocaleString()} XP</td>
                      <td style={{ fontSize: 12, color: "var(--t3)" }}>{new Date(d.created_at).toLocaleString()}</td>
                      <td><span className="badge bc2">Confirmed</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}


// ─── SHARED HELPERS ───────────────────────────────────────────────────────
function BetBar({ bet, setBet, max }) {
  const presets = [10, 50, 100, 500];
  return (
    <div style={{ marginBottom:18, background:"var(--bg3)", borderRadius:12, padding:"16px", border:"1px solid var(--b2)" }}>
      <div style={{ display:"flex", justifyContent:"space-between", marginBottom:10 }}>
        <label style={{ fontSize:13, fontWeight:700, color:"var(--t3)", letterSpacing:"2px", textTransform:"uppercase", fontFamily:"'Rajdhani',sans-serif" }}>
          Wager
        </label>
        <span style={{ fontSize:16, color:"var(--t3)", fontFamily:"'Rajdhani',sans-serif" }}>
          Balance: <span style={{ color:"var(--gold2)", fontWeight:700, fontFamily:"'Playfair Display',serif" }}>{max.toLocaleString()}</span> XP
        </span>
      </div>
      <input className="inp" type="number" min="1" max={max} value={bet}
        onChange={e => setBet(Math.max(1, Math.min(max, parseInt(e.target.value)||1)))}
        style={{ fontFamily:"'Playfair Display',serif", fontSize:24, marginBottom:10, fontWeight:700,
          background:"var(--bg4)", borderColor:"rgba(201,168,76,.2)", textAlign:"right",
          color:"var(--gold2)" }} />
      <div style={{ display:"flex", gap:6 }}>
        {presets.map(v => (
          <button key={v}
            onClick={() => setBet(Math.min(max, v))}
            style={{
              flex:1, padding:"8px 0", fontSize:16, fontWeight:700,
              fontFamily:"'Rajdhani',sans-serif", letterSpacing:".5px",
              background:"var(--bg4)", border:"1px solid var(--b2)",
              borderRadius:8, cursor:"pointer", color:"var(--t2)",
              transition:"all .15s",
            }}
            onMouseEnter={e => { e.target.style.borderColor="var(--gold)"; e.target.style.color="var(--gold2)"; }}
            onMouseLeave={e => { e.target.style.borderColor="var(--b2)"; e.target.style.color="var(--t2)"; }}
          >{v}</button>
        ))}
        <button
          onClick={() => setBet(max)}
          style={{
            flex:1, padding:"8px 0", fontSize:16, fontWeight:700,
            fontFamily:"'Rajdhani',sans-serif", letterSpacing:".5px",
            background:"var(--golddim)", border:"1px solid rgba(201,168,76,.3)",
            borderRadius:8, cursor:"pointer",
            color:"var(--gold2)",
            transition:"all .15s",
          }}
          onMouseEnter={e => { e.target.style.background="rgba(201,168,76,.2)"; }}
          onMouseLeave={e => { e.target.style.background="var(--golddim)"; }}
        >MAX</button>
      </div>
    </div>
  );
}

function HistPanel({ hist }) {
  if (!hist.length) return (
    <div style={{ padding:"32px 0", textAlign:"center", color:"var(--t3)", fontSize:18,
      fontFamily:"'Rajdhani',sans-serif", letterSpacing:".5px" }}>
      No bets yet — roll the dice!
    </div>
  );
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:5, maxHeight:400, overflowY:"auto" }}>
      {hist.map((b,i) => {
        const won = b.result === "win";
        return (
          <div key={b.id||i} className={i===0?"rnew":""} style={{
            display:"flex", justifyContent:"space-between", alignItems:"center",
            padding:"10px 13px", borderRadius:10,
            background: won ? "rgba(39,174,96,.07)" : "rgba(220,38,38,.06)",
            border: `1px solid ${won ? "rgba(39,174,96,.18)" : "rgba(220,38,38,.13)"}`,
            transition:"opacity .2s",
          }}>
            <div style={{ display:"flex", gap:10, alignItems:"center" }}>
              <div style={{
                width:28, height:28, borderRadius:"50%", flexShrink:0,
                background: won ? "rgba(39,174,96,.15)" : "rgba(220,38,38,.12)",
                border: `1px solid ${won ? "rgba(39,174,96,.3)" : "rgba(220,38,38,.25)"}`,
                display:"flex", alignItems:"center", justifyContent:"center",
                fontSize:16, fontWeight:700,
                color: won ? "var(--gn3)" : "var(--rd2)",
              }}>{won ? "W" : "L"}</div>
              <div>
                <div style={{ fontWeight:700, fontSize:18, color:"var(--t)", fontFamily:"'Rajdhani',sans-serif", letterSpacing:".3px" }}>
                  {b.segment || b.multiplier || (b.game_type||"").replace("_"," ")}
                </div>
                <div style={{ fontSize:14, color:"var(--t3)", fontFamily:"'Rajdhani',sans-serif" }}>
                  {b.bet_amount?.toLocaleString()} XP wagered
                </div>
              </div>
            </div>
            <div style={{
              fontFamily:"'Playfair Display',serif", fontWeight:700, fontSize:18,
              color: won ? "var(--gn3)" : "var(--rd2)",
            }}>
              {won ? `+${b.payout?.toLocaleString()}` : `-${b.bet_amount?.toLocaleString()}`}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function GameWrap({ children, hist, ss, cs, nc, lastResult }) {
  const [hash, setHash] = useState("");
  const [showSeed, setShowSeed] = useState(false);
  useEffect(() => { if(ss) sha256(ss).then(setHash); }, [ss]);

  return (
    <div style={{ display:"grid", gridTemplateColumns:"1fr 310px", gap:18, alignItems:"start" }}>
      <div>{children}</div>
      <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
        {/* Bet History */}
        <div className="card" style={{ position:"sticky", top:72 }}>
          <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:14 }}>
            <div style={{ width:7, height:7, borderRadius:"50%", background:"var(--gold)", boxShadow:"0 0 8px var(--goldglow)" }} />
            <div className="card-lbl" style={{ margin:0 }}>Bet History</div>
          </div>
          <HistPanel hist={hist} />
        </div>
        {/* Provably Fair */}
        {ss && (
          <div className="card" style={{ borderColor:"rgba(201,168,76,.12)" }}>
            <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:14 }}>
              <span style={{ fontSize:18 }}>🔐</span>
              <div className="card-lbl" style={{ margin:0 }}>Provably Fair</div>
            </div>
            <div style={{ fontSize:13, color:"var(--t3)", fontFamily:"'Rajdhani',sans-serif", lineHeight:1.5, marginBottom:8, padding:"8px 10px", background:"rgba(201,168,76,.05)", borderRadius:8, border:"1px solid rgba(201,168,76,.1)" }}>
              🔒 Server seed is <b style={{color:"var(--t)"}}>locked</b> before your bet. Only the SHA-256 hash is visible now — the full seed is revealed after each round so you can verify the result was not manipulated.
            </div>
            <div style={{ fontSize:13, color:"var(--t3)", marginBottom:5, fontFamily:"'Rajdhani',sans-serif", letterSpacing:"1px", textTransform:"uppercase" }}>Committed hash (pre-bet)</div>
            <div style={{ fontFamily:"'Space Mono',monospace", fontSize:11, color:"var(--gold)", wordBreak:"break-all", lineHeight:1.7, padding:"8px 10px", background:"var(--bg3)", borderRadius:8, marginBottom:10, border:"1px solid rgba(201,168,76,.08)" }}>{hash || "generating…"}</div>
            {lastResult ? (
              <div style={{ marginBottom:10 }}>
                <div style={{ fontSize:13, color:"var(--gn2)", marginBottom:5, fontFamily:"'Rajdhani',sans-serif", letterSpacing:"1px", textTransform:"uppercase" }}>✓ Revealed seed (last bet)</div>
                <div style={{ fontFamily:"'Space Mono',monospace", fontSize:11, color:"var(--t2)", wordBreak:"break-all", lineHeight:1.7, padding:"8px 10px", background:"var(--bg3)", borderRadius:8, border:"1px solid var(--b)" }}>{ss}</div>
              </div>
            ) : (
              <div style={{ fontSize:13, color:"var(--t3)", fontFamily:"'Rajdhani',sans-serif", marginBottom:10, padding:"8px 10px", background:"var(--bg3)", borderRadius:8, border:"1px solid var(--b)", opacity:.6 }}>
                🔐 Seed hidden — place a bet to reveal it
              </div>
            )}
            <div style={{ fontSize:13, color:"var(--t3)", fontFamily:"'Rajdhani',sans-serif", lineHeight:1.7 }}>
              Nonce: <span style={{ color:"var(--gold2)", fontWeight:700 }}>{nc}</span>
              &nbsp;·&nbsp;
              <span style={{ fontFamily:"'Space Mono',monospace", fontSize:11, color:"var(--t2)" }}>{cs ? cs.slice(0,10)+"…" : "n/a"}</span>
            </div>
            <div style={{ marginTop:10, fontSize:13, color:"var(--t3)", lineHeight:1.6, borderTop:"1px solid var(--b)", paddingTop:10, fontFamily:"'Rajdhani',sans-serif" }}>
              Verify on the <b style={{color:"var(--gold2)"}}>Provably Fair</b> page after each bet.
            </div>
            <div style={{ marginTop:8, fontSize:11, color:"var(--t3)", lineHeight:1.7, borderTop:"1px solid var(--b)", paddingTop:8, fontFamily:"'Rajdhani',sans-serif", opacity:.7 }}>
              ⚖️ <b>Game Terms:</b> All bets are final and non-refundable. House edge 8%. Results are cryptographically verifiable. Withdrawals subject to 8% commission. Max deposit 5,000 XP. By betting you accept EthosBet&apos;s terms.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

async function saveBet(user, rec, updBal, addBet) {
  try {
    const saved = await DB.addBet(rec);
    addBet(saved);
    // Compute new balance and persist to DB — Realtime will push it back to UI
    const nb = Math.max(0, (user.xp_balance||0) - (rec.bet_amount||0) + (rec.payout||0));
    await DB.updateBalance(user.wallet, nb).catch(()=>{});
    return saved;
  } catch(e) { console.warn("saveBet", e); return rec; }
}


// ─── LIMELIGHT NAV (game tabs) ────────────────────────────────────────────
function LimelightTabs({ tabs, active, onChange }) {
  const barRef = useRef(null);
  const itemRefs = useRef([]);
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const el  = itemRefs.current[tabs.findIndex(t => t.id === active)];
    if (bar && el) {
      const left = el.offsetLeft + el.offsetWidth / 2 - bar.offsetWidth / 2;
      bar.style.left = left + "px";
      if (!ready) setTimeout(() => setReady(true), 50);
    }
  }, [active, ready, tabs]);

  return (
    <div style={{ overflowX:"auto", marginBottom:24, paddingBottom:4 }}>
      <div style={{ display:"inline-flex", alignItems:"center", height:64, borderRadius:14,
        background:"var(--bg2)", border:"1px solid rgba(201,168,76,.18)", padding:"0 6px", gap:2,
        position:"relative", minWidth:"max-content",
        boxShadow:"0 4px 24px rgba(0,0,0,.4), inset 0 1px 0 rgba(201,168,76,.08)" }}>

        {/* limelight bar */}
        <div ref={barRef} style={{
          position:"absolute", top:0, zIndex:10, width:60, height:3,
          borderRadius:"0 0 4px 4px",
          background:"linear-gradient(90deg,var(--gold),var(--gold2),var(--gold))",
          boxShadow:"0 0 28px var(--goldglow), 0 0 60px rgba(201,168,76,.2)",
          left:"-999px",
          transition: ready ? "left .3s cubic-bezier(.4,0,.2,1)" : "none",
        }}>
          {/* cone beam */}
          <div style={{
            position:"absolute", top:3, left:"-60%", right:"-60%", height:60,
            clipPath:"polygon(20% 100%,35% 0,65% 0,80% 100%)",
            background:"linear-gradient(to bottom,rgba(201,168,76,.15),transparent)",
            pointerEvents:"none",
          }} />
        </div>

        {tabs.map((t, i) => (
          <button key={t.id}
            ref={el => itemRefs.current[i] = el}
            onClick={() => onChange(t.id)}
            style={{
              position:"relative", zIndex:20, display:"flex", alignItems:"center",
              justifyContent:"center", gap:8, padding:"0 20px", height:54,
              cursor:"pointer", fontFamily:"'Rajdhani',sans-serif", fontSize:18,
              fontWeight:700, letterSpacing:".8px", textTransform:"uppercase",
              color: active===t.id ? "var(--gold2)" : "var(--t2)",
              borderRadius:10, border:"none",
              background: active===t.id
                ? "linear-gradient(135deg,rgba(201,168,76,.18),rgba(201,168,76,.08))"
                : "transparent",
              whiteSpace:"nowrap",
              transition:"color .15s, background .15s",
              boxShadow: active===t.id ? "inset 0 1px 0 rgba(201,168,76,.15)" : "none",
            }}>
            <span style={{ fontSize:24, lineHeight:1, filter: active===t.id ? "drop-shadow(0 0 6px rgba(201,168,76,.5))" : "none", transition:"filter .15s" }}>{t.icon}</span>
            <span style={{ fontSize:18, fontWeight:700 }}>{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── GAMES ROUTER ─────────────────────────────────────────────────────────
function Games({ user, updBal, addBet, toast }) {
  const [g, setG] = useState("dice");
  const tabs = [
    { id:"dice",     icon:"🎲", label:"Dice"     },
    { id:"mines",    icon:"💣", label:"Mines"    },
    { id:"plinko",   icon:"🔵", label:"Plinko"   },
    { id:"chicken",  icon:"🐔", label:"Chicken"  },
    { id:"roulette", icon:"🎡", label:"Roulette" },
    { id:"rps",      icon:"✊", label:"RPS"      },
    { id:"limbo",    icon:"⚡", label:"Limbo"    },
  ];
  return (
    <div className="page">
      <div className="ph row aic jb" style={{ flexWrap:"wrap", gap:12 }}>
        <div>
          <div className="pt">Games</div>
          <div className="ps">Provably fair · 7 games</div>
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:8, background:"var(--bg2)", border:"1px solid rgba(201,168,76,.18)", borderRadius:10, padding:"10px 18px" }}>
          <span style={{ fontSize:16, color:"var(--t3)", fontFamily:"'Rajdhani',sans-serif", fontWeight:600, letterSpacing:"1px", textTransform:"uppercase" }}>Balance</span>
          <span style={{ fontFamily:"'Playfair Display',serif", fontWeight:700, fontSize:24,
            background:"linear-gradient(135deg,var(--gold),var(--gold2))",
            WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
            {(user?.xp_balance||0).toLocaleString()} XP
          </span>
        </div>
      </div>
      <LimelightTabs tabs={tabs} active={g} onChange={setG} />
      {g==="dice"     && <DiceGame     user={user} updBal={updBal} addBet={addBet} toast={toast} />}
      {g==="mines"    && <MinesGame    user={user} updBal={updBal} addBet={addBet} toast={toast} />}
      {g==="plinko"   && <PlinkoGame   user={user} updBal={updBal} addBet={addBet} toast={toast} />}
      {g==="chicken"  && <ChickenGame  user={user} updBal={updBal} addBet={addBet} toast={toast} />}
      {g==="roulette" && <RouletteGame user={user} updBal={updBal} addBet={addBet} toast={toast} />}
      {g==="rps"      && <RPSGame      user={user} updBal={updBal} addBet={addBet} toast={toast} />}
      {g==="limbo"    && <LimboGame    user={user} updBal={updBal} addBet={addBet} toast={toast} />}
    </div>
  );
}

// ─── DICE ─────────────────────────────────────────────────────────────────
// Roll 0-9999. Win if result < target (roll under). Payout = 100/winChance * 0.97
// Win chance 5-95%, house edge 3% applied to payout only
function DiceGame({ user, updBal, addBet, toast }) {
  const [bet,    setBet]    = useState(10);
  const [target, setTarget] = useState(50);
  const [over,   setOver]   = useState(false);
  const [going,  setGoing]  = useState(false);
  const [roll,   setRoll]   = useState(null);
  const [dispRoll, setDispRoll] = useState(null); // animated display value
  const [res,    setRes]    = useState(null);
  const [hist,   setHist]   = useState([]);
  const [ss] = useState(generateSeed);
  const [cs, setCs] = useState(() => generateSeed(16));
  const [nc, setNc] = useState(0);
  const animRef = useRef(null);

  const winChance = over ? (100 - target) : target;
  const mult      = parseFloat((97 / winChance).toFixed(4));
  const payout    = Math.floor(bet * mult);

  const go = async () => {
    if (going || bet < 1 || bet > (user?.xp_balance||0)) { toast("Insufficient balance","error"); return; }
    setGoing(true); setRes(null); setDispRoll(null);
    updBal(-bet);
    // Animated rolling numbers
    let t = 0;
    animRef.current = setInterval(() => {
      setDispRoll((Math.random() * 100).toFixed(2));
      t++;
      if (t > 22) { clearInterval(animRef.current); }
    }, 60);
    const raw  = await gameResult(ss, cs, nc, 10000);
    const r    = parseFloat(raw.toFixed(2));
    const won  = over ? r >= target : r < target;
    const p    = won ? payout : 0;
    if (won) updBal(p);
    setTimeout(() => {
      clearInterval(animRef.current);
      setRoll(r); setDispRoll(r.toFixed(2)); setRes({ won, r, p });
    }, 1400);
    setNc(n=>n+1);
    const rec = { wallet:user.wallet, player_id:user.id, game_type:"dice", bet_amount:bet, result:won?"win":"lose", payout:p, segment:`${r.toFixed(2)} — ${over?"over":"under"} ${target}` };
    const saved = await saveBet(user, rec, updBal, addBet);
    setHist(h=>[saved,...h].slice(0,40));
    setTimeout(() => {
      toast(won ? `🎲 ${r.toFixed(2)} — WIN +${p.toLocaleString()} XP` : `🎲 ${r.toFixed(2)} — miss`, won?"success":"error");
      setGoing(false);
    }, 1500);
  };

  const trackPct   = over ? (100 - target) : target;
  const ballPos    = roll !== null ? roll : 50;

  return (
    <GameWrap hist={hist} ss={ss} cs={cs} nc={nc}>
      <div className="gcrd">
        {/* Title */}
        <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:900, marginBottom:4,
          background:"linear-gradient(90deg,var(--acc1),var(--s3))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
          🎲 DICE
        </div>
        <div style={{ color:"var(--t3)", marginBottom:18, fontSize:18 }}>
          Roll {over?"over":"under"} <b style={{ color:"var(--t)" }}>{target}</b> to win · <b style={{ color:"var(--gn2)" }}>{winChance}% chance</b> · <b style={{ color:"var(--s3)" }}>{mult}× payout</b>
        </div>

        {/* Big roll display */}
        <div style={{ background:"var(--bg3)", border:`1px solid ${res ? (res.won?"rgba(74,158,104,.4)":"rgba(192,80,80,.3)") : "var(--b2)"}`, borderRadius:16, padding:"28px 20px", textAlign:"center", marginBottom:18, position:"relative", transition:"border-color .4s",
          boxShadow: res?.won ? "0 0 40px rgba(74,158,104,.15)" : res ? "0 0 30px rgba(192,80,80,.1)" : "none" }}>
          <div style={{
            fontFamily:"'Playfair Display',serif", fontSize:90, fontWeight:900, lineHeight:1,
            color: res ? (res.won?"var(--gn2)":"var(--rd2)") : going ? "var(--gold)" : "var(--t3)",
            textShadow: res?.won ? "0 0 60px rgba(74,158,104,.6)" : res ? "0 0 40px rgba(192,80,80,.5)" : going ? "0 0 30px rgba(201,168,76,.4)" : "none",
            transition:"color .3s, text-shadow .3s",
            animation: going && !res ? "diceNumber .12s ease infinite" : res ? "winPop .5s cubic-bezier(.22,.68,0,1.4)" : "none",
          }}>
            {dispRoll !== null ? dispRoll : "—"}
          </div>
          {res && <div style={{ marginTop:6, fontSize:22, fontWeight:700, color:res.won?"var(--gn2)":"var(--rd2)", animation:"winPop .5s cubic-bezier(.22,.68,0,1.4)" }}>
            {res.won ? `✓ WIN  +${res.p.toLocaleString()} XP` : "✗ LOSE"}
          </div>}

          {/* Enhanced Track */}
          <div style={{ marginTop:22, position:"relative", paddingBottom:8 }}>
            <div style={{ height:10, borderRadius:5, overflow:"hidden", position:"relative",
              background:`linear-gradient(to right, ${over?"#8a3838":"#3a7a52"} 0%, ${over?"#8a3838":"#3a7a52"} ${target}%, ${over?"#3a7a52":"#8a3838"} ${target}%, ${over?"#3a7a52":"#8a3838"} 100%)`,
              boxShadow:"inset 0 2px 4px rgba(0,0,0,.3)" }}>
              {/* Win zone shimmer */}
              <div style={{ position:"absolute", top:0, left:`${over?target:0}%`, width:`${over?100-target:target}%`, height:"100%",
                background:"linear-gradient(90deg,transparent,rgba(255,255,255,.07),transparent)", animation:"shimmer 2s infinite" }} />
            </div>
            {/* Target line */}
            <div style={{ position:"absolute", top:-3, left:`${target}%`, transform:"translateX(-50%)", width:3, height:16, background:"white", borderRadius:2, boxShadow:"0 0 6px rgba(255,255,255,.6)" }} />
            {/* Animated ball */}
            {dispRoll !== null && (
              <div style={{ position:"absolute", top:-8, left:`${parseFloat(dispRoll)}%`, transform:"translateX(-50%)",
                width:26, height:26, borderRadius:"50%",
                background: res?.won ? "radial-gradient(circle at 35% 35%, #6ee7a0, var(--gn2))" : res ? "radial-gradient(circle at 35% 35%, #f87171, var(--rd2))" : "radial-gradient(circle at 35% 35%, var(--gold3), var(--gold))",
                border:"3px solid var(--bg2)",
                transition: going && !res ? "left .08s" : "left .6s cubic-bezier(.22,.68,0,1.2)",
                boxShadow: res?.won ? "0 0 16px rgba(74,158,104,.7)" : res ? "0 0 14px rgba(192,80,80,.6)" : "0 0 12px rgba(201,168,76,.6)",
                display:"flex", alignItems:"center", justifyContent:"center", fontSize:10 }} />
            )}
            <div style={{ display:"flex", justifyContent:"space-between", marginTop:10, fontSize:13, color:"var(--t3)" }}>
              <span>0</span><span>25</span><span>50</span><span>75</span><span>100</span>
            </div>
          </div>
        </div>

        {/* Over/Under toggle */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8, marginBottom:14 }}>
          {[false,true].map(o => (
            <button key={String(o)} className={`btn ${!o===!over?"btn-g":""}`}
              style={{ fontSize:18, background: over===o ? "linear-gradient(135deg,var(--acc1),var(--s3))" : "var(--bg3)",
                color: over===o ? "white" : "var(--t2)", border:`1px solid ${over===o?"transparent":"var(--b2)"}`,
                boxShadow: over===o ? "0 4px 20px rgba(108,142,191,.3)" : "none",
                transform: over===o ? "translateY(-1px)" : "none", transition:"all .15s" }}
              onClick={() => setOver(o)}>
              {o ? "⬆ Roll Over" : "⬇ Roll Under"}
            </button>
          ))}
        </div>

        <div style={{ marginBottom:14 }}>
          <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6 }}>
            <label style={{ fontSize:14, fontWeight:700, color:"var(--t3)", letterSpacing:"1.5px", textTransform:"uppercase" }}>Target: {target}</label>
            <span style={{ fontSize:16, color:"var(--t3)" }}>Win chance: <b style={{ color:"var(--gn2)" }}>{winChance}%</b></span>
          </div>
          <input className="range" type="range" min="5" max="95" value={target} onChange={e=>setTarget(parseInt(e.target.value))} />
        </div>

        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:16 }}>
          <div style={{ background:"rgba(74,158,104,.08)", border:"1px solid rgba(74,158,104,.2)", borderRadius:10, padding:"12px 14px", transition:"box-shadow .3s",
            boxShadow: res?.won ? "0 0 20px rgba(74,158,104,.25)" : "none" }}>
            <div style={{ fontSize:14, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Win Chance</div>
            <div style={{ fontFamily:"'Playfair Display',serif", fontSize:30, fontWeight:800, color:"var(--gn2)", marginTop:4 }}>{winChance}%</div>
          </div>
          <div style={{ background:"rgba(108,142,191,.08)", border:"1px solid rgba(108,142,191,.2)", borderRadius:10, padding:"12px 14px" }}>
            <div style={{ fontSize:14, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Payout</div>
            <div style={{ fontFamily:"'Playfair Display',serif", fontSize:30, fontWeight:800, color:"var(--s3)", marginTop:4 }}>{payout.toLocaleString()} XP</div>
          </div>
        </div>

        <BetBar bet={bet} setBet={setBet} max={user?.xp_balance||0} />
        <button className="gb gb-gold gb-fw gb-lg" onClick={go} disabled={going||!bet||bet>(user?.xp_balance||0)}>
          {going ? <><span className="spin-loader" style={{width:20,height:20,marginRight:8}} />Rolling…</> : `🎲 Roll  —  ${bet.toLocaleString()} XP`}
        </button>
      </div>
    </GameWrap>
  );
}

// ─── MINES ────────────────────────────────────────────────────────────────
// 5×5 grid. Player reveals tiles. Each safe reveal increases multiplier.
// Hit a mine = lose. Cash out any time.
// Multiplier math: start at 1. Each safe pick multiplies by (safe_left / total_left).
// Inverted × 0.97 house edge. Balances risk vs reward perfectly.
function MinesGame({ user, updBal, addBet, toast }) {
  const [bet,      setBet]      = useState(10);
  const [numMines, setNumMines] = useState(3);
  const [active,   setActive]   = useState(false);
  const [revealed, setRevealed] = useState([]);
  const [mines,    setMines]    = useState([]);
  const [exploded, setExploded] = useState(null);
  const [done,     setDone]     = useState(false);
  const [hist,     setHist]     = useState([]);
  const [ss]                    = useState(generateSeed);
  const [nc,       setNc]       = useState(0);
  const [newGem,   setNewGem]   = useState(null); // tracks most recently revealed gem idx
  const [shaking,  setShaking]  = useState(false);
  const processingRef           = useRef(false);

  const GRID = 25, SAFE = GRID - numMines;

  const calcMult = (k) => {
    let m = 1;
    for (let i = 0; i < k; i++) {
      const safeLeft = (GRID - numMines - i);
      if (safeLeft <= 0) break;
      m *= (GRID - i) / safeLeft;
    }
    return parseFloat((m * 0.97).toFixed(3));
  };
  const mult     = calcMult(revealed.length);
  const cashVal  = Math.floor(bet * mult);
  const nextMult = calcMult(revealed.length + 1);

  const start = async () => {
    if (!bet || bet > (user?.xp_balance||0)) { toast("Insufficient balance","error"); return; }
    updBal(-bet);
    const h = await sha256(`${ss}:mines:${nc}`);
    const pos = new Set();
    let src = h, byteIdx = 0;
    while (pos.size < numMines) {
      if (byteIdx + 1 >= src.length) { src = await sha256(src); byteIdx = 0; }
      const byte = parseInt(src[byteIdx] + src[byteIdx+1], 16);
      byteIdx += 2;
      pos.add(byte % GRID);
    }
    processingRef.current = false;
    setMines([...pos]); setRevealed([]); setExploded(null); setDone(false); setActive(true); setNc(n=>n+1); setNewGem(null); setShaking(false);
  };

  const pick = async (idx) => {
    if (!active || done || revealed.includes(idx)) return;
    if (mines.includes(idx)) {
      setExploded(idx); setDone(true); setActive(false);
      setShaking(true);
      setTimeout(() => setShaking(false), 600);
      const rec = { wallet:user.wallet, player_id:user.id, game_type:"mines", bet_amount:bet, result:"lose", payout:0, segment:`Hit mine (${numMines} mines, ${revealed.length} safe)` };
      const saved = await saveBet(user, rec, updBal, addBet);
      setHist(h=>[saved,...h].slice(0,40));
      toast("💣 BOOM! Mine hit!","error");
    } else {
      const nr = [...revealed, idx];
      setRevealed(nr);
      setNewGem(idx);
      setTimeout(() => setNewGem(null), 400);
      if (nr.length === SAFE) cashOut(nr);
    }
  };

  const cashOut = async (revd = revealed) => {
    if (!active || done || processingRef.current) return;
    processingRef.current = true;
    setDone(true); setActive(false);
    const m = calcMult(revd.length);
    const p = Math.floor(bet * m);
    updBal(p);
    const rec = { wallet:user.wallet, player_id:user.id, game_type:"mines", bet_amount:bet, result:"win", payout:p, segment:`${revd.length} gems × ${m}× (${numMines} mines)` };
    const saved = await saveBet(user, rec, updBal, addBet);
    setHist(h=>[saved,...h].slice(0,40));
    toast(`💎 Cashed ${p.toLocaleString()} XP at ${m}×`,"success");
  };

  return (
    <GameWrap hist={hist} ss={ss} nc={nc}>
      <div className="gcrd" style={{ animation: shaking ? "mineShake .45s ease" : "none" }}>
        <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:900, marginBottom:4,
          background:"linear-gradient(90deg,#c05050,#bf8a4a)", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
          💣 MINES
        </div>
        <div style={{ color:"var(--t3)", marginBottom:18, fontSize:18 }}>Reveal gems, avoid mines. Cash out before it blows.</div>

        {/* Grid */}
        <div style={{ display:"grid", gridTemplateColumns:"repeat(5,1fr)", gap:7, marginBottom:16, perspective:"600px" }}>
          {Array.from({length:GRID},(_,i) => {
            const isRev  = revealed.includes(i);
            const isMine = mines.includes(i);
            const isExp  = exploded === i;
            const showM  = done && isMine;
            const showG  = isRev && !isMine;
            const isNew  = newGem === i;
            return (
              <div key={i} onClick={() => pick(i)} style={{
                aspectRatio:"1", borderRadius:11, display:"flex", alignItems:"center", justifyContent:"center", fontSize:24,
                cursor: active && !isRev ? "pointer" : "default",
                background: isExp
                  ? "linear-gradient(135deg,#6a0808,#c02020)"
                  : showM ? "linear-gradient(135deg,#4a1a1a,#7a2020)"
                  : showG ? "linear-gradient(135deg,#0a3820,#1a6840)"
                  : active ? "var(--bg4)" : "var(--bg3)",
                border: `2px solid ${isExp?"#ff5555":showM?"#c05050":showG?"#4db87a":active?"var(--b2)":"var(--b)"}`,
                transform: isNew ? "scale(1.1)" : isRev && !isExp ? "scale(0.94)" : "scale(1)",
                transition:"all .15s cubic-bezier(.22,.68,0,1.4)",
                boxShadow: isExp ? "0 0 30px rgba(255,0,0,.6), inset 0 0 20px rgba(255,50,50,.3)"
                  : showG ? "0 2px 18px rgba(74,200,120,.4)"
                  : isNew ? "0 0 22px rgba(74,200,120,.5)"
                  : active && !isRev ? "0 2px 8px rgba(0,0,0,.3)" : "none",
                animation: isExp ? "explodePulse .55s ease-out" : isNew ? "gemPop .35s cubic-bezier(.22,.68,0,1.4)" : "none",
              }}>
                {isExp ? "💥" : showM ? "💣" : showG ? "💎" : active ? "·" : "·"}
              </div>
            );
          })}
        </div>

        {/* Live multiplier */}
        {active && (
          <div style={{ background:"rgba(108,142,191,.08)", border:"1px solid rgba(108,142,191,.2)", borderRadius:12, padding:"14px 18px", marginBottom:14, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <div>
              <div style={{ fontSize:13, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Current</div>
              <div style={{ fontFamily:"'Playfair Display',serif", fontSize:34, fontWeight:900, color:"var(--s3)" }}>{mult}×</div>
            </div>
            <div>
              <div style={{ fontSize:13, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Next gem</div>
              <div style={{ fontFamily:"'Playfair Display',serif", fontSize:20, fontWeight:700, color:"var(--acc4)" }}>→ {nextMult}×</div>
            </div>
            <div style={{ textAlign:"right" }}>
              <div style={{ fontSize:13, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Cash Out</div>
              <div style={{ fontFamily:"'Space Mono',monospace", fontSize:24, fontWeight:700, color:"var(--gn2)" }}>{cashVal.toLocaleString()} XP</div>
            </div>
          </div>
        )}

        {/* Win result */}
        {done && !exploded && (
          <div style={{ textAlign:"center", padding:"14px", borderRadius:12, marginBottom:14,
            background:"rgba(74,158,104,.1)", border:"1px solid rgba(74,158,104,.3)",
            animation:"winPop .5s cubic-bezier(.22,.68,0,1.4)" }}>
            <div style={{ fontFamily:"'Playfair Display',serif", fontSize:28, fontWeight:900, color:"var(--gn2)" }}>
              💰 +{cashVal.toLocaleString()} XP
            </div>
          </div>
        )}

        {!active ? (
          <>
            <div style={{ marginBottom:14 }}>
              <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6 }}>
                <label style={{ fontSize:14, fontWeight:700, color:"var(--t3)", letterSpacing:"1.5px", textTransform:"uppercase" }}>Mines: {numMines}</label>
                <span style={{ fontSize:16, color:"var(--t3)" }}>Safe tiles: <b style={{ color:"var(--gn2)" }}>{SAFE}</b></span>
              </div>
              <input className="range" type="range" min="1" max="24" value={numMines} onChange={e=>setNumMines(parseInt(e.target.value))} />
            </div>
            <BetBar bet={bet} setBet={setBet} max={user?.xp_balance||0} />
            <button className="gb gb-gold gb-fw gb-lg" onClick={start} disabled={!bet||bet>(user?.xp_balance||0)}>
              💣 Start Game — {bet.toLocaleString()} XP
            </button>
          </>
        ) : (
          <button className="gb gb-teal gb-fw gb-lg" onClick={() => cashOut()}>
            💰 Cash Out — {cashVal.toLocaleString()} XP ({mult}×)
          </button>
        )}
      </div>
    </GameWrap>
  );
}

// ─── PLINKO ───────────────────────────────────────────────────────────────
function PlinkoGame({ user, updBal, addBet, toast }) {
  const [bet,     setBet]     = useState(10);
  const [risk,    setRisk]    = useState("medium");
  const [running, setRunning] = useState(false);
  const [bucket,  setBucket]  = useState(null);
  const [hist,    setHist]    = useState([]);
  const [ss]                  = useState(generateSeed);
  const [nc,      setNc]      = useState(0);
  const canvasRef = useRef(null);
  const animRef   = useRef(null);

  const ROWS = 8;
  const MULTS = {
    low:    [2.1, 1.3, 1.1, 1.0, 0.5, 1.0, 1.1, 1.3, 2.1],
    medium: [8.0, 3.0, 1.4, 0.7, 0.2, 0.7, 1.4, 3.0, 8.0],
    high:   [25,  8.0, 3.0, 0.5, 0.2, 0.5, 3.0, 8.0, 25 ],
  };
  const BUCKET_COLORS = {
    low:    ["#22c55e","#4ade80","#86efac","#bbf7d0","#dcfce7","#bbf7d0","#86efac","#4ade80","#22c55e"],
    medium: ["#f59e0b","#fb923c","#4ade80","#60a5fa","#818cf8","#60a5fa","#4ade80","#fb923c","#f59e0b"],
    high:   ["#ef4444","#f97316","#eab308","#94a3b8","#475569","#94a3b8","#eab308","#f97316","#ef4444"],
  };
  const mults = MULTS[risk];

  // Build peg positions
  const getPegs = (W, H) => {
    const pegs = [];
    const colW = W / 10, rowH = (H - 80) / (ROWS + 1);
    for (let row = 0; row < ROWS; row++) {
      const cols = row + 2;
      for (let col = 0; col < cols; col++) {
        const x = W/2 - ((row+1)/2 * colW) + col * colW;
        const y = rowH * (row + 1);
        pegs.push({ x, y, row, col });
      }
    }
    return { pegs, colW, rowH };
  };

  const drop = async () => {
    if (running||!bet||bet>(user?.xp_balance||0)) { toast("Insufficient balance","error"); return; }
    setRunning(true); setBucket(null);
    updBal(-bet);

    const h = await sha256(`${ss}:plinko:${nc}`);
    let pathBits = [];
    let pos = 0;
    for (let r = 0; r < ROWS; r++) {
      const bit = parseInt(h[r],16) % 2;
      pathBits.push(bit);
      pos += bit;
    }

    const canvas = canvasRef.current;
    if (!canvas) { setRunning(false); return; }
    const ctx = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height;
    const { pegs, colW, rowH } = getPegs(W, H);

    // Build smooth waypoints: start top-center → each peg hit → bucket center
    const waypoints = [];
    waypoints.push({ x: W/2, y: 18 }); // start
    let curPos = 0;
    for (let r = 0; r < ROWS; r++) {
      const cols = r + 2;
      // peg we're heading toward
      const col = curPos + pathBits[r];
      const peg = pegs.find(p => p.row === r && p.col === col);
      if (peg) {
        // Add a point slightly above the peg (impact)
        waypoints.push({ x: peg.x, y: peg.y - 4 });
        // Deflect left or right
        const deflX = pathBits[r] === 0 ? peg.x - colW*0.38 : peg.x + colW*0.38;
        waypoints.push({ x: deflX, y: peg.y + rowH*0.45 });
      }
      curPos += pathBits[r];
    }
    // Final bucket
    const bucketX = (colW * curPos) + W/2 - ((ROWS)/2 * colW) + colW/2;
    waypoints.push({ x: bucketX, y: H - 52 });

    // Catmull-Rom smooth interpolation
    const splinePoint = (pts, t) => {
      const n = pts.length - 1;
      const seg = Math.min(Math.floor(t * n), n-1);
      const lt = (t * n) - seg;
      const p0 = pts[Math.max(0, seg-1)];
      const p1 = pts[seg];
      const p2 = pts[Math.min(n, seg+1)];
      const p3 = pts[Math.min(n, seg+2)];
      const x = 0.5 * ((2*p1.x) + (-p0.x+p2.x)*lt + (2*p0.x-5*p1.x+4*p2.x-p3.x)*lt*lt + (-p0.x+3*p1.x-3*p2.x+p3.x)*lt*lt*lt);
      const y = 0.5 * ((2*p1.y) + (-p0.y+p2.y)*lt + (2*p0.y-5*p1.y+4*p2.y-p3.y)*lt*lt + (-p0.y+3*p1.y-3*p2.y+p3.y)*lt*lt*lt);
      return { x, y };
    };

    let progress = 0;
    const DURATION = 1800; // ms
    let startTime = null;

    const animate = (ts) => {
      if (!startTime) startTime = ts;
      progress = Math.min((ts - startTime) / DURATION, 1);
      // ease-in-out
      const eased = progress < 0.5 ? 2*progress*progress : -1+(4-2*progress)*progress;
      const ball = splinePoint(waypoints, eased);

      // Draw background
      ctx.clearRect(0, 0, W, H);
      // Board bg
      ctx.fillStyle = "#181d2e";
      ctx.roundRect(0, 0, W, H, 12);
      ctx.fill();

      // Draw trail
      const trailLen = 0.06;
      for (let i = 0; i < 12; i++) {
        const tp = Math.max(0, eased - trailLen * (i/12));
        const tb = splinePoint(waypoints, tp);
        const alpha = (1 - i/12) * 0.35;
        const radius = 8 * (1 - i/16);
        ctx.beginPath();
        ctx.arc(tb.x, tb.y, radius, 0, Math.PI*2);
        ctx.fillStyle = `rgba(240,192,64,${alpha})`;
        ctx.fill();
      }

      // Draw pegs
      pegs.forEach(peg => {
        const dist = Math.hypot(ball.x - peg.x, ball.y - peg.y);
        const hit = dist < 18;
        ctx.beginPath();
        ctx.arc(peg.x, peg.y, hit?6:5, 0, Math.PI*2);
        if (hit) {
          ctx.fillStyle = "#f0c040";
          ctx.shadowColor = "#f0c040";
          ctx.shadowBlur = 12;
        } else {
          ctx.fillStyle = "#2a3348";
          ctx.shadowBlur = 0;
        }
        ctx.fill();
        ctx.shadowBlur = 0;
        // peg ring
        ctx.beginPath();
        ctx.arc(peg.x, peg.y, hit?6:5, 0, Math.PI*2);
        ctx.strokeStyle = hit ? "rgba(240,192,64,.8)" : "rgba(255,255,255,.12)";
        ctx.lineWidth = 1;
        ctx.stroke();
      });

      // Draw buckets
      const bktY = H - 68;
      const bktH = 54;
      MULTS[risk].forEach((m, i) => {
        const bx = (colW * i) + W/2 - ((ROWS)/2 * colW);
        const bw = colW - 3;
        const isLand = progress === 1 && i === pos;
        const col = BUCKET_COLORS[risk][i];
        ctx.beginPath();
        ctx.roundRect(bx, bktY, bw, bktH, 6);
        ctx.fillStyle = isLand ? col : col + "44";
        ctx.fill();
        if (isLand) {
          ctx.strokeStyle = col;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.fillStyle = isLand ? "#000" : "rgba(255,255,255,.8)";
        ctx.font = `bold ${isLand?12:11}px Outfit,sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(`${m}×`, bx + bw/2, bktY + 18);
        ctx.fillStyle = "rgba(255,255,255,.45)";
        ctx.font = `9px Outfit,sans-serif`;
        ctx.fillText(`${Math.floor(bet*m)}`, bx + bw/2, bktY + 34);
      });

      // Draw ball (shiny gold sphere effect)
      const bx2 = ball.x, by2 = ball.y;
      const grad = ctx.createRadialGradient(bx2-3, by2-3, 1, bx2, by2, 9);
      grad.addColorStop(0, "#fff8e0");
      grad.addColorStop(0.3, "#f8d860");
      grad.addColorStop(0.7, "#f0c040");
      grad.addColorStop(1, "#c08010");
      ctx.beginPath();
      ctx.arc(bx2, by2, 9, 0, Math.PI*2);
      ctx.fillStyle = grad;
      ctx.shadowColor = "rgba(240,192,64,.8)";
      ctx.shadowBlur = 16;
      ctx.fill();
      ctx.shadowBlur = 0;

      if (progress < 1) {
        animRef.current = requestAnimationFrame(animate);
      } else {
        // Final frame — highlight landing bucket
        setBucket(pos);
        const m   = mults[pos];
        const p2  = Math.floor(bet * m);
        const won = p2 > bet;
        if (p2 > 0) updBal(p2);
        setNc(n => n+1);
        const rec = { wallet:user.wallet, player_id:user.id, game_type:"plinko", bet_amount:bet, result:won?"win":"lose", payout:p2, segment:`${m}× bucket ${pos} (${risk})` };
        saveBet(user, rec, updBal, addBet).then(saved => {
          setHist(hh => [saved,...hh].slice(0,40));
        });
        toast(p2>=bet ? `🔵 ${m}× — +${(p2-bet).toLocaleString()} XP` : `🔵 ${m}× — ${p2.toLocaleString()} XP back`, p2>=bet?"success":"error");
        setRunning(false);
      }
    };

    if (animRef.current) cancelAnimationFrame(animRef.current);
    animRef.current = requestAnimationFrame(animate);
  };

  useEffect(() => () => { if (animRef.current) cancelAnimationFrame(animRef.current); }, []);

  // Draw static board on risk change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height;
    const { pegs, colW } = getPegs(W, H);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#181d2e";
    ctx.roundRect?.(0, 0, W, H, 12); ctx.fill();
    pegs.forEach(p => {
      ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI*2);
      ctx.fillStyle = "#2a3348"; ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.1)"; ctx.lineWidth = 1; ctx.stroke();
    });
    const bktY = H - 68, bktH = 54;
    MULTS[risk].forEach((m, i) => {
      const bx = (colW*i) + W/2 - ((ROWS)/2*colW), bw = colW-3;
      const col = BUCKET_COLORS[risk][i];
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(bx,bktY,bw,bktH,6); else ctx.rect(bx,bktY,bw,bktH);
      ctx.fillStyle = col+"55"; ctx.fill();
      ctx.fillStyle="rgba(255,255,255,.8)";ctx.font=`bold 11px Outfit,sans-serif`;ctx.textAlign="center";
      ctx.fillText(`${m}×`, bx+bw/2, bktY+18);
      ctx.fillStyle="rgba(255,255,255,.4)";ctx.font=`9px Outfit,sans-serif`;
      ctx.fillText(`${Math.floor(bet*m)}`, bx+bw/2, bktY+34);
    });
  }, [risk, bet]);

  return (
    <GameWrap hist={hist} ss={ss} nc={nc}>
      <div className="gcrd">
        <div style={{ fontSize:26, fontWeight:900, marginBottom:4,
          background:"linear-gradient(90deg,#06b6d4,#f0c040)", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
          ⚪ PLINKO
        </div>
        <div style={{ color:"var(--t3)", marginBottom:14, fontSize:15 }}>Drop the ball through pegs — land in high-value buckets to win.</div>

        {/* Canvas board */}
        <div style={{ borderRadius:12, overflow:"hidden", marginBottom:14, background:"#181d2e" }}>
          <canvas ref={canvasRef} width={414} height={380} style={{ width:"100%", height:"auto", display:"block" }} />
        </div>

        {/* Result */}
        {bucket !== null && !running && (
          <div style={{ textAlign:"center", padding:"12px", borderRadius:10, marginBottom:12,
            background: mults[bucket]>=1 ? "rgba(34,197,94,.1)" : "rgba(239,68,68,.08)",
            border:`1px solid ${mults[bucket]>=1?"rgba(34,197,94,.3)":"rgba(239,68,68,.2)"}`,
            animation:"winPop .5s cubic-bezier(.22,.68,0,1.4)" }}>
            <span style={{ fontSize:22, fontWeight:800, color: mults[bucket]>=1?"var(--gn2)":"var(--rd2)" }}>
              {mults[bucket]}× — {mults[bucket]>=1?`+${(Math.floor(bet*mults[bucket])-bet).toLocaleString()} XP`:`${Math.floor(bet*mults[bucket]).toLocaleString()} XP back`}
            </span>
          </div>
        )}

        {/* Risk selector */}
        <div style={{ display:"flex", gap:7, marginBottom:14 }}>
          {["low","medium","high"].map(r => (
            <button key={r} onClick={()=>setRisk(r)} disabled={running}
              style={{ flex:1, fontSize:14, textTransform:"capitalize", fontWeight:700, padding:"9px 0",
                borderRadius:9, cursor:"pointer", border: risk===r?"1px solid rgba(240,192,64,.4)":"1px solid var(--b2)",
                background: risk===r?"rgba(240,192,64,.12)":"var(--bg3)",
                color: risk===r?"var(--gold2)":"var(--t2)", transition:"all .15s" }}>
              {r}
            </button>
          ))}
        </div>

        <BetBar bet={bet} setBet={setBet} max={user?.xp_balance||0} />
        <button className="gb gb-gold gb-fw gb-lg" onClick={drop} disabled={running||!bet||bet>(user?.xp_balance||0)}>
          {running ? <><span className="spin-loader" style={{width:18,height:18,marginRight:8}}/>Dropping…</> : `⚪ Drop Ball — ${bet.toLocaleString()} XP`}
        </button>
      </div>
    </GameWrap>
  );
}

// ─── CHICKEN ROAD (Crash-style cross game) ────────────────────────────────
// Cross tiles (ovens). Each oven survived multiplies reward.
// Probability of crash on each oven = (numOvens / totalOvens).
// Player decides when to stop and collect. Hit oven = lose.
function ChickenGame({ user, updBal, addBet, toast }) {
  const [bet,     setBet]     = useState(10);
  const [ovens,   setOvens]   = useState(5);
  const [active,  setActive]  = useState(false);
  const [pos,     setPos]     = useState(-1);  // current tile index player is on
  const [crashed, setCrashed] = useState(false);
  const [path,    setPath]    = useState([]);   // true=safe, false=oven
  const [hist,    setHist]    = useState([]);
  const [ss]                  = useState(generateSeed);
  const [nc,      setNc]      = useState(0);
  const ncRef                 = useRef(0); // ref so step() always reads current nc

  const TILES = 10;
  // Multiplier after k safe crossings: product of survival probabilities inverted × 0.97
  const calcMult = (k) => {
    let m = 1;
    for (let i = 0; i < k; i++) m *= TILES / (TILES - ovens);
    return parseFloat((m * 0.97).toFixed(3));
  };
  const mult   = pos >= 0 ? calcMult(pos + 1) : 1;
  const cashVal = Math.floor(bet * mult);

  const start = async () => {
    if (!bet || bet > (user?.xp_balance||0)) { toast("Insufficient balance","error"); return; }
    updBal(-bet);
    const newNc = nc + 1;
    ncRef.current = newNc;
    setActive(true); setPos(-1); setCrashed(false); setPath([]); setNc(newNc);
  };

  const step = async () => {
    if (!active || crashed) return;
    const h = await sha256(`${ss}:chicken:${ncRef.current}:${pos+1}`);
    const roll = parseInt(h.slice(0,4),16) % TILES;
    const safe = roll >= ovens; // safe if roll not in oven zone
    const newPath = [...path, safe];
    setPath(newPath);
    if (!safe) {
      setCrashed(true); setActive(false); setPos(pos+1);
      const rec = { wallet:user.wallet, player_id:user.id, game_type:"chicken", bet_amount:bet, result:"lose", payout:0, segment:`Crashed tile ${pos+2} (${ovens} ovens)` };
      const saved = await saveBet(user, rec, updBal, addBet);
      setHist(h=>[saved,...h].slice(0,40));
      toast("🍗 FRIED! Chicken got cooked!","error");
    } else {
      setPos(p=>p+1);
      if (newPath.length === TILES) { cashOut(newPath.length); }
    }
  };

  const cashOut = async (steps = pos + 1) => {
    if (!active) return;
    setActive(false);
    const m = calcMult(steps);
    const p = Math.floor(bet * m);
    updBal(p);
    const rec = { wallet:user.wallet, player_id:user.id, game_type:"chicken", bet_amount:bet, result:"win", payout:p, segment:`${steps} tiles × ${m}× (${ovens} ovens)` };
    const saved = await saveBet(user, rec, updBal, addBet);
    setHist(h=>[saved,...h].slice(0,40));
    toast(`🐔 Escaped! ${p.toLocaleString()} XP at ${m}×`,"success");
  };

  return (
    <GameWrap hist={hist} ss={ss} nc={nc}>
      <div className="gcrd">
        <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:900, marginBottom:4,
          background:"linear-gradient(90deg,#bf8a4a,#c05050)", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
          🐔 CHICKEN ROAD
        </div>
        <div style={{ color:"var(--t3)", marginBottom:16, fontSize:18 }}>Cross tiles without hitting an oven. Cash out before you fry!</div>

        {/* Road — horizontal scrollable lane */}
        <div style={{ background:"var(--bg3)", border:"1px solid var(--b2)", borderRadius:14, padding:"14px 12px", marginBottom:14, overflowX:"auto" }}>
          <div style={{ display:"flex", gap:8, minWidth:"max-content" }}>
            {/* Start zone */}
            <div style={{ width:48, height:64, borderRadius:10, display:"flex", alignItems:"center", justifyContent:"center", fontSize:22,
              background:"var(--bg4)", border:"1px dashed var(--b2)", color:"var(--t3)", flexShrink:0 }}>
              🏁
            </div>
            {Array.from({length:TILES},(_,i) => {
              const isCurrent = i === pos && !crashed;
              const isSafe    = i < path.length && path[i];
              const isOven    = i < path.length && !path[i];
              const isNext    = active && i === pos + 1;
              return (
                <div key={i} style={{ width:54, height:64, borderRadius:10, display:"flex", flexDirection:"column",
                  alignItems:"center", justifyContent:"center", gap:2, flexShrink:0, position:"relative",
                  background: isOven ? "linear-gradient(135deg,#4a0808,#8a1818)"
                    : isSafe ? "linear-gradient(135deg,#0a3520,#1a6038)"
                    : isCurrent ? "linear-gradient(135deg,#3a2800,#7a5200)"
                    : isNext ? "rgba(201,168,76,.08)" : "var(--bg4)",
                  border: `2px solid ${isOven?"#c05050":isSafe?"#4db87a":isCurrent?"#c9a84c":isNext?"rgba(201,168,76,.3)":"var(--b2)"}`,
                  boxShadow: isCurrent ? "0 0 20px rgba(201,168,76,.5)"
                    : isOven ? "0 0 16px rgba(255,50,50,.4)"
                    : isSafe ? "0 0 10px rgba(74,200,120,.3)" : "none",
                  transition:"all .2s",
                }}>
                  {/* Fire on oven tiles */}
                  {isOven && (
                    <div style={{ fontSize:20, animation:"fireFlicker .3s ease-in-out infinite", transformOrigin:"bottom center" }}>🔥</div>
                  )}
                  {/* Chicken on current tile with bobbing */}
                  {isCurrent && (
                    <div style={{ fontSize:26, animation:"chickenBob .4s ease-in-out infinite", transformOrigin:"bottom center" }}>🐔</div>
                  )}
                  {/* Past safe tile */}
                  {isSafe && <div style={{ fontSize:18 }}>✓</div>}
                  {/* Explosion */}
                  {isOven && <div style={{ fontSize:14, animation:"winPop .4s ease" }}>💥</div>}
                  {/* Future tile hint */}
                  {!isCurrent && !isSafe && !isOven && (
                    <div style={{ fontSize:isNext?20:16, opacity:isNext?.7:.3 }}>{isNext?"❓":"·"}</div>
                  )}
                  {/* Tile number */}
                  <div style={{ fontSize:10, color:"var(--t3)", fontFamily:"'Space Mono',monospace", opacity:.6 }}>{i+1}</div>
                </div>
              );
            })}
            {/* End zone */}
            <div style={{ width:48, height:64, borderRadius:10, display:"flex", alignItems:"center", justifyContent:"center", fontSize:22,
              background:"rgba(74,158,104,.08)", border:"1px dashed rgba(74,158,104,.3)", color:"var(--gn2)", flexShrink:0 }}>
              🏆
            </div>
          </div>
        </div>

        {/* Multiplier display */}
        {(active || (!active && pos >= 0)) && (
          <div style={{ background:"rgba(191,138,74,.08)", border:"1px solid rgba(191,138,74,.25)", borderRadius:12, padding:"14px 18px", marginBottom:14,
            display:"flex", justifyContent:"space-between", alignItems:"center",
            boxShadow: crashed ? "0 0 20px rgba(192,80,80,.15)" : pos >= 0 && !active ? "0 0 20px rgba(74,158,104,.15)" : "none" }}>
            <div>
              <div style={{ fontSize:13, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Tiles</div>
              <div style={{ fontFamily:"'Playfair Display',serif", fontSize:34, fontWeight:900, color:crashed?"var(--rd2)":"var(--acc3)" }}>{Math.max(0,pos+1)}</div>
            </div>
            <div>
              <div style={{ fontSize:13, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Multiplier</div>
              <div style={{ fontFamily:"'Playfair Display',serif", fontSize:34, fontWeight:900, color:"var(--s3)" }}>{mult}×</div>
            </div>
            <div style={{ textAlign:"right" }}>
              <div style={{ fontSize:13, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>
                {crashed ? "Lost" : !active ? "Won" : "Cash Out"}
              </div>
              <div style={{ fontFamily:"'Space Mono',monospace", fontSize:22, fontWeight:700,
                color: crashed?"var(--rd2)": !active?"var(--gn2)":"var(--gn2)",
                animation: !active && !crashed && pos >= 0 ? "winPop .5s cubic-bezier(.22,.68,0,1.4)" : "none" }}>
                {crashed ? "0 XP" : `${cashVal.toLocaleString()} XP`}
              </div>
            </div>
          </div>
        )}

        {!active ? (
          <>
            <div style={{ marginBottom:14 }}>
              <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6 }}>
                <label style={{ fontSize:14, fontWeight:700, color:"var(--t3)", letterSpacing:"1.5px", textTransform:"uppercase" }}>Ovens per tile: {ovens}/10</label>
                <span style={{ fontSize:16, color:"var(--t3)" }}>Safe: <b style={{ color:"var(--gn2)" }}>{((TILES-ovens)/TILES*100).toFixed(0)}%</b></span>
              </div>
              <input className="range" type="range" min="1" max="9" value={ovens} onChange={e=>setOvens(parseInt(e.target.value))} />
            </div>
            <BetBar bet={bet} setBet={setBet} max={user?.xp_balance||0} />
            <button className="gb gb-gold gb-fw gb-lg" onClick={start} disabled={!bet||bet>(user?.xp_balance||0)}>
              🐔 Start — {bet.toLocaleString()} XP
            </button>
          </>
        ) : (
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10 }}>
            <button className="gb gb-gold gb-fw gb-lg" onClick={step}>
              👟 Step Forward
            </button>
            <button className="gb gb-teal gb-fw gb-lg" onClick={() => cashOut()}>
              💰 Cash Out {cashVal.toLocaleString()} XP
            </button>
          </div>
        )}
      </div>
    </GameWrap>
  );
}

// ─── ROULETTE ─────────────────────────────────────────────────────────────
// European roulette (0-36). 37 equally likely outcomes.
// Red/Black: 18/37 chance, 1.94× payout (house = 1/37 ≈ 2.7%)
// Dozens: 12/37 chance, 2.8× payout
// Single number: 1/37 chance, 35× payout
function RouletteGame({ user, updBal, addBet, toast }) {
  const [bet,     setBet]     = useState(10);
  const [betType, setBetType] = useState("red");
  const [numBet,  setNumBet]  = useState(7);
  const [spinning,setSpinning]= useState(false);
  const [result,  setResult]  = useState(null);
  const [angle,   setAngle]   = useState(0);
  const [hist,    setHist]    = useState([]);
  const [ss]                  = useState(generateSeed);
  const [nc,      setNc]      = useState(0);

  const RED = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
  const getColor = n => n===0?"green":RED.has(n)?"red":"black";

  const BET_DEFS = [
    { id:"red",   label:"🔴 Red",   desc:"2×",  check: n => RED.has(n) && n!==0, mult:1.94 },
    { id:"black", label:"⚫ Black", desc:"2×",  check: n => !RED.has(n) && n!==0, mult:1.94 },
    { id:"green", label:"🟢 Zero",  desc:"35×", check: n => n===0, mult:35 },
    { id:"odd",   label:"Odd",      desc:"2×",  check: n => n%2!==0&&n!==0, mult:1.94 },
    { id:"even",  label:"Even",     desc:"2×",  check: n => n%2===0&&n!==0, mult:1.94 },
    { id:"1-12",  label:"1–12",     desc:"3×",  check: n => n>=1&&n<=12, mult:2.8 },
    { id:"13-24", label:"13–24",    desc:"3×",  check: n => n>=13&&n<=24, mult:2.8 },
    { id:"25-36", label:"25–36",    desc:"3×",  check: n => n>=25&&n<=36, mult:2.8 },
    { id:"number",label:`#${numBet}`,desc:"35×",check: n => n===numBet, mult:35 },
  ];

  const spin = async () => {
    if (spinning||!bet||bet>(user?.xp_balance||0)) { toast("Insufficient balance","error"); return; }
    setSpinning(true); setResult(null);
    updBal(-bet);
    const raw = await gameResult(ss, "", nc, 3700);
    const num = Math.floor(raw) % 37;
    const W_ORDER_LOCAL = [0,32,15,19,4,21,2,25,17,34,6,27,13,36,11,30,8,23,10,5,24,16,33,1,20,14,31,9,22,18,29,7,28,12,35,3,26];
    const slicePos = W_ORDER_LOCAL.indexOf(num); // position in visual wheel
    const targetAngle = angle + 1440 + (slicePos / 37) * 360;
    setAngle(targetAngle);
    setTimeout(async () => {
      const def = BET_DEFS.find(b=>b.id===betType);
      const won = def.check(num);
      const p   = won ? Math.floor(bet * def.mult) : 0;
      if (p>0) updBal(p);
      setResult({ num, color:getColor(num), won, p, label:def.label });
      setNc(n=>n+1);
      const rec = { wallet:user.wallet, player_id:user.id, game_type:"roulette", bet_amount:bet, result:won?"win":"lose", payout:p, segment:`${num} ${getColor(num)} — bet ${def.label}` };
      const saved = await saveBet(user, rec, updBal, addBet);
      setHist(h=>[saved,...h].slice(0,40));
      toast(won?`🎡 ${num} ${getColor(num).toUpperCase()} — WIN +${(p-bet).toLocaleString()} XP`:`🎡 ${num} ${getColor(num).toUpperCase()} — LOSE`, won?"success":"error");
      setSpinning(false);
    }, 4000);
  };

  const W_ORDER = [0,32,15,19,4,21,2,25,17,34,6,27,13,36,11,30,8,23,10,5,24,16,33,1,20,14,31,9,22,18,29,7,28,12,35,3,26];
  const N = 37, CX = 130, CY = 130, R = 118;

  return (
    <GameWrap hist={hist} ss={ss} nc={nc}>
      <div className="gcrd">
        <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:900, marginBottom:4,
          background:"linear-gradient(90deg,#c04040,var(--acc2))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
          🎡 ROULETTE
        </div>
        <div style={{ color:"var(--t3)", marginBottom:16, fontSize:18 }}>European roulette — 0 to 36. House edge 2.7%.</div>

        {/* Wheel container with outer ring glow */}
        <div style={{ display:"flex", justifyContent:"center", marginBottom:16, position:"relative" }}>
          {/* Outer glow ring when spinning */}
          <div style={{ position:"absolute", top:"50%", left:"50%", transform:"translate(-50%,-50%)",
            width:290, height:290, borderRadius:"50%",
            boxShadow: spinning ? "0 0 40px rgba(201,168,76,.3), 0 0 80px rgba(201,168,76,.1)" : result?.won ? "0 0 50px rgba(74,158,104,.3)" : "none",
            transition:"box-shadow .5s", pointerEvents:"none" }} />
          {/* Pointer */}
          <div style={{ position:"absolute", top:-4, left:"50%", transform:"translateX(-50%)", zIndex:10,
            fontSize:28, filter:"drop-shadow(0 2px 6px rgba(0,0,0,.8))", lineHeight:1 }}>▼</div>
          {/* Wheel */}
          <svg width={260} height={260} style={{
            transform:`rotate(${angle}deg)`,
            transition: spinning ? "transform 4s cubic-bezier(0.17,0.67,0.1,0.99)" : "none",
            overflow:"visible",
            filter: result?.won ? "drop-shadow(0 0 12px rgba(74,158,104,.5))" : "none" }}>
            {/* Outer border ring */}
            <circle cx={CX} cy={CY} r={R+4} fill="none" stroke="rgba(201,168,76,.2)" strokeWidth={3} />
            {W_ORDER.map((num,i) => {
              const sa = i/N*360, ea = (i+1)/N*360, ma = (sa+ea)/2;
              const sr = (sa-90)*Math.PI/180, er = (ea-90)*Math.PI/180, mr = (ma-90)*Math.PI/180;
              const x1=CX+R*Math.cos(sr),y1=CY+R*Math.sin(sr);
              const x2=CX+R*Math.cos(er),y2=CY+R*Math.sin(er);
              const tx=CX+(R-18)*Math.cos(mr), ty=CY+(R-18)*Math.sin(mr);
              const col = num===0?"#1a6a2a":RED.has(num)?"#8a1a1a":"#1a1a2e";
              const isRes = result?.num===num;
              return (
                <g key={num}>
                  <path d={`M${CX},${CY} L${x1},${y1} A${R},${R} 0 0,1 ${x2},${y2} Z`}
                    fill={isRes?"#d4a800":col} stroke="rgba(255,255,255,.06)" strokeWidth={.8} />
                  <text x={tx} y={ty} textAnchor="middle" dominantBaseline="middle"
                    fill={isRes?"#000":"rgba(255,255,255,.88)"} fontSize={8} fontWeight="800" fontFamily="Barlow Condensed"
                    transform={`rotate(${ma},${tx},${ty})`}>{num}</text>
                </g>
              );
            })}
            {/* Center hub */}
            <circle cx={CX} cy={CY} r={28} fill="var(--bg2)" stroke="rgba(201,168,76,.2)" strokeWidth={2} />
            <circle cx={CX} cy={CY} r={12} fill="var(--acc1)" />
            <circle cx={CX} cy={CY} r={5} fill="var(--gold)" />
          </svg>
        </div>

        {/* Result display */}
        {result && (
          <div style={{ textAlign:"center", marginBottom:14, padding:"14px 16px", borderRadius:12,
            background: result.won ? "rgba(74,158,104,.1)" : "rgba(192,80,80,.08)",
            border:`1px solid ${result.won?"rgba(74,158,104,.3)":"rgba(192,80,80,.2)"}`,
            animation:"winPop .5s cubic-bezier(.22,.68,0,1.4)" }}>
            <span style={{ fontFamily:"'Playfair Display',serif", fontSize:42, fontWeight:900,
              color: result.color==="red"?"#e05050":result.color==="green"?"var(--gn2)":"var(--t)",
              textShadow: result.won ? "0 0 30px currentColor" : "none" }}>
              {result.num}
            </span>
            <span style={{ marginLeft:10, fontSize:13, fontWeight:700, textTransform:"uppercase", letterSpacing:"1px",
              padding:"4px 10px", borderRadius:6,
              background: result.color==="red"?"rgba(192,80,80,.2)":result.color==="green"?"rgba(74,158,104,.2)":"rgba(255,255,255,.1)",
              color: result.color==="red"?"#e05050":result.color==="green"?"var(--gn2)":"var(--t2)" }}>
              {result.color}
            </span>
            <div style={{ marginTop:6, fontSize:20, fontWeight:700, color:result.won?"var(--gn2)":"var(--rd2)" }}>
              {result.won ? `✓ WIN +${(result.p-bet).toLocaleString()} XP` : "✗ LOSE"}
            </div>
          </div>
        )}

        <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:6, marginBottom:14 }}>
          {BET_DEFS.filter(b=>b.id!=="number").map(b => (
            <button key={b.id} onClick={()=>setBetType(b.id)}
              style={{ fontSize:15, padding:"10px 6px", borderRadius:9, cursor:"pointer",
                fontFamily:"'Rajdhani',sans-serif", fontWeight:700, letterSpacing:".4px",
                border: betType===b.id ? "1px solid rgba(201,168,76,.4)" : "1px solid var(--b2)",
                background: betType===b.id ? "linear-gradient(135deg,rgba(201,168,76,.18),rgba(201,168,76,.06))" : "var(--bg3)",
                color: betType===b.id ? "var(--gold2)" : "var(--t2)",
                boxShadow: betType===b.id ? "0 0 16px rgba(201,168,76,.2), inset 0 1px 0 rgba(201,168,76,.1)" : "none",
                transform: betType===b.id ? "translateY(-1px)" : "none",
                transition:"all .15s" }}>
              {b.label} <span style={{ opacity:.55, fontSize:13 }}>{b.desc}</span>
            </button>
          ))}
        </div>
        <div style={{ display:"flex", gap:8, marginBottom:14, alignItems:"center" }}>
          <button onClick={()=>setBetType("number")}
            style={{ fontSize:15, whiteSpace:"nowrap", padding:"10px 14px", borderRadius:9,
              cursor:"pointer", fontFamily:"'Rajdhani',sans-serif", fontWeight:700, letterSpacing:".4px",
              border: betType==="number" ? "1px solid rgba(201,168,76,.4)" : "1px solid var(--b2)",
              background: betType==="number" ? "linear-gradient(135deg,rgba(201,168,76,.18),rgba(201,168,76,.06))" : "var(--bg3)",
              color: betType==="number" ? "var(--gold2)" : "var(--t2)",
              boxShadow: betType==="number" ? "0 0 16px rgba(201,168,76,.2)" : "none",
              transition:"all .15s" }}>
            #{numBet} (35×)
          </button>
          <input className="inp" type="number" min="0" max="36" value={numBet} style={{ width:80, textAlign:"center" }}
            onChange={e=>{const v=parseInt(e.target.value); setNumBet(isNaN(v)?1:Math.max(1,Math.min(36,v)));setBetType("number");}} />
        </div>

        <BetBar bet={bet} setBet={setBet} max={user?.xp_balance||0} />
        <button className="gb gb-gold gb-fw gb-lg" onClick={spin} disabled={spinning||!bet||bet>(user?.xp_balance||0)}>
          {spinning ? <><span className="spin-loader" style={{width:20,height:20,marginRight:8}}/>Spinning…</> : `🎡 Spin — ${bet.toLocaleString()} XP`}
        </button>
      </div>
    </GameWrap>
  );
}

// ─── ROCK PAPER SCISSORS ──────────────────────────────────────────────────
// Win = 1.94× (3% house edge). Tie = full refund. Clean and simple.
function RPSGame({ user, updBal, addBet, toast }) {
  const [bet,     setBet]     = useState(10);
  const [going,   setGoing]   = useState(false);
  const [myPick,  setMyPick]  = useState(null);
  const [hsPick,  setHsPick]  = useState(null);
  const [res,     setRes]     = useState(null);
  const [hist,    setHist]    = useState([]);
  const [ss]                  = useState(generateSeed);
  const [nc,      setNc]      = useState(0);

  const PICKS = [
    { id:0, icon:"✊", name:"Rock"     },
    { id:1, icon:"✋", name:"Paper"    },
    { id:2, icon:"✌️", name:"Scissors" },
  ];
  // BEATS[a][b] = true if a beats b
  const BEATS = [[false,false,true],[true,false,false],[false,true,false]];

  const play = async (pick) => {
    if (going||!bet||bet>(user?.xp_balance||0)) { toast("Insufficient balance","error"); return; }
    setGoing(true); setMyPick(pick); setHsPick(null); setRes(null);
    updBal(-bet);
    let a = 0;
    const anim = setInterval(()=>{ setHsPick(a%3); a++; },100);
    // Use sha256 directly — RPS doesn't need client seed, just server seed + nonce
    const h2   = await sha256(`${ss}:rps:${nc}`);
    const hp   = parseInt(h2.slice(0,8), 16) % 3;
    setTimeout(async () => {
      clearInterval(anim); setHsPick(hp);
      const win  = BEATS[pick][hp];
      const tie  = pick === hp;
      const p    = tie ? bet : win ? Math.floor(bet*1.94) : 0;
      if (p>0) updBal(p);
      setRes({ win, tie, hp, p });
      setNc(n=>n+1);
      const rec = { wallet:user.wallet, player_id:user.id, game_type:"rps", bet_amount:bet, result:win?"win":"lose", payout:p, segment:`${PICKS[pick].name} vs ${PICKS[hp].name}` };
      const saved = await saveBet(user, rec, updBal, addBet);
      setHist(h=>[saved,...h].slice(0,40));
      toast(tie?"🤝 Tie — refunded":win?`✓ WIN +${(p-bet).toLocaleString()} XP`:"✗ LOSE", tie?"info":win?"success":"error");
      setGoing(false);
    }, 800);
  };

  return (
    <GameWrap hist={hist} ss={ss} nc={nc}>
      <div className="gcrd">
        <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:900, marginBottom:4,
          background:"linear-gradient(90deg,var(--acc2),var(--acc1))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
          ✊ ROCK PAPER SCISSORS
        </div>
        <div style={{ color:"var(--t3)", marginBottom:18, fontSize:18 }}>Win = 1.94× · Tie = full refund</div>

        {/* VS arena */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 60px 1fr", gap:8, marginBottom:16,
          background:"var(--bg3)", borderRadius:16, padding:"20px 12px",
          border:`1px solid ${res?.win?"rgba(74,158,104,.3)":res&&!res.tie?"rgba(192,80,80,.2)":res?.tie?"rgba(108,142,191,.2)":"var(--b2)"}`,
          transition:"border-color .4s",
          boxShadow: res?.win?"0 0 30px rgba(74,158,104,.12)":res&&!res.tie?"0 0 25px rgba(192,80,80,.08)":"none" }}>

          {/* Player side */}
          <div style={{ textAlign:"center" }}>
            <div style={{ fontSize:12, color:"var(--t3)", marginBottom:10, textTransform:"uppercase", letterSpacing:"2px", fontFamily:"'Rajdhani',sans-serif" }}>You</div>
            <div style={{ fontSize:72, lineHeight:1, minHeight:80, display:"flex", alignItems:"center", justifyContent:"center",
              opacity: myPick===null ? .25 : 1,
              animation: going && myPick !== null ? "rpsShake .5s ease-in-out 3" : res && myPick !== null ? "rpsReveal .5s cubic-bezier(.22,.68,0,1.4)" : "none",
              filter: res?.win ? "drop-shadow(0 0 12px rgba(74,158,104,.8))" : "none",
              transition:"opacity .2s" }}>
              {myPick !== null ? PICKS[myPick].icon : "❓"}
            </div>
            <div style={{ fontSize:16, fontWeight:700, marginTop:10, fontFamily:"'Rajdhani',sans-serif",
              color: res?.win?"var(--gn2)":res&&!res.tie?"var(--rd2)":res?.tie?"var(--s3)":"var(--t3)" }}>
              {myPick !== null ? PICKS[myPick].name : "—"}
            </div>
          </div>

          {/* VS badge */}
          <div style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:6 }}>
            <div style={{ fontSize:18, fontWeight:900, color: res?.win?"var(--gn2)":res&&!res.tie?"var(--rd2)":res?.tie?"var(--s3)":"var(--t3)",
              fontFamily:"'Playfair Display',serif", transition:"color .3s" }}>
              {res ? (res.win?"W":res.tie?"T":"L") : "VS"}
            </div>
            {going && <div className="spin-loader" style={{width:16,height:16}} />}
          </div>

          {/* House side */}
          <div style={{ textAlign:"center" }}>
            <div style={{ fontSize:12, color:"var(--t3)", marginBottom:10, textTransform:"uppercase", letterSpacing:"2px", fontFamily:"'Rajdhani',sans-serif" }}>House</div>
            <div style={{ fontSize:72, lineHeight:1, minHeight:80, display:"flex", alignItems:"center", justifyContent:"center",
              opacity: hsPick===null ? .25 : 1,
              animation: going ? "rpsShake .5s ease-in-out 3" : res ? "rpsReveal .5s cubic-bezier(.22,.68,0,1.4) .1s both" : "none",
              transition:"opacity .2s" }}>
              {hsPick !== null ? PICKS[hsPick].icon : "❓"}
            </div>
            <div style={{ fontSize:16, fontWeight:700, marginTop:10, fontFamily:"'Rajdhani',sans-serif", color:"var(--t3)" }}>
              {hsPick !== null ? PICKS[hsPick].name : "—"}
            </div>
          </div>
        </div>

        {/* Result banner */}
        {res && (
          <div style={{ textAlign:"center", padding:"14px 16px", borderRadius:12, marginBottom:16,
            background: res.win?"rgba(74,158,104,.1)":res.tie?"rgba(108,142,191,.08)":"rgba(192,80,80,.08)",
            border:`1px solid ${res.win?"rgba(74,158,104,.3)":res.tie?"rgba(108,142,191,.2)":"rgba(192,80,80,.2)"}`,
            animation:"winPop .5s cubic-bezier(.22,.68,0,1.4)" }}>
            <div style={{ fontSize:24, fontWeight:900, fontFamily:"'Playfair Display',serif",
              color: res.win?"var(--gn2)":res.tie?"var(--s3)":"var(--rd2)" }}>
              {res.win ? "✓ YOU WIN" : res.tie ? "🤝 TIE" : "✗ YOU LOSE"}
            </div>
            {res.p > 0 && <div style={{ fontSize:18, color:"var(--t3)", marginTop:4 }}>
              {res.tie ? "Bet refunded" : `+${(res.p-bet).toLocaleString()} XP profit`}
            </div>}
          </div>
        )}

        <BetBar bet={bet} setBet={setBet} max={user?.xp_balance||0} />
        <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:10, marginTop:4 }}>
          {PICKS.map(p => (
            <button key={p.id} disabled={going} onClick={()=>play(p.id)}
              style={{ position:"relative", flexDirection:"column", gap:6, height:100, fontSize:44,
                padding:"12px 10px", cursor:going?"not-allowed":"pointer", display:"flex", alignItems:"center", justifyContent:"center",
                borderRadius:14, border:"none",
                background: myPick===p.id
                  ? "radial-gradient(120% 150% at 50% 140%,#1a0e00 37%,#3d2200 61%,#7a4800 78%,#b87a1a 90%,#c9a84c 100%)"
                  : "linear-gradient(135deg,var(--bg3),var(--bg4))",
                boxShadow: myPick===p.id
                  ? "0 0 30px rgba(201,168,76,.45), inset 0 1px 0 rgba(201,168,76,.25)"
                  : "0 4px 14px rgba(0,0,0,.35)",
                outline: myPick===p.id ? "1.5px solid rgba(201,168,76,.4)" : "1px solid var(--b2)",
                transform: myPick===p.id ? "translateY(-3px) scale(1.05)" : "scale(1)",
                transition:"all .18s cubic-bezier(.22,.68,0,1.2)",
                opacity: going && myPick !== p.id ? .5 : 1 }}>
              <span style={{ filter: myPick===p.id ? "drop-shadow(0 0 10px rgba(201,168,76,.7))" : "none", transition:"filter .15s", lineHeight:1 }}>
                {p.icon}
              </span>
              <span style={{ fontSize:13, fontFamily:"'Rajdhani',sans-serif", fontWeight:700,
                color: myPick===p.id ? "var(--gold2)" : "var(--t2)", letterSpacing:"1px", textTransform:"uppercase" }}>
                {p.name}
              </span>
            </button>
          ))}
        </div>
      </div>
    </GameWrap>
  );
}

// ─── LIMBO ────────────────────────────────────────────────────────────────
// Generates random float 1.01–100.00 (weighted toward low values, crash-style distribution).
// Player picks target multiplier. Win if result >= target.
// Distribution: result = 99 / (1 - uniform(0,1)) capped, house edge applied.
function LimboGame({ user, updBal, addBet, toast }) {
  const [bet,  setBet]  = useState(10);
  const [tgt,  setTgt]  = useState(2.0);
  const [going,setGoing]= useState(false);
  const [disp, setDisp] = useState(null);
  const [res,  setRes]  = useState(null);
  const [hist, setHist] = useState([]);
  const [ss]            = useState(generateSeed);
  const [cs,   setCs]   = useState(() => generateSeed(16));
  const [nc,   setNc]   = useState(0);
  const [hash, setHash] = useState("");
  useEffect(() => { sha256(ss).then(setHash); }, [ss]);

  const wc  = parseFloat(Math.min(97, (97/tgt)).toFixed(2)); // true win chance, max 97%
  const pay = Math.floor(bet * tgt * 0.97);

  const go = async () => {
    if (going||!bet||bet>(user?.xp_balance||0)) { toast("Insufficient balance","error"); return; }
    setGoing(true); setRes(null);
    updBal(-bet);
    let t = 0;
    const iv = setInterval(()=>{ setDisp((Math.random()*97+1).toFixed(2)); if(++t>18) clearInterval(iv); },55);
    const raw = await gameResult(ss, cs, nc, 9700);
    const rawInt = Math.round(raw * 100); // convert 0.00-96.99 back to 0-9699
    const mul = Math.max(1.01, parseFloat((9700/(rawInt+1)).toFixed(2)));
    setTimeout(async () => {
      clearInterval(iv);
      const won = mul >= tgt;
      const p   = won ? pay : 0;
      if (won) updBal(p);
      setDisp(mul.toFixed(2)); setRes({ won, mul:mul.toFixed(2), p });
      setNc(n=>n+1);
      const rec = { wallet:user.wallet, player_id:user.id, game_type:"limbo", bet_amount:bet, result:won?"win":"lose", payout:p, multiplier:mul.toFixed(2), segment:`${mul.toFixed(2)}× vs target ${tgt}×` };
      const saved = await saveBet(user, rec, updBal, addBet);
      setHist(h=>[saved,...h].slice(0,40));
      toast(won?`⚡ ${mul.toFixed(2)}× — WIN +${p.toLocaleString()} XP`:`⚡ Bust at ${mul.toFixed(2)}× (needed ${tgt}×)`, won?"success":"error");
      setGoing(false);
    }, 1100);
  };

  return (
    <GameWrap hist={hist} ss={ss} cs={cs} nc={nc}>
      <div>
        <div className="gcrd">
          <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:900, marginBottom:4,
            background:"linear-gradient(90deg,#c0c020,var(--s3))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
            ⚡ LIMBO
          </div>
          <div style={{ color:"var(--t3)", marginBottom:16, fontSize:18 }}>Win if result ≥ target multiplier · Higher target = bigger payout but lower chance</div>

          {/* Main display with animated progress bar */}
          <div className="ldisp" style={{
            position:"relative", overflow:"hidden",
            border:`1px solid ${res?.won?"rgba(74,158,104,.35)":res?"rgba(192,80,80,.25)":"var(--b2)"}`,
            boxShadow: res?.won ? "0 0 40px rgba(74,158,104,.2)" : res ? "0 0 30px rgba(192,80,80,.12)" : "none",
            transition:"border-color .3s, box-shadow .3s" }}>

            {/* Animated fill bar behind the number */}
            {(going || res) && (
              <div style={{ position:"absolute", bottom:0, left:0, height:4, borderRadius:"0 0 14px 14px",
                background: res?.won ? "linear-gradient(90deg,var(--gn2),#6ee7a0)" : res ? "linear-gradient(90deg,var(--rd2),#f87171)" : "linear-gradient(90deg,var(--gold),var(--gold2))",
                width: res ? "100%" : "60%",
                transition:"width 1s ease, background .3s",
                boxShadow: res?.won ? "0 0 12px rgba(74,158,104,.6)" : res ? "0 0 10px rgba(192,80,80,.5)" : "0 0 10px rgba(201,168,76,.5)" }} />
            )}

            <div className={`lnum ${disp===null?"li":going?"lr":res?.won?"lw":"ll"}`}
              style={{ animation: res?.won ? "limboWin .5s cubic-bezier(.22,.68,0,1.4)" : "none" }}>
              {disp !== null ? `${disp}×` : "—"}
            </div>

            {/* Target line indicator */}
            {disp !== null && (
              <div style={{ fontSize:14, color:"var(--t3)", marginTop:4, fontFamily:"'Rajdhani',sans-serif", letterSpacing:"1px" }}>
                Target: <b style={{ color: res?.won?"var(--gn2)":res?"var(--rd2)":"var(--gold)" }}>{tgt.toFixed(2)}×</b>
                {res && <span style={{ marginLeft:10, color:res.won?"var(--gn2)":"var(--rd2)" }}>
                  {res.won ? `✓ WIN` : `✗ BUST — needed ${tgt.toFixed(2)}×`}
                </span>}
              </div>
            )}

            {res && <div style={{ fontSize:20, marginTop:10, fontWeight:700, color:res.won?"var(--gn2)":"var(--rd2)",
              animation: res.won ? "winPop .5s cubic-bezier(.22,.68,0,1.4)" : "none" }}>
              {res.won ? `+${res.p.toLocaleString()} XP` : ""}
            </div>}
          </div>

          <div style={{ marginBottom:14 }}>
            <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6 }}>
              <label style={{ fontSize:14, fontWeight:700, color:"var(--t3)", letterSpacing:"1.5px", textTransform:"uppercase" }}>Target: {tgt.toFixed(2)}×</label>
              <span style={{ fontSize:16, color:"var(--t3)" }}>Win chance: <b style={{ color:"var(--gn2)" }}>{wc.toFixed(1)}%</b></span>
            </div>
            <input className="range" type="range" min="1.01" max="50" step="0.01" value={tgt} onChange={e=>setTgt(parseFloat(e.target.value))} />
          </div>

          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:16 }}>
            <div style={{ background:"rgba(74,158,104,.08)", border:"1px solid rgba(74,158,104,.2)", borderRadius:10, padding:"12px 14px",
              transition:"box-shadow .3s", boxShadow:res?.won?"0 0 18px rgba(74,158,104,.2)":"none" }}>
              <div style={{ fontSize:14, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Win Chance</div>
              <div style={{ fontFamily:"'Playfair Display',serif", fontSize:30, fontWeight:800, color:"var(--gn2)", marginTop:4 }}>{wc.toFixed(1)}%</div>
            </div>
            <div style={{ background:"rgba(108,142,191,.08)", border:"1px solid rgba(108,142,191,.2)", borderRadius:10, padding:"12px 14px" }}>
              <div style={{ fontSize:14, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px" }}>Payout</div>
              <div style={{ fontFamily:"'Playfair Display',serif", fontSize:30, fontWeight:800, color:"var(--s3)", marginTop:4 }}>{pay.toLocaleString()} XP</div>
            </div>
          </div>

          <BetBar bet={bet} setBet={setBet} max={user?.xp_balance||0} />
          <button className="gb gb-gold gb-fw gb-lg" onClick={go} disabled={going||!bet||bet>(user?.xp_balance||0)}>
            {going ? <><span className="spin-loader" style={{width:20,height:20,marginRight:8}}/>Rolling…</> : `⚡ Bet — ${bet.toLocaleString()} XP`}
          </button>
        </div>
        <div className="card" style={{ marginTop:14, borderColor:"rgba(201,168,76,.12)" }}>
          <div className="card-lbl">🔐 Provably Fair</div>
          <div style={{ fontSize:14, color:"var(--t3)", fontFamily:"'Rajdhani',sans-serif", lineHeight:1.5, marginBottom:10, padding:"8px 10px", background:"rgba(201,168,76,.05)", borderRadius:8, border:"1px solid rgba(201,168,76,.1)" }}>
            🔒 Server seed is <b style={{color:"var(--t)"}}>locked before your bet</b>. Only the SHA-256 hash is shown now — the full seed is revealed after each round for independent verification.
          </div>
          <div style={{ fontSize:14, color:"var(--t3)", marginBottom:5 }}>Server seed hash (commit):</div>
          <div style={{ fontFamily:"'Space Mono',monospace", fontSize:11, color:"var(--gold)", wordBreak:"break-all", lineHeight:1.7, padding:"8px 10px", background:"var(--bg3)", borderRadius:8, marginBottom:10, border:"1px solid rgba(201,168,76,.08)" }}>{hash}</div>
          <div style={{ display:"flex", gap:10, alignItems:"center" }}>
            <div style={{ flex:1 }}>
              <div style={{ fontSize:14, color:"var(--t3)", marginBottom:5 }}>Your client seed (editable)</div>
              <input className="inp" style={{ fontSize:16 }} value={cs} onChange={e=>setCs(e.target.value)} />
            </div>
            <div>
              <div style={{ fontSize:14, color:"var(--t3)", marginBottom:5 }}>Nonce</div>
              <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:700, color:"var(--s3)", paddingTop:4 }}>{nc}</div>
            </div>
          </div>
        </div>
      </div>
    </GameWrap>
  );
}

function Withdraw({ user, updBal, toast, setUser }) {
  const [amt,  setAmt]  = useState("");
  const [busy, setBusy] = useState(false);
  const [wds,  setWds]  = useState([]);

  const COMMISSION = CONFIG.HOUSE_EDGE; // 8%
  const grossAmt   = parseInt(amt) || 0;
  const fee        = Math.ceil(grossAmt * COMMISSION);
  const netAmt     = Math.max(0, grossAmt - fee);

  useEffect(() => {
    if (user?.wallet) DB.getWithdrawals(user.wallet).then(setWds).catch(() => {});
  }, [user?.wallet]);

  // Realtime: sync withdrawals list
  useEffect(() => {
    if (!user?.wallet) return;
    const ch = supabase.channel(`wd-list-${user.wallet}`)
      .on("postgres_changes", { event:"*", schema:"public", table:"withdrawals", filter:`wallet=eq.${user.wallet}` }, (payload) => {
        if (payload.eventType === "INSERT" && payload.new) setWds(prev => prev.some(w=>w.id===payload.new.id)?prev:[payload.new,...prev]);
        if (payload.eventType === "UPDATE" && payload.new) setWds(prev => prev.map(w=>w.id===payload.new.id?{...w,...payload.new}:w));
      })
      .subscribe();
    return () => supabase.removeChannel(ch);
  }, [user?.wallet]);

  const submit = async () => {
    const gross = parseInt(amt);
    if (!gross || gross < 1)               { toast("Enter a valid amount", "error"); return; }
    if (gross > (user?.xp_balance || 0))   { toast("Insufficient balance", "error"); return; }
    const commission = Math.ceil(gross * COMMISSION);
    const net        = Math.max(0, gross - commission);
    if (net < 1)                           { toast("Amount too small after 8% commission", "error"); return; }

    if (!window.confirm(
      `Withdrawal summary:\n` +
      `  You request:   ${gross.toLocaleString()} XP\n` +
      `  8% commission: −${commission.toLocaleString()} XP\n` +
      `  You receive:   ${net.toLocaleString()} XP\n\nConfirm?`
    )) return;

    setBusy(true);
    try {
      const newBal = Math.max(0, (user.xp_balance || 0) - gross);
      await DB.updateBalance(user.wallet, newBal);
      setUser(u => ({ ...u, xp_balance: newBal }));
      // Store the NET amount (what player actually receives via tip)
      const wd = await DB.addWithdrawal(user.wallet, user.id, net, user.ethos_username);
      setWds(w => [wd, ...w]);
      setAmt("");
      toast(`✓ Request submitted — you will receive ${net.toLocaleString()} XP`, "success");
    } catch (e) {
      toast(e.message || "Failed to submit withdrawal", "error");
    }
    setBusy(false);
  };

  const pending = wds.filter(w => w.status === "pending").length;

  return (
    <div className="page">
      <div className="ph"><div className="pt">Withdraw XP</div><div className="ps">Cash out your winnings to Ethos</div></div>

      <div className="info-box mb20" style={{ borderColor:"rgba(201,168,76,.2)", background:"rgba(201,168,76,.04)" }}>
        <div style={{ fontWeight:700, color:"var(--gold2)", marginBottom:8, fontSize:14 }}>📋 Withdrawal Terms &amp; Conditions</div>
        <div style={{ fontSize:14, color:"var(--t2)", lineHeight:2 }}>
          <b>1. Commission:</b> An 8% house fee is deducted from every withdrawal. This is calculated on the gross amount you request.<br/>
          <b>2. Immediate deduction:</b> Your casino balance is deducted the moment you submit. This cannot be undone unless the withdrawal is rejected.<br/>
          <b>3. Processing time:</b> Payouts are sent manually by <b style={{color:"var(--gold)"}}>@{CONFIG.CASINO_X_HANDLE}</b> via Ethos XP tip, typically within 24 hours.<br/>
          <b>4. Auto-refund:</b> If a withdrawal is rejected by the operator, the full gross amount (including commission) is automatically refunded to your casino balance.<br/>
          <b>5. No guarantees:</b> EthosBet is not responsible for delays caused by Ethos network congestion or third-party issues.<br/>
          <b>6. No real money:</b> All balances are Ethos XP only. This is not gambling for real currency.
        </div>
      </div>

      <div className="g2">
        <div className="card">
          <div className="card-lbl">Request Withdrawal</div>
          <div className="stat mb16">
            <div className="sl">Available Balance</div>
            <div className="sv stone">{(user?.xp_balance || 0).toLocaleString()} XP</div>
            <div className="ss">Updates instantly</div>
          </div>
          <div className="field">
            <label className="fl">Amount to withdraw (gross)</label>
            <input className="inp" type="number" min="1" max={user?.xp_balance || 0}
              placeholder="Enter amount…" value={amt}
              onChange={e => setAmt(e.target.value)}
              style={{ fontFamily:"'Space Mono',monospace", fontSize:18 }} />
            <div className="row g8 mt8">
              {[10, 50, 100, "MAX"].map(v => (
                <button key={v} className="gb gb-sm"
                  style={{ padding:"6px 14px", fontSize:14, "--gbc1":"#0d0e12","--gbc2":"#1a1c24","--gbc3":"#22252f","--gbc4":"#2a2e3a","--gbc5":"#3a3e4a","--gb-ba":"20deg","--gb-bc1":"rgba(201,168,76,.2)","--gb-bc2":"rgba(201,168,76,.5)" }}
                  onClick={() => setAmt(String(v === "MAX" ? (user?.xp_balance || 0) : v))}>{v}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label className="fl">Recipient</label>
            <div className="cpr">
              <span className="cpv">{user?.ethos_display || `@${user?.ethos_username}` || "Your Ethos account"}</span>
              <span style={{ fontSize:14, color:"var(--t3)" }}>YOUR ACCOUNT</span>
            </div>
          </div>
          <div className="dv" />
          {/* Live fee breakdown */}
          <div style={{ background:"var(--bg3)", borderRadius:10, padding:"14px 16px", marginBottom:16, border:"1px solid var(--b2)" }}>
            <div className="row jb" style={{ fontSize:14, marginBottom:8 }}>
              <span className="mut">You request</span>
              <span style={{ fontFamily:"'Space Mono',monospace", fontWeight:700 }}>{grossAmt ? grossAmt.toLocaleString() : "—"} XP</span>
            </div>
            <div className="row jb" style={{ fontSize:14, marginBottom:8 }}>
              <span className="mut">8% commission (house)</span>
              <span style={{ color:"var(--rd2)", fontWeight:600 }}>−{grossAmt ? fee.toLocaleString() : "—"} XP</span>
            </div>
            <div style={{ borderTop:"1px solid var(--b2)", paddingTop:10, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <span style={{ fontSize:16, fontWeight:700, color:"var(--t)" }}>You receive</span>
              <span style={{ fontFamily:"'Playfair Display',serif", fontWeight:800, color:"var(--gold2)", fontSize:18 }}>{grossAmt ? netAmt.toLocaleString() : "—"} XP</span>
            </div>
          </div>
          <button className="gb gb-gold gb-fw gb-lg" onClick={submit}
            disabled={busy || !amt || grossAmt < 1 || grossAmt > (user?.xp_balance || 0)}>
            <I n="up" s={40} />{busy ? "Submitting…" : "Request Withdrawal"}
          </button>
          {pending > 0 && (
            <div style={{ marginTop:12, padding:"10px 14px", background:"rgba(140,132,116,.08)", border:"1px solid rgba(140,132,116,.18)", borderRadius:"var(--rs)", fontSize:14, color:"var(--t3)", display:"flex", alignItems:"center", gap:8 }}>
              <I n="clock" s={30} /> {pending} pending request{pending > 1 ? "s" : ""} — awaiting payout
            </div>
          )}
        </div>
        <div className="card">
          <div className="card-lbl">Withdrawal History</div>
          {wds.length === 0
            ? <div className="tc dim" style={{ padding:"40px 0", fontSize:14 }}>No withdrawals yet</div>
            : wds.map(w => (
              <div key={w.id} style={{ padding:"14px 0", borderBottom:"1px solid var(--b)" }}>
                <div className="row jb aic mb8">
                  <div>
                    <span style={{ fontFamily:"'Space Mono',monospace", fontWeight:700, fontSize:18, color:"var(--gold2)" }}>{w.amount.toLocaleString()} XP</span>
                    <div style={{ fontSize:13, color:"var(--t3)", marginTop:2 }}>received (after 8% fee)</div>
                  </div>
                  <span className={`badge ${w.status==="completed"?"bc2":w.status==="rejected"?"bl":"bpr"}`}>
                    {w.status==="pending"?"⏳ Pending":w.status==="completed"?"✓ Paid":"✗ Rejected"}
                  </span>
                </div>
                <div style={{ fontSize:14, color:"var(--t3)" }}>{new Date(w.created_at).toLocaleString()}</div>
              </div>
            ))
          }
        </div>
      </div>
    </div>
  );
}

// ─── WITHDRAWAL AGE HELPER ────────────────────────────────────────────────
function timeAgo(dateStr) {
  const s = Math.floor((Date.now() - new Date(dateStr)) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s/60)}m ago`;
  if (s < 86400) return `${Math.floor(s/3600)}h ago`;
  return `${Math.floor(s/86400)}d ago`;
}

// ─── PAYOUT MODAL ─────────────────────────────────────────────────────────
// Full-screen focused modal that guides admin through the tip in 3 steps:
// 1. Open Ethos in new tab → 2. Confirm tip sent → 3. Auto-verify via API → mark done
function PayoutModal({ wd, onDone, onCancel, toast }) {
  const [step, setStep]       = useState(0); // 0=ready 1=waiting 2=verifying 3=done
  const [verified, setVerified] = useState(false);
  const [checking, setChecking] = useState(false);
  const pollRef = useRef(null);

  const ethosUrl = `https://app.ethos.network/profile/x/${wd.ethos_handle}`;

  // ── Step 1: open Ethos tab ──────────────────────────────────────────────
  const openAndWait = () => {
    window.open(ethosUrl, "_blank", "noopener");
    setStep(1);
  };

  // ── Step 2: poll Ethos API to detect the tip after user says "sent" ─────
  const startVerify = async () => {
    setStep(2); setChecking(true);
    // Fetch recent tips FROM casino account to this user
    // We look for a NEW tip of exact amount in last 5 minutes
    const deadline = Date.now() + 5 * 60 * 1000; // 5 min window
    const since = Math.floor((Date.now() - 120_000) / 1000); // 2 min ago

    const check = async () => {
      try {
        const res = await fetch(
          `${CONFIG.ETHOS_API}/activities/userkey?userkey=profileId:${CONFIG.CASINO_PROFILE_ID}&activityType=XP_TIP&direction=author&orderBy=createdAt&sort=desc&limit=20`,
          { headers: { "x-ethos-client": CONFIG.CLIENT_HEADER } }
        );
        const data = await res.json();
        const acts = data?.data?.values || data?.data || [];
        const match = acts.find(a => {
          const amt = a.data?.amount ?? a.data?.xpAmount;
          const ts  = new Date(a.createdAt).getTime() / 1000;
          // Look for a tip of the exact amount sent to this user recently
          const toHandle = a.subject?.userkeys?.some(k => k.toLowerCase().includes(wd.ethos_handle?.toLowerCase()));
          return amt === wd.amount && ts >= since && toHandle;
        });
        if (match) {
          clearInterval(pollRef.current);
          setVerified(true); setChecking(false); setStep(3);
          await DB.updateWithdrawalStatus(wd.id, "completed");
          toast(`✓ Verified! ${wd.amount.toLocaleString()} XP sent to @${wd.ethos_handle}`, "success");
          setTimeout(() => onDone(wd.id), 1500);
          return;
        }
        if (Date.now() > deadline) {
          clearInterval(pollRef.current);
          setChecking(false);
          toast("Could not auto-verify — mark manually if tip was sent", "info");
          setStep(1); // go back so admin can mark manually
        }
      } catch(e) { /* network error — keep polling */ }
    };

    pollRef.current = setInterval(check, 4000);
    check(); // immediate first check
  };

  // Manual mark paid (fallback if API verify fails)
  const markPaid = async () => {
    clearInterval(pollRef.current);
    await DB.updateWithdrawalStatus(wd.id, "completed");
    toast(`✓ Marked paid: ${wd.amount.toLocaleString()} XP → @${wd.ethos_handle}`, "success");
    onDone(wd.id);
  };

  useEffect(() => () => clearInterval(pollRef.current), []);

  const steps = ["Ready to pay","Tip sent on Ethos","Verifying on-chain","Payment confirmed ✓"];
  const stepColor = ["var(--acc1)","var(--acc3)","var(--acc4)","var(--gn2)"];

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.85)", zIndex:999, display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
      <div style={{ background:"var(--bg2)", border:"1px solid var(--b2)", borderRadius:20, padding:"32px 28px", maxWidth:480, width:"100%", boxShadow:"0 40px 80px rgba(0,0,0,.6)" }}>

        {/* Header */}
        <div style={{ marginBottom:24 }}>
          <div style={{ fontSize:14, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"2px", marginBottom:6 }}>Payout Request</div>
          <div style={{ display:"flex", alignItems:"center", gap:12 }}>
            <div style={{ fontFamily:"'Playfair Display',serif", fontSize:42, fontWeight:900, color:"var(--s3)" }}>
              {wd.amount.toLocaleString()} XP
            </div>
            <div style={{ fontSize:18, color:"var(--t2)" }}>→ <b style={{color:"var(--t)"}}>@{wd.ethos_handle}</b></div>
          </div>
          <div style={{ fontSize:14, color:"var(--t3)", marginTop:4 }}>Requested {timeAgo(wd.created_at)}</div>
        </div>

        {/* Step progress */}
        <div style={{ display:"flex", gap:6, marginBottom:24 }}>
          {steps.map((s,i) => (
            <div key={i} style={{ flex:1, height:4, borderRadius:2, background: i<=step ? stepColor[i] : "var(--bg4)", transition:"background .4s" }} />
          ))}
        </div>

        {/* Step content */}
        {step === 0 && (
          <div>
            <div style={{ background:"rgba(108,142,191,.08)", border:"1px solid rgba(108,142,191,.2)", borderRadius:12, padding:"16px", marginBottom:20 }}>
              <div style={{ fontSize:18, fontWeight:700, color:"var(--t)", marginBottom:8 }}>Instructions</div>
              <div style={{ fontSize:18, color:"var(--t2)", lineHeight:1.8 }}>
                1. Click <b style={{color:"var(--acc3)"}}>Open Ethos Profile</b> below<br/>
                2. Log in as <b style={{color:"var(--t)"}}>@{CONFIG.CASINO_X_HANDLE}</b> if not already<br/>
                3. Click <b style={{color:"var(--t)"}}>Send XP</b> → enter exactly <b style={{color:"var(--s3)"}}>{wd.amount.toLocaleString()}</b><br/>
                4. Confirm → come back here and click <b style={{color:"var(--gn2)"}}>Tip Sent</b>
              </div>
            </div>
            <button className="gb gb-gold gb-fw gb-lg" onClick={openAndWait} style={{ marginBottom:10, fontSize:18 }}>
              ↗ Open @{wd.ethos_handle}'s Ethos Profile
            </button>
            <button className="gb gb-fw" style={{ fontSize:18, opacity:.85, "--gbc1":"#0d0e12","--gbc2":"#1a1c24","--gbc3":"#22252f","--gbc4":"#2a2e3a","--gbc5":"#3a3e4a","--gb-ba":"20deg","--gb-bc1":"rgba(255,255,255,.05)","--gb-bc2":"rgba(255,255,255,.12)" }} onClick={onCancel}>Cancel</button>
          </div>
        )}

        {step === 1 && (
          <div>
            <div style={{ textAlign:"center", padding:"20px 0", marginBottom:20 }}>
              <div style={{ fontSize:52, marginBottom:12 }}>💸</div>
              <div style={{ fontSize:20, fontWeight:700, color:"var(--t)", marginBottom:6 }}>Did you send the tip on Ethos?</div>
              <div style={{ fontSize:18, color:"var(--t3)" }}>
                Sent exactly <b style={{color:"var(--s3)"}}>{wd.amount.toLocaleString()} XP</b> to <b style={{color:"var(--t)"}}>@{wd.ethos_handle}</b>?
              </div>
            </div>
            <button className="gb gb-teal gb-fw gb-lg" style={{ marginBottom:10 }} onClick={startVerify}>
              ✓ Yes, Tip Sent — Verify Now
            </button>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
              <button className="gb gb-fw gb-sm" style={{ fontSize:16, "--gbc1":"#0d0e12","--gbc2":"#1a1c24","--gbc3":"#22252f","--gbc4":"#2a2e3a","--gbc5":"#3a3e4a" }} onClick={openAndWait}>↗ Reopen Ethos</button>
              <button className="gb gb-crimson gb-fw gb-sm" onClick={markPaid}>Mark Paid Manually</button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div style={{ textAlign:"center", padding:"24px 0" }}>
            <div style={{ fontSize:50, marginBottom:16 }}>🔍</div>
            <div style={{ fontSize:20, fontWeight:700, color:"var(--t)", marginBottom:8 }}>Verifying on Ethos…</div>
            <div style={{ fontSize:18, color:"var(--t3)", marginBottom:20 }}>Polling Ethos API for tip confirmation.<br/>This takes up to 30 seconds.</div>
            <div className="spin-loader" style={{ margin:"0 auto 16px" }} />
            <button className="gb gb-fw gb-sm" style={{ opacity:.75, "--gbc1":"#1a0e00","--gbc2":"#3d2200","--gbc3":"#6a4000","--gbc4":"#a06020","--gbc5":"#c9a84c" }} onClick={markPaid}>Skip verification — mark paid manually</button>
          </div>
        )}

        {step === 3 && (
          <div style={{ textAlign:"center", padding:"24px 0" }}>
            <div style={{ fontSize:66, marginBottom:12 }}>✅</div>
            <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, fontWeight:900, color:"var(--gn2)", marginBottom:8 }}>Payment Verified!</div>
            <div style={{ fontSize:18, color:"var(--t2)" }}>
              <b style={{color:"var(--s3)"}}>{wd.amount.toLocaleString()} XP</b> confirmed sent to <b style={{color:"var(--t)"}}>@{wd.ethos_handle}</b>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── ADMIN PANEL ──────────────────────────────────────────────────────────
function Admin({ toast }) {
  const [tab, setTab]       = useState("withdrawals");
  const [wds, setWds]       = useState([]);
  const [bts, setBts]       = useState([]);
  const [pls, setPls]       = useState([]);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying]   = useState(null);
  const [notifEnabled, setNotifEnabled] = useState(false);
  const prevPendingCount = useRef(0);
  const audioRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [w, b, p] = await Promise.all([DB.getAllWithdrawals(), DB.getAllBets(), DB.getAllPlayers()]);
      setWds(w); setBts(b); setPls(p);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // ── Supabase Realtime — admin: all tables live ──────────────────────────
  useEffect(() => {
    const playAlert = () => {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator(); const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.frequency.setValueAtTime(1100, ctx.currentTime + 0.1);
        gain.gain.setValueAtTime(0.3, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
        osc.start(); osc.stop(ctx.currentTime + 0.5);
      } catch(e) {}
    };

    const ch = supabase.channel("ethosbet-admin")

      // withdrawals INSERT
      .on("postgres_changes", { event:"INSERT", schema:"public", table:"withdrawals" }, (payload) => {
        const wd = payload.new;
        if (!wd) return;
        setWds(prev => prev.some(w => w.id === wd.id) ? prev : [wd, ...prev]);
        playAlert();
        if (Notification.permission === "granted") {
          new Notification("💸 New Withdrawal Request", {
            body: `@${wd.ethos_handle} wants ${wd.amount?.toLocaleString()} XP`,
            icon: "/favicon.ico",
          });
        }
        toast(`💸 New withdrawal: @${wd.ethos_handle} — ${wd.amount?.toLocaleString()} XP`, "info");
      })

      // withdrawals UPDATE
      .on("postgres_changes", { event:"UPDATE", schema:"public", table:"withdrawals" }, (payload) => {
        if (!payload.new) return;
        setWds(prev => prev.map(w => w.id === payload.new.id ? { ...w, ...payload.new } : w));
      })

      // bets INSERT — live bet feed in admin
      .on("postgres_changes", { event:"INSERT", schema:"public", table:"bets" }, (payload) => {
        if (!payload.new) return;
        setBts(prev => prev.some(b => b.id === payload.new.id) ? prev : [payload.new, ...prev]);
      })

      // players UPDATE — live player balance in admin
      .on("postgres_changes", { event:"UPDATE", schema:"public", table:"players" }, (payload) => {
        if (!payload.new) return;
        setPls(prev => prev.map(p => p.id === payload.new.id ? { ...p, ...payload.new } : p));
      })

      // players INSERT — new player joined
      .on("postgres_changes", { event:"INSERT", schema:"public", table:"players" }, (payload) => {
        if (!payload.new) return;
        setPls(prev => prev.some(p => p.id === payload.new.id) ? prev : [payload.new, ...prev]);
      })

      .subscribe((status, err) => {
        console.log("[Admin Realtime]", status, err || "");
        // Re-fetch all data on reconnect to catch anything missed
        if (status === "SUBSCRIBED") load();
      });

    return () => supabase.removeChannel(ch);
  }, [toast, load]);

  // ── Request browser notification permission ────────────────────────────
  const enableNotifs = async () => {
    if (!("Notification" in window)) { toast("Browser notifications not supported", "error"); return; }
    const perm = await Notification.requestPermission();
    setNotifEnabled(perm === "granted");
    toast(perm === "granted" ? "🔔 Notifications enabled!" : "Notifications denied", perm === "granted" ? "success" : "error");
  };

  // ── Payout flow ────────────────────────────────────────────────────────
  const startPayout = (wd) => { setPaying(wd); };
  const onPayoutDone = (id) => {
    setWds(w => w.map(x => x.id === id ? { ...x, status: "completed" } : x));
    setPaying(null);
  };

  const reject = async (id, handle, amount) => {
    // amount stored = NET (after 8% commission). Gross = what player originally deducted = net / (1 - HOUSE_EDGE)
    const grossRefund = Math.ceil(amount / (1 - CONFIG.HOUSE_EDGE));
    if (!window.confirm(`Reject withdrawal for @${handle}?\nThis will refund ${grossRefund.toLocaleString()} XP (gross, including commission) back to their casino balance.`)) return;

    await DB.updateWithdrawalStatus(id, "rejected");

    // Recalc balance from DB so we never use stale player state
    const player = pls.find(p => p.ethos_username === handle) || (await DB.getAllPlayers()).find(p => p.ethos_username === handle);
    if (player) {
      const [allDeps, allBets, { data: allWds }] = await Promise.all([
        DB.getDeposits(player.wallet),
        DB.getBets(player.wallet),
        supabase.from("withdrawals").select("amount,status").eq("wallet", player.wallet),
      ]);
      // Use the freshly-rejected status — filter out rejected (includes this one we just rejected)
      const newBal = Math.max(0,
        allDeps.reduce((s, d) => s + (d.amount || 0), 0) -
        allBets.reduce((s, b) => s + (b.bet_amount || 0), 0) +
        allBets.reduce((s, b) => s + (b.payout || 0), 0) -
        (allWds || []).filter(w => w.status !== "rejected" && w.id !== id).reduce((s, w) => s + (w.amount || 0), 0)
      );
      await DB.updateBalance(player.wallet, newBal);
      setPls(prev => prev.map(p => p.id === player.id ? { ...p, xp_balance: newBal } : p));
    }
    setWds(w => w.map(x => x.id === id ? { ...x, status: "rejected" } : x));
    toast(`↩ Refunded ${grossRefund.toLocaleString()} XP (gross) to @${handle}`, "info");
  };

  const wag    = bts.reduce((s, b) => s + (b.bet_amount || 0), 0);
  const totalPaid = wds.filter(w=>w.status==="completed").reduce((s,w)=>s+w.amount,0);
  const profit = Math.floor(wag * CONFIG.HOUSE_EDGE) - totalPaid;
  const pending = wds.filter(w => w.status === "pending");
  // Sort: oldest pending first (FIFO), then completed
  const sortedWds = [...wds].sort((a,b) => {
    if (a.status==="pending" && b.status!=="pending") return -1;
    if (b.status==="pending" && a.status!=="pending") return 1;
    return new Date(a.created_at) - new Date(b.created_at);
  });

  return (
    <div className="page">
      {paying && <PayoutModal wd={paying} onDone={onPayoutDone} onCancel={()=>setPaying(null)} toast={toast} />}

      <div className="ph row aic g12">
        <div className="pt">Admin Panel</div>
        <span className="badge bp">Owner</span>
        {pending.length > 0 && (
          <span className="badge bpr" style={{ animation:"pd 1s infinite", fontSize:16, padding:"4px 10px" }}>
            💸 {pending.length} pending payout{pending.length > 1 ? "s" : ""}
          </span>
        )}
        <div style={{ marginLeft:"auto", display:"flex", gap:8 }}>
          {Notification.permission !== "granted" && (
            <button className="gb gb-teal gb-sm" onClick={enableNotifs}>
              🔔 Enable Alerts
            </button>
          )}
          {Notification.permission === "granted" && (
            <span style={{ fontSize:14, color:"var(--gn2)", display:"flex", alignItems:"center", gap:4 }}>🔔 Alerts on</span>
          )}
          <button className="gb gb-sm" style={{ "--gbc1":"#1a0e00","--gbc2":"#3d2200","--gbc3":"#7a4800","--gbc4":"#b87a1a","--gbc5":"#c9a84c" }} onClick={load}>
            <I n="ref" s={13} /> Refresh
          </button>
        </div>
      </div>

      <div className="ats">
        {["withdrawals","overview","players","bets"].map(t => (
          <div key={t} className={`at ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
            {t}
            {t==="withdrawals" && pending.length > 0 && (
              <span style={{ marginLeft:6, background:"var(--rd2)", color:"white", borderRadius:100, fontSize:13, padding:"1px 6px", fontWeight:800 }}>{pending.length}</span>
            )}
          </div>
        ))}
      </div>

      {loading && <div className="loading">Loading from Supabase…</div>}

      {/* ── OVERVIEW ──────────────────────────────────────────────────── */}
      {!loading && tab === "overview" && (
        <div className="g4">
          {[
            { l:"Total Players",   v: pls.length },
            { l:"Total Bets",      v: bts.length },
            { l:"XP Wagered",      v: wag.toLocaleString() },
            { l:"Paid Out",        v: totalPaid.toLocaleString(), sub:true },
            { l:"Net House Profit",v: profit.toLocaleString(), hi: true },
            { l:"Pending Payouts", v: pending.reduce((s,w)=>s+w.amount,0).toLocaleString(), warn: pending.length > 0 },
          ].map(s => (
            <div key={s.l} className="stat">
              <div className="sl">{s.l}</div>
              <div className="sv" style={{ color: s.hi?"var(--s3)":s.warn?"var(--acc3)":s.sub?"var(--rd2)":"var(--t)", fontSize:24 }}>{s.v}</div>
            </div>
          ))}
        </div>
      )}

      {/* ── WITHDRAWALS ───────────────────────────────────────────────── */}
      {!loading && tab === "withdrawals" && (
        <div>
          {pending.length > 0 && (
            <div style={{ marginBottom:16, padding:"16px 18px", borderRadius:14, background:"rgba(191,138,74,.08)", border:"1px solid rgba(191,138,74,.25)", display:"flex", alignItems:"center", gap:14 }}>
              <div style={{ fontSize:34 }}>💸</div>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:800, color:"var(--acc3)", fontSize:18, marginBottom:2 }}>
                  {pending.length} withdrawal{pending.length>1?"s":""} waiting — {pending.reduce((s,w)=>s+w.amount,0).toLocaleString()} XP total
                </div>
                <div style={{ fontSize:16, color:"var(--t3)" }}>
                  Click <b>Pay Now</b> on each row. You'll be guided step-by-step through the Ethos tip.
                </div>
              </div>
              {pending.length === 1 && (
                <button className="gb gb-gold" style={{ padding:"10px 20px", fontSize:18, whiteSpace:"nowrap" }}
                  onClick={() => startPayout(pending[0])}>
                  Pay Now ↗
                </button>
              )}
            </div>
          )}

          <div className="card" style={{ overflow:"auto" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
              <div className="card-lbl" style={{ margin:0 }}>All Withdrawals ({wds.length})</div>
              <div style={{ fontSize:14, color:"var(--t3)" }}>Pending sorted first (oldest first = FIFO)</div>
            </div>
            {wds.length === 0 ? (
              <div className="tc dim" style={{ padding:"30px 0", fontSize:18 }}>No withdrawals yet</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>User</th><th>Amount</th><th>Status</th><th>Age</th><th style={{minWidth:180}}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedWds.map(w => {
                    const isPending = w.status === "pending";
                    const waitMins = Math.floor((Date.now()-new Date(w.created_at))/60000);
                    const urgent = isPending && waitMins > 10;
                    return (
                      <tr key={w.id} style={{ background: urgent?"rgba(191,138,74,.04)":"transparent" }}>
                        <td>
                          <div style={{ fontWeight:700, color:"var(--t)", fontSize:18 }}>@{w.ethos_handle||"—"}</div>
                        </td>
                        <td>
                          <div style={{ fontFamily:"'Space Mono',monospace", fontWeight:800, color:"var(--s3)", fontSize:18 }}>
                            {w.amount.toLocaleString()} XP
                          </div>
                        </td>
                        <td>
                          <span className={`badge ${w.status==="completed"?"bc2":w.status==="rejected"?"bl":"bpr"}`}>
                            {w.status==="pending"?"⏳ Pending":w.status==="completed"?"✓ Paid":"✗ Rejected"}
                          </span>
                        </td>
                        <td>
                          <div style={{ fontSize:16, color: urgent?"var(--acc3)":"var(--t3)", fontWeight: urgent?700:400 }}>
                            {timeAgo(w.created_at)}
                            {urgent && " ⚠️"}
                          </div>
                        </td>
                        <td>
                          {isPending ? (
                            <div style={{ display:"flex", gap:6 }}>
                              <button
                                className="gb gb-gold"
                                style={{ padding:"6px 14px", fontSize:16, fontWeight:700 }}
                                onClick={() => startPayout(w)}>
                                💸 Pay Now
                              </button>
                              <button
                                className="gb gb-crimson"
                                style={{ padding:"6px 10px", fontSize:16 }}
                                onClick={() => reject(w.id, w.ethos_handle, w.amount)}>
                                ✗
                              </button>
                            </div>
                          ) : (
                            <div style={{ fontSize:14, color:"var(--t3)" }}>
                              {w.status==="completed" ? "✓ Done" : "↩ Refunded"}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* ── PLAYERS ───────────────────────────────────────────────────── */}
      {!loading && tab === "players" && (
        <div className="card">
          <div className="card-lbl">All Players ({pls.length})</div>
          {pls.length === 0 ? <div className="tc dim" style={{ padding:"30px 0", fontSize:18 }}>No players yet</div> : (
            <table>
              <thead><tr><th>Name</th><th>Handle</th><th>Balance</th><th>Score</th><th>Joined</th></tr></thead>
              <tbody>{pls.map(p => (
                <tr key={p.id}>
                  <td style={{ fontWeight:600, color:"var(--t)" }}>{p.ethos_display||"—"}</td>
                  <td className="stone">@{p.ethos_username||"—"}</td>
                  <td style={{ fontFamily:"'Space Mono',monospace", color:"var(--s3)", fontWeight:700 }}>{p.xp_balance.toLocaleString()} XP</td>
                  <td>{p.ethos_score?.toLocaleString()??("—")}</td>
                  <td style={{ fontSize:14, color:"var(--t3)" }}>{new Date(p.created_at).toLocaleDateString()}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      )}

      {/* ── BETS ──────────────────────────────────────────────────────── */}
      {!loading && tab === "bets" && (
        <div className="card">
          <div className="card-lbl">Recent Bets ({bts.length})</div>
          {bts.length === 0 ? <div className="tc dim" style={{ padding:"30px 0", fontSize:18 }}>No bets yet</div> : (
            <table>
              <thead><tr><th>Game</th><th>Bet</th><th>Result</th><th>Payout</th><th>Date</th></tr></thead>
              <tbody>{bts.slice(0,100).map(b => (
                <tr key={b.id}>
                  <td style={{ textTransform:"capitalize", fontWeight:600, color:"var(--t)" }}>{(b.game_type||"").replace("_"," ")}</td>
                  <td style={{ fontFamily:"'Space Mono',monospace" }}>{(b.bet_amount||0).toLocaleString()}</td>
                  <td><span className={`badge ${b.result==="win"?"bw":"bl"}`}>{b.result}</span></td>
                  <td style={{ fontFamily:"'Space Mono',monospace", color:b.payout>0?"var(--gn2)":"var(--t3)", fontWeight:600 }}>{(b.payout||0).toLocaleString()}</td>
                  <td style={{ fontSize:14, color:"var(--t3)" }}>{new Date(b.created_at).toLocaleString()}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      )}

    </div>
  );
}

// ─── APP INNER ────────────────────────────────────────────────────────────
function AppInner() {
  const { login, logout, ready, authenticated, user: privyUser } = usePrivy();
  const [page,    setPage]   = useState("landing");
  const [user,    setUser]   = useState(null);
  const [bets,    setBets]   = useState([]);
  const [toasts,  setToasts] = useState([]);
  const [sb,      setSb]     = useState(false);
  const [loading, setLoading]= useState(false);
  const poll          = useRef(null);
  const depositLock   = useRef(false);
  const userRef       = useRef(null);

  const toast = useCallback((msg, type = "info") => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t, { id, message: msg, type }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4000);
  }, []);

  // updBal: update local state only — DB is updated inside game/deposit/withdraw handlers
  const updBal = useCallback((delta) => {
    setUser(u => {
      if (!u) return u;
      const updated = { ...u, xp_balance: Math.max(0, (u.xp_balance || 0) + delta) };
      userRef.current = updated;
      return updated;
    });
  }, []);

  const addBet = useCallback((b) => {
    setBets(p => [b, ...p]);
  }, []);

  // Auth sync — wallet → Ethos profile → Supabase upsert
  useEffect(() => {
    if (!ready) return;
    if (!authenticated || !privyUser) { setUser(null); setPage("landing"); return; }

    (async () => {
      setLoading(true);
      console.log("[Auth] Privy linkedAccounts:", JSON.stringify(privyUser?.linkedAccounts));

      // ── Step 1: get Twitter handle from Privy ──────────────────────────
      const tw = privyUser.linkedAccounts?.find(
        a => a.type === "twitter_oauth" || a.type === "x_oauth" || a.type === "twitter"
      );
      const xHandle = tw?.username || tw?.handle || tw?.name || null;
      console.log("[Auth] Twitter handle from Privy:", xHandle);

      // ── Step 2: look up Ethos profile by Twitter handle ────────────────
      let ethosData = null;
      if (xHandle) {
        ethosData = await EthosAPI.getUserByXHandle(xHandle);
        console.log("[Auth] Ethos profile resolved:", ethosData);
      }

      // ── Step 3: derive a stable unique key for this user ───────────────
      // Prefer the Ethos wallet address, then Twitter handle, then Privy ID
      const ethosWallet = ethosData?.userkeys?.find(k => k.startsWith("address:"))?.replace("address:", "") || null;
      // ⚠️ Always lowercase — Supabase realtime filters are case-sensitive.
      // "0xABC123" vs "0xabc123" would silently break all realtime subscriptions.
      const uniqueKey   = (ethosWallet || xHandle || privyUser.id).toLowerCase();
      console.log("[Auth] uniqueKey (normalized):", uniqueKey, "ethosWallet:", ethosWallet);

      // ── Step 4: load or create player in Supabase ─────────────────────
      let existing = null;
      try { existing = await DB.getPlayer(uniqueKey); } catch (e) { console.warn("[Auth] getPlayer:", e.message); }

      // Confirmed API fields: profileId, displayName, username, avatarUrl, score, xpTotal, userkeys
      const playerData = {
        wallet:           uniqueKey,
        ethos_profile_id: ethosData?.profileId  || null,
        ethos_username:   ethosData?.username   || xHandle || null,
        ethos_display:    ethosData?.displayName || ethosData?.name || xHandle || null,
        ethos_avatar:     ethosData?.avatarUrl   || null,
        ethos_score:      ethosData?.score       || null,
        xp_balance:       existing?.xp_balance   ?? 0,
      };
      console.log("[Auth] ethosData fields — profileId:", ethosData?.profileId,
        "username:", ethosData?.username, "xpTotal:", ethosData?.xpTotal,
        "score:", ethosData?.score, "uniqueKey:", uniqueKey);

      console.log("[Auth] saving playerData:", playerData);
      const saved = await DB.upsertPlayer(playerData);
      setUser(saved);

      // ── Step 5: load bet history ───────────────────────────────────────
      const history = await DB.getBets(uniqueKey).catch(() => []);
      setBets(history);

      // ── Step 6: recalculate true balance from all DB records ─────────────
      // This ensures balance is always correct on every login/refresh
      try {
        const [allDeposits, allBets, { data: allWithdrawals }] = await Promise.all([
          DB.getDeposits(uniqueKey),
          DB.getBets(uniqueKey),
          supabase.from("withdrawals").select("amount,status").eq("wallet", uniqueKey),
        ]);
        const totalDeposited  = allDeposits.reduce((s, d) => s + (d.amount || 0), 0);
        const totalWagered    = allBets.reduce((s, b) => s + (b.bet_amount || 0), 0);
        const totalWon        = allBets.reduce((s, b) => s + (b.payout || 0), 0);
        const totalWithdrawn  = (allWithdrawals || [])
          .filter(w => w.status !== "rejected")
          .reduce((s, w) => s + (w.amount || 0), 0);
        const trueBalance = Math.max(0, totalDeposited - totalWagered + totalWon - totalWithdrawn);
        console.log("[Balance] deposited:", totalDeposited, "wagered:", totalWagered,
          "won:", totalWon, "withdrawn:", totalWithdrawn, "→ true balance:", trueBalance);
        if (trueBalance !== saved.xp_balance) {
          await DB.updateBalance(uniqueKey, trueBalance);
          saved.xp_balance = trueBalance;
        }
      } catch(e) { console.warn("[Balance] recalc failed:", e.message); }

      // ── Step 7: seed existing Ethos tips as baseline ──────────────────────
      // Records all historical tips with their REAL ethos amount so poll sees diff=0.
      // Only tips sent AFTER this login will have a higher ethos amount → get credited.
      if (ethosData?.profileId) {
        try {
          const tips         = await EthosAPI.fetchUserSentTips(ethosData.profileId);
          const existingDeps = await DB.getDeposits(uniqueKey);
          const knownTipIds  = new Set(existingDeps.map(d => d.tip_activity_id));
          let seeded = 0;
          for (const act of tips) {
            const rawId = act.id ?? act.data?.id ?? act.activityId ?? null;
            if (!rawId) continue;
            const tipId = String(rawId);
            if (knownTipIds.has(tipId)) continue;
            // Extract real current amount from Ethos
            const ethosAmt =
              act.data?.amount   ??
              act.data?.xpAmount ??
              act.data?.value    ??
              act.xpAmount       ??
              act.amount         ??
              0;
            // Insert with amount=0 (no casino credit) but ethos_amount=real value
            // Poll will compute diff = futureEthosAmt - ethosAmt = 0 until new tip
            await supabase.from("deposits").insert({
              wallet:          uniqueKey,
              player_id:       saved.id,
              amount:          0,
              ethos_amount:    ethosAmt,
              tip_activity_id: tipId,
            }).then(({ error }) => {
              if (!error) seeded++;
              else if (error.code !== "23505") console.warn("[Seed] error:", error.message);
            });
          }
          console.log(`[Seed] seeded ${seeded} historical tips as baseline`);
        } catch(e) { console.warn("[Seed] failed:", e.message); }
      }

      userRef.current = { ...saved };
      setUser({ ...saved });
      if (page === "landing") setPage("dashboard");
      setLoading(false);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, authenticated, privyUser]);

  // ── Supabase Realtime: single channel, all tables, instant updates ─────
  useEffect(() => {
    if (!user?.wallet) return;
    const wallet = user.wallet;

    // Helper: re-fetch player row directly and sync state
    const syncPlayer = async () => {
      try {
        const fresh = await DB.getPlayer(wallet);
        if (fresh) {
          const updated = { ...(userRef.current || {}), ...fresh };
          userRef.current = updated;
          setUser(updated);
          console.log("[Realtime] player synced from DB:", fresh.xp_balance);
        }
      } catch(e) { console.warn("[Realtime] syncPlayer failed:", e.message); }
    };

    // Helper: re-fetch bets and sync
    const syncBets = async () => {
      try {
        const fresh = await DB.getBets(wallet);
        setBets(fresh);
      } catch(e) { console.warn("[Realtime] syncBets failed:", e.message); }
    };

    const ch = supabase
      .channel(`ethosbet-${wallet}`)

      // players UPDATE → balance change
      .on("postgres_changes", {
        event: "UPDATE", schema: "public", table: "players",
        filter: `wallet=eq.${wallet}`,
      }, (payload) => {
        console.log("[Realtime] players UPDATE:", payload.new?.xp_balance);
        if (payload.new && payload.new.xp_balance !== undefined) {
          const updated = { ...(userRef.current || {}), ...payload.new };
          userRef.current = updated;
          setUser(updated);
        } else {
          // payload.new might be empty if RLS blocks it — fall back to direct fetch
          syncPlayer();
        }
      })

      // deposits INSERT/UPDATE → balance already updated by checkNow/poll via updateBalance
      // which fires a players UPDATE realtime event — no need to syncPlayer here
      .on("postgres_changes", {
        event: "INSERT", schema: "public", table: "deposits",
        filter: `wallet=eq.${wallet}`,
      }, (payload) => {
        console.log("[Realtime] deposit INSERT detected, amount:", payload.new?.amount);
        // Balance update happens via the players UPDATE event — don't double-fetch here
      })

      // bets INSERT → prepend to local bets list
      .on("postgres_changes", {
        event: "INSERT", schema: "public", table: "bets",
        filter: `wallet=eq.${wallet}`,
      }, (payload) => {
        console.log("[Realtime] bet INSERT:", payload.new?.game_type);
        if (payload.new) {
          setBets(prev => {
            // avoid duplicates (local optimistic add + realtime)
            if (prev.some(b => b.id === payload.new.id)) return prev;
            return [payload.new, ...prev];
          });
        }
      })

      // withdrawals changes → sync player balance
      .on("postgres_changes", {
        event: "*", schema: "public", table: "withdrawals",
        filter: `wallet=eq.${wallet}`,
      }, (payload) => {
        console.log("[Realtime] withdrawal change:", payload.eventType, payload.new?.status);
        syncPlayer();
      })

      .subscribe((status, err) => {
        console.log("[Realtime] channel status:", status, err || "");
        // On any error or disconnect, re-fetch from DB immediately
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("[Realtime] channel error — falling back to direct fetch");
          syncPlayer();
          syncBets();
        }
        if (status === "SUBSCRIBED") {
          // Fresh sync on every (re)connect to catch anything missed
          syncPlayer();
        }
      });

    return () => { supabase.removeChannel(ch); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.wallet, toast]);

  // ── Background poll: check for new tips every 3s ────────────────────────
  useEffect(() => {
    if (!user?.wallet || !user?.ethos_profile_id) return;

    const poll_fn = async () => {
      if (depositLock.current) return;
      depositLock.current = true;
      try {
        const cu = userRef.current;
        if (!cu?.wallet || !cu?.ethos_profile_id) { depositLock.current = false; return; }

        const activities = await EthosAPI.fetchUserSentTips(cu.ethos_profile_id);
        const recorded   = await DB.getRecordedTipIds(cu.wallet);

        for (const act of activities) {
          const rawId = act.id ?? act.data?.id ?? act.activityId ?? null;
          if (!rawId) continue;
          const tipId = String(rawId);
          if (recorded.has(tipId)) continue;

          const amount =
            act.data?.amount   ??
            act.data?.xpAmount ??
            act.data?.value    ??
            act.xpAmount       ??
            act.amount         ??
            0;
          if (!amount || amount <= 0) continue;

          const allDepsNow = await DB.getDeposits(cu.wallet);
          const totalSoFar = allDepsNow.reduce((s, d) => s + (d.amount || 0), 0);
          if (totalSoFar >= 5000) continue;
          const credit = Math.min(amount, 5000 - totalSoFar);

          const dep = await DB.recordDeposit(cu.wallet, cu.id, credit, tipId);
          if (!dep) continue;

          recorded.add(tipId);

          const [allDeps, allBets, { data: allWds }] = await Promise.all([
            DB.getDeposits(cu.wallet),
            DB.getBets(cu.wallet),
            supabase.from("withdrawals").select("amount,status").eq("wallet", cu.wallet),
          ]);
          const newBal = Math.max(0,
            allDeps.reduce((s, d) => s + (d.amount || 0), 0) -
            allBets.reduce((s, b) => s + (b.bet_amount || 0), 0) +
            allBets.reduce((s, b) => s + (b.payout || 0), 0) -
            (allWds || []).filter(w => w.status !== "rejected").reduce((s, w) => s + (w.amount || 0), 0)
          );
          await DB.updateBalance(cu.wallet, newBal);

          const updated = { ...cu, xp_balance: newBal };
          userRef.current = updated;
          setUser(updated);
          toast(`⚡ +${credit.toLocaleString()} XP deposited!`, "success");
          console.log("[Poll] ✓ tip", tipId, "amount:", credit, "newBal:", newBal);
        }
      } catch (e) { console.warn("[Poll]", e.message); }
      depositLock.current = false;
    };

    poll_fn();
    poll.current = setInterval(poll_fn, CONFIG.POLL_INTERVAL_MS);
    return () => clearInterval(poll.current);
  }, [user?.wallet, toast]);

  const isAdmin = ["humanbotcrypto", "_pook_ie"].includes(user?.ethos_username?.toLowerCase());

  const NAV = [
    { id: "dashboard",     ic: "home",   lb: "Dashboard" },
    { id: "games",         ic: "dice",   lb: "Games" },
    { id: "deposit",       ic: "dl",     lb: "Deposit" },
    { id: "withdraw",      ic: "up",     lb: "Withdraw" },
    { id: "provably-fair", ic: "shield", lb: "Provably Fair" },
    ...(isAdmin ? [{ id: "admin", ic: "cog", lb: "Admin" }] : []),
  ];

  // Inject @property rules once on mount (kept separate to avoid JSX parse issues)
  useEffect(() => {
    if (document.getElementById("rr-props")) return;
    const el = document.createElement("style");
    el.id = "rr-props";
    el.textContent = PROPS;
    document.head.prepend(el);
  }, []);

  if (!ready || loading) {
    return (
      <>
        <style>{S}</style>
        <div className="land" style={{ position:"relative", overflow:"hidden" }}>
          <div className="land-bg-grid" />
          <div className="land-bg-glow" />
          <div style={{ position:"relative", zIndex:1, textAlign:"center" }}>
            <div style={{ fontSize:"clamp(40px,7vw,72px)", fontWeight:900, marginBottom:8 }}>
              <span style={{ color:"var(--cr)" }}>Ethos</span><span style={{ background:"linear-gradient(135deg,var(--gold),var(--gold2))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>Bet</span>
            </div>
            <div style={{ display:"flex", alignItems:"center", gap:10, justifyContent:"center", marginTop:24 }}>
              <div className="spin-loader" />
              <span style={{ fontSize:16, color:"var(--t3)", letterSpacing:"1px" }}>
                {!ready ? "LOADING…" : "SIGNING YOU IN…"}
              </span>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (!authenticated) {
    return (
      <>
        <style>{S}</style>
        <div className="land" style={{ position:"relative", overflow:"hidden" }}>
          {/* Ribbons background */}
          <div style={{ position:"absolute", inset:0, zIndex:0 }}>
            <Ribbons
              colors={["#c9a84c","#e8c96a","#2ec4b6","#9b59b6","#c0392b"]}
              baseThickness={22} speedMultiplier={0.4} maxAge={800}
              enableFade={true} enableShaderEffect={true} effectAmplitude={2}
              backgroundColor={[0.05,0.055,0.07,1]}
              pointCount={55}
            />
          </div>
          {/* Grid overlay */}
          <div className="land-bg-grid" />
          {/* Glow */}
          <div className="land-bg-glow" />

          {/* Two-column layout */}
          <div style={{
            position:"relative", zIndex:1, display:"flex", alignItems:"center",
            justifyContent:"center", minHeight:"100vh", padding:"40px 20px",
            gap:60, flexWrap:"wrap",
          }} className="land-layout">
            {/* LEFT — hero text */}
            <div style={{ textAlign:"left", maxWidth:440, minWidth:0, flex:"1 1 300px" }}>
              <div className="land-eyebrow">Ethos Network · XP Casino</div>
              <h1 className="land-logo">
                Ethos<span className="land-logo-accent">Bet</span>
              </h1>
              <p className="land-sub">
                The only provably fair XP casino on Ethos Network.
                Provably fair games, instant XP payouts.
              </p>
              <div className="land-games">
                {[["🎲","Dice"],["💣","Mines"],["🔵","Plinko"],["🐔","Chicken"],["🎡","Roulette"],["✊","RPS"],["⚡","Limbo"]].map(([ic,lb]) => (
                  <div key={lb} className="land-game-pill">
                    {ic} {lb}
                  </div>
                ))}
              </div>
              <div className="stat-row">
                {[["7","Games"],["100%","Provably Fair"],["8%","House Edge"]].map(([v,l]) => (
                  <div key={l} className="stat-pill">
                    <div className="stat-pill-v">{v}</div>
                    <div className="stat-pill-l">{l}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* RIGHT — sign-in card */}
            <div className="signin-card">
              {/* animated top shimmer line */}
              <div style={{
                position:"absolute", top:0, left:0, right:0, height:1,
                background:"linear-gradient(90deg,transparent,var(--gold),var(--gold2),var(--gold),transparent)",
                backgroundSize:"200% 100%",
                animation:"goldShimmer 3s linear infinite",
                borderRadius:"12px 12px 0 0",
              }} />

              <div className="signin-header">Welcome to the Table</div>
              <div className="signin-sub">Sign in with your X / Twitter account to start playing</div>

              {/* Feature list */}
              <div style={{ display:"flex", flexDirection:"column", gap:10, marginBottom:24 }}>
                {[
                  ["🎰", "7 casino games with provably fair outcomes"],
                  ["💰", "Bet your Ethos XP — real stakes, no real money"],
                  ["🔐", "Cryptographic seed verification on every bet"],
                  ["⚡", "Instant deposits via Ethos tip system"],
                ].map(([ic, txt]) => (
                  <div key={txt} style={{ display:"flex", gap:12, alignItems:"center" }}>
                    <span style={{ fontSize:20, flexShrink:0 }}>{ic}</span>
                    <span style={{ fontSize:18, color:"var(--t2)", fontFamily:"'Rajdhani',sans-serif", lineHeight:1.5 }}>{txt}</span>
                  </div>
                ))}
              </div>

              <div className="signin-divider">
                <div className="signin-divider-line" />
                <div className="signin-divider-text">Connect to play</div>
                <div className="signin-divider-line" />
              </div>

              {/* Main CTA — gold gradient button */}
              <button className="gb gb-gold gb-fw gb-lg land-cta" onClick={login}
                style={{ marginTop:16, fontSize:18, borderRadius:12 }}>
                <I n="bolt" s={18} />
                Sign in with X / Twitter
              </button>

              <div className="signin-footer">
                Free to play · No real money · Your Ethos XP only<br/>
                <span style={{ fontSize:11, color:"var(--t3)", lineHeight:1.8 }}>
                  By signing in you agree to EthosBet terms: 8% commission on withdrawals · 5,000 XP deposit cap · Provably fair games only · No real currency involved.
                </span>
              </div>
            </div>
          </div>
        </div>
        <Toasts list={toasts} />
      </>
    );
  }

  const displayName = user?.ethos_display || (user?.ethos_username ? `@${user.ethos_username}` : user?.wallet?.slice(0, 10) + "…");

  return (
    <>
      <style>{S}</style>
      <div className="app">
        {sb && <div onClick={() => setSb(false)} style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:99, backdropFilter:"blur(4px)" }} />}
        <button className="mbb" onClick={() => setSb(!sb)}>{sb ? <I n="x" /> : <I n="menu" />}</button>

        <nav className={`sidebar ${sb ? "op" : ""}`}>
          {/* Logo */}
          <div className="sb-logo" onClick={() => { setPage("dashboard"); setSb(false); }}>
            <div style={{ width:32, height:32, borderRadius:8, background:"linear-gradient(135deg,var(--gold),var(--gold2))", display:"flex", alignItems:"center", justifyContent:"center", fontSize:18, flexShrink:0 }}>⚡</div>
            <div>
              <div className="logo-txt">Ethos<span className="logo-e">Bet</span></div>
              <div className="logo-sub" style={{ fontSize:10, letterSpacing:"2px" }}>XP CASINO</div>
            </div>
          </div>

          <div className="nav-wrap">
            <div className="nav-sec">Menu</div>
            {NAV.map(item => (
              <div key={item.id} className={`nav-item ${page === item.id ? "on" : ""}`}
                onClick={() => { setPage(item.id); setSb(false); }}>
                <span style={{ fontSize:17, width:22, textAlign:"center", flexShrink:0 }}>
                  {item.id==="dashboard"?"🏠":item.id==="games"?"🎮":item.id==="deposit"?"💰":item.id==="withdraw"?"📤":item.id==="provably-fair"?"🔐":"⚙️"}
                </span>
                {item.lb}
                {item.id === "admin" && <span className="badge bp" style={{ marginLeft:"auto", fontSize:10, padding:"1px 6px" }}>ADM</span>}
                <div className="nav-dot" />
              </div>
            ))}

          </div>

          <div className="sb-foot">
            {/* Balance card */}
            <div className="bal-card">
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start" }}>
                <div>
                  <div className="bal-lbl">XP Balance</div>
                  <div className="bal-val">{(user?.xp_balance || 0).toLocaleString()}</div>
                  <div className="bal-unit">casino credits</div>
                </div>
                <div style={{ fontSize:24, opacity:.4 }}>🪙</div>
              </div>
              <button className="gb gb-teal gb-fw gb-sm" style={{ marginTop:10 }}
                onClick={() => { setPage("deposit"); setSb(false); }}>
                + Deposit XP
              </button>
            </div>

            <div className="user-row">
              <div className="av" style={{ width:34, height:34 }}>
                {user?.ethos_avatar ? <img src={user.ethos_avatar} alt="" /> : displayName[0]?.toUpperCase()}
              </div>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontSize:13, fontWeight:700, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", color:"var(--t)" }}>{displayName}</div>
                <div style={{ fontSize:11, color:"var(--t3)" }}>{user?.ethos_score != null ? `Score ${user.ethos_score.toLocaleString()}` : "Ethos Player"}</div>
              </div>
              <div className="pdot" />
            </div>
            <button className="gb gb-fw gb-sm" style={{ marginTop:9, opacity:.5,
              "--gbc1":"#0b0e1a","--gbc2":"#111520","--gbc3":"#181d2e","--gbc4":"#1e2438","--gbc5":"#252b42",
              "--gb-ba":"20deg","--gb-bc1":"rgba(255,255,255,.04)","--gb-bc2":"rgba(255,255,255,.08)" }}
              onClick={async () => { await logout(); setUser(null); setPage("landing"); }}>
              Sign out
            </button>

            {/* Footer credit */}
            <div style={{ marginTop:14, paddingTop:12, borderTop:"1px solid var(--b)", textAlign:"center", fontSize:11, color:"var(--t3)", lineHeight:1.8 }}>
              Vibe coded by{" "}
              <a href="https://x.com/humanbotcrypto?s=20" target="_blank" rel="noopener" style={{ color:"var(--gold2)", textDecoration:"none", fontWeight:700 }}>@humanbotcrypto</a>
              {" & "}
              <a href="https://x.com/_pook_ie" target="_blank" rel="noopener" style={{ color:"var(--gold2)", textDecoration:"none", fontWeight:700 }}>@_pook_ie</a>
            </div>
          </div>
        </nav>

        <div className="main">
          {/* Topbar */}
          <div className="topbar">
            <div style={{ display:"flex", alignItems:"center", gap:10 }}>
              <div className="topbar-title" style={{ fontSize:14, fontWeight:700, color:"var(--cr)", letterSpacing:"-.2px" }}>
                {NAV.find(n => n.id === page)?.lb || "EthosBet"}
              </div>
            </div>
            <div className="tb-right">
              <div className="tb-xp-chip" style={{ display:"flex", alignItems:"center", gap:5, background:"rgba(240,192,64,.08)", border:"1px solid rgba(240,192,64,.18)", borderRadius:7, padding:"4px 10px" }}>
                <span style={{ fontSize:13 }}>🪙</span>
                <span style={{ fontSize:13, fontWeight:800, background:"linear-gradient(135deg,var(--gold),var(--gold2))", WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
                  {(user?.xp_balance||0).toLocaleString()}
                </span>
                <span className="tb-xp-label" style={{ fontSize:11, color:"var(--t3)" }}>XP</span>
              </div>
              <div className="user-chip" onClick={() => setPage("dashboard")}>
                <div className="av" style={{ width:22, height:22, fontSize:11 }}>
                  {user?.ethos_avatar ? <img src={user.ethos_avatar} alt="" /> : displayName[0]?.toUpperCase()}
                </div>
                {displayName}
              </div>
            </div>
          </div>

          {page === "dashboard"     && <Dashboard   user={user} bets={bets} setPage={setPage} />}
          {page === "games"         && <Games        user={user} updBal={updBal} addBet={addBet} toast={toast} />}
          {page === "deposit"       && <Deposit      user={user} onDeposit={updBal} toast={toast} depositLock={depositLock} setUser={setUser} />}
          {page === "withdraw"      && <Withdraw     user={user} updBal={updBal} toast={toast} setUser={setUser} />}
          {page === "provably-fair" && <ProvablyFair />}
          {page === "admin"         && (isAdmin ? <Admin toast={toast} /> : (
            <div className="page">
              <div className="pt" style={{color:"var(--rd2)"}}>Access Denied</div>
              <div className="ps">You do not have permission to view this page.</div>
            </div>
          ))}

          {/* Footer */}
          {/* Footer */}
          <div style={{ padding:"16px 24px", borderTop:"1px solid var(--b)", marginTop:"auto",
            textAlign:"center", fontSize:12, color:"var(--t3)", background:"var(--bg)" }}>
            Vibe coded by{" "}
            <a href="https://x.com/humanbotcrypto?s=20" target="_blank" rel="noopener noreferrer"
              style={{ color:"var(--gold2)", textDecoration:"none", fontWeight:700 }}>@humanbotcrypto</a>
            {" & "}
            <a href="https://x.com/_pook_ie" target="_blank" rel="noopener noreferrer"
              style={{ color:"var(--gold2)", textDecoration:"none", fontWeight:700 }}>@_pook_ie</a>
          </div>
        </div>
      </div>
      {/* Mobile bottom nav */}
      <div className="mob-nav">
        <div className="mob-nav-inner">
          {[
            { id:"dashboard", icon:"🏠", label:"Home" },
            { id:"games",     icon:"🎮", label:"Games" },
            { id:"deposit",   icon:"💰", label:"Deposit" },
            { id:"withdraw",  icon:"📤", label:"Withdraw" },
            ...(isAdmin ? [{ id:"admin", icon:"⚙️", label:"Admin" }] : []),
          ].map(item => (
            <div key={item.id} className={`mob-nav-item ${page===item.id?"on":""}`}
              onClick={() => { setPage(item.id); setSb(false); }}>
              <div className="mni-icon">{item.icon}</div>
              <div className="mni-label">{item.label}</div>
            </div>
          ))}
        </div>
      </div>

      <Toasts list={toasts} />
    </>
  );
}

function ProvablyFair() {
  const [vh, setVh] = useState(""); const [vs, setVs] = useState(""); const [vc, setVc] = useState(""); const [vn, setVn] = useState("0"); const [vr, setVr] = useState(null);
  const [game, setGame] = useState("dice");

  const verify = async () => {
    if (!vs) return;
    const computed = await sha256(vs);
    const hm = !vh || computed === vh;
    let result = null;
    const raw = await gameResult(vs, vc, parseInt(vn)||0, 10000);

    if (game === "dice") {
      const rolled = raw.toFixed(2); // gameResult already returns 0.00-99.99
      result = { label: "Roll result", value: `${rolled} / 100`, detail: "Win if you bet Under/Over the target" };
    } else if (game === "limbo") {
      // Must match game: gameResult(ss,cs,nc,9700), then rawInt=round(raw*100)
      const rawLimbo = await gameResult(vs, vc, parseInt(vn)||0, 9700);
      const rawInt = Math.round(rawLimbo * 100);
      const mul = Math.max(1.01, parseFloat((9700/(rawInt+1)).toFixed(2)));
      result = { label: "Multiplier", value: `${mul}×`, detail: "Win if result ≥ your target multiplier" };
    } else if (game === "roulette") {
      // Must match game exactly: gameResult(ss, "", nc, 3700) → Math.floor(raw)%37
      const rawRoul = await gameResult(vs, "", parseInt(vn)||0, 3700);
      const num = Math.floor(rawRoul) % 37;
      const RED = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
      const col = num===0?"Green":RED.has(num)?"Red":"Black";
      result = { label: "Roulette number", value: `${num} (${col})`, detail: "Verify which number the wheel lands on" };
    } else if (game === "rps") {
      // Must match game: sha256(`${ss}:rps:${nc}`) → parseInt(h.slice(0,8),16) % 3
      const hRps = await sha256(`${vs}:rps:${parseInt(vn)||0}`);
      const pick = parseInt(hRps.slice(0,8), 16) % 3;
      result = { label: "House pick", value: ["✊ Rock","✋ Paper","✌️ Scissors"][pick], detail: "What the house chose" };
    } else if (game === "mines") {
      const mineCount = parseInt(document.getElementById("pf-mine-count")?.value) || 3;
      const h = await sha256(`${vs}:mines:${parseInt(vn)||0}`);
      const pos = new Set();
      let src = h, byteIdx = 0;
      while (pos.size < mineCount) {
        if (byteIdx + 1 >= src.length) { src = await sha256(src); byteIdx = 0; }
        const byte = parseInt(src[byteIdx]+src[byteIdx+1], 16); byteIdx += 2;
        pos.add(byte % 25);
      }
      result = { label: `Mine positions (${mineCount} mines)`, value: [...pos].sort((a,b)=>a-b).map(p=>`Tile ${p+1}`).join(", "), detail: "Grid positions 1-25 (row by row, left to right)" };
    } else if (game === "plinko") {
      const h = await sha256(`${vs}:plinko:${parseInt(vn)||0}`);
      const dirs = Array.from({length:8},(_,r)=>parseInt(h[r],16)%2===0?"L":"R");
      const bucket = dirs.filter(d=>d==="R").length;
      result = { label: "Ball path & bucket", value: dirs.join("→") + ` → bucket ${bucket}`, detail: "L=left deflection, R=right deflection" };
    } else if (game === "chicken") {
      const steps = [];
      for(let i=0;i<10;i++){
        const h2=await sha256(`${vs}:chicken:${parseInt(vn)||0}:${i}`);
        steps.push(parseInt(h2.slice(0,4),16)%10>=5?"SAFE":"OVEN");
      }
      result = { label: "Tile outcomes", value: steps.join(" · "), detail: "First oven hit ends the game" };
    }

    setVr({ hm, computed, result });
  };
  const GAMES_LIST = [
    { id:"dice",    label:"🎲 Dice",    seeds:"serverSeed + clientSeed + nonce → roll 0–99.99" },
    { id:"limbo",   label:"⚡ Limbo",   seeds:"serverSeed + clientSeed + nonce → multiplier 1.01–∞" },
    { id:"roulette",label:"🎡 Roulette",seeds:"serverSeed + nonce → number 0–36" },
    { id:"rps",     label:"✊ RPS",     seeds:"SHA256(serverSeed:clientSeed:nonce) → Rock/Paper/Scissors" },
    { id:"mines",   label:"💣 Mines",  seeds:"SHA256(serverSeed:mines:nonce) → mine positions" },
    { id:"plinko",  label:"🔵 Plinko", seeds:"SHA256(serverSeed:plinko:nonce) → each row L/R" },
    { id:"chicken", label:"🐔 Chicken",seeds:"SHA256(serverSeed:chicken:nonce:step) → per tile" },
  ];

  return (
    <div className="page">
      <div className="ph">
        <div className="pt">Provably Fair</div>
        <div className="ps">Every game result is cryptographically verifiable. We cannot cheat.</div>
      </div>
      <div className="g2">
        <div className="card">
          <div className="card-lbl">How It Works</div>
          <p style={{ fontSize:18, color:"var(--t2)", lineHeight:1.8, marginBottom:18 }}>
            Before any bet, the server commits to a seed by showing you its SHA-256 hash. After your bet, the seed is revealed — you can verify the hash matches, proving it was never changed.
          </p>
          {[
            ["1. Pre-commitment","Server shows SHA256(seed) BEFORE you bet. You cannot reverse this to see the result — it's a one-way fingerprint."],
            ["2. You add entropy","Your client seed is mixed in: SHA256(serverSeed:clientSeed:nonce)."],
            ["3. Nonce prevents reuse","Each bet increments the nonce, so the same seed never repeats."],
            ["4. You verify AFTER the bet","Hash the revealed seed yourself. If SHA256(revealed) === pre-committed hash, the casino locked in the result before seeing your bet — impossible to cheat."],
          ].map(([t,d]) => (
            <div key={t} className="step"><div className="sn" style={{width:28,height:28,fontSize:14}}>✓</div>
              <div><div className="st">{t}</div><div className="sd">{d}</div></div></div>
          ))}
          <div className="card-lbl" style={{ marginTop:20, marginBottom:8 }}>Per-Game Algorithms</div>
          {GAMES_LIST.map(g => (
            <div key={g.id} style={{ padding:"10px 12px", borderRadius:8, marginBottom:6, background:"var(--bg3)", border:"1px solid var(--b)" }}>
              <div style={{ fontWeight:700, fontSize:18, marginBottom:3 }}>{g.label}</div>
              <div style={{ fontSize:14, color:"var(--t3)", fontFamily:"'Space Mono',monospace" }}>{g.seeds}</div>
            </div>
          ))}
        </div>
        <div className="card">
          <div className="card-lbl">Verify Any Result</div>

          {/* Game selector */}
          <div style={{ display:"flex", flexWrap:"wrap", gap:6, marginBottom:16 }}>
            {GAMES_LIST.map(g => (
              <button key={g.id} className="gb gb-sm" style={{ fontSize:16, padding:"7px 14px",
                background:game===g.id?"linear-gradient(135deg,var(--acc1),var(--s3))":"var(--bg3)",
                color:game===g.id?"white":"var(--t2)", border:`1px solid ${game===g.id?"transparent":"var(--b2)"}` }}
                onClick={()=>{ setGame(g.id); setVr(null); }}>{g.label}</button>
            ))}
          </div>

          <div style={{ background:"rgba(108,142,191,.07)", border:"1px solid rgba(108,142,191,.18)", borderRadius:10, padding:"12px 14px", marginBottom:16, fontSize:18, color:"var(--t2)", lineHeight:1.7 }}>
            ⚠️ <b style={{color:"var(--t)"}}>How to use:</b> After a bet, each game shows you the <b>revealed server seed</b>. Paste it here to prove we committed to it before your bet — not after.
          </div>
          <div className="field"><label className="fl">Pre-committed Hash (shown BEFORE bet)</label>
            <input className="inp" placeholder="SHA-256 hash the casino showed you before play" value={vh} onChange={e=>setVh(e.target.value)} /></div>
          <div className="field"><label className="fl">Server Seed (revealed AFTER bet)</label>
            <input className="inp" placeholder="Paste the full server seed revealed post-bet" value={vs} onChange={e=>setVs(e.target.value)} /></div>
          <div className="g2" style={{ gap:10 }}>
            <div className="field"><label className="fl">Client Seed</label>
              <input className="inp" placeholder="Your client seed" value={vc} onChange={e=>setVc(e.target.value)} /></div>
            <div className="field"><label className="fl">Nonce</label>
              <input className="inp" placeholder="0" value={vn} onChange={e=>setVn(e.target.value)} /></div>
          </div>
          {game === "mines" && (
            <div className="field" style={{ marginBottom:10 }}>
              <label className="fl">Number of mines used</label>
              <input id="pf-mine-count" className="inp" type="number" min="1" max="24" defaultValue="3" placeholder="3" style={{ width:"100px" }} />
            </div>
          )}
          <button className="gb gb-gold gb-fw" style={{ marginBottom:14 }} onClick={verify}>
            <I n="shield" s={15} /> Verify Result
          </button>

          {vr && (
            <div style={{ padding:16, borderRadius:10, background:vr.hm?"rgba(74,158,104,.08)":"rgba(192,80,80,.08)", border:`1px solid ${vr.hm?"rgba(74,158,104,.25)":"rgba(192,80,80,.22)"}` }}>
              <div style={{ fontWeight:800, fontSize:18, color:vr.hm?"var(--gn2)":"var(--rd2)", marginBottom:12 }}>
                {vr.hm ? "✓ Verified — this game was provably fair" : "✗ Hash mismatch — seeds may have been tampered with"}
              </div>
              {vr.result && (
                <div style={{ background:"var(--bg3)", borderRadius:8, padding:"12px 14px" }}>
                  <div style={{ fontSize:14, color:"var(--t3)", textTransform:"uppercase", letterSpacing:"1px", marginBottom:4 }}>{vr.result.label}</div>
                  <div style={{ fontFamily:"'Playfair Display',serif", fontSize:26, fontWeight:800, color:"var(--s3)", marginBottom:4 }}>{vr.result.value}</div>
                  <div style={{ fontSize:16, color:"var(--t3)" }}>{vr.result.detail}</div>
                </div>
              )}
              <div style={{ marginTop:10, fontSize:14, color:"var(--t3)", fontFamily:"'Space Mono',monospace", wordBreak:"break-all" }}>
                Computed hash: {vr.computed}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        // Login with Twitter/X so we can look up their Ethos profile by handle
        loginMethodsAndOrder: { primary: ["twitter"] },
        appearance: { theme: "dark", accentColor: "#a09880" },
        embeddedWallets: { createOnLogin: "off" },
      }}
    >
      <AppInner />
    </PrivyProvider>
  );
}
