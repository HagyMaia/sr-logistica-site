-- ==============================================================================
-- MIGRATION 015: CENTRAL DE DESPACHO INTELIGENTE, AGENDAMENTO E ATRIBUIÇÃO ATÔMICA
-- SR Logística: Admin Dispatch, Agendamento Futuro e Geolocalização
-- Compatibilidade Estrita: Preserva 100% da Migration 014 e triggers anti-tampering
-- Concorrência: Serialização por SELECT ... FOR UPDATE e OVERLAPS dinâmico de intervalos
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. COLUNAS OPERACIONAIS EM public.rides
-- ------------------------------------------------------------------------------
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS scheduled_for timestamptz;
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS dispatch_mode text DEFAULT 'MANUAL';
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
ALTER TABLE public.corridas ADD COLUMN IF NOT EXISTS reassignment_reason text;
ALTER TABLE public.corridas ADD COLUMN IF NOT EXISTS previous_driver_id uuid;

-- ------------------------------------------------------------------------------
-- 3. COLUNAS DE GEOLOCALIZAÇÃO E STATUS OPERACIONAL EM public.motoristas
-- ------------------------------------------------------------------------------
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS latitude numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS longitude numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS lat numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS lng numeric(10, 7);
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS last_location_at timestamptz DEFAULT now();
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS is_online boolean DEFAULT false;
ALTER TABLE public.motoristas ADD COLUMN IF NOT EXISTS status_operacional text DEFAULT 'DISPONIVEL';

CREATE INDEX IF NOT EXISTS idx_motoristas_coords ON public.motoristas (latitude, longitude) WHERE latitude IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_motoristas_online ON public.motoristas (is_online, status, work_status);

-- ------------------------------------------------------------------------------
-- Trigger para sincronização bidirecional entre (latitude, longitude) e (lat, lng)
-- e atualização contínua de last_location_at (previne duplicidade e divergência)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_motoristas_location_sync_and_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- Sincroniza latitude <-> lat
  IF NEW.latitude IS NOT NULL AND (NEW.lat IS NULL OR NEW.latitude IS DISTINCT FROM OLD.latitude) THEN
    NEW.lat := NEW.latitude;
  ELSIF NEW.lat IS NOT NULL AND (NEW.latitude IS NULL OR NEW.lat IS DISTINCT FROM OLD.lat) THEN
    NEW.latitude := NEW.lat;
  END IF;

  -- Sincroniza longitude <-> lng
  IF NEW.longitude IS NOT NULL AND (NEW.lng IS NULL OR NEW.longitude IS DISTINCT FROM OLD.longitude) THEN
    NEW.lng := NEW.longitude;
  ELSIF NEW.lng IS NOT NULL AND (NEW.longitude IS NULL OR NEW.lng IS DISTINCT FROM OLD.lng) THEN
    NEW.longitude := NEW.lng;
  END IF;

  -- Atualiza timestamp de telemetria se qualquer coordenada mudou
  IF (NEW.latitude IS DISTINCT FROM OLD.latitude) 
     OR (NEW.longitude IS DISTINCT FROM OLD.longitude)
     OR (NEW.lat IS DISTINCT FROM OLD.lat)
     OR (NEW.lng IS DISTINCT FROM OLD.lng) THEN
    NEW.last_location_at := timezone('utc'::text, now());
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_motoristas_location_timestamp ON public.motoristas;
CREATE TRIGGER trg_update_motoristas_location_timestamp
BEFORE UPDATE ON public.motoristas
FOR EACH ROW
EXECUTE FUNCTION public.trg_motoristas_location_sync_and_timestamp();

