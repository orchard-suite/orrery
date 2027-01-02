---
name: orrery-catalog
description: Ask the Orrery catalog before anything else what exists, where it runs, who owns it, whether it is healthy, and what is open against it. Use when a question or a task touches the estate (a service, a workload, a cluster, a host, a repository, a cloud resource, an alert, a cost, a deployment) and before reaching for kubectl, a cloud portal, a hypervisor, or a forge. Also use to run a self-service action.
---

# Orrery catalog

Orrery is one graph of the estate: what exists, who owns it, how it is
doing, and what is open against it. It is read first, and it is the only
inventory. A status page, an asset list, or a tracker beside it is a second
inventory and is never built.

## First, the estate's hubs

Read `~/.toolkit/config/orrery.md` if it exists. It holds this estate's
hubs: what each one is for, where it answers, and where its key is kept.
Where it has a rule, it wins over this skill. Say which hub an answer came
from whenever the file names more than one.

## Read it first

The plugin's MCP server is one hub, the one at `ORRERY_MCP_URL`. It tells
you, as you connect, the order to climb in: start broad, narrow, and stop
when you can answer. Every answer is small and says, as `more`, the exact
call that reads what it left out: follow it rather than asking for
everything. To count, find the newest, or group, ask `run_query` once
instead of paging.

A link a person gives you to a page of a hub is read with `open_link`,
never fetched: the page needs a browser's sign-in, and `open_link` reads it
as the person you answer for.

| Question | Tool |
| --- | --- |
| What a link to a hub page shows (a saved query, a thing, a run, a report) | `open_link` with the link, whole |
| Who you answer for ("I", "my") and when their day began ("today") | `who_am_i` |
| What is in this estate, and what is not green? | `estate_summary` |
| What kinds of thing exist? | `describe_model` with no blueprint |
| What one kind holds and how it connects | `describe_model` with that blueprint |
| Find things by a person's words (`q`, across every kind) or a filter | `search_entities` |
| How many, the newest, the most, or grouped, across every match, as one table of the columns you pick | `run_query` |
| What something held, or how many there were, at an earlier moment | `run_query` with `asOf` (an ISO time); an `estimated` column means the hub kept no history that far back: a row's `estimated` names the values carried back from the earliest the hub knew, and `noHistory` the empty values that are unknown. Say they are estimates |
| One thing: its values, and each way it is linked with how many | `get_entity` |
| What it runs on, what runs on it, what it calls | `traverse` |
| What is not green, and why | `get_status` (counts; one blueprint to list them) |
| What changed, and who changed it | `get_changes` |
| What is wrong with the catalog itself | `list_findings` (counts; one kind to list them) |
| How well something meets a standard | `get_scorecard` |
| What a person or agent may do here | `list_actions` (with `entity` for one thing), `list_actions` with `action` to read one in full, then `run_action` (or `propose_changes` for many changes to approve at once) and `get_action_run` |
| What a team's report said, an older edition, one day, week, month, or quarter, or two side by side | `get_report` (`period` such as `2026-03-05`, `2026-W10`, `2026-03`, or `2026-Q1`; `comparePeriod` for a second) (find the report with `search_entities` first; one shared with the person as a named reader is not in the catalog, so read its link with `open_link`, and it answers its editions alone; one closed to its home is seen only by its owner, its readers, and admins, so a person who finds nothing may simply not be one of them); to define or change one, read the guide's Reports section, and its Designing a report before you write a layout (pictures first: a chart, a flow, a scorecard, or stats opens every section, each data set shaped for its picture, and a table only for rows a reader acts on), check the layout with `check_report_layout`, then run the report's actions with `run_action`; publish an earlier period with `orrery_report_publish` and its `period` input |
| What a table published from outside the catalog holds, such as a warehouse view | `list_datasets`, then `run_query` with the source `$data:<id>` and its column ids |
| What a thing looks like right now, from its own systems | `list_tools` (with `entity`), then `call_tool`; the answer is what the tool wrote to stdout |
| How each thing of a kind stands against the budgets its estate set, worst first | `get_ground`, when the hub lists it (the ground is in preview) |
| What costs the hub, and who asks the most | `get_load` |
| How one thing stands against its own budget | its light field (`on_track`, `look`, `off_track`) in `get_entity`, `search_entities`, or `run_query`; the budget itself is in `describe_model` |
| What the hub holds its sources and callers to | `get_budgets`, and `set_budgets` to change it |

When the MCP server is not connected, and for any hub but the one it is
connected to, the same reads are the hub's REST API at `<hub>/v1` with a
bearer token (schema at `/v1/openapi.json`); the load and the budgets are
`GET /v1/load`, `GET /v1/budgets`, and `PUT /v1/budgets`. Send them with
`curl`: an edge in front of a hub may refuse other clients.

