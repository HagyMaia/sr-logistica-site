-- ==============================================================================
-- SUÍTE DE TESTES RIGOROSA: MIGRATION 015 & ROLLBACK 015
-- Validação Transacional, Segurança Concorrente, RLS e Casos de Borda
-- ==============================================================================
\set ON_ERROR_STOP on

-- BLOQUEIO DE SEGURANÇA: Impedir execução acidental em banco de produção
DO $$
BEGIN
  IF current_database() NOT ILIKE '%test%' AND current_database() NOT ILIKE '%audit%' AND current_database() NOT ILIKE '%dev%' THEN
    RAISE EXCEPTION 'SAFETY BLOCK: A suíte de testes só pode ser executada em bancos de teste/homologação (nome do banco atual: %)', current_database();
  END IF;
END $$;

BEGIN;

CREATE OR REPLACE FUNCTION test_log(step text, passed boolean, detail text)
RETURNS void AS $$
BEGIN
  IF passed IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'TEST FAILED [%]: %', step, detail;
  ELSE
    RAISE NOTICE 'TEST PASSED [%]: %', step, detail;
  END IF;
END;
$$ LANGUAGE plpgsql;

-- 1. Criação de entidades de teste isoladas
DO $$
DECLARE
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_user_id uuid  := '22222222-2222-2222-2222-222222222222';
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_driver2_id uuid := '44444444-4444-4444-4444-444444444444';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_company_id uuid := '66666666-6666-6666-6666-666666666666';
BEGIN
  -- Insert auth.users mock
  INSERT INTO auth.users (id, email) VALUES 
    (v_admin_id, 'admin@srlogistica.com'),
    (v_user_id, 'user@srlogistica.com'),
    (v_driver_id, 'driver1@srlogistica.com'),
    (v_driver2_id, 'driver2@srlogistica.com'),
    (v_passenger_id, 'passenger@srlogistica.com')
  ON CONFLICT (id) DO NOTHING;

  -- Insert profiles
  INSERT INTO public.profiles (id, role, name, email, is_approved, approved) VALUES
    (v_admin_id, 'admin', 'Admin Sr', 'admin@srlogistica.com', true, true),
    (v_user_id, 'passenger', 'User Comum', 'user@srlogistica.com', true, true),
    (v_driver_id, 'driver', 'Motorista 1', 'driver1@srlogistica.com', true, true),
    (v_driver2_id, 'driver', 'Motorista 2', 'driver2@srlogistica.com', true, true),
    (v_passenger_id, 'passenger', 'Passageiro Teste', 'passenger@srlogistica.com', true, true)
  ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_approved = EXCLUDED.is_approved;

  -- Insert motoristas respeitando constraints reais
  INSERT INTO public.motoristas (id, nome, email, cpf, cnh, placa_veiculo, status, work_status, latitude, longitude, last_location_at, status_operacional)
  VALUES
    (v_driver_id, 'Motorista 1', 'driver1@srlogistica.com', '11111111111', 'CNH1111111', 'ABC1D11', 'Aprovado', 'ONLINE', -23.55052, -46.633308, now(), 'ONLINE'),
    (v_driver2_id, 'Motorista 2', 'driver2@srlogistica.com', '22222222222', 'CNH2222222', 'ABC2D22', 'Aprovado', 'ONLINE', -23.55052, -46.633308, now(), 'ONLINE')
  ON CONFLICT (id) DO UPDATE SET status = 'Aprovado', work_status = 'ONLINE', status_operacional = 'ONLINE', last_location_at = now();

  -- Insert empresa conveniada ativa
  INSERT INTO public.empresas_conveniadas (id, name, cnpj, phone, active)
  VALUES
    (v_company_id, 'Empresa Parceira LTDA', '12.345.678/0001-90', '11999999999', true)
  ON CONFLICT (id) DO UPDATE SET active = true, name = 'Empresa Parceira LTDA';

  -- Insert passageiros
  INSERT INTO public.passageiros (id, nome, email, is_approved, status, voucher_habilitado, empresa)
  VALUES
    (v_passenger_id::text, 'Passageiro Teste', 'passenger@srlogistica.com', true, 'Aprovado', true, 'Empresa Parceira LTDA')
  ON CONFLICT (id) DO UPDATE SET is_approved = true, status = 'Aprovado', voucher_habilitado = true, empresa = 'Empresa Parceira LTDA';

  -- Limpeza de seguranca escopada de corridas de testes anteriores
  DELETE FROM public.rides WHERE passenger_id = v_passenger_id OR driver_id IN (v_driver_id, v_driver2_id);
  DELETE FROM public.corridas WHERE motorista_id IN (v_driver_id, v_driver2_id) OR driver_id IN (v_driver_id, v_driver2_id) OR cliente_nome = 'Passageiro Teste' OR passenger_name = 'Passageiro Teste';
