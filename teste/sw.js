/* Gabarita: funciona sem internet e lembrete diário.
   Guarda o app e as questões no aparelho. Firebase, IA e YouTube passam direto pela internet. */
const VER = "gb-v10-4";
const CACHE = VER + "-" + self.registration.scope;
const BASE = ["./", "index.html", "fb.js", "enem.json", "resumos.json", "aulas-assaad.json", "densos.json", "icon.svg", "icon-192.png", "icon-512.png", "manifest.webmanifest", "privacidade.html",
  "fonts/archivo.woff2", "fonts/atkinson-400.woff2", "fonts/atkinson-500.woff2", "fonts/atkinson-700.woff2", "fonts/atkinson-800.woff2", "fonts/baloo-500.woff2", "fonts/baloo-700.woff2", "fonts/bask-400.woff2", "fonts/bask-700.woff2", "fonts/grotesk-400.woff2", "fonts/grotesk-700.woff2", "fonts/kalam-700.woff2",
  ...["bia", "rafa", "marta"].flatMap(m => ["alerta", "feliz", "normal", "orgulhoso", "pensativo"].map(e => `mentores/${m}-${e}.webp`))];

self.addEventListener("install", ev => {
  ev.waitUntil(caches.open(CACHE).then(c => Promise.all(BASE.map(u => c.add(new Request(u, { cache: "reload" })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", ev => {
  ev.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k.endsWith(self.registration.scope)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const mesmoSite = u => u.origin === location.origin && u.pathname.startsWith(new URL(self.registration.scope).pathname);
self.addEventListener("fetch", ev => {
  const r = ev.request; if (r.method !== "GET") return;
  const u = new URL(r.url); if (!mesmoSite(u) || u.pathname.endsWith("/sw.js")) return;
  if (r.mode === "navigate") {
    /* página: tenta a internet (até 4 s) pra pegar a versão nova; sem internet, abre a guardada */
    ev.respondWith((async () => {
      const c = await caches.open(CACHE);
      try { const resp = await Promise.race([fetch(r), new Promise((_, rej) => setTimeout(() => rej(new Error("lento")), 4000))]); if (resp && resp.ok) c.put("index.html", resp.clone()); return resp; }
      catch { return (await c.match("index.html")) || (await c.match("./")) || new Response("Sem internet e sem cópia guardada ainda.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }); }
    })());
    return;
  }
  /* arquivos: usa a cópia guardada na hora e atualiza por trás */
  ev.respondWith((async () => {
    const c = await caches.open(CACHE), hit = await c.match(r, { ignoreSearch: true });
    const rede = fetch(r).then(resp => { if (resp && resp.ok && resp.type === "basic") c.put(r, resp.clone()); return resp; }).catch(() => null);
    if (hit) { ev.waitUntil(rede); return hit; }
    return (await rede) || new Response("", { status: 504 });
  })());
});

/* ---------- lembrete ---------- */
const LEMB = "gb-lembrete";
async function lembLer() { try { const c = await caches.open(LEMB), r = await c.match("cfg"); return r ? await r.json() : null; } catch { return null; } }
async function lembGravar(o) { const c = await caches.open(LEMB); await c.put("cfg", new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } })); }
self.addEventListener("message", ev => { const d = ev.data || {}; if (d.tipo === "lemb") ev.waitUntil((async () => { const v = (await lembLer()) || {}; await lembGravar({ ...v, hora: d.hora, on: !!d.on, estudou: d.estudou, nome: d.nome || "" }); })()); });
const hojeBR = () => { const t = new Date(Date.now() - 3 * 3600e3); return t.toISOString().slice(0, 10); };
async function lembChecar() {
  const v = await lembLer(); if (!v || !v.on || !v.hora) return;
  const hoje = hojeBR(); if (v.estudou === hoje || v.avisou === hoje) return;
  const t = new Date(Date.now() - 3 * 3600e3), agora = t.getUTCHours() * 60 + t.getUTCMinutes(), [h, m] = v.hora.split(":").map(Number);
  if (agora < h * 60 + m) return;
  await self.registration.showNotification("Hora de estudar", { body: (v.nome ? v.nome + ", seu" : "Seu") + " dia está pronto na tela Hoje.", icon: "icon-192.png", badge: "icon-192.png", tag: "gb-lembrete", data: { url: "./#hoje" } });
  await lembGravar({ ...v, avisou: hoje });
}
self.addEventListener("periodicsync", ev => { if (ev.tag === "gb-lembrete") ev.waitUntil(lembChecar()); });
self.addEventListener("notificationclick", ev => {
  ev.notification.close();
  ev.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(cs => { for (const c of cs) if ("focus" in c) { c.navigate && c.navigate("./#hoje").catch(() => {}); return c.focus(); } return self.clients.openWindow("./#hoje"); }));
});
