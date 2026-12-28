#!/bin/sh
# Prints the headers Claude Code adds for the Orrery MCP server. With nothing
# of the person's own to send, it prints no Authorization, so Claude Code
# signs the person in through the hub in the browser: a static Authorization
# header, even an empty one, would turn that sign-in off. That sign-in is the
# agent's own, and it keeps the person's sign-in for the actions that call
# another system as them.
#
# It sends only a token that is the person's own sign-in: one their identity
# provider signed for this hub, which the hub can trade to call as them. It
# takes one from the machine's sign-in broker through Tender, else from the
# line the Orrery command line keeps for this hub, in a file of lines
# "<hub ingest URL> <command that prints a token>"
# (~/.config/orrery/tokens, or ORRERY_TOKENS_FILE). A key the hub made, as the
# command line keeps for scripts, is passed over: it would hold the agent to
# that key and off the person's sign-in. A machine with no browser sets the plugin's personal_key
# setting, which rides the static x-orrery-key header the hub takes first.
set -e
hub="${CLAUDE_CODE_MCP_SERVER_URL%/mcp}"
file="${ORRERY_TOKENS_FILE:-$HOME/.config/orrery/tokens}"

# The person's own token: what their identity provider signed, never a key the hub made.
own() {
  case "$1" in eyJ*.*.*) ;; *) return 1 ;; esac
  case "$1" in *[!A-Za-z0-9._-]*) return 1 ;; esac
  return 0
}

# First the person's own token from their machine's sign-in broker, through
# Tender (ORC-0018), when the estate's Tender names this hub's origin as a
# service; a hub it does not name gets nothing.
token=""
if [ -n "$hub" ]; then
  for tender in "$(command -v tender 2>/dev/null || true)" /usr/local/bin/tender "$HOME/.local/bin/tender"; do
    [ -n "$tender" ] && [ -x "$tender" ] || continue
    token="$("$tender" token "${hub%/}" 2>/dev/null | tr -d '\r\n' || true)"
    break
  done
  own "$token" || token=""
fi
# Else the line the command line keeps.
command=""
if [ -z "$token" ] && [ -n "$hub" ] && [ -f "$file" ]; then
  while read -r url rest; do
    case "$url" in ''|'#'*) continue ;; esac
    if [ "${url%/}" = "${hub%/}" ]; then command="$rest"; break; fi
  done < "$file"
fi
if [ -n "$command" ]; then
  token="$(sh -c "$command" 2>/dev/null | tr -d '\r\n' || true)"
  if [ -n "$token" ] && ! own "$token"; then
    echo "orrery: the command line signs in to $hub with a key the hub made; the agent signs in through the browser instead (set the plugin's personal_key on a machine with no browser)" >&2
    token=""
  fi
fi
if [ -z "$token" ]; then
  echo '{}'
  exit 0
fi
printf '{"Authorization":"Bearer %s"}\n' "$token"
