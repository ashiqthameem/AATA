#!/bin/zsh -f
# The same start as "Start AATA (Mac).command" at the top of the project, in its own window
# instead of the browser.
exec /bin/zsh -f "${0:A:h:h}/Setup/setup_mac.sh" --desktop
