// Configuração Oficial Centralizada do Site e Painel Administrativo da SR Logística
(function () {
  const CANONICAL_URL = 'https://api.srlogisticatrasporte.com.br';
  const CANONICAL_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk2ODM4NjU0LCJleHAiOjE5NTQ1MTg2NTR9.50W60h5hASVUYwYny4xieYA6giugbagORFkYLCG5Ano';

  const SUPABASE_URL =
    (typeof window !== 'undefined' && (window.SUPABASE_URL || window.NEXT_PUBLIC_SUPABASE_URL)) ||
    CANONICAL_URL;

  const SUPABASE_KEY =
    (typeof window !== 'undefined' &&
      (window.SUPABASE_ANON_KEY || window.NEXT_PUBLIC_SUPABASE_ANON_KEY || window.SUPABASE_KEY)) ||
    CANONICAL_KEY;

  // Centralização das URLs oficiais e configurações PWA de produção
  const APPS_CONFIG = {
    MOTORISTA: {
      NAME: 'SR Motorista (MobiPro 360)',
      SHORT_NAME: 'SR Motorista',
      URL: 'https://mobipro-360-mdrg.vercel.app',
      INSTALL_URL: 'https://mobipro-360-mdrg.vercel.app',
      QR_CODE: 'assets/img/qr-motorista.png',
      DESCRIPTION: 'Central operacional e aplicativo oficial dos motoristas parceiros da SR Logística.'
    },
    PASSAGEIRO: {
      NAME: 'SR Logística Passageiro',
      SHORT_NAME: 'SR Passageiro',
      URL: 'https://srlogistica-passageiro-main.vercel.app',
      INSTALL_URL: 'https://srlogistica-passageiro-main.vercel.app',
      QR_CODE: 'assets/img/qr-passageiro.png',
      DESCRIPTION: 'Aplicativo de transporte corporativo, viagens via Voucher e mobilidade sob demanda.'
    }
  };

  if (typeof window !== 'undefined') {
    window.SUPABASE_URL = SUPABASE_URL;
    window.SUPABASE_KEY = SUPABASE_KEY;
    window.SUPABASE_ANON_KEY = SUPABASE_KEY;
    window.SR_CONFIG = {
      SUPABASE_URL: SUPABASE_URL,
      SUPABASE_KEY: SUPABASE_KEY,
      APPS: APPS_CONFIG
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
