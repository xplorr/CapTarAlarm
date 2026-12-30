@echo off
rem Log in (first time) and deploy the Worker
cd /d "%~dp0..\worker"
call npx wrangler@4 whoami
echo Check the account above. Wrong or not logged in? Run: npx wrangler@4 login
pause
call npx wrangler@4 deploy
pause
