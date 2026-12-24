#!/bin/zsh -f
# Double-click this file to set up AATA (first time) or start it (every other time).
script="${0:A:h}/AATA_V3/Setup/setup_mac.sh"
if [[ ! -f "$script" ]]; then
  print "This file must stay inside the AATA folder. Unzip the whole download, then open it from there."
  read -r "?Press Return to close this."
  exit 1
fi
exec /bin/zsh -f "$script"