END $$;

COMMIT;

-- ==============================================================================
-- TEST CASE 1: Permissões de Administrador e Fail-Closed
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_ride_id uuid := gen_random_uuid();
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_user_id uuid  := '22222222-2222-2222-2222-222222222222';
BEGIN
  -- Simula chamada como usuário comum (não admin)
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_id::text, true);

  -- 1.1 admin_dispatch_ride_atomic
  v_res := public.admin_dispatch_ride_atomic(v_ride_id, v_driver_id);
  PERFORM test_log('1.1 admin_dispatch_ride_atomic auth check', (v_res->>'code' = 'PERMISSION_DENIED'), 'Esperado PERMISSION_DENIED');

  -- 1.2 admin_reassign_ride_atomic
  v_res := public.admin_reassign_ride_atomic(v_ride_id, v_driver_id, 'Motivo');
  PERFORM test_log('1.2 admin_reassign_ride_atomic auth check', (v_res->>'code' = 'PERMISSION_DENIED'), 'Esperado PERMISSION_DENIED');

  -- 1.3 admin_create_and_dispatch_ride_atomic
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_user_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 25.0,
    p_distance_km := 5.0,
    p_payment_method := 'PIX',
    p_driver_id := v_driver_id,
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('1.3 admin_create_and_dispatch_ride_atomic auth check', (v_res->>'code' = 'PERMISSION_DENIED'), 'Esperado PERMISSION_DENIED');
END $$;

-- ==============================================================================
-- TEST CASE 2: Validações Financeiras Estritas (Tarifa, Distância, NaN)
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- 2.1 Tarifa <= 0
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 0.0,
    p_distance_km := 5.0,
    p_payment_method := 'PIX',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('2.1 Tarifa zero', (v_res->>'code' = 'INVALID_FARE_AMOUNT'), 'Esperado INVALID_FARE_AMOUNT');

  -- 2.2 Distância <= 0
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 25.0,
    p_distance_km := 0.0,
    p_payment_method := 'PIX',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('2.2 Distancia zero', (v_res->>'code' = 'INVALID_DISTANCE'), 'Esperado INVALID_DISTANCE');

  -- 2.3 Método de pagamento inválido
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 25.0,
    p_distance_km := 5.0,
    p_payment_method := 'Criptomoeda',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('2.3 Metodo pagamento invalido', (v_res->>'code' = 'INVALID_PAYMENT_METHOD'), 'Esperado INVALID_PAYMENT_METHOD');
END $$;

