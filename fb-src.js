// Gabarita no site: imita a API claude.use("db" | "user" | "sample") usando o Firebase.
// Monte com: npx esbuild fb-src.js --bundle --minify --format=iife --outfile=fb.js
import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaV3Provider, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut, getRedirectResult,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, updateProfile } from "firebase/auth";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc as fdoc, collection as fcol, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  onSnapshot as fsnap, query, where as fwhere, orderBy as forder, limit as flimit, increment, serverTimestamp } from "firebase/firestore";
import { getAI, getGenerativeModel, GoogleAIBackend } from "firebase/ai";

const firebaseConfig = {
  apiKey: "AIzaSyAqstFJGY2oWms8j8-0O-AGeEV_g_Irtxw",
  authDomain: "plataforma-gabarita.firebaseapp.com",
  projectId: "plataforma-gabarita",
  storageBucket: "plataforma-gabarita.firebasestorage.app",
  messagingSenderId: "741903058989",
  appId: "1:741903058989:web:9c59bc32f511eeb9d650a4",
};
/* Chave PÚBLICA do site no reCAPTCHA v3 (não é segredo). Vazia = App Check desligado.
   A chave secreta fica só no console do Firebase, nunca aqui. */
const RECAPTCHA_SITE = "6Le-9lEuAAAAALcE4yEKASs3ZdD2bOsqBFpnx-JH";
/* Chave do reCAPTCHA no Google Cloud (Fraud Defense). Quando preenchida, ela é usada no lugar da v3 clássica. */
const RECAPTCHA_ENT = "6Le-9lEuAAAAALcE4yEKASs3ZdD2bOsqBFpnx-JH";
/* Limite de pedidos à IA por aluno por dia. Precisa bater com o número das regras do Firestore (coleção uso). */
const LIMITE_IA_DIA = 150;

const app = initializeApp(firebaseConfig);
window.__gbAppCheck = false;
if (RECAPTCHA_ENT || RECAPTCHA_SITE) {
  try { initializeAppCheck(app, { provider: RECAPTCHA_ENT ? new ReCaptchaEnterpriseProvider(RECAPTCHA_ENT) : new ReCaptchaV3Provider(RECAPTCHA_SITE), isTokenAutoRefreshEnabled: true }); window.__gbAppCheck = RECAPTCHA_ENT ? "enterprise" : "v3"; }
  catch (e) { console.warn("App Check não ligou", e); }
}
const auth = getAuth(app);
try { auth.languageCode = "pt-BR"; } catch {}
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
    if (!window.__gbSegura && (u ? u.uid : null) !== uidInicial) location.reload();
  });
});
getRedirectResult(auth).catch(() => {});
const ERR_AUTH = {
  "auth/invalid-email": "Esse e-mail não parece certo. Confere se digitou direitinho.",
  "auth/missing-email": "Coloca seu e-mail.",
  "auth/invalid-credential": "E-mail ou senha não batem. Tenta de novo ou toque em “Esqueci minha senha”.",
  "auth/wrong-password": "Senha incorreta. Tenta de novo ou toque em “Esqueci minha senha”.",
  "auth/user-not-found": "Não achei conta com esse e-mail. Que tal criar uma?",
  "auth/email-already-in-use": "Já existe conta com esse e-mail. Toque em “Entrar”.",
  "auth/weak-password": "A senha precisa de pelo menos 6 caracteres.",
  "auth/missing-password": "Coloca sua senha.",
  "auth/too-many-requests": "Muitas tentativas seguidas. Espera um pouquinho e tenta de novo.",
  "auth/network-request-failed": "Sem conexão. Confere sua internet e tenta de novo.",
  "auth/operation-not-allowed": "Esse tipo de login ainda não está ativado.",
};
const msgAuth = e => ERR_AUTH[e && e.code] || "Não deu certo agora. Tenta de novo.";
window.gbLogin = async () => {
  const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" });
  try { await signInWithPopup(auth, p); }
  catch (e) {
    const c = e && e.code || "";
    if (c.includes("popup-blocked") || c.includes("operation-not-supported")) return signInWithRedirect(auth, p);
    if (c.includes("popup-closed") || c.includes("cancelled-popup")) return;
    return { ok: false, msg: msgAuth(e) };
  }
};
window.gbEmail = {
  entrar: async (email, senha) => { try { await signInWithEmailAndPassword(auth, String(email).trim(), senha); return { ok: true }; } catch (e) { return { ok: false, msg: msgAuth(e), code: e && e.code }; } },
  criar: async (nome, email, senha) => {
    window.__gbSegura = true;
    try { const r = await createUserWithEmailAndPassword(auth, String(email).trim(), senha); try { if (nome) await updateProfile(r.user, { displayName: String(nome).trim().slice(0, 40) }); } catch {} location.reload(); return { ok: true }; }
    catch (e) { window.__gbSegura = false; return { ok: false, msg: msgAuth(e), code: e && e.code }; }
  },
  reset: async email => { try { await sendPasswordResetEmail(auth, String(email).trim()); return { ok: true }; } catch (e) { return { ok: false, msg: msgAuth(e), code: e && e.code }; } },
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

/* ---------- limite de IA por dia, contado no servidor ----------
   Cada pedido soma 1 em uso/{uid}. As regras do Firestore só aceitam +1 por vez,
   zeram no dia novo (horário de Brasília) e recusam passar de LIMITE_IA_DIA. */
const espera = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r("demorou"), ms))]);
async function contarIA() {
  if (!G.user) return;
  const ref = fdoc(fs, "uso/" + G.user.uid);
  const somar = () => updateDoc(ref, { n: increment(1), t: serverTimestamp() });
  const zerar = () => setDoc(ref, { n: 1, t: serverTimestamp() });
  const OK = "gb-uso-ok-" + G.user.uid, marcar = () => { try { localStorage.setItem(OK, "1"); } catch {} };
  try { if ((await espera(somar(), 8000)) === "demorou") return; marcar(); return; }
  catch (e) {
    if (!/permission|not-found|NOT_FOUND|No document/i.test(String(e && (e.code || e.message)))) return; // sem internet ou outro erro: não trava o aluno
  }
  try { if ((await espera(zerar(), 8000)) === "demorou") return; marcar(); return; }
  catch (e) {
    if (!/permission/i.test(String(e && (e.code || e.message)))) return;
  }
  /* regras novas ainda não coladas no console: nunca deu certo gravar o contador, então não bloqueia */
  try { if (localStorage.getItem(OK) !== "1") return; } catch { return; }
  const x = new Error(`Você usou os ${LIMITE_IA_DIA} pedidos de IA de hoje. Amanhã libera de novo.`); x.code = "limite_dia"; throw x;
}

