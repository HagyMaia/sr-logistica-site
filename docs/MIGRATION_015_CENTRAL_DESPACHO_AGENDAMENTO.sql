-- ==============================================================================
-- MIGRATION 015: CENTRAL DE DESPACHO INTELIGENTE, AGENDAMENTO E ATRIBUIÇÃO ATÔMICA
-- SR Logística: Admin Dispatch, Agendamento Futuro e Geolocalização
-- Compatibilidade Estrita: Preserva 100% da Migration 014 e triggers anti-tampering
-- Concorrência: Serialização por SELECT ... FOR UPDATE em ordem determinística
-- Auditoria de DBA: Zero timezone('utc', now()) em timestamptz, zero DROP COLUMN em rollback
-- Fail-closed security: Autorizações nulas rejeitadas, verificação estrita de claims e papéis
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. COLUNAS OPERACIONAIS EM public.rides
-- ------------------------------------------------------------------------------
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS scheduled_for timestamptz;
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS dispatch_mode text DEFAULT 'MANUAL';
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS dispatch_status text DEFAULT 'IDLE';
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS reassignment_reason text;
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS previous_driver_id uuid;
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS dispatched_by uuid;
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS dispatched_at timestamptz;

-- Índices de performance para busca operacional e despacho
CREATE INDEX IF NOT EXISTS idx_rides_scheduled_for ON public.rides (scheduled_for) WHERE scheduled_for IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rides_status_dispatch ON public.rides (status, driver_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 2. COLUNAS OPERACIONAIS EM public.corridas (Sincronização Bidirecional)
-- ------------------------------------------------------------------------------
ALTER TABLE public.corridas ADD COLUMN IF NOT EXISTS scheduled_for timestamptz;
ALTER TABLE public.corridas ADD COLUMN IF NOT EXISTS dispatch_mode text DEFAULT 'MANUAL';
ALTER TABLE public.corridas ADD COLUMN IF NOT EXISTS dispatch_status text DEFAULT 'IDLE';
ALTER TABLE public.corridas ADD COLUMN IF NOT EXISTS reassignment_reason text;
ALTER TABLE public.corridas ADD COLUMN IF NOT EXISTS previous_driver_id uuid;

-- Sincronização rides -> corridas atualizada para propagar agendamento e despacho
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
    updated_at,
    scheduled_for,
    dispatch_mode,
    dispatch_status,
    reassignment_reason,
    previous_driver_id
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
    NEW.updated_at,
    NEW.scheduled_for,
    NEW.dispatch_mode,
    NEW.dispatch_status,
    NEW.reassignment_reason,
    NEW.previous_driver_id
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
    updated_at = EXCLUDED.updated_at,
    scheduled_for = EXCLUDED.scheduled_for,
    dispatch_mode = EXCLUDED.dispatch_mode,
    dispatch_status = EXCLUDED.dispatch_status,
    reassignment_reason = EXCLUDED.reassignment_reason,
    previous_driver_id = EXCLUDED.previous_driver_id;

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
          updated_at = now()
      WHERE id = NEW.driver_id AND work_status = 'BUSY';
    END IF;
  END IF;

  PERFORM set_config('app.atomic_accept', '', true);

  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. COLUNAS DE GEOLOCALIZAÇÃO E STATUS OPERACIONAL EM public.motoristas
-- Nota de DBA: last_location_at sem DEFAULT now() para não mascarar coordenadas antigas
-- ------------------------------------------------------------------------------
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS latitude numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS longitude numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS lat numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS lng numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS last_location_at timestamptz;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS is_online boolean DEFAULT false;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS status_operacional text DEFAULT 'DISPONIVEL';

CREATE INDEX IF NOT EXISTS idx_motoristas_coords ON public.motoristas (latitude, longitude) WHERE latitude IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_motoristas_online ON public.motoristas (is_online, status, work_status);

-- ------------------------------------------------------------------------------
-- Trigger para sincronização bidirecional entre (latitude, longitude) e (lat, lng),
-- validação de limites geográficos (-90..90, -180..180) e atualização de telemetria
-- estritamente mediante telemetria válida (inclusive heartbeat ping com motorista parado)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_motoristas_location_sync_and_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- 1. Sincronização e validação de latitude
  IF NEW.latitude IS NOT NULL THEN
    IF NEW.latitude < -90.0 OR NEW.latitude > 90.0 THEN
      RAISE EXCEPTION 'INVALID_LATITUDE: Latitude fora dos limites (-90 a 90): %', NEW.latitude;
    END IF;
    NEW.lat := NEW.latitude;
  ELSIF NEW.lat IS NOT NULL THEN
    IF NEW.lat < -90.0 OR NEW.lat > 90.0 THEN
      RAISE EXCEPTION 'INVALID_LATITUDE: Lat fora dos limites (-90 a 90): %', NEW.lat;
    END IF;
    NEW.latitude := NEW.lat;
  END IF;

  -- 2. Sincronização e validação de longitude
  IF NEW.longitude IS NOT NULL THEN
    IF NEW.longitude < -180.0 OR NEW.longitude > 180.0 THEN
      RAISE EXCEPTION 'INVALID_LONGITUDE: Longitude fora dos limites (-180 a 180): %', NEW.longitude;
    END IF;
    NEW.lng := NEW.longitude;
  ELSIF NEW.lng IS NOT NULL THEN
    IF NEW.lng < -180.0 OR NEW.lng > 180.0 THEN
      RAISE EXCEPTION 'INVALID_LONGITUDE: Lng fora dos limites (-180 a 180): %', NEW.lng;
    END IF;
    NEW.longitude := NEW.lng;
  END IF;

  -- 3. Atualização de timestamp de telemetria:
  -- Atualiza estritamente quando há telemetria válida ou ping de localização.
  -- NÃO atualiza timestamp por simples alteração de is_online.
  IF NEW.last_location_at IS NOT NULL AND (OLD.last_location_at IS NULL OR NEW.last_location_at IS DISTINCT FROM OLD.last_location_at) THEN
    -- Não permitir timestamps no futuro (> 5 minutos)
    IF NEW.last_location_at > (now() + interval '5 minutes') THEN
      NEW.last_location_at := now();
    END IF;
  ELSIF (NEW.latitude IS NOT NULL AND NEW.longitude IS NOT NULL) AND (
    TG_OP = 'INSERT'
    OR OLD.latitude IS NULL
    OR NEW.latitude IS DISTINCT FROM OLD.latitude
    OR OLD.longitude IS NULL
    OR NEW.longitude IS DISTINCT FROM OLD.longitude
  ) THEN
    NEW.last_location_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_motoristas_location_timestamp ON public.motoristas;
CREATE TRIGGER trg_update_motoristas_location_timestamp
BEFORE UPDATE ON public.motoristas
FOR EACH ROW
EXECUTE FUNCTION public.trg_motoristas_location_sync_and_timestamp();

-- Atualização da proteção de campos sensíveis de motoristas para compatibilidade com agendamento
-- Motoristas com agendamento futuro (sem sobreposição) NÃO são bloqueados de operar ONLINE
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

    -- Bloqueio estrito de contorno de BUSY: motorista não pode alterar work_status se tiver corridas ativas imediatas
    IF NEW.work_status IS DISTINCT FROM 'BUSY' THEN
      IF EXISTS (
        SELECT 1 FROM public.rides
        WHERE driver_id = NEW.id
          AND status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
          AND (scheduled_for IS NULL OR scheduled_for <= now() + interval '10 minutes')
      ) OR EXISTS (
        SELECT 1 FROM public.corridas
        WHERE (motorista_id = NEW.id OR driver_id = NEW.id)
          AND (
            status IN ('A_CAMINHO', 'CHEGOU', 'EM_ANDAMENTO', 'IN_PROGRESS')
            OR (status = 'ACEITA' AND (scheduled_for IS NULL OR scheduled_for <= now() + interval '10 minutes'))
          )
      ) THEN
        RAISE EXCEPTION 'DRIVER_BUSY_LOCKED: Motorista possui corrida ativa e não pode alterar work_status para diferente de BUSY.';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. RPC ATÔMICA: ATRIBUIÇÃO E DESPACHO ADMINISTRATIVO (admin_dispatch_ride_atomic)
-- Ordem determinística de lock: 1º rides, 2º motoristas
-- p_auto_confirm DEFAULT false: Exige confirmação explícita do motorista por padrão
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_dispatch_ride_atomic(
  p_ride_id uuid,
  p_driver_id uuid,
  p_dispatch_mode text DEFAULT 'MANUAL',
  p_scheduled_for timestamptz DEFAULT NULL,
  p_auto_confirm boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_is_admin boolean := false;
  v_ride RECORD;
  v_driver RECORD;
  v_conflict RECORD;
  v_active_conflict RECORD;
  v_now timestamptz := now();
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
  v_buffer_interval interval := interval '15 minutes';
  v_target_status public.ride_status;
  v_target_dispatch_status text;
BEGIN
  -- 1. Verificação estrita de privilégios de administrador (fail-closed)
  v_is_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR (public.is_admin() IS TRUE)
  );

  IF v_is_admin IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PERMISSION_DENIED',
      'message', 'Apenas administradores homologados podem executar despacho de corridas.'
    );
  END IF;

  -- 2. Lock pessimista da corrida em public.rides (1º na ordem determinística)
  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'RIDE_NOT_FOUND',
      'message', 'Corrida não encontrada.'
    );
  END IF;

  -- Validação estrita de máquina de estados: não sobrescrever viagens em andamento ou finalizadas
  IF v_ride.status::text IN ('ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_RIDE_STATE',
      'message', format('Não é permitido despachar corrida no status %s.', v_ride.status)
    );
  END IF;

  -- Se já possuir motorista atribuído ou status ACCEPTED, exige reatribuição administrativa
  IF v_ride.status::text = 'ACCEPTED' OR (v_ride.driver_id IS NOT NULL AND v_ride.driver_id <> p_driver_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'RIDE_ALREADY_ASSIGNED',
      'message', format('A corrida #%s já possui o motorista %s atribuído. Para alterar o motorista, utilize a reatribuição administrativa com justificativa.', substr(p_ride_id::text, 1, 8), v_ride.driver_id)
    );
  END IF;

  IF v_ride.status::text <> 'SEARCHING' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_RIDE_STATE',
      'message', format('Apenas corridas com status SEARCHING podem ser despachadas diretamente (status atual: %s).', v_ride.status)
    );
  END IF;

  -- 3. Lock pessimista do motorista em public.motoristas (2º na ordem determinística)
  SELECT * INTO v_driver
  FROM public.motoristas
  WHERE id = p_driver_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'DRIVER_NOT_FOUND',
      'message', 'Motorista selecionado não encontrado no sistema.'
    );
  END IF;

  IF UPPER(TRIM(COALESCE(v_driver.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'DRIVER_NOT_ELIGIBLE',
      'message', 'Motorista selecionado não está homologado/aprovado para atendimento.'
    );
  END IF;

  -- 4. Cálculo dinâmico de janela da viagem
  v_trip_start := COALESCE(p_scheduled_for, v_ride.scheduled_for, v_now);
  IF p_scheduled_for IS NOT NULL AND p_scheduled_for < v_now THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PAST_SCHEDULE_TIME',
      'message', 'Data/hora de agendamento não pode estar no passado.'
    );
  END IF;

  -- Duração estimada: baseada em distance_km (~3 min/km) ou mínimo de 30 min
  v_duration_min := COALESCE(
    (CASE WHEN v_ride.distance_km > 0 THEN CEIL(v_ride.distance_km * 3) ELSE 30 END)::int,
    30
  );
  v_trip_end := v_trip_start + (v_duration_min || ' minutes')::interval + v_buffer_interval;

  -- 5. Validação de Conflitos de Agenda e Disponibilidade Operacional
  -- 5A: Conflito com corrida ativa imediata ou pendente de confirmação do motorista
  IF v_trip_start <= (v_now + interval '30 minutes') THEN
    -- Validação de presença e telemetria para despacho imediato
    IF UPPER(TRIM(COALESCE(v_driver.work_status, ''))) IN ('BUSY', 'OFFLINE') THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'DRIVER_NOT_AVAILABLE',
        'message', format('Motorista indisponível para despacho imediato (work_status: %s).', v_driver.work_status)
      );
    END IF;

    IF v_driver.latitude IS NULL OR v_driver.longitude IS NULL OR v_driver.last_location_at IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'DRIVER_NO_GPS',
        'message', 'Motorista não possui coordenadas de GPS cadastradas ou telemetria válida para despacho imediato.'
      );
    END IF;

    IF v_driver.last_location_at < (v_now - interval '60 minutes') THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'DRIVER_GPS_STALE',
        'message', 'Telemetria de localização do motorista desatualizada há mais de 60 minutos.'
      );
    END IF;

    SELECT id, status INTO v_active_conflict
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND id <> p_ride_id
      AND (
        status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      )
      AND (scheduled_for IS NULL OR scheduled_for <= v_now)
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'DRIVER_CURRENTLY_BUSY',
        'message', format('Motorista já possui atendimento ativo ou atribuição pendente na corrida #%s (status: %s).', substr(v_active_conflict.id::text, 1, 8), v_active_conflict.status)
      );
    END IF;
  END IF;

  -- 5B: Conflito com agendamentos futuros concorrentes utilizando OVERLAPS
  -- Contabiliza explicitamente corridas em ASSIGNED_PENDING_CONFIRMATION
  SELECT id, scheduled_for, distance_km INTO v_conflict
  FROM public.rides
  WHERE driver_id = p_driver_id
    AND id <> p_ride_id
    AND (
      status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
      OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
    )
    AND scheduled_for IS NOT NULL
    AND (
      scheduled_for,
      scheduled_for + (COALESCE((CASE WHEN distance_km > 0 THEN CEIL(distance_km * 3) ELSE 30 END)::int, 30) || ' minutes')::interval + v_buffer_interval
    ) OVERLAPS (v_trip_start, v_trip_end)
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SCHEDULE_CONFLICT',
      'message', format('Conflito de agenda: O motorista já possui a corrida #%s agendada para %s com sobreposição de horário.', substr(v_conflict.id::text, 1, 8), to_char(v_conflict.scheduled_for, 'DD/MM/YYYY HH24:MI'))
    );
  END IF;

  -- 6. Habilita flag atômica para validação das triggers da Migration 014
  PERFORM set_config('app.atomic_accept', 'true', true);

  -- 7. Define status conforme modo de confirmação (auto-confirmação admin vs pendente de confirmação)
  IF p_auto_confirm THEN
    v_target_status := 'ACCEPTED'::public.ride_status;
    v_target_dispatch_status := 'CONFIRMED';
  ELSE
    v_target_status := 'SEARCHING'::public.ride_status;
    v_target_dispatch_status := 'ASSIGNED_PENDING_CONFIRMATION';
  END IF;

  -- 8. Atualização atômica em public.rides
  UPDATE public.rides
  SET
    driver_id = p_driver_id,
    status = v_target_status,
    scheduled_for = COALESCE(p_scheduled_for, scheduled_for),
    dispatch_mode = UPPER(TRIM(COALESCE(p_dispatch_mode, 'MANUAL'))),
    dispatch_status = v_target_dispatch_status,
    dispatched_by = v_caller_id,
    dispatched_at = v_now,
    updated_at = v_now
  WHERE id = p_ride_id;

  -- 9. Sincronização atômica em public.corridas
  UPDATE public.corridas
  SET
    motorista_id = p_driver_id,
    driver_id = p_driver_id,
    status = CASE WHEN p_auto_confirm THEN 'ACEITA' ELSE 'PENDENTE' END,
    scheduled_for = COALESCE(p_scheduled_for, scheduled_for),
    dispatch_mode = UPPER(TRIM(COALESCE(p_dispatch_mode, 'MANUAL'))),
    dispatch_status = v_target_dispatch_status,
    updated_at = v_now
  WHERE id = p_ride_id;

  -- 10. Atualização de status operacional do motorista APENAS se despacho imediato E auto-confirmado
  -- Não marcar BUSY antecipadamente em agendamentos futuros
  IF p_auto_confirm AND (p_scheduled_for IS NULL OR p_scheduled_for <= (v_now + interval '10 minutes')) THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA', updated_at = v_now
    WHERE id = p_driver_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'DISPATCHED_SUCCESSFULLY',
    'message', CASE WHEN p_auto_confirm THEN 'Corrida despachada e confirmada com sucesso.' ELSE 'Corrida despachada e aguardando confirmação do motorista.' END,
    'ride_id', p_ride_id,
    'driver_id', p_driver_id,
    'driver_name', COALESCE(v_driver.nome_social, v_driver.nome, v_driver.nome_completo),
    'status', v_target_status::text,
    'dispatch_status', v_target_dispatch_status,
    'scheduled_for', p_scheduled_for,
    'auto_confirm', p_auto_confirm
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. RPC ATÔMICA: REATRIBUIÇÃO ADMINISTRATIVA COM AUDITORIA (admin_reassign_ride_atomic)
-- Ordem determinística de lock: 1º rides, 2º motoristas (novo), 3º motoristas (antigo)
-- p_auto_confirm DEFAULT false: Exige confirmação explícita do novo motorista por padrão
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_reassign_ride_atomic(
  p_ride_id uuid,
  p_new_driver_id uuid,
  p_reason text,
  p_auto_confirm boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_is_admin boolean := false;
  v_ride RECORD;
  v_new_driver RECORD;
  v_old_driver RECORD;
  v_old_driver_id uuid;
  v_active_conflict RECORD;
  v_conflict RECORD;
  v_now timestamptz := now();
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
  v_buffer_interval interval := interval '15 minutes';
  v_target_status public.ride_status;
  v_target_dispatch_status text;
BEGIN
  -- 1. Permissões de administrador (fail-closed)
  v_is_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR (public.is_admin() IS TRUE)
  );

  IF v_is_admin IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PERMISSION_DENIED',
      'message', 'Apenas administradores podem reatribuir corridas.'
    );
  END IF;

  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'REASON_REQUIRED',
      'message', 'A justificativa de reatribuição é obrigatória para fins de auditoria operacional.'
    );
  END IF;

  -- 2. Lock pessimista da corrida (1º na ordem determinística)
  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'RIDE_NOT_FOUND', 'message', 'Corrida não encontrada.');
  END IF;

  -- Bloquear reatribuição se viagem já tiver sido iniciada ou terminada
  IF v_ride.status::text IN ('ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'LOCKED_STATE',
      'message', format('Não é permitido reatribuir corrida em status %s.', v_ride.status)
    );
  END IF;

  -- Impedir reatribuição para o mesmo motorista
  IF v_ride.driver_id = p_new_driver_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SAME_DRIVER_ASSIGNED',
      'message', 'O motorista selecionado já é o responsável atual por esta corrida.'
    );
  END IF;

  v_old_driver_id := v_ride.driver_id;

  -- 3. Lock pessimista dos motoristas por ordem determinística de UUID (previne deadlock ABBA)
  IF v_old_driver_id IS NOT NULL AND v_old_driver_id <> p_new_driver_id THEN
    IF p_new_driver_id < v_old_driver_id THEN
      SELECT * INTO v_new_driver FROM public.motoristas WHERE id = p_new_driver_id FOR UPDATE;
      SELECT * INTO v_old_driver FROM public.motoristas WHERE id = v_old_driver_id FOR UPDATE;
    ELSE
      SELECT * INTO v_old_driver FROM public.motoristas WHERE id = v_old_driver_id FOR UPDATE;
      SELECT * INTO v_new_driver FROM public.motoristas WHERE id = p_new_driver_id FOR UPDATE;
    END IF;
  ELSE
    SELECT * INTO v_new_driver FROM public.motoristas WHERE id = p_new_driver_id FOR UPDATE;
  END IF;

  IF v_new_driver.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_FOUND', 'message', 'Novo motorista não encontrado.');
  END IF;

  IF UPPER(TRIM(COALESCE(v_new_driver.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
    RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_ELIGIBLE', 'message', 'Novo motorista não está aprovado/ativo.');
  END IF;

  -- 4. Verificação de conflitos de agenda para o novo motorista (incluindo ASSIGNED_PENDING_CONFIRMATION)
  v_trip_start := COALESCE(v_ride.scheduled_for, v_now);
  v_duration_min := COALESCE((CASE WHEN v_ride.distance_km > 0 THEN CEIL(v_ride.distance_km * 3) ELSE 30 END)::int, 30);
  v_trip_end := v_trip_start + (v_duration_min || ' minutes')::interval + v_buffer_interval;

  IF v_trip_start <= (v_now + interval '30 minutes') THEN
    IF UPPER(TRIM(COALESCE(v_new_driver.work_status, ''))) IN ('BUSY', 'OFFLINE') THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'NEW_DRIVER_BUSY',
        'message', format('O novo motorista está indisponível para atendimento imediato (work_status: %s).', v_new_driver.work_status)
      );
    END IF;

    IF v_new_driver.latitude IS NULL OR v_new_driver.longitude IS NULL OR v_new_driver.last_location_at IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'DRIVER_NO_GPS',
        'message', 'Novo motorista não possui coordenadas de GPS cadastradas ou telemetria válida para atendimento imediato.'
      );
    END IF;

    IF v_new_driver.last_location_at < (v_now - interval '60 minutes') THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'DRIVER_GPS_STALE',
        'message', 'Telemetria de localização do novo motorista desatualizada há mais de 60 minutos.'
      );
    END IF;

    SELECT id, status INTO v_active_conflict
    FROM public.rides
    WHERE driver_id = p_new_driver_id
      AND id <> p_ride_id
      AND (
        status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      )
      AND (scheduled_for IS NULL OR scheduled_for <= v_now)
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'NEW_DRIVER_BUSY',
        'message', format('O novo motorista já está em atendimento ativo ou possui atribuição pendente na corrida #%s.', substr(v_active_conflict.id::text, 1, 8))
      );
    END IF;
  END IF;

  SELECT id, scheduled_for INTO v_conflict
  FROM public.rides
  WHERE driver_id = p_new_driver_id
    AND id <> p_ride_id
    AND (
      status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
      OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
    )
    AND scheduled_for IS NOT NULL
    AND (
      scheduled_for,
      scheduled_for + (COALESCE((CASE WHEN distance_km > 0 THEN CEIL(distance_km * 3) ELSE 30 END)::int, 30) || ' minutes')::interval + v_buffer_interval
    ) OVERLAPS (v_trip_start, v_trip_end)
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'SCHEDULE_CONFLICT',
      'message', format('O novo motorista possui conflito de horário com a corrida agendada #%s (%s).', substr(v_conflict.id::text, 1, 8), to_char(v_conflict.scheduled_for, 'DD/MM/YYYY HH24:MI'))
    );
  END IF;

  -- 5. Define status conforme auto_confirm
  IF p_auto_confirm THEN
    v_target_status := 'ACCEPTED'::public.ride_status;
    v_target_dispatch_status := 'CONFIRMED';
  ELSE
    v_target_status := 'SEARCHING'::public.ride_status;
    v_target_dispatch_status := 'ASSIGNED_PENDING_CONFIRMATION';
  END IF;

  -- 7. Seta permissão atômica e atualiza tabelas
  PERFORM set_config('app.atomic_accept', 'true', true);

  UPDATE public.rides
  SET
    previous_driver_id = v_old_driver_id,
    driver_id = p_new_driver_id,
    reassignment_reason = trim(p_reason),
    status = v_target_status,
    dispatch_status = v_target_dispatch_status,
    dispatched_by = v_caller_id,
    dispatched_at = v_now,
    updated_at = v_now
  WHERE id = p_ride_id;

  UPDATE public.corridas
  SET
    previous_driver_id = v_old_driver_id,
    motorista_id = p_new_driver_id,
    driver_id = p_new_driver_id,
    reassignment_reason = trim(p_reason),
    status = CASE WHEN p_auto_confirm THEN 'ACEITA' ELSE 'PENDENTE' END,
    dispatch_status = v_target_dispatch_status,
    updated_at = v_now
  WHERE id = p_ride_id;

  -- 8. Libera motorista anterior APENAS se ele não possuir outras corridas ativas ou pendentes
  -- Não alterar para ONLINE se o motorista estiver OFFLINE
  IF v_old_driver_id IS NOT NULL AND v_old_driver_id <> p_new_driver_id THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.rides
      WHERE driver_id = v_old_driver_id
        AND id <> p_ride_id
        AND (
          status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
          OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
        )
    ) THEN
      UPDATE public.motoristas
      SET work_status = CASE WHEN work_status = 'BUSY' THEN 'ONLINE' ELSE work_status END,
          status_operacional = CASE WHEN status_operacional = 'EM_CORRIDA' THEN 'DISPONIVEL' ELSE status_operacional END,
          updated_at = v_now
      WHERE id = v_old_driver_id
        AND work_status <> 'OFFLINE';
    END IF;
  END IF;

  -- 9. Ocupa novo motorista se imediato E auto-confirmado
  IF p_auto_confirm AND (v_trip_start <= (v_now + interval '10 minutes')) THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA', updated_at = v_now
    WHERE id = p_new_driver_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'REASSIGNED_SUCCESSFULLY',
    'message', 'Corrida reatribuída com sucesso com auditoria completa.',
    'ride_id', p_ride_id,
    'previous_driver_id', v_old_driver_id,
    'new_driver_id', p_new_driver_id,
    'reason', trim(p_reason),
    'dispatch_status', v_target_dispatch_status,
    'auto_confirm', p_auto_confirm
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. RPC ATÔMICA: CRIAÇÃO E DESPACHO ADMINISTRATIVO (admin_create_and_dispatch_ride_atomic)
-- Validação estrita de passageiro, empresa, voucher, tarifa finita (>0) e coordenadas reais
-- p_auto_confirm DEFAULT false: Aguarda confirmação do motorista por padrão
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_create_and_dispatch_ride_atomic(
  p_passenger_id uuid,
  p_pickup_address text,
  p_dropoff_address text,
  p_fare_amount numeric,
  p_distance_km numeric,
  p_payment_method text DEFAULT 'Voucher Corporativo',
  p_driver_id uuid DEFAULT NULL,
  p_dispatch_mode text DEFAULT 'MANUAL',
  p_scheduled_for timestamptz DEFAULT NULL,
  p_pickup_lat numeric DEFAULT NULL,
  p_pickup_lng numeric DEFAULT NULL,
  p_dropoff_lat numeric DEFAULT NULL,
  p_dropoff_lng numeric DEFAULT NULL,
  p_auto_confirm boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_is_admin boolean := false;
  v_passenger RECORD;
  v_driver RECORD;
  v_empresa RECORD;
  v_active_conflict RECORD;
  v_conflict RECORD;
  v_new_ride_id uuid := gen_random_uuid();
  v_now timestamptz := now();
  v_initial_status public.ride_status;
  v_initial_dispatch_status text;
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
  v_buffer_interval interval := interval '15 minutes';
BEGIN
  -- 1. Verificação de permissões de administrador (fail-closed)
  v_is_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR (public.is_admin() IS TRUE)
  );

  IF v_is_admin IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PERMISSION_DENIED',
      'message', 'Apenas administradores podem lançar corridas diretamente pela Central de Despacho.'
    );
  END IF;

  -- 2. Validações financeiras e tarifárias estritas (rejeita NaN, Infinity, zero e negativos)
  IF p_fare_amount IS NULL OR p_fare_amount <= 0 OR p_fare_amount = 'NaN'::numeric OR p_fare_amount = 'Infinity'::numeric OR p_fare_amount = '-Infinity'::numeric THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_FARE_AMOUNT', 'message', 'O valor da tarifa deve ser numérico finito e maior que zero.');
  END IF;

  IF p_distance_km IS NULL OR p_distance_km <= 0 OR p_distance_km = 'NaN'::numeric OR p_distance_km = 'Infinity'::numeric OR p_distance_km = '-Infinity'::numeric THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_DISTANCE', 'message', 'A distância calculada deve ser numérica finita e maior que zero km.');
  END IF;

  IF p_payment_method IS NULL OR UPPER(TRIM(p_payment_method)) NOT IN ('VOUCHER CORPORATIVO', 'VOUCHER', 'PIX', 'CARTÃO DE CRÉDITO', 'CARTAO DE CREDITO', 'CARTÃO DE DÉBITO', 'CARTAO DE DEBITO', 'DINHEIRO') THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_PAYMENT_METHOD', 'message', 'Método de pagamento inválido ou não suportado.');
  END IF;

  -- 3. Validação do passageiro e elegibilidade cadastral/financeira (rejeita bloqueados mesmo com flags inconsistentes)
  SELECT * INTO v_passenger
  FROM public.passageiros
  WHERE id = p_passenger_id::text;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'PASSENGER_NOT_FOUND', 'message', 'Passageiro selecionado não encontrado.');
  END IF;

  IF v_passenger.is_approved IS NOT TRUE
     OR UPPER(TRIM(COALESCE(v_passenger.status, ''))) IN ('BLOQUEADO', 'BLOCKED', 'SUSPENSO', 'SUSPENDED', 'REPROVADO', 'REJECTED', 'INATIVO', 'INACTIVE')
     OR UPPER(TRIM(COALESCE(v_passenger.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PASSENGER_NOT_APPROVED',
      'message', 'Passageiro bloqueado, inativo ou com cadastro pendente de aprovação.'
    );
  END IF;

  -- Validação de Voucher Corporativo (Vínculo e Empresa Ativa)
  IF p_payment_method ILIKE '%voucher%' THEN
    IF v_passenger.voucher_habilitado IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'VOUCHER_NOT_ENABLED',
        'message', 'Passageiro não possui autorização de Voucher Corporativo habilitada em seu cadastro.'
      );
    END IF;

    IF v_passenger.empresa IS NULL OR trim(v_passenger.empresa) = '' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'NO_CORPORATE_AFFILIATION',
        'message', 'Passageiro não possui vínculo com empresa conveniada cadastrado.'
      );
    END IF;

    SELECT * INTO v_empresa
    FROM public.empresas_conveniadas
    WHERE (LOWER(TRIM(name)) = LOWER(TRIM(v_passenger.empresa)) OR LOWER(TRIM(trade_name)) = LOWER(TRIM(v_passenger.empresa)))
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'COMPANY_NOT_FOUND',
        'message', format('Empresa conveniada "%s" associada ao passageiro não foi encontrada.', v_passenger.empresa)
      );
    END IF;

    IF v_empresa.active IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'COMPANY_INACTIVE',
        'message', format('A empresa conveniada "%s" está inativa ou com convênio suspenso.', v_empresa.name)
      );
    END IF;
  END IF;

  -- 4. Validação de coordenadas geográficas reais (-90..90, -180..180)
  IF p_pickup_lat IS NOT NULL AND (p_pickup_lat < -90.0 OR p_pickup_lat > 90.0) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_COORDINATES', 'message', 'Latitude de embarque inválida (-90 a 90).');
  END IF;
  IF p_pickup_lng IS NOT NULL AND (p_pickup_lng < -180.0 OR p_pickup_lng > 180.0) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_COORDINATES', 'message', 'Longitude de embarque inválida (-180 a 180).');
  END IF;
  IF p_dropoff_lat IS NOT NULL AND (p_dropoff_lat < -90.0 OR p_dropoff_lat > 90.0) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_COORDINATES', 'message', 'Latitude de destino inválida (-90 a 90).');
  END IF;
  IF p_dropoff_lng IS NOT NULL AND (p_dropoff_lng < -180.0 OR p_dropoff_lng > 180.0) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_COORDINATES', 'message', 'Longitude de destino inválida (-180 a 180).');
  END IF;

  IF p_driver_id IS NULL AND (p_pickup_lat IS NULL OR p_pickup_lng IS NULL) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'COORDINATES_REQUIRED',
      'message', 'Coordenadas reais de GPS para o ponto de embarque são obrigatórias para despacho com distribuição automática.'
    );
  END IF;

  -- 5. Se houver agendamento, validar data futura
  IF p_scheduled_for IS NOT NULL AND p_scheduled_for < v_now THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PAST_SCHEDULE_TIME',
      'message', 'Data/hora de agendamento não pode estar no passado.'
    );
  END IF;

  -- 6. Se houver motorista selecionado, validar atomicamente com lock
  IF p_driver_id IS NOT NULL THEN
    SELECT * INTO v_driver
    FROM public.motoristas
    WHERE id = p_driver_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_FOUND', 'message', 'Motorista selecionado não encontrado.');
    END IF;

    IF UPPER(TRIM(COALESCE(v_driver.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
      RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_ELIGIBLE', 'message', 'Motorista selecionado não está ativo/aprovado.');
    END IF;

    -- Conflitos de agenda e disponibilidade (inclui ASSIGNED_PENDING_CONFIRMATION)
    v_trip_start := COALESCE(p_scheduled_for, v_now);
    v_duration_min := COALESCE((CASE WHEN p_distance_km > 0 THEN CEIL(p_distance_km * 3) ELSE 30 END)::int, 30);
    v_trip_end := v_trip_start + (v_duration_min || ' minutes')::interval + v_buffer_interval;

    IF v_trip_start <= (v_now + interval '30 minutes') THEN
      IF UPPER(TRIM(COALESCE(v_driver.work_status, ''))) IN ('BUSY', 'OFFLINE') THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'DRIVER_BUSY',
          'message', format('Motorista indisponível para atendimento imediato (work_status: %s).', v_driver.work_status)
        );
      END IF;

      IF v_driver.latitude IS NULL OR v_driver.longitude IS NULL OR v_driver.last_location_at IS NULL THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'DRIVER_NO_GPS',
          'message', 'Motorista não possui coordenadas de GPS cadastradas ou telemetria válida para despacho imediato.'
        );
      END IF;

      IF v_driver.last_location_at < (v_now - interval '60 minutes') THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'DRIVER_GPS_STALE',
          'message', 'Telemetria de localização do motorista desatualizada há mais de 60 minutos.'
        );
      END IF;

      SELECT id, status INTO v_active_conflict
      FROM public.rides
      WHERE driver_id = p_driver_id
        AND (
          status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
          OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
        )
        AND (scheduled_for IS NULL OR scheduled_for <= v_now)
      LIMIT 1;

      IF FOUND THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'DRIVER_BUSY',
          'message', format('Motorista já possui atendimento em andamento ou atribuição pendente (#%s).', substr(v_active_conflict.id::text, 1, 8))
        );
      END IF;
    END IF;

    SELECT id, scheduled_for INTO v_conflict
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND (
        status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      )
      AND scheduled_for IS NOT NULL
      AND (
        scheduled_for,
        scheduled_for + (COALESCE((CASE WHEN distance_km > 0 THEN CEIL(distance_km * 3) ELSE 30 END)::int, 30) || ' minutes')::interval + v_buffer_interval
      ) OVERLAPS (v_trip_start, v_trip_end)
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'SCHEDULE_CONFLICT',
        'message', format('Conflito de agenda: Motorista possui corrida #%s agendada para %s.', substr(v_conflict.id::text, 1, 8), to_char(v_conflict.scheduled_for, 'DD/MM/YYYY HH24:MI'))
      );
    END IF;

    IF p_auto_confirm THEN
      v_initial_status := 'ACCEPTED'::public.ride_status;
      v_initial_dispatch_status := 'CONFIRMED';
    ELSE
      v_initial_status := 'SEARCHING'::public.ride_status;
      v_initial_dispatch_status := 'ASSIGNED_PENDING_CONFIRMATION';
    END IF;
  ELSE
    v_initial_status := 'SEARCHING'::public.ride_status;
    v_initial_dispatch_status := 'IDLE';
  END IF;

  -- 7. Habilita flag de bypass de segurança para criação controlada por admin
  PERFORM set_config('app.atomic_accept', 'true', true);

  -- 8. Inserção na tabela canônica public.rides
  INSERT INTO public.rides (
    id,
    passenger_id,
    passenger_name,
    pickup_address,
    pickup_lat,
    pickup_lng,
    dropoff_address,
    dropoff_lat,
    dropoff_lng,
    fare_amount,
    distance_km,
    payment_method,
    status,
    driver_id,
    dispatch_mode,
    dispatch_status,
    scheduled_for,
    dispatched_by,
    dispatched_at,
    created_at,
    updated_at
  ) VALUES (
    v_new_ride_id,
    p_passenger_id,
    COALESCE(v_passenger.nome_social, v_passenger.nome, v_passenger.nome_completo, 'Passageiro SR'),
    p_pickup_address,
    p_pickup_lat,
    p_pickup_lng,
    p_dropoff_address,
    p_dropoff_lat,
    p_dropoff_lng,
    p_fare_amount,
    p_distance_km,
    p_payment_method,
    v_initial_status,
    p_driver_id,
    p_dispatch_mode,
    v_initial_dispatch_status,
    p_scheduled_for,
    v_caller_id,
    CASE WHEN p_driver_id IS NOT NULL THEN v_now ELSE NULL END,
    v_now,
    v_now
  );

  -- 9. Sincronização em public.corridas (já criada via trigger da Migration 014)
  UPDATE public.corridas
  SET
    dispatch_mode = UPPER(TRIM(COALESCE(p_dispatch_mode, 'MANUAL'))),
    dispatch_status = v_initial_dispatch_status,
    scheduled_for = p_scheduled_for,
    updated_at = v_now
  WHERE id = v_new_ride_id;

  -- 10. Ocupa motorista se imediato E auto-confirmado
  IF p_driver_id IS NOT NULL AND p_auto_confirm AND (p_scheduled_for IS NULL OR p_scheduled_for <= (v_now + interval '10 minutes')) THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA', updated_at = v_now
    WHERE id = p_driver_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'RIDE_CREATED_AND_DISPATCHED',
    'message', 'Corrida criada e registrada no sistema com sucesso.',
    'ride_id', v_new_ride_id,
    'status', v_initial_status::text,
    'dispatch_status', v_initial_dispatch_status,
    'driver_id', p_driver_id,
    'scheduled_for', p_scheduled_for,
    'auto_confirm', p_auto_confirm
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 7. RPCs OPERACIONAIS DO MOTORISTA: CONFIRMAÇÃO E RECUSA DE ATRIBUIÇÃO
-- ------------------------------------------------------------------------------