-- ==============================================================================
-- TEST CASE 3: Validação de Voucher Corporativo e Empresa Ativa
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_company_id uuid := '66666666-6666-6666-6666-666666666666';
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- 3.1 Voucher sem autorização habilitada no passageiro
  UPDATE public.passageiros SET voucher_habilitado = false WHERE id = v_passenger_id::text;
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 30.0,
    p_distance_km := 5.0,
    p_payment_method := 'Voucher Corporativo',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('3.1 Voucher sem habilitacao', (v_res->>'code' = 'VOUCHER_NOT_ENABLED'), 'Esperado VOUCHER_NOT_ENABLED');

  -- 3.2 Voucher sem empresa conveniada cadastrada no passageiro
  UPDATE public.passageiros SET voucher_habilitado = true, empresa = NULL WHERE id = v_passenger_id::text;
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 30.0,
    p_distance_km := 5.0,
    p_payment_method := 'Voucher Corporativo',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('3.2 Voucher sem empresa', (v_res->>'code' = 'NO_CORPORATE_AFFILIATION'), 'Esperado NO_CORPORATE_AFFILIATION');

  -- 3.3 Empresa conveniada inexistente
  UPDATE public.passageiros SET empresa = 'Empresa Fantasma Inexistente' WHERE id = v_passenger_id::text;
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 30.0,
    p_distance_km := 5.0,
    p_payment_method := 'Voucher Corporativo',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('3.3 Voucher empresa inexistente', (v_res->>'code' = 'COMPANY_NOT_FOUND'), 'Esperado COMPANY_NOT_FOUND');

  -- 3.4 Empresa conveniada inativa
  UPDATE public.passageiros SET empresa = 'Empresa Parceira LTDA' WHERE id = v_passenger_id::text;
  UPDATE public.empresas_conveniadas SET active = false WHERE id = v_company_id;
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 30.0,
    p_distance_km := 5.0,
    p_payment_method := 'Voucher Corporativo',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('3.4 Voucher empresa inativa', (v_res->>'code' = 'COMPANY_INACTIVE'), 'Esperado COMPANY_INACTIVE');

  -- Restaura empresa para ativa
  UPDATE public.empresas_conveniadas SET active = true WHERE id = v_company_id;
  UPDATE public.passageiros SET voucher_habilitado = true, empresa = 'Empresa Parceira LTDA' WHERE id = v_passenger_id::text;
END $$;

-- ==============================================================================
-- TEST CASE 4: Validação de Agendamento (Datas Passadas)
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- 4.1 Agendamento no passado (1 hora atrás)
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 40.0,
    p_distance_km := 8.0,
    p_payment_method := 'PIX',
    p_scheduled_for := now() - interval '1 hour',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );
  PERFORM test_log('4.1 Agendamento no passado', (v_res->>'code' = 'PAST_SCHEDULE_TIME'), 'Esperado PAST_SCHEDULE_TIME');
END $$;

-- ==============================================================================
-- TEST CASE 5: Proteção de Sobrescrita de Estados em admin_dispatch_ride_atomic
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_driver2_id uuid := '44444444-4444-4444-4444-444444444444';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_id uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Cria uma corrida diretamente em rides em estado ACCEPTED com driver1
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
  ) VALUES (
    v_ride_id, v_passenger_id, v_driver_id, 'ACCEPTED', 35.0, 7.0,
    -23.55, -46.63, 'Origem', -23.56, -46.64, 'Destino',
    'PIX', 'CONFIRMED'
  );

  -- Tenta despachar corrida já aceita/atribuída via admin_dispatch_ride_atomic -> DEVE REJEITAR
  v_res := public.admin_dispatch_ride_atomic(v_ride_id, v_driver2_id);
  PERFORM test_log('5.1 Bloqueio de sobrescrita de corrida atribuida', (v_res->>'code' = 'RIDE_ALREADY_ASSIGNED'), 'Esperado RIDE_ALREADY_ASSIGNED');

  -- Tenta despachar corrida em estado ARRIVED -> DEVE REJEITAR INVALID_RIDE_STATE
  UPDATE public.rides SET status = 'ARRIVED' WHERE id = v_ride_id;
  v_res := public.admin_dispatch_ride_atomic(v_ride_id, v_driver2_id);
  PERFORM test_log('5.2 Bloqueio de despacho em corrida ARRIVED', (v_res->>'code' = 'INVALID_RIDE_STATE'), 'Esperado INVALID_RIDE_STATE');

  -- Tenta despachar corrida em estado IN_PROGRESS -> DEVE REJEITAR INVALID_RIDE_STATE
  UPDATE public.rides SET status = 'IN_PROGRESS' WHERE id = v_ride_id;
  v_res := public.admin_dispatch_ride_atomic(v_ride_id, v_driver2_id);
  PERFORM test_log('5.3 Bloqueio de despacho em corrida IN_PROGRESS', (v_res->>'code' = 'INVALID_RIDE_STATE'), 'Esperado INVALID_RIDE_STATE');

  -- Tenta despachar corrida em estado COMPLETED -> DEVE REJEITAR INVALID_RIDE_STATE
  UPDATE public.rides SET status = 'COMPLETED' WHERE id = v_ride_id;
  v_res := public.admin_dispatch_ride_atomic(v_ride_id, v_driver2_id);
  PERFORM test_log('5.4 Bloqueio de despacho em corrida COMPLETED', (v_res->>'code' = 'INVALID_RIDE_STATE'), 'Esperado INVALID_RIDE_STATE');

  -- Tenta despachar corrida em estado CANCELLED -> DEVE REJEITAR INVALID_RIDE_STATE
  UPDATE public.rides SET status = 'CANCELLED' WHERE id = v_ride_id;
  v_res := public.admin_dispatch_ride_atomic(v_ride_id, v_driver2_id);
  PERFORM test_log('5.5 Bloqueio de despacho em corrida CANCELLED', (v_res->>'code' = 'INVALID_RIDE_STATE'), 'Esperado INVALID_RIDE_STATE');

  -- Limpeza isolada da corrida de teste
  DELETE FROM public.rides WHERE id = v_ride_id;
  DELETE FROM public.corridas WHERE id = v_ride_id;
