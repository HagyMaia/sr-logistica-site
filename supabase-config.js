// Configuração do Supabase para o Site Oficial e Painel Administrativo da SR Logística
(function () {
  const CANONICAL_URL = 'https://api.srlogisticatrasporte.com.br';
  const CANONICAL_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk2ODM4NjU0LCJleHAiOjE5NTQ1MTg2NTR9.50W60h5hASVUYwYny4xieYA6giugbagORFkYLCG5Ano';

  // Prioridade absoluta para window.SUPABASE_ANON_KEY da Hostinger com fallback canônico real
  const SUPABASE_URL =
    (typeof window !== 'undefined' && (window.SUPABASE_URL || window.NEXT_PUBLIC_SUPABASE_URL)) ||
    CANONICAL_URL;

  const SUPABASE_KEY =
    (typeof window !== 'undefined' &&
      (window.SUPABASE_ANON_KEY || window.NEXT_PUBLIC_SUPABASE_ANON_KEY || window.SUPABASE_KEY)) ||
    CANONICAL_KEY;

  if (typeof window !== 'undefined') {
    window.SUPABASE_URL = SUPABASE_URL;
    window.SUPABASE_KEY = SUPABASE_KEY;
    window.SUPABASE_ANON_KEY = SUPABASE_KEY;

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
