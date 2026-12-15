-- ==============================================================================
-- ROLLBACK SEGURO: MIGRATION 015 (CENTRAL DE DESPACHO E AGENDAMENTO)
-- SR Logística: Reversão Operacional Não Destrutiva
-- Preserva 100% dos dados operacionais, colunas, histórico, agendamentos e telemetria
-- CRITÉRIO DBA: Zero comandos DROP COLUMN (não destrutivo)
-- ==============================================================================

BEGIN;

-- 1. Liberação e saneamento seguro de atribuições pendentes de confirmação
-- Evita que corridas fiquem bloqueadas caso a Migration 015 seja revertida
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'rides' AND column_name = 'dispatch_status'
  ) THEN
    PERFORM set_config('app.atomic_accept', 'true', true);

    UPDATE public.rides
    SET driver_id = NULL,
        status = 'SEARCHING'::public.ride_status,
        dispatch_status = 'IDLE',
        updated_at = now()
    WHERE dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      AND status = 'SEARCHING'::public.ride_status;

    UPDATE public.corridas
    SET motorista_id = NULL,
        driver_id = NULL,
        status = 'PENDENTE',
        dispatch_status = 'IDLE',
        updated_at = now()
    WHERE dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      AND status = 'PENDENTE';
  END IF;
END $$;