-- Confirmação de corrida reservada administrativamente (fail-closed, com expiração e verificação de elegibilidade)
CREATE OR REPLACE FUNCTION public.driver_confirm_assigned_ride_atomic(
  p_ride_id uuid,
  p_driver_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_ride RECORD;
  v_driver RECORD;
  v_now timestamptz := now();
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
  v_is_voucher boolean;
BEGIN
  -- 1. Verificação de autenticação e identidade com fail-closed
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'AUTH_REQUIRED', 'message', 'Autenticação necessária.');
  END IF;

  IF v_caller_id <> p_driver_id AND (public.is_admin() IS DISTINCT FROM TRUE) THEN
    RETURN jsonb_build_object('success', false, 'code', 'FORBIDDEN', 'message', 'Não autorizado a confirmar por outro motorista.');
  END IF;

  -- 2. Lock pessimista da corrida (1º na ordem determinística)
  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'RIDE_NOT_FOUND', 'message', 'Corrida não encontrada.');
  END IF;

  IF v_ride.driver_id IS DISTINCT FROM p_driver_id THEN
    RETURN jsonb_build_object('success', false, 'code', 'NOT_ASSIGNED_TO_YOU', 'message', 'Esta corrida não está atribuída a você.');
  END IF;

  -- Idempotência: Se já confirmada, retorna sucesso
  IF v_ride.status::text = 'ACCEPTED' AND v_ride.dispatch_status = 'CONFIRMED' THEN
    RETURN jsonb_build_object('success', true, 'code', 'ALREADY_CONFIRMED', 'message', 'Corrida já confirmada.', 'ride_id', p_ride_id);
  END IF;

  -- Impedir confirmação em estados terminais ou em andamento
  IF v_ride.status::text IN ('ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED') THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_RIDE_STATE', 'message', format('Corrida já em status %s.', v_ride.status));
  END IF;

  -- Confirmar exclusivamente reservas pendentes válidas
  IF v_ride.dispatch_status NOT IN ('ASSIGNED_PENDING_CONFIRMATION', 'CONFIRMED') THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_DISPATCH_STATUS', 'message', format('Não é possível confirmar corrida com status de despacho %s.', v_ride.dispatch_status));
  END IF;

  -- Expiração e Validação de dispatched_at: se atribuída há mais de 15 minutos ou sem data de despacho válida, liberar
  IF v_ride.dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION' AND (v_ride.dispatched_at IS NULL OR v_ride.dispatched_at < (v_now - interval '15 minutes')) THEN
    PERFORM set_config('app.atomic_accept', 'true', true);
    UPDATE public.rides
    SET driver_id = NULL, status = 'SEARCHING'::public.ride_status, dispatch_status = 'EXPIRED', updated_at = v_now
    WHERE id = p_ride_id;

    UPDATE public.corridas
    SET motorista_id = NULL, driver_id = NULL, status = 'PENDENTE', dispatch_status = 'EXPIRED', updated_at = v_now
    WHERE id = p_ride_id;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'ASSIGNMENT_EXPIRED',
      'message', 'O tempo limite de 15 minutos para confirmação da corrida expirou ou o registro de despacho é inválido. A corrida foi devolvida para despacho.'
    );
  END IF;

  -- 3. Lock pessimista do motorista (2º na ordem determinística)
  SELECT * INTO v_driver
  FROM public.motoristas
  WHERE id = p_driver_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_FOUND', 'message', 'Motorista não encontrado.');
  END IF;

  IF UPPER(TRIM(COALESCE(v_driver.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
    RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_ELIGIBLE', 'message', 'Motorista não está aprovado/ativo para operar.');
  END IF;

  IF v_driver.work_status = 'OFFLINE' THEN
    RETURN jsonb_build_object('success', false, 'code', 'DRIVER_OFFLINE', 'message', 'O motorista está offline.');
  END IF;

  -- Janela da corrida atual para validação de disponibilidade e agenda
  v_trip_start := COALESCE(v_ride.scheduled_for, v_now);
  v_duration_min := COALESCE((CASE WHEN v_ride.distance_km > 0 THEN CEIL(v_ride.distance_km * 3) ELSE 30 END)::int, 30);
  v_trip_end := v_trip_start + (v_duration_min || ' minutes')::interval + interval '15 minutes';

  -- Valida se motorista já não está ocupado com outra corrida ativa (unificado com accept_ride_atomic)
  IF (v_ride.scheduled_for IS NULL OR v_ride.scheduled_for <= (v_now + interval '30 minutes')) THEN
    IF v_driver.work_status = 'BUSY'
       OR EXISTS (
         SELECT 1 FROM public.rides
         WHERE driver_id = p_driver_id
           AND id <> p_ride_id
           AND (
             status::text IN ('ARRIVED', 'IN_PROGRESS')
             OR (status::text = 'ACCEPTED' AND (scheduled_for IS NULL OR scheduled_for <= v_now + interval '10 minutes'))
             OR (dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION' AND (scheduled_for IS NULL OR scheduled_for <= v_now + interval '10 minutes'))
           )
       )
       OR EXISTS (
         SELECT 1 FROM public.corridas
         WHERE (motorista_id = p_driver_id OR driver_id = p_driver_id)
           AND id <> p_ride_id
           AND (
             status IN ('A_CAMINHO', 'CHEGOU', 'EM_ANDAMENTO', 'IN_PROGRESS')
             OR (status = 'ACEITA' AND (scheduled_for IS NULL OR scheduled_for <= v_now + interval '10 minutes'))
           )
       ) THEN
      RETURN jsonb_build_object('success', false, 'code', 'DRIVER_ALREADY_BUSY', 'message', 'O motorista já está em atendimento ativo para uma corrida imediata.');
    END IF;
  END IF;

  -- Validação de conflitos de agenda com sobreposição (OVERLAPS)
  IF EXISTS (
    SELECT 1 FROM public.rides
    WHERE driver_id = p_driver_id
      AND id <> p_ride_id
      AND (
        status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      )
      AND scheduled_for IS NOT NULL
      AND (
        scheduled_for,
        scheduled_for + (COALESCE((CASE WHEN distance_km > 0 THEN CEIL(distance_km * 3) ELSE 30 END)::int, 30) || ' minutes')::interval + interval '15 minutes'
      ) OVERLAPS (v_trip_start, v_trip_end)
  ) THEN
    RETURN jsonb_build_object('success', false, 'code', 'SCHEDULE_CONFLICT', 'message', 'O motorista possui outra corrida agendada com sobreposição de horário.');
  END IF;

  -- Validação de modalidades de pagamento permitidas ao motorista (Voucher / Particular)
  v_is_voucher := (LOWER(COALESCE(v_ride.payment_method, '')) LIKE '%voucher%');
  IF v_is_voucher AND NOT COALESCE(v_driver.recebe_voucher, true) THEN
    RETURN jsonb_build_object('success', false, 'code', 'PAYMENT_METHOD_NOT_ALLOWED', 'message', 'Motorista não habilitado para corridas corporativas via Voucher.');
  END IF;

  IF NOT v_is_voucher AND NOT COALESCE(v_driver.recebe_particular, true) THEN
    RETURN jsonb_build_object('success', false, 'code', 'PAYMENT_METHOD_NOT_ALLOWED', 'message', 'Motorista não habilitado para corridas particulares.');
  END IF;

  -- 4. Transição de estado
  PERFORM set_config('app.atomic_accept', 'true', true);

  UPDATE public.rides
  SET
    status = 'ACCEPTED'::public.ride_status,
    dispatch_status = 'CONFIRMED',
    updated_at = v_now
  WHERE id = p_ride_id;

  UPDATE public.corridas
  SET
    status = 'ACEITA',
    dispatch_status = 'CONFIRMED',
    updated_at = v_now
  WHERE id = p_ride_id;

  -- Atualiza o motorista se imediato
  IF (v_ride.scheduled_for IS NULL OR v_ride.scheduled_for <= (v_now + interval '10 minutes')) THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA', updated_at = v_now
    WHERE id = p_driver_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'ASSIGNMENT_CONFIRMED',
    'message', 'Corrida confirmada com sucesso pelo motorista.',
    'ride_id', p_ride_id,
    'driver_id', p_driver_id,
    'status', 'ACCEPTED'
  );
END;
$$;

-- Recusa de corrida reservada administrativamente (libera para reatribuição sem afetar OFFLINE)
CREATE OR REPLACE FUNCTION public.driver_reject_assigned_ride_atomic(
  p_ride_id uuid,
  p_driver_id uuid,
  p_reason text DEFAULT 'Motorista recusou a solicitação'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_ride RECORD;
  v_now timestamptz := now();
BEGIN
  -- 1. Verificação de identidade com fail-closed
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'AUTH_REQUIRED', 'message', 'Autenticação necessária.');
  END IF;

  IF v_caller_id <> p_driver_id AND (public.is_admin() IS DISTINCT FROM TRUE) THEN
    RETURN jsonb_build_object('success', false, 'code', 'FORBIDDEN', 'message', 'Não autorizado a recusar por outro motorista.');
  END IF;

  -- 2. Lock pessimista da corrida (1º na ordem determinística)
  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'RIDE_NOT_FOUND', 'message', 'Corrida não encontrada.');
  END IF;

  IF v_ride.driver_id IS DISTINCT FROM p_driver_id THEN
    RETURN jsonb_build_object('success', false, 'code', 'NOT_ASSIGNED_TO_YOU', 'message', 'Esta corrida não está atribuída a você.');
  END IF;

  -- Validação estrita: aceitar exclusivamente reservas pendentes válidas
  -- Impede categoricamente a regressão de corridas confirmadas (ACCEPTED, CONFIRMED) ou em andamento
  IF v_ride.status::text <> 'SEARCHING' OR v_ride.dispatch_status <> 'ASSIGNED_PENDING_CONFIRMATION' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_RIDE_STATE',
      'message', format('A recusa pelo motorista é permitida exclusivamente para reservas pendentes de confirmação (status atual: %s, despacho: %s). Corridas já aceitas, confirmadas ou em andamento não podem ser recusadas por esta via.', v_ride.status, v_ride.dispatch_status)
    );
  END IF;

  -- 3. Transição atômica
  PERFORM set_config('app.atomic_accept', 'true', true);

  UPDATE public.rides
  SET
    previous_driver_id = p_driver_id,
    driver_id = NULL,
    status = 'SEARCHING'::public.ride_status,
    dispatch_status = 'REJECTED_BY_DRIVER',
    reassignment_reason = trim(p_reason),
    updated_at = v_now
  WHERE id = p_ride_id;

  UPDATE public.corridas
  SET
    previous_driver_id = p_driver_id,
    motorista_id = NULL,
    driver_id = NULL,
    status = 'PENDENTE',
    dispatch_status = 'REJECTED_BY_DRIVER',
    reassignment_reason = trim(p_reason),
    updated_at = v_now
  WHERE id = p_ride_id;

  -- 4. Libera o motorista caso ele não possua outro atendimento ativo ou pendente
  -- Não altera OFFLINE para ONLINE
  IF NOT EXISTS (
    SELECT 1 FROM public.rides
    WHERE driver_id = p_driver_id
      AND id <> p_ride_id
      AND (
        status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      )
  ) THEN
    UPDATE public.motoristas
    SET work_status = CASE WHEN work_status = 'BUSY' THEN 'ONLINE' ELSE work_status END,
        status_operacional = CASE WHEN status_operacional = 'EM_CORRIDA' THEN 'DISPONIVEL' ELSE status_operacional END,
        updated_at = v_now
    WHERE id = p_driver_id
      AND work_status <> 'OFFLINE';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'ASSIGNMENT_REJECTED',
    'message', 'Atribuição recusada pelo motorista. Corrida retornada para a fila de despacho.',
    'ride_id', p_ride_id,
    'rejected_driver_id', p_driver_id,
    'status', 'SEARCHING'
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 8. UNIFICAÇÃO DE LOCKS E PROTEÇÃO DE RESERVAS EM accept_ride_atomic
-- Ordem determinística de locks: 1º rides, 2º motoristas
-- Impede que motoristas aceitem corridas reservadas para outro motorista
-- ------------------------------------------------------------------------------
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
  v_now timestamptz := now();
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Não autenticado.';
  END IF;

  -- Exige que o chamador seja o próprio motorista ou administrador (fail-closed)
  IF v_caller_id <> p_driver_id AND (public.is_admin() IS DISTINCT FROM TRUE) THEN
    RAISE EXCEPTION 'Não autorizado a aceitar corridas em nome de outro motorista.';
  END IF;

  -- 1. Pessimistic lock na corrida em public.rides (1º na ordem determinística)
  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Fallback de compatibilidade para corridas criadas em public.corridas
    IF EXISTS (SELECT 1 FROM public.corridas WHERE id = p_ride_id) THEN
      SELECT * INTO v_ride
      FROM public.corridas
      WHERE id = p_ride_id
      FOR UPDATE;

      IF UPPER(TRIM(COALESCE(v_ride.status, ''))) <> 'PENDENTE' THEN
        RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: Esta corrida já foi aceita ou cancelada.';
      END IF;

      -- 2. Lock no motorista
      SELECT * INTO v_driver
      FROM public.motoristas
      WHERE id = p_driver_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'DRIVER_NOT_FOUND: Motorista não cadastrado.';
      END IF;

      IF UPPER(TRIM(COALESCE(v_driver.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
        RAISE EXCEPTION 'DRIVER_NOT_APPROVED: O motorista não está aprovado para operar.';
      END IF;

      IF v_driver.work_status = 'BUSY'
         OR EXISTS (
           SELECT 1 FROM public.rides
           WHERE driver_id = p_driver_id
             AND (status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS') OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION')
         )
         OR EXISTS (
           SELECT 1 FROM public.corridas
           WHERE (motorista_id = p_driver_id OR driver_id = p_driver_id)
             AND status IN ('ACEITA', 'A_CAMINHO', 'CHEGOU', 'EM_ANDAMENTO', 'IN_PROGRESS')
         ) THEN
        RAISE EXCEPTION 'DRIVER_ALREADY_BUSY: O motorista já está em uma corrida ativa.';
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
          dispatch_status = 'CONFIRMED',
          updated_at = v_now
      WHERE id = p_ride_id AND UPPER(TRIM(COALESCE(status, ''))) = 'PENDENTE';

      GET DIAGNOSTICS v_rows_affected = ROW_COUNT;
      IF v_rows_affected = 0 THEN
        RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: Concorrência detectada, corrida já aceita.';
      END IF;

      UPDATE public.motoristas
      SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA', updated_at = v_now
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

  -- Validação de expiração de reserva (limite de 15 minutos e rejeição de dispatched_at nulo)
  IF v_ride.dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION' AND (v_ride.dispatched_at IS NULL OR v_ride.dispatched_at < (v_now - interval '15 minutes')) THEN
    RAISE EXCEPTION 'ASSIGNMENT_EXPIRED: O prazo de confirmação da reserva expirou ou a data de despacho é inválida (limite de 15 minutos).';
  END IF;

  -- Proteção de Reserva Administrativa:
  -- Se corrida está reservada para outro motorista, rejeita aceite convencional
  IF v_ride.dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION' AND v_ride.driver_id IS NOT NULL AND v_ride.driver_id <> p_driver_id THEN
    RAISE EXCEPTION 'RIDE_RESERVED_FOR_ANOTHER_DRIVER: Esta corrida foi reservada administrativamente para outro motorista.';
  END IF;

  -- Se já estiver aceita por outro motorista ou cancelada
  IF v_ride.status::text <> 'SEARCHING' OR (v_ride.driver_id IS NOT NULL AND v_ride.driver_id <> p_driver_id) THEN
    RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: A corrida não está mais disponível.';
  END IF;

  -- 2. Pessimistic lock no motorista em public.motoristas (2º na ordem determinística)
  SELECT * INTO v_driver
  FROM public.motoristas
  WHERE id = p_driver_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DRIVER_NOT_FOUND: Motorista não cadastrado.';
  END IF;

  IF UPPER(TRIM(COALESCE(v_driver.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
    RAISE EXCEPTION 'DRIVER_NOT_APPROVED: O motorista não está aprovado para operar.';
  END IF;

  -- Janela da corrida atual
  v_trip_start := COALESCE(v_ride.scheduled_for, v_now);
  v_duration_min := COALESCE((CASE WHEN v_ride.distance_km > 0 THEN CEIL(v_ride.distance_km * 3) ELSE 30 END)::int, 30);
  v_trip_end := v_trip_start + (v_duration_min || ' minutes')::interval + interval '15 minutes';

  -- Valida se motorista já está em atendimento ativo para corrida imediata (não bloqueia agendamento futuro sem conflito)
  IF (v_ride.scheduled_for IS NULL OR v_ride.scheduled_for <= (v_now + interval '30 minutes')) THEN
    IF v_driver.work_status = 'BUSY'
       OR EXISTS (
         SELECT 1 FROM public.rides
         WHERE driver_id = p_driver_id
           AND id <> p_ride_id
           AND (
             status::text IN ('ARRIVED', 'IN_PROGRESS')
             OR (status::text = 'ACCEPTED' AND (scheduled_for IS NULL OR scheduled_for <= v_now + interval '10 minutes'))
             OR (dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION' AND (scheduled_for IS NULL OR scheduled_for <= v_now + interval '10 minutes'))
           )
       )
       OR EXISTS (
         SELECT 1 FROM public.corridas
         WHERE (motorista_id = p_driver_id OR driver_id = p_driver_id)
           AND id <> p_ride_id
           AND (
             status IN ('A_CAMINHO', 'CHEGOU', 'EM_ANDAMENTO', 'IN_PROGRESS')
             OR (status = 'ACEITA' AND (scheduled_for IS NULL OR scheduled_for <= v_now + interval '10 minutes'))
           )
       ) THEN
      RAISE EXCEPTION 'DRIVER_ALREADY_BUSY: O motorista já está em atendimento ativo para uma corrida imediata.';
    END IF;
  END IF;

  -- Validação de conflitos de agenda com sobreposição (OVERLAPS)
  IF EXISTS (
    SELECT 1 FROM public.rides
    WHERE driver_id = p_driver_id
      AND id <> p_ride_id
      AND (
        status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        OR dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      )
      AND scheduled_for IS NOT NULL
      AND (
        scheduled_for,
        scheduled_for + (COALESCE((CASE WHEN distance_km > 0 THEN CEIL(distance_km * 3) ELSE 30 END)::int, 30) || ' minutes')::interval + interval '15 minutes'
      ) OVERLAPS (v_trip_start, v_trip_end)
  ) THEN
    RAISE EXCEPTION 'SCHEDULE_CONFLICT: O motorista possui outra corrida agendada com sobreposição de horário.';
  END IF;

  -- Validação de modalidades de pagamento permitidas ao motorista
  v_is_voucher := (LOWER(COALESCE(v_ride.payment_method, '')) LIKE '%voucher%');
  IF v_is_voucher AND NOT COALESCE(v_driver.recebe_voucher, true) THEN
    RAISE EXCEPTION 'PAYMENT_METHOD_NOT_ALLOWED: Motorista não habilitado para corridas corporativas via Voucher.';
  END IF;

  IF NOT v_is_voucher AND NOT COALESCE(v_driver.recebe_particular, true) THEN
    RAISE EXCEPTION 'PAYMENT_METHOD_NOT_ALLOWED: Motorista não habilitado para corridas particulares.';
  END IF;

  -- Autoriza o trigger a permitir a atribuição
  PERFORM set_config('app.atomic_accept', 'true', true);

  -- Atualização atômica CAS
  UPDATE public.rides
  SET driver_id = p_driver_id,
      status = 'ACCEPTED'::public.ride_status,
      dispatch_status = 'CONFIRMED',
      updated_at = v_now
  WHERE id = p_ride_id
    AND status = 'SEARCHING'::public.ride_status
    AND (driver_id IS NULL OR driver_id = p_driver_id);

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;
  IF v_rows_affected = 0 THEN
    RAISE EXCEPTION 'RIDE_ALREADY_TAKEN: Concorrência detectada, corrida aceita por outro motorista.';
  END IF;

  -- Sincroniza espelho legado public.corridas
  IF EXISTS (SELECT 1 FROM public.corridas WHERE id = p_ride_id) THEN
    UPDATE public.corridas
    SET motorista_id = p_driver_id,
        driver_id = p_driver_id,
        status = 'ACEITA',
        dispatch_status = 'CONFIRMED',
        updated_at = v_now
    WHERE id = p_ride_id;
  END IF;

  -- Atualiza o status do motorista para BUSY apenas se a corrida for imediata
  IF v_ride.scheduled_for IS NULL OR v_ride.scheduled_for <= (v_now + interval '10 minutes') THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY',
        status_operacional = 'EM_CORRIDA',
        updated_at = v_now
    WHERE id = p_driver_id;
  END IF;

  PERFORM set_config('app.atomic_accept', '', true);

  RETURN jsonb_build_object(
    'success', true,
    'ride_id', p_ride_id,
    'driver_id', p_driver_id,
    'status', 'ACCEPTED'
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 9.1 FUNÇÃO INTERNA OPERACIONAL: EXPIRAÇÃO DE ATRIBUIÇÕES PENDENTES
-- (Privilégios mínimos, sem dependência de JWT, uso interno pelo agendador)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_expire_pending_assignments(
  p_timeout_minutes int DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_expired_count int := 0;
  v_now timestamptz := now();
  v_threshold timestamptz := v_now - (p_timeout_minutes || ' minutes')::interval;
  v_expired_ids uuid[];
  v_released_driver_ids uuid[];
BEGIN
  PERFORM set_config('app.atomic_accept', 'true', true);

  -- 1. Captura prévia com lock pessimista dos IDs das corridas e dos motoristas ANTES do update
  WITH locked_rides AS (
    SELECT id, driver_id
    FROM public.rides
    WHERE dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
      AND status = 'SEARCHING'::public.ride_status
      AND (dispatched_at IS NULL OR dispatched_at < v_threshold)
    FOR UPDATE
  )
  SELECT
    COALESCE(array_agg(id), ARRAY[]::uuid[]),
    COALESCE(array_agg(driver_id) FILTER (WHERE driver_id IS NOT NULL), ARRAY[]::uuid[])
  INTO v_expired_ids, v_released_driver_ids
  FROM locked_rides;

  v_expired_count := COALESCE(array_length(v_expired_ids, 1), 0);

  -- Sincroniza public.corridas e public.rides ESTRITAMENTE pelos mesmos IDs atualizados
  IF v_expired_count > 0 THEN
    UPDATE public.rides
    SET driver_id = NULL,
        status = 'SEARCHING'::public.ride_status,
        dispatch_status = 'EXPIRED',
        updated_at = v_now
    WHERE id = ANY(v_expired_ids);

    UPDATE public.corridas
    SET motorista_id = NULL,
        driver_id = NULL,
        status = 'PENDENTE',
        dispatch_status = 'EXPIRED',
        updated_at = v_now
    WHERE id = ANY(v_expired_ids);

    -- Libera com segurança os motoristas que ficaram sem corridas ativas (preserva OFFLINE)
    IF array_length(v_released_driver_ids, 1) > 0 THEN
      UPDATE public.motoristas m
      SET work_status = CASE WHEN m.work_status = 'BUSY' THEN 'ONLINE' ELSE m.work_status END,
          status_operacional = CASE WHEN m.status_operacional = 'EM_CORRIDA' THEN 'DISPONIVEL' ELSE m.status_operacional END,
          updated_at = v_now
      WHERE m.id = ANY(v_released_driver_ids)
        AND m.work_status <> 'OFFLINE'
        AND NOT EXISTS (
          SELECT 1 FROM public.rides r
          WHERE r.driver_id = m.id
            AND r.id <> ALL(v_expired_ids)
            AND (
              r.status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
              OR r.dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION'
            )
        );
    END IF;
  END IF;

  PERFORM set_config('app.atomic_accept', '', true);

  RETURN jsonb_build_object(
    'success', true,
    'expired_count', v_expired_count,
    'expired_ride_ids', v_expired_ids,
    'timeout_minutes', p_timeout_minutes
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 9.2 RPC PÚBLICA ADMINISTRATIVA: EXPIRAÇÃO DE ATRIBUIÇÕES PENDENTES
-- (Requer perfil de administrador ou service_role via JWT)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_expire_pending_assignments(
  p_timeout_minutes int DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_is_admin boolean := false;
BEGIN
  v_is_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR (public.is_admin() IS TRUE)
  );

  IF v_is_admin IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object('success', false, 'code', 'PERMISSION_DENIED', 'message', 'Apenas administradores podem executar limpeza de atribuições expiradas.');
  END IF;

  RETURN public.internal_expire_pending_assignments(p_timeout_minutes);
END;
$$;

-- ------------------------------------------------------------------------------
-- 9.3 FUNÇÃO DE EXECUÇÃO AGENDADA VIA PG_CRON
-- (Lança EXCEPTION se success=false gerando falha observável no cron)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cron_expire_pending_assignments(
  p_timeout_minutes int DEFAULT 15
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.internal_expire_pending_assignments(p_timeout_minutes);
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'CRON_EXPIRE_FAILED: %', COALESCE(v_res->>'message', v_res->>'code', 'Falha na rotina agendada de expiracao.');
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 10. PERMISSÕES DE EXECUÇÃO
-- ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_reassign_ride_atomic(uuid, uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reassign_ride_atomic(uuid, uuid, text, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.driver_confirm_assigned_ride_atomic(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_confirm_assigned_ride_atomic(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.driver_reject_assigned_ride_atomic(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_reject_assigned_ride_atomic(uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.accept_ride_atomic(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_ride_atomic(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_expire_pending_assignments(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_expire_pending_assignments(int) TO authenticated, service_role;

-- Restrição estrita de privilégios mínimos para as funções internas e agendadas
REVOKE ALL ON FUNCTION public.internal_expire_pending_assignments(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.internal_expire_pending_assignments(int) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.cron_expire_pending_assignments(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_expire_pending_assignments(int) TO postgres, service_role;

-- ------------------------------------------------------------------------------
-- 11. AGENDAMENTO PERIÓDICO SEGURO E IDEMPOTENTE (pg_cron)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  v_has_cron boolean := false;
BEGIN
  -- Tenta habilitar pg_cron se estiver disponível no ambiente
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    v_has_cron := true;
  EXCEPTION WHEN OTHERS THEN
    v_has_cron := false;
    RAISE NOTICE 'pg_cron não pôde ser inicializado automaticamente: %', SQLERRM;
  END;

  IF v_has_cron OR EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      -- Desagenda job anterior de mesmo nome para idempotência estrita
      PERFORM cron.unschedule('cron_admin_expire_pending_assignments')
      WHERE EXISTS (
        SELECT 1 FROM cron.job WHERE jobname = 'cron_admin_expire_pending_assignments'
      );

      -- Agenda a verificação periódica a cada 2 minutos (timeout de 15 minutos)
      PERFORM cron.schedule(
        'cron_admin_expire_pending_assignments',
        '*/2 * * * *',
        'SELECT public.cron_expire_pending_assignments(15);'
      );
      RAISE NOTICE 'Job cron_admin_expire_pending_assignments agendado com sucesso (*/2 * * * *).';
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Aviso ao configurar cron job: %', SQLERRM;
    END;
  ELSE
    RAISE NOTICE 'pg_cron não ativo no catálogo. O agendamento periódico poderá ser executado via Supabase Edge Function, Worker ou pg_cron.';
  END IF;
END;
$$;

COMMIT;