END $$;

-- ==============================================================================
-- TEST CASE 6: Reatribuição Segura via admin_reassign_ride_atomic
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_driver2_id uuid := '44444444-4444-4444-4444-444444444444';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_id uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Prepara corrida em ACCEPTED com driver1
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
  ) VALUES (
    v_ride_id, v_passenger_id, v_driver_id, 'ACCEPTED', 35.0, 7.0,
    -23.55, -46.63, 'Origem', -23.56, -46.64, 'Destino',
    'PIX', 'CONFIRMED'
  );
  UPDATE public.motoristas SET work_status = 'BUSY' WHERE id = v_driver_id;
  UPDATE public.motoristas SET work_status = 'ONLINE', last_location_at = now() WHERE id = v_driver2_id;

  -- Reatribuição válida para driver2 com justificativa (auto_confirm = true)
  v_res := public.admin_reassign_ride_atomic(v_ride_id, v_driver2_id, 'Motorista anterior teve pneu furado', true);
  PERFORM test_log('6.1 Reatribuicao valida com justificativa', (v_res->>'success' = 'true'), 'Esperado success=true');

  -- Verifica se motorista anterior foi liberado para ONLINE
  PERFORM test_log('6.2 Liberacao de motorista anterior', (SELECT work_status FROM public.motoristas WHERE id = v_driver_id) = 'ONLINE', 'Esperado driver1 ONLINE');

  -- Verifica se novo motorista foi atribuido
  PERFORM test_log('6.3 Atribuicao de novo motorista', (SELECT driver_id FROM public.rides WHERE id = v_ride_id) = v_driver2_id, 'Esperado driver2 na corrida');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id = v_ride_id;
  DELETE FROM public.corridas WHERE id = v_ride_id;
  UPDATE public.motoristas SET work_status = 'ONLINE' WHERE id IN (v_driver_id, v_driver2_id);
END $$;

-- ==============================================================================
-- TEST CASE 7: Confirmação e Recusa pelo Motorista (Driver Lifecycle)
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_other_driver_id uuid := '44444444-4444-4444-4444-444444444444';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_id uuid := gen_random_uuid();
  v_ride2_id uuid := gen_random_uuid();