Read what you need once and keep it for the task: a hub may hold a token
to a budget of calls an hour. An answer of `429` says so, with the reason
and a `Retry-After`. Do not loop on it: use what you have, or tell the
person the budget on the hub's Load page is spent.

## Then go to the system

Go to the cluster, the cloud, or the forge only for what the catalog does
not hold: a pod's log, a live metric, a file. Say which entity you started
from, by its `blueprint:key`, so the next reader can follow.

## When the catalog is wrong or missing something

The catalog is fixed at its source, never worked around:

- A thing that exists but is missing, or a fact that is wrong: find the
  source that writes it (`get_entity` with `provenance: true` names where
  each value came from) and fix that source. Use the `orrery-model` skill.
- Software that should say what it is and what it connects to: use the
  `orrery-describe` skill.
- A finding from `list_findings` is a real defect: fix its cause, do not
  hide it.

## Rules

- Never print or log a token. Read it into a variable and use it.
- An entity is named by `blueprint:key`; a key is `<scope>/<stable id>`,
  never a display name.
- A budget's limit makes the hub refuse a source or a caller. Set one only
  when the person asked for it, take the number from `get_load`, and send
  every budget each time: one left out is no longer held.
- `run_action` runs real work on someone's behalf. Run one only when the
  person asked for that outcome, and report the run's id and result.
- A run that waits for approval answers `approve`, a link. Give the person
  that link and say who must approve it; never ask them to do the work by
  hand instead. Whoever approves it, the run is still your person's: it runs
  as them, and a secret it answers is shown to them alone. One that answers
  `start` waits for them to start it on its page: give them that link. When
  they want it later than now, such as at the end of a last working day, send
  `start`, and it is approved first and starts then. A batch that waits is approved at once on its own
  page, its `url`: give that link, not each run's.
- Every run that waits is one the person may approve. When a new run takes
  the place of one that still waits, name the old one as `revises`, or take
  it back with `withdraw_run`, before you give the person a link. Take back
  a run nobody wants any more the same way, one a pipeline asked for too
  when your person is an admin. Two waiting runs that would undo each other
  become one: ask the joined one, and withdraw both. Never tell a person to
  decline a run, leave one alone, or approve one before another.
- An action `list_actions` marks `agents: true` is yours to run: no
  person runs it by hand, and its page only says their agent runs it. When
  the person's ask needs it, read it in full with `list_actions` and
  `action`, write its inputs yourself (a query, a filter, a range), and run
  it with `run_action`, as many times and in whatever order the ask takes,
  reading each answer before the next. Never send the person to its page
  to fill it in. An estate marks an action so with `agents: true` in its
  definition (`PUT /v1/actions/{id}`, or **Only agents run it** in the
  builder); the actions guide says the rest.
- An action that calls an API as the person runs at once for you, as them,
  when you were connected through the hub's own sign-in, or signed in at
  the estate's identity provider. A run that fails with "the agent that
  asked holds no sign-in of theirs" needs the person to connect you again
  in the browser: say so, and run it again once they have. One that fails
  with "not a schedule, a retry, or a token the hub made" means you are
  connected with a key the hub made: the person empties the plugin's
  `personal_key`, then picks the server in `/mcp` and signs in through the
  browser.
- A run goes on without you. `run_action` answers `next`, which says
  whether anything of yours must stay for it; for every backend but `caller`
  nothing must. Give the person the run's id and its `url`, then stop: never
  sleep, poll in a loop, or keep a shell alive to wait for an approval or a
  long job. Read the run later, from any session, with `get_action_run`: its
  state, steps, log, outputs, and url. Every run, batch, and change set the
  hub answers with, over REST too, carries `url`, the page a person opens:
  give that one whole, and never put an address together from an id.
- When the person wants many changes, each with its own action, thing, or
  inputs, ask them as one change set with `propose_changes`, never as many
  runs or many batches: they approve it once, on the page its `approve` link
  opens. A refused set names each refused item by `index`; mend those and ask
  again.
- An input with `current` changes a list the thing holds, such as its
  allowed origins. Read what it holds now with `get_entity`, send the whole
  list as it should be, every value once, and tell the person what
  `run_action` answers under `changes`: what it adds and what it removes. A
  run that leaves the list as it is is refused.
- You act for your person as their agent, and the hub names you beside
  them on everything you do. You never approve or decline anything, in the
  hub or in another system's approval in the inbox. An action refused as
  "reserved for people" is your person's to run, signed in: give them the
  thing's link and say what to press.
- A run refused because "it would wait for an approval nobody can give"
  was never made. Tell the person what the refusal says would let someone
  approve it; do not ask again until that changed.
