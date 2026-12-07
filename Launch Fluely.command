#!/bin/bash
# Double-click to start Fluely (macOS). First run installs everything.
# For free local transcription, run `npm run start:local` in a terminal instead.
cd "$(dirname "$0")" || exit 1
# Finder doesn't load your shell profile, so add the usual install locations for node/uv.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin:$PATH"
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1

pause() { read -r -p "Press Return to close."; }

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js isn't installed. Install the LTS from https://nodejs.org and double-click this again."
  pause; exit 1
fi

if [ ! -d node_modules/electron ]; then
  echo "First run: installing (a couple of minutes)…"
  npm run setup || { echo "Setup didn't finish. Scroll up for what to fix."; pause; exit 1; }
fi

echo "Starting Fluely… (keep this window open; close it to quit)"
npm start