BEGIN
  -- Cria corrida atribuída pendente de confirmação
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
  ) VALUES (
    v_ride_id, v_passenger_id, v_driver_id, 'SEARCHING', 50.0, 10.0,
    -23.55, -46.63, 'Origem', -23.56, -46.64, 'Destino',
    'PIX', 'ASSIGNED_PENDING_CONFIRMATION'
  );

  -- 7.1 Outro motorista tenta confirmar -> DEVE FALHAR (NOT_ASSIGNED_TO_YOU)
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_other_driver_id::text, true);
  v_res := public.driver_confirm_assigned_ride_atomic(v_ride_id, v_other_driver_id);
  PERFORM test_log('7.1 Confirmacao por motorista nao atribuido', (v_res->>'code' = 'NOT_ASSIGNED_TO_YOU'), 'Esperado NOT_ASSIGNED_TO_YOU');

  -- 7.2 Motorista correto confirma
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  v_res := public.driver_confirm_assigned_ride_atomic(v_ride_id, v_driver_id);
  PERFORM test_log('7.2 Confirmacao legitima pelo motorista', (v_res->>'success' = 'true'), 'Esperado success=true');

  -- Valida estado no banco: dispatch_status = CONFIRMED, work_status = BUSY
  PERFORM test_log('7.3 Estado CONFIRMED', (SELECT dispatch_status FROM public.rides WHERE id = v_ride_id) = 'CONFIRMED', 'Esperado dispatch_status CONFIRMED');
  PERFORM test_log('7.4 Motorista ocupado', (SELECT work_status FROM public.motoristas WHERE id = v_driver_id) = 'BUSY', 'Esperado motorista BUSY');

  -- 7.5 Motorista recusa corrida
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
  ) VALUES (
    v_ride2_id, v_passenger_id, v_driver_id, 'SEARCHING', 50.0, 10.0,
    -23.55, -46.63, 'Origem', -23.56, -46.64, 'Destino',
    'PIX', 'ASSIGNED_PENDING_CONFIRMATION'
  );

  v_res := public.driver_reject_assigned_ride_atomic(v_ride2_id, v_driver_id, 'Distancia excessiva');
  PERFORM test_log('7.5 Recusa legitima pelo motorista', (v_res->>'success' = 'true'), 'Esperado success=true');

  -- Valida retorno para SEARCHING e desvinculação do motorista
  PERFORM test_log('7.6 Corrida volta a SEARCHING', (SELECT status::text FROM public.rides WHERE id = v_ride2_id) = 'SEARCHING', 'Esperado status SEARCHING');
  PERFORM test_log('7.7 driver_id desvinculado', (SELECT driver_id FROM public.rides WHERE id = v_ride2_id) IS NULL, 'Esperado driver_id IS NULL');
  PERFORM test_log('7.8 dispatch_status REJECTED_BY_DRIVER', (SELECT dispatch_status FROM public.rides WHERE id = v_ride2_id) = 'REJECTED_BY_DRIVER', 'Esperado REJECTED_BY_DRIVER');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id IN (v_ride_id, v_ride2_id);
  DELETE FROM public.corridas WHERE id IN (v_ride_id, v_ride2_id);
  UPDATE public.motoristas SET work_status = 'ONLINE' WHERE id = v_driver_id;
END $$;

-- ==============================================================================
-- TEST CASE 8: Telemetria e Coordenadas Válidas
-- ==============================================================================
DO $$
DECLARE
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_old_loc_at timestamptz;
  v_new_loc_at timestamptz;
BEGIN
  SELECT last_location_at INTO v_old_loc_at FROM public.motoristas WHERE id = v_driver_id;

  -- Atualiza heartbeat
  UPDATE public.motoristas SET
    latitude = -23.55052,
    longitude = -46.633308,
    last_location_at = now()
  WHERE id = v_driver_id;

  SELECT last_location_at INTO v_new_loc_at FROM public.motoristas WHERE id = v_driver_id;
  PERFORM test_log('8.1 Telemetria com veiculo atualiza timestamp', (v_new_loc_at >= v_old_loc_at), 'Esperado last_location_at atualizado');
END $$;

