/* Página pública de acompanhamento. O código do link fica depois do #, então não chega a servidores nem a registros de acesso.
   Só consulta ride_share_view, que devolve o mínimo e para de responder quando a corrida termina. */
(() => {
  const $ = (id) => document.getElementById(id);
  const token = location.hash.slice(1);
  const clock = (v) => new Date(v).toLocaleTimeString("pt-BR", { timeZone: "America/Manaus", hour: "2-digit", minute: "2-digit" });
  const STATUS = { ACCEPTED: "Motorista a caminho do embarque", ARRIVED: "Motorista no local de embarque", IN_PROGRESS: "Em viagem" };
  let map = null, marks = {}, fitted = false, timer = null, eta = null, etaKey = "", etaAt = 0, failures = 0;

  function show(title, detail = "", note = "") {
    $("title").textContent = title; $("detail").textContent = detail; $("note").textContent = note;
  }
  function stop(title, detail) {
    clearTimeout(timer); timer = null; show(title, detail);
    $("fresh").textContent = ""; $("facts").hidden = true; $("facts").replaceChildren(); $("map").hidden = true;
  }
  function facts(rows) {
    $("facts").replaceChildren(...rows.filter((r) => r[1]).map(([k, v]) => {
      const box = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = k; dd.textContent = v; box.append(dt, dd); return box;
    }));
    $("facts").hidden = false;
  }
  const valid = (p) => p && Number.isFinite(+p.lat) && Number.isFinite(+p.lng) && (+p.lat !== 0 || +p.lng !== 0);

  function draw(d) {
    const points = [["pickup", d.pickup, "#0b7a4f", "", "Embarque"], ["dropoff", d.dropoff, "#151a21", "end", "Destino"], ["car", d.location, "#ffb800", d.location?.fresh ? "" : "old", d.location?.fresh ? "Motorista" : "Última posição conhecida"]];
    const any = points.some(([, p]) => valid(p));
    $("map").hidden = !any || typeof L === "undefined";
    if ($("map").hidden) return;
    if (!map) {
      map = L.map("map", { zoomControl: matchMedia("(min-width: 860px)").matches }).setView([-3.09, -60.02], 12);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, referrerPolicy: "strict-origin-when-cross-origin", attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
    }
    for (const [key, p, color, cls, title] of points) {
      if (!valid(p)) { marks[key]?.remove(); delete marks[key]; continue; }
      const icon = L.divIcon({ className: "", iconSize: [22, 22], html: `<span class="t-pin ${cls}" style="--p:${color}"></span>` });
      if (marks[key]) marks[key].setLatLng([+p.lat, +p.lng]).setIcon(icon); else marks[key] = L.marker([+p.lat, +p.lng], { icon, title, alt: title, zIndexOffset: key === "car" ? 500 : 0 }).addTo(map);
    }
    if (!fitted) { fitted = true; const all = Object.values(marks).map((m) => m.getLatLng()); map.fitBounds(L.latLngBounds(all).pad(0.25), { maxZoom: 16 }); }
  }

  // Estimativa de trajeto, sem trânsito. Só com posição atual e, no máximo, uma consulta por minuto.
  async function estimate(d) {
    const to = d.status === "IN_PROGRESS" ? d.dropoff : d.status === "ACCEPTED" ? d.pickup : null;
    if (!valid(to) || !valid(d.location) || !d.location.fresh) { eta = null; return; }
    if (etaKey === d.status && Date.now() - etaAt < 60000) return;
    etaKey = d.status; etaAt = Date.now();
    try {
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${+d.location.lng},${+d.location.lat};${+to.lng},${+to.lat}?overview=false`, { signal: AbortSignal.timeout(6000), referrerPolicy: "no-referrer" });
      const s = (await r.json()).routes?.[0]?.duration; eta = Number.isFinite(s) ? Date.now() + s * 1000 : null;
    } catch { eta = null; }
  }

  function render(d) {
    const own = d.shared_by === "passenger";
    const future = d.status === "ACCEPTED" && d.scheduled_for && Date.parse(d.scheduled_for) > Date.parse(d.now) + 3600000;
    show(future ? "Viagem agendada" : STATUS[d.status] || "Corrida em andamento",
      future ? `Marcada para ${new Date(d.scheduled_for).toLocaleString("pt-BR", { timeZone: "America/Manaus", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}.` : eta ? `${d.status === "IN_PROGRESS" ? "Chegada ao destino" : "Chegada ao embarque"} por volta de ${clock(eta)}. Estimativa sem trânsito.` : "",
      `O link vale só durante esta corrida${d.expires_at ? `, no máximo até ${clock(d.expires_at)}` : ""}. A SR não monitora corridas 24 horas. Em emergência, ligue 190.`);
    const f = $("fresh"), p = d.location;
    f.dataset.ok = p ? String(Boolean(p.fresh)) : "";
    f.textContent = p ? p.fresh ? `Posição atual, recebida às ${clock(p.at)}` : `Posição antiga: a última chegou às ${clock(p.at)}` : "A posição do motorista ainda não chegou.";
    const v = d.driver || {};
    facts([["Motorista", v.name], ["Veículo", [v.vehicle, v.color, v.plate].filter(Boolean).join(", ")], ["Embarque", own && d.pickup?.address], ["Destino", own && d.dropoff?.address]]);
    draw(d);
  }

  async function load() {
    clearTimeout(timer);
    let wait = 10000;
    try {
      const r = await fetch(`${window.SR_CONFIG.SUPABASE_URL}/rest/v1/rpc/ride_share_view`, { method: "POST", headers: { apikey: window.SUPABASE_KEY, Authorization: `Bearer ${window.SUPABASE_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_token: token }), signal: AbortSignal.timeout(12000), referrerPolicy: "strict-origin" });
      if (!r.ok) throw new Error(String(r.status));
      const d = await r.json(); failures = 0;
      if (d.state === "ended") return stop(d.status === "COMPLETED" ? "A corrida foi concluída" : d.status === "CANCELLED" ? "A corrida foi cancelada" : "Este compartilhamento terminou", "A localização não é mais exibida.");
      if (d.state === "unavailable") return stop("Link indisponível", "Ele expirou, foi encerrado ou está incompleto. Peça um novo link a quem compartilhou.");
      if (d.state === "busy") { wait = 30000; $("note").textContent = "Muitos acessos ao mesmo tempo. Atualizamos em instantes."; }
      else { await estimate(d); render(d); }
    } catch {
      failures++; wait = Math.min(60000, 10000 * failures);
      if ($("facts").hidden) show("Não conseguimos carregar", "Verifique a internet. Tentamos de novo em alguns segundos.");
      else { $("fresh").dataset.ok = "false"; $("fresh").textContent = "Sem conexão. A posição na tela pode estar antiga."; }
    }
    timer = setTimeout(load, document.hidden ? 60000 : wait);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && timer) load(); });
  addEventListener("hashchange", () => location.reload());
  if (/^[A-Za-z0-9_-]{43}$/.test(token)) load(); else stop("Link incompleto", "Abra o link inteiro que você recebeu.");
})();