-- 2. Remoção das RPCs operacionais exclusivas da Migration 015
DROP FUNCTION IF EXISTS public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric, boolean);
DROP FUNCTION IF EXISTS public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric);
DROP FUNCTION IF EXISTS public.admin_reassign_ride_atomic(uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.admin_reassign_ride_atomic(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz, boolean);
DROP FUNCTION IF EXISTS public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz);
DROP FUNCTION IF EXISTS public.driver_confirm_assigned_ride_atomic(uuid, uuid);
DROP FUNCTION IF EXISTS public.driver_reject_assigned_ride_atomic(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.cron_expire_pending_assignments(int);
DROP FUNCTION IF EXISTS public.internal_expire_pending_assignments(int);
DROP FUNCTION IF EXISTS public.admin_expire_pending_assignments(int);

-- 3. Restauração canônica da RPC accept_ride_atomic da Migration 014
-- Garante que o aceite atômico do aplicativo motorista permaneça operacional
CREATE OR REPLACE FUNCTION public.accept_ride_atomic(
  p_ride_id uuid,
  p_driver_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id uuid;
  v_ride RECORD;
  v_driver RECORD;
  v_rows_affected int;
  v_is_voucher boolean;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Não autenticado.';
  END IF;

  IF v_caller_id <> p_driver_id AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Não autorizado a aceitar corridas em nome de outro motorista.';
  END IF;

  SELECT * INTO v_driver
  FROM public.motoristas
  WHERE id = p_driver_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DRIVER_NOT_FOUND: Motorista não cadastrado.';
  END IF;

  IF v_driver.status NOT IN ('Aprovado', 'APPROVED') THEN
    RAISE EXCEPTION 'DRIVER_NOT_APPROVED: O motorista não está aprovado para operar.';
  END IF;

  IF v_driver.work_status = 'BUSY'
     OR EXISTS (
       SELECT 1 FROM public.rides
       WHERE driver_id = p_driver_id
         AND status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
     )
     OR EXISTS (
       SELECT 1 FROM public.corridas
       WHERE (motorista_id = p_driver_id OR driver_id = p_driver_id)
         AND status IN ('ACEITA', 'A_CAMINHO', 'CHEGOU', 'EM_ANDAMENTO', 'IN_PROGRESS')
     ) THEN
    RAISE EXCEPTION 'DRIVER_ALREADY_BUSY: O motorista já está em uma corrida ativa.';
  END IF;

  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;

  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.corridas WHERE id = p_ride_id) THEN
      SELECT * INTO v_ride
      FROM public.corridas
      WHERE id = p_ride_id
      FOR UPDATE;

      IF UPPER(TRIM(COALESCE(v_ride.status, ''))) <> 'PENDENTE' THEN
        RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: Esta corrida já foi aceita ou cancelada.';
      END IF;

      IF COALESCE(v_ride.valor, 0) <= 0 THEN
        RAISE EXCEPTION 'INVALID_FARE: Tarifa da corrida deve ser maior que zero.';
      END IF;

      IF NOT COALESCE(v_driver.recebe_particular, true) THEN
        RAISE EXCEPTION 'PAYMENT_METHOD_NOT_ALLOWED: Motorista não habilitado para corridas particulares/gerais.';
      END IF;

      PERFORM set_config('app.atomic_accept', 'true', true);

      UPDATE public.corridas
      SET motorista_id = p_driver_id,
          driver_id = p_driver_id,
          status = 'ACEITA',
          updated_at = now()
      WHERE id = p_ride_id AND UPPER(TRIM(COALESCE(status, ''))) = 'PENDENTE';

      GET DIAGNOSTICS v_rows_affected = ROW_COUNT;
      IF v_rows_affected = 0 THEN
        RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: Concorrência detectada, corrida já aceita.';
      END IF;

      UPDATE public.motoristas
      SET work_status = 'BUSY',
          updated_at = now()
      WHERE id = p_driver_id;

      PERFORM set_config('app.atomic_accept', '', true);

      RETURN jsonb_build_object(
        'success', true,
        'ride_id', p_ride_id,
        'driver_id', p_driver_id,
        'status', 'ACCEPTED'
      );
    ELSE
      RAISE EXCEPTION 'RIDE_NOT_FOUND: Corrida não encontrada.';
    END IF;
  END IF;

  IF v_ride.status::text <> 'SEARCHING' OR v_ride.driver_id IS NOT NULL THEN
    RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: A corrida não está mais disponível.';
  END IF;

  v_is_voucher := (LOWER(COALESCE(v_ride.payment_method, '')) = 'voucher');
  IF v_is_voucher AND NOT COALESCE(v_driver.recebe_voucher, true) THEN
    RAISE EXCEPTION 'PAYMENT_METHOD_NOT_ALLOWED: Motorista não habilitado para corridas corporativas via Voucher.';
  END IF;

  IF NOT v_is_voucher AND NOT COALESCE(v_driver.recebe_particular, true) THEN
    RAISE EXCEPTION 'PAYMENT_METHOD_NOT_ALLOWED: Motorista não habilitado para corridas particulares.';
  END IF;

  PERFORM set_config('app.atomic_accept', 'true', true);

  UPDATE public.rides
  SET driver_id = p_driver_id,
      status = 'ACCEPTED'::public.ride_status,
      updated_at = now()
  WHERE id = p_ride_id
    AND status = 'SEARCHING'::public.ride_status
    AND driver_id IS NULL;

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;
  IF v_rows_affected = 0 THEN
    RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: Concorrência detectada, corrida aceita por outro motorista.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.corridas WHERE id = p_ride_id) THEN
    UPDATE public.corridas
    SET motorista_id = p_driver_id,
        driver_id = p_driver_id,
        status = 'ACEITA',
        updated_at = now()
    WHERE id = p_ride_id;
  END IF;

  UPDATE public.motoristas
  SET work_status = 'BUSY',
      updated_at = now()
  WHERE id = p_driver_id;

  PERFORM set_config('app.atomic_accept', '', true);

  RETURN jsonb_build_object(
    'success', true,
    'ride_id', p_ride_id,
    'driver_id', p_driver_id,
    'status', 'ACCEPTED'
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.accept_ride_atomic(uuid, uuid) TO authenticated, service_role;

-- 4. Restauração canônica da função de sincronização fn_sync_rides_to_corridas da Migration 014
CREATE OR REPLACE FUNCTION public.fn_sync_rides_to_corridas()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_corridas_status text;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  v_corridas_status := CASE NEW.status::text
    WHEN 'SEARCHING' THEN 'PENDENTE'
    WHEN 'ACCEPTED' THEN 'ACEITA'
    WHEN 'ARRIVED' THEN 'CHEGOU'
    WHEN 'IN_PROGRESS' THEN 'EM_ANDAMENTO'
    WHEN 'COMPLETED' THEN 'FINALIZADA'
    WHEN 'CANCELLED' THEN 'CANCELADA'
    ELSE NEW.status::text
  END;

  PERFORM set_config('app.atomic_accept', 'true', true);

  INSERT INTO public.corridas (
    id,
    motorista_id,
    driver_id,
    cliente_nome,
    passenger_name,
    status,
    origem_endereco,
    destino_endereco,
    valor,
    distancia_km,
    cancel_reason,
    motivo_cancelamento,
    cancelled_by,
    autor_cancelamento,
    cancelled_at,
    created_at,
    updated_at
  ) VALUES (
    NEW.id,
    NEW.driver_id,
    NEW.driver_id,
    NEW.passenger_name,
    NEW.passenger_name,
    v_corridas_status,
    NEW.pickup_address,
    NEW.dropoff_address,
    NEW.fare_amount,
    NEW.distance_km,
    NEW.cancel_reason,
    NEW.motivo_cancelamento,
    NEW.cancelled_by,
    NEW.autor_cancelamento,
    NEW.cancelled_at,
    NEW.created_at,
    NEW.updated_at
  )
  ON CONFLICT (id) DO UPDATE SET
    motorista_id = EXCLUDED.motorista_id,
    driver_id = EXCLUDED.driver_id,
    status = EXCLUDED.status,
    cancel_reason = EXCLUDED.cancel_reason,
    motivo_cancelamento = EXCLUDED.motivo_cancelamento,
    cancelled_by = EXCLUDED.cancelled_by,
    autor_cancelamento = EXCLUDED.autor_cancelamento,
    cancelled_at = EXCLUDED.cancelled_at,
    updated_at = EXCLUDED.updated_at;

  -- Liberação automática de work_status do motorista caso a corrida seja concluída ou cancelada
  IF v_corridas_status IN ('FINALIZADA', 'CANCELADA') AND NEW.driver_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.rides
      WHERE driver_id = NEW.driver_id AND id <> NEW.id AND status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
    ) AND NOT EXISTS (
      SELECT 1 FROM public.corridas
      WHERE (motorista_id = NEW.driver_id OR driver_id = NEW.driver_id) AND id <> NEW.id AND status IN ('ACEITA', 'A_CAMINHO', 'CHEGOU', 'EM_ANDAMENTO', 'IN_PROGRESS')
    ) THEN
      UPDATE public.motoristas
      SET work_status = 'ONLINE',
          updated_at = timezone('utc'::text, now())
      WHERE id = NEW.driver_id AND work_status = 'BUSY';
    END IF;
  END IF;

  PERFORM set_config('app.atomic_accept', '', true);

  RETURN NEW;
