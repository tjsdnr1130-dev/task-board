// 온라인 라이어 게임 (업무 화면 위장)
// - 중계: ntfy.sh 의 비밀 토픽 (방 번호 = 추측 불가능한 무작위 문자열)
// - 보안: 참가자마다 브라우저에서 ECDH 키를 만들고, 요청자(방장)가
//   각자의 제시어를 그 사람의 키로만 풀리게 AES-GCM 으로 암호화해 보낸다.
//   다른 사람 화면에서는 남의 배정 항목을 풀 수 없고, 누가 라이어인지도 알 수 없다.
const RELAY = "https://ntfy.sh/";
const CATS = Object.keys(CATEGORIES);
const SITE = location.origin + location.pathname;
const $ = id => document.getElementById(id);
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const randInt = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const room = new URLSearchParams(location.search).get("r");
const KEY = "wr2_" + room;
let me = null;       // { id, name, priv(jwk), pub(jwk), host?, hostState? }
let roster = [];     // [{id, name}]
let round = null;    // 내가 받은 최신 회차
let seen = {};       // id -> 확인한 회차
let lastReveal = 0;

// ---------- 암호 ----------
async function genKeys() {
  const k = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
  return { priv: await crypto.subtle.exportKey("jwk", k.privateKey), pub: await crypto.subtle.exportKey("jwk", k.publicKey) };
}
async function shared(privJwk, pubJwk) {
  const priv = await crypto.subtle.importKey("jwk", privJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey"]);
  const pub = await crypto.subtle.importKey("jwk", pubJwk, { name: "ECDH", namedCurve: "P-256" }, false, []);
  return crypto.subtle.deriveKey({ name: "ECDH", public: pub }, priv, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(key, text) {
  const pad = new Uint8Array(96); // 바이트 길이 고정: 암호문 길이로 라이어가 드러나지 않게
  pad.set(enc.encode(text).slice(0, 96));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, pad);
  return b64(iv) + "." + b64(ct);
}
async function open(key, box) {
  const [iv, ct] = box.split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(ct));
  return dec.decode(pt).replace(/\u0000+$/, "");
}

// ---------- 중계 ----------
async function send(msg) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(RELAY + "wr2-" + room, { method: "POST", body: JSON.stringify(msg) });
      if (r.ok) return true;
    } catch (e) {}
    await new Promise(r => setTimeout(r, 1500));
  }
  alert("전송에 실패했습니다. 잠시 후 다시 시도해 주세요.");
  return false;
}
function listen() {
  const es = new EventSource(RELAY + "wr2-" + room + "/sse?since=all");
  es.onopen = () => $("conn").textContent = "실시간 연결됨";
  es.onerror = () => $("conn").textContent = "재연결 중…";
  es.onmessage = e => {
    try { const d = JSON.parse(e.data); if (d.event === "message") handle(JSON.parse(d.message)); } catch (err) {}
  };
}

// ---------- 메시지 처리 ----------
const queue = [];
let busy = false;
function handle(m) { queue.push(m); if (!busy) drain(); }
async function drain() {
  busy = true;
  while (queue.length) { try { await process(queue.shift()); } catch (e) { console.warn(e); } }
  busy = false;
}
async function process(m) {
  if (m.t === "join" && me.host) {
    const hs = me.hostState;
    if (!hs.players.find(p => p.id === m.id) && hs.players.length < 10) {
      hs.players.push({ id: m.id, name: m.name, pub: m.pub });
      save();
      await send({ t: "roster", list: hs.players.map(p => ({ id: p.id, name: p.name })) });
    }
  }
  if (m.t === "roster") { roster = m.list; renderRoster(); }
  if (m.t === "round") {
    const mine = m.items[me.id];
    if (!mine) { round = { r: m.r, missing: true, cat: m.cat, first: m.first }; renderRound(); return; }
    const key = await shared(me.priv, m.hostPub);
    const item = await open(key, mine);
    round = { r: m.r, cat: m.cat, mode: m.mode, first: m.first, item };
    $("resultPanel").classList.add("hide");
    renderRound();
  }
  if (m.t === "seen") { seen[m.id] = Math.max(seen[m.id] || 0, m.r); renderRoster(); }
  if (m.t === "reveal") {
    lastReveal = Math.max(lastReveal, m.r);
    $("resultRound").textContent = m.r + "회차";
    $("rLiar").textContent = m.liar;
    $("rWord").textContent = m.word;
    $("rFoolRow").classList.toggle("hide", !m.fool);
    $("rFool").textContent = m.fool || "";
    $("resultPanel").classList.remove("hide");
    if (me.host) $("revealBtn").disabled = true;
  }
}

// ---------- 화면 ----------
function renderRoster() {
  const r = round ? round.r : 0;
  $("roster").innerHTML = roster.length ? roster.map((p, i) => {
    const st = !r ? '<span class="st wait">대기</span>'
      : (seen[p.id] || 0) >= r ? '<span class="st ok">확인 완료</span>' : '<span class="st wait">미확인</span>';
    return `<tr><td>${i + 1}</td><td>${esc(p.name)}${p.id === me.id ? " (본인)" : ""}</td><td>${st}</td></tr>`;
  }).join("") : '<tr><td colspan="3">참여자 없음</td></tr>';
}
function renderRound() {
  $("roundNo").textContent = round.r + "회차";
  $("dCat").textContent = round.cat;
  $("dFirst").textContent = round.first + " 담당자부터 순서대로 의견 공유";
  if (round.missing) { $("dItemCell").innerHTML = '<span class="st wait">이번 회차 미포함 (다음 회차부터 배정)</span>'; return; }
  $("dItemCell").innerHTML = '<span class="mask" id="dMask">내용 보기</span><span class="val hide" id="dItem"></span>';
  $("dItem").textContent = round.item === "\u0001" ? "※ 미배정 (확인 필요)" : round.item;
  if (round.item === "\u0001") $("dItem").style.color = "#b3261e";
  $("dMask").onclick = () => {
    $("dMask").classList.add("hide"); $("dItem").classList.remove("hide");
    if ((seen[me.id] || 0) < round.r) { seen[me.id] = round.r; send({ t: "seen", id: me.id, r: round.r }); renderRoster(); }
  };
  $("dItem").onclick = hideItem;
  renderRoster();
}
function hideItem() { if ($("dItem")) { $("dItem").classList.add("hide"); $("dMask").classList.remove("hide"); } }
document.addEventListener("keydown", e => { if (e.key === "Escape") hideItem(); });

