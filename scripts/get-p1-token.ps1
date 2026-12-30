# Creates a HomeWizard API v2 token. Run on your home network:
#   powershell -ExecutionPolicy Bypass -File get-p1-token.ps1 -Ip 192.168.1.50
param([Parameter(Mandatory)][string]$Ip)
$body = New-TemporaryFile
Set-Content $body '{"name":"local/captar-alarm"}' -Encoding ascii
Write-Host "Now press the button on the P1 meter once..."
foreach ($i in 1..30) {
  $r = curl.exe -k -s -m 5 -X POST -H "Content-Type: application/json" -H "X-Api-Version: 2" -d "@$($body.FullName)" "https://$Ip/api/user"
  if ($r -match '"token"') { Write-Host $r; Write-Host "Store this token safely."; break }
  Write-Host "Waiting... $r"
  Start-Sleep -Seconds 2
}
Remove-Item $body