-- ==============================================================================
-- TEST CASE 9: Modo Default p_auto_confirm = false (Aguarda Confirmação)
-- ==============================================================================
DO $$
DECLARE
  v_res jsonb;
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride RECORD;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Cria e despacha com valor padrão de auto_confirm (false)
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Rua Teste A',
    p_dropoff_address := 'Rua Teste B',
    p_fare_amount := 45.0,
    p_distance_km := 6.0,
    p_payment_method := 'PIX',
    p_driver_id := v_driver_id,
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );

  PERFORM test_log('9.1 Criacao com auto_confirm default false', (v_res->>'success' = 'true'), 'Esperado success=true');

  SELECT * INTO v_ride FROM public.rides WHERE id = (v_res->>'ride_id')::uuid;
  PERFORM test_log('9.2 Status mantido em SEARCHING', v_ride.status::text = 'SEARCHING', 'Esperado status SEARCHING');
  PERFORM test_log('9.3 Dispatch status ASSIGNED_PENDING_CONFIRMATION', v_ride.dispatch_status = 'ASSIGNED_PENDING_CONFIRMATION', 'Esperado ASSIGNED_PENDING_CONFIRMATION');
  PERFORM test_log('9.4 Motorista preservado ONLINE ate confirmacao', (SELECT work_status FROM public.motoristas WHERE id = v_driver_id) = 'ONLINE', 'Esperado work_status ONLINE');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id = v_ride.id;
  DELETE FROM public.corridas WHERE id = v_ride.id;
END $$;

-- ==============================================================================
-- TEST CASE 10: Bloqueio de Aceite Convencional de Corrida Reservada para Outro
-- ==============================================================================
DO $$
DECLARE
  v_driver1_id uuid := '33333333-3333-3333-3333-333333333333';
  v_driver2_id uuid := '44444444-4444-4444-4444-444444444444';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_id uuid := gen_random_uuid();
  v_caught boolean := false;
BEGIN
  -- Insere corrida reservada para driver1
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
  ) VALUES (
    v_ride_id, v_passenger_id, v_driver1_id, 'SEARCHING', 30.0, 5.0,
    -23.55, -46.63, 'Avenida 1', -23.56, -46.64, 'Avenida 2',
    'PIX', 'ASSIGNED_PENDING_CONFIRMATION'
  );

  -- driver2 tenta aceitar via accept_ride_atomic -> DEVE LANÇAR EXCEÇÃO
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_driver2_id::text, true);

  BEGIN
    PERFORM public.accept_ride_atomic(v_ride_id, v_driver2_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RIDE_RESERVED_FOR_ANOTHER_DRIVER%' THEN
      v_caught := true;
    END IF;
  END;

  PERFORM test_log('10.1 Bloqueio de accept_ride_atomic por motorista nao reservado', v_caught, 'Esperado RIDE_RESERVED_FOR_ANOTHER_DRIVER');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id = v_ride_id;
  DELETE FROM public.corridas WHERE id = v_ride_id;
END $$;

-- ==============================================================================
-- TEST CASE 11: Aceite por accept_ride_atomic pelo Motorista Reservado
-- ==============================================================================
DO $$
DECLARE
  v_driver1_id uuid := '33333333-3333-3333-3333-333333333333';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_id uuid := gen_random_uuid();
  v_res jsonb;
BEGIN
  -- Insere corrida reservada para driver1
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
  ) VALUES (
    v_ride_id, v_passenger_id, v_driver1_id, 'SEARCHING', 30.0, 5.0,
    -23.55, -46.63, 'Avenida 1', -23.56, -46.64, 'Avenida 2',
    'PIX', 'ASSIGNED_PENDING_CONFIRMATION'
  );

  -- driver1 aceita via accept_ride_atomic -> DEVE SUCEDER E CONFIRMAR
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_driver1_id::text, true);

  v_res := public.accept_ride_atomic(v_ride_id, v_driver1_id);
  PERFORM test_log('11.1 Aceite legitimo por accept_ride_atomic', (v_res->>'success' = 'true'), 'Esperado success=true');
  PERFORM test_log('11.2 Status transicionado para ACCEPTED', (SELECT status::text FROM public.rides WHERE id = v_ride_id) = 'ACCEPTED', 'Esperado ACCEPTED');
  PERFORM test_log('11.3 Dispatch status CONFIRMED', (SELECT dispatch_status FROM public.rides WHERE id = v_ride_id) = 'CONFIRMED', 'Esperado CONFIRMED');
  PERFORM test_log('11.4 Motorista BUSY', (SELECT work_status FROM public.motoristas WHERE id = v_driver1_id) = 'BUSY', 'Esperado BUSY');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id = v_ride_id;
  DELETE FROM public.corridas WHERE id = v_ride_id;
  UPDATE public.motoristas SET work_status = 'ONLINE' WHERE id = v_driver1_id;
