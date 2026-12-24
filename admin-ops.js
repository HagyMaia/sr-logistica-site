/* SR Logística · Central de Operações: indicadores, ociosidade, mapa e alertas.
   Tudo vem de RPCs que exigem public.is_admin(). A hora de referência é a do servidor. */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => escapeHtml(String(v ?? ""));
  const money = (v) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const icon = (n) => `<i class="fas fa-${n}" aria-hidden="true"></i>`;
  const STATES = { ok: "Disponível", warn: "Ocioso", crit: "Muito ocioso", ride: "Em corrida", stale: "Sem comunicação", paused: "Em pausa", offline: "Offline", blocked: "Bloqueado ou pendente" };
  const RIDES = { SEARCHING: "Aguardando motorista", ACCEPTED: "A caminho do embarque", ARRIVED: "No embarque", IN_PROGRESS: "Em viagem" };
  const ALERTS = { incident: ["triangle-exclamation", "Ocorrência prioritária"], idle: ["hourglass-half", "Motorista ocioso"], stale: ["signal", "Motorista sem comunicação"], waiting: ["person-circle-question", "Corrida aguardando motorista"], scheduled: ["calendar-xmark", "Agendamento próximo sem motorista"], document: ["file-circle-exclamation", "Documento aguardando análise"], payment: ["money-bill-transfer", "Pagamento a conciliar"], system: ["server", "Falha de infraestrutura"] };
  const PAGE = 20;
  let on = false, snap = null, list = { rows: [], total: 0 }, fleet = [], alerts = { rows: [], total: 0 }, skew = 0, page = 0, history = false, realtime = false, failed = false;
  let filter = { state: "all", category: "all", search: "", sort: "idle" }, mapFilter = "all", timer = null, last = 0, seq = 0, map = null, layer = null, fitted = false, selected = null;

  const now = () => Date.now() + skew;
  const key = (d) => (d.state === "available" ? d.level : d.state);
  const span = (from) => {
    const m = Math.max(0, Math.floor((now() - Date.parse(from)) / 60000));
    return m < 1 ? "agora" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
  };
  // Sem início registrado, o tempo é um mínimo e aparece como tal.
  const lasting = (from, exact) => !from ? "—" : exact === false ? `<span title="O início é anterior ao registro. Este é o tempo mínimo.">pelo menos ${span(from)}</span>` : span(from);
  const clock = (v) => new Date(v).toLocaleString("pt-BR", { timeZone: "America/Manaus", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const pill = (d) => `<span class="ops-pill" data-s="${key(d)}">${STATES[key(d)] || "—"}</span>`;
  const visible = () => on && document.visibilityState === "visible" && ["overview", "ops"].includes(currentView);
  const rpc = async (name, args) => { const { data, error } = await supabaseClient.rpc(name, args); if (error) throw error; return data; };

  async function load() {
    if (!on) return;
    const mine = ++seq; last = Date.now();
    try {
      const t = showHomologation, ops = currentView === "ops";
      const [s, l, f, a] = await Promise.all([
        rpc("admin_ops_snapshot", { p_test: t }),
        ops ? rpc("admin_ops_drivers", { p_state: filter.state, p_category: filter.category, p_search: filter.search, p_sort: filter.sort, p_limit: PAGE, p_offset: page * PAGE, p_test: t }) : null,
        ops ? rpc("admin_ops_drivers", { p_state: "all", p_limit: 500, p_test: t }) : null,
        rpc("admin_ops_alerts", { p_history: ops && history, p_limit: ops ? 50 : 5 }),
      ]);
      if (mine !== seq || !on) return;
      skew = Date.parse(s.now) - Date.now(); snap = s; alerts = a; failed = false;
      if (l) { list = l; fleet = f.rows; if (page && !l.rows.length && l.total) { page = 0; return load(); } }
    } catch (e) {
      if (mine !== seq) return;
      failed = true; console.error("Central de Operações:", e);
    }
    render();
  }
  // Realtime só avisa que algo mudou. No máximo uma consulta a cada 10 s.
  function poke() {
    if (timer || !visible()) return;
    timer = setTimeout(() => { timer = null; if (visible()) load(); }, Math.max(600, 10000 - (Date.now() - last)));
  }

  function card(label, value, o = {}) {
    const inner = `<span class="kpi-label">${o.dot ? `<i class="dot" data-s="${o.dot}"></i>` : ""}${label}</span><strong>${value}</strong>${o.note ? `<small>${o.note}</small>` : ""}`;
    return o.go ? `<button type="button" class="kpi" data-go="${o.go}">${inner}</button>` : `<div class="kpi">${inner}</div>`;
  }
  const avg = (v, n) => (n ? `${Number(v).toLocaleString("pt-BR")} min` : "—");

  function renderOverview() {
    const box = $("ops-kpis"); if (!box) return;
    if (!snap) { box.innerHTML = failed ? `<p class="empty-state" role="alert">Não foi possível carregar os indicadores. <button type="button" class="text-link" data-retry>Tentar de novo</button></p>` : `<p class="loading-state">Carregando indicadores…</p>`; return; }
    const d = snap.drivers, r = snap.rides, t = snap.finance.today, m = snap.finance.month, all = snap.finance.all, w = snap.settings;
    const c = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    box.innerHTML = `
      <section aria-labelledby="k1"><h2 id="k1">Motoristas agora</h2><div class="kpis">
        ${card("Online", d.online, { go: "ops:online", note: `de ${d.approved} aprovados` })}
        ${card("Disponíveis", d.available, { go: "ops:available", dot: "ok" })}
        ${card("Em corrida", d.ride, { go: "ops:ride", dot: "ride" })}
        ${card(`Ociosos de ${w.warn} a ${w.crit} min`, d.warn, { go: "ops:warn", dot: "warn" })}
        ${card(`Ociosos há ${w.crit} min ou mais`, d.crit, { go: "ops:crit", dot: "crit" })}
        ${card("Sem comunicação", d.stale, { go: "ops:stale", dot: "stale", note: "sem posição há 10 min" })}
        ${card("Em pausa", d.paused, { go: "ops:paused", dot: "paused" })}
        ${card("Offline", d.offline, { go: "ops:offline", dot: "offline" })}
        ${card("Cadastrados", d.total, { go: "ops:all", note: d.blocked ? c(d.blocked, "bloqueado ou pendente", "bloqueados ou pendentes") : "" })}
        ${card("Documentos a analisar", d.docs, { go: "ops:docs" })}
      </div></section>
      <section aria-labelledby="k2"><h2 id="k2">Corridas</h2><div class="kpis">
        ${card("Aguardando motorista", r.waiting, { go: "dispatch:SEARCHING" })}
        ${card("A caminho do embarque", r.to_pickup, { go: "dispatch:ASSIGNED", note: r.at_pickup ? `${r.at_pickup} no embarque` : "" })}
        ${card("Em viagem", r.in_progress, { go: "dispatch:ACTIVE" })}
        ${card("Agendadas", r.scheduled, { go: "dispatch:SCHEDULED", note: r.scheduled_open ? `${r.scheduled_open} sem motorista` : "" })}
        ${card("Aceitas hoje", r.accepted_today)}
        ${card("Concluídas hoje", r.completed_today, { go: "dispatch:ALL" })}
        ${card("Canceladas hoje", r.cancelled_today, { go: "dispatch:ALL" })}
        ${card("Tempo médio de aceite", avg(r.accept_min, r.accept_n), { note: r.accept_n ? `${c(r.accept_n, "corrida", "corridas")} em 7 dias` : "sem corridas em 7 dias" })}
        ${card("Tempo médio até o embarque", avg(r.wait_min, r.wait_n), { note: r.wait_n ? `${c(r.wait_n, "corrida", "corridas")} em 7 dias` : "sem corridas em 7 dias" })}
      </div></section>
      <section aria-labelledby="k3"><h2 id="k3">Financeiro</h2><div class="kpis">
        ${card("Faturado hoje", money(t.gross), { go: "reports", note: c(t.rides, "corrida concluída", "corridas concluídas") })}
        ${card("Faturado no mês", money(m.gross), { go: "reports", note: c(m.rides, "corrida concluída", "corridas concluídas") })}
        ${card("Pix confirmado no mês", money(m.pix_confirmed), { go: "payments", note: "confirmado pelo motorista" })}
        ${card("Vouchers no mês", money(m.voucher), { go: "companies", note: "a faturar às empresas" })}
        ${card("Pix de corridas em curso", money(snap.finance.open.amount), { go: "payments", note: "ainda não confirmado" })}
        ${card("A conciliar", money(all.unreconciled), { go: "payments", note: `${c(all.unreconciled_count, "concluída", "concluídas")} sem confirmação` })}
      </div></section>`;
  }

  function alertText(a) {
    if (a.kind === "idle") return `${esc(a.driver)} · ${a.level === "crit" ? "passou do limite máximo" : "passou do primeiro limite"}`;
    if (a.kind === "payment") return `${esc(a.passenger || "Corrida")} · ${money(a.fare_amount)} · ${esc(a.detail)}`;
    if (a.kind === "scheduled") return `${esc(a.passenger)} · ${a.scheduled_for ? clock(a.scheduled_for) : ""}`;
    if (a.kind === "waiting") return `${esc(a.passenger)} · ${esc(a.pickup_address)}`;
    return esc([a.driver, a.detail].filter(Boolean).join(" · "));
  }
  const alertRow = (a) => `<li data-sev="${a.severity}" ${a.resolved_at || a.ack_at ? 'class="quiet"' : ""}>${icon((ALERTS[a.kind] || ["bell"])[0])}
    <div><strong>${(ALERTS[a.kind] || ["", "Alerta"])[1]}</strong><span>${alertText(a)}</span>
    <small>${a.resolved_at ? `${clock(a.opened_at)} a ${clock(a.resolved_at)}` : `há ${span(a.opened_at)}`}${a.ack_at ? ` · reconhecido por ${esc(a.ack_name || "administrador")}` : ""}</small></div>
    ${a.resolved_at || a.ack_at ? "" : `<button type="button" class="btn btn-secondary btn-mini" data-ack="${a.id}">Reconhecer</button>`}</li>`;
  function renderAlerts() {
    for (const id of ["ops-alerts", "overview-alerts"]) {
      const el = $(id); if (!el) continue;
      el.innerHTML = !snap && !failed ? `<p class="loading-state">Carregando…</p>` : alerts.rows.length ? `<ul class="ops-alerts">${alerts.rows.map(alertRow).join("")}</ul>` : `<p class="empty-state">${history && id === "ops-alerts" ? "Nenhum alerta registrado." : "Nenhum alerta aberto."}</p>`;
    }
    const n = $("nav-ops-count"); if (n) { n.textContent = snap?.alerts_open || 0; n.hidden = !snap?.alerts_open; }
  }

  function vehicle(d) { return `${esc(d.vehicle || "—")}${d.plate ? `<small>${esc(d.plate)}</small>` : ""}`; }
  const located = (d) => !d.located_at ? "sem posição" : d.fresh ? `há ${span(d.located_at)}`.replace("há agora", "agora") : `última em ${clock(d.located_at)}`;
  function renderTable() {
    const body = $("ops-rows"); if (!body) return;
    const cached = (id) => motoristasCache.find((m) => m.id === id);
    body.innerHTML = list.rows.length ? list.rows.map((d) => `<tr>
      <td data-label="Motorista"><div class="driver-name">${renderAvatarHTML(cached(d.id) || { id: d.id, nome: d.name }, "driver")}<button type="button" class="ops-name" data-driver="${d.id}">${esc(d.name)}</button></div></td>
      <td data-label="Status">${pill(d)}</td>
      <td data-label="Ocioso">${d.state === "available" ? lasting(d.since, d.exact) : "—"}</td>
      <td data-label="Online">${d.online_since ? lasting(d.online_since, d.online_exact) : "—"}</td>
      <td data-label="Categoria">${d.category === "empresa" ? "Empresa" : d.category === "particular" ? "Particular" : "—"}</td>
      <td data-label="Veículo">${vehicle(d)}</td>
      <td data-label="Região">${esc(d.region || "—")}<small>${located(d)}</small></td>
      <td data-label="Hoje">${d.rides_today}<small>${d.last_ride ? `última ${clock(d.last_ride)}` : "sem corrida concluída"}</small></td>
    </tr>`).join("") : `<tr><td colspan="8" class="empty-state">${failed ? "Não foi possível carregar os motoristas." : snap ? "Nenhum motorista com esses filtros." : "Carregando…"}</td></tr>`;
    const pages = Math.max(1, Math.ceil(list.total / PAGE));
    $("ops-page").textContent = `${list.total} ${list.total === 1 ? "motorista" : "motoristas"} · página ${page + 1} de ${pages}`;
    $("ops-prev").disabled = page === 0; $("ops-next").disabled = page + 1 >= pages;
  }

  /* ---- Mapa ---- */
  function points() {
    const drivers = fleet.filter((d) => validPosition(d.lat, d.lng) && !["blocked"].includes(d.state) && (mapFilter === "all" ? !["offline"].includes(d.state) || d.id === selected : mapFilter === "idle" ? ["warn", "crit"].includes(key(d)) : mapFilter === "last" ? !d.fresh : mapFilter === d.state))
      .map((d) => ({ lat: +d.lat, lng: +d.lng, s: key(d), d, old: !d.fresh }));
    const rides = ["all", "rides"].includes(mapFilter) ? (snap?.open_rides || []).filter((r) => validPosition(r.lat, r.lng) && (r.status === "SEARCHING" || r.scheduled_for)).map((r) => ({ lat: +r.lat, lng: +r.lng, s: r.scheduled_for ? "sched" : "wait", r })) : [];
    return mapFilter === "rides" ? rides : [...drivers, ...rides];
  }
  function drawMap() {
    const el = $("ops-map"); if (!el || typeof L === "undefined" || currentView !== "ops") return;
    if (!map) {
      map = L.map(el, { zoomControl: true }).setView([-3.09, -60.02], 12);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
      layer = L.layerGroup().addTo(map); map.on("zoomend", drawMap);
    }
    const ps = points(), groups = [];
    for (const p of ps) { // agrupa o que ficaria sobreposto na tela
      const at = map.latLngToLayerPoint([p.lat, p.lng]);
      const g = map.getZoom() < 17 && groups.find((x) => Math.hypot(x.at.x - at.x, x.at.y - at.y) < 30);
      if (g) g.items.push(p); else groups.push({ at, items: [p] });
    }
    layer.clearLayers();
    for (const g of groups) {
      const p = g.items[0], many = g.items.length > 1;
      const worst = ["wait", "crit", "warn", "stale", "ok", "ride", "sched", "paused", "offline"].find((s) => g.items.some((i) => i.s === s));
      const title = many ? `${g.items.length} itens próximos` : p.d ? `${p.d.name}: ${STATES[p.s]}${p.old ? ", última posição conhecida" : ""}` : `${p.r.passenger || "Passageiro"}: ${p.s === "sched" ? "agendada" : "aguardando motorista"}`;
      const mk = L.marker([p.lat, p.lng], { title, alt: title, keyboard: true, icon: L.divIcon({ className: "", iconSize: [30, 30], html: `<span class="ops-pin${many ? " many" : ""}${!many && p.old ? " old" : ""}${p.r && !many ? " ride" : ""}" data-s="${many ? worst : p.s}">${many ? g.items.length : icon(p.d ? "car" : p.s === "sched" ? "calendar" : "person")}</span>` }) }).addTo(layer);
      mk.on("click", () => many ? map.fitBounds(L.latLngBounds(g.items.map((i) => [i.lat, i.lng])).pad(0.3), { maxZoom: 17 }) : p.d ? openDriver(p.d.id) : openRide(p.r.id));
    }
    if (!fitted && fleet.length && ps.length) { fitted = true; map.fitBounds(L.latLngBounds(ps.map((p) => [p.lat, p.lng])).pad(0.2), { maxZoom: 14 }); }
    $("ops-map-empty").hidden = ps.length > 0;
  }

  /* ---- Detalhe do motorista ---- */
  async function openDriver(id) {
    const find = () => list.rows.find((x) => x.id === id) || fleet.find((x) => x.id === id);
    const d = find(); if (!d) return;
    selected = id;
    const dlg = $("ops-driver"), wa = buildSafeWhatsAppUrlAdmin(d.phone, "Olá! Aqui é a Central da SR Logística.");
    const rides = d.state === "available" && motoristasCache.some((m) => m.id === id) ? dispatchRidesCache.filter((r) => r.status === "SEARCHING" && !r.driver_id && getEligibleDriversForRide(r).some((m) => m.id === id)) : [];
    const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    dlg.innerHTML = `<header><h2 id="ops-driver-name">${esc(d.name)}</h2><button type="button" class="icon-btn" data-close aria-label="Fechar">${icon("xmark")}</button></header>
      <p>${pill(d)}</p><dl>
      ${row("Neste estado", d.since ? lasting(d.since, d.exact) : "início não registrado")}${row("Online há", d.online_since ? lasting(d.online_since, d.online_exact) : "—")}
      ${row("Categoria", d.category === "empresa" ? "Empresa (só voucher)" : d.category === "particular" ? "Particular" : "—")}${row("Veículo", `${esc(d.vehicle || "—")} ${esc(d.color || "")} ${esc(d.plate || "")}`)}
      ${row(d.fresh ? "Posição atual" : "Última posição conhecida", `${esc(d.region || "Região não identificada")}, ${located(d)}`)}${row("Corridas hoje", d.rides_today)}${row("Última corrida", d.last_ride ? clock(d.last_ride) : "nenhuma concluída")}</dl>
      <div class="ops-actions">
        ${wa ? `<a class="btn btn-secondary" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">${icon("comment")} WhatsApp</a>` : ""}
        ${validPosition(d.lat, d.lng) ? `<button type="button" class="btn btn-secondary" data-locate>${icon("location-dot")} Ver no mapa</button>` : ""}
        <button type="button" class="btn btn-secondary" data-docs>${icon("folder-open")} Documentos</button>
        <button type="button" class="btn btn-secondary" data-edit>${icon("pen")} Editar cadastro</button></div>
      <h3>Despacho manual</h3>
      ${rides.length ? `<ul class="ops-rides">${rides.slice(0, 5).map((r) => `<li><span>${esc(r.passenger_name)}<small>${esc(r.pickup_address)}</small></span><button type="button" class="btn btn-primary btn-mini" data-ride="${esc(r.id)}">Despachar</button></li>`).join("")}</ul>` : `<p class="muted">${d.state === "available" ? "Nenhuma corrida aguardando para a qual este motorista seja elegível." : "Só motoristas disponíveis podem receber despacho imediato."}</p>`}`;
    dlg.querySelector("[data-close]").onclick = () => dlg.close();
    const locate = dlg.querySelector("[data-locate]"); if (locate) locate.onclick = () => { dlg.close(); drawMap(); map.setView([+d.lat, +d.lng], 16); $("ops-map").scrollIntoView({ behavior: "smooth", block: "center" }); };
    dlg.querySelector("[data-docs]").onclick = () => { dlg.close(); openDriverDocuments(id); };
    dlg.querySelector("[data-edit]").onclick = () => { dlg.close(); window.openEditDriverModal(id); };
    dlg.querySelectorAll("[data-ride]").forEach((b) => { b.onclick = () => { dlg.close(); openRide(b.dataset.ride, id); }; });
    if (!dlg.open) dlg.showModal();
  }
  // Usa o despacho existente: elegibilidade, agenda e aceite atômico continuam no mesmo lugar.
  async function openRide(rideId, driverId) {
    if (!dispatchRidesCache.some((r) => String(r.id) === String(rideId))) await loadDispatchRides();
    openDispatchAssignModal(rideId);
    if (driverId) document.querySelector(`#dispatch-assign-modal [data-driver-id="${CSS.escape(driverId)}"]`)?.click();
  }

  function renderStatus() {
    const el = $("ops-live"); if (!el) return;
    const stale = !snap || now() - Date.parse(snap.now) > 150000;
    el.dataset.ok = String(!failed && !stale);
    el.textContent = failed ? "Sem atualização: verifique a conexão" : snap ? `Atualizado às ${new Date(snap.now).toLocaleTimeString("pt-BR", { timeZone: "America/Manaus", hour: "2-digit", minute: "2-digit" })}${realtime ? "" : " · a cada minuto"}` : "Conectando…";
  }
  function render() { renderStatus(); renderAlerts(); renderOverview(); if (currentView === "ops") { renderTable(); drawMap(); } }

  function go(target) {
    const [view, arg] = target.split(":");
    if (view === "ops") { filter = { ...filter, state: arg || "all", search: "", category: "all" }; page = 0; syncFilters(); }
    switchView(view);
    if (view === "dispatch" && arg) document.querySelector(`#dispatch-status-tabs [data-dispatch-status="${arg}"]`)?.click();
    if (view === "ops" && arg) $("ops-table")?.scrollIntoView({ block: "start" }); else scrollTo(0, 0);
  }
  function syncFilters() { $("ops-state").value = filter.state; $("ops-category").value = filter.category; $("ops-search").value = filter.search; $("ops-sort").value = filter.sort; }

  function setup() {
    if (!$("view-ops")) return;
    document.addEventListener("click", async (e) => {
      const g = e.target.closest("[data-go]"); if (g) return go(g.dataset.go);
      if (e.target.closest("[data-retry]")) return load();
      const d = e.target.closest("[data-driver]"); if (d) return openDriver(d.dataset.driver);
      const a = e.target.closest("[data-ack]"); if (!a) return;
      a.disabled = true;
      try { await rpc("admin_ops_ack", { p_id: Number(a.dataset.ack) }); } catch { showNotification("O alerta não foi reconhecido. Tente de novo.", "error"); }
      load();
    });
    for (const [id, k] of [["ops-state", "state"], ["ops-category", "category"], ["ops-sort", "sort"]]) $(id).addEventListener("change", (e) => { filter[k] = e.target.value; page = 0; load(); });
    let typing; $("ops-search").addEventListener("input", (e) => { clearTimeout(typing); typing = setTimeout(() => { filter.search = e.target.value.trim(); page = 0; load(); }, 300); });
    $("ops-prev").onclick = () => { page--; load(); }; $("ops-next").onclick = () => { page++; load(); };
    $("ops-map-filter").onchange = (e) => { mapFilter = e.target.value; fitted = false; drawMap(); };
    $("ops-history").onclick = (e) => { history = !history; e.currentTarget.setAttribute("aria-pressed", String(history)); e.currentTarget.textContent = history ? "Ver só abertos" : "Ver histórico"; load(); };
    $("ops-driver").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
    $("ops-driver").addEventListener("close", () => { selected = null; });
    $("limits-form").addEventListener("submit", async (e) => {
      e.preventDefault(); const warn = +$("limit-warn").value, crit = +$("limit-crit").value, out = $("limits-feedback");
      if (!(warn >= 1 && crit > warn && crit <= 480)) { out.className = "feedback-msg error"; out.textContent = "O segundo limite deve ser maior que o primeiro, até 480 minutos."; return; }
      try { await rpc("admin_ops_limits", { p_warn: warn, p_crit: crit }); out.className = "feedback-msg success"; out.textContent = "Limites salvos."; load(); }
      catch { out.className = "feedback-msg error"; out.textContent = "Os limites não foram salvos. Tente de novo."; }
    });
    document.addEventListener("visibilitychange", () => { if (visible() && Date.now() - last > 15000) load(); });
    addEventListener("online", () => visible() && load());
    addEventListener("offline", () => { failed = true; renderStatus(); });
    // Os tempos avançam na tela sem consultar o banco. A consulta por minuto cobre queda do Realtime e mudança de faixa.
    setInterval(() => { if (!visible()) return; if (Date.now() - last > 55000) load(); else if (snap) render(); }, 30000);
  }

  window.srOps = {
    poke, setup,
    realtime(ok) { realtime = ok; renderStatus(); },
    start() { if (on) return; on = true; load().then(() => { if (snap) { $("limit-warn").value = snap.settings.warn; $("limit-crit").value = snap.settings.crit; } }); },
    stop() { on = false; seq++; snap = null; fleet = []; list = { rows: [], total: 0 }; alerts = { rows: [], total: 0 }; layer?.clearLayers(); fitted = false; $("ops-driver")?.close(); render(); },
    show() { if (on) { render(); load(); } if (map) setTimeout(() => map.invalidateSize(), 60); },
  };
})();