-- ------------------------------------------------------------------------------
-- 4. RPC ATÔMICA: ATRIBUIÇÃO E DESPACHO ADMINISTRATIVO (admin_dispatch_ride_atomic)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_dispatch_ride_atomic(
  p_ride_id uuid,
  p_driver_id uuid,
  p_dispatch_mode text DEFAULT 'MANUAL',
  p_scheduled_for timestamptz DEFAULT NULL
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
  v_now timestamptz := timezone('utc'::text, now());
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
  v_buffer_interval interval := interval '15 minutes';
BEGIN
  -- 1. Verificação estrita de privilégios de administrador (Migration 014)
  v_is_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR public.is_admin()
  );

  IF v_is_admin IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PERMISSION_DENIED',
      'message', 'Apenas administradores homologados podem executar despacho de corridas.'
    );
  END IF;

  -- 2. Lock pessimista da corrida em public.rides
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

  -- Impedir atribuição de corrida já finalizada ou cancelada
  IF v_ride.status::text IN ('COMPLETED', 'CANCELLED') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_RIDE_STATE',
      'message', format('Não é possível despachar corrida no status terminal %s.', v_ride.status)
    );
  END IF;

  -- 3. Lock pessimista do motorista em public.motoristas (Prevenção de Deadlocks e Concorrência Simultânea)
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

  -- 4. Cálculo dinâmico de janela da viagem (Duração estimada + deslocamento + margem operacional)
  v_trip_start := COALESCE(p_scheduled_for, v_now);
  IF p_scheduled_for IS NOT NULL AND p_scheduled_for < (v_now - interval '5 minutes') THEN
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

  -- 5. Validação de Conflitos de Agenda
  -- 5A: Conflito com corrida ativa imediata do motorista
  IF v_trip_start <= (v_now + interval '30 minutes') THEN
    SELECT id, status, created_at, distance_km INTO v_active_conflict
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND id <> p_ride_id
      AND status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
      AND (scheduled_for IS NULL OR scheduled_for <= v_now)
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'DRIVER_CURRENTLY_BUSY',
        'message', format('Motorista já está em atendimento ativo na corrida #%s (status: %s). Aguarde a conclusão da viagem.', substr(v_active_conflict.id::text, 1, 8), v_active_conflict.status)
      );
    END IF;
  END IF;

  -- 5B: Conflito com agendamentos futuros concorrentes utilizando OVERLAPS
  SELECT id, scheduled_for, distance_km INTO v_conflict
  FROM public.rides
  WHERE driver_id = p_driver_id
    AND id <> p_ride_id
    AND status::text IN ('ACCEPTED', 'ASSIGNED', 'ARRIVED', 'IN_PROGRESS')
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
      'message', format('Conflito de agenda: O motorista já possui a corrida #%s agendada para %s com sobreposição estimada de horário.', substr(v_conflict.id::text, 1, 8), to_char(v_conflict.scheduled_for, 'DD/MM/YYYY HH24:MI'))
    );
  END IF;

  -- 6. Habilita flag atômica para validação das triggers da Migration 014
  PERFORM set_config('app.atomic_accept', 'true', true);

  -- 7. Atualização atômica em public.rides
  UPDATE public.rides
  SET
    driver_id = p_driver_id,
    driver_name = COALESCE(v_driver.nome_social, v_driver.nome, v_driver.nome_completo, 'Motorista SR'),
    driver_phone = COALESCE(v_driver.telefone, v_driver.whatsapp, ''),
    driver_vehicle = CONCAT_WS(' ', v_driver.marca_veiculo, v_driver.modelo_veiculo, CASE WHEN v_driver.placa_veiculo IS NOT NULL THEN '• ' || v_driver.placa_veiculo ELSE '' END),
    driver_rating = v_driver.rating,
    status = 'ACCEPTED'::public.ride_status,
    accepted_at = COALESCE(accepted_at, v_now),
    scheduled_for = p_scheduled_for,
    dispatch_mode = UPPER(TRIM(COALESCE(p_dispatch_mode, 'MANUAL'))),
    dispatched_by = v_caller_id,
    dispatched_at = v_now,
    updated_at = v_now
  WHERE id = p_ride_id;

  -- 8. Sincronização atômica em public.corridas
  UPDATE public.corridas
  SET
    motorista_id = p_driver_id,
    driver_id = p_driver_id,
    status = 'ACEITA',
    scheduled_for = p_scheduled_for,
    dispatch_mode = UPPER(TRIM(COALESCE(p_dispatch_mode, 'MANUAL'))),
    updated_at = v_now
  WHERE id = p_ride_id OR ride_id = p_ride_id;

  -- 9. Atualização de status operacional do motorista (se despacho imediato)
  IF p_scheduled_for IS NULL OR p_scheduled_for <= (v_now + interval '10 minutes') THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA'
    WHERE id = p_driver_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'DISPATCHED_SUCCESSFULLY',
    'message', 'Corrida despachada com sucesso com trava transacional.',
    'ride_id', p_ride_id,
    'driver_id', p_driver_id,
    'driver_name', COALESCE(v_driver.nome_social, v_driver.nome, v_driver.nome_completo),
    'status', 'ACCEPTED',
    'scheduled_for', p_scheduled_for
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. RPC ATÔMICA: REATRIBUIÇÃO ADMINISTRATIVA COM AUDITORIA (admin_reassign_ride_atomic)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_reassign_ride_atomic(
  p_ride_id uuid,
  p_new_driver_id uuid,
  p_reason text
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
  v_old_driver_id uuid;
  v_active_conflict RECORD;
  v_conflict RECORD;
  v_now timestamptz := timezone('utc'::text, now());
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
  v_buffer_interval interval := interval '15 minutes';
BEGIN
  -- 1. Permissões de administrador
  v_is_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR public.is_admin()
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

  -- 2. Lock pessimista da corrida
  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'RIDE_NOT_FOUND', 'message', 'Corrida não encontrada.');
  END IF;

  -- Bloquear reatribuição se viagem já tiver sido iniciada ou terminada
  IF v_ride.status::text IN ('IN_PROGRESS', 'COMPLETED', 'CANCELLED') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'LOCKED_STATE',
      'message', format('Não é permitido reatribuir corrida em status %s.', v_ride.status)
    );
  END IF;

  -- 3. Lock pessimista do novo motorista
  SELECT * INTO v_new_driver
  FROM public.motoristas
  WHERE id = p_new_driver_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_FOUND', 'message', 'Novo motorista não encontrado.');
  END IF;

  IF UPPER(TRIM(COALESCE(v_new_driver.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
    RETURN jsonb_build_object('success', false, 'code', 'DRIVER_NOT_ELIGIBLE', 'message', 'Novo motorista não está aprovado/ativo.');
  END IF;

  -- 4. Verificação de conflitos de agenda para o novo motorista
  v_trip_start := COALESCE(v_ride.scheduled_for, v_now);
  v_duration_min := COALESCE((CASE WHEN v_ride.distance_km > 0 THEN CEIL(v_ride.distance_km * 3) ELSE 30 END)::int, 30);
  v_trip_end := v_trip_start + (v_duration_min || ' minutes')::interval + v_buffer_interval;

  IF v_trip_start <= (v_now + interval '30 minutes') THEN
    SELECT id, status INTO v_active_conflict
    FROM public.rides
    WHERE driver_id = p_new_driver_id
      AND id <> p_ride_id
      AND status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
      AND (scheduled_for IS NULL OR scheduled_for <= v_now)
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'NEW_DRIVER_BUSY',
        'message', format('O novo motorista já está em atendimento ativo na corrida #%s.', substr(v_active_conflict.id::text, 1, 8))
      );
    END IF;
  END IF;

  SELECT id, scheduled_for INTO v_conflict
  FROM public.rides
  WHERE driver_id = p_new_driver_id
    AND id <> p_ride_id
    AND status::text IN ('ACCEPTED', 'ASSIGNED', 'ARRIVED', 'IN_PROGRESS')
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

  v_old_driver_id := v_ride.driver_id;

  -- 5. Seta permissão atômica e atualiza tabelas
  PERFORM set_config('app.atomic_accept', 'true', true);

  UPDATE public.rides
  SET
    previous_driver_id = v_old_driver_id,
    driver_id = p_new_driver_id,
    driver_name = COALESCE(v_new_driver.nome_social, v_new_driver.nome, v_new_driver.nome_completo, 'Motorista SR'),
    driver_phone = COALESCE(v_new_driver.telefone, v_new_driver.whatsapp, ''),
    driver_vehicle = CONCAT_WS(' ', v_new_driver.marca_veiculo, v_new_driver.modelo_veiculo, CASE WHEN v_new_driver.placa_veiculo IS NOT NULL THEN '• ' || v_new_driver.placa_veiculo ELSE '' END),
    driver_rating = v_new_driver.rating,
    reassignment_reason = trim(p_reason),
    status = 'ACCEPTED'::public.ride_status,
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
    status = 'ACEITA',
    updated_at = v_now
  WHERE id = p_ride_id OR ride_id = p_ride_id;

  -- 6. Libera motorista anterior
  IF v_old_driver_id IS NOT NULL AND v_old_driver_id <> p_new_driver_id THEN
    UPDATE public.motoristas
    SET work_status = 'AVAILABLE', status_operacional = 'DISPONIVEL'
    WHERE id = v_old_driver_id;
  END IF;

  -- 7. Ocupa novo motorista se imediato
  IF v_trip_start <= (v_now + interval '10 minutes') THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA'
    WHERE id = p_new_driver_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'REASSIGNED_SUCCESSFULLY',
    'message', 'Corrida reatribuída com sucesso com auditoria completa.',
    'ride_id', p_ride_id,
    'previous_driver_id', v_old_driver_id,
    'new_driver_id', p_new_driver_id,
    'reason', trim(p_reason)
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. RPC ATÔMICA: CRIAÇÃO E DESPACHO ADMINISTRATIVO (admin_create_and_dispatch_ride_atomic)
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
  p_dropoff_lng numeric DEFAULT NULL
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
  v_active_conflict RECORD;
  v_conflict RECORD;
  v_new_ride_id uuid := gen_random_uuid();
  v_now timestamptz := timezone('utc'::text, now());
  v_initial_status public.ride_status;
  v_trip_start timestamptz;
  v_trip_end timestamptz;
  v_duration_min int;
  v_buffer_interval interval := interval '15 minutes';
BEGIN
  -- 1. Verificação de permissões
  v_is_admin := (
    COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    OR public.is_admin()
  );

  IF v_is_admin IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PERMISSION_DENIED',
      'message', 'Apenas administradores podem lançar corridas diretamente pela Central de Despacho.'
    );
  END IF;

  -- 2. Validação do passageiro e elegibilidade cadastral/financeira
  SELECT * INTO v_passenger
  FROM public.passageiros
  WHERE id = p_passenger_id::text;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'PASSENGER_NOT_FOUND', 'message', 'Passageiro selecionado não encontrado.');
  END IF;

  IF v_passenger.is_approved IS DISTINCT FROM TRUE AND UPPER(TRIM(COALESCE(v_passenger.status, ''))) NOT IN ('APROVADO', 'APPROVED', 'ATIVO', 'ACTIVE') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PASSENGER_NOT_APPROVED',
      'message', 'Passageiro não possui cadastro aprovado para realização de corridas.'
    );
  END IF;

  IF p_payment_method ILIKE '%voucher%' THEN
    IF v_passenger.voucher_habilitado IS DISTINCT FROM TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'VOUCHER_NOT_ENABLED',
        'message', 'Passageiro não possui autorização de Voucher Corporativo habilitada.'
      );
    END IF;

    IF v_passenger.empresa IS NULL OR trim(v_passenger.empresa) = '' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'NO_CORPORATE_AFFILIATION',
        'message', 'Passageiro não possui vínculo com empresa conveniada cadastrado.'
      );
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.empresas_conveniadas
      WHERE (LOWER(TRIM(name)) = LOWER(TRIM(v_passenger.empresa)) OR LOWER(TRIM(trade_name)) = LOWER(TRIM(v_passenger.empresa)))
        AND active = false
    ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'COMPANY_INACTIVE',
        'message', 'A empresa conveniada associada ao passageiro está inativa ou suspensa.'
      );
    END IF;
  END IF;

  -- 3. Validação de coordenadas geográficas reais (sem inventar coordenadas)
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

  -- Se for distribuição automática (sem motorista pré-selecionado), coordenadas reais de embarque são obrigatórias
  IF p_driver_id IS NULL AND (p_pickup_lat IS NULL OR p_pickup_lng IS NULL) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'COORDINATES_REQUIRED',
      'message', 'Coordenadas reais de GPS para o ponto de embarque são obrigatórias para despacho com distribuição automática por proximidade.'
    );
  END IF;

  -- 3. Se houver motorista selecionado, validar atomicamente com lock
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

    -- Conflitos de agenda
    v_trip_start := COALESCE(p_scheduled_for, v_now);
    v_duration_min := COALESCE((CASE WHEN p_distance_km > 0 THEN CEIL(p_distance_km * 3) ELSE 30 END)::int, 30);
    v_trip_end := v_trip_start + (v_duration_min || ' minutes')::interval + v_buffer_interval;

    IF v_trip_start <= (v_now + interval '30 minutes') THEN
      SELECT id, status INTO v_active_conflict
      FROM public.rides
      WHERE driver_id = p_driver_id
        AND status::text IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
        AND (scheduled_for IS NULL OR scheduled_for <= v_now)
      LIMIT 1;

      IF FOUND THEN
        RETURN jsonb_build_object(
          'success', false,
          'code', 'DRIVER_BUSY',
          'message', format('Motorista já possui atendimento em andamento (#%s). Desmarque o motorista para distribuição automática ou selecione outro.', substr(v_active_conflict.id::text, 1, 8))
        );
      END IF;
    END IF;

    SELECT id, scheduled_for INTO v_conflict
    FROM public.rides
    WHERE driver_id = p_driver_id
      AND status::text IN ('ACCEPTED', 'ASSIGNED', 'ARRIVED', 'IN_PROGRESS')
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

    v_initial_status := 'ACCEPTED'::public.ride_status;
  ELSE
    v_initial_status := 'SEARCHING'::public.ride_status;
  END IF;

  -- 4. Habilita flag de bypass de segurança para criação controlada por admin
  PERFORM set_config('app.atomic_accept', 'true', true);

  -- 5. Inserção na tabela public.rides
  INSERT INTO public.rides (
    id,
    passenger_id,
    passenger_name,
    passenger_phone,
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
    driver_name,
    driver_phone,
    driver_vehicle,
    driver_rating,
    accepted_at,
    dispatch_mode,
    scheduled_for,
    dispatched_by,
    dispatched_at,
    created_at,
    updated_at
  ) VALUES (
    v_new_ride_id,
    p_passenger_id,
    COALESCE(v_passenger.nome_social, v_passenger.nome, v_passenger.nome_completo, 'Passageiro SR'),
    COALESCE(v_passenger.telefone, v_passenger.whatsapp, ''),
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
    CASE WHEN p_driver_id IS NOT NULL THEN COALESCE(v_driver.nome_social, v_driver.nome, v_driver.nome_completo, 'Motorista SR') ELSE NULL END,
    CASE WHEN p_driver_id IS NOT NULL THEN COALESCE(v_driver.telefone, v_driver.whatsapp, '') ELSE NULL END,
    CASE WHEN p_driver_id IS NOT NULL THEN CONCAT_WS(' ', v_driver.marca_veiculo, v_driver.modelo_veiculo, CASE WHEN v_driver.placa_veiculo IS NOT NULL THEN '• ' || v_driver.placa_veiculo ELSE '' END) ELSE NULL END,
    CASE WHEN p_driver_id IS NOT NULL THEN v_driver.rating ELSE NULL END,
    CASE WHEN p_driver_id IS NOT NULL THEN v_now ELSE NULL END,
    p_dispatch_mode,
    p_scheduled_for,
    v_caller_id,
    CASE WHEN p_driver_id IS NOT NULL THEN v_now ELSE NULL END,
    v_now,
    v_now
  );

  -- 6. Atualização complementar em public.corridas (já inserida pelo trigger canônico trg_sync_rides_to_corridas)
  UPDATE public.corridas
  SET
    dispatch_mode = UPPER(TRIM(COALESCE(p_dispatch_mode, 'MANUAL'))),
    scheduled_for = p_scheduled_for,
    updated_at = v_now
  WHERE id = v_new_ride_id;

  -- 7. Ocupa motorista se imediato
  IF p_driver_id IS NOT NULL AND (p_scheduled_for IS NULL OR p_scheduled_for <= (v_now + interval '10 minutes')) THEN
    UPDATE public.motoristas
    SET work_status = 'BUSY', status_operacional = 'EM_CORRIDA'
    WHERE id = p_driver_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'code', 'RIDE_CREATED_AND_DISPATCHED',
    'message', 'Corrida criada e registrada no sistema com sucesso.',
    'ride_id', v_new_ride_id,
    'status', v_initial_status::text,
    'driver_id', p_driver_id,
    'scheduled_for', p_scheduled_for
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 7. PERMISSÕES DE EXECUÇÃO
-- ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_dispatch_ride_atomic(uuid, uuid, text, timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_reassign_ride_atomic(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_reassign_ride_atomic(uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_create_and_dispatch_ride_atomic(uuid, text, text, numeric, numeric, text, uuid, text, timestamptz, numeric, numeric, numeric, numeric) TO authenticated, service_role;

COMMIT;
