# Tests the meter locally and shows how much header room it has.
#   powershell -ExecutionPolicy Bypass -File test-p1.ps1 -Ip 192.168.1.50
param([Parameter(Mandatory)][string]$Ip)
$token = Read-Host "P1 token"
curl.exe -k -s -m 10 -H "Authorization: Bearer $token" -H "X-Api-Version: 2" "https://$Ip/api/measurement"
Write-Host "`n`nExtra header bytes : HTTP status (401 = accepted, 431 = too long)"
foreach ($n in 100,200,300,400,600,900) {
  "$n : " + (curl.exe -k -s -m 10 -o NUL -w "%{http_code}" -H ("X-Pad: " + ("a" * $n)) "https://$Ip/api")
}
