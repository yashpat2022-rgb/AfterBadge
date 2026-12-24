#!/bin/zsh
set -eu
cd "${0:A:h}"
if [[ ! -x backend/.venv/bin/python || ! -x frontend/node_modules/.bin/vite ]]; then
  echo "Install the backend and frontend dependencies first. See README.md."
  exit 1
fi
exec backend/.venv/bin/python backend/start_demo.py "$@"
