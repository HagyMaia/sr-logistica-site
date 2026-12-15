# ==============================================================================
# TESTE DE CONCORRÊNCIA MULTI-SESSÃO: SR LOGÍSTICA (MIGRATION 015)
# Simula sessões concorrentes simultâneas em conexões TCP PostgreSQL separadas
# ==============================================================================

$ErrorActionPreference = "Stop"
$pgBin = "C:\Users\hagy.barbosa\.gemini\antigravity-cli\brain\2b2e1560-2d56-4d38-a39c-74aaede26771\scratch\pg_local\bin\psql.exe"
$port = 5434
$db = "sr_test_audit"
$user = "postgres"

Write-Host "=== INICIANDO TESTE DE CONCORRÊNCIA MULTI-SESSÃO (2 CONEXÕES SIMULTÂNEAS) ===" -ForegroundColor Cyan

# 1. Cria corrida de teste disponível
$rideId = [guid]::NewGuid().ToString()
$driver1Id = "33333333-3333-3333-3333-333333333333"
$driver2Id = "44444444-4444-4444-4444-444444444444"
$passengerId = "55555555-5555-5555-5555-555555555555"

$setupSql = @"
INSERT INTO public.rides (
    id, passenger_id, status, fare_amount, distance_km,
    pickup_lat, pickup_lng, pickup_address,
    dropoff_lat, dropoff_lng, dropoff_address,
    payment_method, dispatch_status
) VALUES (
    '$rideId', '$passengerId', 'SEARCHING', 40.0, 8.0,
    -23.55, -46.63, 'Origem Concorrente', -23.56, -46.64, 'Destino Concorrente',
    'PIX', 'IDLE'
);
UPDATE public.motoristas SET work_status = 'ONLINE', status = 'Aprovado' WHERE id IN ('$driver1Id', '$driver2Id');
"@

& $pgBin -h 127.0.0.1 -p $port -U $user -d $db -c $setupSql | Out-Null
Write-Host "Corrida de teste criada: $rideId" -ForegroundColor Yellow

# 2. Prepara scripts para cada sessão
$sess1Sql = @"
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = '$driver1Id';
SELECT public.accept_ride_atomic('$rideId', '$driver1Id');
"@

$sess2Sql = @"
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = '$driver2Id';
SELECT public.accept_ride_atomic('$rideId', '$driver2Id');
"@

# 3. Dispara as duas sessões concorrentes em paralelo via Start-Job
$job1 = Start-Job -ScriptBlock {
    param($bin, $port, $user, $db, $sql)
    $sql | & $bin -h 127.0.0.1 -p $port -U $user -d $db 2>&1
} -ArgumentList $pgBin, $port, $user, $db, $sess1Sql

$job2 = Start-Job -ScriptBlock {
    param($bin, $port, $user, $db, $sql)
    $sql | & $bin -h 127.0.0.1 -p $port -U $user -d $db 2>&1
} -ArgumentList $pgBin, $port, $user, $db, $sess2Sql

$results = Wait-Job $job1, $job2 | Receive-Job
Remove-Job $job1, $job2

Write-Host "`n--- RESULTADOS DAS SESSÕES PARALELAS ---" -ForegroundColor Cyan
$outStr = $results -join "`n"
Write-Host $outStr

# 4. Verifica persistência real no banco de dados
$verifySql = "SELECT driver_id, status, dispatch_status FROM public.rides WHERE id = '$rideId';"
$finalState = & $pgBin -h 127.0.0.1 -p $port -U $user -d $db -c $verifySql

Write-Host "`n--- ESTADO FINAL CANÔNICO DA CORRIDA ---" -ForegroundColor Cyan
Write-Host ($finalState -join "`n")

# 5. Análise do resultado
$hasSuccess = $outStr -match '"success": true'
$hasTaken = $outStr -match 'RIDE_ALREADY_TAKEN'
$isAccepted = ($finalState -join "`n") -match 'ACCEPTED'
$isConfirmed = ($finalState -join "`n") -match 'CONFIRMED'

if ($hasSuccess -and $hasTaken -and $isAccepted -and $isConfirmed) {
    Write-Host "`n[SUCESSO] Teste de Concorrência Multi-Sessão Homologado!" -ForegroundColor Green
    Write-Host "Exatamente 1 motorista obteve a corrida e o outro foi bloqueado com RIDE_ALREADY_TAKEN sem deadlock." -ForegroundColor Green
} else {
    Write-Host "`n[FALHA] Comportamento inesperado na concorrência multi-sessão." -ForegroundColor Red
    exit 1
}

# Limpeza
& $pgBin -h 127.0.0.1 -p $port -U $user -d $db -c "DELETE FROM public.rides WHERE id = '$rideId'; DELETE FROM public.corridas WHERE id = '$rideId';" | Out-Null
