-- ==============================================================================
-- ROLLBACK SEGURO: MIGRATION 015 (CENTRAL DE DESPACHO E AGENDAMENTO)
-- SR Logística: Reversão Operacional Não Destrutiva
-- Preserva 100% dos dados operacionais, colunas, histórico, agendamentos e telemetria
-- CRITÉRIO DBA: Zero comandos DROP COLUMN (não destrutivo)
-- ==============================================================================

BEGIN;

-- 1. Remoção das RPCs atômicas da Migration 015
DROP FUNCTION IF EXISTS public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric, boolean);
DROP FUNCTION IF EXISTS public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric);
DROP FUNCTION IF EXISTS public.admin_reassign_ride_atomic(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz, boolean);
DROP FUNCTION IF EXISTS public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz);
DROP FUNCTION IF EXISTS public.driver_confirm_assigned_ride_atomic(uuid, uuid);
DROP FUNCTION IF EXISTS public.driver_reject_assigned_ride_atomic(uuid, uuid, text);

-- 2. Remoção de triggers e funções de sincronização de coordenadas
DROP TRIGGER IF EXISTS trg_update_motoristas_location_timestamp ON public.motoristas;
DROP FUNCTION IF EXISTS public.trg_motoristas_location_sync_and_timestamp();

-- 3. Remoção de índices operacionais específicos da Migration 015
DROP INDEX IF EXISTS public.idx_rides_scheduled_for;
DROP INDEX IF EXISTS public.idx_rides_status_dispatch;
DROP INDEX IF EXISTS public.idx_motoristas_coords;
DROP INDEX IF EXISTS public.idx_motoristas_online;

-- 4. PRESERVAÇÃO INTEGRAL DE DADOS E ESTRUTURAS OPERACIONAIS:
-- NOTA DE AUDITORIA DBA:
-- NENHUMA coluna é excluída (ZERO comandos DROP COLUMN).
-- As colunas scheduled_for, dispatch_mode, dispatch_status, reassignment_reason,
-- previous_driver_id, dispatched_by, dispatched_at, latitude, longitude, lat, lng,
-- last_location_at, is_online e status_operacional são preservadas intactas,
-- garantindo a integridade dos dados históricos, telemetria e o funcionamento ininterrupto
-- dos aplicativos móveis e web.

COMMIT;
