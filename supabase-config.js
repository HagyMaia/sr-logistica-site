// Configuração Oficial Centralizada do Site e Painel Administrativo da SR Logística
(function () {
  const CANONICAL_URL = 'https://api.srlogisticatrasporte.com.br';
  const CANONICAL_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk2ODM4NjU0LCJleHAiOjE5NTQ1MTg2NTR9.50W60h5hASVUYwYny4xieYA6giugbagORFkYLCG5Ano';

  const origin = window.location.origin;
  const local = ['http://localhost:3410', 'http://127.0.0.1:3410', 'http://localhost:3420'].includes(origin);
  const official = ['https://srlogisticatrasporte.com.br', 'https://www.srlogisticatrasporte.com.br'].includes(origin);
  const SUPABASE_URL = local ? 'http://127.0.0.1:54321' : official ? CANONICAL_URL : '';
  const SUPABASE_KEY = local ? window.SR_LOCAL_ANON_KEY : official ? CANONICAL_KEY : '';
  if (!SUPABASE_URL || !SUPABASE_KEY || (local && SUPABASE_KEY === CANONICAL_KEY)) {
    throw new Error('Origem ou configuração não autorizada para o painel SR.');
  }
  if (window.supabaseClient && window.supabaseClient.supabaseUrl !== SUPABASE_URL) {
    throw new Error('Cliente Supabase de outro ambiente.');
  }

  // Centralização das URLs oficiais e configurações PWA de produção
  const APPS_CONFIG = {
    MOTORISTA: {
      NAME: 'SR Motorista (MobiPro 360)',
      SHORT_NAME: 'SR Motorista',
      URL: local ? 'http://localhost:3411' : 'https://mobipro-360-mdrg.vercel.app',
      INSTALL_URL: local ? 'http://localhost:3411' : 'https://mobipro-360-mdrg.vercel.app',
      QR_CODE: 'assets/img/qr-motorista.png',
      DESCRIPTION: 'Central operacional e aplicativo oficial dos motoristas parceiros da SR Logística.'
    },
    PASSAGEIRO: {
      NAME: 'SR Logística Passageiro',
      SHORT_NAME: 'SR Passageiro',
      URL: local ? 'http://localhost:3412' : 'https://srlogistica-passageiro-main.vercel.app',
      INSTALL_URL: local ? 'http://localhost:3412' : 'https://srlogistica-passageiro-main.vercel.app',
      QR_CODE: 'assets/img/qr-passageiro.png',
      DESCRIPTION: 'Aplicativo de transporte corporativo, viagens via Voucher e mobilidade sob demanda.'
    }
  };

  // Canais oficiais de suporte padronizados
  const SUPPORT_CONFIG = {
    phone1: '+55 (92) 8416-2443',
    phone1Display: '(92) 8416-2443',
    phone1Raw: '559284162443',
    phone2: '+55 (92) 8492-3316',
    phone2Display: '(92) 8492-3316',
    phone2Raw: '559284923316'
  };

  function normalizeCompleteBrPhone(phone) {
    if (!phone) return null;
    let digits = String(phone).replace(/\D/g, '');
    if (digits.length === 12 || digits.length === 13) {
      if (!digits.startsWith('55')) return null;
      digits = digits.slice(2);
    }
    if (digits.length !== 10 && digits.length !== 11) return null;
    if (/^(\d)\1+$/.test(digits)) return null;
    const ddd = Number(digits.slice(0, 2));
    if (Number.isNaN(ddd) || ddd < 11 || ddd > 99) return null;
    if (digits.length === 11 && digits[2] !== '9' && digits[2] !== '8') return null;
    return '55' + digits;
  }

  function buildSafeWhatsAppUrl(phone, message) {
    const normalized = normalizeCompleteBrPhone(phone);
    if (!normalized) return null;
    const base = 'https://wa.me/' + normalized;
    return message ? base + '?text=' + encodeURIComponent(message) : base;
  }

  function isValidCPF(cpf) {
    const digits = String(cpf || '').replace(/\D/g, '');
    if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += Number(digits[i]) * (10 - i);
    let d1 = (sum * 10) % 11;
    if (d1 === 10) d1 = 0;
    if (d1 !== Number(digits[9])) return false;
    sum = 0;
    for (let i = 0; i < 10; i++) sum += Number(digits[i]) * (11 - i);
    let d2 = (sum * 10) % 11;
    if (d2 === 10) d2 = 0;
    return d2 === Number(digits[10]);
  }

  if (typeof window !== 'undefined') {
    window.SUPABASE_URL = SUPABASE_URL;
    window.SUPABASE_KEY = SUPABASE_KEY;
    window.SUPABASE_ANON_KEY = SUPABASE_KEY;
    window.SR_CONFIG = {
      SUPABASE_URL: SUPABASE_URL,
      SUPABASE_KEY: SUPABASE_KEY,
      APPS: APPS_CONFIG,
      SUPPORT: SUPPORT_CONFIG,
      FEATURES: {
        MIGRATION_016_ENABLED: window.SR_MIGRATION_016_ENABLED === true
      },
      normalizeCompleteBrPhone: normalizeCompleteBrPhone,
      buildSafeWhatsAppUrl: buildSafeWhatsAppUrl,
      isValidCPF: isValidCPF
    };

    if (window.supabase && !window.supabaseClient && SUPABASE_KEY) {
      window.supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storage: window.localStorage,
        },
      });
    }
    window._srSupabase = window.supabaseClient;
  }
})();
