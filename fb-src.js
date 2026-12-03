// Gabarita no site: imita a API claude.use("db" | "user" | "sample") usando o Firebase.
import { initializeApp } from "firebase/app";
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut, getRedirectResult } from "firebase/auth";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc as fdoc, collection as fcol, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot as fsnap, query, where as fwhere, orderBy as forder, limit as flimit } from "firebase/firestore";
import { getAI, getGenerativeModel, GoogleAIBackend } from "firebase/ai";

const firebaseConfig = {
  apiKey: "AIzaSyAqstFJGY2oWms8j8-0O-AGeEV_g_Irtxw",
  authDomain: "plataforma-gabarita.firebaseapp.com",
  projectId: "plataforma-gabarita",
  storageBucket: "plataforma-gabarita.firebasestorage.app",
  messagingSenderId: "741903058989",
  appId: "1:741903058989:web:9c59bc32f511eeb9d650a4",
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let fs;
try { fs = initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch { fs = initializeFirestore(app, { ignoreUndefinedProperties: true }); }

/* ---------- conta ---------- */
const G = window.gbAuth = window.gbAuth || { ready: false, user: null };
let primeiro = true, uidInicial = null;
const pronto = new Promise(res => {
  const t = setTimeout(() => { G.ready = true; res(); }, 6000);
  onAuthStateChanged(auth, u => {
    G.user = u ? { uid: u.uid, nome: u.displayName || "", email: u.email || "", foto: u.photoURL || "" } : null;
    if (primeiro) { primeiro = false; uidInicial = u ? u.uid : null; clearTimeout(t); G.ready = true; res(); try { window.dispatchEvent(new Event("gbauth")); } catch {} return; }
    // entrou ou saiu: recarrega pra tudo (progresso, ranking, IA) ligar com a conta nova
    if ((u ? u.uid : null) !== uidInicial) location.reload();
  });
});
getRedirectResult(auth).catch(() => {});
window.gbLogin = async () => {
  const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" });
  try { await signInWithPopup(auth, p); }
  catch (e) {
    const c = e && e.code || "";
    if (c.includes("popup-blocked") || c.includes("operation-not-supported")) return signInWithRedirect(auth, p);
    if (c.includes("popup-closed") || c.includes("cancelled-popup")) return;
    alert("Não deu pra entrar agora (" + c + "). Tenta de novo.");
  }
};
window.gbLogout = async () => { try { await signOut(auth); } catch {} };

/* ---------- banco ---------- */
const mapErr = e => { const c = e && e.code || ""; const x = new Error(e && e.message || "erro"); x.code = c === "permission-denied" ? "invalid_argument" : c; return x; };
const wrapDoc = s => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: s.metadata });
const wrapQ = s => ({ docs: s.docs.map(wrapDoc), size: s.size, empty: s.empty, docChanges: () => s.docChanges().map(c => ({ type: c.type, doc: wrapDoc(c.doc) })), metadata: s.metadata });
const docRef = path => {
  const r = fdoc(fs, path);
  return {
    id: r.id, path,
    get: () => getDoc(r).then(wrapDoc, e => { throw mapErr(e); }),
    set: (d, o) => setDoc(r, d, o || {}).catch(e => { throw mapErr(e); }),
    update: d => updateDoc(r, d).catch(e => { throw mapErr(e); }),
    delete: () => deleteDoc(r).catch(e => { throw mapErr(e); }),
    onSnapshot: (n, er) => fsnap(r, s => n(wrapDoc(s)), e => er && er(mapErr(e))),
    collection: c => colRef(path + "/" + c),
  };
};
const colRef = (path, cons = []) => {
  const mk = () => query(fcol(fs, path), ...cons);
  return {
    where: (a, op, b) => colRef(path, cons.concat(fwhere(a, op, b))),
    orderBy: (a, d) => colRef(path, cons.concat(forder(a, d))),
    limit: n => colRef(path, cons.concat(flimit(n))),
    doc: id => docRef(path + "/" + id),
    get: () => getDocs(mk()).then(wrapQ, e => { throw mapErr(e); }),
    onSnapshot: (n, er) => fsnap(mk(), s => n(wrapQ(s)), e => er && er(mapErr(e))),
  };
};
const db = { doc: docRef, collection: colRef };
const user = { id: async () => (G.user ? G.user.uid : null), can: async () => !!G.user, nome: async () => (G.user ? G.user.nome : "") };