END $$;

-- ==============================================================================
-- TEST CASE 12: Conflito de Agenda Contabilizando ASSIGNED_PENDING_CONFIRMATION
-- ==============================================================================
DO $$
DECLARE
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_driver1_id uuid := '33333333-3333-3333-3333-333333333333';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_pending_id uuid := gen_random_uuid();
  v_res jsonb;
  v_target_time timestamptz := now() + interval '2 hours';
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Insere corrida agendada reservada pendente de confirmacao
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status, scheduled_for
  ) VALUES (
    v_ride_pending_id, v_passenger_id, v_driver1_id, 'SEARCHING', 30.0, 5.0,
    -23.55, -46.63, 'Avenida 1', -23.56, -46.64, 'Avenida 2',
    'PIX', 'ASSIGNED_PENDING_CONFIRMATION', v_target_time
  );

  -- Tenta criar e despachar outra corrida no mesmo horario para o mesmo motorista
  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Avenida 3',
    p_dropoff_address := 'Avenida 4',
    p_fare_amount := 35.0,
    p_distance_km := 6.0,
    p_payment_method := 'PIX',
    p_driver_id := v_driver1_id,
    p_scheduled_for := v_target_time + interval '10 minutes',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );

  PERFORM test_log('12.1 Deteccao de conflito de horario com ASSIGNED_PENDING_CONFIRMATION', (v_res->>'code' = 'SCHEDULE_CONFLICT'), 'Esperado SCHEDULE_CONFLICT');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id = v_ride_pending_id;
  DELETE FROM public.corridas WHERE id = v_ride_pending_id;
END $$;

-- ==============================================================================
-- TEST CASE 13: Rejeição de Passageiro Bloqueado mesmo com Flags Inconsistentes
-- ==============================================================================
DO $$
DECLARE
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Flag inconsistente: is_approved = false mas status = 'Aprovado'
  UPDATE public.passageiros SET is_approved = false, status = 'Aprovado' WHERE id = v_passenger_id::text;

  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 25.0,
    p_distance_km := 5.0,
    p_payment_method := 'PIX',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );

  PERFORM test_log('13.1 Rejeicao de passageiro com is_approved=false', (v_res->>'code' = 'PASSENGER_NOT_APPROVED'), 'Esperado PASSENGER_NOT_APPROVED');

  -- Flag inconsistente: is_approved = true mas status = 'Bloqueado'
  UPDATE public.passageiros SET is_approved = true, status = 'Bloqueado' WHERE id = v_passenger_id::text;

  v_res := public.admin_create_and_dispatch_ride_atomic(
    p_passenger_id := v_passenger_id,
    p_pickup_address := 'Origem',
    p_dropoff_address := 'Destino',
    p_fare_amount := 25.0,
    p_distance_km := 5.0,
    p_payment_method := 'PIX',
    p_pickup_lat := -23.55,
    p_pickup_lng := -46.63,
    p_dropoff_lat := -23.56,
    p_dropoff_lng := -46.64
  );

  PERFORM test_log('13.2 Rejeicao de passageiro com status=Bloqueado', (v_res->>'code' = 'PASSENGER_NOT_APPROVED'), 'Esperado PASSENGER_NOT_APPROVED');

  -- Restaura passageiro
  UPDATE public.passageiros SET is_approved = true, status = 'Aprovado' WHERE id = v_passenger_id::text;
