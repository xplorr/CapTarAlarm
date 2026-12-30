@echo off
rem Stores the secrets in Cloudflare. Run after the first deploy.
cd /d "%~dp0..\worker"
call npx wrangler@4 secret put P1_TOKEN
call npx wrangler@4 secret put P1_PROXY_SECRET
call npx wrangler@4 secret put CONTROL_KEY
if not exist service-account.json goto missing
type service-account.json | npx wrangler@4 secret put FCM_SERVICE_ACCOUNT
echo Now delete service-account.json
pause
exit /b
:missing
echo service-account.json not found in the worker folder.
pause
