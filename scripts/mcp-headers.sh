#!/bin/sh
# Prints the headers Claude Code adds for the Orrery MCP server. With no key,
# it prints no Authorization, so Claude Code signs the person in through the
# hub in the browser: a static Authorization header, even an empty one, would
# turn that sign-in off. The plugin's personal_key setting rides the static
# x-orrery-key header, which the hub takes first. This script adds the key
# the Orrery command line keeps for this hub, in a file of lines
# "<hub ingest URL> <command that prints a token>" (~/.config/orrery/tokens,
# or ORRERY_TOKENS_FILE), when it has one, else the token Tender gets from
# the machine's sign-in broker for this hub.
set -e
hub="${CLAUDE_CODE_MCP_SERVER_URL%/mcp}"
file="${ORRERY_TOKENS_FILE:-$HOME/.config/orrery/tokens}"
command=""
if [ -n "$hub" ] && [ -f "$file" ]; then
  while read -r url rest; do
    case "$url" in ''|'#'*) continue ;; esac
    if [ "${url%/}" = "${hub%/}" ]; then command="$rest"; break; fi
  done < "$file"
fi
token=""
if [ -n "$command" ]; then
  token="$(sh -c "$command" 2>/dev/null | tr -d '\r\n' || true)"
  [ -n "$token" ] || echo "orrery: the token command for $hub printed nothing; signing in through the browser" >&2
fi
# Else the person's own token from their machine's sign-in broker, through
# Tender (ORC-0018), when the estate's Tender names this hub's origin as a
# service; a hub it does not name gets nothing.
if [ -z "$token" ] && [ -n "$hub" ]; then
  for tender in "$(command -v tender 2>/dev/null || true)" /usr/local/bin/tender "$HOME/.local/bin/tender"; do
    [ -n "$tender" ] && [ -x "$tender" ] || continue
    token="$("$tender" token "${hub%/}" 2>/dev/null || true)"
    break
  done
  case "$token" in *[!A-Za-z0-9._-]*) token="" ;; esac
fi
if [ -z "$token" ]; then
  echo '{}'
  exit 0
fi
printf '{"Authorization":"Bearer %s"}\n' "$token"
