$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

function Paso($n, $t) { Write-Host ''; Write-Host "── Paso $n · $t" -ForegroundColor Cyan }
function Revisar($que) { if ($LASTEXITCODE -ne 0) { Write-Host "✖ Falló: $que. Revisá el mensaje de arriba y volvé a correr el script." -ForegroundColor Red; exit 1 } }
function Clave() { node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" }

Paso 0 'Herramientas'
npm install
Revisar 'npm install'
npx wrangler whoami | Out-Null
if ($LASTEXITCODE -ne 0) { npx wrangler login; Revisar 'wrangler login' }

Paso 1 'Base de datos D1'
$toml = Get-Content wrangler.toml -Raw
if ($toml -match 'COMPLETAR_CON_CONFIGURAR') {
  $salida = (npx wrangler d1 create delivery-ways 2>&1 | Out-String)
  Write-Host $salida
  $m = [regex]::Match($salida, '"?database_id"?\s*[=:]\s*"([0-9a-f-]{36})"')
  if (-not $m.Success) {
    $lista = (npx wrangler d1 list --json 2>$null | Out-String) | ConvertFrom-Json
    $db = $lista | Where-Object { $_.name -eq 'delivery-ways' } | Select-Object -First 1
    if (-not $db) { Write-Host '✖ No se pudo crear ni encontrar la base delivery-ways.' -ForegroundColor Red; exit 1 }
    $id = $db.uuid
  } else { $id = $m.Groups[1].Value }
  ($toml -replace 'COMPLETAR_CON_CONFIGURAR', $id) | Set-Content wrangler.toml -NoNewline
  Write-Host "✔ Base anotada en wrangler.toml ($id)" -ForegroundColor Green
} else { Write-Host '✔ La base ya estaba anotada en wrangler.toml' -ForegroundColor Green }

Paso 2 'Tablas de la base'
npx wrangler d1 migrations apply delivery-ways --remote
Revisar 'migraciones'

Paso 3 'Espacio de fotos R2'
npx wrangler r2 bucket create delivery-ways-fotos 2>&1 | Out-String | Write-Host

Paso 4 'Primera publicación del Worker'
npm run deploy
Revisar 'publicación del Worker'

Paso 5 'Claves secretas'
$compartida = Clave
$compartida | npx wrangler secret put CLAVE_DELIVERY
Revisar 'CLAVE_DELIVERY en workerdelibery'
$compartida | npx wrangler secret put CLAVE_DELIVERY --name redsocialworker
Revisar 'CLAVE_DELIVERY en redsocialworker (Wayshop)'
Remove-Variable compartida
(Clave) | npx wrangler secret put SESION_CLAVE
Revisar 'SESION_CLAVE'
$vapid = (npx --yes web-push generate-vapid-keys --json | Out-String) | ConvertFrom-Json
$vapid.publicKey  | npx wrangler secret put VAPID_PUBLIC_KEY
Revisar 'VAPID_PUBLIC_KEY'
$vapid.privateKey | npx wrangler secret put VAPID_PRIVATE_KEY
Revisar 'VAPID_PRIVATE_KEY'
$vapid.publicKey  | npx wrangler secret put VAPID_PUBLIC_KEY --name redsocialworker
Revisar 'VAPID_PUBLIC_KEY en redsocialworker'
$vapid.privateKey | npx wrangler secret put VAPID_PRIVATE_KEY --name redsocialworker
Revisar 'VAPID_PRIVATE_KEY en redsocialworker'
Remove-Variable vapid
Write-Host '✔ Claves cargadas en los dos Workers' -ForegroundColor Green

Paso 6 'Dominio enviosadomicilio.revendeways.shop'
npm run dominio
Revisar 'dominio'

Write-Host ''
Write-Host '✔ Listo. Abrí https://enviosadomicilio.revendeways.shop' -ForegroundColor Green
Write-Host 'Subí al repositorio el wrangler.toml actualizado (ahora tiene el número de la base de datos).' -ForegroundColor Yellow
