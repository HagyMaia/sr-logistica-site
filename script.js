(() => {
  const CANONICAL_URL = "https://api.srlogisticatrasporte.com.br";
  const CANONICAL_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk2ODM4NjU0LCJleHAiOjE5NTQ1MTg2NTR9.50W60h5hASVUYwYny4xieYA6giugbagORFkYLCG5Ano";

  const SUPABASE_URL =
    (typeof window !== "undefined" && (window.SUPABASE_URL || window.NEXT_PUBLIC_SUPABASE_URL)) ||
    CANONICAL_URL;
  const SUPABASE_KEY =
    (typeof window !== "undefined" &&
      (window.SUPABASE_ANON_KEY || window.NEXT_PUBLIC_SUPABASE_ANON_KEY || window.SUPABASE_KEY)) ||
    CANONICAL_KEY;

  const escapeHTML = (value) => {
    const div = document.createElement("div");
    div.textContent = value ?? "";
    return div.innerHTML;
  };

  const dateLabel = (value) => {
    if (!value) return "";
    return new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(value));
  };

  document.addEventListener("DOMContentLoaded", async () => {
    const navToggle = document.getElementById("nav-toggle");
    const navLinks = document.getElementById("nav-links");
    const postsContainer = document.getElementById("posts-feed");
    const modal = document.getElementById("promo-modal");
    const closeModal = document.getElementById("close-modal");

    // Observer para animações de reveal
    const revealObserver = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("active");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -35px 0px" }
    );

    // Alternância de tema claro/escuro
    const themeToggle = document.getElementById("theme-toggle");
    const themeIcon = themeToggle?.querySelector("i");
    const setTheme = (dark) => {
      document.body.classList.toggle("dark-mode", dark);
      themeIcon?.classList.toggle("fa-moon", !dark);
      themeIcon?.classList.toggle("fa-sun", dark);
      themeToggle?.setAttribute(
        "aria-label",
        dark ? "Ativar modo claro" : "Ativar modo escuro"
      );
    };

    const savedTheme = localStorage.getItem("sr-theme");
    if (savedTheme !== null) {
      setTheme(savedTheme === "dark");
    } else {
      const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      setTheme(prefersDark);
    }

    themeToggle?.addEventListener("click", () => {
      const isDark = !document.body.classList.contains("dark-mode");
      setTheme(isDark);
      localStorage.setItem("sr-theme", isDark ? "dark" : "light");
    });

    // Menu Mobile
    navToggle?.addEventListener("click", () => {
      const open = navLinks.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", String(open));
      navToggle.querySelector("i").classList.toggle("fa-bars", !open);
      navToggle.querySelector("i").classList.toggle("fa-xmark", open);
    });

    navLinks?.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        navLinks.classList.remove("open");
        navToggle?.setAttribute("aria-expanded", "false");
        navToggle?.querySelector("i")?.classList.replace("fa-xmark", "fa-bars");
      });
    });

    document
      .querySelectorAll(".reveal")
      .forEach((element) => revealObserver.observe(element));

    // Efeito de movimento 3D e luz interativa nos cards
    const applyCardEffects = (cards) => {
      cards.forEach((card) => {
        card.addEventListener("mousemove", (e) => {
          const rect = card.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const y = e.clientY - rect.top;
          card.style.setProperty("--mouse-x", `${x}px`);
          card.style.setProperty("--mouse-y", `${y}px`);

          const centerX = rect.width / 2;
          const centerY = rect.height / 2;
          const rotateX = ((y - centerY) / centerY) * -4;
          const rotateY = ((x - centerX) / centerX) * 4;
          card.style.transform = `perspective(1000px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) translateY(-10px) scale(1.015)`;
        });

        card.addEventListener("mouseleave", () => {
          card.style.transform = "";
        });
      });
    };

    applyCardEffects(document.querySelectorAll(".solution-card"));

    // Modal de Anúncio / Promoção
    const closeAnnouncement = () => {
      modal?.classList.add("hidden");
      if (modal) {
        localStorage.setItem("sr_modal_closed_time", String(Date.now()));
      }
    };

    closeModal?.addEventListener("click", closeAnnouncement);
    modal?.addEventListener("click", (event) => {
      if (event.target === modal) closeAnnouncement();
    });

    // Modal Guia de Instalação PWA Oficial
    const pwaModal = document.getElementById("pwa-modal");
    const closePwaModal = document.getElementById("close-pwa-modal");
    const pwaModalTitle = document.getElementById("pwa-modal-title");
    const pwaModalLaunchBtn = document.getElementById("pwa-modal-launch-btn");
    const pwaModalQr = document.getElementById("pwa-modal-qrcode");

    const closePwaGuide = () => {
      pwaModal?.classList.add("hidden");
    };

    const openPwaGuide = (appName) => {
      if (!pwaModal) return;
      const isMotorista = appName === "motorista";
      const appConfig = window.SR_CONFIG?.APPS?.[isMotorista ? "MOTORISTA" : "PASSAGEIRO"];
      const targetUrl =
        appConfig?.URL ||
        (isMotorista
          ? "https://mobipro-360-mdrg.vercel.app"
          : "https://srlogistica-passageiro-main.vercel.app");
      const appTitle =
        appConfig?.NAME ||
        (isMotorista
          ? "SR Motorista (MobiPro 360)"
          : "SR Logística Passageiro");
      const qrCode =
        appConfig?.QR_CODE ||
        (isMotorista
          ? "assets/img/qr-motorista.png"
          : "assets/img/qr-passageiro.png");

      if (pwaModalTitle) pwaModalTitle.textContent = `Como Instalar: ${appTitle}`;
      if (pwaModalQr) {
        pwaModalQr.src = qrCode;
        pwaModalQr.alt = `QR Code ${appTitle}`;
      }
      if (pwaModalLaunchBtn) {
        pwaModalLaunchBtn.href = targetUrl;
        pwaModalLaunchBtn.innerHTML = `<i class="fas fa-arrow-up-right-from-square"></i> Acessar / Instalar ${appTitle}`;
      }
      pwaModal.classList.remove("hidden");
    };

    document.querySelectorAll(".btn-install-guide").forEach((btn) => {
      btn.addEventListener("click", () => {
        openPwaGuide(btn.getAttribute("data-app"));
      });
    });

    closePwaModal?.addEventListener("click", closePwaGuide);
    pwaModal?.addEventListener("click", (event) => {
      if (event.target === pwaModal) closePwaGuide();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeAnnouncement();
        closePwaGuide();
      }
    });

    // =========================================================================
    // Formulário de Cadastro de Passageiro (Autenticação + RPC Atômica)
    // =========================================================================
    const passForm = document.getElementById("passenger-register-form");
    const passFeedback = document.getElementById("pass-form-feedback");
    const passBtn = document.getElementById("btn-pass-submit");
    const passModalityEl = document.getElementById("pass-modalidade");
    const passCompanyInput = document.getElementById("pass-empresa");
    const passCompanyReqEl = document.getElementById("pass-empresa-req");

    if (passModalityEl && passCompanyInput) {
      const syncModalityUI = () => {
        const isEmpresa = passModalityEl.value === "EMPRESA";
        passCompanyInput.required = isEmpresa;
        if (passCompanyReqEl) {
          passCompanyReqEl.textContent = isEmpresa ? "*" : "(Opcional para Particular)";
        }
      };
      passModalityEl.addEventListener("change", syncModalityUI);
      syncModalityUI();
    }

    if (passForm) {
      passForm.addEventListener("submit", async (e) => {
        e.preventDefault();

        const modalidade = (document.getElementById("pass-modalidade")?.value || "PARTICULAR").toUpperCase();
        const nome = document.getElementById("pass-nome")?.value.trim();
        const telefone = document.getElementById("pass-telefone")?.value.trim();
        const email = document.getElementById("pass-email")?.value.trim().toLowerCase();
        const cpfRaw = document.getElementById("pass-cpf")?.value.trim();
        const cpfDigits = (cpfRaw || "").replace(/\D/g, "");
        const password = document.getElementById("pass-password")?.value || "";
        const empresaInput = document.getElementById("pass-empresa")?.value.trim();
        const setor = document.getElementById("pass-setor")?.value.trim();

        const srCfg = window.SR_CONFIG || {};
        const showFormError = (msg) => {
          if (passFeedback) {
            passFeedback.style.display = "block";
            passFeedback.className = "pass-feedback error";
            passFeedback.innerHTML = msg;
          }
        };

        if (!["PARTICULAR", "EMPRESA"].includes(modalidade)) {
          showFormError("<strong>Modalidade inválida:</strong> Selecione Particular ou Empresa Conveniada.");
          return;
        }
        if (!nome || nome.length < 3) {
          showFormError("<strong>Nome obrigatório:</strong> Informe seu nome completo.");
          return;
        }
        if (!srCfg.normalizeCompleteBrPhone || !srCfg.normalizeCompleteBrPhone(telefone)) {
          showFormError("<strong>Telefone inválido:</strong> Informe um número brasileiro completo com DDD (ex: (92) 99999-9999).");
          return;
        }
        if (!srCfg.isValidCPF || !srCfg.isValidCPF(cpfDigits)) {
          showFormError("<strong>CPF inválido:</strong> Informe um CPF válido com 11 dígitos.");
          return;
        }
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          showFormError("<strong>E-mail inválido:</strong> Informe um endereço de e-mail válido.");
          return;
        }
        if (!password || password.length < 6) {
          showFormError("<strong>Senha obrigatória:</strong> Crie uma senha com pelo menos 6 caracteres.");
          return;
        }
        if (modalidade === "EMPRESA" && !empresaInput) {
          showFormError("<strong>Empresa obrigatória:</strong> Informe a empresa conveniada para Voucher Corporativo.");
          return;
        }

        const cleanEmpresa = modalidade === "EMPRESA" ? empresaInput : (empresaInput || "Passageiro Particular");
        const cleanSetor = modalidade === "EMPRESA" ? (setor || "Geral / Operações") : "Particular";

        if (passBtn) {
          passBtn.disabled = true;
          passBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Autenticando e gravando cadastro...';
        }
        if (passFeedback) passFeedback.style.display = "none";

        try {
          const supabase = window._srSupabase || (window.supabase && SUPABASE_KEY ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null);
          if (!supabase || !supabase.auth) throw new Error("Cliente de autenticação indisponível.");

          const passengerAppUrl = srCfg.APPS?.PASSAGEIRO?.URL || "https://srlogistica-passageiro-main.vercel.app";
          const signUpMeta = {
            name: nome,
            nome: nome,
            phone: telefone,
            telefone: telefone,
            cpf: cpfDigits,
            tipo_passageiro: modalidade,
            account_type: modalidade === "EMPRESA" ? "empresa" : "particular",
            empresa: cleanEmpresa,
            company: cleanEmpresa,
            setor: cleanSetor,
            department: cleanSetor,
            matricula: "Site Oficial",
            turno: modalidade === "EMPRESA" ? "Turno Comercial" : "Particular",
            origem: "Site Oficial",
            cadastro_completo: "true"
          };

          let activeSession = null;
          let authUserId = null;

          const { data: authData, error: authError } = await supabase.auth.signUp({
            email: email,
            password: password,
            options: {
              emailRedirectTo: `${passengerAppUrl}/auth/callback?next=/cadastro`,
              data: signUpMeta
            }
          });

          if (authError) {
            const errMsgLower = (authError.message || "").toLowerCase();
            if (errMsgLower.includes("already registered") || errMsgLower.includes("already exists")) {
              const { data: signInData, error: signInErr } = await supabase.auth.signInWithPassword({
                email: email,
                password: password
              });
              if (signInErr || !signInData?.session || !signInData?.user?.id) {
                throw new Error("Este e-mail já possui conta. Use o App Passageiro para entrar ou redefinir sua senha.");
              }
              activeSession = signInData.session;
              authUserId = signInData.user.id;
              await supabase.auth.updateUser({ data: signUpMeta });
            } else {
              throw authError;
            }
          } else {
            activeSession = authData?.session || null;
            authUserId = authData?.user?.id || null;
          }

          if (!authUserId) {
            throw new Error("Não foi possível registrar sua identidade de acesso. Tente novamente.");
          }

          const supportNumber = srCfg.SUPPORT?.phone1Raw || "559284162443";
          const zapText = `Olá Central SR Logística! Solicitei meu cadastro pelo site (${nome}, Modalidade: ${modalidade}, Empresa: ${cleanEmpresa}, Telefone: ${telefone}) e gostaria de acompanhar a liberação.`;
          const safeZapUrl = srCfg.buildSafeWhatsAppUrl ? srCfg.buildSafeWhatsAppUrl(supportNumber, zapText) : null;

          if (!activeSession) {
            if (passFeedback) {
              passFeedback.style.display = "block";
              passFeedback.className = "pass-feedback success";
              passFeedback.innerHTML = `
                <strong><i class="fas fa-envelope-open-text"></i> Confirme seu E-mail para Concluir!</strong><br>
                Enviamos um link de confirmação para <strong>${email}</strong>.<br>
                <small style="display:block; margin:6px 0 8px; color:inherit; opacity:0.9;">
                  Por segurança, seu cadastro na central da SR Logística só é efetivado após você clicar no link enviado ao seu e-mail.
                </small>
                ${safeZapUrl ? `<a href="${safeZapUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block; margin-top:6px; background:#268269; color:#fff; padding:8px 16px; border-radius:8px; font-weight:700; text-decoration:none;"><i class="fab fa-whatsapp"></i> Suporte: ${srCfg.SUPPORT?.phone1 || "+55 (92) 8416-2443"}</a>` : ""}
              `;
            }
            passForm.reset();
            return;
          }

          if (srCfg.FEATURES && srCfg.FEATURES.MIGRATION_016_ENABLED === true) {
            const { data: rpcData, error: rpcError } = await supabase.rpc("register_passenger_atomic", {
              p_id: authUserId,
              p_email: email,
              p_nome: nome,
              p_telefone: telefone,
              p_cpf: cpfDigits,
              p_tipo_chave_pix: "CPF",
              p_chave_pix: cpfDigits,
              p_tipo_passageiro: modalidade,
              p_empresa: cleanEmpresa,
              p_cnpj_empresa: null,
              p_centro_custo: null,
              p_matricula: "Site Oficial",
              p_cargo_setor: cleanSetor,
              p_turno: modalidade === "EMPRESA" ? "Turno Comercial" : "Particular",
              p_endereco_embarque: null
            });

            if (rpcError) {
              throw rpcError;
            }
            if (!rpcData || rpcData.success !== true) {
              throw new Error(rpcData?.error || "O servidor não confirmou a persistência do cadastro.");
            }
          } else {
            // Compatibilidade com banco ainda na Migration 015: upsert estritamente autenticado (sem RPC 016 e sem placeholders)
            const nowIso = new Date().toISOString();
            const isEmpresa = modalidade === "EMPRESA";
            const { error: passErr } = await supabase.from("passageiros").upsert([
              {
                id: authUserId,
                nome: nome,
                nome_social: nome.split(" ")[0],
                nome_completo: nome,
                cpf: cpfDigits,
                telefone: telefone,
                email: email,
                empresa: cleanEmpresa,
                setor: cleanSetor,
                matricula: "Site Oficial",
                turno: isEmpresa ? "Turno Comercial" : "Particular",
                payment_preference: isEmpresa ? "VOUCHER" : "PIX",
                status: "Pendente",
                is_approved: false,
                foto_status: "Pendente",
                voucher_habilitado: false,
                solicitacao_pendente: true,
                origem: isEmpresa ? "Site Oficial (Empresa)" : "Site Oficial (Particular)",
                updated_at: nowIso
              }
            ], { onConflict: "id" });

            if (passErr) {
              throw passErr;
            }

            const { error: profErr } = await supabase.from("profiles").upsert([
              {
                id: authUserId,
                email: email,
                name: nome,
                nome: nome,
                phone: telefone,
                telefone: telefone,
                role: "passenger",
                status: "pending",
                is_approved: false,
                approved: false,
                foto_status: "Pendente",
                solicitacao_pendente: true
              }
            ], { onConflict: "id" });

            if (profErr) {
              console.warn("Aviso ao sincronizar profile (Mig 015):", profErr.message);
            }
          }

          if (passFeedback) {
            passFeedback.style.display = "block";
            passFeedback.className = "pass-feedback success";
            passFeedback.innerHTML = `
              <strong><i class="fas fa-circle-check"></i> Cadastro Gravado e Enviado para Aprovação!</strong><br>
              Sua conta foi autenticada e registrada com sucesso na central da SR Logística.<br>
              <small style="display:block; margin:6px 0 8px; color:inherit; opacity:0.9;">
                <i class="fas fa-circle-info"></i> O faturamento via <strong>Voucher Corporativo</strong> será ativado após análise administrativa.
              </small>
              ${safeZapUrl ? `<a href="${safeZapUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block; margin-top:6px; background:#268269; color:#fff; padding:8px 16px; border-radius:8px; font-weight:700; text-decoration:none;"><i class="fab fa-whatsapp"></i> Agilizar Homologação via WhatsApp</a>` : ""}
            `;
          }

          passForm.reset();
        } catch (err) {
          console.error("Erro ao cadastrar passageiro:", err);
          if (passFeedback) {
            passFeedback.style.display = "block";
            passFeedback.className = "pass-feedback error";
            passFeedback.innerHTML = `<strong>Erro ao concluir cadastro:</strong> ${err.message || "Tente novamente ou fale conosco no WhatsApp."}`;
          }
        } finally {
          if (passBtn) {
            passBtn.disabled = false;
            passBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Enviar Cadastro de Passageiro';
          }
        }
      });
    }

    // Carregamento de Comunicados Públicos do Supabase
    const supabase = window._srSupabase || (window.supabase && SUPABASE_KEY ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null);

    if (!supabase || !postsContainer) return;

    try {
      const { data: posts, error } = await supabase
        .from("posts")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;

      if (!posts?.length) {
        postsContainer.innerHTML =
          '<p class="loading-text">Nenhuma atualização no momento.</p>';
        return;
      }

      postsContainer.innerHTML = posts
        .map((post) => {
          const promo = post.type === "promo";
          return `
            <article class="post-card ${promo ? "promo-card" : ""} reveal active">
              <span class="post-badge">
                <i class="fas ${promo ? "fa-tag" : "fa-bullhorn"}"></i>
                ${promo ? "PROMOÇÃO" : "AVISO OPERACIONAL"}
              </span>
              <h3 class="post-title">${escapeHTML(post.title)}</h3>
              <p class="post-content">${escapeHTML(post.content)}</p>
              <small class="post-date">${dateLabel(post.created_at)}</small>
            </article>
          `;
        })
        .join("");

      applyCardEffects(postsContainer.querySelectorAll(".post-card"));

      const lastClosed = Number(
        localStorage.getItem("sr_modal_closed_time") || 0
      );
      if (Date.now() - lastClosed > 86400000 && modal) {
        const latest = posts[0];
        document.getElementById("modal-badge").textContent =
          latest.type === "promo" ? "PROMOÇÃO" : "AVISO OPERACIONAL";
        document.getElementById("modal-title").textContent = latest.title;
        document.getElementById("modal-text").textContent = latest.content;

        const image = document.getElementById("modal-image");
        if (latest.image_url) {
          image.src = latest.image_url;
          image.alt = latest.title;
          image.classList.remove("hidden");
        }
        modal.classList.remove("hidden");
      }
    } catch (error) {
      postsContainer.innerHTML =
        '<p class="loading-text">As atualizações estarão disponíveis em breve.</p>';
      console.error("Erro ao carregar atualizações:", error);
    }
  });
})();