/* ---------- IA (Gemini pelo Firebase AI Logic; a chave do Gemini fica no Google, não no site) ---------- */
const ai = getAI(app, { backend: new GoogleAIBackend() });
const MODELOS = {
  default: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-3.8-flash", "gemini-2.0-flash"],
  complex: ["gemini-flash-latest", "gemini-3.8-flash", "gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-2.0-flash"],
};
const ruim = {};
try { const r = JSON.parse(localStorage.getItem("gb-ruim2") || "{}"); if (r.d === new Date().toDateString()) Object.assign(ruim, r.m || {}); } catch {}
const marcarRuim = m => { ruim[m] = 1; try { localStorage.setItem("gb-ruim2", JSON.stringify({ d: new Date().toDateString(), m: ruim })); } catch {} };
const bomDe = t => { try { return localStorage.getItem("gb-bom-" + t) || ""; } catch { return ""; } };
const marcarBom = (t, m) => { try { localStorage.setItem("gb-bom-" + t, m); } catch {} };
const txtErr = e => String(e && (e.message || e.code) || e || "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
const trocaModelo = e => /404|not.?found|not supported|unsupported|invalid model|is not found|no longer available|deprecated|limit:\s*0|free.?tier|billing|403|permission/i.test(txtErr(e));
const cota = e => /\b429\b|quota|rate.?limit|resource.?exhausted|overloaded|\b503\b|unavailable|too many requests/i.test(txtErr(e));
const prazo = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("A IA demorou demais para responder."), { code: "timeout" })), ms))]);
window.__gbIAerr = "";

const blobB64 = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(b); });
async function partes(content) {
  if (typeof content === "string") return [{ text: content }];
  if (!Array.isArray(content)) return [{ text: String(content ?? "") }];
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
  const contents = []; let system = "";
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
  const lista = MODELOS[tier] || MODELOS.default, bom = bomDe(tier);
  let ordem = (bom ? [bom] : []).concat(lista.filter(m => m !== bom)).filter(m => !ruim[m]);
  if (!ordem.length) ordem = lista.slice();
  let ult, lotado = false;
  for (const nome of ordem.slice(0, 6)) {
    try { const r = await fn(nome); marcarBom(tier, nome); window.__gbIAerr = ""; return r; }
    catch (e) {
      ult = e; window.__gbIAerr = nome + ": " + txtErr(e).slice(0, 220);
      if (e && e.code === "timeout") break;
      if (trocaModelo(e)) { marcarRuim(nome); continue; }
      if (cota(e)) { lotado = true; continue; }
      break;
    }
  }
  const x = new Error(txtErr(ult) || "erro"); x.code = ult && ult.code === "timeout" ? "timeout" : lotado ? "rate_limited" : "erro"; throw x;
}
const exigeConta = () => { if (!G.user) { const x = new Error("Entre com sua conta Google para usar a IA."); x.code = "not_granted"; throw x; } };

async function sample(input, opts = {}) {
  exigeConta(); await contarIA();
  const { contents, system } = await montar(input, opts.images);
  return tentar(opts.modelTier || "default", async nome => {
    const model = getGenerativeModel(ai, { model: nome, ...(system || opts.system ? { systemInstruction: system || opts.system } : {}) });
    if (opts.onText) {
      const r = await prazo(model.generateContentStream({ contents }), 40000);
      let acc = "";
      for await (const ch of r.stream) { let d = ""; try { d = ch.text(); } catch {} if (!d) continue; acc += d; try { opts.onText({ text: acc, delta: d }); } catch {} }
      if (!acc) { try { acc = (await r.response).text(); } catch {} }
      return { text: acc, truncated: false };
    }
    const r = await prazo(model.generateContent({ contents }), 45000);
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
  exigeConta(); await contarIA();
  const { contents, system } = await montar(input, opts.images);
  return tentar(opts.modelTier || "default", async nome => {
    const model = getGenerativeModel(ai, { model: nome, generationConfig: { responseMimeType: "application/json" }, ...(system ? { systemInstruction: system } : {}) });
    const r = await prazo(model.generateContent({ contents }), 60000);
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