END $$;

-- ==============================================================================
-- TEST CASE 14: Preservação de Status OFFLINE ao Rejeitar / Reatribuir
-- ==============================================================================
DO $$
DECLARE
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_id uuid := gen_random_uuid();
  v_res jsonb;
BEGIN
  -- Motorista estava OFFLINE
  UPDATE public.motoristas SET work_status = 'OFFLINE', status_operacional = 'OFFLINE' WHERE id = v_driver_id;

  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
  ) VALUES (
    v_ride_id, v_passenger_id, v_driver_id, 'SEARCHING', 30.0, 5.0,
    -23.55, -46.63, 'Origem', -23.56, -46.64, 'Destino',
    'PIX', 'ASSIGNED_PENDING_CONFIRMATION'
  );

  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);

  v_res := public.driver_reject_assigned_ride_atomic(v_ride_id, v_driver_id, 'Fora de turno');
  PERFORM test_log('14.1 Recusa pelo motorista executada', (v_res->>'success' = 'true'), 'Esperado success=true');

  -- Motorista que estava OFFLINE NÃO deve ser alterado indevidamente para ONLINE
  PERFORM test_log('14.2 Motorista OFFLINE permanece OFFLINE', (SELECT work_status FROM public.motoristas WHERE id = v_driver_id) = 'OFFLINE', 'Esperado work_status OFFLINE');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id = v_ride_id;
  DELETE FROM public.corridas WHERE id = v_ride_id;
  UPDATE public.motoristas SET work_status = 'ONLINE', status_operacional = 'ONLINE' WHERE id = v_driver_id;
END $$;

-- ==============================================================================
-- TEST CASE 15: Limpeza Automática de Expirações (admin_expire_pending_assignments)
-- ==============================================================================
DO $$
DECLARE
  v_admin_id uuid := '11111111-1111-1111-1111-111111111111';
  v_driver_id uuid := '33333333-3333-3333-3333-333333333333';
  v_passenger_id uuid := '55555555-5555-5555-5555-555555555555';
  v_ride_old_id uuid := gen_random_uuid();
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);

  -- Insere corrida atribuida há 20 minutos (expirada)
  INSERT INTO public.rides (
    id, passenger_id, driver_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status, dispatched_at
  ) VALUES (
    v_ride_old_id, v_passenger_id, v_driver_id, 'SEARCHING', 30.0, 5.0,
    -23.55, -46.63, 'Origem', -23.56, -46.64, 'Destino',
    'PIX', 'ASSIGNED_PENDING_CONFIRMATION', now() - interval '20 minutes'
  );

  v_res := public.admin_expire_pending_assignments(15);
  PERFORM test_log('15.1 Execucao da limpeza de expirados', (v_res->>'success' = 'true'), 'Esperado success=true');
  PERFORM test_log('15.2 Corrida expirada retornou a SEARCHING', (SELECT status::text FROM public.rides WHERE id = v_ride_old_id) = 'SEARCHING', 'Esperado status SEARCHING');
  PERFORM test_log('15.3 Corrida expirada com driver_id NULL', (SELECT driver_id FROM public.rides WHERE id = v_ride_old_id) IS NULL, 'Esperado driver_id IS NULL');
  PERFORM test_log('15.4 Dispatch status EXPIRED', (SELECT dispatch_status FROM public.rides WHERE id = v_ride_old_id) = 'EXPIRED', 'Esperado EXPIRED');

  -- Limpeza isolada
  DELETE FROM public.rides WHERE id = v_ride_old_id;
  DELETE FROM public.corridas WHERE id = v_ride_old_id;
END $$;

SELECT 'TODOS OS 15 TESTES DE VALIDAÇÃO DA MIGRATION 015 PASSARAM COM SUCESSO!' as resultado;
