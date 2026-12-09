// 서버 없이 동작: 요청번호 하나에 인원·모드·분류·시드가 모두 들어 있어서
// 같은 번호를 입력한 모든 사람의 화면이 같은 결과를 계산한다.
const CATS = Object.keys(CATEGORIES);
const SITE = location.origin + location.pathname;
const $ = id => document.getElementById(id);

function rng(seed) { // mulberry32
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// ---- 요청번호 인코딩: WR-<본문><검증문자>-<회차>
function encode(seed, cat, players, mode) {
  const v = ((seed * CATS.length + cat) * 8 + (players - 3)) * 2 + mode;
  const body = v.toString(36).toUpperCase().padStart(6, "0");
  return body + check(body);
}
function check(body) {
  let s = 0;
  for (let i = 0; i < body.length; i++) s += parseInt(body[i], 36) * (i + 3);
  return (s % 36).toString(36).toUpperCase();
}
function decode(code) {
  const m = code.trim().toUpperCase().match(/^(?:WR-)?([0-9A-Z]{6,})([0-9A-Z])-(\d{1,3})$/);
  if (!m || check(m[1]) !== m[2]) return null;
  let v = parseInt(m[1], 36);
  const mode = v % 2; v = Math.floor(v / 2);
  const players = v % 8 + 3; v = Math.floor(v / 8);
  const cat = v % CATS.length; const seed = Math.floor(v / CATS.length);
  return { seed, cat, players, mode, round: Number(m[3]), body: m[1] + m[2] };
}

// ---- 회차별 결과
function roundOf(g) {
  const words = CATEGORIES[CATS[g.cat]].slice();
  const r1 = rng(g.seed);
  for (let i = words.length - 1; i > 0; i--) { const j = Math.floor(r1() * (i + 1)); [words[i], words[j]] = [words[j], words[i]]; }
  const n = words.length, k = (g.round - 1) % n;
  const word = words[k];
  let fool = words[(k + Math.floor(n / 2)) % n];
  if (fool === word) fool = words[(k + 1) % n];
  const r2 = rng(g.seed * 1000 + g.round);
  return { word, fool, liar: Math.floor(r2() * g.players) + 1, first: Math.floor(r2() * g.players) + 1 };
}

// ---- 화면 전환
function go(id) {
  $("view").classList.toggle("hide", id !== "view");
  $("new").classList.toggle("hide", id !== "new");
  $("menuView").classList.toggle("on", id === "view");
  $("menuNew").classList.toggle("on", id === "new");
}

// ---- 등록 화면
for (let i = 3; i <= 10; i++) $("nPlayers").add(new Option(i, i, i === 5, i === 5));
$("nCat").add(new Option("전체 (임의 배정)", "-1"));
CATS.forEach((c, i) => $("nCat").add(new Option(c, i)));
for (let i = 1; i <= 10; i++) $("qSeat").add(new Option(i + "번", i));

function createReq() {
  const players = Number($("nPlayers").value);
  const mode = Number(document.querySelector("input[name=mode]:checked").value);
  let cat = Number($("nCat").value);
  if (cat < 0) cat = Math.floor(Math.random() * CATS.length);
  const seed = Math.floor(Math.random() * 1048576);
  const code = "WR-" + encode(seed, cat, players, mode) + "-01";
  const names = $("nNames").value.split("\n").map(s => s.trim()).filter(Boolean);
  let list = "";
  if (names.length) list = "\n담당자 번호:\n" + names.slice(0, players).map((n, i) => `  ${i + 1}번 ${n}`).join("\n");
  $("msg").textContent =
`[업무 배정 안내]
요청번호: ${code}
조회: ${SITE}
본인 담당자 번호로 조회 후 배정 항목을 확인 바랍니다. (1~${players}번)${list}`;
  $("created").classList.remove("hide");
  $("qNo").value = code;
}
function copyMsg() {
  navigator.clipboard.writeText($("msg").textContent).then(() => {
    $("copyBtn").textContent = "복사됨"; setTimeout(() => $("copyBtn").textContent = "복사", 1500);
  });
}
function goMine() { go("view"); $("qSeat").focus(); }

// ---- 조회 화면
let cur = null;
function lookup() {
  $("qErr").textContent = "";
  const g = decode($("qNo").value), seat = Number($("qSeat").value);
  if (!g) { $("qErr").textContent = "요청번호를 확인해 주세요."; return; }
  if (!seat) { $("qErr").textContent = "담당자 번호를 선택해 주세요."; return; }
  if (seat > g.players) { $("qErr").textContent = `이 요청의 담당자 번호는 1~${g.players}번입니다.`; return; }
  cur = { g, seat, r: roundOf(g) };
  localStorage.setItem("wr_last", JSON.stringify({ no: $("qNo").value, seat }));
  const code = `WR-${g.body}-${String(g.round).padStart(2, "0")}`;
  $("qNo").value = code;
  $("dNo").textContent = code + ` (${g.round}회차)`;
  $("dCat").textContent = CATS[g.cat] + (g.mode ? " / 특수" : " / 일반");
  $("dSeat").textContent = seat + "번";
  $("dFirst").textContent = `${cur.r.first}번 담당자부터 순서대로 의견 공유`;
  const isLiar = seat === cur.r.liar;
  let item, state;
  if (isLiar && !g.mode) { item = "※ 미배정 (확인 필요)"; state = '<span class="st chk">재확인 대상</span>'; }
  else { item = isLiar ? cur.r.fool : cur.r.word; state = '<span class="st ok">배정 완료</span>'; }
  $("dItem").textContent = item;
  $("dItem").dataset.state = state;
  $("dState").innerHTML = '<span class="st wait">확인 전</span>';
  hideItem();
  $("detail").classList.remove("hide");
  $("result").classList.add("hide");
}
function hideItem() { $("dItem").classList.add("hide"); $("dMask").classList.remove("hide"); }
function toggleItem() {
  const hidden = $("dItem").classList.contains("hide");
  if (hidden) { $("dItem").classList.remove("hide"); $("dMask").classList.add("hide"); $("dState").innerHTML = $("dItem").dataset.state; }
  else hideItem();
}
$("dItem").onclick = hideItem;
document.addEventListener("keydown", e => { if (e.key === "Escape") hideItem(); if (e.key === "Enter" && e.target.id === "qNo") lookup(); });

function nextRound() {
  if (!cur) return;
  const g = cur.g;
  $("qNo").value = `WR-${g.body}-${String(g.round + 1).padStart(2, "0")}`;
  lookup();
}
function showResult() {
  if (!cur || !confirm("검토 결과를 공개합니다. 모든 담당자의 의견 공유가 끝났나요?")) return;
  $("rLiar").textContent = cur.r.liar + "번 담당자";
  $("rWord").textContent = cur.r.word;
  $("rFoolRow").classList.toggle("hide", !cur.g.mode);
  $("rFool").textContent = cur.r.fool;
  $("result").classList.remove("hide");
}

// 링크에 ?no= 가 있으면 자동 입력, 아니면 마지막 조회 복원
const qs = new URLSearchParams(location.search).get("no");
const last = JSON.parse(localStorage.getItem("wr_last") || "null");
if (qs) $("qNo").value = qs;
else if (last) { $("qNo").value = last.no; $("qSeat").value = last.seat; }
