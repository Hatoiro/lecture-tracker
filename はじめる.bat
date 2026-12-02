@echo off
rem Windows 用:このファイルをダブルクリックすると、講義トラッカーが起動してブラウザが開く
rem (初回だけ、必要なものを自動で入れるので数分～十数分かかる)
cd /d "%~dp0"
set PYTHONUTF8=1

where py > nul 2> nul
if %errorlevel%==0 (
  py -3 start.py %*
  goto :end
)
where python > nul 2> nul
if %errorlevel%==0 (
  python start.py %*
  goto :end
)
echo Python が見つかりません。
echo https://www.python.org/downloads/ から Python を入れてください(インストール時に「Add python.exe to PATH」にチェック)。
pause
:end
