-- ==============================================================================
-- ROLLBACK SEGURO: MIGRATION 015 (CENTRAL DE DESPACHO E AGENDAMENTO)
-- SR Logística: Reversão Segura e Não Destrutiva
-- Preserva dados preexistentes e colunas essenciais de telemetria de motoristas
-- ==============================================================================

BEGIN;

-- 1. Remoção das RPCs atômicas da Migration 015
DROP FUNCTION IF EXISTS public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric);
DROP FUNCTION IF EXISTS public.admin_reassign_ride_atomic(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz);

-- 2. Remoção de triggers e funções de sincronização de coordenadas
DROP TRIGGER IF EXISTS trg_update_motoristas_location_timestamp ON public.motoristas;
DROP FUNCTION IF EXISTS public.trg_motoristas_location_sync_and_timestamp();

-- 3. Remoção de índices operacionais específicos da Migration 015
DROP INDEX IF EXISTS public.idx_rides_scheduled_for;
DROP INDEX IF EXISTS public.idx_rides_status_dispatch;
DROP INDEX IF EXISTS public.idx_motoristas_coords;
DROP INDEX IF EXISTS public.idx_motoristas_online;

-- 4. Remoção de colunas de auditoria de despacho em public.rides
ALTER TABLE public.rides DROP COLUMN IF EXISTS dispatched_at;
ALTER TABLE public.rides DROP COLUMN IF EXISTS dispatched_by;
ALTER TABLE public.rides DROP COLUMN IF EXISTS previous_driver_id;
ALTER TABLE public.rides DROP COLUMN IF EXISTS reassignment_reason;
ALTER TABLE public.rides DROP COLUMN IF EXISTS dispatch_mode;
ALTER TABLE public.rides DROP COLUMN IF EXISTS scheduled_for;

-- 5. Remoção de colunas de auditoria de despacho em public.corridas
ALTER TABLE public.corridas DROP COLUMN IF EXISTS previous_driver_id;
ALTER TABLE public.corridas DROP COLUMN IF EXISTS reassignment_reason;
ALTER TABLE public.corridas DROP COLUMN IF EXISTS dispatch_mode;
ALTER TABLE public.corridas DROP COLUMN IF EXISTS scheduled_for;

-- 6. Tabela public.motoristas:
-- NOTA DE SEGURANÇA OPERACIONAL:
-- As colunas latitude, longitude, lat, lng, is_online e last_location_at NÃO são excluídas
-- para preservar o histórico de telemetria e o funcionamento ininterrupto do app MobiPro 360.
ALTER TABLE public.motoristas DROP COLUMN IF EXISTS status_operacional;

COMMIT;
