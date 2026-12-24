/* SR Logística · Ocorrências, Avaliações e Aparelhos (V1.1).
   Tudo vem de RPCs que exigem public.is_admin(). Nenhuma ação aqui suspende contas. */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => escapeHtml(String(v ?? ""));
  const PAGE = 20;
  const clock = (v) => new Date(v).toLocaleString("pt-BR", { timeZone: "America/Manaus", day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
  const rpc = async (name, args) => { const { data, error } = await supabaseClient.rpc(name, args); if (error) throw error; return data; };
  const TYPES = { unpaid_fare: "Passageiro não pagou", lost_item: "Objeto esquecido", inappropriate_behavior: "Conduta inadequada", vehicle_damage: "Dano ou sujeira no carro", safety_threat: "Ameaça ou risco", route_dispute: "Problema no trajeto ou no valor", accident: "Acidente", harassment: "Assédio", unsafe_driving: "Direção perigosa", other: "Outro assunto" };
  const PRIORITY = { urgent: "Urgente", high: "Alta", medium: "Média", low: "Baixa" };
  const STATUS = { pending: "Aberta", under_review: "Em análise", resolved: "Resolvida" };
  const RIDE = { SEARCHING: "aguardando motorista", ACCEPTED: "a caminho do embarque", ARRIVED: "no embarque", IN_PROGRESS: "em viagem", COMPLETED: "concluída", CANCELLED: "cancelada" };
  const ROLE = { driver: "Motorista", passenger: "Passageiro" };
  const TONE = { urgent: "crit", high: "warn", medium: "ride", low: "offline" };
  const pill = (text, tone) => `<span class="ops-pill" data-s="${tone}">${text}</span>`;
  const kpi = (label, value) => `<div class="kpi"><span class="kpi-label">${label}</span><strong>${value}</strong></div>`;
  const stars = (n) => `<span class="care-stars" role="img" aria-label="${n} de 5 estrelas">${"★".repeat(n)}<i>${"★".repeat(5 - n)}</i></span>`;
  const fail = (what) => `<p class="empty-state" role="alert">Não foi possível carregar ${what}. <button type="button" class="text-link" data-care-retry>Tentar de novo</button></p>`;
  let inc = { status: "open", priority: "all", search: "", page: 0, rows: [], total: 0 }, rat = { target: "driver", days: 30, max: 5, search: "", page: 0, total: 0 }, dev = 0, open = null, seq = { i: 0, r: 0, d: 0 };

  function pager(prefix, state, one, many) {
    const pages = Math.max(1, Math.ceil(state.total / PAGE));
    $(`${prefix}-page`).textContent = `${state.total} ${state.total === 1 ? one : many} · página ${state.page + 1} de ${pages}`;
    $(`${prefix}-prev`).disabled = state.page === 0; $(`${prefix}-next`).disabled = state.page + 1 >= pages;
  }

  /* ---- Ocorrências ---- */
  async function loadIncidents() {
    const mine = ++seq.i;
    try {
      const d = await rpc("admin_incidents", { p_status: inc.status, p_priority: inc.priority, p_search: inc.search || null, p_limit: PAGE, p_offset: inc.page * PAGE, p_test: showHomologation });
      if (mine !== seq.i) return;
      inc.rows = d.rows; inc.total = d.total;
      const waiting = d.counts.pending + d.counts.under_review, badge = $("nav-incidents-count");
      badge.textContent = waiting; badge.hidden = !waiting;
      $("inc-kpis").innerHTML = kpi("Urgentes sem solução", d.counts.urgent) + kpi("Abertas", d.counts.pending) + kpi("Em análise", d.counts.under_review) + kpi("Resolvidas", d.counts.resolved);
      $("inc-list").innerHTML = d.rows.length ? `<div class="approval-table-wrap"><table class="approval-table ops-table"><thead><tr><th>Ocorrência</th><th>Prioridade</th><th>Quem relatou</th><th>Corrida</th><th>Situação</th><th>Responsável</th></tr></thead><tbody>${d.rows.map((r) => `<tr>
        <td data-label="Ocorrência"><button type="button" class="ops-name" data-incident="${esc(r.id)}">${TYPES[r.type] || "Ocorrência"}</button><small>${esc(r.protocol)} · ${clock(r.created_at)}</small></td>
        <td data-label="Prioridade">${pill(PRIORITY[r.priority], TONE[r.priority])}</td>
        <td data-label="Quem relatou">${esc(r.reporter)}<small>${ROLE[r.reporter_role] || ""}</small></td>
        <td data-label="Corrida">${r.ride ? `${esc(r.ride.passenger || "Passageiro")} e ${esc(r.ride.driver || "sem motorista")}<small>${esc([r.ride.plate, RIDE[r.ride.status]].filter(Boolean).join(" · "))}</small>` : "Sem corrida"}</td>
        <td data-label="Situação">${STATUS[r.status]}</td><td data-label="Responsável">${esc(r.assignee || "Ninguém")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty-state">Nenhuma ocorrência com esses filtros.</p>`;
      pager("inc", inc, "ocorrência", "ocorrências");
      if (open) drawIncident();
    } catch { if (mine === seq.i) $("inc-list").innerHTML = fail("as ocorrências"); }
  }
  const eventText = (e) => {
    const [a, b] = String(e.detail || "").split(" > ");
    return e.action === "assigned" ? "assumiu o atendimento" : e.action === "priority" ? `mudou a prioridade de ${PRIORITY[a] || a} para ${PRIORITY[b] || b}` : e.action === "status" ? `mudou a situação de ${STATUS[a] || a} para ${STATUS[b] || b}` : `${e.visible ? "respondeu a quem relatou" : "anotou"}: ${e.detail}`;
  };
  function drawIncident() {
    const r = inc.rows.find((x) => x.id === open), dlg = $("incident-dialog"); if (!r) return;
    const row = (k, v) => v ? `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>` : "";
    const wa = buildSafeWhatsAppUrlAdmin(r.phone, `Olá! Aqui é a Central da SR Logística, sobre a ocorrência ${r.protocol}.`);
    dlg.innerHTML = `<header><h2 id="incident-title">${TYPES[r.type] || "Ocorrência"}</h2><button type="button" class="icon-btn" data-close aria-label="Fechar"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>
      <p>${pill(PRIORITY[r.priority], TONE[r.priority])} ${STATUS[r.status]} · ${esc(r.protocol)}</p><p class="care-text">${esc(r.description)}</p>
      <dl>${row("Relatada em", clock(r.created_at))}${row("Quem relatou", `${r.reporter} (${(ROLE[r.reporter_role] || "conta").toLowerCase()})`)}${row("Valor informado", r.amount ? Number(r.amount).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "")}${row("Objeto", r.item)}${row("Observações", r.notes)}
      ${r.ride ? row("Passageiro", r.ride.passenger) + row("Motorista", [r.ride.driver, r.ride.plate].filter(Boolean).join(", ")) + row("Embarque", r.ride.pickup) + row("Destino", r.ride.dropoff) + row("Corrida", `${RIDE[r.ride.status] || r.ride.status}, código ${String(r.ride.id).slice(-6)}`) : ""}${row("Responsável", r.assignee || "Ninguém")}</dl>
      <div class="ops-actions">${wa ? `<a class="btn btn-secondary" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` : ""}${r.status !== "resolved" ? `<button type="button" class="btn btn-secondary" data-take>Assumir atendimento</button>` : ""}</div>
      <form id="incident-form"><div class="form-group"><label for="inc-new-status">Situação</label><select id="inc-new-status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === r.status ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <div class="form-group"><label for="inc-new-priority">Prioridade</label><select id="inc-new-priority">${Object.entries(PRIORITY).map(([k, v]) => `<option value="${k}" ${k === r.priority ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <div class="form-group"><label for="inc-note">Anotação</label><textarea id="inc-note" rows="3" maxlength="2000"></textarea></div>
      <label class="care-check"><input type="checkbox" id="inc-visible"> Mostrar esta anotação a quem relatou</label>
      <button type="submit" class="btn btn-primary">Salvar</button><div id="inc-feedback" class="feedback-msg" aria-live="polite"></div></form>
      <h3>Histórico</h3>${r.events.length ? `<ul class="care-log">${r.events.map((e) => `<li><strong>${esc(e.actor || "Sistema")}</strong> ${esc(eventText(e))}<small>${clock(e.at)}</small></li>`).join("")}</ul>` : `<p class="empty-state">Ainda sem atendimento.</p>`}`;
    dlg.querySelector("[data-close]").onclick = () => dlg.close();
    const take = dlg.querySelector("[data-take]"); if (take) take.onclick = () => update({ p_take: true });
    $("incident-form").onsubmit = (e) => {
      e.preventDefault(); const status = $("inc-new-status").value, priority = $("inc-new-priority").value, note = $("inc-note").value.trim();
      if (status === "resolved" && r.status !== "resolved" && !note) { $("inc-feedback").className = "feedback-msg error"; $("inc-feedback").textContent = "Descreva a solução antes de resolver."; $("inc-note").focus(); return; }
      update({ p_status: status === r.status ? null : status, p_priority: priority === r.priority ? null : priority, p_note: note || null, p_visible: $("inc-visible").checked });
    };
    if (!dlg.open) dlg.showModal();
  }
  async function update(args) {
    const id = open, buttons = $("incident-dialog").querySelectorAll("button"); buttons.forEach((b) => { b.disabled = true; });
    try {
      if (!await rpc("admin_incident_update", { p_id: id, ...args })) throw new Error("ausente");
      showNotification("Ocorrência atualizada.", "success");
      // Resolvida sai do filtro de abertas: fecha em vez de mostrar dados antigos.
      await loadIncidents(); if (!inc.rows.some((x) => x.id === id)) $("incident-dialog").close();
      window.srOps?.poke();
    } catch { buttons.forEach((b) => { b.disabled = false; }); $("inc-feedback").className = "feedback-msg error"; $("inc-feedback").textContent = "A ocorrência não foi atualizada. Tente de novo."; }
  }

  /* ---- Avaliações ---- */
  async function loadRatings() {
    const mine = ++seq.r;
    try {
      const d = await rpc("admin_ratings", { p_target: rat.target, p_days: rat.days || null, p_max_stars: rat.max, p_search: rat.search || null, p_limit: PAGE, p_offset: rat.page * PAGE, p_test: showHomologation });
      if (mine !== seq.r) return;
      rat.total = d.total; const s = d.summary, all = Object.values(d.distribution || {}).reduce((a, b) => a + b, 0);
      $("rat-kpis").innerHTML = kpi("Média", s.avg == null ? "—" : Number(s.avg).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })) + kpi("Avaliações", s.count) + kpi("Com 1 ou 2 estrelas", s.negative) + kpi("Ocultadas", s.hidden) + kpi("Aguardando publicação", s.waiting);
      $("rat-dist").innerHTML = [5, 4, 3, 2, 1].map((n) => `<div><span>${n}</span><i><b style="width:${all ? (100 * d.distribution[n]) / all : 0}%"></b></i><span>${d.distribution[n]}</span></div>`).join("");
      $("rat-people").innerHTML = d.people.length ? `<ul class="care-log">${d.people.slice(0, 10).map((p) => `<li><button type="button" class="ops-name" data-person="${esc(p.name)}">${esc(p.name)}</button> ${Number(p.avg).toLocaleString("pt-BR", { minimumFractionDigits: 1 })} em ${p.count} ${p.count === 1 ? "avaliação" : "avaliações"}${p.negative ? `<small>${p.negative} com 1 ou 2 estrelas</small>` : ""}</li>`).join("")}</ul>` : `<p class="empty-state">Nenhuma avaliação no período.</p>`;
      $("rat-list").innerHTML = d.rows.length ? `<ul class="care-log">${d.rows.map((r) => `<li ${r.hidden_at ? 'class="quiet"' : ""}>${stars(r.stars)} <strong>${esc(r.target)}</strong> avaliado por ${esc(r.author)}<small>${clock(r.created_at)} · corrida ${esc(String(r.ride_id).slice(-6))}${r.waiting ? " · aguardando publicação" : ""}${r.hidden_at ? ` · oculta: ${esc(r.hidden_reason)}` : ""}</small>
        ${r.reasons?.length ? `<small>${esc(r.reasons.join(", "))}</small>` : ""}${r.comment ? `<p class="care-text">${esc(r.comment)}</p>` : ""}<button type="button" class="btn btn-secondary btn-mini" data-rate="${esc(r.ride_id)}" data-author="${esc(r.author_role)}" data-hide="${!r.hidden_at}">${r.hidden_at ? "Voltar a contar" : "Ocultar da média"}</button></li>`).join("")}</ul>` : `<p class="empty-state">Nenhuma avaliação com esses filtros.</p>`;
      $("rat-mod").innerHTML = d.moderation.length ? `<ul class="care-log">${d.moderation.map((m) => `<li><strong>${esc(m.actor || "Administrador")}</strong> ${m.detail.days ? `mudou o prazo para ${m.detail.days} dias` : `${m.detail.hide ? "ocultou" : "voltou a contar"} uma avaliação da corrida ${esc(String(m.detail.ride).slice(-6))}: ${esc(m.detail.reason)}`}<small>${clock(m.at)}</small></li>`).join("")}</ul>` : `<p class="empty-state">Nenhuma moderação feita.</p>`;
      if (document.activeElement !== $("rat-window")) $("rat-window").value = d.window_days;
      pager("rat", rat, "avaliação", "avaliações");
    } catch { if (mine === seq.r) $("rat-list").innerHTML = fail("as avaliações"); }
  }
  function moderate(b) {
    const hide = b.dataset.hide === "true", dlg = $("incident-dialog"); open = null;
    dlg.innerHTML = `<header><h2 id="incident-title">${hide ? "Ocultar avaliação" : "Voltar a contar avaliação"}</h2><button type="button" class="icon-btn" data-close aria-label="Fechar"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>
      <p>${hide ? "Ela sai da média, mas continua registrada." : "Ela volta a entrar na média."}</p><form id="mod-form"><div class="form-group"><label for="mod-reason">Motivo</label><textarea id="mod-reason" rows="3" minlength="3" maxlength="300" required></textarea></div><button type="submit" class="btn btn-primary">Confirmar</button><div id="mod-feedback" class="feedback-msg error" aria-live="polite"></div></form>`;
    dlg.querySelector("[data-close]").onclick = () => dlg.close();
    $("mod-form").onsubmit = async (e) => {
      e.preventDefault(); const send = e.target.querySelector("button"); send.disabled = true;
      try { await rpc("admin_rating_moderate", { p_ride: b.dataset.rate, p_author: b.dataset.author, p_hide: hide, p_reason: $("mod-reason").value.trim() }); dlg.close(); loadRatings(); }
      catch { send.disabled = false; $("mod-feedback").textContent = "A moderação não foi salva. Informe o motivo e tente de novo."; }
    };
    dlg.showModal();
  }

  /* ---- Aparelhos ---- */
  const PLATFORM = { pwa: "PWA", android: "Android", ios: "iOS" };
  const PERMIT = { granted: "liberado", denied: "bloqueado", default: "não perguntado", undetermined: "não perguntado", always: "sempre", foreground: "só com o app aberto", while_in_use: "só com o app aberto" };
  async function loadDevices() {
    const mine = ++seq.d;
    try {
      const d = await rpc("admin_devices", { p_limit: PAGE, p_offset: dev * PAGE, p_test: showHomologation }); if (mine !== seq.d) return;
      $("dev-kpis").innerHTML = d.summary.map((s) => `<div class="kpi"><span class="kpi-label">${s.app === "driver" ? "Motorista" : "Passageiro"}, ${PLATFORM[s.platform] || esc(s.platform)}</span><strong>${s.count}</strong><small>${s.recent} em 7 dias, ${s.notifications} com alertas liberados</small></div>`).join("");
      $("dev-list").innerHTML = d.rows.length ? `<div class="approval-table-wrap"><table class="approval-table ops-table"><thead><tr><th>Pessoa</th><th>Aplicativo</th><th>Alertas</th><th>Localização</th><th>Última abertura</th></tr></thead><tbody>${d.rows.map((r) => `<tr><td data-label="Pessoa">${esc(r.name)}</td><td data-label="Aplicativo">${r.app === "driver" ? "Motorista" : "Passageiro"}<small>${PLATFORM[r.platform] || esc(r.platform)} ${esc(r.version || "")}</small></td><td data-label="Alertas">${PERMIT[r.notifications] || "não informado"}<small>${r.last_error ? `falha: ${esc(r.last_error)}` : r.platform === "pwa" ? "" : r.push ? "aparelho registrado para push" : "sem registro de push"}</small></td><td data-label="Localização">${PERMIT[r.location] || "não informado"}</td><td data-label="Última abertura">${clock(r.last_seen)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty-state">Nenhum aparelho registrado ainda.</p>`;
      pager("dev", { total: d.total, page: dev }, "aparelho", "aparelhos");
    } catch { if (mine === seq.d) $("dev-list").innerHTML = fail("os aparelhos"); }
  }

  const VIEWS = { incidents: loadIncidents, ratings: loadRatings, security: loadDevices };
  function setup() {
    if (!$("view-incidents")) return;
    const later = (fn) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, 300); }; };
    const bind = (id, state, k, load, num) => $(id).addEventListener("change", (e) => { state[k] = num ? +e.target.value : e.target.value; state.page = 0; load(); });
    bind("inc-status", inc, "status", loadIncidents); bind("inc-priority", inc, "priority", loadIncidents);
    bind("rat-target", rat, "target", loadRatings); bind("rat-days", rat, "days", loadRatings, true); bind("rat-max", rat, "max", loadRatings, true);
    const si = later(loadIncidents), sr = later(loadRatings);
    $("inc-search").addEventListener("input", (e) => { inc.search = e.target.value.trim(); inc.page = 0; si(); });
    $("rat-search").addEventListener("input", (e) => { rat.search = e.target.value.trim(); rat.page = 0; sr(); });
    for (const [p, state, load] of [["inc", inc, loadIncidents], ["rat", rat, loadRatings]]) { $(`${p}-prev`).onclick = () => { state.page--; load(); }; $(`${p}-next`).onclick = () => { state.page++; load(); }; }
    $("dev-prev").onclick = () => { dev--; loadDevices(); }; $("dev-next").onclick = () => { dev++; loadDevices(); };
    $("incident-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
    $("incident-dialog").addEventListener("close", () => { open = null; });
    document.addEventListener("click", (e) => {
      const i = e.target.closest("[data-incident]"); if (i) { open = i.dataset.incident; return drawIncident(); }
      const p = e.target.closest("[data-person]"); if (p) { rat.search = $("rat-search").value = p.dataset.person; rat.page = 0; return loadRatings(); }
      const r = e.target.closest("[data-rate]"); if (r) return moderate(r);
      if (e.target.closest("[data-care-retry]")) VIEWS[currentView]?.();
    });
    $("rat-window-form").addEventListener("submit", async (e) => {
      e.preventDefault(); const days = +$("rat-window").value, out = $("rat-window-feedback");
      if (!(Number.isInteger(days) && days >= 1 && days <= 60)) { out.className = "feedback-msg error"; out.textContent = "Escolha de 1 a 60 dias."; return; }
      try { await rpc("admin_rating_window", { p_days: days }); out.className = "feedback-msg success"; out.textContent = "Prazo salvo. Vale para as próximas avaliações."; loadRatings(); }
      catch { out.className = "feedback-msg error"; out.textContent = "O prazo não foi salvo. Tente de novo."; }
    });
  }
  window.srCare = {
    setup, show(view) { VIEWS[view]?.(); }, start() { loadIncidents(); },
    stop() { seq.i++; seq.r++; seq.d++; inc.rows = []; open = null; $("incident-dialog")?.close(); for (const id of ["inc-kpis", "inc-list", "rat-kpis", "rat-dist", "rat-people", "rat-list", "rat-mod", "dev-kpis", "dev-list", "incident-dialog"]) $(id)?.replaceChildren(); $("nav-incidents-count").hidden = true; },
  };
})();
