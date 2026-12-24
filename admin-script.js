/**
 * SR Logística & Transporte - Painel Admin
 * Gerenciamento completo de Motoristas, Passageiros e Comunicados
 */

// Configuração única do site, sem fallback entre ambientes.
const supabaseClient = window.SR_CONFIG?.SUPABASE_URL &&
  window.supabaseClient?.supabaseUrl === window.SR_CONFIG.SUPABASE_URL
  ? window.supabaseClient : null;

// Estado Global
let currentView = "overview";
let currentDriverTab = "pending";
let currentPassengerTab = "pending";
let currentAlterationTab = "pending";
let passengerSearchQuery = "";
let passengerCompanyFilter = "";
let passengerBaseSearchQuery = "";
let alterationSearchQuery = "";
let alterationUserTypeFilter = "all";
let currentAdminRole = "none";
let currentAdminUserId = null;
let adminUsersList = [];
let adminAuditLogsList = [];
let adminCandidatesList = [];
let pendingAdminAction = null;

function isMigration016Enabled() {
  return (
    typeof window !== "undefined" &&
    Boolean(window.SR_CONFIG && window.SR_CONFIG.FEATURES && window.SR_CONFIG.FEATURES.MIGRATION_016_ENABLED === true)
  );
}

function buildSafeWhatsAppUrlAdmin(phone, message) {
  if (typeof window !== "undefined" && window.SR_CONFIG && typeof window.SR_CONFIG.buildSafeWhatsAppUrl === "function") {
    return window.SR_CONFIG.buildSafeWhatsAppUrl(phone, message);
  }
  if (!phone) return null;
  let digits = String(phone).replace(/\D/g, "");
  if (digits.length === 12 || digits.length === 13) {
    if (!digits.startsWith("55")) return null;
    digits = digits.slice(2);
  }
  if (digits.length !== 10 && digits.length !== 11) return null;
  if (/^(\d)\1+$/.test(digits)) return null;
  const ddd = Number(digits.slice(0, 2));
  if (Number.isNaN(ddd) || ddd < 11 || ddd > 99) return null;
  if (digits.length === 11 && digits[2] !== "9" && digits[2] !== "8") return null;
  const base = "https://wa.me/55" + digits;
  return message ? base + "?text=" + encodeURIComponent(message) : base;
}

let motoristasCache = [];

try {
  localStorage.removeItem("sr_motoristas_cache");
} catch {
  // Armazenamento local indisponivel.
}
let passageirosCache = [];
let solicitacoesCache = [];
let empresasCache = [];
let postsCache = [];
let corridasCache = [];

// Filtros de Empresas Conveniadas
let companySearchQuery = "";
let companyStatusFilter = "all";

// Estado do Relatório de Corridas e Faturamento
let currentReportPeriod = "CURRENT_MONTH";
let currentReportPassenger = "ALL";
let currentReportStatus = "COMPLETED";
let customReportStart = "";
let customReportEnd = "";

// O monitor de sessão em tempo real é configurado em setupAuthStateListener() na inicialização

const LOCATION_FIELDS = new Set(["latitude", "longitude", "lat", "lng", "last_location_at", "updated_at"]);
function onlyLocationChanged({ eventType, new: row }) {
  const known = eventType === "UPDATE" && motoristasCache.find((m) => m.id === row?.id);
  if (!known) return false;
  const same = MOTORISTA_COLUNAS.split(",").every((k) => LOCATION_FIELDS.has(k) || !(k in row) || JSON.stringify(row[k]) === JSON.stringify(known[k]));
  if (same) for (const k of LOCATION_FIELDS) if (k in row) known[k] = row[k];
  return same;
}

// Sincronização em tempo real via Supabase Realtime
function setupRealtimeSubscriptions() {
  if (!supabaseClient || typeof supabaseClient.channel !== "function") return;
  try {
    supabaseClient
      .channel("admin-realtime-sync")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "passageiros" },
        () => {
          loadPassageiros();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "motoristas" },
        (change) => {
          window.srOps?.poke();
          // Posição nova chega a cada poucos segundos: atualiza a linha sem recarregar a frota inteira.
          if (!onlyLocationChanged(change)) loadMotoristas();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "solicitacoes_alteracao" },
        () => {
          loadSolicitacoes();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "rides" },
        () => {
          window.srOps?.poke();
          loadDispatchRides();
          loadCorridasReports();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "corridas" },
        () => {
          loadDispatchRides();
          loadCorridasReports();
        }
      );

    if (isMigration016Enabled()) {
      supabaseClient
        .channel("admin-realtime-mig016")
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "admin_users" },
          () => {
            if (currentView === "admins") {
              loadAdminsModule();
            }
          }
        )
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "admin_audit_logs" },
          () => {
            if (currentView === "admins") {
              loadAdminAuditLogsList();
            }
          }
        )
        .subscribe();
    }

    supabaseClient.channel("admin-realtime-sync").subscribe((status) => window.srOps?.realtime(status === "SUBSCRIBED"));

    // Garante a fila atualizada mesmo se o Realtime cair. Não interrompe uma inspeção aberta.
    const refreshPhotoQueue = async () => {
      if (document.visibilityState !== "visible" || currentAdminRole === "none" ||
          document.querySelector("#photo-preview-modal:not(.hidden), #passenger-modal:not(.hidden), #driver-modal:not(.hidden)")) return;
      const { data } = await supabaseClient.auth.getSession();
      if (data?.session) await Promise.all([loadSolicitacoes(), loadPassageiros()]);
    };
    setInterval(refreshPhotoQueue, 60000);
  } catch (err) {
    console.warn("Aviso ao inicializar Realtime sync:", err);
  }
}

// Inicialização unificada e segura do painel administrativo
function initAdmin() {
  setupNavigation();
  setupDispatchModule();
  window.srOps?.setup();
  window.srCare?.setup();
  setupTheme();
  setupAdminsModule();
  setupPasswordToggles();
  setupLoginForm();
  setupGoogleLogin();
  setupForgotPasswordModal();
  setupResetPasswordModal();
  setupSecurityForm();
  setupPostsForm();
  setupDriverModal();
  setupPassengerModal();
  setupPassengerFilters();
  setupCompanyModal();
  setupCompanyFilters();
  setupReportsView();
  setupPhotoModal();
  setupAlterationFilters();
  setupAlterationSimModal();
  setupAlterationRejectModal();
  setupRealtimeSubscriptions();
  setupAuthStateListener();
  checkSession();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initAdmin);
} else {
  initAdmin();
}

// --- GESTÃO E INSPEÇÃO DE FOTOS DE PERFIL (AVATARES) ---
let currentPhotoInspection = {
  id: null,
  type: null, // 'passenger' | 'driver'
  url: null,
  name: null,
  status: "Pendente"
};

document.addEventListener("DOMContentLoaded", () => {
  for (const id of ["pass-photo-status", "driver-photo-status"]) {
    const field = document.getElementById(id);
    if (field) {
      field.disabled = true;
      field.value = "Pendente";
      field.title = "Use a inspeção da foto para decidir.";
    }
  }
});

// Keep the original reference for decisions. Signed URLs belong only to the view.
const photoLoads = new WeakMap();
supabaseClient?.auth.onAuthStateChange(event => {
  if (event !== "SIGNED_OUT") return;
  document.querySelectorAll("img[data-admin-photo]").forEach(img => {
    clearTimeout(photoLoads.get(img)?.timer);
    photoLoads.delete(img);
    img.removeAttribute("src");
  });
});
function displayAdminPhoto(img) {
  const ref = img.dataset.adminPhoto;
  const previous = photoLoads.get(img);
  if (previous?.ref === ref) return;
  clearTimeout(previous?.timer);
  const state = { ref };
  photoLoads.set(img, state);
  const current = () => img.isConnected && photoLoads.get(img) === state;
  img.removeAttribute("src");
  if (!ref) return;
  async function resolve() {
    if (!current()) return;
    try {
      let path;
      // Base64 images are still used by legacy registrations and Admin forms.
      // Keep them renderable while keeping arbitrary data URLs out of the DOM.
      if (/^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i.test(ref)) {
        img.src = ref;
        return;
      }
      if (ref.startsWith("storage://avatars/")) {
        path = ref.slice("storage://avatars/".length);
      } else {
        const url = new URL(ref);
        const match = url.pathname.match(/^\/storage\/v1\/object\/(?:public|sign)\/avatars\/(.+)$/);
        if (!match) {
          if (url.protocol === "https:") img.src = url.href;
          return;
        }
        if (url.origin !== new URL(supabaseClient.supabaseUrl).origin) return;
        path = decodeURIComponent(match[1]);
      }
      if (!path || path.split("/").some(part => !part || part === "." || part === "..")) return;
      const { data, error } = await supabaseClient.storage.from("avatars").createSignedUrl(path, 120);
      if (!current()) return;
      if (error || !data?.signedUrl) throw Error("Photo unavailable");
      img.src = data.signedUrl;
      state.timer = setTimeout(resolve, 105000);
    } catch {
      if (current()) {
        img.removeAttribute("src");
        img.dispatchEvent(new Event("error"));
      }
    }
  }
  void resolve();
}

new MutationObserver(records => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches("img[data-admin-photo]")) displayAdminPhoto(node);
      node.querySelectorAll("img[data-admin-photo]").forEach(displayAdminPhoto);
    }
  }
}).observe(document.documentElement, { childList: true, subtree: true });

function getAvatarUrl(item) {
  if (!item) return null;
  const url = item.foto_url || item.avatar_url;
  if (typeof url === "string" && url.trim().length > 0) {
    return url.trim();
  }
  return null;
}

// Somente objetos versionados do Storage podem receber uma nova aprovação.
function isVersionedPhoto(url) {
  return /^(storage:\/\/avatars\/|https:\/\/api\.srlogisticatrasporte\.com\.br\/storage\/v1\/object\/public\/avatars\/)[0-9a-f-]{36}\/(passenger|driver)_[a-f0-9]{64}\.(jpg|png|webp)$/.test(url || "");
}

// Contas de homologação usam o domínio reservado .invalid e ficam fora da operação comercial.
const showHomologation = new URLSearchParams(location.search).get("homologacao") === "1";
const homologationIds = new Set();
function isOperationalRecord(row) {
  if (showHomologation || !/\.invalid$/i.test(String(row?.email || "").trim())) return true;
  homologationIds.add(String(row.id));
  solicitacoesCache = solicitacoesCache.filter(s => String(s.usuario_id) !== String(row.id));
  return false;
}

const PHOTO_ERRORS = {
  ADMIN_REQUIRED: "Sessão sem permissão administrativa. Entre novamente.",
  UNVERSIONED_PHOTO: "Esta foto é de um formato antigo. Peça um novo envio pelo aplicativo.",
  PHOTO_OBJECT_UNAVAILABLE: "O arquivo não existe mais no Storage. Peça um novo envio.",
  STALE_PHOTO: "A foto mudou depois que a tela foi aberta. Atualize a lista e analise novamente.",
  STALE_REQUEST: "Esta solicitação já foi processada. Atualize a lista.",
  AMBIGUOUS_REQUEST: "Há mais de uma solicitação para a mesma foto. Analise pela fila de solicitações.",
  PHOTO_CONFLICT: "O cadastro tem duas fotos divergentes. Peça um novo envio.",
  MISSING_OWNER: "O cadastro oficial deste usuário não existe."
};

function officialPhotoStatus(item) {
  const value = String(item?.foto_status ?? "").trim().toLowerCase();
  if (!getAvatarUrl(item)) return "Sem Foto";
  if (item.foto_url && item.avatar_url && item.foto_url !== item.avatar_url) return "Conflito";
  if (["aprovada", "aprovado", "approved"].includes(value)) return "Aprovada";
  if (["reprovado","reprovada","rejeitado","rejeitada","recusado","recusada","rejected","blocked","bloqueado","suspenso","suspended"].includes(value)) return "Rejeitada";
  return "Pendente";
}

function photoStatusText(status, pendingText = "Foto Pendente") {
  if (status === "Aprovada") return "Foto Aprovada";
  if (status === "Rejeitada") return "Foto Reprovada";
  if (status === "Sem Foto") return "Sem Foto";
  if (status === "Conflito") return "Foto em Conflito";
  return pendingText;
}

async function reviewPhoto(target, id, url, approve, reason = null, request = null) {
  if (!url) throw new Error("Foto indisponível para revisão.");
  const { data, error } = await supabaseClient.rpc("admin_review_photo", {
    p_target: target, p_id: id, p_url: url, p_approve: approve,
    p_reason: reason, p_request: request == null ? null : String(request)
  });
  if (PHOTO_ERRORS[error?.message]) throw new Error(PHOTO_ERRORS[error.message]);
  if (error || data?.record?.id !== id ||
      (request != null && (String(data.request?.id) !== String(request) ||
       data.request.status !== (approve ? "Aprovado" : "Rejeitado")))) {
    throw new Error("Decisão não confirmada. Recarregue a imagem e confira o pedido.");
  }
  return data;
}

async function reviewReplacement(item, approve, reason = null) {
  const target = item.tipo_usuario === "passageiro" ? "passageiros" : "motoristas";
  const next = item.dados_novos;
  await reviewPhoto(target, item.usuario_id, next.foto_url || next.avatar_url, approve, reason, item.id);
  await Promise.all([loadSolicitacoes(), target === "passageiros" ? loadPassageiros() : loadMotoristas()]);
  showNotification("Decisão da foto registrada.", "success");
}

window.analyzeRequestedPhoto = function(requestId) {
  const request = solicitacoesCache.find(row => String(row.id) === String(requestId));
  if (!request || request.tipo_alteracao !== "foto" || request.status !== "Pendente")
    return showNotification("Solicitação de foto indisponível ou já processada.", "warning");
  const user = request.tipo_usuario === "passageiro"
    ? passageirosCache.find(row => String(row.id) === String(request.usuario_id))
    : motoristasCache.find(row => String(row.id) === String(request.usuario_id));
  const url = request.dados_novos?.foto_url || request.dados_novos?.avatar_url;
  if (!user || !url) return showNotification("Foto submetida indisponível para análise.", "warning");
  openPhotoPreview(user.id, request.tipo_usuario === "motorista" ? "driver" : "passenger",
    user.nome_social || user.nome || request.usuario_nome, request.tipo_usuario,
    url, "Pendente", request.id);
};

function renderAvatarHTML(item, type = "passenger", request = null) {
  const photoUrl = getAvatarUrl(item);
  const name =
    item.nome_social ||
    item.nome ||
    item.name ||
    (type === "driver" ? "Motorista" : "Passageiro");
  const initial = (name || "U").charAt(0).toUpperCase();
  const isDriver = type === "driver";
  const roleLabel = isDriver
    ? `Motorista (${resolveDriverOperationalType(item) || "modalidade pendente"})`
    : `Passageiro (${item.empresa || "SR Convênio"})`;
  const photoStatus = officialPhotoStatus(item);
  const itemId = item.id || "";

  // Escapar para uso em atributos inline onclick
  const previewArgs = escapeHtml(JSON.stringify([itemId, type, name, roleLabel, photoUrl || "", photoStatus, request]).slice(1, -1));

  if (photoUrl) {
    return `
      <div class="user-avatar-cell" onclick="openPhotoPreview(${previewArgs})" title="Clique para inspecionar foto de perfil ampliada">
        <img data-admin-photo="${escapeHtml(photoUrl)}" class="avatar-img-thumb ${isDriver ? 'driver' : ''}" alt="${escapeHtml(name)}" onerror="this.style.display='none'; this.nextElementSibling.classList.remove('hidden');">
        <div class="avatar-initials-thumb ${isDriver ? 'driver' : ''} hidden">${initial}</div>
        <div class="avatar-zoom-badge"><i class="fas fa-magnifying-glass"></i></div>
      </div>
    `;
  }

  return `
    <div class="user-avatar-cell" onclick="openPhotoPreview(${previewArgs})" title="Perfil sem foto carregada (iniciais)">
      <div class="avatar-initials-thumb ${isDriver ? 'driver' : ''}">${initial}</div>
      <div class="avatar-zoom-badge"><i class="fas fa-user"></i></div>
    </div>
  `;
}

window.openPhotoPreview = function (id, type, name, role, photoUrl, photoStatus, request = null) {
  const modal = document.getElementById("photo-preview-modal");
  if (!modal) return;

  currentPhotoInspection = {
    request, id: id,
    type: type,
    url: photoUrl || "",
    name: name || "Usuário",
    status: photoStatus || "Pendente"
  };

  const nameEl = document.getElementById("photo-preview-name");
  const roleEl = document.getElementById("photo-preview-role");
  const imgEl = document.getElementById("photo-preview-img");
  const placeholderEl = document.getElementById("photo-preview-placeholder");
  const statusBadge = document.getElementById("photo-preview-status-badge");

  if (nameEl) nameEl.textContent = name;
  if (roleEl) roleEl.textContent = role;

  if (photoUrl && photoUrl.trim() !== "") {
    if (imgEl) {
      imgEl.dataset.adminPhoto = photoUrl;
      displayAdminPhoto(imgEl);
      imgEl.classList.remove("hidden");
    }
    if (placeholderEl) placeholderEl.classList.add("hidden");
  } else {
    if (imgEl) {
      imgEl.dataset.adminPhoto = "";
      displayAdminPhoto(imgEl);
      imgEl.classList.add("hidden");
    }
    if (placeholderEl) {
      placeholderEl.textContent = (name || "U").charAt(0).toUpperCase();
      placeholderEl.classList.remove("hidden");
    }
  }

  if (statusBadge) {
    const isApproved = photoStatus === "Aprovada";
    const isRejected = photoStatus === "Rejeitada";
    statusBadge.innerHTML = `
      <span class="photo-status-badge ${isApproved ? 'approved' : isRejected ? 'rejected' : 'pending'}">
        <i class="fas ${isApproved ? 'fa-check-circle' : isRejected ? 'fa-circle-xmark' : 'fa-clock'}"></i>
        ${isApproved ? 'Foto Homologada' : isRejected ? 'Foto Reprovada' : 'Foto em Análise / Aguardando Aprovação'}
      </span>
    `;
  }

  const hasSubmission = typeof photoUrl === "string" && photoUrl.trim().length > 0;
  for (const buttonId of ["btn-approve-photo", "btn-reject-photo"]) {
    const button = document.getElementById(buttonId);
    if (button) {
      button.disabled = !hasSubmission;
      button.title = hasSubmission ? "" : "Não há foto submetida para analisar";
    }
  }
  const approveButton = document.getElementById("btn-approve-photo");
  if (approveButton && hasSubmission && (photoStatus === "Aprovada" || !isVersionedPhoto(photoUrl))) {
    approveButton.disabled = true;
    approveButton.title = photoStatus === "Aprovada" ? "Esta foto já está aprovada" : PHOTO_ERRORS.UNVERSIONED_PHOTO;
  }

  modal.classList.remove("hidden");
};

window.analyzePassengerPhoto = function(id) {
  const p = passageirosCache.find(row => String(row.id) === String(id));
  const request = solicitacoesCache.find(row => row.status === "Pendente" && row.tipo_alteracao === "foto" && row.tipo_usuario === "passageiro" && String(row.usuario_id) === String(id));
  const url = request?.dados_novos?.foto_url || request?.dados_novos?.avatar_url || getAvatarUrl(p);
  if (!p || !url) return showNotification("Não há foto submetida para analisar.", "warning");
  openPhotoPreview(p.id, "passenger", p.nome_social || p.nome || "Passageiro",
    `Passageiro (${p.empresa || "SR Convênio"})`, url, request ? "Pendente" : officialPhotoStatus(p), request?.id || null);
};

window.analyzeDriverPhoto = function(id) {
  const m = motoristasCache.find(row => String(row.id) === String(id));
  const request = solicitacoesCache.find(row => row.status === "Pendente" && row.tipo_alteracao === "foto" && row.tipo_usuario === "motorista" && String(row.usuario_id) === String(id));
  const url = request?.dados_novos?.foto_url || request?.dados_novos?.avatar_url || getAvatarUrl(m);
  if (!m || !url) return showNotification("Não há foto submetida para analisar.", "warning");
  openPhotoPreview(m.id, "driver", m.nome_social || m.nome || "Motorista",
    `Motorista (${resolveDriverOperationalType(m) || "modalidade pendente"})`, url, request ? "Pendente" : officialPhotoStatus(m), request?.id || null);
};

// Regulariza cadastro sem imagem: registra o pedido, que aparece no aplicativo do titular.
window.requestPhotoUpload = async function(id, type) {
  const target = type === "driver" ? "motoristas" : "passageiros";
  if (hasPhotoSubmission(id, type)) return showNotification("Já existe foto para analisar. Atualize a lista.", "warning");
  const reason = prompt("Mensagem que o usuário verá no aplicativo:", "Envie uma foto nítida do seu rosto para concluir a análise.");
  if (!reason?.trim()) return;
  try {
    await requireConfirmedAdmin();
    await saveRegistration(target, id, {
      foto_status: "Pendente", foto_motivo_rejeicao: reason.trim(), updated_at: new Date().toISOString()
    });
    await (type === "driver" ? loadMotoristas() : loadPassageiros());
    showNotification("Pedido de foto registrado. O usuário verá a mensagem no aplicativo.", "success");
  } catch (err) {
    showNotification("Erro ao pedir a foto: " + err.message, "error");
  }
};

function photoActionHTML(row, type) {
  const driver = type === "driver";
  const style = "padding:4px 8px; font-size:12px; min-height:28px; margin-right:4px;";
  if (hasPhotoSubmission(row.id, type))
    return `<button class="btn btn-secondary" style="${style}" onclick="${driver ? "analyzeDriverPhoto" : "analyzePassengerPhoto"}('${row.id}')" title="Analisar foto"><i class="fas fa-camera"></i> Analisar Foto</button>`;
  return `<button class="btn btn-secondary" style="${style}" onclick="requestPhotoUpload('${row.id}', '${type}')" title="${row.foto_motivo_rejeicao ? "Envio já solicitado. Clique para repetir." : "Nenhuma foto submetida"}"><i class="fas fa-paper-plane"></i> ${row.foto_motivo_rejeicao ? "Foto solicitada" : "Solicitar foto"}</button>`;
}

function hasPhotoSubmission(id, type) {
  const target = type === "driver" ? "motorista" : "passageiro";
  const records = type === "driver" ? motoristasCache : passageirosCache;
  const user = records.find(row => String(row.id) === String(id));
  return !!getAvatarUrl(user) || solicitacoesCache.some(row => row.status === "Pendente" && row.tipo_alteracao === "foto" && row.tipo_usuario === target && String(row.usuario_id) === String(id) && !!(row.dados_novos?.foto_url || row.dados_novos?.avatar_url));
}

window.viewDriver = function(id) {
  const m = motoristasCache.find(row => String(row.id) === String(id));
  if (!m) return showNotification("Motorista não encontrado. Atualize a lista.", "error");
  window.alert([
    `Nome: ${m.nome_completo || m.nome || "—"}`, `Telefone: ${m.telefone || m.phone || "—"}`,
    `CPF: ${m.cpf || "—"}`, `E-mail: ${m.email || "—"}`,
    `Veículo: ${[m.marca_veiculo, m.modelo_veiculo].filter(Boolean).join(" ") || "—"}`,
    `Placa: ${m.placa_veiculo || "—"}`, `Categoria: ${resolveDriverOperationalType(m) || "Pendente"}`,
    `Status cadastral: ${m.status || "—"}`, `Status da foto: ${officialPhotoStatus(m)}`
  ].join("\n"));
};

function setupPhotoModal() {
  let photoSaving = false;
  const modal = document.getElementById("photo-preview-modal");
  const closeBtn = document.getElementById("close-photo-modal");
  const closeViewBtn = document.getElementById("btn-close-photo-view");
  const approveBtn = document.getElementById("btn-approve-photo");
  const rejectBtn = document.getElementById("btn-reject-photo");

  const closeModal = () => {
    if (modal) modal.classList.add("hidden");
    const image = document.getElementById("photo-preview-img");
    if (image) {
      image.dataset.adminPhoto = "";
      displayAdminPhoto(image);
    }
  };

  if (closeBtn) closeBtn.addEventListener("click", closeModal);
  if (closeViewBtn) closeViewBtn.addEventListener("click", closeModal);
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });
  }

  if (approveBtn) {
    approveBtn.addEventListener("click", async () => {
      if (photoSaving || !currentPhotoInspection.id) return;
      const { id, type, url, request } = currentPhotoInspection;
      photoSaving = true;
      try {
        await requireConfirmedAdmin();
        const table = type === "passenger" ? "passageiros" : "motoristas";
        const image = document.getElementById("photo-preview-img");
        if (image?.dataset.adminPhoto !== url || !image.complete || !image.naturalWidth)
          throw new Error("Aguarde a imagem carregar para aprovar.");
        await reviewPhoto(table, id, url, true, null, request);
        await loadSolicitacoes();
        if (type === "passenger") {
          await loadPassageiros();
        } else {
          await loadMotoristas();
        }
        renderOverviewApprovals();
        showNotification("Foto de perfil homologada com sucesso!", "success");
        closeModal();
      } catch (err) {
        showNotification("Erro ao homologar foto: " + err.message, "error");
      } finally {
        photoSaving = false;
      }
    });
  }

  if (rejectBtn) {
    rejectBtn.addEventListener("click", async () => {
      if (photoSaving || !currentPhotoInspection.id) return;
      const { id, type, url, request } = currentPhotoInspection;
      const reason = prompt(
        "Informe o motivo da recusa da foto para o usuário:",
        "Foto fora do enquadramento ou ilegível. Por favor, reenvie uma foto nítida e centralizada do rosto."
      );
      if (reason === null) return;

      photoSaving = true;
      try {
        await requireConfirmedAdmin();
        const table = type === "passenger" ? "passageiros" : "motoristas";
        await reviewPhoto(table, id, url, false, reason, request);
        await loadSolicitacoes();
        if (type === "passenger") {
          await loadPassageiros();
        } else {
          await loadMotoristas();
        }
        renderOverviewApprovals();
        showNotification("Foto de perfil reprovada.", "warning");
        closeModal();
      } catch (err) {
        showNotification("Erro ao reprovar foto: " + err.message, "error");
      } finally {
        photoSaving = false;
      }
    });
  }
}

// --- AUTENTICAÇÃO E CONTROLE DE ACESSO ---
let isResetPasswordMode = false;
let adminCheckFailed = false;
const NOT_ADMIN_MESSAGE =
  "Esta conta não possui permissão para acessar o painel administrativo da SR Logística.";

// Validação soberana de privilégios administrativos no PostgreSQL (get_my_admin_role / is_admin)
async function checkUserIsAdmin(user) {
  adminCheckFailed = false;
  currentAdminRole = "none";
  currentAdminUserId = user?.id || null;
  if (!user || !user.id || !supabaseClient) return false;
  try {
    if (isMigration016Enabled()) {
      // 1. RPC soberana da Migration 016: retorna 'admin_master' | 'admin_operacional' | 'none'
      const { data: rpcRole, error: roleError } = await supabaseClient.rpc("get_my_admin_role");
      if (!roleError) {
        if (rpcRole === "admin_master" || rpcRole === "admin_operacional") {
          currentAdminRole = rpcRole;
          return true;
        }
        // Revogação efetiva: quando Migration 016 responde 'none', não há fallback legado
        currentAdminRole = "none";
        return false;
      }

      const errMsg = String(roleError.message || "").toLowerCase();
      const isMissingRpc =
        roleError.code === "42883" ||
        roleError.code === "PGRST202" ||
        errMsg.includes("does not exist") ||
        errMsg.includes("could not find the function");

      if (!isMissingRpc) {
        console.warn("[Admin Auth] RPC get_my_admin_role retornou erro:", roleError.message);
        adminCheckFailed = true;
        return false;
      }
    }

    // 2. Banco na Migration 014/015: RPC public.is_admin()
    const { data: isRpcAdmin, error: rpcError } = await supabaseClient.rpc("is_admin");
    if (!rpcError && isRpcAdmin === true) {
      currentAdminRole = "legacy_admin";
      return true;
    }

    currentAdminRole = "none";
    adminCheckFailed = Boolean(rpcError);

    return false;
  } catch (err) {
    adminCheckFailed = true;
    console.error("[Admin Auth] Erro ao validar papel de administrador:", err);
    return false;
  }
}

// Libera o painel somente depois que o banco confirma a permissão desta conta.
// Recusar encerra só a sessão do Admin: a mesma conta continua aberta nos aplicativos.
let adminEntry = null;
function enterWithSession(user) {
  if (adminEntry?.id === user.id) return adminEntry.done;
  const entry = { id: user.id };
  entry.done = (async () => {
    if (await checkUserIsAdmin(user)) {
      showLoginFeedback("", "");
      updateAdminUserUI(user);
      showDashboard();
      return true;
    }
    const message = adminCheckFailed
      ? "Não foi possível confirmar sua permissão agora. Verifique a internet e entre novamente."
      : NOT_ADMIN_MESSAGE;
    await supabaseClient.auth.signOut({ scope: "local" });
    showLogin();
    showLoginFeedback(message, "error");
    return false;
  })().finally(() => {
    if (adminEntry === entry) adminEntry = null;
  });
  adminEntry = entry;
  return entry.done;
}

// Entrada pelo Google. Só identifica a pessoa; quem autoriza é o banco, em enterWithSession.
const GOOGLE_PENDING_KEY = "sr-admin-google";
function setGoogleBusy(busy) {
  const btn = document.getElementById("btn-google");
  const submit = document.querySelector('#login-form button[type="submit"]');
  if (btn) {
    btn.disabled = busy;
    btn.setAttribute("aria-busy", String(busy));
    btn.querySelector("span").textContent = busy ? "Conectando ao Google…" : "Continuar com Google";
  }
  if (submit) submit.disabled = busy;
}

function setupGoogleLogin() {
  const btn = document.getElementById("btn-google");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (!supabaseClient?.auth) {
      showLoginFeedback("Erro de conexão. Recarregue a página.", "error");
      return;
    }
    setGoogleBusy(true);
    showLoginFeedback("", "");
    try {
      sessionStorage.setItem(GOOGLE_PENDING_KEY, "1");
      const { error } = await supabaseClient.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: window.location.origin + "/admin.html",
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) throw error;
    } catch (err) {
      console.error("[Admin Auth] Erro ao abrir o Google:", err);
      sessionStorage.removeItem(GOOGLE_PENDING_KEY);
      setGoogleBusy(false);
      showLoginFeedback("Não foi possível abrir o Google. Tente novamente.", "error");
    }
  });
  // Voltar do Google pelo botão do navegador restaura a página com o botão ainda ocupado.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      sessionStorage.removeItem(GOOGLE_PENDING_KEY);
      setGoogleBusy(false);
    }
  });
}

// Trata cancelamento e falha devolvidos na URL. Retorna true quando houve erro.
function handleGoogleReturn() {
  const pending = sessionStorage.getItem(GOOGLE_PENDING_KEY);
  sessionStorage.removeItem(GOOGLE_PENDING_KEY);
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const error = query.get("error") || hash.get("error");
  if (!error || query.get("mode") === "reset") {
    if (pending && hash.has("access_token")) showLoginFeedback("Verificando permissão…", "info");
    return false;
  }
  window.history.replaceState(null, "", window.location.pathname);
  showLogin();
  showLoginFeedback(
    error === "access_denied"
      ? "Entrada com Google cancelada."
      : "O Google não concluiu a entrada. Tente novamente ou use e-mail e senha.",
    error === "access_denied" ? "info" : "error",
  );
  return true;
}

// Detecção de token de recuperação na URL (Implicit Hash ou PKCE Code)
function checkUrlForRecoveryToken() {
  const hash = window.location.hash || "";
  const search = window.location.search || "";

  if (
    hash.includes("type=recovery") ||
    search.includes("type=recovery") ||
    search.includes("mode=reset") ||
    (new URLSearchParams(search).has("code") && !hash.includes("#overview"))
  ) {
    console.log("[Admin Auth] Token de recuperação de senha detectado na URL.");
    isResetPasswordMode = true;
    showLogin();
    openResetPasswordModal();
    return true;
  }
  return false;
}

// Checagem de sessão ativa com validação de admin
async function checkSession() {
  const googleFailed = handleGoogleReturn();
  if (!googleFailed && checkUrlForRecoveryToken()) {
    return;
  }

  if (!supabaseClient || !supabaseClient.auth) {
    showLogin();
    return;
  }

  try {
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) {
      console.warn("Aviso ao recuperar sessão:", error.message);
      showLogin();
      return;
    }
    if (data && data.session) {
      if (isResetPasswordMode) return;
      await enterWithSession(data.session.user);
    } else {
      showLogin();
    }
  } catch (err) {
    console.warn("Exceção na checagem de sessão:", err);
    showLogin();
  }
}

// Ouvinte de eventos de autenticação do Supabase
function setupAuthStateListener() {
  if (!supabaseClient || !supabaseClient.auth) return;

  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    console.log("[Admin Auth] Evento de auth:", event);

    if (event === "PASSWORD_RECOVERY") {
      isResetPasswordMode = true;
      showLogin();
      openResetPasswordModal();
      return;
    }

    if (session) {
      if (isResetPasswordMode) return;
      // Fora do evento: chamar a API aqui dentro prenderia o cliente de autenticação.
      setTimeout(() => {
        if (!isResetPasswordMode) enterWithSession(session.user);
      }, 0);
    } else if (event === "SIGNED_OUT") {
      showLogin();
    }
  });
}

function updateAdminUserUI(user) {
  if (!user) return;
  const avatarElem = document.getElementById("admin-avatar");
  if (avatarElem) {
    const emailPrefix = (user.email || "SR").split("@")[0];
    avatarElem.textContent = emailPrefix.slice(0, 2).toUpperCase();
    avatarElem.title = user.email || "Administrador";
  }
  const badgeElem = document.getElementById("admin-role-badge");
  if (badgeElem) {
    if (!isMigration016Enabled() && currentAdminRole === "legacy_admin") {
      badgeElem.className = "admin-role-badge operational";
      badgeElem.innerHTML = '<i class="fas fa-shield-halved"></i> Admin';
    } else if (currentAdminRole === "admin_master") {
      badgeElem.className = "admin-role-badge master";
      badgeElem.innerHTML = '<i class="fas fa-crown"></i> Admin Master';
    } else if (currentAdminRole === "admin_operacional") {
      badgeElem.className = "admin-role-badge operational";
      badgeElem.innerHTML = '<i class="fas fa-user-gear"></i> Admin Operacional';
    } else if (currentAdminRole === "legacy_admin") {
      badgeElem.className = "admin-role-badge operational";
      badgeElem.innerHTML = '<i class="fas fa-shield-halved"></i> Admin (Mig 015)';
    } else {
      badgeElem.className = "admin-role-badge inactive";
      badgeElem.textContent = "Sem Acesso";
    }
  }
}

function showLogin() {
  const login = document.getElementById("login-container");
  const dash = document.getElementById("dashboard-container");
  if (login) login.classList.remove("hidden");
  if (dash) dash.classList.add("hidden");
  window.srOps?.stop();
  window.srCare?.stop();
}

let isDataLoaded = false;
function showDashboard() {
  const login = document.getElementById("login-container");
  const dash = document.getElementById("dashboard-container");
  if (login) login.classList.add("hidden");
  if (dash) dash.classList.remove("hidden");

  const hash = (window.location.hash || "").replace("#", "");
  if (hash && document.getElementById("view-" + hash)) {
    switchView(hash);
  }

  if (!isDataLoaded) {
    isDataLoaded = true;
    loadAllData();
  }
  window.srOps?.start();
  window.srCare?.start();
}

// Feedback visual padronizado no login
function showLoginFeedback(msg, type = "error") {
  const feedback = document.getElementById("login-feedback");
  if (!feedback) return;
  if (!msg) {
    feedback.textContent = "";
    feedback.className = "feedback-msg";
    return;
  }
  feedback.textContent = msg;
  feedback.className = `feedback-msg ${type}`;
}

// Configuração genérica e acessível de alternância de visualização de senha
function setupPasswordToggle(btnId, inputId) {
  const btn = document.getElementById(btnId);
  const input = document.getElementById(inputId);
  if (!btn || !input) return;

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    const isPassword = input.type === "password";
    input.type = isPassword ? "text" : "password";
    const icon = btn.querySelector("i");
    if (icon) {
      icon.className = isPassword ? "fas fa-eye-slash" : "fas fa-eye";
    }
    btn.setAttribute(
      "aria-label",
      isPassword ? "Ocultar senha" : "Mostrar senha",
    );
  });
}

function setupPasswordToggles() {
  // Login principal
  setupPasswordToggle("togglePassword", "admin-password");
  // Aba de segurança do painel
  setupPasswordToggle("toggleNewPassword", "new-password");
  setupPasswordToggle("toggleConfirmPassword", "confirm-password");
  // Modal de redefinição de senha
  setupPasswordToggle("toggleResetPassword", "reset-new-password");
  setupPasswordToggle("toggleResetConfirmPassword", "reset-confirm-password");
}

// --- FLUXO DE RECUPERAÇÃO DE SENHA ---
function openForgotPasswordModal() {
  const modal = document.getElementById("forgot-password-modal");
  const adminUserInput = document.getElementById("admin-user");
  const forgotEmailInput = document.getElementById("forgot-email");
  const feedback = document.getElementById("forgot-password-feedback");

  if (feedback) {
    feedback.textContent = "";
    feedback.className = "feedback-msg";
  }

  if (forgotEmailInput && adminUserInput && adminUserInput.value) {
    forgotEmailInput.value = adminUserInput.value.trim();
  }

  if (modal) {
    modal.classList.remove("hidden");
    if (forgotEmailInput) {
      setTimeout(() => forgotEmailInput.focus(), 150);
    }
  }
}

function closeForgotPasswordModal() {
  const modal = document.getElementById("forgot-password-modal");
  if (modal) {
    modal.classList.add("hidden");
  }
}

function setupForgotPasswordModal() {
  const forgotLink = document.getElementById("forgot-password");
  const modal = document.getElementById("forgot-password-modal");
  const closeBtn = document.getElementById("close-forgot-modal");
  const cancelBtn = document.getElementById("btn-cancel-forgot");
  const form = document.getElementById("forgot-password-form");
  const feedback = document.getElementById("forgot-password-feedback");
  const emailInput = document.getElementById("forgot-email");

  if (forgotLink) {
    forgotLink.addEventListener("click", (e) => {
      e.preventDefault();
      openForgotPasswordModal();
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener("click", closeForgotPasswordModal);
  }
  if (cancelBtn) {
    cancelBtn.addEventListener("click", closeForgotPasswordModal);
  }

  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeForgotPasswordModal();
    });
  }

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = emailInput ? emailInput.value.trim().toLowerCase() : "";
      const submitBtn = document.getElementById("btn-submit-forgot");

      if (!email) {
        if (feedback) {
          feedback.textContent = "Por favor, digite seu e-mail corporativo.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        if (feedback) {
          feedback.textContent = "Digite um e-mail válido.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (!supabaseClient || !supabaseClient.auth) {
        if (feedback) {
          feedback.textContent =
            "Serviço de autenticação indisponível. Recarregue a página.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const origBtnHtml = submitBtn ? submitBtn.innerHTML : "";
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML =
          '<i class="fas fa-spinner fa-spin"></i> Enviando...';
      }

      if (feedback) {
        feedback.textContent = "Enviando link de recuperação...";
        feedback.className = "feedback-msg info";
      }

      try {
        const redirectTo =
          window.location.origin +
          (window.location.pathname.endsWith('.html') ? window.location.pathname : '/admin.html') +
          '?mode=reset';
        const { error } = await supabaseClient.auth.resetPasswordForEmail(
          email,
          { redirectTo },
        );

        if (error) throw error;

        if (feedback) {
          feedback.innerHTML = `<strong>Link enviado com sucesso!</strong><br>Verifique a caixa de entrada de <em>${escapeHtml(email)}</em> e siga as instruções para redefinir sua senha.`;
          feedback.className = "feedback-msg success";
        }
        form.reset();
        setTimeout(() => {
          closeForgotPasswordModal();
          showLoginFeedback(
            "Link de recuperação enviado para seu e-mail.",
            "success",
          );
        }, 3500);
      } catch (err) {
        console.error("[Admin Auth] Erro ao enviar recuperação:", err);
        if (feedback) {
          let msg = err.message || "Não foi possível enviar o link.";
          if (
            msg.includes("rate limit") ||
            msg.includes("over_email_send_rate_limit")
          ) {
            msg =
              "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente.";
          }
          feedback.textContent = "Erro: " + msg;
          feedback.className = "feedback-msg error";
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = origBtnHtml;
        }
      }
    });
  }
}

// --- FLUXO DE REDEFINIÇÃO DE SENHA (TOKEN DE ACESSO) ---
function openResetPasswordModal() {
  isResetPasswordMode = true;
  const modal = document.getElementById("reset-password-modal");
  const feedback = document.getElementById("reset-password-feedback");
  if (feedback) {
    feedback.textContent = "";
    feedback.className = "feedback-msg";
  }
  if (modal) {
    modal.classList.remove("hidden");
    const newPassInput = document.getElementById("reset-new-password");
    if (newPassInput) {
      setTimeout(() => newPassInput.focus(), 150);
    }
  }
}

function closeResetPasswordModal() {
  const modal = document.getElementById("reset-password-modal");
  if (modal) {
    modal.classList.add("hidden");
  }
  isResetPasswordMode = false;
  if (
    window.location.hash.includes("access_token") ||
    window.location.hash.includes("type=recovery")
  ) {
    window.history.replaceState(null, "", window.location.pathname);
  }
}

function setupResetPasswordModal() {
  const modal = document.getElementById("reset-password-modal");
  const closeBtn = document.getElementById("close-reset-modal");
  const cancelBtn = document.getElementById("btn-cancel-reset");
  const form = document.getElementById("reset-password-form");
  const feedback = document.getElementById("reset-password-feedback");
  const newPassInput = document.getElementById("reset-new-password");
  const confirmPassInput = document.getElementById("reset-confirm-password");

  if (closeBtn) {
    closeBtn.addEventListener("click", closeResetPasswordModal);
  }
  if (cancelBtn) {
    cancelBtn.addEventListener("click", closeResetPasswordModal);
  }

  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeResetPasswordModal();
    });
  }

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const newPassword = newPassInput ? newPassInput.value : "";
      const confirmPassword = confirmPassInput ? confirmPassInput.value : "";
      const submitBtn = document.getElementById("btn-submit-reset");

      if (!newPassword || !confirmPassword) {
        if (feedback) {
          feedback.textContent = "Preencha a nova senha e a confirmação.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (newPassword.length < 6) {
        if (feedback) {
          feedback.textContent =
            "A nova senha deve ter no mínimo 6 caracteres.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (newPassword !== confirmPassword) {
        if (feedback) {
          feedback.textContent =
            "As senhas não coincidem. Digite-as novamente com atenção.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (!supabaseClient || !supabaseClient.auth) {
        if (feedback) {
          feedback.textContent =
            "Serviço de autenticação indisponível. Recarregue a página.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const origBtnHtml = submitBtn ? submitBtn.innerHTML : "";
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML =
          '<i class="fas fa-spinner fa-spin"></i> Atualizando...';
      }

      if (feedback) {
        feedback.textContent = "Gravando nova senha com segurança...";
        feedback.className = "feedback-msg info";
      }

      try {
        const { error } = await supabaseClient.auth.updateUser({
          password: newPassword,
        });

        if (error) throw error;

        if (feedback) {
          feedback.textContent =
            "Senha redefinida com sucesso! Você já pode entrar com suas novas credenciais.";
          feedback.className = "feedback-msg success";
        }

        form.reset();
        window.history.replaceState(null, "", window.location.pathname);
        isResetPasswordMode = false;

        setTimeout(async () => {
          closeResetPasswordModal();
          showLoginFeedback(
            "Senha redefinida com sucesso! Digite sua nova senha para entrar.",
            "success",
          );
          try {
            await supabaseClient.auth.signOut();
          } catch (_) {}
          showLogin();
        }, 2000);
      } catch (err) {
        console.error("[Admin Auth] Erro ao atualizar senha:", err);
        if (feedback) {
          feedback.textContent =
            "Erro ao atualizar senha: " +
            (err.message || "Token expirado ou inválido.");
          feedback.className = "feedback-msg error";
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = origBtnHtml;
        }
      }
    });
  }
}

// --- FORMULÁRIO DE LOGIN ---
function setupLoginForm() {
  const loginForm = document.getElementById("login-form");
  const emailInput = document.getElementById("admin-user");
  const passInput = document.getElementById("admin-password");

  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = emailInput ? emailInput.value.trim().toLowerCase() : "";
      const password = passInput ? passInput.value : "";
      const submitBtn = loginForm.querySelector('button[type="submit"]');

      if (!email || !password) {
        showLoginFeedback(
          "Preencha o e-mail corporativo e a senha.",
          "error",
        );
        return;
      }

      if (!supabaseClient || !supabaseClient.auth) {
        showLoginFeedback(
          "Erro de conexão com o Supabase. Tente recarregar a página.",
          "error",
        );
        return;
      }

      const origBtnHtml = submitBtn ? submitBtn.innerHTML : "";
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML =
          '<i class="fas fa-spinner fa-spin"></i> Entrando...';
      }

      showLoginFeedback("Verificando credenciais...", "info");

      try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({
          email: email,
          password: password,
        });

        if (error) throw error;

        if (!data || !data.user) {
          throw new Error("Usuário não identificado.");
        }

        // Validação de segurança rigorosa: apenas role admin tem acesso
        await enterWithSession(data.user);
      } catch (err) {
        console.error("[Admin Auth] Erro no login:", err);
        let msg = "Credenciais inválidas. Verifique seu e-mail e senha.";
        if (err.message === "Invalid login credentials") {
          msg = "E-mail ou senha incorretos.";
        } else if (
          err.message &&
          err.message.toLowerCase().includes("email not confirmed")
        ) {
          msg = "E-mail ainda não confirmado. Verifique sua caixa de entrada.";
        } else if (
          err.message &&
          err.message.toLowerCase().includes("too many requests")
        ) {
          msg =
            "Muitas tentativas sem sucesso. Aguarde alguns instantes antes de tentar novamente.";
        } else if (err.message) {
          msg = err.message;
        }
        showLoginFeedback(msg, "error");
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = origBtnHtml;
        }
      }
    });
  }

  const btnLogout = document.getElementById("btn-logout");
  if (btnLogout) {
    btnLogout.addEventListener("click", async (e) => {
      e.preventDefault();
      try {
        if (supabaseClient && supabaseClient.auth) {
          await supabaseClient.auth.signOut({ scope: "local" });
        }
      } catch (err) {
        console.warn("Erro ao deslogar:", err);
      }
      isDataLoaded = false;
      showLogin();
    });
  }
}

// --- NAVEGAÇÃO E VIEWS ---
function setupNavigation() {
  const sideLinks = document.querySelectorAll(
    ".side-link, .quick-action, a[data-view]",
  );
  sideLinks.forEach((link) => {
    link.addEventListener("click", (e) => {
      const view = link.getAttribute("data-view");
      if (view) {
        e.preventDefault();
        switchView(view);
      }
    });
  });

  // Tabs de Motoristas
  const driverTabs = document.querySelectorAll(".tabs .tab[data-status]");
  driverTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      driverTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      currentDriverTab = tab.getAttribute("data-status") || "pending";
      renderApprovals();
    });
  });

  // Tabs de Passageiros
  const passengerTabs = document.querySelectorAll(
    ".tabs .tab[data-passenger-tab]",
  );
  passengerTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      passengerTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      currentPassengerTab = tab.getAttribute("data-passenger-tab") || "pending";
      renderPassengerApprovals();
    });
  });

  // Tabs de Alterações Cadastrais (NOVO)
  const alterationTabs = document.querySelectorAll(
    ".tabs .tab[data-alteration-tab]",
  );
  alterationTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      alterationTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      currentAlterationTab = tab.getAttribute("data-alteration-tab") || "pending";
      renderSolicitacoes();
    });
  });

  // Botões de atualização manual
  const btnRefreshAlterations = document.getElementById("refresh-alterations");
  if (btnRefreshAlterations) {
    btnRefreshAlterations.addEventListener("click", () => loadSolicitacoes());
  }

  const btnRefreshDrivers = document.getElementById("refresh-approvals");
  if (btnRefreshDrivers) {
    btnRefreshDrivers.addEventListener("click", () => loadMotoristas());
  }

  const btnRefreshDriversList = document.getElementById("refresh-drivers-list");
  if (btnRefreshDriversList) {
    btnRefreshDriversList.addEventListener("click", () => loadMotoristas());
  }

  const btnRefreshPassengers = document.getElementById(
    "refresh-passenger-approvals",
  );
  if (btnRefreshPassengers) {
    btnRefreshPassengers.addEventListener("click", () => loadPassageiros());
  }

  const btnRefreshPassList = document.getElementById("refresh-passengers-list");
  if (btnRefreshPassList) {
    btnRefreshPassList.addEventListener("click", () => loadPassageiros());
  }

  const btnRefreshCompanies = document.getElementById("refresh-companies-list");
  if (btnRefreshCompanies) {
    btnRefreshCompanies.addEventListener("click", () => loadEmpresas());
  }

  // Atalho do menu mobile
  const mobileMenuBtn = document.getElementById("mobile-menu");
  const sidebar = document.querySelector(".sidebar");
  if (mobileMenuBtn && sidebar) {
    mobileMenuBtn.addEventListener("click", () => {
      sidebar.classList.toggle("open");
    });
  }
}

const dashboardReady = () => !document.getElementById("dashboard-container")?.classList.contains("hidden");

function setupTheme() {
  const btn = document.getElementById("theme-toggle");
  const paint = () => {
    const dark = document.documentElement.dataset.theme === "dark";
    if (btn) { btn.innerHTML = `<i class="fas fa-${dark ? "sun" : "moon"}" aria-hidden="true"></i>`; btn.setAttribute("aria-label", dark ? "Usar modo claro" : "Usar modo escuro"); }
  };
  btn?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("sr_admin_theme", next); } catch { /* sem armazenamento */ }
    paint();
  });
  paint();
  const shell = document.getElementById("dashboard-container"), fold = document.getElementById("fold-menu");
  const setFold = (on) => { shell?.classList.toggle("folded", on); fold?.setAttribute("aria-expanded", String(!on)); fold?.setAttribute("aria-label", on ? "Expandir menu" : "Recolher menu"); };
  try { setFold(localStorage.getItem("sr_admin_menu") === "1"); } catch { /* sem armazenamento */ }
  fold?.addEventListener("click", () => { const on = !shell.classList.contains("folded"); setFold(on); try { localStorage.setItem("sr_admin_menu", on ? "1" : "0"); } catch { /* sem armazenamento */ } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelector(".sidebar.open")?.classList.remove("open"); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".sidebar, #mobile-menu")) document.querySelector(".sidebar.open")?.classList.remove("open"); });
}

function switchView(viewId) {
  if (viewId === "admins" && !isMigration016Enabled()) {
    viewId = "overview";
  }
  currentView = viewId;
  document
    .querySelectorAll(".view")
    .forEach((v) => v.classList.remove("active-view"));
  document
    .querySelectorAll(".side-link")
    .forEach((l) => l.classList.remove("active"));

  const targetView = document.getElementById("view-" + viewId);
  const targetLink = document.querySelector(
    '.side-link[data-view="' + viewId + '"]',
  );

  if (targetView) targetView.classList.add("active-view");
  if (targetLink) targetLink.classList.add("active");
  document.querySelectorAll(".side-link").forEach((l) => l === targetLink ? l.setAttribute("aria-current", "page") : l.removeAttribute("aria-current"));

  const titleElem = document.getElementById("dashboard-title");
  if (titleElem) {
    const titles = {
      overview: "Visão geral",
      ops: "Central de Operações",
      alterations: "Alterações cadastrais",
      "passenger-approvals": "Aprovação de passageiros",
      approvals: "Aprovação de motoristas",
      passengers: "Passageiros",
      drivers: "Motoristas",
      companies: "Empresas e vouchers",
      reports: "Relatórios",
      dispatch: "Corridas e agendamentos",
      payments: "Financeiro",
      posts: "Comunicados",
      admins: "Administradores",
      security: "Configurações",
      incidents: "Ocorrências",
      ratings: "Avaliações",
    };
    titleElem.textContent = titles[viewId] || "Painel Admin";
  }

  if (viewId === "alterations") {
    loadSolicitacoes();
  } else if (viewId === "reports") {
    loadCorridasReports();
  } else if (viewId === "payments") {
    loadPixPayments();
  } else if (viewId === "companies") {
    loadEmpresas();
  } else if (viewId === "admins") {
    if (isMigration016Enabled()) {
      loadAdminsModule();
    }
  } else if (viewId === "dispatch") {
    loadDispatchRides();
    setTimeout(() => {
      const mapContainer = document.getElementById("dispatch-map-container");
      if (mapContainer && !mapContainer.classList.contains("hidden") && dispatchMap) {
        dispatchMap.invalidateSize();
      }
    }, 200);
  }

  if (viewId === "overview" || viewId === "ops") window.srOps?.show();
  if (dashboardReady()) window.srCare?.show(viewId);
  if (dashboardReady()) history.replaceState(null, "", "#" + viewId);

  // Fecha o menu mobile ao navegar
  const sidebar = document.querySelector(".sidebar");
  if (sidebar && sidebar.classList.contains("open")) {
    sidebar.classList.remove("open");
  }
}

// --- CARREGAMENTO CENTRAL ---
async function loadAllData() {
  const tasks = [
    loadMotoristas(),
    loadPassageiros(),
    loadSolicitacoes(),
    loadEmpresas(),
    loadPosts(),
    loadCorridasReports(),
    loadDispatchRides(),
    loadPixPayments(),
  ];
  if (isMigration016Enabled()) {
    tasks.push(loadAdminsModule());
  }
  await Promise.all(tasks);
}

// --- PIX PELO APP E SAÚDE OPERACIONAL (P0.06/P0.10) ---
const PIX_STATUS_LABELS = {
  creating: "Gerando cobrança", pending: "Aguardando pagamento", paid: "Pago", expired: "Expirado", cancelled: "Cancelado",
  failed: "Falhou", refund_requested: "Reembolso em andamento", refunded: "Reembolsado", divergent: "Divergente: revisar",
};
const RIDE_STATUS_LABELS = {
  SEARCHING: "Buscando", ACCEPTED: "Aceita", ARRIVED: "No embarque", IN_PROGRESS: "Em viagem", COMPLETED: "Concluída", CANCELLED: "Cancelada",
};

// Pix convencional: pago à chave da SR e confirmado pelo motorista ao concluir a corrida.
const MANUAL_PIX_LABELS = { pending: "Aguardando pagamento", manual: "Confirmado pelo motorista", none: "Sem confirmação registrada" };

async function loadPixPayments() {
  const body = document.getElementById("payments-rows");
  if (!body || !supabaseClient) return;
  const [pay, ops] = await Promise.all([supabaseClient.rpc("admin_payments", { p_limit: 200 }), supabaseClient.rpc("admin_ops_health")]);
  const mode = document.getElementById("payments-mode");
  const health = document.getElementById("ops-health");
  const when = (v) => (v ? new Date(v).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "sem registro");

  const ok = !ops.error && ops.data?.ok === true;
  health.style.color = ok ? "var(--ink-soft)" : "#b91c1c";
  health.textContent = ops.error || !ops.data
    ? "Servidor: estado não confirmado."
    : ok
      ? `Servidor saudável. Último backup: ${when(ops.data.backup_at)}.`
      : `Atenção no servidor: ${ops.data.falhas || "falha não detalhada"}. Último backup: ${when(ops.data.backup_at)}.`;

  if (pay.error || !pay.data) {
    mode.textContent = "Não foi possível carregar os pagamentos.";
    body.innerHTML = "";
    return;
  }
  const { settings, rows } = pay.data;
  const money = (v) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
  const manual = pay.data.manual || [];
  document.getElementById("manual-pix-rows").innerHTML = manual.length
    ? manual.map((r) => `<tr>
        <td>${when(r.created_at)}${r.reference ? `<br><small title="Referência do Pix, para conferir no extrato">${escapeHtml(r.reference)}</small>` : ""}</td>
        <td>${escapeHtml(r.passenger_name || "—")}</td>
        <td>${escapeHtml(r.driver_name || "—")}</td>
        <td><strong>${money(r.amount)}</strong></td>
        <td>${MANUAL_PIX_LABELS[r.state] || escapeHtml(r.state || "—")}${r.confirmed_at ? `<br><small>${when(r.confirmed_at)}</small>` : ""}</td>
        <td>${RIDE_STATUS_LABELS[r.ride_status] || escapeHtml(r.ride_status || "—")}</td>
        <td>${money(r.commission)}</td>
        <td>${money(r.net)}</td>
      </tr>`).join("")
    : '<tr><td colspan="8">Nenhuma corrida paga com Pix até agora.</td></tr>';
  mode.innerHTML = settings?.enabled
    ? settings.mode === "live"
      ? "<strong>Cobrança automática ativa.</strong> O Mercado Pago confirma os pagamentos feitos pelo app."
      : `<strong>Cobrança automática em teste</strong>, liberado para ${Number(settings.pilot) || 0} conta(s). Nenhuma cobrança real.`
    : "<strong>Cobrança automática desligada.</strong> Falta configurar o Mercado Pago. O Pix pela chave da SR funciona normalmente.";

  const review = rows.filter((r) => r.attention || r.status === "divergent").length;
  const badge = document.getElementById("nav-payments-count");
  badge.hidden = !review;
  badge.textContent = review;

  body.innerHTML = rows.length
    ? rows.map((r) => {
        const refundable = ["paid", "divergent"].includes(r.status);
        const history = (r.events || []).map((e) => `<li>${when(e.em)}: ${escapeHtml(e.evento)}${e.origem ? ` (${escapeHtml(e.origem)})` : ""}</li>`).join("");
        return `<tr>
          <td>${when(r.created_at)}${r.mode === "test" ? "<br><small>teste</small>" : ""}</td>
          <td>${escapeHtml(r.passenger_name || "—")}</td>
          <td>${escapeHtml(r.driver_name || "—")}</td>
          <td><strong>${Number(r.amount).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</strong></td>
          <td>${PIX_STATUS_LABELS[r.status] || escapeHtml(r.status)}${r.paid_at ? `<br><small>${when(r.paid_at)}</small>` : ""}${
            r.attention ? `<br><small style="color:var(--red)">${escapeHtml(r.attention)}</small>` : ""}${
            r.refund_reason ? `<br><small>Motivo: ${escapeHtml(r.refund_reason)}</small>` : ""}</td>
          <td>${RIDE_STATUS_LABELS[r.ride_status] || escapeHtml(r.ride_status || "—")}</td>
          <td><details><summary>Histórico</summary><ul style="padding-left:16px">${history || "<li>Sem eventos</li>"}</ul>
            <small>Pedido no provedor: ${escapeHtml(r.provider_order_id || "não criado")}</small></details>${
            refundable ? `<button type="button" class="btn btn-secondary" data-refund="${escapeHtml(r.id)}">Reembolsar</button>` : ""}</td>
        </tr>`;
      }).join("")
    : '<tr><td colspan="7">Nenhuma cobrança automática até agora.</td></tr>';
}

async function refundPixPayment(id) {
  const reason = prompt("Motivo do reembolso (fica registrado). O valor integral volta para quem pagou:");
  if (reason === null) return;
  if (reason.trim().length < 5) return showNotification("Informe um motivo com pelo menos 5 caracteres.", "error");
  const { error } = await supabaseClient.rpc("admin_request_pix_refund", { p_payment_id: id, p_reason: reason.trim() });
  if (error) {
    const known = {
      RIDE_ALREADY_SETTLED: "O repasse ao motorista já foi creditado. Faça o acerto antes de reembolsar.",
      PAYMENT_NOT_REFUNDABLE: "Este pagamento não pode ser reembolsado na situação atual.",
    };
    showNotification(Object.entries(known).find(([k]) => error.message.includes(k))?.[1] || "Reembolso não registrado.", "error");
  } else {
    showNotification("Reembolso solicitado. A confirmação do provedor aparece aqui.", "success");
  }
  await loadPixPayments();
}

document.addEventListener("click", (event) => {
  const refund = event.target.closest?.("[data-refund]");
  if (refund) void refundPixPayment(refund.dataset.refund);
  else if (event.target.closest?.("#btn-refresh-payments")) void loadPixPayments();
});

// --- PASSAGEIROS: CARREGAMENTO & CACHE UNIFICADO ---
async function loadPassageiros() {
  if (!supabaseClient) return;
  try {
    // 1. Busca da tabela oficial 'passageiros'
    const { data: passData, error: passError } = await supabaseClient
      .from("passageiros")
      .select("*")
      .order("created_at", { ascending: false });

    if (passError) {
      console.warn("Aviso ao consultar tabela 'passageiros':", passError.message);
    }

    // 2. Busca também da tabela 'profiles' (onde cadastros do app e Next.js Auth são registrados)
    let profData = [];
    try {
      const { data: pData, error: profError } = await supabaseClient
        .from("profiles")
        .select("*");
      if (!profError && pData) {
        profData = pData.filter((p) => p.role !== "driver" && isOperationalRecord(p));
      }
    } catch (errP) {
      console.warn("Aviso ao consultar tabela 'profiles':", errP);
    }

    const passMap = new Map();

    // Indexa registros da tabela passageiros
    if (passData && Array.isArray(passData)) {
      passData.forEach((p) => {
        if (!p.id || !isOperationalRecord(p)) return;
        const key = String(p.id);
        passMap.set(key, { ...p, empresaCadastro: p.empresa });
      });
    }

    // Mescla com a tabela profiles garantindo foto, status e metadados
    if (profData && Array.isArray(profData)) {
      profData.forEach((prof) => {
        const keyId = prof.id ? String(prof.id) : null;
        const matchedKey = keyId && passMap.has(keyId) ? keyId : null;

        if (matchedKey) {
          const existing = passMap.get(matchedKey);
          passMap.set(matchedKey, {
            ...existing,
            motivo_rejeicao: existing.motivo_rejeicao || prof.motivo_rejeicao || prof.rejection_reason || null,
            nome: existing.nome || prof.name || prof.nome || "Passageiro",
            nome_social: existing.nome_social || (prof.name || prof.nome || "").split(" ")[0] || "Passageiro",
            nome_completo: existing.nome_completo || prof.name || prof.nome || "",
            telefone: existing.telefone || prof.phone || prof.telefone || "",
            empresa: existing.empresa || prof.company || prof.corporate_company || "Particular",
            setor: existing.setor || prof.department || "Operações",
            cpf: existing.cpf || "Não informado"
          });
        } else if (keyId) {
          const newKey = keyId;
          // Somente o registro oficial permite revisar fotos.
          const resolvedAvatar = null;
          passMap.set(newKey, {
            id: prof.id || ("pass_" + Date.now()),
            nome: prof.name || prof.nome || (prof.email ? prof.email.split("@")[0] : "Passageiro"),
            nome_social: (prof.name || prof.nome || "").split(" ")[0] || "Passageiro",
            nome_completo: prof.name || prof.nome || "",
            telefone: prof.phone || prof.telefone || "",
            email: prof.email || "",
            empresa: prof.company || prof.corporate_company || "Particular",
            setor: prof.department || "Operações",
            matricula: "Padrão",
            turno: "Padrão",
            cpf: prof.cpf || "Não informado",
            foto_url: resolvedAvatar,
            avatar_url: resolvedAvatar,
            foto: resolvedAvatar,
            avatar: resolvedAvatar,
            foto_status: "Pendente",
            motivo_rejeicao: prof.motivo_rejeicao || prof.rejection_reason || null,
            status: prof.status === "active" || prof.is_approved ? "Aprovado" : (prof.status === "blocked" ? "Reprovado" : "Pendente"),
            origem: "App Passageiro",
            created_at: prof.created_at || new Date().toISOString()
          });
        }
      });
    }

    if (passMap.size > 0) {
      passageirosCache = Array.from(passMap.values());
    } else {
      passageirosCache = [];
    }
  } catch (err) {
    console.error("Erro ao carregar passageiros:", err);
    passageirosCache = [];
  }

  updateCompanyFilterOptions();
  updateMetrics();
  renderOverviewApprovals();
  renderPassengerApprovals();
  renderPassengersBase();
}

function getInitialPassengersMock() {
  return [];
}

// --- MOTORISTAS: CARREGAMENTO & CACHE RESILIENTE ---
// Tudo menos avatar_url: fotos antigas em base64 somam ~5 MB e atrasavam cada despacho.
const MOTORISTA_COLUNAS = "id,nome,cpf,cnh,marca_veiculo,modelo_veiculo,ano_veiculo,placa_veiculo,status,created_at,work_status,vehicle_status,nome_social,nome_completo,rating,total_rides,cor_veiculo,email,categoria,telefone,phone,categoria_tipo,recebe_voucher,recebe_particular,updated_at,foto_url,foto_status,solicitacao_pendente,pending_personal_data,dados_pessoais_status,pending_company_data,dados_empresa_status,latitude,longitude,lat,lng,last_location_at,is_online,status_operacional,foto_motivo_rejeicao";
const motoristaFotos = new Map(); // id -> { chave, avatar_url }

// Só busca a foto de quem ainda não tem ou cuja foto oficial mudou.
async function anexarFotosMotoristas(lista) {
  const chave = (m) => `${m.foto_status || ""}|${m.foto_url || ""}`;
  const faltam = lista.filter((m) => motoristaFotos.get(m.id)?.chave !== chave(m)).map((m) => m.id);
  if (faltam.length) {
    const { data, error } = await supabaseClient.from("motoristas").select("id,avatar_url").in("id", faltam);
    if (error) throw error;
    const chaves = new Map(lista.map((m) => [m.id, chave(m)]));
    for (const d of data) motoristaFotos.set(d.id, { chave: chaves.get(d.id), avatar_url: d.avatar_url });
  }
  return lista.map((m) => ({ ...m, avatar_url: motoristaFotos.get(m.id)?.avatar_url ?? null }));
}

async function loadMotoristas() {
  // A lista atual permanece utilizável durante a consulta.
  try {
    if (!supabaseClient) {
      throw new Error("Supabase indisponivel.");
    }

    const { data: authData, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError || !authData?.user?.id) {
      throw new Error("Sessao administrativa invalida.");
    }

    const { data: authorized, error: adminError } =
      await supabaseClient.rpc("is_admin");

    if (adminError || authorized !== true) {
      throw new Error("Autorizacao administrativa nao confirmada.");
    }

    const { data, error } = await supabaseClient
      .from("motoristas")
      .select(MOTORISTA_COLUNAS)
      .order("created_at", { ascending: false });

    if (error) throw error;

    if (!Array.isArray(data)) {
      throw new Error("Resposta invalida do banco.");
    }

    motoristasCache = await anexarFotosMotoristas(data.filter(isOperationalRecord));

  } catch (err) {
    motoristasCache = [];

    console.error("Erro ao carregar motoristas:", err);

    showNotification(
      "Nao foi possivel consultar os motoristas. " +
      "Verifique a conexao e a autorizacao administrativa.",
      "error"
    );
  }

  updateMetrics();
  renderOverviewApprovals();
  renderApprovals();
  renderDrivers();
}

// --- MÉTRICAS GLOBAIS ---
function updateMetrics() {
  // Motoristas
  const driversPending = motoristasCache.filter(
    (m) => m.status === "Pendente" || m.vehicle_status === "Pendente",
  ).length;
  const driversApproved = motoristasCache.filter(
    (m) => m.status === "Aprovado",
  ).length;
  const driversRejected = motoristasCache.filter(
    (m) => m.status === "Reprovado",
  ).length;

  // Passageiros
  const passengersPending = passageirosCache.filter(
    (p) => p.status === "Pendente",
  ).length;
  const passengersApproved = passageirosCache.filter(
    (p) => p.status === "Aprovado",
  ).length;
  const passengersRejected = passageirosCache.filter(
    (p) => p.status === "Reprovado",
  ).length;

  // Alterações Cadastrais (NOVO)
  const alterationsPending = solicitacoesCache.filter(
    (s) => s.status === "Pendente",
  ).length;
  const alterationsApproved = solicitacoesCache.filter(
    (s) => s.status === "Aprovado",
  ).length;
  const alterationsRejected = solicitacoesCache.filter(
    (s) => s.status === "Rejeitado",
  ).length;

  // Atualiza contadores no DOM
  const mPending = document.getElementById("metric-pending");
  const mApproved = document.getElementById("metric-approved");
  const nDriverPending = document.getElementById("nav-pending-count");
  const pDriverTab = document.getElementById("pending-tab-count");
  const aDriverTab = document.getElementById("approved-tab-count");
  const rDriverTab = document.getElementById("rejected-tab-count");
  const allDriverTab = document.getElementById("all-driver-tab-count");

  if (mPending) mPending.textContent = String(driversPending);
  if (mApproved) mApproved.textContent = String(driversApproved);
  if (nDriverPending) nDriverPending.textContent = String(driversPending);
  if (pDriverTab) pDriverTab.textContent = String(driversPending);
  if (aDriverTab) aDriverTab.textContent = String(driversApproved);
  if (rDriverTab) rDriverTab.textContent = String(driversRejected);
  if (allDriverTab) allDriverTab.textContent = String(motoristasCache.length);

  const mPassPending = document.getElementById("metric-passenger-pending");
  const mPassApproved = document.getElementById("metric-passenger-approved");
  const nPassPending = document.getElementById("nav-passenger-pending-count");
  const pPassPendingTab = document.getElementById("passenger-pending-tab-count");
  const pPassApprovedTab = document.getElementById("passenger-approved-tab-count");
  const pPassRejectedTab = document.getElementById("passenger-rejected-tab-count");
  const pPassAllTab = document.getElementById("passenger-all-tab-count");

  if (mPassPending) mPassPending.textContent = String(passengersPending);
  if (mPassApproved) mPassApproved.textContent = String(passengersApproved);
  if (nPassPending) nPassPending.textContent = String(passengersPending);
  if (pPassPendingTab) pPassPendingTab.textContent = String(passengersPending);
  if (pPassApprovedTab) pPassApprovedTab.textContent = String(passengersApproved);
  if (pPassRejectedTab) pPassRejectedTab.textContent = String(passengersRejected);
  if (pPassAllTab) pPassAllTab.textContent = String(passageirosCache.length);

  const nAltPending = document.getElementById("nav-alteration-pending-count");
  const pAltPendingTab = document.getElementById("alteration-pending-tab-count");
  const pAltApprovedTab = document.getElementById("alteration-approved-tab-count");
  const pAltRejectedTab = document.getElementById("alteration-rejected-tab-count");
  const pAltAllTab = document.getElementById("alteration-all-tab-count");

  if (nAltPending) nAltPending.textContent = String(alterationsPending);
  if (pAltPendingTab) pAltPendingTab.textContent = String(alterationsPending);
  if (pAltApprovedTab) pAltApprovedTab.textContent = String(alterationsApproved);
  if (pAltRejectedTab) pAltRejectedTab.textContent = String(alterationsRejected);
  if (pAltAllTab) pAltAllTab.textContent = String(solicitacoesCache.length);
}

// --- VISÃO GERAL: SOLICITAÇÕES RECENTES UNIFICADAS ---
function renderOverviewApprovals() {
  const container = document.getElementById("recent-approvals");
  if (!container) return;

  const pendingAlterations = solicitacoesCache
    .filter((s) => s.status === "Pendente")
    .slice(0, 3);
  const pendingPassengers = passageirosCache
    .filter((p) => p.status === "Pendente")
    .slice(0, 3);
  const pendingDrivers = motoristasCache
    .filter((m) => m.status === "Pendente" || m.vehicle_status === "Pendente")
    .slice(0, 3);

  const pendingPhotos = [];
  for (const [type, rows, kind] of [["passenger", passageirosCache, "passageiro"], ["driver", motoristasCache, "motorista"]]) {
    const requests = new Map(solicitacoesCache.filter(s => s.tipo_usuario === kind &&
      s.tipo_alteracao === "foto" && s.status === "Pendente").map(s => [String(s.usuario_id), s]));
    for (const row of rows) {
      const request = requests.get(String(row.id));
      const url = getAvatarUrl(request?.dados_novos);
      const item = url ? { ...row, foto_url: url, avatar_url: url, foto_status: "Pendente" } : row;
      if (item.id && getAvatarUrl(item) && officialPhotoStatus(item) === "Pendente")
        pendingPhotos.push({ item, type, request: url ? request.id : null });
    }
  }
  if (!pendingPhotos.length && pendingAlterations.length === 0 && pendingPassengers.length === 0 && pendingDrivers.length === 0) {
    container.innerHTML =
      '<p class="loading-state"><i class="fas fa-check-circle" style="color:var(--green);"></i> Nenhuma solicitação pendente no momento.</p>';
    return;
  }

  let html = "";

  // 1. Alterações Cadastrais Pendentes no topo com destaque
  for (const {item: p, type, request} of pendingPhotos) {
    html += `
      <div class="approval-row">
        ${renderAvatarHTML(p, type, request)}
        <strong>${escapeHtml(p.nome_social || p.nome || p.name || "Usuário")} · ${type === "driver" ? "Motorista" : "Passageiro"}</strong>
        <button type="button" class="btn btn-secondary"
          onclick="this.parentElement.querySelector('.user-avatar-cell').click()">Revisar foto</button>
      </div>`;
  }

  pendingAlterations.forEach((s) => {
    const userTypeLabel = s.tipo_usuario === "motorista" ? "Motorista" : "Passageiro";
    const typeTag = s.tipo_alteracao === "empresa" ? "Empresa / Setor" :
                    s.tipo_alteracao === "foto" ? "Foto de Perfil" :
                    s.tipo_alteracao === "categoria" ? "Categoria" :
                    s.tipo_alteracao === "veiculo" ? "Veículo" : "Dados Cadastrais";

    html += `
      <div class="approval-row" style="display:flex; justify-content:space-between; align-items:center; padding:12px; border-bottom:1px solid var(--line); background:#fffdfa;">
        <div style="display:flex; align-items:center; gap:12px;">
          <div class="person-avatar" style="background:#ffedd5; color:var(--amber-ink);">
            <i class="fas fa-file-pen"></i>
          </div>
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong>${escapeHtml(s.usuario_nome)}</strong>
              <span class="alteration-type-tag"><i class="fas fa-tag"></i> ${typeTag}</span>
              <span class="alteration-badge-pending"><i class="fas fa-clock"></i> Alteração em Análise</span>
            </div>
            <small style="color:var(--ink-soft);">${escapeHtml(userTypeLabel)} · ${s.justificativa ? escapeHtml(s.justificativa) : "Solicitação de atualização via app"}</small>
          </div>
        </div>
        <div style="display:flex; gap:6px; flex-shrink:0;">
          <button class="btn btn-primary" style="padding:5px 10px; font-size:12px; min-height:28px; width:auto;" onclick="switchView('alterations')" title="Revisar Comparativo e Decidir">
            <i class="fas fa-eye"></i> Revisar
          </button>
          <button class="btn btn-secondary" style="padding:5px 10px; font-size:12px; min-height:28px; width:auto;" onclick="aprovarAlteracao('${s.id}')" title="Aprovar e atualizar dados oficiais">
            <i class="fas fa-check" style="color:var(--green);"></i>
          </button>
        </div>
      </div>
    `;
  });

  // Passageiros Pendentes no topo
  pendingPassengers.forEach((p) => {
    const name = p.nome_social || p.nome || "Passageiro";
    const subInfo =
      (p.empresa || "Empresa não inf.") +
      (p.setor ? " · " + p.setor : "") +
      (p.telefone ? " · " + p.telefone : "");
    const photoStatus = officialPhotoStatus(p);

    html += `
      <div class="approval-row" style="display:flex; justify-content:space-between; align-items:center; padding:12px; border-bottom:1px solid var(--line);">
        <div style="display:flex; align-items:center; gap:12px;">
          ${renderAvatarHTML(p, "passenger")}
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong>${escapeHtml(name)}</strong>
              <span class="tag-company">${escapeHtml(p.empresa || "Passageiro")}</span>
              <span class="photo-status-badge ${photoStatus === 'Aprovada' ? 'approved' : photoStatus === 'Rejeitada' ? 'rejected' : 'pending'}">
                <i class="fas fa-camera"></i> ${photoStatusText(photoStatus, 'Foto em Análise')}
              </span>
            </div>
            <small style="color:var(--ink-soft);">${escapeHtml(subInfo)}</small>
            <div>
              <span class="voucher-status-tag locked"><i class="fas fa-clock"></i> Aguardando liberação de Voucher</span>
            </div>
          </div>
        </div>
        <div style="display:flex; gap:6px; flex-shrink:0;">
          <button class="btn btn-primary" style="padding:5px 10px; font-size:12px; min-height:28px; width:auto;" onclick="approvePassenger('${p.id}')" title="Aprovar passageiro">
            <i class="fas fa-check"></i> Aprovar
          </button>
          <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:28px;" onclick="rejectPassenger('${p.id}')" title="Desativar / Reprovar">
            <i class="fas fa-ban" style="color:var(--amber-ink);"></i>
          </button>
          <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:28px;" onclick="deletePassenger('${p.id}')" title="Excluir permanentemente">
            <i class="fas fa-trash-can" style="color:var(--red);"></i>
          </button>
        </div>
      </div>
    `;
  });

  // Motoristas Pendentes
  pendingDrivers.forEach((m) => {
    const displayName = m.nome_social || m.nome || "Motorista";
    const carInfo =
      (m.marca_veiculo || "") +
      " " +
      (m.modelo_veiculo || "") +
      " (" +
      (m.placa_veiculo || "—") +
      ")";
    const isEmpresa = resolveDriverOperationalType(m) === "empresa";
    const photoStatus = officialPhotoStatus(m);

    html += `
      <div class="approval-row" style="display:flex; justify-content:space-between; align-items:center; padding:12px; border-bottom:1px solid var(--line);">
        <div style="display:flex; align-items:center; gap:12px;">
          ${renderAvatarHTML(m, "driver")}
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong>${escapeHtml(displayName)}</strong>
              <span class="${isEmpresa ? 'tag-category-empresa' : 'tag-category-particular'}">
                <i class="fas ${isEmpresa ? 'fa-building' : 'fa-user'}"></i> ${resolveDriverOperationalType(m) ? (isEmpresa ? 'Frota Empresa' : 'Particular') : 'Modalidade pendente'}
              </span>
              <span class="photo-status-badge ${photoStatus === 'Aprovada' ? 'approved' : photoStatus === 'Rejeitada' ? 'rejected' : 'pending'}">
                <i class="fas fa-camera"></i> ${photoStatusText(photoStatus, 'Foto em Análise')}
              </span>
            </div>
            <small style="color:var(--ink-soft);">${escapeHtml(carInfo)}</small>
          </div>
        </div>
        <div style="display:flex; gap:6px; flex-shrink:0;">
          <button class="btn btn-primary" style="padding:5px 10px; font-size:12px; min-height:28px; width:auto;" onclick="approveDriver('${m.id}')">
            <i class="fas fa-check"></i> Aprovar
          </button>
          <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:28px;" onclick="rejectDriver('${m.id}')" title="Desativar / Reprovar">
            <i class="fas fa-ban" style="color:var(--amber-ink);"></i>
          </button>
          <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:28px;" onclick="deleteDriver('${m.id}')" title="Excluir permanentemente">
            <i class="fas fa-trash-can" style="color:var(--red);"></i>
          </button>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

// --- ABA: SOLICITAÇÕES DE ALTERAÇÃO CADASTRAL (REGRA GERAL DO SISTEMA) ---
function setupAlterationFilters() {
  const searchInput = document.getElementById("search-alterations-input");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      alterationSearchQuery = e.target.value.toLowerCase().trim();
      renderSolicitacoes();
    });
  }

  const typeSelect = document.getElementById("filter-alterations-user-type");
  if (typeSelect) {
    typeSelect.addEventListener("change", (e) => {
      alterationUserTypeFilter = e.target.value;
      renderSolicitacoes();
    });
  }

  const btnOpenModal = document.getElementById("btn-open-alteration-modal");
  if (btnOpenModal) {
    btnOpenModal.addEventListener("click", () => openAlterationSimModal());
  }

  const quickBtnSim = document.getElementById("quick-btn-simulate-alteration");
  if (quickBtnSim) {
    quickBtnSim.addEventListener("click", () => openAlterationSimModal());
  }
}

let solicitacoesGeneration = 0;
async function loadSolicitacoes() {
  const generation = ++solicitacoesGeneration;
  const container = document.getElementById("alterations-container");
  container?.setAttribute("aria-busy", "true");
  let next;
  try {
    await requireConfirmedAdmin();
    const { data, error } = await supabaseClient.from("solicitacoes_alteracao")
      .select("*").order("created_at", { ascending: false });
    if (error || !data) throw new Error("Consulta indisponível.");
    next = data;
  } catch {
    if (generation !== solicitacoesGeneration) return;
    showNotification("Não foi possível consultar as solicitações.", "error");
  }
  if (generation !== solicitacoesGeneration) return;
  solicitacoesCache = (next || []).filter(row => !homologationIds.has(String(row.usuario_id)));
  updateMetrics();
  renderOverviewApprovals();
  renderSolicitacoes();
  // As listas cadastrais mostram fotos pendentes que existem apenas na solicitação.
  renderPassengerApprovals();
  renderPassengersBase();
  renderApprovals();
  renderDrivers();
  if (container) {
    container.dataset.loadState = next ? "ready" : "error";
    container.dataset.generation = String(generation);
    container.setAttribute("aria-busy", "false");
  }
}

function renderSolicitacoes() {
  const container = document.getElementById("alterations-container");
  if (!container) return;

  let list = solicitacoesCache.slice();

  // 1. Filtro de Abas
  if (currentAlterationTab === "pending") {
    list = list.filter((s) => s.status === "Pendente");
  } else if (currentAlterationTab === "approved") {
    list = list.filter((s) => s.status === "Aprovado");
  } else if (currentAlterationTab === "rejected") {
    list = list.filter((s) => s.status === "Rejeitado");
  }

  // 2. Filtro por tipo de usuário
  if (alterationUserTypeFilter !== "all") {
    list = list.filter((s) => s.tipo_usuario === alterationUserTypeFilter);
  }

  // 3. Filtro por busca textual
  if (alterationSearchQuery) {
    list = list.filter((s) => {
      const uName = (s.usuario_nome || "").toLowerCase();
      const just = (s.justificativa || "").toLowerCase();
      const tipoAlt = (s.tipo_alteracao || "").toLowerCase();
      const dadosAnt = JSON.stringify(s.dados_anteriores || {}).toLowerCase();
      const dadosNov = JSON.stringify(s.dados_novos || {}).toLowerCase();
      return (
        uName.includes(alterationSearchQuery) ||
        just.includes(alterationSearchQuery) ||
        tipoAlt.includes(alterationSearchQuery) ||
        dadosAnt.includes(alterationSearchQuery) ||
        dadosNov.includes(alterationSearchQuery)
      );
    });
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding:40px 20px; text-align:center;">
        <i class="fas fa-file-circle-check" style="font-size:32px; color:var(--green); margin-bottom:10px; display:block;"></i>
        <strong>Nenhuma solicitação de alteração cadastral encontrada.</strong>
        <p style="color:var(--ink-soft); margin:5px 0 0; font-size:12px;">Todas as solicitações de motoristas e passageiros foram processadas ou a fila está vazia.</p>
      </div>
    `;
    return;
  }

  let html = `
    <table class="approval-table">
      <thead>
        <tr>
          <th>Usuário & Perfil</th>
          <th>Tipo de Alteração & Justificativa</th>
          <th style="min-width:320px;">Comparativo: Dados Atuais vs Solicitados</th>
          <th>Status / Envio</th>
          <th style="text-align:right;">Decisão Administrativa</th>
        </tr>
      </thead>
      <tbody>
  `;

  list.forEach((s) => {
    const isPass = s.tipo_usuario === "passageiro";
    const userObj = isPass
      ? passageirosCache.find((p) => String(p.id) === String(s.usuario_id))
      : motoristasCache.find((m) => String(m.id) === String(s.usuario_id));

    const statusBadgeClass =
      s.status === "Aprovado"
        ? "approved"
        : s.status === "Rejeitado"
        ? "rejected"
        : "pending";

    const statusLabel =
      s.status === "Aprovado"
        ? "Homologado"
        : s.status === "Rejeitado"
        ? "Rejeitado"
        : "Aguardando Aprovação";

    const typeTagLabel =
      s.tipo_alteracao === "empresa" ? "Empresa / Setor" :
      s.tipo_alteracao === "foto" ? "Foto de Perfil" :
      s.tipo_alteracao === "categoria" ? "Categoria" :
      s.tipo_alteracao === "veiculo" ? "Veículo" :
      s.tipo_alteracao === "contato" ? "Contatos" : "Geral";

    const dateStr = s.created_at ? new Date(s.created_at).toLocaleString("pt-BR") : "—";
    const diffHTML = renderDiffHTML(s.dados_anteriores, s.dados_novos, s.tipo_alteracao);

    html += `
      <tr data-request-id="${escapeHtml(String(s.id))}">
        <td>
          <div style="display:flex; align-items:center; gap:10px;">
            ${userObj ? renderAvatarHTML(userObj, s.tipo_usuario === 'motorista' ? 'driver' : 'passenger') : `
              <div class="avatar-initials-thumb ${s.tipo_usuario === 'motorista' ? 'driver' : ''}">
                ${(s.usuario_nome || 'U').charAt(0).toUpperCase()}
              </div>
            `}
            <div>
              <strong style="display:block; font-size:12.5px;">${escapeHtml(s.usuario_nome)}</strong>
              <span class="tag-dept" style="font-size:12px;">${isPass ? '👤 Passageiro' : '🚗 Motorista'}</span>
            </div>
          </div>
        </td>
        <td>
          <div style="display:flex; flex-direction:column; gap:4px;">
            <span class="alteration-type-tag"><i class="fas fa-tag"></i> ${typeTagLabel}</span>
            <small style="color:var(--ink-soft); font-size:12px; line-height:1.35;">
              ${s.justificativa ? escapeHtml(s.justificativa) : 'Sem justificativa informada pelo usuário.'}
            </small>
          </div>
        </td>
        <td>
          ${diffHTML}
        </td>
        <td>
          <span class="status-badge ${statusBadgeClass}">${statusLabel}</span>
          <small style="color:var(--ink-soft); display:block; margin-top:4px; font-size:12px;">${dateStr}</small>
          ${s.analisado_por ? `<small style="color:var(--green); display:block; font-size:12px;">Por: ${escapeHtml(s.analisado_por)}</small>` : ''}
          ${s.motivo_rejeicao ? `<small style="color:var(--red); display:block; font-size:12px; font-weight:700;">Motivo: ${escapeHtml(s.motivo_rejeicao)}</small>` : ''}
        </td>
        <td style="text-align:right;">
          ${s.status === 'Pendente' ? `
            <div style="display:flex; gap:6px; justify-content:flex-end;">
              ${s.tipo_alteracao === 'foto' && (s.dados_novos?.foto_url || s.dados_novos?.avatar_url) ? `<button class="btn btn-secondary" style="padding:6px 10px; font-size:12px; min-height:30px; width:auto;" onclick="analyzeRequestedPhoto('${s.id}')" title="Visualizar e decidir a foto"><i class="fas fa-camera"></i> Analisar Foto</button>` : ''}
              <button class="btn btn-primary" style="padding:6px 12px; font-size:12px; min-height:30px; width:auto;" onclick="aprovarAlteracao('${s.id}')" title="Aprovar e atualizar dados oficiais">
                <i class="fas fa-check"></i> Aprovar Oficial
              </button>
              <button class="btn btn-secondary" style="padding:6px 10px; font-size:12px; min-height:30px; width:auto; color:var(--red); border-color:var(--red);" onclick="abrirModalRejeicao('${s.id}')" title="Reprovar alteração">
                <i class="fas fa-ban"></i> Reprovar
              </button>
            </div>
          ` : `
            <span style="font-size:12px; color:var(--ink-soft); font-weight:700;">
              <i class="fas ${s.status === 'Aprovado' ? 'fa-circle-check' : 'fa-circle-xmark'}"></i> Processado
            </span>
          `}
        </td>
      </tr>
    `;
  });

  html += `
      </tbody>
    </table>
  `;

  container.innerHTML = html;
}

function renderDiffHTML(oldData, newData, tipoAlt) {
  if (!oldData && !newData) return '<span style="color:var(--ink-soft);">Sem dados para comparar.</span>';
  const o = oldData || {};
  const n = newData || {};
  const keys = Array.from(new Set([...Object.keys(o), ...Object.keys(n)]));
  if (keys.length === 0) return '<span style="color:var(--ink-soft);">Nenhum campo modificado.</span>';

  const labels = {
    nome: "Nome",
    nome_social: "Nome Social",
    nome_completo: "Nome Completo",
    empresa: "Empresa Conveniada",
    setor: "Setor / Área",
    matricula: "Matrícula",
    turno: "Turno de Trabalho",
    telefone: "Telefone / WhatsApp",
    email: "E-mail",
    cpf: "CPF",
    categoria: "Categoria",
    categoria_tipo: "Tipo de Categoria",
    marca_veiculo: "Marca do Veículo",
    modelo_veiculo: "Modelo",
    placa_veiculo: "Placa",
    cor_veiculo: "Cor",
    foto_url: "Foto de Perfil"
  };

  let rowsHtml = "";
  keys.forEach((k) => {
    const valOld = o[k] !== undefined && o[k] !== null ? String(o[k]) : "—";
    const valNew = n[k] !== undefined && n[k] !== null ? String(n[k]) : "—";
    const fieldName = labels[k] || k;

    if (k === "foto_url" || k === "avatar_url") {
      rowsHtml += `
        <div style="margin-bottom:6px;">
          <strong style="font-size:12px; color:var(--ink-soft); ">${fieldName}:</strong>
          <div class="diff-box" style="margin-top:4px;">
            <div class="diff-col">
              <span class="diff-title"><i class="fas fa-image"></i> Atual Oficial</span>
              ${valOld !== "—" ? `<img data-admin-photo="${escapeHtml(valOld)}" alt="Foto atual" style="width:46px; height:46px; border-radius:50%; object-fit:cover; border:2px solid var(--line);">` : '<span class="diff-val-old">Sem foto</span>'}
            </div>
            <div class="diff-col">
              <span class="diff-title" style="color:var(--green);"><i class="fas fa-sparkles"></i> Nova Solicitada</span>
              ${valNew !== "—" ? `<img data-admin-photo="${escapeHtml(valNew)}" alt="Nova foto" style="width:46px; height:46px; border-radius:50%; object-fit:cover; border:2px solid var(--green);">` : '<span class="diff-val-new">Sem foto</span>'}
            </div>
          </div>
        </div>
      `;
    } else {
      rowsHtml += `
        <div style="margin-bottom:6px;">
          <strong style="font-size:12px; color:var(--ink-soft); ">${fieldName}:</strong>
          <div class="diff-box" style="margin-top:2px;">
            <div class="diff-col">
              <span class="diff-title"><i class="fas fa-lock"></i> Atual Oficial</span>
              <div class="diff-val-old">${escapeHtml(valOld)}</div>
            </div>
            <div class="diff-col">
              <span class="diff-title" style="color:var(--green);"><i class="fas fa-pen"></i> Novo Solicitado</span>
              <div class="diff-val-new">${escapeHtml(valNew)}</div>
            </div>
          </div>
        </div>
      `;
    }
  });

  return rowsHtml || '<div style="color:var(--ink-soft); font-size:12px;">Nenhuma alteração detectada nos campos.</div>';
}

// Confirma a linha modificada no Supabase
async function saveRegistration(target, id, changes, profile = null, options = {}) {
  motoristaFotos.delete(id); // a edição pode ter trocado a foto
  const { data, error } = await supabaseClient.rpc("admin_save_registration_v17", {
    p_target: target, p_id: id, p_changes: changes, p_profile: profile,
    p_create: options.create === true, p_review: options.review || null, p_request: options.request || null
  });
  if (error && !options.create) {
    const code = /^[A-Z0-9]{5,10}$/.test(error.code) ? error.code : "RPC";
    const reason = ["ADMIN_REQUIRED", "INVALID_REGISTRATION", "INVALID_FIELDS", "PROFILE_ROLE_MISMATCH",
      "REGISTRATION_NOT_CONFIRMED", "STALE_REQUEST", "REQUEST_FAILED"].includes(error.message)
      ? error.message : ({ "23505": "valor duplicado", "23502": "campo obrigatório",
        "22P02": "tipo inválido", "42703": "coluna inexistente", "42501": "acesso negado" }[code] || "registro não confirmado");
    const safeReason = ({ "23503": "referencia invalida", "23514": "constraint rejeitou os dados",
      "PGRST202": "funcao ou assinatura ausente no cache PostgREST",
      "PGRST204": "coluna ausente no cache PostgREST", "PGRST116": "resultado divergente" }[code] || reason);
    // Preserve only PostgREST's bounded status and a known-safe SQLSTATE/message.
    // Never surface response bodies, hints, details, request values or headers.
    const httpStatus = Number.isInteger(error.status) ? error.status : null;
    throw new Error('RPC v17' + (httpStatus ? ' HTTP ' + httpStatus : '') + ' (' + code + ') ' + safeReason);
  }
  if (error || data?.record?.id !== id || (options.review && data.request?.status !== options.review.status)
      || (options.request && (!data.request?.id || data.request.status !== "Pendente"))) {
    throw new Error(options.create && profile ? "Conta criada no Auth. Confira o cadastro no painel. Se ausente, repita nesta aba com o mesmo e-mail em até 15 minutos." : "Gravação administrativa não confirmada. Confira o cadastro antes de repetir.");
  }
  return data;
}

async function updateConfirmedRecord(tableName, recordId, payload) {
  const { data, error } = await supabaseClient.from(tableName).update(payload).eq("id", recordId).select("id").single();
  if (error || data?.id !== recordId) throw new Error("Atualização não confirmada em " + tableName);
}

// APROVAÇÃO OFICIAL DE ALTERAÇÃO CADASTRAL
async function aprovarAlteracao(solicitacaoId) {
  const item = solicitacoesCache.find((s) => String(s.id) === String(solicitacaoId));
  if (!item) return;

  if (!confirm(`Deseja homologar e aprovar a alteração cadastral para "${item.usuario_nome}"? Os dados oficiais serão atualizados imediatamente.`)) {
    return;
  }

  try {
    await requirePendingRequest(item);
    if (item.tipo_alteracao === "foto") return await reviewReplacement(item, true);
    const novos = item.dados_novos || {};
    let adminEmail = "Administrador SR";
    if (supabaseClient && supabaseClient.auth) {
      const { data: sessionData } = await supabaseClient.auth.getSession();
      if (sessionData && sessionData.session && sessionData.session.user) {
        adminEmail = sessionData.session.user.email || "Administrador SR";
      }
    }

    // 1. Normalização profunda dos dados novos
    const nomeNormalizado = novos.nome || novos.name || novos.fullName || novos.displayName || novos.nome_social || novos.nome_completo;
    const telefoneNormalizado = novos.telefone || novos.phone || novos.whatsapp || novos.celular;
    const cpfNormalizado = novos.cpf;
    const enderecoNormalizado = novos.endereco || novos.pickup_address || novos.address;
    const empresaNormalizada = novos.empresa || novos.company || novos.corporate_company || novos.razao_social;
    const setorNormalizado = novos.setor || novos.department;
    const matriculaNormalizada = novos.matricula || novos.employee_registration || novos.employee_id;
    const turnoNormalizado = novos.turno || novos.shift;
    if (novos.foto_url || novos.avatar_url || novos.foto || novos.avatar) {
      throw new Error("Pedido misto. Solicite uma alteração exclusiva de foto.");
    }



    // 3. Atualiza no Supabase (Atualiza tabelas específicas e a tabela profiles)
    if (!supabaseClient) throw new Error("Conexão indisponível.");
    {
      try {
        let changes, profileChanges;
        if (item.tipo_usuario === "passageiro") {
          // Payload para a tabela passageiros
          const passPayload = {
            nome: nomeNormalizado,
            nome_social: nomeNormalizado,
            nome_completo: nomeNormalizado,
            telefone: telefoneNormalizado,
            phone: telefoneNormalizado,
            cpf: cpfNormalizado,
            endereco: enderecoNormalizado,
            pickup_address: enderecoNormalizado,
            empresa: empresaNormalizada,
            company: empresaNormalizada,
            setor: setorNormalizado,
            department: setorNormalizado,
            matricula: matriculaNormalizada,
            employee_registration: matriculaNormalizada,
            turno: turnoNormalizado,
            shift: turnoNormalizado,
            solicitacao_pendente: false,
            updated_at: new Date().toISOString()
          };
          Object.keys(passPayload).forEach((k) => passPayload[k] === undefined && delete passPayload[k]);
          changes = passPayload;

          // Payload para a tabela profiles
          const profPayload = {
            name: nomeNormalizado,
            nome: nomeNormalizado,
            full_name: nomeNormalizado,
            phone: telefoneNormalizado,
            telefone: telefoneNormalizado,
            cpf: cpfNormalizado,
            pickup_address: enderecoNormalizado,
            endereco: enderecoNormalizado,
            company: empresaNormalizada,
            empresa: empresaNormalizada,
            corporate_company: empresaNormalizada,
            department: setorNormalizado,
            setor: setorNormalizado,
            employee_registration: matriculaNormalizada,
            matricula: matriculaNormalizada,
            shift: turnoNormalizado,
            turno: turnoNormalizado,
            solicitacao_pendente: false,
            updated_at: new Date().toISOString()
          };
          Object.keys(profPayload).forEach((k) => profPayload[k] === undefined && delete profPayload[k]);
          profileChanges = profPayload;

        } else {
          // Payload para a tabela motoristas
          const drvPayload = {
            nome: nomeNormalizado,
            nome_social: nomeNormalizado,
            nome_completo: nomeNormalizado,
            telefone: telefoneNormalizado,
            phone: telefoneNormalizado,
            cpf: cpfNormalizado,
            marca_veiculo: novos.marca_veiculo || novos.brand,
            modelo_veiculo: novos.modelo_veiculo || novos.model,
            cor_veiculo: novos.cor_veiculo || novos.color,
            placa_veiculo: novos.placa_veiculo || novos.plate,
            dados_pessoais_status: "Aprovado",
            pending_personal_data: null,
            solicitacao_pendente: false,
            updated_at: new Date().toISOString()
          };
          if (novos.categoria_tipo !== undefined || item.tipo_alteracao === "categoria") {
            if (!resolveDriverOperationalType(novos)) throw new Error("Permissões inconsistentes.");
            Object.assign(drvPayload, { categoria_tipo: novos.categoria_tipo, recebe_voucher: true, recebe_particular: novos.recebe_particular });
          }

          Object.keys(drvPayload).forEach((k) => drvPayload[k] === undefined && delete drvPayload[k]);
          changes = drvPayload;

          // Payload para a tabela profiles do motorista
          const profPayload = {
            name: nomeNormalizado,
            nome: nomeNormalizado,
            full_name: nomeNormalizado,
            phone: telefoneNormalizado,
            telefone: telefoneNormalizado,
            cpf: cpfNormalizado,
            solicitacao_pendente: false,
            updated_at: new Date().toISOString()
          };
          Object.keys(profPayload).forEach((k) => profPayload[k] === undefined && delete profPayload[k]);
          profileChanges = profPayload;
        }

        // Atualiza o status em solicitacoes_alteracao no Supabase
        await saveRegistration(item.tipo_usuario === "passageiro" ? "passageiros" : "motoristas",
          item.usuario_id, changes, profileChanges, { review: { id: item.id, dados_novos: item.dados_novos,
            tipo_alteracao: item.tipo_alteracao, status: "Aprovado" } });
      } catch (dbErr) { throw dbErr; }
    }
    // Atualiza cache local de usuários oficiais
    if (item.tipo_usuario === "passageiro") {
      const p = passageirosCache.find((u) => String(u.id) === String(item.usuario_id));
      if (p) {
        if (nomeNormalizado) { p.nome = nomeNormalizado; p.name = nomeNormalizado; }
        if (telefoneNormalizado) { p.telefone = telefoneNormalizado; p.phone = telefoneNormalizado; }
        if (cpfNormalizado) p.cpf = cpfNormalizado;
        if (enderecoNormalizado) { p.endereco = enderecoNormalizado; p.pickup_address = enderecoNormalizado; }
        if (empresaNormalizada) { p.empresa = empresaNormalizada; p.company = empresaNormalizada; }
        if (setorNormalizado) { p.setor = setorNormalizado; p.department = setorNormalizado; }
        if (matriculaNormalizada) { p.matricula = matriculaNormalizada; p.employee_registration = matriculaNormalizada; }
        if (turnoNormalizado) { p.turno = turnoNormalizado; p.shift = turnoNormalizado; }
        p.solicitacao_pendente = false;
        p.updated_at = new Date().toISOString();
      }
    } else {
      const m = motoristasCache.find((u) => String(u.id) === String(item.usuario_id));
      if (m) {
        if (nomeNormalizado) { m.nome = nomeNormalizado; m.nome_social = nomeNormalizado; m.name = nomeNormalizado; }
        if (telefoneNormalizado) { m.telefone = telefoneNormalizado; m.phone = telefoneNormalizado; }
        if (cpfNormalizado) m.cpf = cpfNormalizado;
        if (novos.marca_veiculo || novos.brand) m.marca_veiculo = novos.marca_veiculo || novos.brand;
        if (novos.modelo_veiculo || novos.model) m.modelo_veiculo = novos.modelo_veiculo || novos.model;
        if (novos.cor_veiculo || novos.color) m.cor_veiculo = novos.cor_veiculo || novos.color;
        if (novos.placa_veiculo || novos.plate) m.placa_veiculo = novos.placa_veiculo || novos.plate;
        if (resolveDriverOperationalType(novos)) {
          const isEmpresa = novos.categoria_tipo === "empresa";
          m.categoria_tipo = isEmpresa ? "empresa" : "particular";

          m.recebe_voucher = true;
          m.recebe_particular = !isEmpresa;
        }
        m.dados_pessoais_status = "Aprovado";
        m.solicitacao_pendente = false;
        m.updated_at = new Date().toISOString();
      }
    }

    // 2. Atualiza item no cache de solicitações
    item.status = "Aprovado";
    item.analisado_por = adminEmail;
    item.analisado_em = new Date().toISOString();
    item.updated_at = new Date().toISOString();

    showNotification(`Alteração de "${item.usuario_nome}" homologada com sucesso! Os dados oficiais foram atualizados.`, "success");
    updateMetrics();
    renderOverviewApprovals();
    renderSolicitacoes();
    renderPassengerApprovals();
    renderPassengersBase();
    renderApprovals();
    renderDrivers();
  } catch (err) {
    console.error("Erro ao aprovar alteração:", err);
    showNotification("Erro ao homologar alteração: " + err.message, "error");
  }
}

// REJEIÇÃO DE ALTERAÇÃO CADASTRAL
function abrirModalRejeicao(solicitacaoId) {
  const modal = document.getElementById("alteration-reject-modal");
  const idInput = document.getElementById("alt-reject-id");
  const reasonInput = document.getElementById("alt-reject-reason");
  const feedback = document.getElementById("alt-reject-feedback");

  if (idInput) idInput.value = solicitacaoId;
  if (reasonInput) reasonInput.value = "";
  if (feedback) {
    feedback.textContent = "";
    feedback.className = "feedback-msg";
  }
  if (modal) modal.classList.remove("hidden");
}

function setupAlterationRejectModal() {
  const modal = document.getElementById("alteration-reject-modal");
  const closeBtn = document.getElementById("close-alt-reject-modal");
  const cancelBtn = document.getElementById("btn-cancel-alt-reject");
  const form = document.getElementById("alt-reject-form");
  const feedback = document.getElementById("alt-reject-feedback");

  let saving = false;
  function fechar() {
    if (saving) return;
    if (modal) modal.classList.add("hidden");
  }

  if (closeBtn) closeBtn.addEventListener("click", fechar);
  if (cancelBtn) cancelBtn.addEventListener("click", fechar);

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = document.getElementById("alt-reject-id").value;
      const reason = document.getElementById("alt-reject-reason").value.trim();

      if (!reason) {
        if (feedback) {
          feedback.textContent = "Informe a justificativa da recusa.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const item = solicitacoesCache.find((s) => String(s.id) === String(id));
      if (saving) return;
      const submit = form.querySelector('[type="submit"]');
      try {
        if (!item) throw new Error("Pedido indisponível. Atualize a lista.");
        saving = true;
        submit.disabled = true;
        if (feedback) feedback.textContent = "";
        let adminEmail = "Administrador SR";
        if (supabaseClient && supabaseClient.auth) {
          const { data: sessionData } = await supabaseClient.auth.getSession();
          if (sessionData && sessionData.session && sessionData.session.user) {
            adminEmail = sessionData.session.user.email || "Administrador SR";
          }
        }

        await requirePendingRequest(item);
        if (item.tipo_alteracao === "foto") {
          await reviewReplacement(item, false, reason);
          saving = false;
          fechar();
          return;
        }
            const targetTable = item.tipo_usuario === "passageiro" ? "passageiros" : "motoristas";
            const rejectPayload = {
              solicitacao_pendente: false,
              pending_personal_data: null,
              dados_pessoais_status: "Reprovado",
              pending_company_data: null,
              dados_empresa_status: "Reprovado",
              updated_at: new Date().toISOString()
            };
        await saveRegistration(targetTable, item.usuario_id, rejectPayload,
          { solicitacao_pendente: false, updated_at: new Date().toISOString() },
          { review: { id: item.id, dados_novos: item.dados_novos, tipo_alteracao: item.tipo_alteracao,
            status: "Rejeitado", motivo_rejeicao: reason } });
        // Limpa flag de solicitação pendente no cache oficial
        if (item.tipo_usuario === "passageiro") {
          const p = passageirosCache.find((u) => String(u.id) === String(item.usuario_id));
          if (p) p.solicitacao_pendente = false;
        } else {
          const m = motoristasCache.find((u) => String(u.id) === String(item.usuario_id));
          if (m) m.solicitacao_pendente = false;
        }

        item.status = "Rejeitado";
        item.motivo_rejeicao = reason;
        item.analisado_por = adminEmail;
        item.analisado_em = new Date().toISOString();
        item.updated_at = new Date().toISOString();

        showNotification(`Solicitação de alteração para "${item.usuario_nome}" foi reprovada. Dados oficiais mantidos.`, "warning");
        saving = false;
        fechar();
        updateMetrics();
        renderOverviewApprovals();
        renderSolicitacoes();
        renderPassengersBase();
        renderDrivers();
      } catch (err) {
        console.error("Erro ao rejeitar alteração:", err);
        if (feedback) {
          feedback.textContent = "Erro ao rejeitar: " + err.message;
          feedback.className = "feedback-msg error";
        }
      } finally {
        saving = false;
        submit.disabled = false;
      }
    });
  }
}

// MODAL DE SIMULAÇÃO DE ALTERAÇÃO PELO APP
function openAlterationSimModal() {
  const modal = document.getElementById("alteration-sim-modal");
  const userTypeSelect = document.getElementById("alt-user-type");
  const userSelect = document.getElementById("alt-user-select");
  const altTypeSelect = document.getElementById("alt-type-select");
  const feedback = document.getElementById("alteration-sim-feedback");
  const justification = document.getElementById("alt-justification");

  if (feedback) {
    feedback.textContent = "";
    feedback.className = "feedback-msg";
  }
  if (justification) justification.value = "";

  populateSimUsersList();
  renderAlterationFieldInputs();

  if (modal) modal.classList.remove("hidden");
}

function populateSimUsersList() {
  const userTypeSelect = document.getElementById("alt-user-type");
  const userSelect = document.getElementById("alt-user-select");
  if (!userTypeSelect || !userSelect) return;

  const isPass = userTypeSelect.value === "passageiro";
  let html = '<option value="">Selecione um usuário...</option>';

  if (isPass) {
    passageirosCache.forEach((p) => {
      const name = p.nome_social || p.nome || "Passageiro";
      const emp = p.empresa || "Sem empresa";
      html += `<option value="${p.id}" data-type="passageiro">${escapeHtml(name)} (${escapeHtml(emp)})</option>`;
    });
  } else {
    motoristasCache.forEach((m) => {
      const name = m.nome_social || m.nome || "Motorista";
      const cat = resolveDriverOperationalType(m) || "Modalidade pendente";
      html += `<option value="${m.id}" data-type="motorista">${escapeHtml(name)} [${cat}]</option>`;
    });
  }

  userSelect.innerHTML = html;
}

function renderAlterationFieldInputs() {
  const userTypeSelect = document.getElementById("alt-user-type");
  const userSelect = document.getElementById("alt-user-select");
  const altTypeSelect = document.getElementById("alt-type-select");
  const container = document.getElementById("alt-fields-container");

  if (!container || !userTypeSelect || !altTypeSelect) return;

  const isPass = userTypeSelect.value === "passageiro";
  const selectedUserId = userSelect ? userSelect.value : "";
  const altType = altTypeSelect.value;

  const currentUser = isPass
    ? passageirosCache.find((p) => String(p.id) === String(selectedUserId))
    : motoristasCache.find((m) => String(m.id) === String(selectedUserId));

  let html = "";

  if (altType === "empresa") {
    const curEmp = (currentUser && currentUser.empresa) || "Nenhuma";
    const curSet = (currentUser && currentUser.setor) || "Nenhum";
    const curMat = (currentUser && currentUser.matricula) || "Nenhuma";

    html = `
      <div style="font-size:12px; margin-bottom:10px; color:var(--ink-soft);">
        <strong>Dados Oficiais Atuais:</strong> Empresa: <em>${escapeHtml(curEmp)}</em> | Setor: <em>${escapeHtml(curSet)}</em> | Matrícula: <em>${escapeHtml(curMat)}</em>
      </div>
      <div class="form-group">
        <label for="alt-new-empresa">Nova Empresa Conveniada *</label>
        <select id="alt-new-empresa" required>
          <option value="">Selecione a nova empresa...</option>
          ${empresasCache.map((c) => `<option value="${escapeHtml(c.trade_name || c.name)}">${escapeHtml(c.trade_name || c.name)}</option>`).join("")}
        </select>
      </div>
      <div class="form-grid">
        <div class="form-group">
          <label for="alt-new-setor">Novo Setor / Área</label>
          <input type="text" id="alt-new-setor" placeholder="Ex: Engenharia / Logística">
        </div>
        <div class="form-group">
          <label for="alt-new-matricula">Nova Matrícula</label>
          <input type="text" id="alt-new-matricula" placeholder="Ex: MAT-12903">
        </div>
      </div>
    `;
  } else if (altType === "foto") {
    html = `
      <div class="form-group">
        <label for="alt-new-foto-url">URL da Nova Foto de Perfil *</label>
        <input type="url" id="alt-new-foto-url" placeholder="https://images.unsplash.com/..." required>
        <small style="color:var(--ink-soft); display:block; margin-top:4px;">No app móvel, o usuário captura a foto da câmera ou galeria.</small>
      </div>
    `;
  } else if (altType === "categoria") {
    const curCat = resolveDriverOperationalType(currentUser) || "";
    html = `
      <div style="font-size:12px; margin-bottom:10px; color:var(--ink-soft);">
        <strong>Categoria Atual:</strong> <em>${escapeHtml(curCat)}</em>
      </div>
      <div class="form-group">
        <label for="alt-new-categoria">Nova Categoria de Motorista *</label>
        <select id="alt-new-categoria" required><option value="" selected>Selecione</option>
          <option value="particular">Motorista Particular (Atende corridas corporativas via voucher + particulares)</option>
          <option value="empresa">Frota Empresa / Convênio Exclusivo (Apenas corridas corporativas via voucher)</option>
        </select>
      </div>
    `;
  } else if (altType === "veiculo") {
    const curV = currentUser ? `${currentUser.marca_veiculo || ''} ${currentUser.modelo_veiculo || ''} (${currentUser.placa_veiculo || 'Sem placa'})` : 'Nenhum';
    html = `
      <div style="font-size:12px; margin-bottom:10px; color:var(--ink-soft);">
        <strong>Veículo Atual:</strong> <em>${escapeHtml(curV)}</em>
      </div>
      <div class="form-grid">
        <div class="form-group">
          <label for="alt-new-marca">Marca do Veículo *</label>
          <input type="text" id="alt-new-marca" placeholder="Ex: Toyota" required>
        </div>
        <div class="form-group">
          <label for="alt-new-modelo">Modelo do Veículo *</label>
          <input type="text" id="alt-new-modelo" placeholder="Ex: Corolla Cross" required>
        </div>
      </div>
      <div class="form-grid">
        <div class="form-group">
          <label for="alt-new-placa">Placa do Veículo *</label>
          <input type="text" id="alt-new-placa" placeholder="Ex: PHA-4E21" required>
        </div>
        <div class="form-group">
          <label for="alt-new-cor">Cor do Veículo *</label>
          <input type="text" id="alt-new-cor" placeholder="Ex: Prata" required>
        </div>
      </div>
    `;
  } else if (altType === "contato") {
    const curTel = (currentUser && currentUser.telefone) || "Não inf.";
    const curEmail = (currentUser && currentUser.email) || "Não inf.";
    html = `
      <div style="font-size:12px; margin-bottom:10px; color:var(--ink-soft);">
        <strong>Contatos Atuais:</strong> Telefone: <em>${escapeHtml(curTel)}</em> | E-mail: <em>${escapeHtml(curEmail)}</em>
      </div>
      <div class="form-grid">
        <div class="form-group">
          <label for="alt-new-telefone">Novo Telefone / WhatsApp</label>
          <input type="text" id="alt-new-telefone" placeholder="(92) 9XXXX-XXXX">
        </div>
        <div class="form-group">
          <label for="alt-new-email">Novo E-mail</label>
          <input type="email" id="alt-new-email" placeholder="usuario@email.com">
        </div>
      </div>
    `;
  } else {
    html = `
      <div class="form-group">
        <label for="alt-new-nome">Nome Completo / Social Solicitado</label>
        <input type="text" id="alt-new-nome" placeholder="Nome atualizado">
      </div>
    `;
  }

  container.innerHTML = html;
}

function setupAlterationSimModal() {
  const modal = document.getElementById("alteration-sim-modal");
  const closeBtn = document.getElementById("close-alteration-sim-modal");
  const cancelBtn = document.getElementById("btn-cancel-alt-modal");
  const userTypeSelect = document.getElementById("alt-user-type");
  const userSelect = document.getElementById("alt-user-select");
  const altTypeSelect = document.getElementById("alt-type-select");
  const form = document.getElementById("alteration-sim-form");
  const feedback = document.getElementById("alteration-sim-feedback");

  function fechar() {
    if (modal) modal.classList.add("hidden");
  }

  if (closeBtn) closeBtn.addEventListener("click", fechar);
  if (cancelBtn) cancelBtn.addEventListener("click", fechar);

  if (userTypeSelect) {
    userTypeSelect.addEventListener("change", () => {
      populateSimUsersList();
      renderAlterationFieldInputs();
    });
  }

  if (userSelect) {
    userSelect.addEventListener("change", () => {
      renderAlterationFieldInputs();
    });
  }

  if (altTypeSelect) {
    altTypeSelect.addEventListener("change", () => {
      renderAlterationFieldInputs();
    });
  }

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const userType = userTypeSelect.value;
      const userId = userSelect.value;
      const altType = altTypeSelect.value;
      const just = document.getElementById("alt-justification").value.trim();

      if (!userId) {
        if (feedback) {
          feedback.textContent = "Selecione um usuário cadastrado.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const currentUser = userType === "passageiro"
        ? passageirosCache.find((p) => String(p.id) === String(userId))
        : motoristasCache.find((m) => String(m.id) === String(userId));

      if (!currentUser) {
        if (feedback) {
          feedback.textContent = "Usuário não localizado no cache.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const userName = currentUser.nome_social || currentUser.nome || (userType === "passageiro" ? "Passageiro" : "Motorista");

      // Monta dados_anteriores e dados_novos
      let dadosAnteriores = {};
      let dadosNovos = {};

      if (altType === "empresa") {
        const newEmp = document.getElementById("alt-new-empresa") ? document.getElementById("alt-new-empresa").value : "";
        const newSet = document.getElementById("alt-new-setor") ? document.getElementById("alt-new-setor").value : "";
        const newMat = document.getElementById("alt-new-matricula") ? document.getElementById("alt-new-matricula").value : "";

        if (!newEmp) {
          if (feedback) {
            feedback.textContent = "Selecione a nova empresa.";
            feedback.className = "feedback-msg error";
          }
          return;
        }

        dadosAnteriores = {
          empresa: currentUser.empresa || "",
          setor: currentUser.setor || "",
          matricula: currentUser.matricula || ""
        };
        dadosNovos = {
          empresa: newEmp,
          setor: newSet || currentUser.setor || "",
          matricula: newMat || currentUser.matricula || ""
        };
      } else if (altType === "foto") {
        const newFoto = document.getElementById("alt-new-foto-url") ? document.getElementById("alt-new-foto-url").value.trim() : "";
        if (!newFoto) {
          if (feedback) {
            feedback.textContent = "Informe a URL da nova foto.";
            feedback.className = "feedback-msg error";
          }
          return;
        }
        dadosAnteriores = { foto_url: currentUser.foto_url || currentUser.avatar_url || "" };
        dadosNovos = { foto_url: newFoto, avatar_url: newFoto };
      } else if (altType === "categoria") {
        const newCatVal = document.getElementById("alt-new-categoria")?.value;
        if (!["empresa","particular"].includes(newCatVal)) throw new Error("Selecione a modalidade.");
        const isEmp = newCatVal === "empresa";
        dadosAnteriores = {
          categoria_tipo: resolveDriverOperationalType(currentUser),

        };
        dadosNovos = {
          categoria_tipo: isEmp ? "empresa" : "particular",

          recebe_voucher: true,
          recebe_particular: !isEmp
        };
      } else if (altType === "veiculo") {
        const newMarca = document.getElementById("alt-new-marca") ? document.getElementById("alt-new-marca").value.trim() : "";
        const newModelo = document.getElementById("alt-new-modelo") ? document.getElementById("alt-new-modelo").value.trim() : "";
        const newPlaca = document.getElementById("alt-new-placa") ? document.getElementById("alt-new-placa").value.trim().toUpperCase() : "";
        const newCor = document.getElementById("alt-new-cor") ? document.getElementById("alt-new-cor").value.trim() : "";

        if (!newMarca || !newModelo || !newPlaca) {
          if (feedback) {
            feedback.textContent = "Preencha os campos obrigatórios do veículo.";
            feedback.className = "feedback-msg error";
          }
          return;
        }

        dadosAnteriores = {
          marca_veiculo: currentUser.marca_veiculo || "",
          modelo_veiculo: currentUser.modelo_veiculo || "",
          placa_veiculo: currentUser.placa_veiculo || "",
          cor_veiculo: currentUser.cor_veiculo || ""
        };
        dadosNovos = {
          marca_veiculo: newMarca,
          modelo_veiculo: newModelo,
          placa_veiculo: newPlaca,
          cor_veiculo: newCor || currentUser.cor_veiculo || ""
        };
      } else if (altType === "contato") {
        const newTel = document.getElementById("alt-new-telefone") ? document.getElementById("alt-new-telefone").value.trim() : "";
        const newEmail = document.getElementById("alt-new-email") ? document.getElementById("alt-new-email").value.trim() : "";
        dadosAnteriores = {
          telefone: currentUser.telefone || "",
          email: currentUser.email || ""
        };
        dadosNovos = {
          telefone: newTel || currentUser.telefone || "",
          email: newEmail || currentUser.email || ""
        };
      } else {
        const newNome = document.getElementById("alt-new-nome") ? document.getElementById("alt-new-nome").value.trim() : "";
        dadosAnteriores = { nome: currentUser.nome || currentUser.nome_social || "" };
        dadosNovos = { nome: newNome || currentUser.nome || "" };
      }

      try {
        await requireConfirmedAdmin();
          const insertPayload = {
            tipo_usuario: userType,
            usuario_id: userId,
            usuario_nome: userName,
            tipo_alteracao: altType,
            dados_anteriores: dadosAnteriores,
            dados_novos: dadosNovos,
            justificativa: just || "Solicitação de atualização via aplicativo",
            status: "Pendente"
          };
        const target = userType === "passageiro" ? "passageiros" : "motoristas";
        const result = await saveRegistration(target, userId, { solicitacao_pendente: true }, null, { request: insertPayload });
        solicitacoesCache.unshift(result.request);
        currentUser.solicitacao_pendente = true;
      } catch (err) {
        showNotification(err.message + " Consulte as solicitações antes de repetir.", "error");
        await loadSolicitacoes();
        return;
      }

      showNotification(`Solicitação enviada com sucesso! Status: "Aguardando aprovação". Os dados oficiais permanecem inalterados até moderação.`, "info");
      fechar();
      updateMetrics();
      renderOverviewApprovals();
      renderSolicitacoes();
      renderPassengersBase();
      renderDrivers();
    });
  }
}

async function requirePendingRequest(item) {
  await requireConfirmedAdmin();
  const { data, error } = await supabaseClient.from("solicitacoes_alteracao")
    .select("*").eq("id", item.id).eq("status", "Pendente").single();
  if (error || !data || data.usuario_id !== item.usuario_id ||
      data.tipo_usuario !== item.tipo_usuario || data.tipo_alteracao !== item.tipo_alteracao ||
      JSON.stringify(data.dados_novos) !== JSON.stringify(item.dados_novos)) {
    throw new Error("Solicitação alterada ou indisponível. Atualize a lista.");
  }
}

// --- ABA: APROVAÇÕES DE PASSAGEIROS ---
function setupPassengerFilters() {
  const searchInput = document.getElementById("search-passenger-input");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      passengerSearchQuery = e.target.value.toLowerCase().trim();
      renderPassengerApprovals();
    });
  }

  const companySelect = document.getElementById("filter-passenger-company");
  if (companySelect) {
    companySelect.addEventListener("change", (e) => {
      passengerCompanyFilter = e.target.value;
      renderPassengerApprovals();
    });
  }

  const searchBaseInput = document.getElementById(
    "search-passengers-base-input",
  );
  if (searchBaseInput) {
    searchBaseInput.addEventListener("input", (e) => {
      passengerBaseSearchQuery = e.target.value.toLowerCase().trim();
      renderPassengersBase();
    });
  }
}

function updateCompanyFilterOptions() {
  const select = document.getElementById("filter-passenger-company");
  if (!select) return;

  const currentSelected = select.value;
  const fromPass = passageirosCache.map((p) => p.empresa).filter((emp) => emp && emp.trim() !== "");
  const fromComp = empresasCache.map((c) => c.trade_name || c.name).filter((emp) => emp && emp.trim() !== "");
  const companies = Array.from(new Set([...fromPass, ...fromComp])).sort();

  let html = '<option value="">Todas as empresas</option>';
  companies.forEach((emp) => {
    html += `<option value="${escapeHtml(emp)}" ${currentSelected === emp ? "selected" : ""}>${escapeHtml(emp)}</option>`;
  });
  select.innerHTML = html;
}

function renderPassengerApprovals() {
  const container = document.getElementById("passenger-approvals-container");
  if (!container) return;

  let list = passageirosCache.slice();

  // Filtro por Aba
  if (currentPassengerTab === "pending") {
    list = list.filter((p) => p.status === "Pendente");
  } else if (currentPassengerTab === "approved") {
    list = list.filter((p) => p.status === "Aprovado");
  } else if (currentPassengerTab === "rejected") {
    list = list.filter((p) => p.status === "Reprovado");
  }

  // Filtro por Empresa
  if (passengerCompanyFilter) {
    list = list.filter((p) => p.empresa === passengerCompanyFilter);
  }

  // Filtro por Busca de Texto
  if (passengerSearchQuery) {
    list = list.filter((p) => {
      const full = [
        p.nome,
        p.nome_social,
        p.nome_completo,
        p.cpf,
        p.telefone,
        p.email,
        p.empresa,
        p.setor,
        p.matricula,
        p.categoria,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return full.includes(passengerSearchQuery);
    });
  }

  if (list.length === 0) {
    container.innerHTML =
      '<div class="empty-state"><p><i class="fas fa-users-slash" style="font-size:24px; color:var(--ink-soft); margin-bottom:8px; display:block;"></i>Nenhum cadastro de passageiro encontrado com os filtros selecionados.</p></div>';
    return;
  }

  let html = `
    <table class="approval-table" style="width:100%; border-collapse:collapse; text-align:left;">
      <thead>
        <tr>
          <th style="width:50px;">Foto</th>
          <th>Passageiro / Nome</th>
          <th>Contato & E-mail</th>
          <th>Empresa & Setor</th>
          <th>Turno / Matrícula</th>
          <th>Status do Voucher</th>
          <th>Status Geral</th>
          <th style="text-align:right;">Ações</th>
        </tr>
      </thead>
      <tbody>
  `;

  list.forEach((p) => {
    const isPending = p.status === "Pendente";
    const isApproved = p.status === "Aprovado";
    const photoStatus = officialPhotoStatus(p);
    const dateFormatted = p.created_at
      ? new Intl.DateTimeFormat("pt-BR", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(p.created_at))
      : "—";

    const waLink = buildSafeWhatsAppUrlAdmin(p.telefone);

    html += `
      <tr style="border-bottom:1px solid var(--line); font-size:13px;">
        <td style="padding:12px 14px; text-align:center;">
          ${renderAvatarHTML(p, "passenger")}
        </td>
        <td style="padding:14px 16px;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <strong>${escapeHtml(p.nome_social || p.nome)}</strong>
            <span class="photo-status-badge ${photoStatus === 'Aprovada' ? 'approved' : photoStatus === 'Rejeitada' ? 'rejected' : 'pending'}">
              <i class="fas fa-camera"></i> ${photoStatusText(photoStatus, 'Foto em Análise')}
            </span>
            ${p.solicitacao_pendente ? `<span class="alteration-badge-pending" title="Solicitação de alteração cadastral em análise"><i class="fas fa-file-pen"></i> Alteração em Análise</span>` : ''}
          </div>
          <small style="color:var(--ink-soft); display:block;">${escapeHtml(p.nome_completo || p.nome || "")}</small>
          <small style="color:var(--ink-soft); display:block;">CPF: ${escapeHtml(p.cpf || "Não inf.")}</small>
        </td>
        <td style="padding:14px 16px;">
          ${
            waLink
              ? `<a href="${waLink}" target="_blank" style="color:var(--green); font-weight:700; text-decoration:none;"><i class="fab fa-whatsapp"></i> ${escapeHtml(p.telefone || "Sem fone")}</a>`
              : `<span>${escapeHtml(p.telefone || "Sem fone")}</span>`
          }
          <small style="color:var(--ink-soft); display:block;">${escapeHtml(p.email || "Sem e-mail")}</small>
        </td>
        <td style="padding:14px 16px;">
          <span class="tag-company">${escapeHtml(p.empresa || "SR")}</span>
          <small style="color:var(--ink-soft); display:block; margin-top:3px;">${escapeHtml(p.setor || "Geral")}</small>
        </td>
        <td style="padding:14px 16px;">
          <span class="tag-dept">${escapeHtml(p.matricula || p.turno || "Padrão")}</span>
          ${p.endereco ? `<small style="color:var(--ink-soft); display:block; margin-top:2px;" title="${escapeHtml(p.endereco)}"><i class="fas fa-location-dot"></i> ${escapeHtml(p.endereco.slice(0, 25))}${p.endereco.length > 25 ? "..." : ""}</small>` : ""}
        </td>
        <td style="padding:14px 16px;">
          ${
            passengerVoucherEnabled(p)
              ? `<span class="voucher-status-tag unlocked"><i class="fas fa-ticket"></i> Voucher Liberado</span>`
              : isPending
              ? `<span class="voucher-status-tag locked"><i class="fas fa-clock"></i> Em análise</span>`
              : `<span class="voucher-status-tag locked" style="background:var(--red-soft); color:var(--red); border-color:#fca5a5;"><i class="fas fa-ban"></i> Acesso Bloqueado</span>`
          }
        </td>
        <td style="padding:14px 16px;">
          <span class="status-badge ${isPending ? "pending" : isApproved ? "approved" : "rejected"}">
            ${escapeHtml(p.status)}
          </span>
          <small style="color:var(--ink-soft); display:block; font-size:12px; margin-top:3px;">${dateFormatted}</small>
        </td>
        <td style="padding:14px 16px; text-align:right; white-space:nowrap;">
          <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px; margin-right:4px;" onclick="viewPassenger('${p.id}')" title="Visualizar cadastro"><i class="fas fa-eye"></i> Visualizar</button>
          <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px; margin-right:4px;" onclick="editPassenger('${p.id}')" title="Editar cadastro"><i class="fas fa-pen-to-square"></i> Editar</button>
          ${photoActionHTML(p, "passenger")}
          ${
            isPending
              ? `
              <button class="btn btn-primary" style="padding:5px 11px; font-size:12px; margin-right:4px; width:auto; min-height:30px;" onclick="approvePassenger('${p.id}')" title="Homologar">
                <i class="fas fa-check"></i> Homologar
              </button>
              <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:30px; margin-right:4px;" onclick="rejectPassenger('${p.id}')" title="Reprovar">
                <i class="fas fa-ban"></i>
              </button>
              <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:30px;" onclick="deletePassenger('${p.id}')" title="Excluir cadastro permanentemente">
                <i class="fas fa-trash-can" style="color:var(--red);"></i>
              </button>
            `
              : `
              <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px; margin-right:4px;" onclick="deletePassenger('${p.id}')" title="Excluir cadastro permanentemente">
                <i class="fas fa-trash-can" style="color:var(--red);"></i> Excluir
              </button>
              ${
                !isApproved
                  ? `<button class="btn btn-primary" style="padding:4px 8px; font-size:12px; width:auto; min-height:28px;" onclick="approvePassenger('${p.id}')">Reativar cadastro</button>`
                  : ""
              }
            `
          }
        </td>
      </tr>
    `;
  });

  html += "</tbody></table>";
  container.innerHTML = html;
}

// --- ABA: PASSAGEIROS HOMOLOGADOS (BASE ATIVA) ---
function activePassengerCompany(p) {
  const normalize = value => String(value ?? "").trim().toLowerCase();
  const company = normalize(p.empresaCadastro);
  return !!company && empresasCache.some(e => e.active === true &&
    [normalize(e.name), normalize(e.trade_name)].includes(company));
}

function passengerVoucherEnabled(p) {
  const normalize = value => String(value ?? "").trim().toLowerCase();
  return p.voucher_habilitado === true && p.is_approved === true &&
    ["aprovado", "approved", "ativo", "active"].includes(normalize(p.status)) &&
    officialPhotoStatus(p) === "Aprovada" &&
    activePassengerCompany(p);
}

function renderPassengersBase() {
  const container = document.getElementById("passengers-container");
  if (!container) return;

  let ativos = passageirosCache.filter((p) => p.status === "Aprovado");

  if (passengerBaseSearchQuery) {
    ativos = ativos.filter((p) => {
      const full = [p.nome, p.nome_social, p.cpf, p.telefone, p.empresa, p.setor, p.matricula, p.categoria]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return full.includes(passengerBaseSearchQuery);
    });
  }

  if (ativos.length === 0) {
    container.innerHTML =
      '<p class="loading-state">Nenhum passageiro homologado encontrado.</p>';
    return;
  }

  let html = "";
  ativos.forEach((p) => {
    const waLink = buildSafeWhatsAppUrlAdmin(p.telefone);
    const photoStatus = officialPhotoStatus(p);

    html += `
      <div class="driver-card" style="background:var(--white); border:1px solid var(--line); border-radius:var(--radius); padding:18px;">
        <div style="display:flex; align-items:center; gap:12px; margin-bottom:12px;">
          ${renderAvatarHTML(p, "passenger")}
          <div style="flex:1; min-width:0;">
            <strong style="font-size:14px; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(p.nome_social || p.nome)}</strong>
            <small style="font-size:12px; color:var(--ink-soft);">${escapeHtml(p.nome_completo || "")}</small>
          </div>
          <span class="status-badge approved" style="margin-left:auto;">Homologado</span>
        </div>

        <div style="margin-bottom:10px; display:flex; align-items:center; gap:4px; flex-wrap:wrap;">
          <span class="voucher-status-tag ${passengerVoucherEnabled(p) ? "unlocked" : "locked"}"><i class="fas fa-ticket"></i> Voucher Corporativo ${passengerVoucherEnabled(p) ? "Liberado" : "Indisponível"}</span>
          <span class="photo-status-badge ${photoStatus === 'Aprovada' ? 'approved' : photoStatus === 'Rejeitada' ? 'rejected' : 'pending'}">
            <i class="fas fa-camera"></i> ${photoStatusText(photoStatus)}
          </span>
          ${p.solicitacao_pendente ? `<span class="alteration-badge-pending" title="Solicitação de alteração cadastral em análise"><i class="fas fa-file-pen"></i> Alteração em Análise</span>` : ''}
        </div>

        <div style="border-top:1px solid var(--line); padding-top:12px; font-size:12px; color:var(--ink); line-height:1.7;">
          <div><i class="fas fa-building" style="width:18px; color:var(--green);"></i> <strong>${escapeHtml(p.empresa || "Empresa Geral")}</strong></div>
          <div><i class="fas fa-sitemap" style="width:18px; color:var(--green);"></i> Setor: ${escapeHtml(p.setor || "Operacional")}</div>
          <div><i class="fas fa-id-badge" style="width:18px; color:var(--green);"></i> Matrícula/Turno: <strong>${escapeHtml(p.matricula || p.turno || "Padrão")}</strong></div>
          <div>
            <i class="fab fa-whatsapp" style="width:18px; color:var(--green);"></i>
            ${waLink ? `<a href="${waLink}" target="_blank" style="color:var(--green); font-weight:700;">${escapeHtml(p.telefone || "Sem fone")}</a>` : escapeHtml(p.telefone || "Sem fone")}
          </div>
          ${p.email ? `<div><i class="fas fa-envelope" style="width:18px; color:var(--green);"></i> ${escapeHtml(p.email)}</div>` : ""}
          ${p.endereco ? `<div><i class="fas fa-location-dot" style="width:18px; color:var(--green);"></i> <small style="color:var(--ink-soft);">${escapeHtml(p.endereco)}</small></div>` : ""}
        </div>

        <div style="border-top:1px solid var(--line); margin-top:14px; padding-top:10px; display:flex; justify-content:space-between; align-items:center;">
          <small style="color:var(--ink-soft); font-size:12px;">Origem: ${escapeHtml(p.origem || "App Passageiro")}</small>
          <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="viewPassenger('${p.id}')" title="Visualizar cadastro"><i class="fas fa-eye"></i> Visualizar</button>
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="editPassenger('${p.id}')" title="Editar cadastro"><i class="fas fa-pen-to-square"></i> Editar</button>
            ${photoActionHTML(p, "passenger")}
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="togglePassengerVoucher('${p.id}')" title="${p.voucher_habilitado ? 'Revogar Voucher' : 'Liberar Voucher'}"><i class="fas fa-ticket"></i> ${p.voucher_habilitado ? 'Revogar Voucher' : 'Liberar Voucher'}</button>
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="rejectPassenger('${p.id}')" title="Suspender / Desativar acesso ao voucher">
              <i class="fas fa-ban" style="color:var(--amber-ink);"></i> Suspender
            </button>
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="deletePassenger('${p.id}')" title="Excluir cadastro permanentemente">
              <i class="fas fa-trash-can" style="color:var(--red);"></i> Excluir
            </button>
          </div>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

window.viewPassenger = function(id) {
  const p = passageirosCache.find(row => String(row.id) === String(id));
  if (!p) return showNotification("Passageiro não encontrado. Atualize a lista.", "error");
  const details = [
    `Nome: ${p.nome_completo || p.nome || "—"}`, `Telefone: ${p.telefone || "—"}`,
    `CPF: ${p.cpf || "—"}`, `Empresa: ${p.empresa || "—"}`, `Setor: ${p.setor || "—"}`,
    `Matrícula: ${p.matricula || "—"}`, `Turno: ${p.turno || "—"}`, `Categoria: ${p.categoria || "—"}`,
    `Status cadastral: ${p.status || "—"}`, `Status da foto: ${officialPhotoStatus(p)}`
  ].join("\n");
  window.alert(details);
};

window.editPassenger = function(id) {
  const p = passageirosCache.find(row => String(row.id) === String(id));
  if (!p) return showNotification("Passageiro não encontrado. Atualize a lista.", "error");
  const modal = document.getElementById("passenger-modal");
  if (!modal) return;
  modal.dataset.editPassengerId = String(p.id);
  const photoAction = document.getElementById("btn-analyze-passenger-photo");
  if (photoAction) photoAction.disabled = !hasPhotoSubmission(p.id, "passenger");
  document.getElementById("passenger-modal-title").textContent = "Editar Passageiro";
  const intro = modal.querySelector(".eyebrow"); if (intro) intro.textContent = "Edição administrativa";
  const description = modal.querySelector(".modal-card > p"); if (description) description.textContent = "Altere os campos cadastrais autorizados. O e-mail de autenticação é gerenciado em fluxo próprio e permanece bloqueado aqui.";
  const fields = {
    "pass-photo-url": getAvatarUrl(p) || "", "pass-name": p.nome_completo || p.nome || "",
    "pass-social": p.nome_social || "", "pass-phone": p.telefone || "", "pass-email": p.email || "",
    "pass-cpf": p.cpf || "", "pass-company": p.empresa || "", "pass-dept": p.setor || "",
    "pass-registration": p.matricula || "", "pass-category": p.categoria || "", "pass-shift": p.turno || "", "pass-address": p.endereco || ""
  };
  for (const [field, value] of Object.entries(fields)) {
    const el = document.getElementById(field); if (el) { el.value = value; if (["pass-email", "pass-photo-url"].includes(field)) el.readOnly = true; }
  }
  const photoRow = document.querySelector("#passenger-modal .modal-card > div[style*='align-items:center']");
  if (photoRow) photoRow.hidden = true;
  const invite = document.getElementById("pass-send-invite");
  if (invite) { invite.checked = false; invite.disabled = true; invite.closest(".form-group").hidden = true; }
  const button = document.getElementById("btn-submit-passenger"); if (button) button.innerHTML = '<i class="fas fa-floppy-disk"></i> Salvar alterações';
  modal.classList.remove("hidden");
};

// --- FUNÇÕES DE APROVAÇÃO & GESTÃO DE PASSAGEIROS ---
function generateSafeUUID() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Reutiliza somente o resultado de Auth da mesma aba e do mesmo administrador.
const pendingInvites = new Map();
async function createIsolatedAuthInvite(input) {
  const {data,error} = await supabaseClient.auth.getUser();
  if (error || !data?.user?.id || !input.email?.trim()) throw new Error("Confira a sessão e o e-mail do convite.");
  const key = JSON.stringify([data.user.id,input.role,input.email.trim().toLowerCase()]);
  let pending = pendingInvites.get(key);
  if (!pending) {
    pending = startIsolatedRegistration(input);
    pendingInvites.set(key,pending);
    setTimeout(() => { if (pendingInvites.get(key) === pending) pendingInvites.delete(key); }, 900000);
  }
  try {
    const result = await pending;
    return { ...result, async notify() {
      try { return await result.notify(); } finally {
        if (pendingInvites.get(key) === pending) pendingInvites.delete(key);
      }
    }};
  } catch {
    if (pendingInvites.get(key) === pending) pendingInvites.delete(key);
    throw new Error("Auth não confirmou uma nova conta. Confira o usuário antes de reenviar. Nenhum ID alternativo foi usado.");
  }
}

async function startIsolatedRegistration({ email, role, name, phone, extraMeta }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail || !window.supabase || !window.SUPABASE_URL || !window.SUPABASE_KEY) {
    throw new Error("Cliente Auth indisponível.");
  }

  const origin = window.SR_CONFIG?.APPS?.[role === 'driver' ? 'MOTORISTA' : 'PASSAGEIRO']?.URL;
  if (!origin || !supabaseClient || !['driver','passenger'].includes(role)) {
    throw new Error('Destino de convite não autorizado.');
  }
  const resetRedirect = origin + '/auth/callback?flow=recovery';
  const inviteRedirect = origin + '/auth/callback?flow=invite';

  // Cliente isolado sem persistência para NÃO derrubar a sessão atual do administrador
  const inviteClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const tempPassword = crypto.randomUUID() + "!Aa9";

  const { data: signUpData, error: signUpErr } = await inviteClient.auth.signUp({
    email: cleanEmail,
    password: tempPassword,
    options: {
      emailRedirectTo: inviteRedirect,
      data: {
        role,
        name,
        full_name: name,
        nome: name,
        phone,
        telefone: phone,
        ...(extraMeta || {}),
      },
    },
  });

  const account = signUpData?.user;
  if (signUpErr || !account?.id || account.email?.trim().toLowerCase() !== cleanEmail ||
      !Array.isArray(account.identities) || !account.identities.length) throw new Error("Identidade não confirmada.");
  let notification;
  return {
    userId: account.id,
    notify() {
      if (!account.email_confirmed_at && !signUpData.session) return Promise.resolve(true);
      notification ??= Promise.resolve().then(() => inviteClient.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: resetRedirect
      })).then(({error}) => !error).catch(() => false);
      return notification;
    }
  };
}

window.approvePassenger = async function (id) {
  if (!confirm("Deseja homologar o cadastro do passageiro?"))
    return;

  try {
    await requireConfirmedAdmin();
    const passenger = passageirosCache.find(p => String(p.id) === String(id));
    const grantVoucher = !!passenger && activePassengerCompany(passenger) &&
      confirm("Autorizar também o Voucher Corporativo? Cancelar mantém a homologação sem nova autorização.");
    const saved = await saveRegistration("passageiros", id, {
          is_approved: true,
          status: "Aprovado",
          ...(grantVoucher ? { voucher_habilitado: true } : {}),
          updated_at: new Date().toISOString()
    }, {
          status: "active",
          is_approved: true,
          approved: true,
    });

    // Atualiza cache local apenas após confirmação no banco
    const item = passageirosCache.find((p) => String(p.id) === String(id));
    if (item) {
      item.status = "Aprovado";
      item.voucher_habilitado = saved.record.voucher_habilitado === true;
      item.updated_at = new Date().toISOString();
    }

    showNotification("Passageiro homologado com sucesso! Consulte a disponibilidade do Voucher no cadastro.", "success");
    await loadPassageiros();
  } catch (err) {
    showNotification("Erro ao homologar passageiro: " + err.message, "error");
  }
};

window.rejectPassenger = async function (id) {
  const reason = prompt(
    "Informe o motivo da recusa (opcional):",
    "Dados da empresa/matrícula inconsistentes",
  );
  if (reason === null) return;

  try {
    await requireConfirmedAdmin();
    await saveRegistration("passageiros", id, {
          is_approved: false,
          status: "Reprovado",
          voucher_habilitado: false,
          motivo_rejeicao: reason,
          updated_at: new Date().toISOString(),
    }, {
          status: "blocked",
          is_approved: false,
          approved: false,
          motivo_rejeicao: reason
    });

    // Atualiza cache local apenas após confirmação no banco
    const item = passageirosCache.find((p) => String(p.id) === String(id));
    if (item) {
      item.status = "Reprovado";
      item.voucher_habilitado = false;
      item.motivo_rejeicao = reason;
      item.updated_at = new Date().toISOString();
    }

    showNotification("Solicitação de passageiro reprovada.", "warning");
    await loadPassageiros();
  } catch (err) {
    showNotification("Erro ao reprovar passageiro: " + err.message, "error");
  }
};

window.deletePassenger = async function (id) {
  if (!confirm("Deseja realmente excluir este cadastro de passageiro permanentemente?")) return;

  try {
    await requireConfirmedAdmin();
    const { data: removed, error } = await supabaseClient.from("passageiros").delete().eq("id", id).select("id").single();
    if (error || removed?.id !== id) throw new Error("Exclusão não confirmada.");

    passageirosCache = passageirosCache.filter(
      (p) => String(p.id) !== String(id),
    );

    showNotification("Passageiro excluído com sucesso.", "info");
    await loadPassageiros();
  } catch (err) {
    showNotification("Erro ao excluir passageiro: " + err.message, "error");
  }
};

window.togglePassengerVoucher = async function(id) {
  const p = passageirosCache.find(row => String(row.id) === String(id));
  if (!p) return showNotification("Passageiro não encontrado.", "error");
  const enabled = p.voucher_habilitado !== true;
  if (enabled && !activePassengerCompany(p)) return showNotification("A empresa do passageiro não está ativa para Voucher.", "warning");
  if (!confirm(`${enabled ? "Liberar" : "Revogar"} o Voucher Corporativo deste passageiro?`)) return;
  try {
    await requireConfirmedAdmin();
    const saved = await saveRegistration("passageiros", id, { voucher_habilitado: enabled, updated_at: new Date().toISOString() });
    if (saved.record?.voucher_habilitado !== enabled) throw new Error("Persistência do Voucher não confirmada.");
    await loadPassageiros();
    showNotification(enabled ? "Voucher liberado." : "Voucher revogado.", "success");
  } catch (err) {
    showNotification("Erro ao alterar Voucher: " + err.message, "error");
  }
};

// --- MODAL: SIMULAÇÃO / CADASTRO DE PASSAGEIRO ---
function setupPassengerModal() {
  const modal = document.getElementById("passenger-modal");
  const btnOpen = document.getElementById("btn-open-passenger-modal");
  const btnOpenBase = document.getElementById("btn-open-passenger-modal-base");
  const btnQuickSim = document.getElementById("quick-btn-simulate-passenger");
  const btnClose = document.getElementById("close-passenger-modal");
  const form = document.getElementById("passenger-sim-form");
  const feedback = document.getElementById("passenger-sim-feedback");
  const photoUrlInput = document.getElementById("pass-photo-url");
  const photoPreview = document.getElementById("pass-modal-avatar-preview");

  if (photoUrlInput && photoPreview) {
    photoUrlInput.addEventListener("input", (e) => {
      const url = e.target.value.trim();
      if (url) {
        photoPreview.innerHTML = `<img data-admin-photo="${escapeHtml(url)}" style="width:100%; height:100%; object-fit:cover; border-radius:50%;" onerror="this.parentElement.innerHTML='<i class=\\'fas fa-user\\'></i>'">`;
      } else {
        photoPreview.innerHTML = `<i class="fas fa-user"></i>`;
      }
    });
  }

  const openModal = () => {
    delete modal.dataset.editPassengerId;
    const photoAction = document.getElementById("btn-analyze-passenger-photo"); if (photoAction) photoAction.disabled = true;
    form?.reset();
    document.getElementById("passenger-modal-title").textContent = "Novo Cadastro de Passageiro";
    const intro = modal?.querySelector(".eyebrow"); if (intro) intro.textContent = "Entrada via App Passageiro";
    const description = modal?.querySelector(".modal-card > p"); if (description) description.textContent = "Simule a solicitação feita pelo colaborador através do aplicativo para testar a fila de aprovação e homologação de voucher corporativo.";
    const emailInput = document.getElementById("pass-email"); if (emailInput) emailInput.readOnly = false;
    const photoInput = document.getElementById("pass-photo-url"); if (photoInput) photoInput.readOnly = false;
    const photoRow = document.querySelector("#passenger-modal .modal-card > div[style*='align-items:center']"); if (photoRow) photoRow.hidden = false;
    const invite = document.getElementById("pass-send-invite"); if (invite) { invite.disabled = false; invite.closest(".form-group").hidden = false; }
    const button = document.getElementById("btn-submit-passenger"); if (button) button.innerHTML = '<i class="fas fa-paper-plane"></i> Enviar Solicitação do Passageiro';
    if (modal) modal.classList.remove("hidden");
    if (feedback) {
      feedback.textContent = "";
      feedback.className = "feedback-msg";
    }
    if (photoPreview) photoPreview.innerHTML = `<i class="fas fa-user"></i>`;
  };

  const closeModal = () => {
    if (modal) modal.classList.add("hidden");
  };

  if (btnOpen) btnOpen.addEventListener("click", openModal);
  if (btnOpenBase) btnOpenBase.addEventListener("click", openModal);
  if (btnQuickSim) btnQuickSim.addEventListener("click", openModal);
  if (btnClose) btnClose.addEventListener("click", closeModal);

  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });
  }

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();

      const photoUrl = document.getElementById("pass-photo-url")?.value.trim();
      const photoStatus = "Pendente";
      const name = document.getElementById("pass-name")?.value.trim();
      const social = document.getElementById("pass-social")?.value.trim();
      const phone = document.getElementById("pass-phone")?.value.trim();
      const email = document.getElementById("pass-email")?.value.trim();
      const cpf = document.getElementById("pass-cpf")?.value.trim();
      const company = document.getElementById("pass-company")?.value.trim();
      const dept = document.getElementById("pass-dept")?.value.trim();
      const registration = document.getElementById("pass-registration")?.value.trim();
      const category = document.getElementById("pass-category")?.value.trim();
      const shift = document.getElementById("pass-shift")?.value.trim();
      const address = document.getElementById("pass-address")?.value.trim();
      const sendInvite = Boolean(document.getElementById("pass-send-invite")?.checked);

      if (!name || !phone || !company) {
        if (feedback) {
          feedback.textContent = "Preencha o Nome Completo, Telefone e Empresa.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (feedback) {
        feedback.textContent = "Enviando cadastro...";
        feedback.className = "feedback-msg info";
      }

      try {
        await requireConfirmedAdmin();
        const editId = modal?.dataset.editPassengerId;
        if (editId) {
          const current = passageirosCache.find(row => String(row.id) === String(editId));
          if (!current || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(editId))
            throw new Error("ID do passageiro incompatível ou cadastro desatualizado.");
          const candidates = {
            nome: social || name, nome_social: social || name.split(" ")[0], nome_completo: name,
            telefone: phone, cpf: cpf || null, empresa: company, setor: dept || null,
            matricula: registration || null, categoria: category || null, turno: shift || null, endereco: address || null
          };
          const changes = Object.fromEntries(Object.entries(candidates).filter(([key, value]) => current[key] !== value));
          if (!Object.keys(changes).length) { showNotification("Nenhuma alteração para salvar.", "info"); closeModal(); return; }
          const { data: profile, error: profileError } = await supabaseClient.from("profiles").select("id,role").eq("id", editId).maybeSingle();
          if (profileError) throw new Error("Falha ao verificar o vínculo do perfil.");
          const profilePatch = profile?.role === "passenger" ? {} : null;
          if (profilePatch) {
            if ("nome" in changes) profilePatch.nome = changes.nome;
            if ("nome_completo" in changes) profilePatch.name = changes.nome_completo;
            if ("telefone" in changes) profilePatch.phone = profilePatch.telefone = changes.telefone;
          }
          await saveRegistration("passageiros", editId, changes, profilePatch && Object.keys(profilePatch).length ? profilePatch : null);
          await loadPassageiros();
          showNotification("Cadastro do passageiro atualizado.", "success");
          closeModal();
          return;
        }
        let authUserId = null;
        let inviteResult = { userId: null, inviteSent: false, reason: null };
        if (sendInvite) {
          inviteResult = await createIsolatedAuthInvite({
            email,
            role: "passenger",
            name,
            phone,
            extraMeta: { company, empresa: company },
          });
          authUserId = inviteResult.userId;
        }

        const newPassenger = {
          id: sendInvite ? authUserId : generateSafeUUID(),
          foto_url: photoUrl || null,
          avatar_url: photoUrl || null,
          foto_status: photoStatus,

          voucher_habilitado: false,
          is_approved: false,
          nome: social || name,
          nome_social: social || name.split(" ")[0],
          nome_completo: name,
          cpf: cpf || null,
          telefone: phone,
          email: email || null,
          empresa: company,
          setor: dept || null,
          matricula: registration || null,
          categoria: category || null,
          turno: shift || null,
          endereco: address || null,
          origem: "Painel Admin",
          status: "Pendente",
          created_at: new Date().toISOString(),
        };

        if (!supabaseClient) throw new Error("Conexão indisponível.");
        {
          const { id, ...changes } = newPassenger;
          await saveRegistration("passageiros", id, changes, authUserId ? {
                name: newPassenger.nome_completo,
                nome: newPassenger.nome,
                email: email.toLowerCase(),
                phone,
                telefone: phone,
                status: "pending",
                is_approved: false,
                approved: false,
                foto_status: photoStatus,
          } : null, { create: true });
        }

        // Salva no cache local apenas após persistência real no banco
        passageirosCache.unshift(newPassenger);

        const requested = sendInvite && await inviteResult.notify();
        if (feedback) {
          feedback.textContent = !sendInvite ? "Cadastro salvo para aprovação."
            : requested ? "Cadastro salvo. Auth aceitou a solicitação de e-mail. Confira o recebimento."
            : "Cadastro salvo. Envio não confirmado. Use a recuperação de senha no Passageiro.";
          feedback.className = sendInvite && !requested ? "feedback-msg error" : "feedback-msg success";
        }
        if (sendInvite && !requested) showNotification("Cadastro salvo. Use a recuperação de senha no Passageiro.", "warning");

        form.reset();
        await loadPassageiros();

        setTimeout(() => {
          closeModal();
          switchView("passenger-approvals");
        }, 1200);
      } catch (err) {
        if (feedback) {
          feedback.textContent = "Erro ao enviar cadastro: " + err.message;
          feedback.className = "feedback-msg error";
        }
      }
    });
  }
}

// --- REGRAS DE DISPATCH E ELEGIBILIDADE POR CATEGORIA ---
function driverEditPatch(before, after, payload) {
  if (!before || !before["driver-modal-id"] || before["driver-modal-id"] !== after["driver-modal-id"]) {
    throw new Error("Reabra o cadastro para editar.");
  }
  const groups = {
    name: ["nome", "nome_social"], "full-name": ["nome_completo"], phone: ["telefone"],
    cpf: ["cpf"],
    "category-select": ["categoria_tipo", "recebe_voucher", "recebe_particular"],
    "car-brand": ["marca_veiculo"], "car-model": ["modelo_veiculo"], "car-plate": ["placa_veiculo"],
    "car-color": ["cor_veiculo"], "status-select": ["status", "vehicle_status"]
  };
  const changes = {};
  const profile = {};
  for (const [field, keys] of Object.entries(groups)) {
    if (before["driver-" + field] === after["driver-" + field]) continue;
    for (const key of keys) changes[key] = payload[key];
  }
  if ("nome" in changes) profile.nome = payload.nome;
  if ("nome_completo" in changes) profile.name = payload.nome_completo;
  if ("telefone" in changes) profile.phone = profile.telefone = payload.telefone;
  if ("foto_url" in changes || "avatar_url" in changes) {
    changes.foto_status = "Pendente";
    Object.assign(profile, { foto_url: payload.foto_url, avatar_url: payload.avatar_url, foto_status: "Pendente", photo_status: "pending" });
  }
  if ("status" in changes) {
    profile.approved = profile.is_approved = payload.status === "Aprovado";
    profile.status = profile.approved ? "active" : payload.status === "Reprovado" ? "blocked" : "pending";
  }
  if (Object.keys(changes).length) changes.updated_at = payload.updated_at;
  return { changes, profile };
}

function resolveDriverOperationalType(d) {
  if (d?.recebe_voucher !== true) return null;
  if (d.categoria_tipo === "empresa" && d.recebe_particular === false) return "empresa";
  if (d.categoria_tipo === "particular" && d.recebe_particular === true) return "particular";
  return null;
}

function isVoucherPayment(value) {
  return ["voucher", "voucher corporativo"].includes(String(value ?? "").trim().toLowerCase());
}

function isDriverEligibleForRide(driver, ride) {
  const type = resolveDriverOperationalType(driver);
  const method = String(typeof ride === "string" ? ride : ride?.payment_method ?? "").trim().toLowerCase();
  return !!type && (isVoucherPayment(method) || (type === "particular" &&
    ["pix", "pix direto", "dinheiro", "cartão", "cartão de crédito", "cartao de credito", "cartão de débito", "cartao de debito"].includes(method)));
}

function validPosition(lat, lng) {
  return [lat, lng].every(v => v != null && String(v).trim() && Number.isFinite(Number(v))) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(Number(lat) === 0 && Number(lng) === 0);
}

function hasScheduleConflict(d, ride, agenda = dispatchRidesCache) {
  const now = Date.now();
  const start = ride.scheduled_for ? Date.parse(ride.scheduled_for) : now;
  if (!Number.isFinite(start)) return true;
  const immediate = start <= now + 30 * 60000;
  const end = (time, km) => time + ((km > 0 ? Math.ceil(km * 3) : 30) + 15) * 60000;
  return agenda.some(r => {
    if ((ride.id && r.id === ride.id) || r.driver_id !== d.id ||
      (!["ACCEPTED","ARRIVED","IN_PROGRESS","ASSIGNED"].includes(r.status) && r.dispatch_status !== "ASSIGNED_PENDING_CONFIRMATION")) return false;
    if (!r.scheduled_for) return immediate;
    const other = Date.parse(r.scheduled_for);
    return !Number.isFinite(other) || (start < end(other, r.distance_km) && other < end(start, ride.distance_km));
  });
}

function getEligibleDriversForRide(ride) {
  const now = Date.now();
  const start = ride.scheduled_for ? Date.parse(ride.scheduled_for) : now;
  if (!Number.isFinite(start)) return [];
  const immediate = start <= now + 30 * 60000;
  return motoristasCache.filter(d => {
    if (!d.id || !["APROVADO", "ATIVO", "APPROVED", "ACTIVE"].includes(String(d.status).trim().toUpperCase()) || !isDriverEligibleForRide(d, ride)) return false;
    const age = now - Date.parse(d.last_location_at);
    if (immediate && (d.is_online !== true || d.work_status !== "ONLINE" || d.status_operacional !== "DISPONIVEL" ||
        !validPosition(d.latitude, d.longitude) || !(age >= 0 && age <= 600000))) return false;
    return !hasScheduleConflict(d, ride);
  });
}

async function verifyDriverSchedule(driverId, ride) {
  const { data, error, count } = await supabaseClient.from("rides")
    .select("id,driver_id,status,dispatch_status,scheduled_for,distance_km", { count: "exact" })
    .eq("driver_id", driverId)
    .or("status.in.(ACCEPTED,ARRIVED,IN_PROGRESS),dispatch_status.eq.ASSIGNED_PENDING_CONFIRMATION");
  if (error || !data || count !== data.length) throw new Error("Agenda não confirmada.");
  if (hasScheduleConflict({ id: driverId }, ride, data)) throw new Error("Conflito na agenda do motorista.");
}

async function requireConfirmedAdmin() {
  const { data, error } = await supabaseClient.rpc("is_admin");
  if (error || data !== true) throw new Error("Acesso administrativo não confirmado.");
}

// --- ABA: APROVAÇÕES DE MOTORISTAS ---
function renderApprovals() {
  const container = document.getElementById("approvals-container");
  if (!container) return;

  let list = [];
  if (currentDriverTab === "pending") {
    list = motoristasCache.filter(
      (m) => m.status === "Pendente" || m.vehicle_status === "Pendente",
    );
  } else if (currentDriverTab === "approved") {
    list = motoristasCache.filter((m) => m.status === "Aprovado");
  } else if (currentDriverTab === "rejected") {
    list = motoristasCache.filter((m) => m.status === "Reprovado");
  } else {
    // "all"
    list = [...motoristasCache];
  }

  if (list.length === 0) {
    container.innerHTML =
      '<p class="loading-state">Nenhum registro encontrado nesta aba de motoristas.</p>';
    return;
  }

    let html =
    '<table class="approval-table" style="width:100%; text-align:left; border-collapse:collapse;">';
  html +=
    '<thead><tr style="border-bottom:1px solid rgba(255,255,255,0.15); font-size:12px; color:var(--ink-soft);">';
  html += '<th style="padding:10px; width:50px;">Foto</th>';
  html += '<th style="padding:10px;">Como deseja ser chamado / Nome</th>';
  html += '<th style="padding:10px;">Contato</th>';
  html += '<th style="padding:10px;">Veículo & Placa</th>';
  html += '<th style="padding:10px;">Tipo Entrada</th>';
  html += '<th style="padding:10px;">Categoria & Regra de Corridas</th>';
  html += '<th style="padding:10px;">Status</th>';
  html += '<th style="padding:10px; text-align:right;">Ações</th>';
  html += "</tr></thead><tbody>";

  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const isVehicleChange =
      m.vehicle_status === "Pendente" && m.status === "Aprovado";
    const isPending =
      m.status === "Pendente" || m.vehicle_status === "Pendente";
    const isApproved = m.status === "Aprovado";
    const isEmpresa = resolveDriverOperationalType(m) === "empresa";
    const photoStatus = officialPhotoStatus(m);

    html +=
      '<tr style="border-bottom:1px solid var(--line); font-size:13px;">';
    html +=
      '  <td style="padding:10px; text-align:center;">' +
      renderAvatarHTML(m, "driver") +
      '  </td>';
    html +=
      '  <td style="padding:10px;"><div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;"><strong>' +
      escapeHtml(m.nome_social || m.nome) +
      '</strong>' +
      '<span class="photo-status-badge ' + (photoStatus === 'Aprovada' ? 'approved' : photoStatus === 'Rejeitada' ? 'rejected' : 'pending') + '"><i class="fas fa-camera"></i> ' +
      photoStatusText(photoStatus, 'Foto em Análise') +
      '</span>' +
      (m.solicitacao_pendente ? '<span class="alteration-badge-pending" title="Solicitação de alteração cadastral em análise"><i class="fas fa-file-pen"></i> Alteração em Análise</span>' : '') +
      '</div><small style="color:var(--ink-soft);">' +
      escapeHtml(m.nome_completo || m.nome || "") +
      '</small><br><small style="color:var(--ink-soft)">CPF: ' +
      escapeHtml(m.cpf || "—") +
      "</small></td>";
    html +=
      '  <td style="padding:10px;">' +
      escapeHtml(m.telefone || m.phone || "—") +
      '<br><small style="color:var(--ink-soft);">' +
      escapeHtml(m.email || "") +
      "</small></td>";
    html +=
      '  <td style="padding:10px;"><strong>' +
      escapeHtml(m.marca_veiculo || "") +
      " " +
      escapeHtml(m.modelo_veiculo || "") +
      '</strong><br><span style="background:var(--paper); padding: 2px 6px; border-radius: 4px; font-weight: bold; border:1px solid var(--line);">' +
      escapeHtml(m.placa_veiculo || "—") +
      '</span> <small style="color:var(--ink-soft);">' +
      escapeHtml(m.cor_veiculo || "") +
      "</small></td>";
    html +=
      '  <td style="padding:10px;">' +
      (isVehicleChange
        ? '<span style="color:var(--amber-ink); font-weight:bold;">Troca de Carro</span>'
        : '<span style="color:var(--green); font-weight: bold;">Novo Cadastro</span>') +
      "</td>";
    html +=
      '  <td style="padding:10px; min-width:210px;">' +
      '    <select onchange="changeDriverCategory(\'' + m.id + '\', this.value)" style="width:100%; background:var(--paper); border:1px solid var(--line); border-radius:6px; font-size:12px; padding:5px 6px; font-weight:bold; color:var(--ink); cursor:pointer;">' +
      '      <option value="" disabled ' + (!resolveDriverOperationalType(m) ? 'selected' : '') + '>Selecione</option>' +
      '      <option value="particular" ' + (resolveDriverOperationalType(m) === "particular" ? 'selected' : '') + '>👤 Particular (Voucher + Particular)</option>' +
      '      <option value="empresa" ' + (isEmpresa ? 'selected' : '') + '>🏢 Empresa (Apenas Voucher)</option>' +
      '    </select>' +
      '    <div class="driver-rule-badge ' + (isEmpresa ? 'empresa' : 'particular') + '">' +
      (!resolveDriverOperationalType(m) ? "Permissões inválidas" : isEmpresa
        ? '<i class="fas fa-building"></i> <strong>Apenas Voucher</strong> (Faturamento Corporativo)'
        : '<i class="fas fa-user-check"></i> <strong>Recebe os Dois</strong> (Voucher e Particulares)') +
      '    </div>' +
      '  </td>';
    html +=
      '  <td style="padding:10px;"><span class="status-badge ' +
      (isPending ? "pending" : isApproved ? "approved" : "rejected") +
      '">' +
      (isVehicleChange ? "Carro em Análise" : escapeHtml(m.status || "Pendente")) +
      "</span></td>";
    html += '  <td style="padding:10px; text-align:right; white-space:nowrap;">';

    html += photoActionHTML(m, "driver");
    html += '    <button class="btn btn-secondary" data-driver-docs="' + m.id + '" style="padding:5px 8px; font-size:12px; min-height:30px; margin-right:4px;" onclick="openDriverDocuments(\'' + m.id + '\')"><i class="fas fa-file-lines"></i> Documentos</button>';
    html += '    <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:30px; margin-right:4px;" onclick="viewDriver(\'' + m.id + '\')" title="Visualizar cadastro"><i class="fas fa-eye"></i> Visualizar</button>';
    html +=
      '    <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:30px; margin-right:4px;" onclick="openEditDriverModal(\'' +
      m.id +
      '\')" title="Editar dados do motorista"><i class="fas fa-pen-to-square"></i></button>';

    if (isPending) {
      html +=
        '    <button class="btn btn-primary" style="padding:5px 11px; font-size:12px; margin-right:4px; width:auto; min-height:30px;" onclick="approveDriver(\'' +
        m.id +
        '\')"><i class="fas fa-check"></i> Aprovar</button>';
      html +=
        '    <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:30px; margin-right:4px;" onclick="rejectDriver(\'' +
        m.id +
        '\')" title="Reprovar / Desativar"><i class="fas fa-ban" style="color:var(--amber-ink);"></i> Desativar</button>';
      html +=
        '    <button class="btn btn-secondary" style="padding:5px 8px; font-size:12px; min-height:30px;" onclick="deleteDriver(\'' +
        m.id +
        '\')" title="Excluir cadastro permanentemente"><i class="fas fa-trash-can" style="color:var(--red);"></i> Excluir</button>';
    } else if (isApproved) {
      html +=
        '    <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px; margin-right:4px;" onclick="rejectDriver(\'' +
        m.id +
        '\')" title="Suspender / Desativar motorista"><i class="fas fa-ban" style="color:var(--amber-ink);"></i> Desativar</button>';
      html +=
        '    <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px;" onclick="deleteDriver(\'' +
        m.id +
        '\')" title="Excluir motorista permanentemente"><i class="fas fa-trash-can" style="color:var(--red);"></i> Excluir</button>';
    } else {
      // Reprovado / Desativado
      html +=
        '    <button class="btn btn-primary" style="padding:4px 8px; font-size:12px; width:auto; min-height:28px; margin-right:4px;" onclick="approveDriver(\'' +
        m.id +
        '\')" title="Reativar e aprovar motorista"><i class="fas fa-rotate-left"></i> Reativar</button>';
      html +=
        '    <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px;" onclick="deleteDriver(\'' +
        m.id +
        '\')" title="Excluir motorista permanentemente"><i class="fas fa-trash-can" style="color:var(--red);"></i> Excluir</button>';
    }

    html += "  </td>";
    html += "</tr>";
  }

  html += "</tbody></table>";
  container.innerHTML = html;
}

// --- ABA: MOTORISTAS ATIVOS ---
function renderDrivers() {
  const container = document.getElementById("drivers-container");
  if (!container) return;

  const ativos = motoristasCache.filter((m) => m.status === "Aprovado");
  if (ativos.length === 0) {
    container.innerHTML =
      '<p class="loading-state">Nenhum motorista homologado no momento.</p>';
    return;
  }

  let html = "";
  for (let i = 0; i < ativos.length; i++) {
    const m = ativos[i];
    const isEmpresa = resolveDriverOperationalType(m) === "empresa";
    const photoStatus = officialPhotoStatus(m);

    html += `
      <div class="driver-card" style="background:var(--white); border:1px solid var(--line); border-radius:var(--radius); padding:18px;">
        <div style="display:flex; align-items:center; gap:12px; margin-bottom:12px;">
          ${renderAvatarHTML(m, "driver")}
          <div style="flex:1; min-width:0;">
            <strong style="font-size:14px; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(m.nome_social || m.nome)}</strong>
            <small style="font-size:12px; color:var(--ink-soft);">${escapeHtml(m.nome_completo || "")}</small>
          </div>
          <span class="${isEmpresa ? 'tag-category-empresa' : 'tag-category-particular'}">
            <i class="fas ${isEmpresa ? 'fa-building' : 'fa-user'}"></i> ${resolveDriverOperationalType(m) ? (isEmpresa ? 'Frota Empresa' : 'Particular') : 'Modalidade pendente'}
          </span>
        </div>

        <div style="margin-bottom:8px; display:flex; align-items:center; gap:4px; flex-wrap:wrap;">
          <span class="photo-status-badge ${photoStatus === 'Aprovada' ? 'approved' : photoStatus === 'Rejeitada' ? 'rejected' : 'pending'}">
            <i class="fas fa-camera"></i> ${photoStatusText(photoStatus)}
          </span>
          ${m.solicitacao_pendente ? `<span class="alteration-badge-pending" title="Solicitação de alteração cadastral em análise"><i class="fas fa-file-pen"></i> Alteração em Análise</span>` : ''}
        </div>

        <div class="driver-detail" style="font-size:12px; line-height:1.7;">
          <div><i class="fas fa-car" style="width:18px; color:var(--green);"></i> ${escapeHtml(m.marca_veiculo || "")} ${escapeHtml(m.modelo_veiculo || "Veículo não inf.")}</div>
          <div><i class="fas fa-id-card" style="width:18px; color:var(--green);"></i> Placa: <strong>${escapeHtml(m.placa_veiculo || "—")}</strong> (${escapeHtml(m.cor_veiculo || "Cor —")})</div>
          <div><i class="fas fa-phone" style="width:18px; color:var(--green);"></i> ${escapeHtml(m.telefone || m.phone || "Sem telefone")}</div>
          <div><i class="fas fa-location-dot" style="width:18px; color:var(--green);"></i> Manaus - AM</div>
        </div>

        <!-- Seletor de Categoria do Motorista e Regra de Despacho -->
        <div style="margin-top:10px; padding:10px; background:var(--paper); border-radius:8px; border:1px solid var(--line);">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:6px;">
            <span style="font-size:12px; font-weight:bold; color:var(--ink-soft);"><i class="fas fa-tags" style="color:var(--amber);"></i> Categoria:</span>
            <select onchange="changeDriverCategory('${m.id}', this.value)" style="background:var(--white); border:1px solid var(--line); border-radius:6px; font-size:12px; padding:4px 6px; font-weight:bold; color:var(--ink); cursor:pointer;">
              <option value="" disabled ${!resolveDriverOperationalType(m) ? "selected" : ""}>Selecione</option>
              <option value="particular" ${resolveDriverOperationalType(m) === "particular" ? 'selected' : ''}>👤 Motorista Particular</option>
              <option value="empresa" ${isEmpresa ? 'selected' : ''}>🏢 Frota Empresa / Convênio</option>
            </select>
          </div>
          <div class="driver-rule-badge ${isEmpresa ? 'empresa' : 'particular'}">
            ${!resolveDriverOperationalType(m) ? "Permissões inválidas" : isEmpresa
              ? '<i class="fas fa-building"></i> <strong>Apenas Voucher:</strong> Atende exclusivamente faturamento corporativo.'
              : '<i class="fas fa-user-check"></i> <strong>Recebe os Dois:</strong> Atende Voucher corporativo e corridas particulares.'}
          </div>
        </div>

        <div style="border-top:1px solid var(--line); margin-top:14px; padding-top:10px; display:flex; justify-content:space-between; align-items:center;">
          <small style="color:var(--ink-soft); font-size:12px;">Status: <strong style="color:var(--green);">Ativo</strong></small>
          <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
            ${photoActionHTML(m, "driver")}
            <button class="btn btn-secondary" data-driver-docs="${m.id}" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="openDriverDocuments('${m.id}')"><i class="fas fa-file-lines"></i> Documentos</button>
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="viewDriver('${m.id}')" title="Visualizar cadastro"><i class="fas fa-eye"></i> Visualizar</button>
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="openEditDriverModal('${m.id}')" title="Editar motorista">
              <i class="fas fa-pen-to-square"></i> Editar
            </button>
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="rejectDriver('${m.id}')" title="Suspender / Desativar motorista">
              <i class="fas fa-ban" style="color:var(--amber-ink);"></i> Desativar
            </button>
            <button class="btn btn-secondary" style="padding:3px 8px; font-size:12px; min-height:26px;" onclick="deleteDriver('${m.id}')" title="Excluir motorista permanentemente">
              <i class="fas fa-trash-can" style="color:var(--red);"></i> Excluir
            </button>
          </div>
        </div>
      </div>
    `;
  }

  container.innerHTML = html;
}

// --- FUNÇÕES DE APROVAÇÃO E GESTÃO DE MOTORISTAS ---
const pendingDriverCategoryUpdates = new Set();

window.changeDriverCategory = async function (driverId, newCategory) {
  const id = String(driverId ?? "");
  const category = String(newCategory ?? "").trim().toLowerCase();

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
    !["empresa", "particular"].includes(category)
  ) {
    showNotification("Motorista ou modalidade invalida.", "error");
    return;
  }

  if (pendingDriverCategoryUpdates.has(id)) return;

  pendingDriverCategoryUpdates.add(id);

  try {
    if (!supabaseClient) {
      throw new Error("Supabase indisponivel.");
    }

    const { data: authData, error: authError } =
      await supabaseClient.auth.getUser();

    if (authError || !authData?.user?.id) {
      throw new Error("Sessao administrativa invalida.");
    }

    const { data: authorized, error: adminError } =
      await supabaseClient.rpc("is_admin");

    if (adminError || authorized !== true) {
      throw new Error("Operacao administrativa nao autorizada.");
    }

    const permissions = {
      categoria_tipo: category,
      recebe_voucher: true,
      recebe_particular: category === "particular"
    };

    const { data: confirmed, error } = await supabaseClient
      .from("motoristas")
      .update(permissions)
      .eq("id", id)
      .select("id,categoria_tipo,recebe_voucher,recebe_particular")
      .single();

    if (error) throw error;

    if (
      !confirmed ||
      confirmed.id !== id ||
      confirmed.categoria_tipo !== permissions.categoria_tipo ||
      confirmed.recebe_voucher !== permissions.recebe_voucher ||
      confirmed.recebe_particular !== permissions.recebe_particular
    ) {
      throw new Error("Persistencia das permissoes nao confirmada.");
    }

    const { data: currentAuth, error: currentAuthError } =
      await supabaseClient.auth.getUser();

    if (
      currentAuthError ||
      currentAuth?.user?.id !== authData.user.id
    ) {
      motoristasCache = [];
      renderOverviewApprovals();
      renderApprovals();
      renderDrivers();
      return;
    }

    const item = motoristasCache.find(
      (m) => String(m.id) === id
    );

    if (item) {
      item.categoria_tipo = confirmed.categoria_tipo;
      item.recebe_voucher = confirmed.recebe_voucher;
      item.recebe_particular = confirmed.recebe_particular;
    }

    renderOverviewApprovals();
    renderApprovals();
    renderDrivers();

    showNotification(
      category === "empresa"
        ? "Modalidade Empresa confirmada: apenas Voucher."
        : "Modalidade Particular confirmada. PIX e Voucher conforme elegibilidade.",
      "success"
    );

  } catch (err) {
    console.error("Erro ao alterar modalidade:", err);

    showNotification(
      "Nao foi possivel confirmar a modalidade: " +
      (err.message || "Erro desconhecido"),
      "error"
    );

  } finally {
    pendingDriverCategoryUpdates.delete(id);
  }
};

window.approveDriver = async function (driverId) {
  if (!confirm("Deseja aprovar / reativar este motorista para a operação?")) return;
  try {
    await requireConfirmedAdmin();
    const { data: driver, error } = await supabaseClient.from("motoristas")
      .select("categoria_tipo,recebe_voucher,recebe_particular").eq("id", driverId).single();
    if (error || !resolveDriverOperationalType(driver)) throw new Error("Defina a modalidade antes da aprovação.");
    const docs = await supabaseClient.from("driver_documents").select("type,status").eq("driver_id", driverId);
    if (docs.error) throw new Error("Não foi possível conferir os documentos.");
    const missing = ["CNH", "CRLV"].filter((t) => !docs.data.some((d) => d.type === t && d.status === "APPROVED"));
    if (missing.length && !confirm(`Sem documento aprovado no sistema: ${missing.join(" e ")}. Aprovar assim mesmo?`)) return;
    await saveRegistration("motoristas", driverId, {
          status: "Aprovado",
          vehicle_status: "Aprovado",
          updated_at: new Date().toISOString()
    }, {
          status: "active",
          is_approved: true,
          approved: true,
    });

    const item = motoristasCache.find((m) => String(m.id) === String(driverId));
    if (item) {
      item.status = "Aprovado";
      item.vehicle_status = "Aprovado";
      item.updated_at = new Date().toISOString();
    }

    showNotification("Motorista aprovado. A foto e os documentos têm decisão própria.", "success");
    updateMetrics();
    renderOverviewApprovals();
    renderApprovals();
    renderDrivers();
  } catch (err) {
    showNotification("Erro ao aprovar motorista: " + err.message, "error");
  }
};

window.rejectDriver = async function (driverId) {
  if (!confirm("Deseja desativar / reprovar este motorista?")) return;
  try {
    await requireConfirmedAdmin();
    await saveRegistration("motoristas", driverId, {status: "Reprovado", vehicle_status: "Reprovado", updated_at: new Date().toISOString()}, {status: "blocked", is_approved: false, approved: false});

    const item = motoristasCache.find((m) => String(m.id) === String(driverId));
    if (item) {
      item.status = "Reprovado";
      item.vehicle_status = "Reprovado";
      item.updated_at = new Date().toISOString();
    }

    showNotification("Motorista desativado/reprovado com sucesso.", "warning");
    updateMetrics();
    renderOverviewApprovals();
    renderApprovals();
    renderDrivers();
  } catch (err) {
    showNotification("Erro ao desativar motorista: " + err.message, "error");
  }
};

window.deleteDriver = async function (driverId) {
  if (!confirm("Deseja realmente excluir este motorista permanentemente do sistema?")) return;
  try {
    await requireConfirmedAdmin();
    const { data: removed, error } = await supabaseClient.from("motoristas").delete().eq("id", driverId).select("id").single();
    if (error || removed?.id !== driverId) throw new Error("Exclusão não confirmada.");

    motoristasCache = motoristasCache.filter(
      (m) => String(m.id) !== String(driverId),
    );

    showNotification("Motorista excluído com sucesso.", "info");
    updateMetrics();
    renderOverviewApprovals();
    renderApprovals();
    renderDrivers();
  } catch (err) {
    showNotification("Erro ao excluir motorista: " + err.message, "error");
  }
};

// --- MODAL DE CADASTRO / EDIÇÃO DE MOTORISTA ---
function setupDriverModal() {
  const modal = document.getElementById("driver-modal");
  const openBtn = document.getElementById("btn-open-driver-modal");
  const openBtnApprovals = document.getElementById("btn-open-driver-modal-approvals");
  const closeBtn = document.getElementById("close-driver-modal");
  const cancelBtn = document.getElementById("btn-cancel-driver-modal");
  const form = document.getElementById("driver-form");
  const feedback = document.getElementById("driver-feedback");
  const modalTitle = document.getElementById("driver-modal-title");
  const photoUrlInput = document.getElementById("driver-photo-url");
  const photoPreview = document.getElementById("driver-modal-avatar-preview");

  if (photoUrlInput && photoPreview) {
    photoUrlInput.addEventListener("input", (e) => {
      const url = e.target.value.trim();
      if (url) {
        photoPreview.innerHTML = `<img data-admin-photo="${escapeHtml(url)}" style="width:100%; height:100%; object-fit:cover; border-radius:50%;" onerror="this.parentElement.innerHTML='<i class=\\'fas fa-id-card\\'></i>'">`;
      } else {
        photoPreview.innerHTML = `<i class="fas fa-id-card"></i>`;
      }
    });
  }

  const readFields = () => Object.fromEntries(Array.from(form.querySelectorAll("input, select"),
    field => [field.id, field.value.trim()]));
  let initialFields;
  const openModal = (driverData = null) => {
    if (!modal) return;
    if (feedback) {
      feedback.textContent = "";
      feedback.className = "feedback-msg";
    }

    if (driverData) {
      if (modalTitle) modalTitle.textContent = "Editar Motorista";
      const idInput = document.getElementById("driver-modal-id");
      if (idInput) idInput.value = driverData.id || "";
      const nameInput = document.getElementById("driver-name");
      if (nameInput) nameInput.value = driverData.nome_social || driverData.nome || "";
      const fullNameInput = document.getElementById("driver-full-name");
      if (fullNameInput) fullNameInput.value = driverData.nome_completo || driverData.nome || "";
      const phoneInput = document.getElementById("driver-phone");
      if (phoneInput) phoneInput.value = driverData.telefone || driverData.phone || "";
      const cpfInput = document.getElementById("driver-cpf");
      if (cpfInput) cpfInput.value = driverData.cpf || "";
      const catSelect = document.getElementById("driver-category-select");
      if (catSelect) catSelect.value = resolveDriverOperationalType(driverData) || "";
      const brandInput = document.getElementById("driver-car-brand");
      if (brandInput) brandInput.value = driverData.marca_veiculo || "";
      const modelInput = document.getElementById("driver-car-model");
      if (modelInput) modelInput.value = driverData.modelo_veiculo || "";
      const plateInput = document.getElementById("driver-car-plate");
      if (plateInput) plateInput.value = driverData.placa_veiculo || "";
      const colorInput = document.getElementById("driver-car-color");
      if (colorInput) colorInput.value = driverData.cor_veiculo || "";
      const statusSelect = document.getElementById("driver-status-select");
      if (statusSelect) statusSelect.value = driverData.status || "Aprovado";
      const emailInput = document.getElementById("driver-email");
      if (emailInput) { emailInput.value = driverData.email || ""; emailInput.readOnly = true; }

      const photoUrl = driverData.foto_url || driverData.avatar_url || "";
      if (photoUrlInput) { photoUrlInput.value = photoUrl; photoUrlInput.readOnly = true; }
      const photoAction = document.getElementById("btn-analyze-driver-photo");
      if (photoAction) photoAction.disabled = !hasPhotoSubmission(driverData.id, "driver");
      const photoStatusSelect = document.getElementById("driver-photo-status");
      if (photoStatusSelect) { photoStatusSelect.value = officialPhotoStatus(driverData); photoStatusSelect.disabled = true; }
      if (photoPreview) {
        if (photoUrl) {
          photoPreview.innerHTML = `<img data-admin-photo="${escapeHtml(photoUrl)}" style="width:100%; height:100%; object-fit:cover; border-radius:50%;" onerror="this.parentElement.innerHTML='<i class=\\'fas fa-id-card\\'></i>'">`;
        } else {
          photoPreview.innerHTML = `<i class="fas fa-id-card"></i>`;
        }
      }
    } else {
      if (modalTitle) modalTitle.textContent = "Cadastrar Novo Motorista";
      if (form) form.reset();
      const idInput = document.getElementById("driver-modal-id");
      if (idInput) idInput.value = "";
      const catSelect = document.getElementById("driver-category-select");
      if (catSelect) catSelect.value = "";
      const statusSelect = document.getElementById("driver-status-select");
      if (statusSelect) statusSelect.value = "Aprovado";
      const emailInput = document.getElementById("driver-email"); if (emailInput) emailInput.readOnly = false;
      if (photoUrlInput) photoUrlInput.readOnly = false;
      const photoAction = document.getElementById("btn-analyze-driver-photo"); if (photoAction) photoAction.disabled = true;
      const photoStatusSelect = document.getElementById("driver-photo-status");
      if (photoStatusSelect) { photoStatusSelect.value = "Pendente"; photoStatusSelect.disabled = true; }
      if (photoPreview) photoPreview.innerHTML = `<i class="fas fa-id-card"></i>`;
    }

    initialFields = readFields();
    document.getElementById("driver-invite-group").hidden = !!driverData;
    modal.classList.remove("hidden");
  };

  const closeModal = () => {
    if (modal) modal.classList.add("hidden");
  };

  if (openBtn) openBtn.addEventListener("click", () => openModal());
  if (openBtnApprovals) openBtnApprovals.addEventListener("click", () => openModal());
  if (closeBtn) closeBtn.addEventListener("click", closeModal);
  if (cancelBtn) cancelBtn.addEventListener("click", closeModal);

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const idInput = document.getElementById("driver-modal-id");
      const driverId = idInput ? idInput.value.trim() : "";
      const nomeSocial = (document.getElementById("driver-name")?.value || "").trim();
      const nomeCompleto = (document.getElementById("driver-full-name")?.value || "").trim();
      const telefone = (document.getElementById("driver-phone")?.value || "").trim();
      const cpf = (document.getElementById("driver-cpf")?.value || "").trim();
      const catTipo = document.getElementById("driver-category-select")?.value;
      const isEmpresa = catTipo === "empresa";
      const marca = (document.getElementById("driver-car-brand")?.value || "").trim();
      const modelo = (document.getElementById("driver-car-model")?.value || "").trim();
      const placa = (document.getElementById("driver-car-plate")?.value || "").trim().toUpperCase();
      const cor = (document.getElementById("driver-car-color")?.value || "").trim();
      const status = document.getElementById("driver-status-select")?.value || "Aprovado";
      const email = (document.getElementById("driver-email")?.value || "").trim();
      const photoUrl = (document.getElementById("driver-photo-url")?.value || "").trim();
      const photoStatus = "Pendente";

      const before = initialFields;
      const after = readFields();
      const sendInvite = !driverId && Boolean(document.getElementById("driver-send-invite")?.checked);
      const submitBtn = document.getElementById("btn-submit-driver");
      if (submitBtn?.disabled) return;
      if (!initialFields || initialFields["driver-modal-id"] !== driverId) {
        showNotification("Reabra o cadastro para continuar.", "error");
        return;
      }
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...';
      }

      try {
        await requireConfirmedAdmin();
        const payload = {
          nome: nomeSocial,
          nome_social: nomeSocial,
          nome_completo: nomeCompleto || nomeSocial,
          telefone: telefone,
          cpf: cpf,
          foto_url: photoUrl || null,
          avatar_url: photoUrl || null,
          foto_status: photoStatus,
          categoria_tipo: catTipo,

          recebe_voucher: true,
          recebe_particular: !isEmpresa,
          marca_veiculo: marca,
          modelo_veiculo: modelo,
          placa_veiculo: placa,
          cor_veiculo: cor,
          status: status,
          vehicle_status: status === "Aprovado" ? "Aprovado" : "Pendente",
          email: email,
          updated_at: new Date().toISOString()
        };

        const patch = driverId ? driverEditPatch(before, after, payload) : null;
        if (patch && !Object.keys(patch.changes).length) {
          showNotification("Nenhuma alteração para salvar.", "success");
          closeModal();
          return;
        }
        if (!nomeSocial || !telefone) throw new Error("Preencha o nome e o telefone do motorista.");
        if (!["empresa","particular"].includes(catTipo)) throw new Error("Selecione a modalidade.");
        if (patch) {
          const { changes, profile } = patch;
          if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(driverId)) {
            throw new Error("Identificador legado incompatível com o UUID da RPC v17.");
          }
          let profilePatch = null;
          if (Object.keys(profile).length) {
            const { data, error } = await supabaseClient.from("profiles").select("id,role").eq("id", driverId).maybeSingle();
            if (error) throw new Error("Falha ao verificar o perfil do motorista.");
            if (data?.role === "driver") profilePatch = profile;
          }
          const saved = await saveRegistration("motoristas", driverId, changes, profilePatch);
          const idx = motoristasCache.findIndex(m => String(m.id) === driverId);
          if (idx !== -1) motoristasCache[idx] = saved.record;
          showNotification("Motorista atualizado com sucesso!", "success");
        } else {
          // Inserir novo motorista com convite por e-mail opcional e ID compatível com Supabase Auth
          let inviteResult = { userId: null, inviteSent: false, reason: null };
          if (sendInvite) {
            inviteResult = await createIsolatedAuthInvite({
              email,
              role: "driver",
              name: nomeCompleto || nomeSocial,
              phone: telefone,
              extraMeta: { nome_social: nomeSocial, categoria_tipo: catTipo },
            });
          }

          const newId = sendInvite ? inviteResult.userId : generateSafeUUID();
          if (!supabaseClient) throw new Error("Conexão indisponível.");
          const created = await saveRegistration("motoristas", newId, { ...payload, created_at: new Date().toISOString() }, inviteResult.userId ? {
                  name: nomeCompleto || nomeSocial,
                  nome: nomeSocial,
                  email: email.toLowerCase(),
                  phone: telefone,
                  telefone: telefone,
                  status: status === "Aprovado" ? "active" : (status === "Reprovado" ? "blocked" : "pending"),
                  is_approved: status === "Aprovado",
                  approved: status === "Aprovado",
                  foto_status: photoStatus,
          } : null, { create: true });
          motoristasCache.unshift(created.record);
          const requested = sendInvite && await inviteResult.notify();
          showNotification(!sendInvite ? "Motorista cadastrado."
            : requested ? "Motorista cadastrado. Auth aceitou a solicitação de e-mail. Confira o recebimento."
            : "Motorista cadastrado. Envio não confirmado. Use a recuperação de senha no Motorista.",
            sendInvite && !requested ? "warning" : "success");
        }

        closeModal();
        updateMetrics();
        renderOverviewApprovals();
        renderApprovals();
        renderDrivers();
      } catch (err) {
        console.error("Erro ao salvar motorista:", err);
        if (feedback) {
          feedback.textContent = "Erro ao salvar motorista: " + err.message;
          feedback.className = "feedback-msg error";
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = '<i class="fas fa-save"></i> Salvar Motorista';
        }
      }
    });
  }

  window.openEditDriverModal = function (driverId) {
    const driver = motoristasCache.find((m) => String(m.id) === String(driverId));
    if (driver) openModal(driver);
  };
}

// --- GESTÃO DE EMPRESAS CONVENIADAS ---
async function loadEmpresas() {
  empresasCache = [];
  try {
    await requireConfirmedAdmin();
    const { data, error } = await supabaseClient.from("empresas_conveniadas").select("*").order("name");
    if (error || !data) throw new Error("Consulta indisponível.");
    empresasCache = data;
  } catch {
    showNotification("Empresas conveniadas indisponíveis.", "error");
  }

  const navCount = document.getElementById("nav-companies-count");
  if (navCount) {
    navCount.textContent = String(empresasCache.filter(c => c.active !== false).length);
  }

  updateCompanyFilterOptions();
  renderEmpresas();
  renderPassengerApprovals();
  renderPassengersBase();
}

function setupCompanyFilters() {
  const searchInput = document.getElementById("search-companies-input");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      companySearchQuery = e.target.value.toLowerCase().trim();
      renderEmpresas();
    });
  }

  const statusSelect = document.getElementById("filter-company-status");
  if (statusSelect) {
    statusSelect.addEventListener("change", (e) => {
      companyStatusFilter = e.target.value;
      renderEmpresas();
    });
  }
}

function renderEmpresas() {
  const container = document.getElementById("companies-container");
  if (!container) return;

  let list = empresasCache.slice();

  // Filtro de status
  if (companyStatusFilter === "active") {
    list = list.filter((c) => c.active !== false);
  } else if (companyStatusFilter === "inactive") {
    list = list.filter((c) => c.active === false);
  }

  // Filtro de busca
  if (companySearchQuery) {
    list = list.filter((c) => {
      const full = [
        c.name,
        c.trade_name,
        c.cnpj,
        c.contact_person,
        c.phone,
        c.email,
        c.address
      ].filter(Boolean).join(" ").toLowerCase();
      return full.includes(companySearchQuery);
    });
  }

  if (list.length === 0) {
    container.innerHTML =
      '<p class="loading-state">Nenhuma empresa conveniada encontrada com os filtros selecionados.</p>';
    return;
  }

  let html =
    '<table class="approval-table" style="width:100%; text-align:left; border-collapse:collapse;">';
  html +=
    '<thead><tr style="border-bottom:1px solid rgba(255,255,255,0.15); font-size:12px; color:var(--ink-soft);">';
  html += '<th style="padding:10px;">Empresa / Razão Social</th>';
  html += '<th style="padding:10px;">CNPJ</th>';
  html += '<th style="padding:10px;">Contato & Telefone</th>';
  html += '<th style="padding:10px;">E-mail Financeiro</th>';
  html += '<th style="padding:10px;">Ciclo Fechamento</th>';
  html += '<th style="padding:10px;">Status</th>';
  html += '<th style="padding:10px; text-align:right;">Ações</th>';
  html += "</tr></thead><tbody>";

  for (let i = 0; i < list.length; i++) {
    const comp = list[i];
    const isActive = comp.active !== false;

    html += '<tr style="border-bottom:1px solid var(--line); font-size:13px;">';
    html += '  <td style="padding:10px;">';
    html += '    <strong>' + escapeHtml(comp.name || comp.trade_name || "Sem razão social") + '</strong>';
    if (comp.trade_name && comp.trade_name !== comp.name) {
      html += '    <br><small style="color:var(--amber); font-weight:600;"><i class="fas fa-building"></i> ' + escapeHtml(comp.trade_name) + '</small>';
    }
    if (comp.address) {
      html += '    <br><small style="color:var(--ink-soft);"><i class="fas fa-location-dot"></i> ' + escapeHtml(comp.address) + '</small>';
    }
    html += '  </td>';
    html += '  <td style="padding:10px;"><span style="background:var(--paper); padding: 2px 6px; border-radius: 4px; font-weight: bold; border:1px solid var(--line); font-family:monospace;">' + escapeHtml(comp.cnpj || "—") + '</span></td>';
    html += '  <td style="padding:10px;">' + escapeHtml(comp.contact_person || "—") + '<br><small style="color:var(--green); font-weight:600;"><i class="fas fa-phone"></i> ' + escapeHtml(comp.phone || "—") + '</small></td>';
    html += '  <td style="padding:10px;"><small style="color:var(--ink-soft);">' + escapeHtml(comp.email || "—") + '</small></td>';
    html += '  <td style="padding:10px;"><span style="text-transform:capitalize; font-size:12px; font-weight:bold; color:var(--ink);">' + (comp.billing_cycle === 'quinzenal' ? '🗓️ Quinzenal' : comp.billing_cycle === 'semanal' ? '🗓️ Semanal' : '🗓️ Mensal') + '</span></td>';
    html += '  <td style="padding:10px;"><span class="status-badge ' + (isActive ? 'approved' : 'rejected') + '">' + (isActive ? 'Ativo' : 'Inativo') + '</span></td>';
    html += '  <td style="padding:10px; text-align:right; white-space:nowrap;">';
    html += '    <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px; margin-right:4px;" onclick="editCompany(\'' + comp.id + '\')" title="Editar empresa"><i class="fas fa-pen"></i> Editar</button>';
    html += '    <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px; margin-right:4px;" onclick="toggleCompanyStatus(\'' + comp.id + '\')" title="' + (isActive ? 'Desativar' : 'Ativar') + '">' + (isActive ? '<i class="fas fa-ban" style="color:var(--amber-ink);"></i>' : '<i class="fas fa-check" style="color:var(--green);"></i>') + '</button>';
    html += '    <button class="btn btn-secondary" style="padding:4px 8px; font-size:12px; min-height:28px;" onclick="deleteCompany(\'' + comp.id + '\')" title="Excluir empresa"><i class="fas fa-trash-can" style="color:var(--red);"></i></button>';
    html += '  </td>';
    html += '</tr>';
  }

  html += '</tbody></table>';
  container.innerHTML = html;
}

function setupCompanyModal() {
  const modal = document.getElementById("company-modal");
  const btnOpen = document.getElementById("btn-open-company-modal");
  const btnClose = document.getElementById("close-company-modal");
  const btnCancel = document.getElementById("btn-cancel-company-modal");
  const form = document.getElementById("company-form");
  const feedback = document.getElementById("company-feedback");

  const openModal = () => {
    if (modal) modal.classList.remove("hidden");
    if (feedback) {
      feedback.textContent = "";
      feedback.className = "feedback-msg";
    }
  };

  const closeModal = () => {
    if (modal) modal.classList.add("hidden");
    if (form) form.reset();
    const idInput = document.getElementById("company-id");
    if (idInput) idInput.value = "";
    const title = document.getElementById("company-modal-title");
    if (title) title.textContent = "Cadastrar Empresa Conveniada";
  };

  if (btnOpen) btnOpen.addEventListener("click", () => {
    closeModal();
    openModal();
  });
  if (btnClose) btnClose.addEventListener("click", closeModal);
  if (btnCancel) btnCancel.addEventListener("click", closeModal);

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = document.getElementById("company-id").value.trim();
      const name = document.getElementById("company-name").value.trim();
      const trade_name = document.getElementById("company-trade-name").value.trim() || name;
      const cnpj = document.getElementById("company-cnpj").value.trim();
      const contact_person = document.getElementById("company-contact").value.trim();
      const phone = document.getElementById("company-phone").value.trim();
      const email = document.getElementById("company-email").value.trim();
      const billing_cycle = document.getElementById("company-billing-cycle").value;
      const active = document.getElementById("company-status").value === "active";
      const address = document.getElementById("company-address").value.trim();

      if (!name || !cnpj || !phone) {
        if (feedback) {
          feedback.textContent = "Por favor, preencha Razão Social, CNPJ e Telefone.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const companyData = {
        name,
        trade_name,
        cnpj,
        contact_person,
        phone,
        email,
        billing_cycle,
        active,
        address,
        updated_at: new Date().toISOString()
      };

      try {
        await requireConfirmedAdmin();
        if (id) {
          // Atualização
          await updateConfirmedRecord("empresas_conveniadas", id, companyData);

          const idx = empresasCache.findIndex((c) => String(c.id) === String(id));
          if (idx >= 0) {
            empresasCache[idx] = { ...empresasCache[idx], ...companyData };
          }
          showNotification("Empresa parceira atualizada com sucesso!", "success");
        } else {
          // Inserção
          const newCompany = { ...companyData };

          const { data: saved, error } = await supabaseClient.from("empresas_conveniadas").insert(newCompany).select().single();
          if (error || !saved?.id) throw new Error("Cadastro da empresa não confirmado.");

          empresasCache.unshift(saved);
          showNotification("Empresa parceira cadastrada com sucesso!", "success");
        }

        closeModal();
        await loadEmpresas();
      } catch (err) {
        if (feedback) {
          feedback.textContent = "Erro ao salvar empresa: " + err.message;
          feedback.className = "feedback-msg error";
        }
      }
    });
  }
}

window.editCompany = function (companyId) {
  const comp = empresasCache.find((c) => String(c.id) === String(companyId));
  if (!comp) return;

  const modal = document.getElementById("company-modal");
  const title = document.getElementById("company-modal-title");
  if (title) title.textContent = "Editar Empresa Conveniada";

  document.getElementById("company-id").value = comp.id;
  document.getElementById("company-name").value = comp.name || "";
  document.getElementById("company-trade-name").value = comp.trade_name || "";
  document.getElementById("company-cnpj").value = comp.cnpj || "";
  document.getElementById("company-contact").value = comp.contact_person || "";
  document.getElementById("company-phone").value = comp.phone || "";
  document.getElementById("company-email").value = comp.email || "";
  document.getElementById("company-billing-cycle").value = comp.billing_cycle || "quinzenal";
  document.getElementById("company-status").value = comp.active !== false ? "active" : "inactive";
  document.getElementById("company-address").value = comp.address || "";

  if (modal) modal.classList.remove("hidden");
};

window.toggleCompanyStatus = async function (companyId) {
  const comp = empresasCache.find((c) => String(c.id) === String(companyId));
  if (!comp) return;

  const newStatus = comp.active === false ? true : false;
  try {
    await requireConfirmedAdmin();
    await updateConfirmedRecord("empresas_conveniadas", companyId, {active: newStatus, updated_at: new Date().toISOString()});

    comp.active = newStatus;
    showNotification(`Status da empresa ${comp.name} alterado para: ${newStatus ? 'Ativo' : 'Inativo'}`, "info");
    renderEmpresas();
  } catch (err) {
    showNotification("Erro ao alternar status da empresa: " + err.message, "error");
  }
};

window.deleteCompany = async function (companyId) {
  if (!confirm("Deseja realmente remover esta empresa parceira do cadastro?")) return;
  try {
    await requireConfirmedAdmin();
    const { data: removed, error } = await supabaseClient.from("empresas_conveniadas").delete().eq("id", companyId).select("id").single();
    if (error || removed?.id !== companyId) throw new Error("Exclusão não confirmada.");

    empresasCache = empresasCache.filter((c) => String(c.id) !== String(companyId));
    showNotification("Empresa parceira excluída com sucesso.", "info");
    await loadEmpresas();
  } catch (err) {
    showNotification("Erro ao excluir empresa: " + err.message, "error");
  }
};

// --- COMUNICADOS ---
function setupPostsForm() {
  const form = document.getElementById("admin-form");
  const feedback = document.getElementById("post-feedback");

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const typeElem = document.getElementById("post-type");
      const titleElem = document.getElementById("post-title");
      const contentElem = document.getElementById("post-content");

      const type = typeElem ? typeElem.value : "info";
      const title = titleElem ? titleElem.value.trim() : "";
      const content = contentElem ? contentElem.value.trim() : "";

      if (!title || !content) {
        if (feedback) {
          feedback.textContent = "Preencha o título e a mensagem.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      try {
        const { error } = await supabaseClient.from("posts").insert([
          {
            type: type,
            title: title,
            content: content,
            created_at: new Date().toISOString(),
          },
        ]);

        if (error) throw error;
        if (feedback) {
          feedback.textContent = "Publicado com sucesso!";
          feedback.className = "feedback-msg success";
        }
        form.reset();
        loadPosts();
      } catch (err) {
        if (feedback) {
          feedback.textContent = "Erro: " + err.message;
          feedback.className = "feedback-msg error";
        }
      }
    });
  }
}

async function loadPosts() {
  if (!supabaseClient) return;
  try {
    const { data } = await supabaseClient
      .from("posts")
      .select("*")
      .order("created_at", { ascending: false });

    postsCache = data || [];
    const container = document.getElementById("posts-container");
    if (container) {
      if (postsCache.length === 0) {
        container.innerHTML =
          '<p style="color:var(--ink-soft);">Nenhum comunicado cadastrado.</p>';
      } else {
        let html = "";
        for (let i = 0; i < postsCache.length; i++) {
          const p = postsCache[i];
          const isPromo = p.type === "promo" || p.categoria === "promo";
          html += `
            <div class="post-item">
              <div>
                <span class="status-badge ${isPromo ? "pending" : "approved"}">${isPromo ? "PROMOÇÃO" : "AVISO"}</span>
                <strong style="margin-top:4px; display:block;">${escapeHtml(p.title || p.titulo || "")}</strong>
                <p style="font-size:12px; color:var(--ink-soft); margin:4px 0 0;">${escapeHtml(p.content || p.conteudo || "")}</p>
              </div>
            </div>
          `;
        }
        container.innerHTML = html;
      }
    }
  } catch (err) {
    // Comunicados opcional
  }
}

// --- SEGURANÇA (ALTERAR SENHA) ---
function setupSecurityForm() {
  const form = document.getElementById("password-form");
  const feedback = document.getElementById("password-feedback");
  const submitBtn = form ? form.querySelector('button[type="submit"]') : null;

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nPass = document.getElementById("new-password");
      const cPass = document.getElementById("confirm-password");

      const newPass = nPass ? nPass.value : "";
      const confirmPass = cPass ? cPass.value : "";

      if (!newPass || !confirmPass) {
        if (feedback) {
          feedback.textContent = "Preencha a nova senha e a confirmação.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (newPass.length < 6) {
        if (feedback) {
          feedback.textContent = "A nova senha deve ter no mínimo 6 caracteres.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (newPass !== confirmPass) {
        if (feedback) {
          feedback.textContent = "As senhas não coincidem. Digite-as novamente com atenção.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      if (!supabaseClient || !supabaseClient.auth) {
        if (feedback) {
          feedback.textContent = "Serviço de autenticação indisponível. Recarregue a página.";
          feedback.className = "feedback-msg error";
        }
        return;
      }

      const origBtnHtml = submitBtn ? submitBtn.innerHTML : "";
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Atualizando...';
      }

      if (feedback) {
        feedback.textContent = "Atualizando senha...";
        feedback.className = "feedback-msg info";
      }

      try {
        const { error } = await supabaseClient.auth.updateUser({
          password: newPass,
        });
        if (error) throw error;
        if (feedback) {
          feedback.textContent = "Senha alterada com sucesso!";
          feedback.className = "feedback-msg success";
        }
        form.reset();
      } catch (err) {
        console.error("[Admin Security] Erro ao alterar senha:", err);
        if (feedback) {
          feedback.textContent = err.message || "Erro ao atualizar senha.";
          feedback.className = "feedback-msg error";
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = origBtnHtml;
        }
      }
    });
  }
}

// --- FEEDBACK / NOTIFICAÇÃO ---
function showNotification(msg, type) {
  const elem = document.getElementById("global-feedback");
  if (elem) {
    elem.textContent = msg;
    elem.className = "global-feedback active " + (type || "info");
    setTimeout(() => {
      elem.className = "global-feedback";
    }, 4500);
  }
}

// --- SANITIZAÇÃO DE TEXTO ---
function escapeHtml(text) {
  if (!text) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeHTML(text) {
  return escapeHtml(text);
}

let activeModalRideId = null;

// --- ABA: RELATÓRIOS DE CORRIDAS E FATURAMENTO CONSOLIDADO ---
function setupReportsView() {
  // Tabs de Período
  const periodTabs = document.querySelectorAll("#reports-period-tabs .tab, #report-period-tabs .tab");
  periodTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      periodTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      currentReportPeriod = tab.getAttribute("data-period") || "CURRENT_MONTH";

      const startWrap = document.getElementById("custom-date-start-wrap");
      const endWrap = document.getElementById("custom-date-end-wrap");
      if (currentReportPeriod === "CUSTOM") {
        if (startWrap) startWrap.classList.remove("hidden");
        if (endWrap) endWrap.classList.remove("hidden");
      } else {
        if (startWrap) startWrap.classList.add("hidden");
        if (endWrap) endWrap.classList.add("hidden");
      }

      renderReportsView();
    });
  });

  // Filtro por Passageiro
  const passFilter = document.getElementById("report-filter-passenger");
  if (passFilter) {
    passFilter.addEventListener("change", (e) => {
      currentReportPassenger = e.target.value;
      renderReportsView();
    });
  }

  // Filtro por Status
  const statusFilter = document.getElementById("report-filter-status");
  if (statusFilter) {
    statusFilter.addEventListener("change", (e) => {
      currentReportStatus = e.target.value;
      renderReportsView();
    });
  }

  // Datas personalizadas
  const startInput = document.getElementById("report-custom-start");
  if (startInput) {
    startInput.addEventListener("change", (e) => {
      customReportStart = e.target.value;
      renderReportsView();
    });
  }

  const endInput = document.getElementById("report-custom-end");
  if (endInput) {
    endInput.addEventListener("change", (e) => {
      customReportEnd = e.target.value;
      renderReportsView();
    });
  }

  // Botões de Ação
  const btnRefresh = document.getElementById("refresh-reports");
  if (btnRefresh) {
    btnRefresh.addEventListener("click", () => loadCorridasReports());
  }

  const btnExportPDF = document.getElementById("btn-export-pdf-report");
  if (btnExportPDF) {
    btnExportPDF.addEventListener("click", () => exportReportsPDF());
  }

  const btnExportCSV = document.getElementById("btn-export-csv-report");
  if (btnExportCSV) {
    btnExportCSV.addEventListener("click", () => exportReportsCSV());
  }

  // Modal de Detalhes da Corrida
  const closeBtn = document.getElementById("close-ride-detail-modal");
  if (closeBtn) closeBtn.addEventListener("click", () => closeRideDetailsModal());

  const modalCloseBtn = document.getElementById("btn-close-ride-modal");
  if (modalCloseBtn) modalCloseBtn.addEventListener("click", () => closeRideDetailsModal());

  const modalOverlay = document.getElementById("ride-detail-modal");
  if (modalOverlay) {
    modalOverlay.addEventListener("click", (e) => {
      if (e.target === modalOverlay) closeRideDetailsModal();
    });
  }

  const btnPrintSingle = document.getElementById("btn-print-single-ride");
  if (btnPrintSingle) {
    btnPrintSingle.addEventListener("click", () => {
      if (activeModalRideId) printSingleRideVoucher(activeModalRideId);
    });
  }
}

async function loadCorridasReports() {
  const tbody = document.getElementById("reports-table-body");
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="11" class="loading-state"><i class="fas fa-spinner fa-spin"></i> Carregando viagens detalhadas...</td></tr>';
  }

  if (!supabaseClient) {
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty-state">Supabase não conectado.</td></tr>';
    }
    return;
  }

  try {
    const { data: ridesData, error } = await supabaseClient
      .from("rides")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      console.warn("Aviso ao buscar tabela 'rides':", error.message);
    }

    const raw = ridesData || [];
    const completedRideIds = raw.filter((ride) => String(ride.status || '').toUpperCase() === 'COMPLETED').map((ride) => ride.id).filter(Boolean);
    const settlementsByRide = new Map();
    const earningsByRide = new Map();
    let settlementSchemaAvailable = true;
    if (completedRideIds.length) {
      const { data: settlements, error: settlementError } = await supabaseClient
        .from('ride_settlements_v17')
        .select('ride_id,driver_id,original_method,final_method,confirmation,gross,commission,net')
        .in('ride_id', completedRideIds);
      if (settlementError) {
        if (settlementError.code === '42P01' || settlementError.code === 'PGRST205') settlementSchemaAvailable = false;
        else throw new Error('Liquidações financeiras não puderam ser auditadas.');
      } else {
        for (const settlement of settlements || []) {
          if (settlementsByRide.has(settlement.ride_id)) throw new Error('Liquidação duplicada detectada.');
          settlementsByRide.set(settlement.ride_id, settlement);
        }
        for (let offset = 0; offset < completedRideIds.length; offset += 200) {
          const ids = completedRideIds.slice(offset, offset + 200);
          const { data: credits, error: creditError } = await supabaseClient
            .from('earnings').select('ride_id,driver_id,amount,source').in('ride_id', ids);
          if (creditError) throw new Error('Créditos financeiros não puderam ser auditados.');
          for (const credit of credits || []) {
            if (earningsByRide.has(credit.ride_id)) throw new Error('Crédito duplicado detectado.');
            earningsByRide.set(credit.ride_id, credit);
          }
        }
      }
    }

    // Mapeamento enriquecido de motoristas
    const driverMap = {};
    motoristasCache.forEach((m) => {
      const vehicleDesc = [
        m.marca_veiculo,
        m.modelo_veiculo,
        m.cor_veiculo ? `(${m.cor_veiculo})` : "",
        m.placa_veiculo ? `• Placa: ${m.placa_veiculo}` : ""
      ].filter(Boolean).join(" ");

      driverMap[m.id] = {
        name: m.nome_social || m.nome || m.nome_completo || "Motorista SR",
        phone: m.telefone || m.whatsapp || "",
        vehicle: vehicleDesc || "Veículo SR Padrão",
        plate: m.placa_veiculo || "—",
        model: m.modelo_veiculo || "",
      };
    });

    // Mapeamento enriquecido de passageiros
    const passMap = {};
    passageirosCache.forEach((p) => {
      passMap[p.id] = {
        name: p.nome_social || p.nome || p.nome_completo || "Passageiro",
        company: p.empresa || p.company || p.empresa_cliente || "SR Convênio",
        phone: p.telefone || p.whatsapp || "",
        email: p.email || "",
        sector: p.setor || p.departamento || "",
        shift: p.turno || "",
      };
    });

    corridasCache = raw.map((r) => {
      const pInfo = passMap[r.passenger_id] || {};
      const dInfo = driverMap[r.driver_id] || {};

      const passengerName = r.passenger_name || pInfo.name || (r.passenger_id ? `Passageiro (${String(r.passenger_id).slice(0, 6)})` : "Passageiro SR");
      const company = r.company || pInfo.company || "Convênio SR";
      const passengerPhone = r.passenger_phone || pInfo.phone || "";
      const passengerEmail = r.passenger_email || pInfo.email || "";
      const passengerSector = r.passenger_sector || pInfo.sector || "";

      const driverName = r.driver_name || dInfo.name || (r.driver_id ? `Motorista (${String(r.driver_id).slice(0, 6)})` : "Motorista SR");
      const driverPhone = r.driver_phone || dInfo.phone || "";
      const driverVehicle = r.driver_vehicle || dInfo.vehicle || (dInfo.plate ? `Veículo Placa ${dInfo.plate}` : "Veículo Cadastrado");      const settlement = settlementsByRide.get(r.id);
      const credit = earningsByRide.get(r.id);
      const grossCents = Math.round(Number(r.fare_amount) * 100);
      const feeCents = settlement?.final_method === 'pix' ? Math.round(grossCents * 0.20) : 0;
      const settlementValid = Boolean(settlement && credit && settlement.driver_id === r.driver_id &&
        settlement.original_method === r.payment_method && Math.round(Number(settlement.gross) * 100) === grossCents &&
        Math.round(Number(settlement.commission) * 100) === feeCents && Math.round(Number(settlement.net) * 100) === grossCents - feeCents &&
        Math.round(Number(credit.amount) * 100) === grossCents - feeCents &&
        credit.driver_id === r.driver_id && credit.source === (settlement.final_method === 'pix' ? 'pix_v17' : 'voucher_v17') &&
        (settlement.final_method === 'pix' ? ['manual_driver', 'provider_mp'] : ['verbal_driver']).includes(settlement.confirmation) &&
        (settlement.final_method === 'pix' || (settlement.final_method === 'voucher' && ['voucher','voucher corporativo'].includes(String(r.payment_method || '').trim().toLowerCase()))));

      return {
        id: r.id,
        code: `#SR-${String(r.id).replace(/-/g, "").slice(0, 6).toUpperCase()}`,
        created_at: r.created_at || new Date().toISOString(),
        pickup_address: r.pickup_address || (r.pickup_lat ? `Lat: ${r.pickup_lat}, Lng: ${r.pickup_lng}` : "Manaus / AM"),
        pickup_lat: r.pickup_lat || null,
        pickup_lng: r.pickup_lng || null,
        dropoff_address: r.dropoff_address || (r.dropoff_lat ? `Lat: ${r.dropoff_lat}, Lng: ${r.dropoff_lng}` : "Manaus / AM"),
        dropoff_lat: r.dropoff_lat || null,
        dropoff_lng: r.dropoff_lng || null,
        fare_amount: Number(r.fare_amount) || 0,
        distance_km: Number(r.distance_km) || 0,
        duration_min: Number(r.duration_min || r.duration_minutes || r.estimated_duration) || 0,
        status: String(r.status || "COMPLETED").toUpperCase(),
        payment_method: r.payment_method || null,
        final_payment_method: settlement?.final_method || null,
        financial_confirmation: settlement?.confirmation || null,
        financial_commission: settlementValid ? feeCents / 100 : null,
        financial_net: settlementValid ? (grossCents - feeCents) / 100 : null,
        financial_status: !settlementSchemaAvailable ? "MIGRATION 017 PENDENTE" : !settlement ? "SEM LIQUIDACAO" : settlementValid ? "CONCILIADO" : "DIVERGENCIA",
        passenger_id: r.passenger_id,
        passenger_name: passengerName,
        passenger_phone: passengerPhone,
        passenger_email: passengerEmail,
        passenger_sector: passengerSector,
        company: company,
        driver_id: r.driver_id,
        driver_name: driverName,
        driver_phone: driverPhone,
        driver_vehicle: driverVehicle,
        cancellation_reason: r.cancellation_reason || r.cancel_reason || r.reason || "",
        notes: r.notes || r.observacoes || "",
      };
    });

    populateReportPassengerOptions();
    renderReportsView();
  } catch (err) {
    console.error("Erro ao carregar relatório de corridas:", err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty-state">Erro ao carregar relatório de corridas.</td></tr>';
    }
  }
}

function populateReportPassengerOptions() {
  const select = document.getElementById("report-filter-passenger");
  if (!select) return;

  const currentVal = select.value;
  const passengersSet = new Map();

  corridasCache.forEach((r) => {
    const key = r.passenger_id || r.passenger_name;
    if (key && !passengersSet.has(key)) {
      passengersSet.set(key, {
        id: key,
        label: `${r.passenger_name} (${r.company})`,
      });
    }
  });

  let optionsHtml = '<option value="ALL">Todos os Passageiros / Empresas</option>';
  passengersSet.forEach((item) => {
    optionsHtml += `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}</option>`;
  });

  select.innerHTML = optionsHtml;
  if (currentVal && passengersSet.has(currentVal)) {
    select.value = currentVal;
  }
}

function getFilteredReportRides() {
  return corridasCache.filter((ride) => {
    // 1. Filtro por Passageiro
    if (currentReportPassenger !== "ALL") {
      const matchId = ride.passenger_id === currentReportPassenger;
      const matchName = ride.passenger_name === currentReportPassenger;
      if (!matchId && !matchName) return false;
    }

    // 2. Filtro por Status
    const isComp = ["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(ride.status);
    const isCanc = ["CANCELLED", "CANCELED", "CANCELADA", "REJECTED"].includes(ride.status);

    if (currentReportStatus === "COMPLETED" && !isComp) return false;
    if (currentReportStatus === "CANCELLED" && !isCanc) return false;

    // 3. Filtro por Período
    if (currentReportPeriod === "ALL") return true;

    const rideDate = new Date(ride.created_at);
    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth();

    if (currentReportPeriod === "CURRENT_MONTH") {
      return rideDate.getFullYear() === curYear && rideDate.getMonth() === curMonth;
    }

    if (currentReportPeriod === "LAST_MONTH") {
      const lastMonthDate = new Date(curYear, curMonth - 1, 1);
      return (
        rideDate.getFullYear() === lastMonthDate.getFullYear() &&
        rideDate.getMonth() === lastMonthDate.getMonth()
      );
    }

    if (currentReportPeriod === "Q1") {
      return (
        rideDate.getFullYear() === curYear &&
        rideDate.getMonth() === curMonth &&
        rideDate.getDate() >= 1 &&
        rideDate.getDate() <= 15
      );
    }

    if (currentReportPeriod === "Q2") {
      return (
        rideDate.getFullYear() === curYear &&
        rideDate.getMonth() === curMonth &&
        rideDate.getDate() >= 16
      );
    }

    if (currentReportPeriod === "CUSTOM") {
      if (!customReportStart && !customReportEnd) return true;
      const start = customReportStart ? new Date(customReportStart + "T00:00:00") : new Date(0);
      const end = customReportEnd ? new Date(customReportEnd + "T23:59:59") : new Date(8640000000000000);
      return rideDate >= start && rideDate <= end;
    }

    return true;
  });
}

function getReportPeriodLabel() {
  const now = new Date();
  const monthNames = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
  ];
  const curMonth = monthNames[now.getMonth()];
  const curYear = now.getFullYear();

  switch (currentReportPeriod) {
    case "Q1":
      return `1ª Quinzena de ${curMonth}/${curYear} (01 a 15)`;
    case "Q2":
      return `2ª Quinzena de ${curMonth}/${curYear} (16 ao fim)`;
    case "CURRENT_MONTH":
      return `Mês de ${curMonth}/${curYear}`;
    case "LAST_MONTH": {
      const lastM = now.getMonth() === 0 ? 11 : now.getMonth() - 1;
      const lastY = now.getMonth() === 0 ? curYear - 1 : curYear;
      return `Mês de ${monthNames[lastM]}/${lastY}`;
    }
    case "CUSTOM":
      return customReportStart && customReportEnd
        ? `De ${customReportStart.split("-").reverse().join("/")} até ${customReportEnd.split("-").reverse().join("/")}`
        : "Período Personalizado";
    default:
      return "Histórico Geral (Todas as Viagens)";
  }
}

function filterBySinglePassenger(passengerId) {
  currentReportPassenger = passengerId;
  const select = document.getElementById("report-filter-passenger");
  if (select) select.value = passengerId;
  renderReportsView();
}

function openRideDetailsModal(rideId) {
  const ride = corridasCache.find((r) => String(r.id) === String(rideId));
  if (!ride) return;

  activeModalRideId = ride.id;

  const modal = document.getElementById("ride-detail-modal");
  const codeElem = document.getElementById("ride-detail-code");
  const dateElem = document.getElementById("ride-detail-date");
  const badgeElem = document.getElementById("ride-detail-status-badge");
  const bodyElem = document.getElementById("ride-detail-body");

  if (!modal || !bodyElem) return;

  const isComp = ["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(ride.status);
  const isCanc = ["CANCELLED", "CANCELED", "CANCELADA", "REJECTED"].includes(ride.status);
  const statusClass = isComp ? "approved" : isCanc ? "rejected" : "pending";
  const statusText = isComp ? "FINALIZADA" : isCanc ? "CANCELADA" : "EM ANDAMENTO";

  if (codeElem) codeElem.textContent = ride.code;
  if (dateElem) dateElem.textContent = `Solicitada em: ${new Date(ride.created_at).toLocaleString("pt-BR")}`;
  if (badgeElem) {
    badgeElem.className = `status-badge ${statusClass}`;
    badgeElem.textContent = statusText;
  }

  const mapsPickupUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ride.pickup_address)}`;
  const mapsDropoffUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ride.dropoff_address)}`;

  const waPassUrl = buildSafeWhatsAppUrlAdmin(ride.passenger_phone);
  const waDriverUrl = buildSafeWhatsAppUrlAdmin(ride.driver_phone);

  bodyElem.innerHTML = `
    <!-- Card Passageiro & Empresa -->
    <div style="background:var(--paper); border:1px solid var(--line); border-radius:10px; padding:12px 16px; margin-bottom:12px;">
      <div style="font-size:12px; font-weight:800; color:var(--ink-soft); margin-bottom:6px; letter-spacing:0.04em;">
        <i class="fas fa-user" style="color:var(--green); margin-right:4px;"></i> Dados do Passageiro & Empresa
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:8px;">
        <div>
          <div style="font-size:12px; color:var(--ink-soft);">Nome Completo:</div>
          <strong style="font-size:13px; color:var(--ink);">${escapeHtml(ride.passenger_name)}</strong>
        </div>
        <div>
          <div style="font-size:12px; color:var(--ink-soft);">Empresa Cliente / Convênio:</div>
          <span class="tag-company" style="font-size:12px;">${escapeHtml(ride.company)}</span>
        </div>
        ${ride.passenger_sector ? `
          <div>
            <div style="font-size:12px; color:var(--ink-soft);">Setor / Turno:</div>
            <strong style="font-size:12px; color:var(--ink);">${escapeHtml(ride.passenger_sector)}</strong>
          </div>
        ` : ""}
        ${waPassUrl ? `
          <div>
            <div style="font-size:12px; color:var(--ink-soft);">Contato / WhatsApp:</div>
            <a href="${waPassUrl}" target="_blank" rel="noopener noreferrer" style="font-size:12px; font-weight:bold; color:var(--green); text-decoration:none;">
              <i class="fab fa-whatsapp"></i> ${escapeHtml(ride.passenger_phone)}
            </a>
          </div>
        ` : (ride.passenger_phone ? `<div><div style="font-size:12px; color:var(--ink-soft);">Contato (incompleto):</div><span style="font-size:12px; color:var(--ink-soft);">${escapeHtml(ride.passenger_phone)}</span></div>` : "")}
      </div>
    </div>

    <!-- Card Motorista & Veículo -->
    <div style="background:var(--paper); border:1px solid var(--line); border-radius:10px; padding:12px 16px; margin-bottom:12px;">
      <div style="font-size:12px; font-weight:800; color:var(--ink-soft); margin-bottom:6px; letter-spacing:0.04em;">
        <i class="fas fa-car" style="color:var(--amber); margin-right:4px;"></i> Motorista & Veículo Designado
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:8px;">
        <div>
          <div style="font-size:12px; color:var(--ink-soft);">Motorista:</div>
          <strong style="font-size:13px; color:var(--ink);">${escapeHtml(ride.driver_name)}</strong>
        </div>
        <div>
          <div style="font-size:12px; color:var(--ink-soft);">Veículo & Placa:</div>
          <strong style="font-size:12px; color:var(--ink);">${escapeHtml(ride.driver_vehicle)}</strong>
        </div>
        ${waDriverUrl ? `
          <div>
            <div style="font-size:12px; color:var(--ink-soft);">WhatsApp Motorista:</div>
            <a href="${waDriverUrl}" target="_blank" rel="noopener noreferrer" style="font-size:12px; font-weight:bold; color:var(--green); text-decoration:none;">
              <i class="fab fa-whatsapp"></i> ${escapeHtml(ride.driver_phone)}
            </a>
          </div>
        ` : (ride.driver_phone ? `<div><div style="font-size:12px; color:var(--ink-soft);">Contato (incompleto):</div><span style="font-size:12px; color:var(--ink-soft);">${escapeHtml(ride.driver_phone)}</span></div>` : "")}
      </div>
    </div>

    <!-- Card Trajeto Completo -->
    <div style="background:var(--paper); border:1px solid var(--line); border-radius:10px; padding:12px 16px; margin-bottom:12px;">
      <div style="font-size:12px; font-weight:800; color:var(--ink-soft); margin-bottom:8px; letter-spacing:0.04em;">
        <i class="fas fa-route" style="color:var(--blue); margin-right:4px;"></i> Trajeto Completo da Corrida
      </div>
      <div style="display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; align-items:flex-start; gap:8px;">
          <div style="color:var(--green); font-size:14px; margin-top:2px;"><i class="fas fa-circle-dot"></i></div>
          <div style="flex:1;">
            <div style="font-size:12px; font-weight:bold; color:var(--green); ">Origem (Local de Embarque)</div>
            <div style="font-size:12.5px; font-weight:600; color:var(--ink); margin-top:1px;">${escapeHtml(ride.pickup_address)}</div>
            <a href="${mapsPickupUrl}" target="_blank" style="display:inline-block; margin-top:3px; font-size:12px; color:var(--blue); text-decoration:none;">
              <i class="fas fa-arrow-up-right-from-square"></i> Ver no Google Maps
            </a>
          </div>
        </div>

        <div style="border-left: 2px dashed var(--line); margin-left: 6px; height: 12px;"></div>

        <div style="display:flex; align-items:flex-start; gap:8px;">
          <div style="color:var(--amber); font-size:14px; margin-top:2px;"><i class="fas fa-location-dot"></i></div>
          <div style="flex:1;">
            <div style="font-size:12px; font-weight:bold; color:var(--amber); ">Destino (Local de Desembarque)</div>
            <div style="font-size:12.5px; font-weight:600; color:var(--ink); margin-top:1px;">${escapeHtml(ride.dropoff_address)}</div>
            <a href="${mapsDropoffUrl}" target="_blank" style="display:inline-block; margin-top:3px; font-size:12px; color:var(--blue); text-decoration:none;">
              <i class="fas fa-arrow-up-right-from-square"></i> Ver no Google Maps
            </a>
          </div>
        </div>
      </div>
    </div>

    <!-- Card Métricas Financeiras & Operacionais -->
    <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:10px; margin-bottom:12px;">
      <div style="background:var(--paper); border:1px solid var(--line); padding:10px; border-radius:8px; text-align:center;">
        <div style="font-size:12px; color:var(--ink-soft); font-weight:bold; ">Distância</div>
        <div style="font-size:15px; font-weight:900; color:var(--ink); ">
          ${ride.distance_km ? `${ride.distance_km.toFixed(1)} km` : "-"}
        </div>
      </div>
      <div style="background:var(--paper); border:1px solid var(--line); padding:10px; border-radius:8px; text-align:center;">
        <div style="font-size:12px; color:var(--ink-soft); font-weight:bold; ">Forma Pagamento</div>
        <div style="font-size:12px; font-weight:700; color:var(--ink); margin-top:2px;">
          ${escapeHtml(ride.payment_method)}
        </div>
      </div>
      <div style="background:#0f172a; border:1px solid #0f172a; padding:10px; border-radius:8px; text-align:center; color:#fff;">
        <div style="font-size:12px; color:var(--ink-soft); font-weight:bold; ">Valor Total</div>
        <div style="font-size:15px; font-weight:900; color:#38bdf8; ">
          R$ ${ride.fare_amount.toFixed(2).replace(".", ",")}
        </div>
      </div>
    </div>

    <!-- Regra de Categoria do Motorista para esta corrida -->
    ${isVoucherPayment(ride.payment_method) ? `
      <div style="background:var(--blue-soft); border:1px solid var(--line); border-radius:8px; padding:10px 14px; margin-bottom:12px; font-size:12px; color:var(--blue);">
        <i class="fas fa-circle-check" style="color:var(--blue); margin-right:4px;"></i> <strong>Regra de Categoria (Voucher):</strong> Esta corrida é faturada em voucher corporativo. Elegível tanto para motoristas de <strong>Frota Empresa</strong> quanto <strong>Motoristas Particulares</strong>.
      </div>
    ` : `
      <div style="background:var(--amber-soft); border:1px solid var(--line); border-radius:8px; padding:10px 14px; margin-bottom:12px; font-size:12px; color:var(--amber-ink);">
        <i class="fas fa-circle-info" style="color:var(--amber-ink); margin-right:4px;"></i> <strong>Regra de Categoria (Particular):</strong> Corrida particular direta. Apenas motoristas da categoria <strong>Particular</strong> são elegíveis para receber este tipo de corrida.
      </div>
    `}

    ${ride.cancellation_reason ? `
      <div style="background:var(--red-soft); border:1px solid var(--line); border-radius:8px; padding:10px 14px; margin-bottom:8px; font-size:12px; color:var(--red);">
        <strong><i class="fas fa-triangle-exclamation"></i> Motivo do Cancelamento:</strong> ${escapeHtml(ride.cancellation_reason)}
      </div>
    ` : ""}

    ${ride.notes ? `
      <div style="background:var(--paper); border:1px solid var(--line); border-radius:8px; padding:10px 14px; font-size:12px; color:var(--ink-soft);">
        <strong><i class="fas fa-note-sticky"></i> Observações da Viagem:</strong> ${escapeHtml(ride.notes)}
      </div>
    ` : ""}
  `;

  modal.classList.remove("hidden");
}

function closeRideDetailsModal() {
  const modal = document.getElementById("ride-detail-modal");
  if (modal) modal.classList.add("hidden");
  activeModalRideId = null;
}

function printSingleRideVoucher(rideId) {
  const ride = corridasCache.find((r) => String(r.id) === String(rideId));
  if (!ride) return;

  const printWindow = window.open("", "_blank", "width=850,height=700");
  if (!printWindow) {
    alert("Por favor, permita pop-ups para imprimir o comprovante da corrida.");
    return;
  }

  const dateStr = new Date(ride.created_at).toLocaleString("pt-BR");

  printWindow.document.write(`
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
      <meta charset="UTF-8">
      <title>Comprovante de Corrida - ${ride.code}</title>
      <style>
        @page { size: A4 portrait; margin: 15mm; }
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 0; padding: 20px; }
        .header { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 20px; }
        .title { font-size: 18px; font-weight: 900; }
        .subtitle { font-size: 11px; color: #64748b; }
        .box { background: #f8fafc; border: 1px solid #cbd5e1; padding: 14px; border-radius: 8px; margin-bottom: 15px; }
        .box-title { font-size: 11px; font-weight: 800; text-transform: uppercase; color: #64748b; margin-bottom: 8px; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; font-size: 12px; }
        .value-box { background: #0f172a; color: #fff; padding: 12px; border-radius: 8px; text-align: center; margin-top: 15px; }
        .signatures { margin-top: 40px; display: grid; grid-template-columns: 1fr 1fr; gap: 40px; text-align: center; font-size: 11px; color: #475569; }
        .sig-line { border-top: 1px solid #94a3b8; padding-top: 6px; font-weight: 600; }
        .footer { margin-top: 30px; text-align: center; font-size: 10px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 8px; }
      </style>
    </head>
    <body>
      <div class="header">
        <div>
          <div class="title">SR LOGÍSTICA & TRANSPORTE CORPORATIVO</div>
          <div class="subtitle">Comprovante Individual de Prestação de Serviço de Transporte</div>
        </div>
        <div style="text-align: right;">
          <div style="font-size: 14px; font-weight: 900;">${ride.code}</div>
          <div style="font-size: 11px; color: #64748b;">${dateStr}</div>
        </div>
      </div>

      <div class="box">
        <div class="box-title">1. Dados do Passageiro & Empresa</div>
        <div class="grid">
          <div><strong>Passageiro:</strong> ${escapeHtml(ride.passenger_name)}</div>
          <div><strong>Empresa:</strong> ${escapeHtml(ride.company)}</div>
          ${ride.passenger_phone ? `<div><strong>Contato:</strong> ${escapeHtml(ride.passenger_phone)}</div>` : ""}
          ${ride.passenger_sector ? `<div><strong>Setor:</strong> ${escapeHtml(ride.passenger_sector)}</div>` : ""}
        </div>
      </div>

      <div class="box">
        <div class="box-title">2. Motorista & Veículo Designado</div>
        <div class="grid">
          <div><strong>Motorista:</strong> ${escapeHtml(ride.driver_name)}</div>
          <div><strong>Veículo / Placa:</strong> ${escapeHtml(ride.driver_vehicle)}</div>
        </div>
      </div>

      <div class="box">
        <div class="box-title">3. Trajeto Percorrido</div>
        <div style="font-size: 12px; line-height: 1.6;">
          <div><strong style="color: #15803d;">● Embarque (Origem):</strong> ${escapeHtml(ride.pickup_address)}</div>
          <div style="margin-top: 6px;"><strong style="color: #b45309;">● Desembarque (Destino):</strong> ${escapeHtml(ride.dropoff_address)}</div>
        </div>
      </div>

      <div class="box">
        <div class="box-title">4. Métricas & Faturamento</div>
        <div class="grid">
          <div><strong>Distância Percorrida:</strong> ${ride.distance_km ? `${ride.distance_km.toFixed(1)} km` : "-"}</div>
          <div><strong>Forma de Pagamento:</strong> ${escapeHtml(ride.payment_method)}</div>
          <div><strong>Status da Corrida:</strong> ${ride.status}</div>
          <div><strong>Valor da Viagem:</strong> R$ ${ride.fare_amount.toFixed(2).replace(".", ",")}</div>
        </div>
      </div>

      <div class="signatures">
        <div><div class="sig-line">Assinatura do Passageiro</div></div>
        <div><div class="sig-line">Motorista / SR Logística</div></div>
      </div>

      <div class="footer">
        SR Logística e Transporte Ltda • CNPJ 52.967.828/0001-17 • Manaus - AM
      </div>

      <script>
        window.onload = function() { setTimeout(function() { window.print(); }, 300); }
      </script>
    </body>
    </html>
  `);
  printWindow.document.close();
}

function renderReportsView() {
  const filtered = getFilteredReportRides();
  const periodLabel = getReportPeriodLabel();

  // Atualiza label do período
  const periodBadge = document.getElementById("report-period-badge");
  if (periodBadge) periodBadge.textContent = periodLabel;

  // Cálculos Consolidados Gerais
  const completed = filtered.filter((r) =>
    ["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(r.status)
  );
  const totalFare = completed.reduce((acc, r) => acc + r.fare_amount, 0);
  const totalKm = filtered.reduce((acc, r) => acc + (r.distance_km || 0), 0);
  const avgFare = completed.length > 0 ? totalFare / completed.length : 0;

  // Atualiza os KPIs no DOM
  const kpiFare = document.getElementById("kpi-report-fare");
  const kpiFareNote = document.getElementById("kpi-report-fare-note");
  const kpiRides = document.getElementById("kpi-report-rides");
  const kpiRidesNote = document.getElementById("kpi-report-rides-note");
  const kpiKm = document.getElementById("kpi-report-km");
  const kpiAvg = document.getElementById("kpi-report-avg");

  if (kpiFare) kpiFare.textContent = "R$ " + totalFare.toFixed(2).replace(".", ",");
  const reconciledCommission = completed.filter((ride) => ride.financial_status === "CONCILIADO").reduce((sum, ride) => sum + (ride.financial_commission || 0), 0);
  if (kpiFareNote) kpiFareNote.textContent = completed.length + " corridas; comissao conciliada R$ " + reconciledCommission.toFixed(2).replace(".", ",");
  if (kpiRides) kpiRides.textContent = String(filtered.length);
  if (kpiRidesNote) kpiRidesNote.textContent = `${filtered.length - completed.length} cancelamentos/pendentes`;
  if (kpiKm) kpiKm.innerHTML = `${totalKm.toFixed(1)} <small style="font-size:14px;">km</small>`;
  if (kpiAvg) kpiAvg.textContent = "R$ " + avgFare.toFixed(2).replace(".", ",");

  // ----------------------------------------------------
  // 1. Resumo Consolidado Agrupado por Passageiro
  // ----------------------------------------------------
  const passSummaryBody = document.getElementById("report-passenger-summary-body");
  if (passSummaryBody) {
    const pMap = new Map();

    // Agrupa todas as corridas do período atual por passageiro
    filtered.forEach((r) => {
      const key = r.passenger_id || r.passenger_name;
      if (!pMap.has(key)) {
        pMap.set(key, {
          id: key,
          name: r.passenger_name,
          company: r.company,
          ridesTotal: 0,
          completedCount: 0,
          totalKm: 0,
          totalFare: 0,
        });
      }
      const item = pMap.get(key);
      item.ridesTotal += 1;
      item.totalKm += (r.distance_km || 0);
      if (["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(r.status)) {
        item.completedCount += 1;
        item.totalFare += r.fare_amount;
      }
    });

    if (pMap.size === 0) {
      passSummaryBody.innerHTML = '<tr><td colspan="6" class="empty-state">Nenhum passageiro com corridas no período.</td></tr>';
    } else {
      let sumHtml = "";
      pMap.forEach((item) => {
        const isSelected = currentReportPassenger === item.id;
        sumHtml += `
          <tr style="${isSelected ? "background: var(--green-soft);" : ""}">
            <td>
              <strong style="font-size:12px;">${escapeHtml(item.name)}</strong>
              ${isSelected ? '<span class="status-badge approved" style="margin-left:6px; font-size:12px;">SELECIONADO</span>' : ""}
            </td>
            <td><span class="tag-company">${escapeHtml(item.company)}</span></td>
            <td style="text-align:center; font-weight:700;">${item.completedCount} <small style="color:var(--ink-soft); font-weight:normal;">(${item.ridesTotal} tot)</small></td>
            <td style="text-align:center; ">${item.totalKm.toFixed(1)} km</td>
            <td style="text-align:right; font-weight:800; color:var(--green);">
              R$ ${item.totalFare.toFixed(2).replace(".", ",")}
            </td>
            <td style="text-align:center;">
              ${isSelected 
                ? `<button type="button" class="btn btn-secondary" onclick="filterBySinglePassenger('ALL')" style="min-height:28px; padding:0 8px; font-size:12px;">Ver Todos</button>`
                : `<button type="button" class="btn btn-secondary" onclick="filterBySinglePassenger('${escapeHtml(item.id)}')" style="min-height:28px; padding:0 8px; font-size:12px;"><i class="fas fa-filter"></i> Filtrar</button>`
              }
            </td>
          </tr>
        `;
      });
      passSummaryBody.innerHTML = sumHtml;
    }
  }

  // ----------------------------------------------------
  // 2. Renderiza Tabela Detalhada com Todas as Informações
  // ----------------------------------------------------
  const tbody = document.getElementById("reports-table-body");
  if (!tbody) return;

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="11" class="empty-state">Nenhuma corrida encontrada para os filtros selecionados.</td></tr>';
    return;
  }

  let html = "";
  filtered.forEach((r, idx) => {
    const isComp = ["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(r.status);
    const isCanc = ["CANCELLED", "CANCELED", "CANCELADA", "REJECTED"].includes(r.status);
    const statusClass = isComp ? "approved" : isCanc ? "rejected" : "pending";
    const statusText = isComp ? "FINALIZADA" : isCanc ? "CANCELADA" : "EM ANDAMENTO";

    const dateStr = new Date(r.created_at).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

    html += `
      <tr>
        <td style="text-align:center; font-weight:bold; color:var(--ink-soft);">${idx + 1}</td>
        
        <!-- Cód. & Data -->
        <td>
          <div style="font-weight:700; color:var(--ink); font-size:12px;">${r.code}</div>
          <small style="color:var(--ink-soft); font-size:12px;">${dateStr}</small>
        </td>

        <!-- Passageiro & Empresa -->
        <td>
          <strong style="font-size:12px; display:block;">${escapeHtml(r.passenger_name)}</strong>
          <span class="tag-company" style="font-size:12px; margin-top:2px;">${escapeHtml(r.company)}</span>
          ${r.passenger_phone ? `<div style="font-size:12px; color:var(--ink-soft); margin-top:2px;"><i class="fas fa-phone"></i> ${escapeHtml(r.passenger_phone)}</div>` : ""}
        </td>

        <!-- Origem (Embarque) -->
        <td style="font-size:12px; max-width:220px;" title="${escapeHtml(r.pickup_address)}">
          <div style="display:flex; align-items:flex-start; gap:4px;">
            <span style="color:var(--green); font-size:12px; margin-top:1px;"><i class="fas fa-circle-dot"></i></span>
            <span style="overflow:hidden; text-overflow:ellipsis; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;">
              ${escapeHtml(r.pickup_address)}
            </span>
          </div>
        </td>

        <!-- Destino (Desembarque) -->
        <td style="font-size:12px; max-width:220px;" title="${escapeHtml(r.dropoff_address)}">
          <div style="display:flex; align-items:flex-start; gap:4px;">
            <span style="color:var(--amber); font-size:12px; margin-top:1px;"><i class="fas fa-location-dot"></i></span>
            <span style="overflow:hidden; text-overflow:ellipsis; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;">
              ${escapeHtml(r.dropoff_address)}
            </span>
          </div>
        </td>

        <!-- Motorista & Veículo -->
        <td>
          <strong style="font-size:12px; display:block;">${escapeHtml(r.driver_name)}</strong>
          <small style="color:var(--ink-soft); font-size:12px; display:block;">${escapeHtml(r.driver_vehicle)}</small>
        </td>

        <!-- Km / Duração -->
        <td style="text-align:center;">
          <div style="font-size:12px; font-weight:700;">${r.distance_km ? `${r.distance_km.toFixed(1)} km` : "-"}</div>
          ${r.duration_min ? `<small style="font-size:12px; color:var(--ink-soft);">${r.duration_min} min</small>` : ""}
        </td>

        <!-- Pagamento -->
        <td style="text-align:center; font-size:12px; color:var(--ink-soft);">
          <span style="background:var(--paper); padding:3px 6px; border-radius:4px; font-weight:600;">
            ${escapeHtml(r.payment_method)}
          </span>
                  <small style="display:block; margin-top:4px;">${escapeHtml(r.financial_status || "SEM LIQUIDAÇÃO")}${r.financial_commission == null ? "" : " · Comissão R$ " + r.financial_commission.toFixed(2).replace(".", ",")}</small>
</td>

        <!-- Status -->
        <td style="text-align:center;">
          <span class="status-badge ${statusClass}">${statusText}</span>
        </td>

        <!-- Valor -->
        <td style="text-align:right; font-weight:800; font-size:12.5px; color:var(--ink);">
          R$ ${r.fare_amount.toFixed(2).replace(".", ",")}
        </td>

        <!-- Ação / Ver Ficha -->
        <td style="text-align:center;">
          <button type="button" class="btn btn-secondary" onclick="openRideDetailsModal('${escapeHtml(r.id)}')" style="min-height:28px; padding:0 8px; font-size:12px;" title="Ver ficha completa da corrida">
            <i class="fas fa-eye"></i> Ver
          </button>
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = html;
}

function exportReportsPDF() {
  const filtered = getFilteredReportRides();
  if (filtered.length === 0) {
    alert("Não há viagens no filtro selecionado para gerar o relatório.");
    return;
  }

  const periodLabel = getReportPeriodLabel();
  const emissionDate = new Date().toLocaleString("pt-BR");

  const completed = filtered.filter((r) =>
    ["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(r.status)
  );
  const totalFare = completed.reduce((acc, r) => acc + r.fare_amount, 0);
  const totalKm = filtered.reduce((acc, r) => acc + (r.distance_km || 0), 0);

  const selectedPassElem = document.getElementById("report-filter-passenger");
  const isAllPassengers = currentReportPassenger === "ALL";
  const passengerFilterLabel = selectedPassElem && selectedPassElem.options[selectedPassElem.selectedIndex]
    ? selectedPassElem.options[selectedPassElem.selectedIndex].text
    : "Todos os Passageiros";

  // Consolidação por Passageiro para o PDF
  const pMap = new Map();
  filtered.forEach((r) => {
    const key = r.passenger_id || r.passenger_name;
    if (!pMap.has(key)) {
      pMap.set(key, {
        id: key,
        name: r.passenger_name,
        company: r.company,
        ridesTotal: 0,
        completedCount: 0,
        totalKm: 0,
        totalFare: 0,
      });
    }
    const item = pMap.get(key);
    item.ridesTotal += 1;
    item.totalKm += (r.distance_km || 0);
    if (["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(r.status)) {
      item.completedCount += 1;
      item.totalFare += r.fare_amount;
    }
  });

  let passengerSummaryTableHtml = "";
  if (isAllPassengers && pMap.size > 0) {
    let pRows = "";
    pMap.forEach((item) => {
      pRows += `
        <tr style="border-bottom: 1px solid #e2e8f0; font-size: 11px;">
          <td style="padding: 6px 8px;"><strong>${escapeHtml(item.name)}</strong></td>
          <td style="padding: 6px 8px; color: #64748b;">${escapeHtml(item.company)}</td>
          <td style="padding: 6px 8px; text-align: center; font-weight: bold;">${item.completedCount} / ${item.ridesTotal}</td>
          <td style="padding: 6px 8px; text-align: center;">${item.totalKm.toFixed(1)} km</td>
          <td style="padding: 6px 8px; text-align: right; font-weight: bold; color: #0f172a;">R$ ${item.totalFare.toFixed(2).replace(".", ",")}</td>
        </tr>
      `;
    });

    passengerSummaryTableHtml = `
      <div style="margin-bottom: 20px;">
        <div style="font-size: 12px; font-weight: 800; color: #0f172a; text-transform: uppercase; margin-bottom: 6px; letter-spacing: 0.05em;">
          ● Resumo Consolidado de Fechamento por Passageiro & Empresa
        </div>
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 15px;">
          <thead>
            <tr style="background: #e2e8f0;">
              <th style="padding: 6px 8px; text-align: left; font-size: 10px;">Passageiro</th>
              <th style="padding: 6px 8px; text-align: left; font-size: 10px;">Empresa Convênio</th>
              <th style="padding: 6px 8px; text-align: center; font-size: 10px;">Corridas Feitas</th>
              <th style="padding: 6px 8px; text-align: center; font-size: 10px;">Km Rodados</th>
              <th style="padding: 6px 8px; text-align: right; font-size: 10px;">Subtotal (R$)</th>
            </tr>
          </thead>
          <tbody>
            ${pRows}
          </tbody>
        </table>
      </div>
    `;
  }

  const rowsHtml = filtered.map((r, idx) => {
    const isComp = ["COMPLETED", "FINISHED", "FINALIZADA", "CONCLUIDA", "PAID"].includes(r.status);
    const isCanc = ["CANCELLED", "CANCELED", "CANCELADA", "REJECTED"].includes(r.status);
    const statusColor = isComp ? "#268269" : isCanc ? "#c4554b" : "#e5a83b";
    const statusLabel = isComp ? "Finalizada" : isCanc ? "Cancelada" : "Em Rota";

    const dateStr = new Date(r.created_at).toLocaleString("pt-BR");

    return `
      <tr style="border-bottom: 1px solid #e2e8f0; font-size: 10.5px;">
        <td style="padding: 6px 5px; text-align: center; font-weight: bold; color: #64748b;">${idx + 1}</td>
        <td style="padding: 6px 5px; white-space: nowrap; color: #334155;"><strong>${r.code}</strong><br><small>${dateStr}</small></td>
        <td style="padding: 6px 5px;"><strong>${escapeHtml(r.passenger_name)}</strong><br><small style="color:#64748b;">${escapeHtml(r.company)}</small></td>
        <td style="padding: 6px 5px; max-width: 170px;"><span style="color:#15803d; font-weight:bold;">● </span>${escapeHtml(r.pickup_address)}</td>
        <td style="padding: 6px 5px; max-width: 170px;"><span style="color:#b45309; font-weight:bold;">● </span>${escapeHtml(r.dropoff_address)}</td>
        <td style="padding: 6px 5px;"><strong>${escapeHtml(r.driver_name)}</strong><br><small style="color:#64748b;">${escapeHtml(r.driver_vehicle)}</small></td>
        <td style="padding: 6px 5px; text-align: center;">${r.distance_km ? `${r.distance_km.toFixed(1)} km` : "-"}</td>
        <td style="padding: 6px 5px; text-align: center; font-size: 9.5px;">${escapeHtml(r.payment_method)}</td>
        <td style="padding: 6px 5px; text-align: center;">
          <span style="display: inline-block; padding: 2px 5px; border-radius: 4px; font-weight: 700; font-size: 9.5px; background: ${statusColor}18; color: ${statusColor};">
            ${statusLabel}
          </span>
        </td>
        <td style="padding: 6px 5px; text-align: right; font-weight: bold; color: #0f172a;">R$ ${r.fare_amount.toFixed(2).replace(".", ",")}</td>
      </tr>
    `;
  }).join("");

  const printWindow = window.open("", "_blank", "width=1000,height=800");
  if (!printWindow) {
    alert("Por favor, permita pop-ups no navegador para gerar o PDF.");
    return;
  }

  printWindow.document.write(`
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
      <meta charset="UTF-8">
      <title>Relatório de Faturamento Consolidado - SR Logística</title>
      <style>
        @page { size: A4 landscape; margin: 10mm; }
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 0; padding: 15px; }
        .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 15px; }
        .title { font-size: 20px; font-weight: 900; color: #0f172a; }
        .subtitle { font-size: 11px; color: #64748b; font-weight: 600; margin-top: 2px; }
        .doc-badge { background: #f8fafc; border: 1px solid #cbd5e1; padding: 6px 12px; border-radius: 8px; text-align: right; }
        .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
        .box { background: #f8fafc; border: 1px solid #cbd5e1; padding: 10px; text-align: center; border-radius: 8px; }
        .box .val { font-size: 16px; font-weight: 900; color: #0f172a; margin-top: 2px; }
        .box .lbl { font-size: 10px; font-weight: 700; color: #64748b; text-transform: uppercase; }
        .box.highlight { background: #0f172a; color: #fff; }
        .box.highlight .val { color: #38bdf8; }
        .box.highlight .lbl { color: #94a3b8; }
        table { width: 100%; border-collapse: collapse; }
        th { background: #f1f5f9; text-align: left; padding: 8px 5px; font-size: 10px; text-transform: uppercase; border-bottom: 2px solid #cbd5e1; }
        .signatures { margin-top: 30px; display: grid; grid-template-columns: 1fr 1fr; gap: 50px; text-align: center; font-size: 11px; color: #475569; }
        .sig-line { border-top: 1px solid #94a3b8; padding-top: 6px; font-weight: 600; }
        .footer { margin-top: 25px; text-align: center; font-size: 10px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 8px; }
        @media print { body { padding: 0; } }
      </style>
    </head>
    <body>
      <div class="header">
        <div>
          <div class="title">SR LOGÍSTICA & TRANSPORTE CORPORATIVO</div>
          <div class="subtitle">Extrato Oficial de Fechamento de Faturamento e Corridas</div>
        </div>
        <div class="doc-badge">
          <div style="font-size: 10px; font-weight: 700; color: #64748b; text-transform: uppercase;">Período do Fechamento</div>
          <div style="font-size: 12px; font-weight: 800; color: #0f172a;">${periodLabel}</div>
          <div style="font-size: 9.5px; color: #94a3b8; margin-top: 2px;">Emissão: ${emissionDate}</div>
        </div>
      </div>

      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:8px 14px; margin-bottom:14px; font-size:11.5px;">
        <strong>Escopo do Relatório:</strong> ${escapeHtml(passengerFilterLabel)} (${pMap.size} passageiro(s) atendido(s))
      </div>

      <div class="grid">
        <div class="box">
          <div class="lbl">Viagens no Período</div>
          <div class="val">${filtered.length}</div>
        </div>
        <div class="box">
          <div class="lbl">Corridas Concluídas</div>
          <div class="val" style="color:#268269;">${completed.length}</div>
        </div>
        <div class="box">
          <div class="lbl">Quilometragem Total</div>
          <div class="val">${totalKm.toFixed(1)} km</div>
        </div>
        <div class="box highlight">
          <div class="lbl">Faturamento Bruto Total</div>
          <div class="val">R$ ${totalFare.toFixed(2).replace(".", ",")}</div>
        </div>
      </div>

      ${passengerSummaryTableHtml}

      <div style="font-size: 12px; font-weight: 800; color: #0f172a; text-transform: uppercase; margin-bottom: 6px; letter-spacing: 0.05em;">
        ● Detalhamento Individual de Cada Corrida Realizada
      </div>
      <table>
        <thead>
          <tr>
            <th style="width:25px; text-align:center;">#</th>
            <th>Cód. / Data</th>
            <th>Passageiro / Empresa</th>
            <th>Origem (Embarque)</th>
            <th>Destino (Desembarque)</th>
            <th>Motorista & Veículo</th>
            <th style="text-align:center;">Km</th>
            <th style="text-align:center;">Pagamento</th>
            <th style="text-align:center;">Status</th>
            <th style="text-align:right;">Valor</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>

      <div class="signatures">
        <div><div class="sig-line">SR Logística & Transporte - Gestão Operacional</div></div>
        <div><div class="sig-line">Aprovação da Empresa Contratante / Financeiro</div></div>
      </div>

      <div class="footer">
        SR Logística e Transporte Ltda • CNPJ 52.967.828/0001-17 • Manaus - AM • Plataforma de Gestão Corporativa
      </div>

      <script>
        window.onload = function() {
          setTimeout(function() { window.print(); }, 350);
        }
      </script>
    </body>
    </html>
  `);
  printWindow.document.close();
}

function exportReportsCSV() {
  const filtered = getFilteredReportRides();
  if (filtered.length === 0) {
    alert("Não há dados no período selecionado para exportar.");
    return;
  }

  const headers = [
    "Codigo_Corrida",
    "Data_Hora",
    "Passageiro",
    "Empresa",
    "Telefone_Passageiro",
    "Endereco_Origem",
    "Endereco_Destino",
    "Motorista",
    "Veiculo_Placa",
    "Distancia_KM",
    "Duracao_Min",
    "Forma_Pagamento",
    "Final_Method_017",
    "Confirmation_017",
    "Commission_Reconciled_R$",
    "Net_Reconciled_R$",
    "Reconciliation_017",
    "Status",
    "Valor_R$",
  ];

  const rows = filtered.map((r) => [
    `"${r.code}"`,
    `"${new Date(r.created_at).toLocaleString("pt-BR")}"`,
    `"${(r.passenger_name || "").replace(/"/g, '""')}"`,
    `"${(r.company || "").replace(/"/g, '""')}"`,
    `"${(r.passenger_phone || "").replace(/"/g, '""')}"`,
    `"${(r.pickup_address || "").replace(/"/g, '""')}"`,
    `"${(r.dropoff_address || "").replace(/"/g, '""')}"`,
    `"${(r.driver_name || "").replace(/"/g, '""')}"`,
    `"${(r.driver_vehicle || "").replace(/"/g, '""')}"`,
    `"${r.distance_km ? r.distance_km.toFixed(1) : 0}"`,
    `"${r.duration_min || 0}"`,
    `"${r.payment_method || ""}"`,
    `"${r.final_payment_method || ""}"`,
    `"${r.financial_confirmation || ""}"`,
    `"${r.financial_commission == null ? "" : r.financial_commission.toFixed(2).replace(".", ",")}"`,
    `"${r.financial_net == null ? "" : r.financial_net.toFixed(2).replace(".", ",")}"`,
    `"${r.financial_status || ""}"`,
    `"${r.status}"`,
    `"${r.fare_amount.toFixed(2).replace(".", ",")}"`,
  ]);

  const csvContent = "\uFEFF" + [headers.join(";"), ...rows.map((e) => e.join(";"))].join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `relatorio_corridas_completo_sr_${currentReportPeriod.toLowerCase()}_${Date.now()}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ==============================================================================
// CENTRAL DE DESPACHO INTELIGENTE, AGENDAMENTO OPERACIONAL E MAPA DE FROTA
// ==============================================================================

let currentDispatchStatus = "ACTIVE";
let dispatchSearchQuery = "";
let dispatchRidesCache = [];
let selectedDispatchRideId = null;
let selectedDriverIdForDispatch = null;
let currentDispatchMode = "MANUAL";
let dispatchMap = null;
let dispatchMapMarkers = [];

// Coordenadas centrais de Manaus / AM
const MANAUS_CENTER_COORDS = { lat: -3.119028, lng: -60.021731 };

/**
 * Cálculo preciso de distância geodésica pela fórmula de Haversine
 */
function calculateHaversineDistance(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
  const numLat1 = Number(lat1);
  const numLon1 = Number(lon1);
  const numLat2 = Number(lat2);
  const numLon2 = Number(lon2);
  if (isNaN(numLat1) || isNaN(numLon1) || isNaN(numLat2) || isNaN(numLon2)) return null;

  const R = 6371; // Raio médio da Terra em km
  const dLat = ((numLat2 - numLat1) * Math.PI) / 180;
  const dLon = ((numLon2 - numLon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((numLat1 * Math.PI) / 180) *
      Math.cos((numLat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Estimativa de tempo de chegada (ETA) baseada na malha viária urbana de Manaus
 */
function calculateETA(straightDistanceKm) {
  if (straightDistanceKm == null) return null;
  // Fator empírico urbano: malha viária ~ 1.32x da linha reta, velocidade média ~ 26 km/h
  const estimatedRouteKm = straightDistanceKm * 1.32;
  const travelMinutes = Math.round((estimatedRouteKm / 26) * 60) + 2;
  return {
    routeKm: estimatedRouteKm,
    minutes: Math.max(3, travelMinutes),
  };
}

/**
 * Inicialização e ligação de eventos da Central de Despacho
 */
function setupDispatchModule() {
  // Tabs de Status
  const statusTabs = document.querySelectorAll("#dispatch-status-tabs .tab");
  statusTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      statusTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      currentDispatchStatus = tab.getAttribute("data-dispatch-status") || "ACTIVE";
      renderDispatchBoard();
    });
  });

  // Campo de Busca
  const searchInput = document.getElementById("dispatch-search-input");
  searchInput?.addEventListener("input", (e) => {
    dispatchSearchQuery = e.target.value.toLowerCase().trim();
    renderDispatchBoard();
  });

  // Botão de Alternar Mapa
  const toggleMapBtn = document.getElementById("btn-toggle-dispatch-map");
  const mapContainer = document.getElementById("dispatch-map-container");
  const toggleMapText = document.getElementById("btn-toggle-map-text");
  toggleMapBtn?.addEventListener("click", () => {
    if (!mapContainer) return;
    const isHidden = mapContainer.classList.contains("hidden");
    if (isHidden) {
      mapContainer.classList.remove("hidden");
      if (toggleMapText) toggleMapText.textContent = "Ocultar Mapa";
      setTimeout(() => {
        initOrUpdateDispatchMap();
        if (dispatchMap) dispatchMap.invalidateSize();
      }, 150);
      setTimeout(() => {
        if (dispatchMap) dispatchMap.invalidateSize();
      }, 400);
    } else {
      mapContainer.classList.add("hidden");
      if (toggleMapText) toggleMapText.textContent = "Ver Mapa da Frota";
    }
  });

  // Botão de Atualização
  const refreshBtn = document.getElementById("btn-refresh-dispatch");
  refreshBtn?.addEventListener("click", () => {
    refreshBtn.innerHTML = '<i class="fas fa-rotate fa-spin"></i> Atualizando...';
    loadDispatchRides().finally(() => {
      refreshBtn.innerHTML = '<i class="fas fa-rotate"></i> Atualizar';
    });
  });

  // Modal de Despacho e Atribuição
  const assignModal = document.getElementById("dispatch-assign-modal");
  const closeAssignModalBtn = document.getElementById("close-dispatch-assign-modal");
  const cancelAssignBtn = document.getElementById("btn-cancel-dispatch-assign");
  const confirmAssignBtn = document.getElementById("btn-confirm-dispatch-assign");

  const closeAssignModal = () => {
    assignModal?.classList.add("hidden");
    selectedDispatchRideId = null;
    selectedDriverIdForDispatch = null;
  };

  closeAssignModalBtn?.addEventListener("click", closeAssignModal);
  cancelAssignBtn?.addEventListener("click", closeAssignModal);
  assignModal?.addEventListener("click", (e) => {
    if (e.target === assignModal) closeAssignModal();
  });

  // Tabs de Modalidade no Modal
  const modeTabs = document.querySelectorAll("#dispatch-mode-tabs .tab");
  const scheduleFieldWrap = document.getElementById("dispatch-schedule-field-wrap");
  modeTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      modeTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      currentDispatchMode = tab.getAttribute("data-mode") || "MANUAL";

      if (currentDispatchMode === "SCHEDULED") {
        scheduleFieldWrap?.classList.remove("hidden");
      } else {
        scheduleFieldWrap?.classList.add("hidden");
      }

      if (currentDispatchMode === "AUTO") {
        autoSelectClosestDriver();
      }
    });
  });

  // Busca de Motorista no Modal
  const driverSearchInput = document.getElementById("dispatch-driver-search");
  driverSearchInput?.addEventListener("input", () => {
    filterDriversInDispatchModal();
  });

  // Confirmar Despacho / Atribuição
  confirmAssignBtn?.addEventListener("click", () => {
    confirmDispatchAssignment();
  });

  // Modal de Nova Corrida / Agendamento
  const newRideModal = document.getElementById("new-dispatch-ride-modal");
  const openNewRideBtn = document.getElementById("btn-open-new-dispatch");
  const closeNewRideBtn = document.getElementById("close-new-dispatch-modal");
  const cancelNewRideBtn = document.getElementById("btn-cancel-new-dispatch");
  const newRideForm = document.getElementById("new-dispatch-form");
  const newRideTypeSelect = document.getElementById("new-ride-type");
  const newRideDatetimeWrap = document.getElementById("new-ride-datetime-wrap");

  const closeNewRideModal = () => {
    newRideModal?.classList.add("hidden");
    newRideForm?.reset();
  };

  openNewRideBtn?.addEventListener("click", () => {
    openNewDispatchModal();
  });

  closeNewRideBtn?.addEventListener("click", closeNewRideModal);
  cancelNewRideBtn?.addEventListener("click", closeNewRideModal);
  newRideModal?.addEventListener("click", (e) => {
    if (e.target === newRideModal) closeNewRideModal();
  });

  newRideTypeSelect?.addEventListener("change", (e) => {
    if (e.target.value === "SCHEDULED") {
      newRideDatetimeWrap?.classList.remove("hidden");
      document.getElementById("new-ride-datetime")?.setAttribute("required", "required");
    } else {
      newRideDatetimeWrap?.classList.add("hidden");
      document.getElementById("new-ride-datetime")?.removeAttribute("required");
    }
  });

  newRideForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    submitNewDispatchRide();
  });
}

/**
 * Carrega corridas e estado operacional de despacho
 */
async function loadDispatchRides() {
  const container = document.getElementById("dispatch-board-container");
  if (container && dispatchRidesCache.length === 0) {
    container.innerHTML = '<p class="loading-state"><i class="fas fa-spinner fa-spin"></i> Sincronizando Central de Despacho...</p>';
  }

  // Garante que a lista de motoristas e passageiros esteja carregada
  if (motoristasCache.length === 0 && typeof loadMotoristas === "function") {
    await loadMotoristas();
  }
  if (passageirosCache.length === 0 && typeof loadPassageiros === "function") {
    await loadPassageiros();
  }

  try {
    let raw = [];
    if (supabaseClient) {
      const { data: ridesData, error: ridesErr } = await supabaseClient
        .from("rides")
        .select("*")
        .order("created_at", { ascending: false });

      if (!ridesErr && ridesData && ridesData.length > 0) {
        raw = ridesData;
      } else {
        const { data: corridasData } = await supabaseClient
          .from("corridas")
          .select("*")
          .order("created_at", { ascending: false });
        raw = corridasData || [];
      }
    }

    // Mapeamento de apoio
    const driverMap = {};
    motoristasCache.forEach((m) => {
      const vehicleDesc = [
        m.marca_veiculo,
        m.modelo_veiculo,
        m.cor_veiculo ? `(${m.cor_veiculo})` : "",
        m.placa_veiculo ? `• Placa: ${m.placa_veiculo}` : "",
      ]
        .filter(Boolean)
        .join(" ");

      driverMap[m.id] = {
        id: m.id,
        name: m.nome_social || m.nome || m.nome_completo || "Motorista SR",
        phone: m.telefone || m.whatsapp || "",
        vehicle: vehicleDesc || "Veículo SR Padrão",
        plate: m.placa_veiculo || "—",
        category: m.categoria || null,
        status: m.status || "Pendente",
        is_online: m.is_online === true && m.work_status === "ONLINE" && m.status_operacional === "DISPONIVEL",
        latitude: m.latitude || m.lat || null,
        longitude: m.longitude || m.lng || null,
        last_location_at: m.last_location_at || null,
        work_status: m.work_status || "AVAILABLE",
      };
    });

    const passMap = {};
    passageirosCache.forEach((p) => {
      passMap[p.id] = {
        name: p.nome_social || p.nome || p.nome_completo || "Passageiro",
        company: p.empresa || p.company || p.empresa_cliente || "SR Convênio",
        phone: p.telefone || p.whatsapp || "",
        email: p.email || "",
      };
    });

    dispatchRidesCache = raw.map((r) => {
      const pInfo = passMap[r.passenger_id] || {};
      const dInfo = driverMap[r.driver_id || r.motorista_id] || {};

      const pickupLat = r.pickup_lat ?? r.pickup_latitude ?? null;
      const pickupLng = r.pickup_lng ?? r.pickup_longitude ?? null;
      const dropoffLat = r.dropoff_lat ?? r.dropoff_latitude ?? null;
      const dropoffLng = r.dropoff_lng ?? r.dropoff_longitude ?? null;

      return {
        id: r.id,
        code: `#SR-${String(r.id).replace(/-/g, "").slice(0, 6).toUpperCase()}`,
        created_at: r.created_at || new Date().toISOString(),
        scheduled_for: r.scheduled_for || null,
        dispatch_notes: r.dispatch_notes || "",
        service_category: r.service_category || "",
        dispatch_status: r.dispatch_status,
        dispatch_mode: r.dispatch_mode || "MANUAL",
        reassignment_reason: r.reassignment_reason || null,
        passenger_id: r.passenger_id,
        passenger_name: r.passenger_name || pInfo.name || "Passageiro SR",
        company: r.company || pInfo.company || "SR Convênio",
        passenger_phone: r.passenger_phone || pInfo.phone || "",
        pickup_address: r.pickup_address || "Endereço não informado",
        pickup_lat: pickupLat,
        pickup_lng: pickupLng,
        dropoff_address: r.dropoff_address || "Endereço não informado",
        dropoff_lat: dropoffLat,
        dropoff_lng: dropoffLng,
        fare_amount: Number(r.fare_amount || r.valor) || 0,
        distance_km: Number(r.distance_km || r.distancia_km) || 0,
        status: String(r.status || "SEARCHING").toUpperCase(),
        payment_method: r.payment_method || null,
        driver_id: r.driver_id || r.motorista_id || null,
        driver_name: r.driver_name || dInfo.name || null,
        driver_phone: r.driver_phone || dInfo.phone || null,
        driver_vehicle: r.driver_vehicle || dInfo.vehicle || null,
        driver_info: dInfo.id ? dInfo : null,
      };
    });
  } catch (err) {
    console.error("Erro ao carregar corridas na Central de Despacho:", err);
  }

  updateDispatchMetrics();
  renderDispatchBoard();
  initOrUpdateDispatchMap();
  loadDispatchHealth().catch(() => {});
}

/**
 * Atualiza os 4 contadores de KPIs da Central de Despacho
 */
function isPendingAssignment(r) {
  return r.status === "SEARCHING" && Boolean(r.driver_id) && r.dispatch_status === "ASSIGNED_PENDING_CONFIRMATION";
}

// Expiração automática (pg_cron): avisa quando a rotina parou, falhou ou há reserva vencida sem devolução.
async function loadDispatchHealth() {
  const el = document.getElementById("dispatch-health");
  if (!el || !supabaseClient) return;
  const { data, error } = await supabaseClient.rpc("admin_dispatch_health");
  const late = !(Date.now() - Date.parse(data?.last_success) < 10 * 60000);
  const ok = !error && data && data.active === true && !late && !data.overdue && !data.failures_24h;
  el.style.color = ok ? "var(--ink-soft)" : "#b91c1c";
  el.textContent = error || !data
    ? "Expiração automática: estado não confirmado."
    : ok
      ? `Expiração automática ativa. Última execução às ${new Date(data.last_success).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`
      : `Atenção na expiração automática: ${[
          data.active !== true && "rotina desativada",
          late && "sem execução recente",
          data.failures_24h && `${data.failures_24h} falha(s) em 24 h`,
          data.overdue && `${data.overdue} reserva(s) vencida(s)`,
        ].filter(Boolean).join(", ")}.`;
}

const DISPATCH_EVENT_LABELS = {
  ASSIGNED: "Atribuída", REASSIGNED: "Reatribuída", CONFIRMED: "Confirmada", ACCEPTED: "Aceita pelo motorista",
  REJECTED: "Recusada pelo motorista", EXPIRED: "Expirou sem resposta", CANCELLED: "Cancelada", RESCHEDULED: "Horário alterado",
};

async function loadDispatchHistory(rideId) {
  const el = document.getElementById("dispatch-history");
  if (!el || !supabaseClient) return;
  el.textContent = "Carregando histórico...";
  const { data, error } = await supabaseClient.from("ride_dispatch_events")
    .select("event,driver_id,previous_driver_id,reason,created_at").eq("ride_id", rideId).order("id");
  if (selectedDispatchRideId !== rideId) return;
  if (error) { el.textContent = "Histórico indisponível."; return; }
  const name = (id) => {
    const d = motoristasCache.find((m) => m.id === id);
    return d ? d.nome_social || d.nome || d.nome_completo || "Motorista" : "";
  };
  el.innerHTML = data.length
    ? data.map((e) => `<div>${new Date(e.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}: <strong>${DISPATCH_EVENT_LABELS[e.event] || escapeHTML(e.event)}</strong>${
        name(e.driver_id || e.previous_driver_id) ? ` (${escapeHTML(name(e.driver_id || e.previous_driver_id))})` : ""}${
        e.reason ? `. Motivo: ${escapeHTML(e.reason)}` : ""}</div>`).join("")
    : "Nenhuma movimentação registrada desde 23/12/2026.";
}

function updateDispatchMetrics() {
  const searchingCount = dispatchRidesCache.filter((r) =>
    ["SEARCHING", "PENDENTE"].includes(r.status) && !isPendingAssignment(r)
  ).length;

  const assignedCount = dispatchRidesCache.filter((r) =>
    ["ACCEPTED", "ACEITA", "ASSIGNED", "ARRIVED"].includes(r.status) || isPendingAssignment(r)
  ).length;

  const activeCount = dispatchRidesCache.filter((r) =>
    ["IN_PROGRESS", "EM_ANDAMENTO"].includes(r.status)
  ).length;

  const scheduledCount = dispatchRidesCache.filter(
    (r) => r.scheduled_for && !["COMPLETED", "FINALIZADA", "CANCELLED", "CANCELADA"].includes(r.status)
  ).length;

  const kpiSearching = document.getElementById("kpi-dispatch-searching");
  const kpiAssigned = document.getElementById("kpi-dispatch-assigned");
  const kpiActive = document.getElementById("kpi-dispatch-active");
  const kpiScheduled = document.getElementById("kpi-dispatch-scheduled");
  const navBadge = document.getElementById("nav-dispatch-active-count");

  if (kpiSearching) kpiSearching.textContent = String(searchingCount);
  if (kpiAssigned) kpiAssigned.textContent = String(assignedCount);
  if (kpiActive) kpiActive.textContent = String(activeCount);
  if (kpiScheduled) kpiScheduled.textContent = String(scheduledCount);

  const totalActiveOps = searchingCount + assignedCount + activeCount;
  if (navBadge) {
    navBadge.textContent = String(totalActiveOps);
    navBadge.style.display = totalActiveOps > 0 ? "inline-block" : "none";
  }
}

/**
 * Renderiza o mural operacional de cards de despacho
 */
function renderDispatchBoard() {
  const container = document.getElementById("dispatch-board-container");
  if (!container) return;

  let filtered = dispatchRidesCache;

  // Filtro por Tab de Status
  if (currentDispatchStatus === "ACTIVE") {
    filtered = filtered.filter(
      (r) =>
        ["SEARCHING", "PENDENTE", "ACCEPTED", "ACEITA", "ASSIGNED", "ARRIVED", "IN_PROGRESS", "EM_ANDAMENTO"].includes(
          r.status
        )
    );
  } else if (currentDispatchStatus === "SEARCHING") {
    filtered = filtered.filter((r) => ["SEARCHING", "PENDENTE"].includes(r.status) && !isPendingAssignment(r));
  } else if (currentDispatchStatus === "ASSIGNED") {
    filtered = filtered.filter((r) =>
      ["ACCEPTED", "ACEITA", "ASSIGNED", "ARRIVED"].includes(r.status) || isPendingAssignment(r)
    );
  } else if (currentDispatchStatus === "SCHEDULED") {
    filtered = filtered.filter((r) => r.scheduled_for != null);
  }

  // Filtro de Busca Textual
  if (dispatchSearchQuery) {
    filtered = filtered.filter((r) => {
      const target = [
        r.code,
        r.passenger_name,
        r.company,
        r.driver_name,
        r.pickup_address,
        r.dropoff_address,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return target.includes(dispatchSearchQuery);
    });
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 40px 20px; background: var(--surface); border: 1px dashed var(--line); border-radius: 12px;">
        <i class="fas fa-route" style="font-size: 32px; color: var(--muted); margin-bottom: 12px; display: block;"></i>
        <strong style="font-size: 15px; color: var(--ink);">Nenhuma corrida operacional nesta visualização</strong>
        <p style="font-size: 12px; color: var(--ink-soft); margin-top: 4px;">Clique em "+ Novo Despacho / Agendamento" para lançar um atendimento manual ou corporativo.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .map((r) => {
      const isPending = isPendingAssignment(r);
      const isSearching = ["SEARCHING", "PENDENTE"].includes(r.status) && !isPending;
      const isTerminal = ["COMPLETED", "FINALIZADA", "CANCELLED", "CANCELADA"].includes(r.status);
      const isArrived = r.status === "ARRIVED" || r.status === "CHEGOU" || r.status === "NO_LOCAL";
      const isAssigned = ["ACCEPTED", "ACEITA", "ASSIGNED"].includes(r.status);
      const isInProgress = ["IN_PROGRESS", "EM_ANDAMENTO", "EM_VIAGEM"].includes(r.status);
      const isScheduled = Boolean(r.scheduled_for);

      let statusBadgeHtml = "";
      if (isPending) {
        statusBadgeHtml = `<span class="status-badge pending"><i class="fas fa-hourglass-half"></i> AGUARDANDO MOTORISTA</span>`;
      } else if (isSearching && r.dispatch_status === "EXPIRED") {
        statusBadgeHtml = `<span class="status-badge" style="background:var(--red-soft); color:var(--red); border:1px solid var(--line);"><i class="fas fa-clock-rotate-left"></i> SEM RESPOSTA: REDESPACHAR</span>`;
      } else if (isSearching && r.dispatch_status === "REJECTED_BY_DRIVER") {
        statusBadgeHtml = `<span class="status-badge" style="background:var(--red-soft); color:var(--red); border:1px solid var(--line);"><i class="fas fa-user-xmark"></i> RECUSADA: REDESPACHAR</span>`;
      } else if (isSearching && Date.parse(r.scheduled_for) > Date.now() + 600000) {
        statusBadgeHtml = `<span class="status-badge" style="background:var(--blue-soft); color:var(--blue); border:1px solid #c7d2fe;"><i class="fas fa-calendar"></i> AGENDADA SEM MOTORISTA</span>`;
      } else if (isSearching) {
        statusBadgeHtml = `<span class="status-badge pending" style="animation: pulseBadge 1.8s infinite;"><i class="fas fa-spinner fa-spin"></i> EM BUSCA</span>`;
      } else if (isArrived) {
        statusBadgeHtml = `<span class="status-badge" style="background:var(--amber-soft); color:var(--amber-ink); border:1px solid var(--line);"><i class="fas fa-map-pin"></i> NO LOCAL DE EMBARQUE</span>`;
      } else if (isScheduled && isAssigned) {
        statusBadgeHtml = `<span class="status-badge" style="background:var(--blue-soft); color:var(--blue); border:1px solid #c7d2fe;"><i class="fas fa-calendar-check"></i> AGENDADA (${new Date(r.scheduled_for).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })})</span>`;
      } else if (isAssigned) {
        statusBadgeHtml = `<span class="status-badge" style="background:var(--green-soft); color:var(--green); border:1px solid var(--line);"><i class="fas fa-car-side"></i> ATRIBUÍDA</span>`;
      } else if (isInProgress) {
        statusBadgeHtml = `<span class="status-badge approved"><i class="fas fa-location-arrow"></i> EM VIAGEM</span>`;
      } else {
        statusBadgeHtml = `<span class="status-badge">${r.status}</span>`;
      }

      const driverBox = r.driver_name
        ? `
        <div class="driver-assigned-box">
          <div style="width:36px; height:36px; border-radius:50%; background:var(--green); color:#fff; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:14px;">
            <i class="fas fa-user-check"></i>
          </div>
          <div style="flex:1; min-width:0;">
            <strong style="font-size:12.5px; color:var(--green); display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHTML(r.driver_name)}</strong>
            <span style="font-size:12px; color:var(--green);">${escapeHTML(r.driver_vehicle || "Veículo Homologado")}</span>
          </div>
          <span style="font-size:12px; background:#dcfce7; color:var(--green); font-weight:800; padding:2px 6px; border-radius:4px; ">${escapeHTML(r.dispatch_mode || "Manual")}</span>
        </div>
      `
        : isTerminal ? "" : `
        <div class="driver-unassigned-box">
          <span><i class="fas fa-triangle-exclamation"></i> Nenhum motorista atribuído</span>
          <button type="button" class="btn btn-primary btn-assign-trigger" data-ride-id="${r.id}" style="padding:4px 10px; font-size:12px; width:auto;">
            <i class="fas fa-bolt"></i> Despachar
          </button>
        </div>
      `;

      return `
        <article class="dispatch-card" data-card-ride-id="${r.id}">
          <div class="dispatch-card-header">
            <div>
              <span class="dispatch-code">${r.code}</span>
              <div style="font-size:12px; color:var(--ink-soft); margin-top:2px;">
                ${r.scheduled_for ? `<i class="fas fa-clock" style="color:var(--blue);"></i> Agendado para: <strong>${new Date(r.scheduled_for).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</strong>` : `Criada há ${getTimeAgoString(r.created_at)}`}
              </div>
              ${r.service_category ? `<div style="font-size:12px; color:var(--ink-soft);">Categoria: ${{ POPULAR: "SR Pop", CONFORT: "SR Confort", EXECUTIVO: "SR Executivo" }[r.service_category] || escapeHTML(r.service_category)}</div>` : ""}
              ${r.dispatch_notes ? `<div style="font-size:12px; margin-top:4px;"><strong>Observação:</strong> ${escapeHTML(r.dispatch_notes)}</div>` : ""}
            </div>
            ${statusBadgeHtml}
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="font-size:13px; color:var(--ink);">${escapeHTML(r.passenger_name)}</strong>
              <span style="font-size:12px; font-weight:700; color:var(--green);">${escapeHTML(r.company)}</span>
            </div>
            <span style="font-size:12px; color:var(--ink-soft);">${escapeHTML(r.passenger_phone || "Sem telefone cadastrado")}</span>
          </div>

          <div class="dispatch-route">
            <div class="route-point">
              <i class="fas fa-circle-dot route-dot-origin"></i>
              <div>
                <strong style="font-size:12px; color:var(--ink-soft); display:block;">Embarque</strong>
                <span>${escapeHTML(r.pickup_address)}</span>
              </div>
            </div>
            <div class="route-point">
              <i class="fas fa-location-dot route-dot-dest"></i>
              <div>
                <strong style="font-size:12px; color:var(--ink-soft); display:block;">Desembarque</strong>
                <span>${escapeHTML(r.dropoff_address)}</span>
              </div>
            </div>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; font-size:12px; border-top:1px dashed var(--line); padding-top:8px;">
            <span>Tarifa: <strong style="color:var(--green);">R$ ${r.fare_amount.toFixed(2).replace(".", ",")}</strong></span>
            <span>Distância: <strong>${r.distance_km ? r.distance_km.toFixed(1) + " km" : "—"}</strong></span>
            <span style="font-size:12px; background:var(--bg-soft); padding:2px 6px; border-radius:4px;">${escapeHTML(r.payment_method)}</span>
          </div>

          ${driverBox}

          <div style="display:flex; gap:8px; margin-top:4px;">
            ${
              isSearching
                ? `
              <button type="button" class="btn btn-primary btn-assign-trigger" data-ride-id="${r.id}" style="flex:1; padding:7px 10px; font-size:12px; justify-content:center;">
                <i class="fas fa-user-plus"></i> Selecionar Motorista
              </button>
              <button type="button" class="btn btn-secondary btn-auto-assign-trigger" data-ride-id="${r.id}" title="Distribuição Automática por Proximidade" style="padding:7px 12px; font-size:12px;">
                <i class="fas fa-bolt" style="color:var(--amber);"></i> Auto
              </button>
            `
                : isTerminal || isArrived || isInProgress ? "" : `
              <button type="button" class="btn btn-secondary btn-reassign-trigger" data-ride-id="${r.id}" style="flex:1; padding:7px 10px; font-size:12px; justify-content:center;">
                <i class="fas fa-arrows-rotate"></i> Reatribuir / Trocar
              </button>
            `
            }
            <button type="button" class="btn btn-secondary btn-center-map" data-ride-id="${r.id}" title="Localizar no Mapa" style="padding:7px 12px; font-size:12px;">
              <i class="fas fa-crosshairs"></i>
            </button>
          </div>
        </article>
      `;
    })
    .join("");

  // Liga eventos dos botões dos cards
  container.querySelectorAll(".btn-assign-trigger, .btn-reassign-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rideId = btn.getAttribute("data-ride-id");
      openDispatchAssignModal(rideId);
    });
  });

  container.querySelectorAll(".btn-auto-assign-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rideId = btn.getAttribute("data-ride-id");
      openDispatchAssignModal(rideId, "AUTO");
    });
  });

  container.querySelectorAll(".btn-center-map").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rideId = btn.getAttribute("data-ride-id");
      centerMapOnRide(rideId);
    });
  });
}

function getTimeAgoString(dateStr) {
  if (!dateStr) return "poucos instantes";
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "menos de 1 min";
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/**
 * Inicialização e renderização do mapa operacional com Leaflet
 */
function initOrUpdateDispatchMap() {
  const mapElement = document.getElementById("dispatch-map");
  if (!mapElement || typeof L === "undefined") return;

  if (!dispatchMap) {
    try {
      dispatchMap = L.map("dispatch-map").setView(
        [MANAUS_CENTER_COORDS.lat, MANAUS_CENTER_COORDS.lng],
        12
      );

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(dispatchMap);
    } catch (e) {
      console.warn("Aviso ao inicializar Leaflet map:", e);
      return;
    }
  }

  // Remove marcadores anteriores
  dispatchMapMarkers.forEach((m) => dispatchMap.removeLayer(m));
  dispatchMapMarkers = [];

  // Marcadores dos Motoristas Aprovados
  motoristasCache.forEach((d) => {
    const lat = Number(d.latitude || d.lat);
    const lng = Number(d.longitude || d.lng);
    if (!lat || !lng || isNaN(lat) || isNaN(lng)) return;

    const isOnline = d.is_online === true && d.work_status === "ONLINE" && d.status_operacional === "DISPONIVEL";
    const driverName = d.nome_social || d.nome || d.nome_completo || "Motorista SR";
    const vehicleDesc = `${d.modelo_veiculo || "Veículo"} (${d.placa_veiculo || "SR"})`;

    const customIcon = L.divIcon({
      className: "driver-map-pin",
      html: `<div style="background:${isOnline ? "#10b981" : "#64748b"}; color:#fff; width:30px; height:30px; border-radius:50%; display:flex; align-items:center; justify-content:center; box-shadow:0 2px 6px rgba(0,0,0,0.3); border:2px solid #fff;"><i class="fas fa-car" style="font-size:12px;"></i></div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });

    const marker = L.marker([lat, lng], { icon: customIcon }).addTo(dispatchMap);
    marker.bindPopup(`
      <div style="font-family:'Manrope', sans-serif; font-size:12px; line-height:1.4;">
        <strong style="color:var(--ink); font-size:13px;">${escapeHTML(driverName)}</strong>
        <div style="color:var(--ink-soft); font-size:12px;">${escapeHTML(vehicleDesc)}</div>
        <div style="margin-top:4px;">
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${isOnline ? "#10b981" : "#94a3b8"}; margin-right:4px;"></span>
          ${isOnline ? "Online e Disponível" : "Offline / Última posição"}
        </div>
      </div>
    `);
    dispatchMapMarkers.push(marker);
  });

  // Marcadores das Corridas Ativas
  dispatchRidesCache
    .filter((r) => ["SEARCHING", "ACCEPTED", "ARRIVED", "IN_PROGRESS"].includes(r.status))
    .forEach((r) => {
      const pLat = Number(r.pickup_lat);
      const pLng = Number(r.pickup_lng);
      if (!pLat || !pLng || isNaN(pLat) || isNaN(pLng)) return;

      const pickupIcon = L.divIcon({
        className: "ride-pickup-pin",
        html: `<div style="background:#f59e0b; color:#fff; width:28px; height:28px; border-radius:50%; display:flex; align-items:center; justify-content:center; box-shadow:0 2px 6px rgba(0,0,0,0.3); border:2px solid #fff;"><i class="fas fa-person-walking-luggage" style="font-size:12px;"></i></div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const marker = L.marker([pLat, pLng], { icon: pickupIcon }).addTo(dispatchMap);
      marker.bindPopup(`
        <div style="font-family:'Manrope', sans-serif; font-size:12px; line-height:1.4;">
          <strong style="color:var(--amber-ink); font-size:13px;">Embarque: ${r.code}</strong>
          <div style="font-weight:700; color:var(--ink);">${escapeHTML(r.passenger_name)}</div>
          <div style="color:var(--ink-soft); font-size:12px;">${escapeHTML(r.pickup_address)}</div>
          <div style="margin-top:6px;">
            <button type="button" class="btn btn-primary" onclick="openDispatchAssignModal('${r.id}')" style="padding:4px 8px; font-size:12px;">Atribuir Motorista</button>
          </div>
        </div>
      `);
      dispatchMapMarkers.push(marker);
    });

  setTimeout(() => {
    if (dispatchMap) dispatchMap.invalidateSize();
  }, 100);
}

// Invalida tamanho do mapa no redimensionamento da janela
if (typeof window !== "undefined") {
  window.addEventListener("resize", () => {
    if (dispatchMap) dispatchMap.invalidateSize();
  });
}

function centerMapOnRide(rideId) {
  const ride = dispatchRidesCache.find((r) => String(r.id) === String(rideId));
  if (!ride) return;

  const mapContainer = document.getElementById("dispatch-map-container");
  if (mapContainer && mapContainer.classList.contains("hidden")) {
    mapContainer.classList.remove("hidden");
    const toggleMapText = document.getElementById("btn-toggle-map-text");
    if (toggleMapText) toggleMapText.textContent = "Ocultar Mapa";
  }

  setTimeout(() => {
    initOrUpdateDispatchMap();
    if (dispatchMap) {
      dispatchMap.invalidateSize();
      if (ride.pickup_lat && ride.pickup_lng) {
        dispatchMap.setView([Number(ride.pickup_lat), Number(ride.pickup_lng)], 14);
      }
    }
    mapContainer?.scrollIntoView({ behavior: "smooth" });
  }, 150);
}

/**
 * Abre o modal de despacho e lista os motoristas ordenados pela proximidade do embarque
 */
function openDispatchAssignModal(rideId, initialMode = "MANUAL") {
  const ride = dispatchRidesCache.find((r) => String(r.id) === String(rideId));
  if (!ride) return;

  selectedDispatchRideId = rideId;
  selectedDriverIdForDispatch = null;
  currentDispatchMode = initialMode;

  const modal = document.getElementById("dispatch-assign-modal");
  const codeElem = document.getElementById("dispatch-assign-ride-code");
  const statusElem = document.getElementById("dispatch-assign-current-status");
  const summaryElem = document.getElementById("dispatch-assign-ride-summary");
  const reasonWrap = document.getElementById("dispatch-reassign-reason-wrap");
  const reasonInput = document.getElementById("dispatch-reassign-reason");
  const feedbackElem = document.getElementById("dispatch-assign-feedback");

  if (codeElem) codeElem.textContent = ride.code;
  if (statusElem) {
    statusElem.textContent = ride.status;
    statusElem.className = `status-badge ${ride.status === "SEARCHING" ? "pending" : "approved"}`;
  }

  if (feedbackElem) feedbackElem.innerHTML = "";

  // Se a corrida já possui motorista, exige justificativa de reatribuição para auditoria
  if (ride.driver_id) {
    reasonWrap?.classList.remove("hidden");
    if (reasonInput) reasonInput.value = "";
  } else {
    reasonWrap?.classList.add("hidden");
  }

  if (summaryElem) {
    summaryElem.innerHTML = `
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:8px;">
        <div>
          <span style="color:var(--ink-soft); font-size:12px; display:block;">Passageiro / Empresa:</span>
          <strong>${escapeHTML(ride.passenger_name)}</strong> (${escapeHTML(ride.company)})
        </div>
        <div>
          <span style="color:var(--ink-soft); font-size:12px; display:block;">Tarifa & Faturamento:</span>
          <strong style="color:var(--green);">R$ ${ride.fare_amount.toFixed(2).replace(".", ",")}</strong> • ${escapeHTML(ride.payment_method)}
        </div>
      </div>
      <div>
        <span style="color:var(--ink-soft); font-size:12px; display:block;">Trajeto da Viagem:</span>
        <div><i class="fas fa-circle" style="color:var(--green); font-size:12px;"></i> <strong>Origem:</strong> ${escapeHTML(ride.pickup_address)}</div>
        <div style="margin-top:2px;"><i class="fas fa-circle" style="color:var(--red); font-size:12px;"></i> <strong>Destino:</strong> ${escapeHTML(ride.dropoff_address)}</div>
      </div>
    `;
  }

  // Seta tabs de modalidade
  const modeTabs = document.querySelectorAll("#dispatch-mode-tabs .tab");
  const scheduleWrap = document.getElementById("dispatch-schedule-field-wrap");
  modeTabs.forEach((tab) => {
    const isTarget = tab.getAttribute("data-mode") === initialMode;
    tab.classList.toggle("active", isTarget);
  });

  if (initialMode === "SCHEDULED") {
    scheduleWrap?.classList.remove("hidden");
  } else {
    scheduleWrap?.classList.add("hidden");
  }

  modal?.classList.remove("hidden");
  const schedule = document.getElementById("dispatch-schedule-datetime");
  if (schedule) {
    schedule.value = "";
    schedule.onchange = () => {
      selectedDriverIdForDispatch = null;
      renderDriversInDispatchModal({ ...ride, scheduled_for: schedule.value || ride.scheduled_for });
    };
  }
  renderDriversInDispatchModal(ride);
  loadDispatchHistory(rideId).catch(() => {});

  if (initialMode === "AUTO") {
    autoSelectClosestDriver();
  }

  // A lista abre com o cache e é refeita com posições e disponibilidade atuais.
  Promise.resolve(loadMotoristas()).then(() => {
    if (selectedDispatchRideId !== rideId || modal?.classList.contains("hidden")) return;
    renderDriversInDispatchModal({ ...ride, scheduled_for: schedule?.value || ride.scheduled_for });
    if (!selectedDriverIdForDispatch && currentDispatchMode === "AUTO") autoSelectClosestDriver();
  }).catch(() => {});
}

let dispatchPickMap = null;
let dispatchPickLayer = null;

/** Mapa do modal: embarque e motoristas elegíveis. Clicar no marcador seleciona o motorista. */
function renderDispatchPickMap(ride, drivers) {
  const el = document.getElementById("dispatch-pick-map");
  if (!el || typeof L === "undefined") return;
  const points = [];
  const located = drivers.filter((d) => d.computedDistance != null);
  const visible = validPosition(ride.pickup_lat, ride.pickup_lng);
  el.classList.toggle("hidden", !visible);
  if (!visible) return;
  if (!dispatchPickMap) {
    dispatchPickMap = L.map(el);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(dispatchPickMap);
    dispatchPickLayer = L.layerGroup().addTo(dispatchPickMap);
  }
  dispatchPickLayer.clearLayers();
  const pin = (color, text) => L.divIcon({ className: "", iconSize: [28, 28], iconAnchor: [14, 14],
    html: `<div style="background:${color};color:#fff;width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:2px solid #fff;font-weight:800;font-size:12px;box-shadow:0 2px 6px rgba(0,0,0,.3)">${text}</div>` });
  const pickup = [Number(ride.pickup_lat), Number(ride.pickup_lng)];
  points.push(pickup);
  L.marker(pickup, { icon: pin("#b45309", "E"), alt: "Embarque" }).bindTooltip("Embarque").addTo(dispatchPickLayer);
  located.forEach((d, i) => {
    const at = [Number(d.latitude), Number(d.longitude)];
    points.push(at);
    L.marker(at, { icon: pin("#047857", i + 1), alt: `Motorista ${i + 1}` })
      .bindTooltip(`${i + 1}. ${escapeHTML(d.nome_social || d.nome || d.nome_completo || "Motorista")}: ${d.computedDistance.toFixed(1)} km`)
      .on("click", () => {
        const item = document.querySelector(`#dispatch-drivers-list .driver-select-item[data-driver-id="${d.id}"]`);
        item?.click();
        item?.scrollIntoView({ block: "nearest" });
      }).addTo(dispatchPickLayer);
  });
  setTimeout(() => {
    dispatchPickMap.invalidateSize();
    if (points.length > 1) dispatchPickMap.fitBounds(points, { padding: [30, 30], maxZoom: 15 });
    else dispatchPickMap.setView(pickup, 14);
  }, 60);
}

/**
 * Renderiza e ordena os motoristas elegíveis por proximidade ao local de embarque
 */
function renderDriversInDispatchModal(ride) {
  const listContainer = document.getElementById("dispatch-drivers-list");
  if (!listContainer) return;


  const pickupLat = ride.pickup_lat;
  const pickupLng = ride.pickup_lng;
  const eligibleDrivers = getEligibleDriversForRide(ride)
    .filter((d) => d.id !== ride.driver_id)
    .map((d) => {
      const age = Date.now() - Date.parse(d.last_location_at);
      const dist = validPosition(pickupLat, pickupLng) && validPosition(d.latitude, d.longitude) && age >= 0 && age <= 600000
        ? calculateHaversineDistance(+pickupLat, +pickupLng, +d.latitude, +d.longitude) : null;
      const eta = dist != null ? calculateETA(dist) : null;

      // Verificação de desatualização (> 10 minutos)
      let isStale = false;
      let lastUpdatedStr = "Sem GPS recente";
      if (d.last_location_at) {
        const diffMins = Math.floor((Date.now() - new Date(d.last_location_at).getTime()) / 60000);
        if (diffMins > 10) {
          isStale = true;
          lastUpdatedStr = `Atualizado há ${diffMins} min`;
        } else {
          lastUpdatedStr = `Posição das ${new Date(d.last_location_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
        }
      }

      return {
        ...d,
        computedDistance: dist,
        computedEta: eta,
        isStaleLocation: isStale,
        lastUpdatedText: lastUpdatedStr,
        hasScheduleConflict: hasScheduleConflict(d, ride),
        isOnline: d.is_online === true && d.work_status === "ONLINE" && d.status_operacional === "DISPONIVEL",
      };
    });

  // Ordenação prioritária:
  // 1. Motoristas com localização conhecida mais próximos (menor distância primeiro)
  // 2. Motoristas online
  // 3. Motoristas sem localização ao final
  eligibleDrivers.sort((a, b) => {
    if (a.computedDistance != null && b.computedDistance != null) {
      return a.computedDistance - b.computedDistance;
    }
    if (a.computedDistance != null && b.computedDistance == null) return -1;
    if (a.computedDistance == null && b.computedDistance != null) return 1;
    if (a.isOnline && !b.isOnline) return -1;
    if (!a.isOnline && b.isOnline) return 1;
    return (a.nome || "").localeCompare(b.nome || "");
  });
  if (!eligibleDrivers.some((d) => d.id === selectedDriverIdForDispatch)) selectedDriverIdForDispatch = null;
  renderDispatchPickMap(ride, eligibleDrivers);

  if (eligibleDrivers.length === 0) {
    listContainer.innerHTML = `
      <div style="text-align:center; padding:20px; color:var(--ink-soft); font-size:12px;">
        <i class="fas fa-id-card" style="font-size:20px; color:var(--amber); margin-bottom:6px; display:block;"></i>
        Nenhum motorista disponível para esta corrida agora. Para embarque imediato é preciso estar online, livre, com GPS dos últimos 10 minutos e habilitado para o pagamento.
      </div>
    `;
    return;
  }

  listContainer.innerHTML = eligibleDrivers
    .map((d, index) => {
      const isSelected = selectedDriverIdForDispatch === d.id;
      const category = resolveDriverOperationalType(d) === "empresa" ? "Empresa (só Voucher)" : "Particular (PIX e Voucher)";
      const driverName = d.nome_social || d.nome || d.nome_completo || "Motorista SR";
      const vehicleDesc = `${d.marca_veiculo || ""} ${d.modelo_veiculo || "Veículo"} • Placa: ${d.placa_veiculo || "—"}`;

      let distanceBadge = "";
      if (d.computedDistance != null) {
        distanceBadge = `
          <span class="driver-eta-badge" title="Distância em linha reta: ${d.computedDistance.toFixed(2)} km">
            <i class="fas fa-route"></i> ${d.computedDistance.toFixed(1)} km (ETA: ~${d.computedEta.minutes} min)
          </span>
        `;
      } else {
        distanceBadge = `<span style="font-size:12px; color:var(--muted);"><i class="fas fa-location-slash"></i> Sem coordenadas de GPS</span>`;
      }

      let stalenessBadge = "";
      if (d.isStaleLocation) {
        stalenessBadge = `<span class="staleness-alert"><i class="fas fa-triangle-exclamation"></i> GPS desatualizado (${d.lastUpdatedText})</span>`;
      } else if (d.computedDistance != null) {
        stalenessBadge = `<span style="font-size:12px; color:var(--green);"><i class="fas fa-check-circle"></i> ${d.lastUpdatedText}</span>`;
      }

      let conflictAlert = "";
      if (d.hasScheduleConflict) {
        conflictAlert = `<div style="color:var(--red); font-size:12px; font-weight:700; margin-top:4px;"><i class="fas fa-circle-exclamation"></i> Atenção: Motorista possui outra corrida agendada neste horário!</div>`;
      }

      return `
        <div class="driver-select-item ${isSelected ? "selected" : ""}" data-driver-id="${d.id}" data-driver-name="${escapeHTML(driverName).toLowerCase()}" data-driver-plate="${escapeHTML(d.placa_veiculo || "").toLowerCase()}">
          <div style="display:flex; align-items:center; gap:10px;">
            <input type="radio" name="selected_dispatch_driver" value="${d.id}" ${isSelected ? "checked" : ""} style="cursor:pointer; width:18px; height:18px; flex:none; margin:0;">
            <div style="flex:none; width:34px; height:34px; border-radius:50%; background:var(--brand-soft, #e2e8f0); color:var(--brand, #0f172a); display:flex; align-items:center; justify-content:center; font-weight:700; font-size:13px;">
              ${d.computedDistance != null ? index + 1 : escapeHTML(driverName.slice(0, 2).toUpperCase())}
            </div>
            <div>
              <div style="display:flex; align-items:center; gap:6px;">
                <strong style="font-size:12.5px; color:var(--ink);">${escapeHTML(driverName)}</strong>
                <span style="font-size:12px; font-weight:800; padding:1px 5px; border-radius:4px; background:${d.isOnline ? "#dcfce7" : "#f1f5f9"}; color:${d.isOnline ? "#15803d" : "#64748b"};">
                  ${d.isOnline ? "● ONLINE" : "○ OFFLINE"}
                </span>
              </div>
              <span style="font-size:12px; color:var(--ink-soft); display:block;">${escapeHTML(vehicleDesc)} • ${category}</span>
              <div style="display:flex; gap:8px; align-items:center; margin-top:2px;">
                ${distanceBadge}
                ${stalenessBadge}
              </div>
              ${conflictAlert}
            </div>
          </div>
          <button type="button" class="btn btn-secondary btn-choose-driver" data-driver-id="${d.id}" style="padding:4px 10px; font-size:12px; width:auto;">
            ${isSelected ? '<i class="fas fa-check"></i> Escolhido' : "Selecionar"}
          </button>
        </div>
      `;
    })
    .join("");

  listContainer.querySelectorAll(".driver-select-item, .btn-choose-driver").forEach((elem) => {
    elem.addEventListener("click", (e) => {
      const driverId = elem.getAttribute("data-driver-id");
      if (!driverId) return;
      selectedDriverIdForDispatch = driverId;

      listContainer.querySelectorAll(".driver-select-item").forEach((item) => {
        const isThis = item.getAttribute("data-driver-id") === driverId;
        item.classList.toggle("selected", isThis);
        const radio = item.querySelector('input[type="radio"]');
        if (radio) radio.checked = isThis;
        const chooseBtn = item.querySelector(".btn-choose-driver");
        if (chooseBtn) {
          chooseBtn.innerHTML = isThis ? '<i class="fas fa-check"></i> Escolhido' : "Selecionar";
        }
      });
    });
  });
}

function filterDriversInDispatchModal() {
  const query = (document.getElementById("dispatch-driver-search")?.value || "").toLowerCase().trim();
  const items = document.querySelectorAll("#dispatch-drivers-list .driver-select-item");
  items.forEach((item) => {
    const name = item.getAttribute("data-driver-name") || "";
    const plate = item.getAttribute("data-driver-plate") || "";
    const match = !query || name.includes(query) || plate.includes(query);
    item.style.display = match ? "flex" : "none";
  });
}

function autoSelectClosestDriver() {
  const firstItem = Array.from(document.querySelectorAll("#dispatch-drivers-list .driver-select-item")).find(el => el.querySelector(".driver-eta-badge"));
  if (firstItem) {
    firstItem.click();
  }
}

/**
 * Executa a confirmação atômica de despacho / reatribuição administrativa
 * Exclusivamente via RPCs atômicas (admin_dispatch_ride_atomic / admin_reassign_ride_atomic)
 * Sem fallback inseguro direto nas tabelas, garantindo integridade transacional e rollback completo.
 */
async function confirmDispatchAssignment() {
  if (!selectedDispatchRideId) return;
  if (!selectedDriverIdForDispatch) {
    alert("Por favor, selecione um motorista na lista para prosseguir.");
    return;
  }

  const ride = dispatchRidesCache.find((r) => String(r.id) === String(selectedDispatchRideId));
  if (!ride) return;

  // Reserva pendente também tem titular: a troca passa pela reatribuição, com justificativa.
  const isReassignment = Boolean(ride.driver_id);
  const reason = (document.getElementById("dispatch-reassign-reason")?.value || "").trim();
  const scheduleTimeVal = document.getElementById("dispatch-schedule-datetime")?.value;

  if (isReassignment && !reason) {
    alert("A justificativa de reatribuição é obrigatória para fins de auditoria.");
    document.getElementById("dispatch-reassign-reason")?.focus();
    return;
  }

  const confirmBtn = document.getElementById("btn-confirm-dispatch-assign");
  const feedback = document.getElementById("dispatch-assign-feedback");

  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Processando Despacho Atômico...';
  }

  try {
    await requireConfirmedAdmin();
    if (!isReassignment && currentDispatchMode === "SCHEDULED" && !scheduleTimeVal && !ride.scheduled_for) throw new Error("Escolha a data do agendamento.");
    const scheduledFor = !isReassignment && currentDispatchMode === "SCHEDULED" && scheduleTimeVal ? new Date(scheduleTimeVal).toISOString() : ride.scheduled_for ?? null;
    await loadMotoristas();
    if (scheduleTimeVal && currentDispatchMode === "SCHEDULED" && Date.parse(scheduledFor) <= Date.now()) throw new Error("Agendamento deve ser futuro.");
    const selectedDriver = getEligibleDriversForRide({ ...ride, scheduled_for: scheduledFor }).find(d => d.id === selectedDriverIdForDispatch);
    if (!selectedDriver) throw new Error("Motorista indisponível ou incompatível com a corrida.");

    const driverName = selectedDriver.nome_social || selectedDriver.nome || selectedDriver.nome_completo || "Motorista SR";

    if (!supabaseClient || typeof supabaseClient.rpc !== "function") {
      throw new Error("Cliente Supabase não inicializado ou sem suporte a chamadas RPC.");
    }

    await verifyDriverSchedule(selectedDriver.id, { ...ride, scheduled_for: scheduledFor });
    let rpcResponse = null;

    if (isReassignment) {
      rpcResponse = await supabaseClient.rpc("admin_reassign_ride_atomic", {
        p_ride_id: selectedDispatchRideId,
        p_new_driver_id: selectedDriverIdForDispatch,
        p_reason: reason,
      });
    } else {
      rpcResponse = await supabaseClient.rpc("admin_dispatch_ride_atomic", {
        p_ride_id: selectedDispatchRideId,
        p_driver_id: selectedDriverIdForDispatch,
        p_dispatch_mode: currentDispatchMode,
        // Só envia horário quando foi alterado: o banco mantém o atual e recusa horário passado.
        p_scheduled_for: currentDispatchMode === "SCHEDULED" && scheduleTimeVal ? scheduledFor : null,
      });
    }

    const { data: rpcData, error: rpcErr } = rpcResponse;

    if (rpcErr) {
      if (rpcErr.code === "42883" || (rpcErr.message && rpcErr.message.includes("does not exist"))) {
        throw new Error("A Migration 015 não foi aplicada no banco de dados. A operação foi abortada por segurança. Aplique docs/MIGRATION_015_CENTRAL_DESPACHO_AGENDAMENTO.sql no Supabase.");
      }
      throw new Error(rpcErr.message || "Erro transacional no banco de dados.");
    }

    if (!rpcData || !rpcData.success) {
      const errMsg = rpcData?.message || "Operação de despacho rejeitada pelo banco de dados.";
      throw new Error(errMsg);
    }

    if (feedback) {
      feedback.className = "feedback-msg success";
      feedback.innerHTML = `<i class="fas fa-check-circle"></i> Corrida atribuída com sucesso ao motorista <strong>${escapeHTML(driverName)}</strong>!`;
    }

    setTimeout(() => {
      document.getElementById("dispatch-assign-modal")?.classList.add("hidden");
      loadDispatchRides();
    }, 900);
  } catch (err) {
    console.error("Erro ao despachar corrida:", err);
    if (feedback) {
      feedback.className = "feedback-msg error";
      feedback.innerHTML = `<i class="fas fa-triangle-exclamation"></i> <strong>Falha no Despacho:</strong> ${escapeHTML(err.message || "Erro de conexão.")}`;
    }
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = '<i class="fas fa-check"></i> Confirmar Despacho';
    }
  }
}

/**
 * Abre o modal de cadastro de nova corrida administrativa
 */
async function openNewDispatchModal() {
  const modal = document.getElementById("new-dispatch-ride-modal");
  const passSelect = document.getElementById("new-ride-passenger-select");
  const driverSelect = document.getElementById("new-ride-driver-select");
  const feedback = document.getElementById("new-dispatch-feedback");

  if (feedback) feedback.innerHTML = "";

  // Garante carregamento das listas caso os caches estejam vazios
  if ((!passageirosCache || passageirosCache.length === 0) && typeof loadPassageiros === "function") {
    await loadPassageiros();
  }
  if ((!motoristasCache || motoristasCache.length === 0) && typeof loadMotoristas === "function") {
    await loadMotoristas();
  }

  if (passSelect) {
    const activePass = (passageirosCache || []).filter(
      (p) => ["Aprovado", "APROVADO", "Ativo", "ATIVO"].includes(p.status) || p.is_approved === true
    );
    const passList = activePass.length > 0 ? activePass : (passageirosCache || []);
    passSelect.innerHTML =
      '<option value="">Selecione um passageiro cadastrado...</option>' +
      passList
        .map(
          (p) =>
            `<option value="${p.id}">${escapeHTML(p.nome_social || p.nome || p.nome_completo || "Passageiro")} • ${escapeHTML(p.empresa || p.company || "SR Convênio")}</option>`
        )
        .join("");
  }

  if (driverSelect) {
    const refreshDrivers = () => {
    const payment = document.getElementById("new-ride-payment-method").value;
    const scheduled = document.getElementById("new-ride-type").value === "SCHEDULED";
    const when = document.getElementById("new-ride-datetime").value;
    const driverList = scheduled && !when ? [] : getEligibleDriversForRide({
      payment_method: payment, scheduled_for: scheduled ? when : null,
      distance_km: Number(document.getElementById("new-ride-distance").value)
    });
    driverSelect.innerHTML =
      '<option value="">Deixar em busca (Distribuição Automática / Posterior)</option>' +
      driverList
        .map(
          (d) =>
            `<option value="${d.id}">${escapeHTML(d.nome_social || d.nome || d.nome_completo || "Motorista")} • ${escapeHTML(d.modelo_veiculo || "Veículo")} (${escapeHTML(d.placa_veiculo || "—")})</option>`
        )
        .join("");
    };
    for (const id of ["new-ride-payment-method","new-ride-type","new-ride-datetime","new-ride-distance"]) {
      document.getElementById(id).onchange = refreshDrivers;
    }
    refreshDrivers();
  }

  modal?.classList.remove("hidden");
}

// Busca de endereços e estabelecimentos no índice próprio de Manaus (o mesmo do app Passageiro)
async function searchAdminPlaces(text, limit = 8) {
  const { data, error } = await supabaseClient.rpc("search_places", { p_q: text, p_limit: limit });
  if (error) throw error;
  return data || [];
}

function adminPlaceAddress(p) {
  const road = p.kind === "street" ? p.title : [p.title, p.street].filter(Boolean).join(" - ");
  return `${road}${p.number ? `, nº ${p.number}` : ""}${p.district ? ` - ${p.district}` : ""}, Manaus - AM`;
}

// O texto escolhido na lista guarda a posição; ao editar o texto, a escolha deixa de valer.
const adminChosenPlaces = {};

function setupAdminAddressSearch(inputId) {
  const input = document.getElementById(inputId);
  if (!input || input.dataset.placeSearch) return;
  input.dataset.placeSearch = "1";
  const list = document.createElement("div");
  list.id = `${inputId}-lista`;
  list.className = "admin-place-list";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  input.after(list);
  input.autocomplete = "off";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");
  let timer, seq = 0;
  const show = (open) => { list.hidden = !open; input.setAttribute("aria-expanded", String(open)); };
  const note = (text) => { const p = document.createElement("p"); p.textContent = text; list.replaceChildren(p); show(true); };
  input.addEventListener("input", () => {
    delete adminChosenPlaces[inputId];
    clearTimeout(timer);
    const mine = ++seq, text = input.value.trim();
    if (text.length < 3) { show(false); return; }
    timer = setTimeout(async () => {
      try {
        const places = await searchAdminPlaces(text);
        if (mine !== seq) return;
        if (!places.length) { note("Nenhum endereço encontrado em Manaus. Tente só o nome da rua."); return; }
        list.replaceChildren(...places.map((p) => {
          const b = document.createElement("button"), t = document.createElement("strong"), d = document.createElement("small");
          b.type = "button";
          b.setAttribute("role", "option");
          t.textContent = p.kind === "street" && p.number ? `${p.title}, ${p.number}` : p.title;
          d.textContent = [p.category, p.kind === "place" && p.street ? `${p.street}${p.number ? `, ${p.number}` : ""}` : "", p.district, p.approx ? "posição aproximada" : ""].filter(Boolean).join(" · ");
          b.append(t, d);
          b.addEventListener("click", () => {
            seq++;
            input.value = adminPlaceAddress(p);
            adminChosenPlaces[inputId] = { text: input.value, lat: p.lat, lng: p.lng };
            show(false);
          });
          return b;
        }));
        show(true);
      } catch (_) {
        if (mine === seq) note("A busca de endereços não respondeu. Tente de novo.");
      }
    }, 250);
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") show(false); if (e.key === "ArrowDown" && !list.hidden) { e.preventDefault(); list.querySelector("button")?.focus(); } });
  document.addEventListener("click", (e) => { if (!list.contains(e.target) && e.target !== input) show(false); });
}
document.addEventListener("DOMContentLoaded", () => ["new-ride-origin", "new-ride-destination"].forEach(setupAdminAddressSearch));

// Só há posição quando a pessoa escolheu um item da lista: o primeiro resultado pode ser outro lugar.
function chosenAdminPosition(inputId, text) {
  const chosen = adminChosenPlaces[inputId];
  return chosen && chosen.text === text && validPosition(chosen.lat, chosen.lng) ? { lat: chosen.lat, lng: chosen.lng } : null;
}

/**
 * Cria e despacha uma nova corrida pelo painel administrativo
 * Utiliza admin_create_and_dispatch_ride_atomic quando um motorista é pré-selecionado,
 * garantindo lock pessimista e validação de conflitos sem inserção desprotegida.
 */
async function submitNewDispatchRide() {
  const passengerId = document.getElementById("new-ride-passenger-select")?.value;
  const paymentMethod = document.getElementById("new-ride-payment-method")?.value;
  const origin = document.getElementById("new-ride-origin")?.value.trim();
  const destination = document.getElementById("new-ride-destination")?.value.trim();
  const fare = Number(document.getElementById("new-ride-fare")?.value);
  const distance = Number(document.getElementById("new-ride-distance")?.value);
  const type = document.getElementById("new-ride-type")?.value || "IMMEDIATE";
  const datetimeVal = document.getElementById("new-ride-datetime")?.value;
  const preSelectedDriverId = document.getElementById("new-ride-driver-select")?.value || null;

  const submitBtn = document.getElementById("btn-submit-new-dispatch");
  const feedback = document.getElementById("new-dispatch-feedback");
  if (!paymentMethod || !Number.isFinite(fare) || fare <= 0 || !Number.isFinite(distance) || distance <= 0 || !passengerId || !origin || !destination) {
    alert("Preencha todos os campos obrigatórios.");
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Lançando Corrida...';
  }

  try {
    const scheduledFor = type === "SCHEDULED" && datetimeVal ? new Date(datetimeVal).toISOString() : null;
    const dispatchMode = preSelectedDriverId ? "MANUAL" : (type === "SCHEDULED" ? "SCHEDULED" : "AUTO");

    if (!supabaseClient || typeof supabaseClient.rpc !== "function") {
      throw new Error("Cliente Supabase não inicializado ou sem suporte a chamadas RPC.");
    }

    const pickupCoords = chosenAdminPosition("new-ride-origin", origin);
    const dropoffCoords = chosenAdminPosition("new-ride-destination", destination);
    if (!pickupCoords || !dropoffCoords) throw new Error(`Escolha o endereço de ${pickupCoords ? "destino" : "embarque"} na lista de sugestões.`);
    await requireConfirmedAdmin();
    if (type === "SCHEDULED" && (!scheduledFor || Date.parse(scheduledFor) <= Date.now())) throw new Error("Informe um horário futuro.");
    if (preSelectedDriverId) await loadMotoristas();
    if (preSelectedDriverId && !getEligibleDriversForRide({ payment_method: paymentMethod, scheduled_for: scheduledFor, distance_km: distance })
        .some(d => d.id === preSelectedDriverId)) throw new Error("Motorista indisponível ou incompatível.");

    if (preSelectedDriverId) await verifyDriverSchedule(preSelectedDriverId, { scheduled_for: scheduledFor, distance_km: distance });
    const { data: rpcData, error: rpcErr } = await supabaseClient.rpc("admin_create_and_dispatch_ride_atomic", {
      p_passenger_id: passengerId,
      p_pickup_address: origin,
      p_dropoff_address: destination,
      p_fare_amount: fare,
      p_distance_km: distance,
      p_payment_method: paymentMethod,
      p_driver_id: preSelectedDriverId,
      p_dispatch_mode: dispatchMode,
      p_scheduled_for: scheduledFor,
      p_pickup_lat: pickupCoords.lat,
      p_pickup_lng: pickupCoords.lng,
      p_dropoff_lat: dropoffCoords.lat,
      p_dropoff_lng: dropoffCoords.lng,
    });

    if (rpcErr) {
      if (rpcErr.code === "42883" || (rpcErr.message && rpcErr.message.includes("does not exist"))) {
        throw new Error("A RPC admin_create_and_dispatch_ride_atomic não está disponível no banco de dados. Aplique a Migration 015 no Supabase.");
      }
      throw new Error(rpcErr.message || "Erro transacional ao criar corrida.");
    }

    if (!rpcData || !rpcData.success) {
      throw new Error(rpcData?.message || "Falha ao criar corrida no banco de dados.");
    }

    if (feedback) {
      feedback.className = "feedback-msg success";
      feedback.innerHTML = '<i class="fas fa-check-circle"></i> Corrida criada e despachada com sucesso!';
    }

    setTimeout(() => {
      document.getElementById("new-dispatch-ride-modal")?.classList.add("hidden");
      loadDispatchRides();
    }, 800);
  } catch (err) {
    console.error("Erro ao criar corrida administrativa:", err);
    if (feedback) {
      feedback.className = "feedback-msg error";
      feedback.innerHTML = `<i class="fas fa-triangle-exclamation"></i> <strong>Erro:</strong> ${escapeHTML(err.message || "Falha ao gravar no banco.")}`;
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Criar e Despachar Corrida';
    }
  }
}

// ============================================================================
// MÓDULO DE ADMINISTRADORES RBAC (Migration 016)
// ============================================================================
function setupAdminsModule() {
  if (!isMigration016Enabled()) {
    const navLink = document.querySelector('.side-link[data-view="admins"]');
    const viewEl = document.getElementById("view-admins");
    const modalEl = document.getElementById("admin-role-modal");
    if (navLink) navLink.classList.add("hidden");
    if (viewEl) viewEl.classList.add("hidden");
    if (modalEl) modalEl.classList.add("hidden");
    return;
  }

  const btnRefresh = document.getElementById("btn-refresh-admins");
  if (btnRefresh) {
    btnRefresh.addEventListener("click", () => loadAdminsModule());
  }

  const searchForm = document.getElementById("admin-candidate-search-form");
  if (searchForm) {
    searchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      searchAdminCandidates();
    });
  }

  const btnCloseModal = document.getElementById("close-admin-role-modal");
  const btnCancelModal = document.getElementById("btn-cancel-admin-role");
  const btnConfirmModal = document.getElementById("btn-confirm-admin-role");

  if (btnCloseModal) btnCloseModal.addEventListener("click", closeAdminRoleModal);
  if (btnCancelModal) btnCancelModal.addEventListener("click", closeAdminRoleModal);
  if (btnConfirmModal) btnConfirmModal.addEventListener("click", executeAdminRoleAction);
}

function updateAdminRoleBanner() {
  const banner = document.getElementById("admin-role-banner");
  const titleEl = document.getElementById("admin-banner-title");
  const descEl = document.getElementById("admin-banner-desc");
  const pillEl = document.getElementById("admin-banner-pill");
  const grantPanel = document.getElementById("admin-grant-panel");
  const searchInput = document.getElementById("admin-candidate-search");
  const searchBtn = document.getElementById("btn-search-admin-candidates");

  if (!banner || !titleEl || !descEl || !pillEl) return;

  if (currentAdminRole === "admin_master") {
    banner.className = "admin-role-banner";
    titleEl.textContent = "Acesso Administrador Master Ativo";
    descEl.textContent =
      "Você tem permissão soberana para conceder ou revogar níveis Master/Operacional. O último Admin Master é protegido pelo banco.";
    pillEl.className = "admin-role-badge master";
    pillEl.innerHTML = '<i class="fas fa-crown"></i> ADMIN MASTER';
    if (grantPanel) grantPanel.style.opacity = "1";
    if (searchInput) searchInput.disabled = false;
    if (searchBtn) searchBtn.disabled = false;
  } else if (currentAdminRole === "admin_operacional") {
    banner.className = "admin-role-banner warning";
    titleEl.textContent = "Acesso Administrador Operacional (Somente Leitura RBAC)";
    descEl.textContent =
      "Você pode gerenciar corridas, aprovações e despacho, bem como consultar a lista de administradores e auditoria. Concessão e revogação são restritas ao Admin Master.";
    pillEl.className = "admin-role-badge operational";
    pillEl.innerHTML = '<i class="fas fa-user-gear"></i> ADMIN OPERACIONAL';
    if (grantPanel) grantPanel.style.opacity = "0.72";
    if (searchInput) searchInput.disabled = true;
    if (searchBtn) searchBtn.disabled = true;
  } else {
    banner.className = "admin-role-banner warning";
    titleEl.textContent = "Banco ainda na Migration 015 (Compatibilidade Transitória)";
    descEl.textContent =
      "As RPCs RBAC da Migration 016 ainda não foram aplicadas no servidor remoto. Aplique a Migration 016 no banco para habilitar gestão granular de Administradores.";
    pillEl.className = "admin-role-badge operational";
    pillEl.innerHTML = '<i class="fas fa-database"></i> MODO LEGADO 015';
    if (searchInput) searchInput.disabled = true;
    if (searchBtn) searchBtn.disabled = true;
  }
}

async function loadAdminsModule() {
  updateAdminRoleBanner();
  if (!supabaseClient) return;
  await Promise.all([loadAdminUsersList(), loadAdminAuditLogsList()]);
}

async function loadAdminUsersList() {
  const tbody = document.getElementById("admin-users-tbody");
  if (!supabaseClient || !tbody) return;

  try {
    const { data, error } = await supabaseClient.rpc("list_admin_users");
    if (error) {
      const msg = String(error.message || "").toLowerCase();
      if (error.code === "42883" || error.code === "PGRST202" || msg.includes("does not exist")) {
        tbody.innerHTML =
          '<tr><td colspan="6" class="empty-state">RPC <code>list_admin_users</code> indisponível neste banco (Migration 016 pendente).</td></tr>';
        return;
      }
      throw error;
    }

    adminUsersList = Array.isArray(data) ? data : [];
    renderAdminUsers();
  } catch (err) {
    console.error("[Admin RBAC] Erro ao listar administradores:", err);
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Erro ao carregar administradores: ${escapeHtml(err.message || "Falha de consulta")}</td></tr>`;
  }
}

function renderAdminUsers() {
  const tbody = document.getElementById("admin-users-tbody");
  if (!tbody) return;

  const activeList = adminUsersList.filter((a) => a.status === "Ativo");
  const activeMasters = activeList.filter((a) => a.role === "admin_master");
  const activeOps = activeList.filter((a) => a.role === "admin_operacional");
  const driverAdmins = activeList.filter((a) => a.is_driver === true);

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setTxt("admin-kpi-total", activeList.length);
  setTxt("admin-kpi-masters", activeMasters.length);
  setTxt("admin-kpi-ops", activeOps.length);
  setTxt("admin-kpi-driver-admins", driverAdmins.length);

  if (adminUsersList.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">Nenhum registro administrativo encontrado.</td></tr>';
    return;
  }

  const isCallerMaster = currentAdminRole === "admin_master";

  tbody.innerHTML = adminUsersList
    .map((a) => {
      const isMaster = a.role === "admin_master";
      const isActive = a.status === "Ativo";
      const isLastMaster = isMaster && isActive && activeMasters.length <= 1;
      const roleLabel = isMaster ? "Admin Master" : "Admin Operacional";
      const roleClass = isMaster ? "master" : "operational";
      const roleIcon = isMaster ? "fa-crown" : "fa-user-gear";
      const grantedAt = a.created_at ? new Date(a.created_at).toLocaleString("pt-BR") : "—";

      const driverBadge = a.is_driver
        ? `<span class="admin-role-badge driver-admin"><i class="fas fa-car"></i> Motorista + Admin (${escapeHtml(a.driver_status || "Ativo")})</span>`
        : `<span style="font-size:12px; color:var(--ink-soft);">Administrador Dedicado</span>`;

      const statusBadge = isActive
        ? '<span class="status-badge approved">Ativo</span>'
        : '<span class="status-badge rejected">Inativo</span>';

      let actionsHtml = '<span style="font-size:12px; color:var(--ink-soft);">Somente Master</span>';
      if (isCallerMaster) {
        if (!isActive) {
          actionsHtml = `
            <div class="table-actions">
              <button type="button" class="btn btn-secondary btn-mini" data-admin-action="grant" data-user-id="${escapeHtml(a.id)}">
                <i class="fas fa-rotate-right"></i> Reativar
              </button>
            </div>
          `;
        } else {
          actionsHtml = `
            <div class="table-actions">
              <button type="button" class="btn btn-secondary btn-mini" data-admin-action="grant" data-user-id="${escapeHtml(a.id)}" ${isLastMaster ? 'title="Último Admin Master protegido"' : ""}>
                <i class="fas fa-sliders"></i> Nível
              </button>
              <button type="button" class="btn btn-danger-soft btn-mini" data-admin-action="revoke" data-user-id="${escapeHtml(a.id)}" ${isLastMaster ? "disabled title='Não é permitido revogar o último Admin Master'" : ""}>
                <i class="fas fa-ban"></i> Revogar
              </button>
            </div>
          `;
        }
      }

      return `
        <tr>
          <td>
            <div class="driver-name">
              <div>
                <strong>${escapeHtml(a.nome || a.email || "Administrador")}</strong>
                <small>${escapeHtml(a.email || a.id)}</small>
              </div>
            </div>
          </td>
          <td>
            <span class="admin-role-badge ${roleClass}">
              <i class="fas ${roleIcon}"></i> ${roleLabel}
            </span>
          </td>
          <td>${driverBadge}</td>
          <td>${statusBadge}</td>
          <td>
            <div style="font-size:12px;">${escapeHtml(a.granted_by_email || "Bootstrap / Sistema")}</div>
            <small style="color:var(--ink-soft); font-size:12px;">${grantedAt}</small>
          </td>
          <td>${actionsHtml}</td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("button[data-admin-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.getAttribute("data-admin-action");
      const userId = btn.getAttribute("data-user-id");
      const target = adminUsersList.find((item) => item.id === userId);
      if (target) {
        openAdminRoleModal(action, target);
      }
    });
  });
}

async function searchAdminCandidates() {
  const input = document.getElementById("admin-candidate-search");
  const container = document.getElementById("admin-candidate-results");
  if (!input || !container || !supabaseClient) return;

  if (currentAdminRole !== "admin_master") {
    container.innerHTML =
      '<p class="empty-state" style="padding:12px 0; color:var(--red);">Somente o Administrador Master pode buscar usuários e conceder acessos administrativos.</p>';
    return;
  }

  const term = input.value.trim();
  if (term.length < 2) {
    container.innerHTML =
      '<p class="empty-state" style="padding:12px 0;">Digite pelo menos 2 caracteres (nome ou e-mail).</p>';
    return;
  }

  container.innerHTML = '<p class="loading-state" style="padding:12px 0;">Buscando no banco...</p>';

  try {
    const { data, error } = await supabaseClient.rpc("search_admin_candidates", { p_search: term });
    if (error) throw error;
    adminCandidatesList = Array.isArray(data) ? data : [];
    renderAdminCandidates();
  } catch (err) {
    console.error("[Admin RBAC] Erro ao buscar candidatos:", err);
    container.innerHTML = `<p class="empty-state" style="padding:12px 0; color:var(--red);">Erro na busca: ${escapeHtml(err.message || "Falha")}</p>`;
  }
}

function renderAdminCandidates() {
  const container = document.getElementById("admin-candidate-results");
  if (!container) return;

  if (adminCandidatesList.length === 0) {
    container.innerHTML =
      '<p class="empty-state" style="padding:12px 0;">Nenhum motorista ou usuário encontrado com esse termo.</p>';
    return;
  }

  container.innerHTML = adminCandidatesList
    .map((c) => {
      const isDriver = c.is_driver === true;
      const isAlreadyActiveAdmin = c.current_admin_status === "Ativo";
      const badgeText = isAlreadyActiveAdmin
        ? (c.current_admin_role === "admin_master" ? "Já é Admin Master" : "Já é Admin Operacional")
        : c.tipo_usuario || "Usuário";

      return `
        <div class="admin-candidate-card">
          <div>
            <strong>${escapeHtml(c.nome || c.email)}</strong>
            <div style="font-size:12px; color:var(--ink-soft);">${escapeHtml(c.email)}</div>
            <div style="margin-top:4px; display:flex; gap:6px; flex-wrap:wrap;">
              <span class="tag-dept">${escapeHtml(badgeText)}</span>
              ${isDriver ? `<span class="admin-role-badge driver-admin"><i class="fas fa-car"></i> Motorista (${escapeHtml(c.driver_status || "Ativo")})</span>` : ""}
            </div>
          </div>
          <div class="admin-candidate-actions">
            <button type="button" class="btn btn-primary btn-mini" data-candidate-grant="admin_operacional" data-candidate-id="${escapeHtml(c.id)}">
              <i class="fas fa-user-plus"></i> Conceder Operacional
            </button>
            <button type="button" class="btn btn-secondary btn-mini" data-candidate-grant="admin_master" data-candidate-id="${escapeHtml(c.id)}">
              <i class="fas fa-crown"></i> Conceder Master
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll("button[data-candidate-grant]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const role = btn.getAttribute("data-candidate-grant");
      const userId = btn.getAttribute("data-candidate-id");
      const candidate = adminCandidatesList.find((item) => item.id === userId);
      if (candidate) {
        openAdminRoleModal("grant", {
          id: candidate.id,
          nome: candidate.nome,
          email: candidate.email,
          role: role,
          current_admin_role: candidate.current_admin_role,
          is_driver: candidate.is_driver,
          driver_status: candidate.driver_status,
        });
      }
    });
  });
}

async function loadAdminAuditLogsList() {
  const tbody = document.getElementById("admin-audit-tbody");
  if (!supabaseClient || !tbody) return;

  try {
    const { data, error } = await supabaseClient.rpc("list_admin_audit_logs", { p_limit: 50 });
    if (error) {
      const msg = String(error.message || "").toLowerCase();
      if (error.code === "42883" || error.code === "PGRST202" || msg.includes("does not exist")) {
        tbody.innerHTML =
          '<tr><td colspan="5" class="empty-state">RPC <code>list_admin_audit_logs</code> indisponível neste banco (Migration 016 pendente).</td></tr>';
        return;
      }
      throw error;
    }

    adminAuditLogsList = Array.isArray(data) ? data : [];
    renderAdminAuditLogs();
  } catch (err) {
    console.error("[Admin RBAC] Erro ao carregar logs de auditoria:", err);
    tbody.innerHTML = `<tr><td colspan="5" class="empty-state">Erro ao carregar auditoria: ${escapeHtml(err.message || "Falha")}</td></tr>`;
  }
}

function renderAdminAuditLogs() {
  const tbody = document.getElementById("admin-audit-tbody");
  if (!tbody) return;

  if (adminAuditLogsList.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Nenhuma operação registrada ainda.</td></tr>';
    return;
  }

  tbody.innerHTML = adminAuditLogsList
    .map((log) => {
      const dt = log.created_at ? new Date(log.created_at).toLocaleString("pt-BR") : "—";
      const isRevoke = String(log.action || "").includes("REVOKE");
      const actionBadge = isRevoke
        ? `<span class="admin-role-badge inactive">${escapeHtml(log.action)}</span>`
        : `<span class="admin-role-badge operational">${escapeHtml(log.action)}</span>`;
      const detailsObj = log.details || {};
      const detailSummary = [
        detailsObj.new_role ? `Novo nível: ${detailsObj.new_role}` : null,
        detailsObj.previous_role ? `Anterior: ${detailsObj.previous_role}` : null,
        detailsObj.preserved_driver_profile ? "Conta motorista preservada" : null,
      ]
        .filter(Boolean)
        .join(" • ") || JSON.stringify(detailsObj);

      return `
        <tr>
          <td style="font-size:12px; white-space:nowrap;">${dt}</td>
          <td>${actionBadge}</td>
          <td style="font-size:12px;">${escapeHtml(log.target_email || log.target_user_id || "—")}</td>
          <td style="font-size:12px;">${escapeHtml(log.performed_by_email || log.performed_by || "Sistema")}</td>
          <td style="font-size:12px; color:var(--ink-soft);">${escapeHtml(detailSummary)}</td>
        </tr>
      `;
    })
    .join("");
}

function openAdminRoleModal(action, target) {
  const modal = document.getElementById("admin-role-modal");
  const titleEl = document.getElementById("admin-role-modal-title");
  const descEl = document.getElementById("admin-role-modal-desc");
  const summaryEl = document.getElementById("admin-role-modal-summary");
  const selectWrap = document.getElementById("admin-role-select-wrap");
  const selectEl = document.getElementById("admin-role-select");
  const warningEl = document.getElementById("admin-role-modal-warning");
  const feedbackEl = document.getElementById("admin-role-modal-feedback");
  const confirmBtn = document.getElementById("btn-confirm-admin-role");

  if (!modal || !target) return;

  pendingAdminAction = { action, target };

  if (feedbackEl) {
    feedbackEl.textContent = "";
    feedbackEl.className = "feedback-msg";
  }

  const isRevoke = action === "revoke";
  if (titleEl) {
    titleEl.textContent = isRevoke ? "Revogar Privilégio Administrativo" : "Conceder / Atualizar Permissão Administrativa";
  }
  if (descEl) {
    descEl.textContent = isRevoke
      ? "A revogação remove imediatamente o acesso ao painel administrativo no banco, sem fallback legado."
      : "A permissão será gravada de forma soberana no banco PostgreSQL com registro em trilha de auditoria.";
  }
  if (summaryEl) {
    summaryEl.innerHTML = `
      <div><strong>Usuário:</strong> ${escapeHtml(target.nome || target.email)}</div>
      <div><strong>E-mail:</strong> ${escapeHtml(target.email || target.id)}</div>
      <div><strong>Perfil na Frota:</strong> ${target.is_driver ? `Motorista (${escapeHtml(target.driver_status || "Ativo")})` : "Não cadastrado como motorista"}</div>
    `;
  }

  if (selectWrap) {
    selectWrap.classList.toggle("hidden", isRevoke);
  }
  if (!isRevoke && selectEl) {
    selectEl.value = target.role === "admin_master" ? "admin_master" : "admin_operacional";
  }

  if (warningEl) {
    if (isRevoke) {
      warningEl.innerHTML = target.is_driver
        ? '<i class="fas fa-car"></i> <strong>Frota preservada:</strong> Esta conta é de um motorista. Apenas o privilégio administrativo será revogado; sua conta e corridas no App Motorista permanecerão ativas.'
        : '<i class="fas fa-triangle-exclamation"></i> Se o usuário for o último Admin Master ativo, o PostgreSQL bloqueará a operação automaticamente.';
    } else {
      warningEl.innerHTML = target.is_driver
        ? '<i class="fas fa-car"></i> Este motorista continuará habilitado para receber e operar corridas no App Motorista normalmente.'
        : '<i class="fas fa-shield-halved"></i> Evite conceder Admin Master sem necessidade; utilize Admin Operacional para rotina diária.';
    }
  }

  if (confirmBtn) {
    confirmBtn.className = isRevoke ? "btn btn-danger-soft" : "btn btn-primary";
    confirmBtn.style.width = "auto";
    confirmBtn.innerHTML = isRevoke
      ? '<i class="fas fa-ban"></i> Confirmar Revogação'
      : '<i class="fas fa-check"></i> Confirmar Concessão';
  }

  modal.classList.remove("hidden");
}

function closeAdminRoleModal() {
  const modal = document.getElementById("admin-role-modal");
  if (modal) modal.classList.add("hidden");
  pendingAdminAction = null;
}

async function executeAdminRoleAction() {
  if (!pendingAdminAction || !supabaseClient) return;
  const confirmBtn = document.getElementById("btn-confirm-admin-role");
  const feedbackEl = document.getElementById("admin-role-modal-feedback");
  const selectEl = document.getElementById("admin-role-select");

  const { action, target } = pendingAdminAction;
  const isRevoke = action === "revoke";

  if (confirmBtn) confirmBtn.disabled = true;
  if (feedbackEl) {
    feedbackEl.className = "feedback-msg info";
    feedbackEl.textContent = "Executando operação segura no PostgreSQL...";
  }

  try {
    if (isRevoke) {
      const { data, error } = await supabaseClient.rpc("revoke_admin_role", {
        p_target_user_id: target.id,
      });
      if (error) throw error;
      if (data && data.success === false) {
        throw new Error(data.message || "Falha ao revogar permissão.");
      }
      showNotification("Privilégio administrativo revogado com sucesso.", "success");
    } else {
      const role = selectEl ? selectEl.value : "admin_operacional";
      const { data, error } = await supabaseClient.rpc("grant_admin_role", {
        p_target_user_id: target.id,
        p_role: role,
      });
      if (error) throw error;
      if (data && data.success === false) {
        throw new Error(data.message || "Falha ao conceder permissão.");
      }
      showNotification(`Permissão ${role} concedida com sucesso.`, "success");
    }

    closeAdminRoleModal();
    await loadAdminsModule();
    const searchInput = document.getElementById("admin-candidate-search");
    if (searchInput && searchInput.value.trim().length >= 2) {
      await searchAdminCandidates();
    }
  } catch (err) {
    console.error("[Admin RBAC] Erro na operação RBAC:", err);
    if (feedbackEl) {
      feedbackEl.className = "feedback-msg error";
      feedbackEl.textContent = err.message || "Erro ao executar operação administrativa.";
    }
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Documentos do motorista: bucket privado, link de 2 minutos e decisão só por admin_review_document.
// ---------------------------------------------------------------------------
const DOC_LABELS = { CNH: "CNH", CRLV: "CRLV do veículo", PROOF_OF_RESIDENCE: "Comprovante de residência", PROFILE_PICTURE: "Selfie de conferência" };
const DOC_STATUS = { PENDING: ["Em análise", "pending"], APPROVED: ["Aprovado", "approved"], REJECTED: ["Recusado", "rejected"] };
const DOC_EVENTS = { SUBMITTED: "Enviado", RESUBMITTED: "Reenviado", APPROVED: "Aprovado", REJECTED: "Recusado" };

function driverDocsModal() {
  let modal = document.getElementById("driver-docs-modal");
  if (modal) return modal;
  document.body.insertAdjacentHTML("beforeend", `<div id="driver-docs-modal" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="driver-docs-title">
    <div class="modal-card" style="max-width:760px; max-height:92vh; overflow-y:auto;">
      <button class="modal-close-btn" type="button" aria-label="Fechar modal"><i class="fas fa-xmark"></i></button>
      <h3 id="driver-docs-title">Documentos do motorista</h3><div id="driver-docs-body"></div></div></div>`);
  modal = document.getElementById("driver-docs-modal");
  const close = () => { modal.classList.add("hidden"); document.getElementById("driver-docs-body").innerHTML = ""; if (modal.blob) URL.revokeObjectURL(modal.blob); modal.blob = null; };
  modal.querySelector(".modal-close-btn").onclick = close;
  modal.onclick = (e) => { if (e.target === modal) close(); };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  return modal;
}

async function openDriverDocuments(driverId) {
  const modal = driverDocsModal();
  const body = document.getElementById("driver-docs-body");
  const driver = motoristasCache.find((m) => m.id === driverId);
  document.getElementById("driver-docs-title").textContent = `Documentos de ${driver?.nome || "motorista"}`;
  body.innerHTML = '<p class="loading-state">Carregando…</p>';
  modal.classList.remove("hidden");
  modal.querySelector(".modal-close-btn").focus();
  const [docs, events] = await Promise.all([
    supabaseClient.from("driver_documents").select("id,type,file_url,status,rejection_reason,uploaded_at").eq("driver_id", driverId),
    supabaseClient.from("driver_document_events").select("type,event,reason,actor_id,created_at").eq("driver_id", driverId).order("id", { ascending: false }),
  ]);
  if (docs.error || events.error) {
    body.innerHTML = '<p role="alert">Não foi possível carregar os documentos. Verifique a conexão e o acesso administrativo.</p>';
    return;
  }
  const when = (v) => new Date(v).toLocaleString("pt-BR");
  body.innerHTML = Object.entries(DOC_LABELS).map(([type, label]) => {
    const doc = docs.data.find((d) => d.type === type);
    if (!doc) return `<div style="padding:12px 0; border-bottom:1px solid var(--line);"><strong>${label}</strong><br><small>Não enviado</small></div>`;
    const [text, tone] = DOC_STATUS[doc.status] || [doc.status, "pending"];
    return `<div style="padding:12px 0; border-bottom:1px solid var(--line);"><strong>${label}</strong> <span class="status-badge ${tone}">${escapeHtml(text)}</span>
      <br><small>${when(doc.uploaded_at)}${doc.rejection_reason ? " · " + escapeHtml(doc.rejection_reason) : ""}</small>
      <div data-doc="${doc.id}" style="margin-top:8px;"><button type="button" class="btn btn-secondary" style="width:auto;">Abrir</button></div></div>`;
  }).join("") + `<h4 style="margin:16px 0 6px;">Histórico</h4>` + (events.data.length
    ? "<ul style=\"padding-left:18px;\">" + events.data.map((e) => `<li><small>${when(e.created_at)} · ${escapeHtml(DOC_LABELS[e.type] || e.type)} · ${DOC_EVENTS[e.event] || escapeHtml(e.event)}${e.reason ? ": " + escapeHtml(e.reason) : ""}${e.actor_id && e.actor_id !== driverId ? " · por " + escapeHtml(e.actor_id.slice(0, 8)) : ""}</small></li>`).join("") + "</ul>"
    : "<p><small>Nenhum envio.</small></p>");
  for (const doc of docs.data) {
    const slot = body.querySelector(`[data-doc="${doc.id}"]`);
    if (slot) slot.querySelector("button").onclick = () => showDriverDocument(slot, doc, driverId);
  }
}

async function showDriverDocument(slot, doc, driverId) {
  const modal = driverDocsModal();
  slot.textContent = "Abrindo…";
  try {
    const { data, error } = await supabaseClient.storage.from("driver-documents").createSignedUrl(doc.file_url, 120);
    if (error || !data?.signedUrl) throw Error("Arquivo indisponível.");
    const response = await fetch(data.signedUrl);
    if (!response.ok) throw Error("Arquivo indisponível.");
    const bytes = await response.arrayBuffer();
    // O nome traz o hash do conteúdo: garante que o arquivo exibido é o que foi enviado.
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((n) => n.toString(16).padStart(2, "0")).join("");
    const [, expected, ext] = doc.file_url.match(/_([a-f0-9]{64})\.(jpg|png|webp|pdf)$/) || [];
    const head = String.fromCharCode(...new Uint8Array(bytes.slice(0, 12)));
    const real = head.startsWith("%PDF-") ? "pdf" : head.startsWith("\xff\xd8\xff") ? "jpg" : head.startsWith("\x89PNG") ? "png" : head.startsWith("RIFF") && head.slice(8) === "WEBP" ? "webp" : "";
    if (hash !== expected || real !== ext) throw Error("O conteúdo do arquivo não confere. Recuse e peça novo envio.");
    if (modal.blob) URL.revokeObjectURL(modal.blob);
    modal.blob = URL.createObjectURL(new Blob([bytes], { type: { pdf: "application/pdf", jpg: "image/jpeg", png: "image/png", webp: "image/webp" }[ext] }));
    slot.innerHTML = ext === "pdf" ? `<iframe title="Documento em PDF" style="width:100%; height:55vh; border:1px solid var(--line);"></iframe>` : `<img alt="Documento enviado" style="max-width:100%; max-height:55vh;">`;
    slot.firstElementChild.src = modal.blob;
  } catch (e) {
    slot.innerHTML = `<p role="alert">${escapeHtml(e.message)}</p>`;
  }
  if (doc.status !== "PENDING") return;
  const opened = Boolean(slot.querySelector("img,iframe"));
  slot.insertAdjacentHTML("beforeend", `<div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:8px;">
    ${opened ? '<button type="button" class="btn btn-primary" style="width:auto;" data-ok>Aprovar documento</button>' : ""}
    <input type="text" maxlength="300" aria-label="Motivo da recusa" placeholder="Motivo da recusa" style="flex:1; min-width:180px;">
    <button type="button" class="btn btn-secondary" style="width:auto;" data-no>Recusar</button></div>`);
  const decide = async (approve) => {
    const input = slot.querySelector("input");
    const reason = input.value.trim();
    if (!approve && !reason) { showNotification("Informe o motivo da recusa.", "error"); input.focus(); return; }
    slot.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    const { data, error } = await supabaseClient.rpc("admin_review_document", { p_id: doc.id, p_path: doc.file_url, p_approve: approve, p_reason: approve ? null : reason });
    if (error || !data?.status) showNotification(/STALE_DOCUMENT/.test(error?.message || "") ? "O motorista enviou outro arquivo. Confira a versão atual." : "A decisão não foi salva. Tente novamente.", "error");
    else showNotification(approve ? "Documento aprovado. O cadastro continua com a própria decisão." : "Documento recusado. O motorista vê o motivo no aplicativo.", "success");
    openDriverDocuments(driverId);
  };
  if (opened) slot.querySelector("[data-ok]").onclick = () => decide(true);
  slot.querySelector("[data-no]").onclick = () => decide(false);
}