END;
$$;

-- 4. Remoção de triggers e funções de sincronização de coordenadas da Migration 015
DROP TRIGGER IF EXISTS trg_update_motoristas_location_timestamp ON public.motoristas;
DROP FUNCTION IF EXISTS public.trg_motoristas_location_sync_and_timestamp();

-- Restauração da função de proteção protect_motoristas_sensitive_fields da Migration 014
CREATE OR REPLACE FUNCTION public.protect_motoristas_sensitive_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_is_service_or_admin boolean;
BEGIN
  v_is_service_or_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR public.is_admin()
  );

  IF v_is_service_or_admin THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Não é permitido alterar o status de aprovação de motorista.';
    END IF;

    IF NEW.vehicle_status IS DISTINCT FROM OLD.vehicle_status THEN
      RAISE EXCEPTION 'Não é permitido alterar o status de aprovação veicular.';
    END IF;

    IF NEW.foto_status IS DISTINCT FROM OLD.foto_status THEN
      RAISE EXCEPTION 'Não é permitido alterar o status da foto unilateralmente.';
    END IF;

    IF NEW.rating IS DISTINCT FROM OLD.rating OR NEW.total_rides IS DISTINCT FROM OLD.total_rides THEN
      RAISE EXCEPTION 'Não é permitido alterar avaliações ou total de corridas.';
    END IF;

    IF NEW.recebe_voucher IS DISTINCT FROM OLD.recebe_voucher OR NEW.recebe_particular IS DISTINCT FROM OLD.recebe_particular THEN
      RAISE EXCEPTION 'Não é permitido alterar modalidades de recebimento sem permissão administrativa.';
    END IF;

    -- Bloqueio estrito de contorno de BUSY: motorista não pode alterar work_status se tiver corridas ativas
    IF NEW.work_status IS DISTINCT FROM 'BUSY' THEN
      IF EXISTS (
        SELECT 1 FROM public.rides
        WHERE driver_id = NEW.id
          AND status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
      ) OR EXISTS (
        SELECT 1 FROM public.corridas
        WHERE (motorista_id = NEW.id OR driver_id = NEW.id)
          AND status IN ('ACEITA', 'A_CAMINHO', 'CHEGOU', 'EM_ANDAMENTO', 'IN_PROGRESS')
      ) THEN
        RAISE EXCEPTION 'DRIVER_BUSY_LOCKED: Motorista possui corrida ativa e não pode alterar work_status para diferente de BUSY.';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 5. Remoção de índices operacionais específicos da Migration 015
DROP INDEX IF EXISTS public.idx_rides_scheduled_for;
DROP INDEX IF EXISTS public.idx_rides_status_dispatch;
DROP INDEX IF EXISTS public.idx_motoristas_coords;
DROP INDEX IF EXISTS public.idx_motoristas_online;

-- 6. Desativação segura e idempotente do agendamento periódico (pg_cron)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule('cron_admin_expire_pending_assignments')
      WHERE EXISTS (
        SELECT 1 FROM cron.job WHERE jobname = 'cron_admin_expire_pending_assignments'
      );
      RAISE NOTICE 'Job cron_admin_expire_pending_assignments desativado com sucesso no rollback.';
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Aviso ao desativar cron job no rollback: %', SQLERRM;
    END;
  END IF;
END;
$$;

-- 7. PRESERVAÇÃO INTEGRAL DE DADOS E ESTRUTURAS OPERACIONAIS:
-- NOTA DE AUDITORIA DBA:
-- NENHUMA coluna é excluída (ZERO comandos DROP COLUMN).
-- As colunas scheduled_for, dispatch_mode, dispatch_status, reassignment_reason,
-- previous_driver_id, dispatched_by, dispatched_at, latitude, longitude, lat, lng,
-- last_location_at, is_online e status_operacional são preservadas intactas,
-- garantindo a integridade dos dados históricos, telemetria e o funcionamento ininterrupto
-- dos aplicativos móveis e web.

COMMIT;