function showRoom() {
  $("secCreate").classList.add("hide"); $("secJoin").classList.add("hide"); $("secRoom").classList.remove("hide");
  $("pageTitle").textContent = "업무 배정 현황";
  $("userName").textContent = me.name;
  $("dNo").textContent = "WR-" + room.toUpperCase();
  $("hostPanel").classList.toggle("hide", !me.host);
  $("sharePanel").classList.toggle("hide", !me.host);
  if (me.host) {
    $("shareMsg").textContent = `[업무 배정 안내]\n요청번호: WR-${room.toUpperCase()}\n아래 링크에서 참여 등록 후 본인 배정 항목을 확인 바랍니다.\n${SITE}?r=${room}`;
    $("hCat").innerHTML = '<option value="-1">전체 (임의 배정)</option>' + CATS.map((c, i) => `<option value="${i}">${c}</option>`).join("");
    if (me.hostState.lastRound) $("revealBtn").disabled = false;
  }
  listen();
}
function save() { localStorage.setItem(KEY, JSON.stringify(me)); }

// ---------- 방장 ----------
async function createRoom() {
  const name = $("cName").value.trim();
  if (!name) { $("cErr").textContent = "이름을 입력해 주세요."; return; }
  const newRoom = rid(12);
  const k = await genKeys();
  const id = rid(8);
  const host = { id, name, ...k, host: true, hostState: { players: [{ id, name, pub: k.pub }], round: 0 } };
  localStorage.setItem("wr2_" + newRoom, JSON.stringify(host));
  location.href = SITE + "?r=" + newRoom;
}
// 첫 접속 시 방장 자신의 참여 명단을 올림
async function hostBoot() {
  await send({ t: "roster", list: me.hostState.players.map(p => ({ id: p.id, name: p.name })) });
}

async function hostStart() {
  const hs = me.hostState, players = hs.players;
  if (players.length < 3) { $("hErr").textContent = "담당자가 3명 이상 참여해야 배정할 수 있습니다."; return; }
  $("hErr").textContent = "";
  $("startBtn").disabled = true;
  const mode = document.querySelector("input[name=mode]:checked").value;
  let ci = Number($("hCat").value); if (ci < 0) ci = randInt(CATS.length);
  const cat = CATS[ci], words = CATEGORIES[cat];
  hs.used = hs.used || {};
  let pool = words.filter(w => !(hs.used[cat] || []).includes(w));
  if (pool.length < 2) { hs.used[cat] = []; pool = words.slice(); }
  const word = pool[randInt(pool.length)];
  const others = words.filter(w => w !== word);
  const fool = others[randInt(others.length)];
  hs.used[cat] = [...(hs.used[cat] || []), word];
  const liar = randInt(players.length), first = randInt(players.length);
  const items = {};
  for (let i = 0; i < players.length; i++) {
    const key = await shared(me.priv, players[i].pub);
    const text = i !== liar ? word : mode === "fool" ? fool : "\u0001";
    items[players[i].id] = await seal(key, text);
  }
  const r = (hs.round || 0) + 1;
  // 결과(라이어·제시어)는 방장 브라우저에만 보관, 화면에는 공개 전까지 표시하지 않음
  hs.round = r;
  hs.lastRound = { r, liar: players[liar].name, word, fool: mode === "fool" ? fool : "" };
  save();
  const ok = await send({ t: "round", r, cat, mode, first: players[first].name, hostPub: me.pub, items });
  $("startBtn").disabled = false;
  if (ok) { $("startBtn").textContent = "다음 회차 배정"; $("revealBtn").disabled = false; }
}
async function hostReveal() {
  const lr = me.hostState.lastRound;
  if (!lr || !confirm("검토 결과를 모든 담당자에게 공개합니다. 의견 공유와 투표가 끝났나요?")) return;
  await send({ t: "reveal", ...lr });
}
function copyShare() {
  navigator.clipboard.writeText($("shareMsg").textContent).then(() => {
    $("copyBtn").textContent = "복사됨"; setTimeout(() => $("copyBtn").textContent = "복사", 1500);
  });
}

// ---------- 참가자 ----------
async function joinRoom() {
  const name = $("jName").value.trim();
  if (!name) { $("jErr").textContent = "이름을 입력해 주세요."; return; }
  const k = await genKeys();
  me = { id: rid(8), name, ...k };
  save();
  if (await send({ t: "join", id: me.id, name, pub: me.pub })) showRoom();
}

// ---------- 시작 ----------
(async () => {
  if (!crypto.subtle) { document.body.innerHTML = "이 브라우저는 지원되지 않습니다."; return; }
  if (!room) { $("secCreate").classList.remove("hide"); return; }
  me = JSON.parse(localStorage.getItem(KEY) || "null");
  if (me) { showRoom(); if (me.host) hostBoot(); }
  else { $("pageTitle").textContent = "업무 배정 참여 등록"; $("joinNo").textContent = "요청번호 WR-" + room.toUpperCase(); $("secJoin").classList.remove("hide"); }
})();