/* ---------- IA (Gemini pelo Firebase AI Logic) ---------- */
const ai = getAI(app, { backend: new GoogleAIBackend() });
const MODELOS = {
  default: ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-2.5-flash-lite", "gemini-2.5-flash"],
  complex: ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-2.5-flash", "gemini-3.5-flash-lite"],
};
const ruim = {}; // modelo que falhou nesta visita
try { Object.assign(ruim, JSON.parse(sessionStorage.getItem("gb-ruim") || "{}")); } catch {}
const marcarRuim = m => { ruim[m] = 1; try { sessionStorage.setItem("gb-ruim", JSON.stringify(ruim)); } catch {} };
const trocaModelo = e => { const s = String(e && (e.message || e.code) || ""); return /404|not.?found|not supported|unsupported|invalid model|permission|403|is not found|no longer available/i.test(s); };
const cota = e => /429|quota|rate|exhausted/i.test(String(e && (e.message || e.code) || ""));

const blobB64 = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(b); });
async function partes(content) {
  if (typeof content === "string") return [{ text: content }];
  if (!Array.isArray(content)) return [{ text: String(content == null ? "" : content) }];
  const out = [];
  for (const p of content) {
    if (typeof p === "string") out.push({ text: p });
    else if (p && p.type === "text") out.push({ text: p.text || "" });
    else if (p && p.type === "image" && p.source && p.source.data) out.push({ inlineData: { mimeType: p.source.media_type || "image/jpeg", data: p.source.data } });
  }
  return out.length ? out : [{ text: "…" }];
}
async function montar(input, images) {
  const msgs = typeof input === "string" ? [{ role: "user", content: input }] : Array.isArray(input) ? input : [{ role: "user", content: String(input) }];
  const contents = [];
  let system = "";
  for (const m of msgs) {
    if (m.role === "system") { system += (system ? "\n\n" : "") + (typeof m.content === "string" ? m.content : ""); continue; }
    contents.push({ role: m.role === "assistant" ? "model" : "user", parts: await partes(m.content) });
  }
  if (images && images.length) {
    const last = contents.filter(c => c.role === "user").pop() || contents[contents.length - 1];
    for (const im of images) {
      if (im instanceof Blob) last.parts.push({ inlineData: { mimeType: im.type || "image/jpeg", data: await blobB64(im) } });
      else if (typeof im === "string" && im.startsWith("data:")) { const [h, d] = im.split(","); last.parts.push({ inlineData: { mimeType: (h.match(/data:([^;]+)/) || [])[1] || "image/jpeg", data: d } }); }
    }
  }
  return { contents, system };
}
async function tentar(tier, fn) {
  const lista = (MODELOS[tier] || MODELOS.default).filter(m => !ruim[m]);
  let ult;
  for (const nome of (lista.length ? lista : MODELOS[tier] || MODELOS.default)) {
    try { return await fn(nome); }
    catch (e) {
      ult = e;
      if (trocaModelo(e)) { marcarRuim(nome); continue; }
      if (cota(e)) continue;
      break;
    }
  }
  const x = new Error(ult && ult.message || "erro"); x.code = cota(ult) ? "rate_limited" : "erro"; throw x;
}
const exigeConta = () => { if (!G.user) { const x = new Error("Entre com sua conta Google para usar a IA."); x.code = "not_granted"; throw x; } };

async function sample(input, opts = {}) {
  exigeConta();
  const { contents, system } = await montar(input, opts.images);
  return tentar(opts.modelTier || "default", async nome => {
    const model = getGenerativeModel(ai, { model: nome, ...(system || opts.system ? { systemInstruction: system || opts.system } : {}) });
    if (opts.onText) {
      const r = await model.generateContentStream({ contents });
      let acc = "";
      for await (const ch of r.stream) { let d = ""; try { d = ch.text(); } catch {} if (!d) continue; acc += d; try { opts.onText({ text: acc, delta: d }); } catch {} }
      if (!acc) { try { acc = (await r.response).text(); } catch {} }
      return { text: acc, truncated: false };
    }
    const r = await model.generateContent({ contents });
    return { text: r.response.text(), truncated: false };
  });
}
function extrairJSON(t) {
  t = String(t || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) try { return JSON.parse(t.slice(a, b + 1)); } catch {}
  const x = new Error("A IA respondeu num formato estranho. Tenta de novo."); x.code = "erro"; throw x;
}
sample.json = async (input, opts = {}) => {
  exigeConta();
  const { contents, system } = await montar(input, opts.images);
  return tentar(opts.modelTier || "default", async nome => {
    const model = getGenerativeModel(ai, { model: nome, generationConfig: { responseMimeType: "application/json" }, ...(system ? { systemInstruction: system } : {}) });
    const r = await model.generateContent({ contents });
    return extrairJSON(r.response.text());
  });
};
sample.limits = async () => ({ images: true });

/* ---------- claude.use ---------- */
const API = {
  use: async name => {
    await pronto;
    if (name === "user") return G.user ? user : null;
    if (name === "db") return G.user ? db : null;
    if (name === "sample") return G.user ? sample : null;
    return null;
  },
};
if (window.__fbR) window.__fbR(API); else window.claude = API;
