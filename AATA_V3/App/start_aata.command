#!/bin/zsh -f
# For people changing AATA's code: the same start as "Start AATA (Mac).command" at the top of the
# project, but it shows the logs and restarts the backend when a file changes.
exec /bin/zsh -f "${0:A:h:h}/Setup/setup_mac.sh" --reload
