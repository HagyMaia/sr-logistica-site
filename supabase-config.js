// Configuração do Supabase para o Site Oficial e Painel Administrativo da SR Logística
(function () {
  const CANONICAL_URL = 'https://api.srlogisticatrasporte.com.br';

  // Prioridade absoluta para window.SUPABASE_ANON_KEY da Hostinger
  const SUPABASE_URL =
    (typeof window !== 'undefined' && (window.SUPABASE_URL || window.NEXT_PUBLIC_SUPABASE_URL)) ||
    CANONICAL_URL;

  const SUPABASE_KEY =
    (typeof window !== 'undefined' &&
      (window.SUPABASE_ANON_KEY || window.NEXT_PUBLIC_SUPABASE_ANON_KEY || window.SUPABASE_KEY)) ||
    '';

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
