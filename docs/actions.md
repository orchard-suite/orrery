# Self-service actions

An action is a form a person fills and a backend that does the work. The hub
validates the inputs, renders the backend's payload, hands it over, and keeps
the run as a row with a log. The hub itself runs no command: the backend is
yours, and it reports back. The one backend the hub carries out itself,
`record`, only writes an entity of the catalog, as a source you name. With
`caller`, the tool or person who asks does the work and reports: the hub
holds the approval and the record. With `job`, a starter you run starts one
container for the run the moment it is approved, so nothing of whoever
asked has to stay awake for it.

## The definition

```yaml
actions:
  - id: upgrade_argocd_app            # lowercase letters, digits, _
    title: Upgrade an ArgoCD application
    description: Set a container image to a new tag in the application's kustomization, commit it, and let ArgoCD roll it out.
    icon: argocd                       # a name from the icon set; without one it is drawn with its blueprint's icon, or a rocket
    group: Operations                  # the heading it is listed under when it has no home
    home: team:platform                # the one entity it belongs to, of any blueprint; it is listed under it (An action's home, below)
    blueprint: argocd_app              # the action runs on one entity of it, or of a list of them; leave out for a global action
    where: { field: sync_status, op: eq, value: Synced }   # only on entities this filter takes (optional)
    inputs:
      workload: { type: entity, title: Workload, blueprint: k8s_workload, required: true, where: { relation: namespace, target: "{{ entity.relations.namespace }}" } }
      image: { type: enum, title: Image, required: true, values: "{{ inputs.workload.fields.images }}" }
      tag: { type: string, title: New tag, required: true, description: The tag to deploy, such as 0.9.13. }
    backend: { ... }
    approval: false                    # true holds the run until it is approved; its asker may approve it unless selfApproval: false
    approvers: [{ values: [lead@example.org] }]  # the only people who approve it, who need no right to run it; left out, whoever may (Who asks, below)
    judge: true                        # an action with a change input: the estate's judge adds people to who is asked (Approval by the judge, below)
    confirm: false                     # true shows the person what they filled in, to check, before it is sent; always on for an input that changes a list (below)
    refreshes: [allowed_origins]       # fields of the entity it runs on that a run may write back once it succeeds (Writing back what a run changed, below)
    form: true                         # false: no form; only a tool starts it (An action with no form, below)
    on:                                # the events that start a run of it, each asked for a person (Started by an event, below); a global action only
      - { event: com.example.item.moved, where: { to: doing }, as: ada@example.com }
    access:                            # who may run it; left out, only an admin
      grants:
        - { path: teams, values: [platform] }
      home: true                       # whoever owns its home; or the ways of owning it, such as [lead]
      rules:                           # who may run it on which entity (see Who may run an action on what)
        - { owns: [developer] }
```

An action is defined in a catalog file under `actions:`, where git owns it,
or on Self-service by whoever holds `actions.manage`. A product can
declare its own actions with `PUT /v1/actions/{id}` each time it starts, so
the button is part of the product that does the work. It puts them with its
own source token once an admin gives its source the `actions` grant
(`actions: true` on the source, set on the Sources page or with
`PUT /v1/sources/{id}`). The action's origin is then `{kind: "source",
source}`, the source's write record lists it, and only that source removes it
with its token or puts over it; another source is refused with 409, and a
source without the grant with 403, recorded as a refusal. A token whose role
holds `actions.manage` works too, and its actions read as made in the web
app. Git still wins over both. Only an admin sets `access` and `home`; a save
by anyone else keeps the access and the home an admin gave the action, and a
new action without access is an admin's alone until an admin opens it. An import
brings one in the same way a scorecard comes in. The page's editor has a
Form tab and a YAML tab over the same definition: it checks the definition
as it is typed, with the hub's own checks, and previews the form it makes.

Write the description for a person and an agent: it is what the Self-service
page shows and what an agent reads to decide when to run the action.

## Inputs

| Type | What the form shows | What the hub stores | Options | Rules |
| --- | --- | --- | --- | --- |
| `string` | a text box | the text | `many`, `narrows`, `unique`, `current` | `pattern`, `minLength`, `maxLength` |
| `text` | a text area for several lines of plain text | the text, with its line breaks | | `pattern`, `minLength`, `maxLength` |
| `markdown` | a text area; the run's page shows it formatted, above everything else | the text | `narrows` | `minLength`, `maxLength` |
| `attachment` | a text area in a fixed-width font; the run's page shows it folded under its title, to open, copy, or download | the text exactly as sent, at most 1,000,000 characters | `format` | `maxLength` |
| `change` | a text area for a change statement as JSON; the run's page shows the change it states, above the decision | the statement, checked against the change statement contract | | |
| `planned` | a text area for a plan as JSON; the run's page says it as the heading, draws a sentence a change in groups above the decision, and folds it to who approved it and its counts once decided | the plan, each thing checked: at most 2,000 things | | |
| `number` | a number box | the number | `many`, `narrows`, `unique`, `current` | `min`, `max` |
| `boolean` | a checkbox | true or false | `narrows` | |
| `date` | a calendar | the day, as `YYYY-MM-DD` | `narrows` | `min`, `max` |
| `datetime` | a date and a time, asked for in the person's own time zone | the moment in UTC, as `2026-03-10T14:30:00.000Z` | | `min`, `max` |
| `email` | a text box that must hold an email address | the address, its domain in lower case | `many`, `narrows`, `unique`, `current` | `pattern` |
| `url` | a text box that must hold a URL | the URL | `many`, `narrows`, `unique`, `current` | `pattern` |
| `enum` | a select over `values`, or a row of buttons | the value picked | `many`, `values`, `display`, `narrows` | `minLength`, `maxLength` |
| `entity` | a select over the entities of `blueprint`, one or a list, that `where` takes | the entity id, `blueprint:key` | `many`, `blueprint`, `where`, `sort`, `current`, `narrows`, `show` | `minLength`, `maxLength` |
| `person` | a select over the people of the estate that `where` takes | the person's entity id, `blueprint:key` | `many`, `where`, `sort`, `current`, `narrows`, `show` | `minLength`, `maxLength` |

The kinds are one list, `INPUT_KINDS` in `src/shared/input-kinds.ts`. The
builder, the form, the hub's checks, the run page, and what an agent reads
all come from it. An option or a rule a kind does not take is refused when
the action is saved.

Every input takes `title`, `description`, `required`, `default`, and `when`
(Asking an input only when it matters, below). The
title and the description are rendered over the scope as the form fills, so
an input can say what it is about: `description: "Running now: {{ entity.fields.images.0 }}"`
shows the person what is deployed while they pick the new version. An
`enum` takes `values`: a list, or a template that renders to one, and an
optional `display`: `list`, the select, or `buttons`, which shows every value
at once as a button to press. Use buttons for a few short values. An `entity`
takes `blueprint`, an optional `where`, the same filter the search uses, and
an optional `sort`, `field` or `-field` as the search sorts: `-tag` offers
the highest version first, since a sort reads the numbers in text as numbers
and puts `0.9.10` after `0.9.9`. An unset value sorts last either way. Sort
versions by tag, not by `pushed_at`: an old tag pushed again is newest by
date. Left out, options come by title. An optional
`current` is a template whose value, or values, name the option in use now
by id, key, or title, and the form marks it "running now":
`current: "{{ entity.fields.images }}"` marks the tag a workload runs.

An `entity` input's `default` names its starting pick, rendered over the
scope like any template: an id (`blueprint:key`), a bare key of the input's
blueprint (one that holds no colon), an entity, or a list of them, whose first
is taken. So `default: "{{ entity.relations.app }}"` picks the run's own
app, from a `many` relation as well. A single entity input whose `where`
leaves exactly one option picks it: `where: { field: email, op: eq, value:
"{{ entity.fields.requested_by }}" }` fills in the person who asked. The
default counts on the hub too: a run asked for without that input takes it.

A `person` input is an `entity` input over the blueprint the estate says a
person is, which an admin sets on the Access page. It names no `blueprint` of
its own, and takes `where`, `sort`, `current`, and `default` as an entity
input does. An action with a `person` input is refused while the estate does
not say who a person is. Nothing fills it with whoever is running the action:
the scope already carries that as `{{ by.name }}`.

A `date` is a day with no time. A `datetime` is a moment: the form asks for
it on the person's own clock and names their time zone, and the hub keeps it
in UTC. A value sent to the hub must carry its offset, as
`2026-03-10T14:30:00Z` or `2026-03-10T09:30:00-05:00`.

An input marked `narrows` narrows what the action runs on. It names a
relation of every blueprint the action runs on, for an `entity` input whose
`blueprint` that relation points at, or a field, for any other input. The
form asks it first, then offers only the entities that point at or hold what
was picked. Run on an entity, from its row, its page, or a link, the input is
filled from the entity and shown, not asked; the hub fills it the same way,
and refuses a value that disagrees with the entity.

```yaml
blueprint: [app_service, function_app, virtual_machine]
inputs:
  environment: { type: entity, blueprint: environment, narrows: environment, required: true }
```

`many: true` makes the value a list: an `entity`, `person`, or `enum` input
is picked with checkboxes, and a `string`, `number`, `email`, or `url` input
is asked a row a value. Each row is its own box, checked by the input's kind
and rules as the person leaves it. **Add another** under the rows, or Enter in
a row, adds an empty row and moves to it. Each row has a remove button: it
shows while the row is pointed at or holds the focus, always on a touch
screen, and Tab reaches it like any button. Pasting several lines into a row
makes a row a line. An empty row is dropped when the form is sent, and a value
given twice is refused, by the form and the hub alike, with the value named:
`expected each value once: https://a.example.org is in the list twice`. The
same editor is drawn in the form, the run-again form, and the builder's
preview. Nothing picked is an empty list. In the scope a list of entities is a list of entity shapes, so
`{{ inputs.workloads }}` renders as JSON for a backend, and
`{{ inputs.workloads.key }}` is the list of their keys.

### Changing a list the entity holds

A `many` input of `string`, `number`, `email`, or `url` takes `current`: a
template of the list the entity holds now. The input then changes that list,
such as the web origins an app allows.

```yaml
- id: set_allowed_origins
  title: Change allowed origins
  description: Changes the web origins the app accepts. The identity team approves it.
  blueprint: web_app
  inputs:
    origins:
      type: url
      title: Allowed origins
      many: true
      current: "{{ entity.fields.allowed_origins }}"
  access:
    rules:
      - { owns: true, approval: true }
  backend:
    type: runner
    runner: identity-runner
    command: [/set-origins, --app, "{{ entity.key }}", "--want={{ inputs.origins }}", "--had={{ run.current.origins }}"]
```

- The form starts from the list `current` renders to, unless the input has a
  `default`. The person edits it row by row.
- The form always asks for a review, whatever `confirm` says. The review shows
  the change against `current`: **Added**, **Removed**, and **Unchanged**,
  folded under its count. The button stays off until the person ticks **This
  is what I want**.
- A run that leaves the list as it is, as a set, is refused: neither the
  order nor a value given twice counts. The form says so at the input, and
  the hub refuses it with `Input "origins": this is the list as it is now, so
  nothing would change` before anything is asked or approved. With several
  such inputs, the run is refused only when it changes none of them.
- The hub renders `current` again when the run is asked for, over the entity
  as the person who asked sees it, and keeps that list on the run as
  `current`, by input name. A run that waits for approval keeps it as it was,
  whatever the entity holds later.
- The run's page shows the same **Added** and **Removed** lists under **What
  it changes**, so whoever approves it sees exactly what changes. The record
  in the approvals blueprint says it in its `reason`: `Allowed origins adds:
  https://d.example.org` and `Allowed origins removes: https://c.example.org`.
- The backend's scope holds the kept list as `run.current.<input>`. A backend
  compares it with what is live and refuses the run when the two differ:
  someone changed the list between the ask and the run.
- An agent reads `current` on the input in `list_actions`, and `run_action`
  answers `changes`: per input, what the run adds, what it removes, and how
  many values it keeps.
- Such an input cannot be asked once for many: each entity holds its own
  list, so a batch of the action is refused.

`current` on any other kind but `entity` and `person` is refused when the
action is saved, and so is `current` on a list kind without `many: true`.

An `attachment` is for a long text a backend or a tool sends with the run,
such as the full plan of an infrastructure apply. The run's page keeps it
folded under its title until the reader opens it, and offers it to copy or
download either way. Only the run keeps it: a list of runs, the activity log,
and a notice say only how long it is.

Say what the text is with `format`. `format: markdown` draws it as a document,
with its headings, its lists, and each `diff` fence as a diff: the lines
numbered, what goes in red, what comes in green, and the words that moved
marked. Left out, or `format: text`, the page shows the text as it was sent,
in the terminal colours it carries, which suits a Terraform plan; one that is
a plain unified diff is drawn as a diff.

```yaml
inputs:
  plan: { type: attachment, title: The whole plan, format: markdown }
```

### A plan

A `planned` input is for a backend that plans before it changes, such as an
infrastructure apply: it names each thing the run will remove, replace,
change, add, or take in (`act`: `remove`, `replace`, `change`, `add`,
`import`), what kind of thing it is (`kind`, in the backend's words), which
one (`name`), and the parts of it that move (`parts`, each a `name` and how:
`added`, `removed`, `changed`, `later` for one known only once it runs, or
`replaces` for one that forces the thing to be replaced):

```json
{ "inputs": { "planned": { "items": [
  { "act": "replace", "kind": "federated_credential", "name": "deploy", "parts": [{ "name": "issuer", "how": "replaces" }] },
  { "act": "add", "kind": "blob_container", "name": "reports" }
] } } }
```

A backend may also say each thing in plain words, and the page then reads
as sentences rather than names. On an item: `title` (the thing as people
call it), `icon` (a name from the icon set, such as `azure_key_vaults`),
`about` (what kind of thing it is, in a person's words, as a noun a number can
stand before: `managed identity`, never a sentence), `detail` (what else a
reader should know of it, in a sentence or two, under its line), and `code` (the
backend's own text of this change, at most 4,000 characters, folded under its
line). A grant says who it lets in as `access`: `who` and `on`, each a thing
(`title`, and `icon`, `about`, and `id` if it has them), `can` (what they may do,
worded to read after "can" and before what it is on: `read the secret in`,
`sign in as`), and `in`, `role`, and `wide` if it has them (where they may do
it, read after "in"; the backend's name for the grant; and how far it reaches
where that is wider than one thing). A
thing's `id` is its id where it lives, shown under its title, and under the
heading where the whole plan is about one `who`. Where the backend could read
no name, the title is the id and `unnamed` says why in a few words, such as
`Name not found`, shown in the id's place. The hub then looks for that id in the catalog, as
whoever reads the plan: a thing whose key it is, or whose field marked
`identifies` holds it (docs/modelling.md), gives its title, its picture, and a
link to its page, on the run, in a list, to an agent, in a notice, and in the
approvals record. The last two say only what whoever asked for the run may see. What
the backend sent is kept as it came. An id that finds things of different
titles stays an id. A part may carry `title`, `was`,
and `now`. The plan may say where it lands as `where`: a `name`, and `live`
when people use what it changes.

Items are what changes for people, never the edit that causes it. A backend
that edits a file to bring its changes about names the file under `edits`,
each a `title`, `says` (what the edit does there, in a few words), and `code`
(the edit as a diff). The page shows them under the changes as "The edit
behind it", folded, and counts none of them. An edit that brings nothing else
about is itself the change: send it as an item. `why` says why the change was
made, in its maker's words, and stands under the heading. `asks` says why the
backend leaves a change like this to a person. It is shown in "Why it came to
you" in place of "The writer could not name what 1 part does", and only
where the change statement marks a part `unnamed` and the judge asks people
over it.

```json
{ "where": { "name": "prod", "live": true }, "items": [
  { "act": "add", "kind": "role_assignment", "name": "grant.reader",
    "access": { "who": { "title": "reader-app", "icon": "azure_managed_identities", "id": "11111111-1111-1111-1111-111111111111" },
                "can": "read the secret in", "on": { "title": "app-token", "icon": "azure_key_vaults", "about": "secret" },
                "role": "Key Vault Secrets User" } },
  { "act": "replace", "name": "insights", "title": "insights", "icon": "azure_application_insights",
    "parts": [{ "name": "location", "title": "region", "how": "replaces", "was": "centralus", "now": "eastus2" }] }
] }
```

The run's page says the plan in one sentence as its heading: by its counts
("Replaces 1 and adds 1."), or, where it is said in plain words, by what it
does ("Lets reader-app read the secret in app-token.", "reader-app gets 2
permissions on Directory.", "Makes 1 managed
identity, gives 2 accesses, and takes 1 away.", "Changes 5 tool settings.").
There each number names what it counts: the `about` the things share, else
their `kind`, else "thing". Under it are why it was asked for, a bar of how it
splits where it holds more than one change, why it came to the reader, and its changes in groups, riskiest first
(removed, destroyed and made again, access taken away, access given, changed
in place, new things, taken in), one sentence a change. The statement, its
route, the whole plan, and the inputs fold into one record under them. Once
the run is decided the changes fold to one bar: who approved it, when, and
its counts. The activity log and a notice carry only the sentence. A list of
runs carries the sentence as the input, and beside it `plan` on the run: how
many things each group holds (`counts`, riskiest first, access apart from
things) and `where` it lands. The desk draws a waiting run from it: a chip a
group, and the place beside the name, marked when it is `live`. A plan of no things changes nothing; send `{ "items": [] }`.

### A change statement

A `change` input is for a tool that changes a live thing, such as an
infrastructure apply: it sends what the change will do as a **change
statement**, the platform kit's contract (`change/schema/statement.json` in
`github.com/orchard-suite/platformkit`). An action declares at most one, and
never as a list, worked out, or in a batch:

```yaml
inputs:
  plan:
    type: change
    title: The change
    required: true
```

The tool sends the statement as an object, or as JSON text of one:

```json
{ "inputs": { "plan": { "key": "plan-7f3a2c", "writer": { "name": "infra", "version": "3.1.0" }, "actor": { "kind": "agent", "id": "agent-1", "on_behalf_of": "user@example.com" }, "things": [{ "blueprint": "workload", "key": "acme-api-prod" }], "artifact": { "kind": "plan", "digest": "sha256:9f2c…" }, "applier": "hub", "effects": [{ "kind": "stops", "subject": { "blueprint": "workload", "key": "acme-api-prod" }, "path": "in-place", "size": 2, "undo": "yes", "claim": { "from": "writer" } }] } } }
```

The hub checks it as the run is asked and refuses one that breaks it,
naming the input and the part: against the contract's schema, and against
the rules the platform kit's validator adds to it. No name but the actor's
`id` and `on_behalf_of` holds an email address; no name holds `=`, a PEM
header, what reads as a JSON web token, or a run of 32 letters and digits
that mixes upper case, lower case, and digits; and an effect of a base kind
with no unit (`opens`, `loses`, `cuts`) has no size. A kind the estate adds
is the judge's to check. The schema and the base kinds it checks with are
copies in `src/shared/change/`, of the platform kit version `go.mod`
requires; a Go test holds each copy to that version byte for byte.
The run keeps the statement and its digest (`statementDigest`): `sha256:`
over its canonical form, as the contract takes it.

Whoever decides the run reads the change, not its JSON: the run's page shows
where it runs (a job the hub starts, or the machine that asked), who asked,
the artifact, the things it touches, each effect with the thing it is on,
its path, its size, whether it can be undone, and where the claim came from,
and each part the writer could not name an effect for. A notice of a run
that waits says the same in words.

A run that carries a statement writes four kinds of change event, each in
the contract's shape, in the activity row of the change that made it:

| Event | When | What it says |
| --- | --- | --- |
| `change.stated` | the run is asked | the statement and its digest |
| `change.routed` | right after | the route: to people, the people who may decide the run now and its quorum, when it waits for approval; to no one when it does not. The hub is the judge (`orrery`, its version, the pack `action.<action id>`, the rule `action-approval`), unless the action opts in to the estate's judge: then it carries that judge, its route with the action's own approvers added, its reasons, the fences, and its drafts (below) |
| `change.decided` | each approve and decline | who, and yes or no |
| `change.ended` | the run reaches a final state, once | `ok`, `failed`, or `refused`, and the applier's check |

Each event's key is the run's: `<run id>.stated`, `.routed`, `.decided.<n>`
(the nth answer), and `.ended`, and each after the first names the stated
one. The check comes from what the applier reports as outputs:
`statement_check` is `matched`, `differed`, or `unchecked` (unchecked when it
reports none; for a statement the hub wrote and applies, the hub reports it
itself before the backend is called, below), and `statement_differs` names the statement's fields that
differed, comma-separated. A statement that differed was refused by its
applier and ends `refused`. A run that is declined, sent back, or cancelled
before it ran ends `refused`; one stopped while it ran, or whose outcome is
not known, ends `failed`.

The Annals forwarder sends each event as a record of its own (README,
Access). A run whose action has no `change` input writes none of this; a
statement sent to one is dropped like any input the action does not ask.

With `DISPATCH_URL` and `DISPATCH_TOKEN` set, every one of the four events
also goes to the desk, which keeps each change on the things it touches and
watches it from its end. This is the only way the desk hears of a change.
They go in batches of up to 200, as `POST /v1/change-events` with the body
`{"events": [...]}`. The desk answers 200 with how many it kept, or 400
with `{"error", "index", "reason"}` naming the first event it refuses, keeping none of
the batch. A refused batch is sent again in halves until the event the desk
refuses is alone, and only that event is logged and passed over. Any other
answer, a 400 that names no index among them, leaves the events in the log:
the forwarder keeps its own mark, moved only past rows a minute old, and the
next pass sends them again. So a desk that is down, or does not take the
route yet, loses nothing, fails no run, and holds up no notice.
`orrery.dispatch.change_events` counts what the desk answered.

### A change the action states itself

The decision is ORY-5011. A person on a form, or a product asking for one, has no statement to send.
An action whose own work is the change, such as a restart, says what each
run does instead, with `states` on its change input. The hub then writes
the run's statement itself, and nobody is asked for it:

```yaml
blueprint: key
inputs:
  change:
    type: change
    title: The change
    states:
      effects:
        - { kind: cuts, path: in-place, undo: partial, each: holders }
judge: true
```

A part whose effect the action cannot name, such as what a job it starts
does, goes under `unknown` as `{ part, why }` (`why` is `unread` or
`unnamed`), on the entity the run is on; the judge's `unknown` fence then
sends the run to people. `states` names at least one effect or part.

Each effect is on the entity the run is on, or, with `each`, on every
entity that relation of it reaches; one it reaches nothing through states
nothing. The hub reads the entity as it holds it, never as whoever asks may
see it, so a relation they cannot read still names what the change touches.
The statement it writes:

| Part | What it is |
| --- | --- |
| `key` | the run's id |
| `writer` | `orrery`, at the hub's version |
| `actor` | whoever asks: a person; an agent, or a product asking in a person's name, `on_behalf_of` them; a token for itself, or `on_behalf_of` the person it asks for |
| `things` | the entity, then each subject |
| `artifact` | `action-run`, with the digest of the canonical form of the action, the entity, and every other input, so a different ask is a different change |
| `applier` | `hub`, or `asker` for a `caller` action |
| `effects` | each effect as stated, its claim `writer` with the action's id as its rule |

The input is never asked: a statement sent for it is dropped, as for any
input not asked. It has no `required`, `default`, `many`, `when`, or
`value`, the action runs on a blueprint, and each `each` names a relation
of every blueprint it runs on; the save is refused otherwise. A statement
the hub could not write within the contract refuses the run with 409. From
there the run is routed, judged, decided, and ended exactly as one whose
statement was sent.

**The hub proves it before the backend is called** (ORC-6003). A run whose
statement the hub wrote, and which the hub applies (`applier: hub`), is
checked as it is handed to its backend: the hub works the statement out
again from what would run, the action, the entity, and the inputs the run
holds, and compares its digest with the one approved (`statementDigest`).
The same, the run goes on, with `statement_check: matched` in its outputs
and a line in its log. Different, the backend is never called: the run
fails with `statement_check: differed` and `statement_differs` naming the
statement's fields that differ, its log says `refused: what would run is
not the change approved`, and its `change.ended` event says `refused`.

**A value its approver gives** (An input whoever approves gives, above) is
part of what runs, so the statement covers it. A run of such an action is
stated, routed, and held for approval as any other, but its change events
wait: the yes that lets it start joins the values to the inputs, and the
hub states the change again over all of them. Only the `artifact` changes,
since its digest covers every input. That digest becomes the run's
`statementDigest`, the yes binds to it, and the hub then writes
`change.stated`, `change.routed`, and a `change.decided` for each yes, all
with that digest, so every event names one statement and the desk takes
them whole. Its log says `its change is stated over what was given`. A run
that ends before that yes (declined, sent back, withdrawn, or expired) has
its events written then, over the statement it was asked with, and ends
`refused`.

#### A feature flag

A flag turned on or off is changed in place, and turning it back undoes it:

```yaml
id: flip_flag
title: Turn a feature flag on or off
blueprint: feature_flag
inputs:
  enabled: { type: boolean, title: Turn it on }
  change:
    type: change
    title: The change
    states:
      effects:
        - { kind: cuts, path: in-place, undo: "yes" }
judge: true
backend:
  type: webhook
  url: https://flags.example.org/flags/{{ entity.key }}
  method: PUT
  secretRef: flags-token
  body: { enabled: "{{ inputs.enabled }}" }
```

Asked to turn `acme-checkout` on, the run carries the statement the hub
wrote, and its `change.stated` and `change.routed` events go out at once:

```json
{
  "key": "<run id>",
  "writer": { "name": "orrery", "version": "<hub version>" },
  "actor": { "kind": "person", "id": "user@example.org" },
  "things": [{ "blueprint": "feature_flag", "key": "acme-checkout" }],
  "artifact": { "kind": "action-run", "digest": "sha256:..." },
  "applier": "hub",
  "effects": [{ "kind": "cuts", "path": "in-place", "undo": "yes",
    "subject": { "blueprint": "feature_flag", "key": "acme-checkout" },
    "claim": { "from": "writer", "rule": "flip_flag" } }]
}
```

The judge routes it, and a person approves it. Before the call to the flag
service the hub works the artifact out again from `enabled: true`. Had
anything changed the run's inputs since the yes, say to `enabled: false`,
the digest would differ, the flag service would not be called, and the run
would end `refused` with `statement_differs: artifact`.

#### A configuration value its approver types

The person who knows the value is the one who approves it:

```yaml
id: set_setting
title: Set a configuration value
blueprint: setting
inputs:
  value: { type: string, title: The value, from: approver, required: true }
  change:
    type: change
    title: The change
    states:
      effects:
        - { kind: cuts, path: in-place, undo: "yes" }
judge: true
backend:
  type: webhook
  url: https://config.example.org/settings/{{ entity.key }}
  method: PUT
  secretRef: config-token
  body: { value: "{{ inputs.value }}" }
```

1. Someone asks for `acme-theme` to be set. Nothing they send for `value`
   is kept. The run waits, and its record in the approvals blueprint says
   `Whoever approves gives: The value (required)`.
2. The approver approves with `{"inputs": {"value": "blue"}}`. Without a
   value the yes is refused, naming `value`.
3. The hub joins `value: blue` to the inputs, states the change again over
   them, binds the yes to the new digest, and writes `change.stated`,
   `change.routed`, and `change.decided` with it. The log says
   `approved by user@example.org; user@example.org gave The value; its
   change is stated over what was given, sha256:...`.
4. Before the configuration service is called, the hub works the artifact
   out again from `value: blue`. The same, it sets the value and the run
   ends `ok`, `matched`. Different, the service is not called and the run
   ends `refused`.

### Approval by the judge

An action with a `change` input may hand who must look at each run to the
estate's judge (Trellis), with `judge: true` beside its approval settings:

```yaml
id: apply_plan
inputs:
  plan:
    type: change
    required: true
backend: { type: job, starter: east, template: infra-apply }
judge: true
```

Each run's statement goes to the judge before the run is queued, as
`POST <JUDGE_URL>/v1/judge` with the body `{"statement": ...}` and the
header `Authorization: Bearer <JUDGE_TOKEN>`. Both are hub settings:
`JUDGE_URL` is the judge's machine door on the cluster network, and
`JUDGE_TOKEN` a token the judge issued for the hub. With either unset the
judge is off, the way Annals and the desk are off without their tokens:
the hub starts, logs that the judge is off, and calls nothing. The token
is never logged. A 200 answers `{"judge": {"name", "version", "pack"}, "route",
"reasons", "drafts"}`, the platform kit's `Route`, `RouteReason`, and
`Draft`: a route is `{"to": "no_one"}`, or `{"to": "people", "grants":
[{"path", "field", "values"}], "quorum", "by", "start"}`, its grants named
as the hub names approvers. A 400 answers `{"error", "reason"}`. The hub
holds the answer to the kit's route rules (`validateRoute`): a route of no
one names no one, no quorum, and no time; a route to people names 1 to 16
grants of 1 to 50 people each and a quorum of at least 1; a reason names an
effect or a part of the statement (by an index the statement has), a fence,
or a rule; no fence stands on a route of no one; no name holds an address
or what reads as a value or a secret. Anything else the answer says is
passed over.

**The judge only adds.** The action keeps the approval it names for itself
(`approval`, `quorum`, `selfApproval`) and the approvals its access rules
name (`approval` on a rule, tiers, approvers a product named):

- A route of no one queues the run at once only when the action and its
  rules ask no one. When they ask someone, the run waits for them as if no
  judge were asked. A judge answer of no one on an action with
  `approval: true` still waits for that approval.
- A route to people asks its grants as well: the run waits for `quorum`
  yeses from people its grants let in, and no override, and for whatever
  the action's own approval asks. The person who asked counts when the
  grants let them in, unless the action says `selfApproval: false`
  (ORY-2011). Both must be met. Each yes
  counts for whatever it may (`for` on each of `approvedBy`: `action`,
  `route`, or both), and the yes that leaves nothing owed starts the run. A
  run only the route holds has `approvalsNeeded` 0.

**The fences.** Each sends the run to people as `approval: true` sends a
run, and is a reason on its route:

| Fence | When |
| --- | --- |
| `judge_down` | the judge gave no answer: `JUDGE_URL` or `JUDGE_TOKEN` is unset, the call failed, it took longer than three seconds (the hub waits no longer, and never waits on the judge to pass a change), it answered anything but 200 (a 401 or 403 for the hub's token too), or its answer breaks the rules above. The route then names no judge |
| `asker` | the judge said no one, and the statement's `applier` is `asker`: a change applied on the machine that asked never goes to no one |
| `unknown` | the judge said no one, and the statement lists a part the writer could not name an effect for, or the judge gave an effect the proof `unknown` |

A run of a judge-routed action that states no change goes to people the
same way, without asking the judge, and writes no change event.

**What the run keeps.** The run keeps its route as its `change.routed`
event says it (`routed`): the judge, the route, each reason, and each
draft. What the route asks beside the action's own approval is
`routeAsks` (`{grants, need}`). The quorum, `by`, and `start` are the
run's own, whatever the action says later:

- The run is not started before `start`: a run approved before then is
  queued for then (`retryAt`), its log says so, and whoever would start it
  earlier is refused. A caller's run left unstarted is given up counting
  from `start`.
- `by` is when the decision is due. It shows on the ask.
- A draft is what a pack not counting yet would have answered. It is kept
  and shown, marked as a draft, and never changes who is asked.

**The ask.** The run's page shows, under the statement, who judged it, the
route, when it is due and when it may start, each reason (which effect, on
which thing, at what proof, and which fence), and each draft. A notice of
a run that waits says why it is asked in plain words, reasons that say one
thing as one sentence, as the top of the run's page does.

**An approval binds to the statement.** Each yes keeps the digest of the
statement it was given for (`digest` on each of `approvedBy`). An approve
call may send `{"digest"}`, the `statementDigest` the approver was shown;
the run's page always does, and a digest that is not the run's is refused
409. A different statement is a new run, and the applier's own check of
what it holds stays as it is.

The `change.routed` event carries the judge (absent only under
`judge_down`), the route the run takes: to people when the route or the
action asks anyone, with the route's grants and then the action's own
approvers, the larger of the two quorums, and the route's `by` and
`start`; its reasons: the judge's, then the fences, then `action-approval`
when the action's own approval holds the run; and the judge's drafts.

### The watch's verdict

The estate's watch reads what a change did once it ended, and says it as a
`change.observed` event: for each effect kind on each thing, by the path the
change took, whether it looked and saw nothing (`clean`), saw harm (`harm`),
or could not look (`blind`). It posts the event to
`POST /v1/ingest/change-events`, `{"events": [...]}` (up to 100), with a
source token whose source an admin gave the `watches` grant on the Sources
page. The hub reads each event strictly against the platform kit's
event schema (`change/schema/event.json`, copied to `src/shared/change/` and
held to the kit version `go.mod` requires), so a field the contract does
not have is refused. Its `of` must name a `change.stated` event this hub
sent (`orrery`, `<run id>.stated`), and its digest must be that change's.
One bad event refuses the batch with 400 `{"error", "index"}` and none of
it is kept. The sender is the source's own id, whatever the event says. An
event is kept once for each sender and key, as a `change.observed` row with
its run; posted again it counts as a duplicate. The answer is
`{"kept", "duplicate"}`.

Each verdict moves the **safe paths** of the things it saw, kept as
`orrery_safe_path` entities, one for each thing and path, keyed
`<blueprint>/<key>/<path>`:

| Sight | What it moves |
| --- | --- |
| `clean`, on a path other than `in-place`, of a kind that is no exposure | `proven_at`, to the end of the watch's window, and `proven_run` |
| `harm`, on such a path | `failed_at` and `failed_run`; a path one kind saw harm on is not proven by another |
| `blind` | nothing |
| `in-place`, or an exposure kind | nothing: in-place absorbs nothing, and the statement itself proves an exposure |

A day only moves forward, so a verdict with an earlier window, or one sent
twice, changes nothing. A thing the catalog does not hold gets no safe path,
and a safe path goes with its thing: once the thing is deleted, the next
lifecycle pass lets its safe paths go.
A safe path is green while it was proven after it last did harm, and red
otherwise. A kind the estate adds counts as a disruption, since the watch
watches nothing else. The thing's page lists its safe paths and their days,
and a safe path is seen by whoever sees its thing until an admin says
otherwise, as for the hub's other blueprints
(`/v1/access/hub-blueprints/orrery_safe_path`).

### Changes nobody stated

The gate sees only changes a writer states. A change made any other way,
by hand in a cloud console, from a laptop, or on something the deploy tool
does not manage, is still a change to a live thing (ORC-6006). The hub sees
it from the estate's activity logs, and never blocks it.

**A log reader** is a source an admin gives a log on the Sources page or
with `PUT /v1/sources/{id}`, as `log`:

```json
{
  "title": "Cloud activity",
  "class": "pusher",
  "blueprints": [],
  "cadence": "10m",
  "log": {
    "kind": "azure-activity",
    "things": [
      { "blueprint": "azure_resource", "field": "resource_id" },
      { "blueprint": "azure_resource_group", "field": "resource_id" }
    ],
    "appliers": [{ "id": "00000000-0000-0000-0000-000000000000", "actions": ["infra_apply"] }],
    "slack": "15m"
  }
}
```

- `kind` is the log's kind, as its reader names it.
- `things` say which catalog fields hold a provider's own id of a thing. A
  write's resource resolves to the entity whose field holds the longest
  part of its id, at each slash, without case, so a write to a site's
  settings resolves to the site. `$key` reads the entity's key, and `types`
  holds a rule to the provider's kinds of resource it names.
- `appliers` are the identities the estate's gated paths apply as, each for
  the actions it applies, or every action when it names none.
- `slack` is how far a write may fall outside a run's start and end and
  still be the run's: a log is written minutes after the write.

`cmd/log-reader` (the image `orrery-log-reader`) reads one log, with an
adapter for each kind: `azure-activity` (a subscription's activity log,
read through Resource Manager), `cloudflare-audit` (an account's audit
log), and `kubernetes-audit` (a cluster's audit log files, in the API
server's form or a cluster manager's log of the requests it proxies). Its
settings are at the top of each adapter's file. It keeps no state: each
pass reads back `LOOKBACK` and posts every write, and the hub keeps each
once.

**The post.** `POST /v1/ingest/writes`, `{"read": {"through"}, "writes":
[...]}` (up to 500), with the source's token. Each write is its `ref` (the
log's own reference for the row), `at`, `operation`, `resource` (the
provider's id), `type`, and `actor` (`kind`, `id`, and `on_behalf_of`). It
names things and never a value. `read.through` is when the reader last
read, kept as the source's last run, so a reader that stops reading goes
grey on its cadence.

**The match.** A write is a gated run's when the run carries a statement,
the run's applier made the write (for a run applied where it was asked,
whoever asked, or an agent or a product acting for them; for a job the hub
started, an identity `appliers` names for its action), the thing the write
resolved to is in the statement (a thing or an effect's subject), and the
write falls between the run's start and end, give or take `slack`. Every
other write is an **unstated change**, a write by an applier outside its
runs too, marked `applier`.

**The record.** Each write is kept once for each source and `ref`, as a
`change.written` row on the thing it touched, carrying the platform kit's
event: a matched one names its run's `change.stated` event and digest, an
unstated one names neither. The Annals forwarder sends it as a record of
the run's change, or as a change of its own; the change event forwarder
sends it to the dispatch desk, whose watch takes up an unstated one. The
answer is `{"kept", "duplicate", "matched", "unstated", "unresolved",
"refused"}`; a write that breaks the contract is refused alone, by its
index, and the rest are kept.

**Blind is not clean.** An entity's page, and `get_entity`, say which logs
are read for its kind of thing and when each last read. A kind no log
covers says it is unwatched for writes, never unchanged.

### Rules

A rule is what a value must keep. The form checks it as the person leaves the
input and again when they submit, and shows what is wrong at the input. The
hub checks every value again, whoever sent it.

| Rule | On | What it holds |
| --- | --- | --- |
| `pattern` | `string`, `text`, `email`, `url` | A regular expression the whole value must match. |
| `minLength`, `maxLength` | `string`, `text`, `markdown` | How many characters the text holds. `attachment` takes `maxLength` alone. |
| `minLength`, `maxLength` | `enum`, `entity`, `person` with `many: true` | How many are picked. |
| `min`, `max` | `number` | The least and the most. |
| `min`, `max` | `date`, `datetime` | The earliest and the latest day. |

A day bound is a day, `2026-03-10`, or one counted from today: `today`,
`today+30d`, `today-2w`, `today+1m`, `today-1y`. Today is the day in UTC. A
day bounds a `datetime` too: `min` from the start of that day, `max` to its
end. A `datetime` also takes a moment with an offset as a bound.

A pattern is matched against the whole value, never a part of it, so
`[A-Z]+-\d+` takes `OPS-12` and refuses `see OPS-12`. It is at most 200
characters, and a repeat inside a repeat, such as `(a+)+`, is refused: one
can take forever to match. The check is plain, so it also refuses some
patterns that are safe, such as `([a-z]+-)+`. Where that happens, write a
looser pattern with no group that repeats, such as `[a-z-]+`, and let the
backend refuse the rest. With a `many` input, each item keeps the pattern,
and a list a person types holds each value once.

Each rule has its own plain error. `hint` replaces it with words of your own,
for a rule whose error would not tell the person what to type:

```yaml
inputs:
  ticket:
    type: string
    required: true
    pattern: "[A-Z]+-\\d+"
    hint: Give the ticket's key, such as OPS-12
  starts: { type: date, required: true, min: today, max: today+30d }
  reviewers: { type: person, many: true, minLength: 1, maxLength: 3 }
  size: { type: enum, values: [small, medium, large], display: buttons, default: small }
  contact: { type: email }
  reason: { type: text, maxLength: 500 }
```

A hint with no rule and no `unique` beside it is refused, and so is `min`
past `max` or `minLength` past `maxLength`.

### Asking an input only when it matters

`when` on an input is a filter, the same one the search uses, over the
inputs above it. The input is asked only while the filter matches. Each
input above is a field by its own name:

```yaml
inputs:
  env: { type: enum, values: [dev, prod], required: true }
  ticket:
    type: string
    required: true
    when: { field: env, op: eq, value: prod }
```

The form shows `ticket` once `env` is `prod`, and takes it away when `env`
changes. An input that is not asked is not required and not checked, and the
run stores nothing for it. The hub decides again at every run, over the
values it checked: what is sent for an input that is not asked is dropped,
never refused. What a person typed into an input before it went away is
forgotten when they submit.

An `entity` or a `person` input reads as its id, `blueprint:key`. A `when`
does not step into the fields of what was picked. An input that was itself
not asked, or was left empty, reads as unset, so `{ field: ticket, op: exists }`
is false for it.

A `when` is refused when it reads an input declared after it, one that does
not exist, or the input itself. It is refused when it tests anything but an
input, and when it reads the time (`within`, `older`): which inputs a run
was asked never moves after the run. It is refused on an input that
`narrows`: that input is asked before the entity the action runs on, so it
is always asked.

### Working a value out

`value` on an input is an expression over the inputs above it, in the
language of calculation fields (the README's "Fields" names what it can do). The input is never
asked: the form shows what the expression gives, and it changes as the
person fills in the inputs it reads.

```yaml
inputs:
  name: { type: string, required: true, pattern: "[a-z][a-z0-9]*" }
  env: { type: enum, values: [dev, prod], required: true }
  slug:
    type: string
    title: Its name in the cluster
    value: "lower(name) + '-' + env"
    maxLength: 40
```

The hub works the value out again at every run and never takes it from the
request. What it gives is checked as the input's kind and by its rules, as a
typed value would be: a `slug` longer than 40 characters is refused with a
plain error that names `slug`. The result is not turned into the kind: an
expression for a `number` input must give a number. An expression that gives
nothing leaves the input empty.

The expression must parse, and may read only inputs declared above it. A
worked-out input has no `default`, is not `required`, and is not `many`. A
kind that is picked (`enum`, `entity`, `person`) is never worked out, and
neither is an input that `narrows`. An `entity` input the expression reads
is its id. A worked-out input may carry a `when`: it is then worked out only
while the `when` matches.

### Refusing a value that is taken

`unique: { blueprint, field }` on a `string`, `email`, `url`, or `number`
input refuses a value that an active entity of that blueprint already holds
in that field. `field` is `key`, `title`, or one of the blueprint's fields.
Text is the same whatever its case, so `Billing` is taken when `billing`
exists.

```yaml
inputs:
  name:
    type: string
    required: true
    unique: { blueprint: service, field: title }
    hint: A service by that name exists. Pick another name
```

The hub checks when the run is asked for, and the form shows the refusal at
the input. The refusal says "Name is already taken", or the input's `hint`.
The check is the hub's own, over every entity, whoever asks. It says that a
value is taken and nothing else: not which entity holds it, and nothing a
person who may not see that blueprint could not have guessed by trying. The
form does not check as the person types. Whoever saves the action must see
the blueprint, and the field must exist.

Two runs asked for at the same moment can both pass the check, since
neither has written anything yet. Where that matters, let the backend that
creates the thing refuse the second.

### What shows under each option

`show: [field, ...]` on an `entity` or a `person` input puts those fields of
each option on a second line under its title, in the list and under the
option picked. It takes at most 4 fields.

```yaml
inputs:
  team: { type: entity, blueprint: team, required: true, show: [lead, channel] }
```

The fields are read as the person may see them: one they may not see is
left out, and so is one an option does not hold. A value reads as it does
in a grid cell. A field must exist on at least one blueprint the input picks
from; on the others it is skipped.

### Sections

`sections` on the action groups its inputs under headings. Each section has
a `title`, an optional `description`, and the `inputs` under it, in the
order the form asks them.

```yaml
sections:
  - title: What it is
    inputs: [name, env, slug]
  - title: Who owns it
    description: The team that is paged when it breaks.
    inputs: [team, ticket]
```

An input no section names is asked last, under no heading. A section whose
inputs are all not asked is not drawn. An input that `narrows` is asked
with what the action runs on, above every section, so a section may not
name one.

A section is refused when it names an input that does not exist, an input
twice, or an input another section names, and when it holds no input. The
sections must keep the order the inputs need: an input may not come before
one its `when` or its `value` reads.

### Walking through it as steps

`walk: true` on an action with `sections` shows one section at a time. The
form says where the person is, as "Step 2 of 4", with Back and Next. Each
step is checked before Next moves on, and the last step's button runs the
action. With `confirm: true`, or an input that changes a list the entity
holds, the check of everything filled in comes after the last step.

A step that holds no asked input is skipped, and the count is of the steps
left. The inputs no section names are a last step, "Everything else". When
the form asks what the action runs on, that is the first step. A walk with
one step is drawn as a plain form. When the hub refuses a run over one
input, the form goes to that input's step.

### A full form

One action with sections, a walk, an input asked only for production, a
worked-out value, and a unique check:

```yaml
id: new_service
title: Ask for a new service
description: Asks the platform team for a new service. Use it before any code exists.
icon: rocket
confirm: true
walk: true
inputs:
  name:
    type: string
    title: Name
    description: Lowercase letters and digits.
    required: true
    pattern: "[a-z][a-z0-9]*"
    maxLength: 30
  env:
    type: enum
    title: Environment
    values: [dev, prod]
    display: buttons
    default: dev
    required: true
  slug:
    type: string
    title: Its name in the cluster
    value: "lower(name) + '-' + env"
    unique: { blueprint: service, field: key }
    hint: A service with that name runs there already. Pick another name
  team:
    type: entity
    title: Owning team
    blueprint: team
    required: true
    show: [lead, channel]
  ticket:
    type: string
    title: Change ticket
    required: true
    pattern: "[A-Z]+-\\d+"
    when: { field: env, op: eq, value: prod }
sections:
  - title: What it is
    inputs: [name, env, slug]
  - title: Who owns it
    description: The team that is paged when it breaks.
    inputs: [team, ticket]
backend:
  type: webhook
  url: https://hooks.example.org/new-service
  body:
    service: "{{ inputs.slug }}"
    team: "{{ inputs.team.key }}"
    ticket: "{{ inputs.ticket }}"
```

The person fills in a name and an environment and sees the slug form under
them. Step 2 asks for the team, each option with its lead and its channel
under it, and for a ticket only when the environment is `prod`. The hub
works the slug out again, refuses it when a service already has that key,
and stores no ticket for a run in `dev`.

## The scope

Any string in an action's inputs or backend may hold `{{ path }}`. A string
that is exactly one `{{ path }}` becomes the value at the path, whatever its
type, so `values: "{{ inputs.workload.fields.images }}"` is the list of
images. Any other string has each `{{ path }}` written into it; nothing
becomes an empty string, an object becomes JSON. On a list, a number picks
one item (`images.0`) and a name reads it on every item, leaving out those
without it (`inputs.workloads.key`).

| Path | What it holds |
| --- | --- |
| `entity` | the entity the action runs on: `id`, `blueprint`, `key`, `title`, `icon`, `state`, `status`, `fields.<name>`, `relations.<name>` |
| `entity.relations.<name>` | the target's id for a relation declared `many: false`, a list of ids otherwise |
| `inputs.<name>` | the value of an input above this one; an entity input is the entity in the shape above, so `inputs.workload.fields.images` works |
| `run.id`, `run.url`, `run.at` | the run, where it can be watched in the hub, and when it was asked for |
| `run.current.<input>` | for an input that changes a list the entity holds (Changing a list the entity holds, above), that list as the hub rendered it when the run was asked for, kept as it was. Set only once the run is asked for, so a form's template reads nothing there |
| `by.name` | who asked |
| `by.address` | where the person who asked called from, as the hub read it (Where the caller is, below). Set only on a run a person asked for themselves in the browser |
| `action.id`, `action.title` | the action |

The form renders an input's `where` and `values` over the scope as it is
filled, so an input below one that changed offers new options. The hub
renders them again when the run is asked for, and refuses a value the form
could not have offered. The same code renders both: `src/shared/template.ts`.

### Where the caller is

`by.address` is the public address the person who asked called from. The hub
reads it from the request through the one proxy header it trusts
(`CLIENT_ADDRESS_HEADER`, `x-real-ip` unless the estate says otherwise; see
the settings in the README), and never from anything in the form. It is set
only when a person signed in asks for the run themselves, from the browser.
A schedule's run, a batch, a product asking for a person (`for` or
`requestedFor`), a tool call, a personal token, an access token, and an admin
viewing as someone hold none, so `{{ by.address }}` reads nothing there.

An input may start from it, so the form is filled in with the address and the
person still sees it and may change it:

```yaml
- id: allow_my_network
  title: Allow my network
  description: Records the address you call from, for the allow list.
  blueprint: person
  self: true                       # on your own person alone (An action on yourself, below)
  access: { everyone: true }
  inputs:
    address: { type: string, required: true, default: "{{ by.address }}" }
  backend:
    type: webhook
    url: https://ops.example.org/hooks/allow
    body: { address: "{{ inputs.address }}", seen: "{{ by.address }}", person: "{{ entity.key }}", by: "{{ by.name }}" }
```

When the run is asked for, the hub reads the address from that request
again and fills the default in itself. A value sent in its place is kept as
the input, and recorded as differing: the run's log says what the hub filled
in and what was sent, the activity row names the input under `differs`, and
the run keeps the address the hub read as `byAddress`. The backend gets both,
`inputs.address` as typed and `by.address` as read, and decides which to
trust. The same holds for any default that reads `by`. A run that waits for
approval keeps the address it was asked from, and is sent with it once
approved.

The form fills the address in from `GET /v1/whoami` (`address`), which the
page reads once when it opens. A person who moves to another network keeps
the old one in the form until the page is loaded again; the hub still reads
the new one on submit and records the difference.

**The proxy in front of the hub decides it.** The hub never sees the
caller's own connection. The ingress must write the caller's real address
into the trusted header, over whatever the caller sent, and every proxy
between it and the hub must pass that header on untouched. A header the hub
does not trust is never read. With `x-forwarded-for` trusted, set
`CLIENT_ADDRESS_HOPS` to the number of proxies in front of the hub that add
to it: the hub reads the entry that many from its end, never one further in,
which the caller could have written. An estate whose ingress does neither
sets `CLIENT_ADDRESS_HEADER=none`, and no run has an address.

## Backends

**`webhook`** posts a JSON body to a URL you run.

```yaml
backend:
  type: webhook
  url: https://ops.example.org/hooks/restart
  method: POST                     # or PUT
  secretRef: ops_hook              # a hub secret sent as a bearer token (optional)
  query: { why: "{{ inputs.why }}" }   # rendered, encoded, and added to the URL; a value that renders to nothing is left out (optional)
  headers: { x-source: orrery }    # rendered (optional)
  body: { workload: "{{ entity.key }}", why: "{{ inputs.why }}" }   # rendered (optional)
  timeout: 15m                     # how long the hub waits for the answer (default 15m)
```

A value in `url` stays in the place the template gives it: it is encoded, a
run whose value is missing or is a step up the path fails, and one in the host
must be part of a host name. A secret is sent only to the places named for it
under **Sources**, **Check secrets**, by whoever holds `secrets.manage`; a save
or a run that would send it elsewhere is refused. The hub never calls itself or
the platform's own metadata address, and an action may not set a header that a
login proxy or the hub uses to say who is calling, such as `X-Forwarded-*`.

Someone who may run an action but not define one reads what kind of backend it
has, never its URL or its command: an address may be a key of its own. Where a
stored secret or the person's own sign-in proves the call, the address opens
nothing by itself, so they read the backend whole and a caller can check the
hub's copy of an action against its own. A webhook with `headers`, a `query`,
or a `?` in its URL is never read whole, since each may hold a key.

Without `body`, the payload is `{ run, action, entity, inputs, by }` in the
shapes above; `run` holds `current` for a run that changes a list. A 2xx answer puts the run in `running`; anything else fails it
with the answer's first 200 characters in the log. `method` may also be
`GET`, `PUT`, or `DELETE`.

`finish: answer` ends the run on the answer instead: a 2xx succeeds it, with
the answer's first 200 characters in the log. Use it for an API that does the
work before it answers and reports nothing after. Such a webhook reports
nothing, so it cannot write back what it changed: an action with `refreshes`
leaves `finish` out and reports (Writing back what a run changed, below).

#### How long the hub waits

The hub waits for a webhook's answer for its `timeout`: 15 minutes when the
action names none (30 seconds, and 10 minutes at most, for a revealed answer,
below), and never longer than a run may go unheard from
(`ACTION_TIMEOUT_MINUTES`), or than the action's `ceiling`. Whatever handed the run on (the request that
asked for it, an approval, a batch, a retry) waits two seconds at most. A
slower answer puts the run in `running`, with `waiting for webhook to answer,
for up to 15 minutes` in its log, and the hub waits for it behind the
request. So nobody's page hangs on a slow webhook, and a batch of many hands
its calls out one after another instead of all at once.
A backend that does its calls one at a time still gets them all at once:
give such an action a `concurrency` (A few at a time), so the calls wait
their turn in the hub, not behind the backend's door.

A run whose webhook gives no answer in time, whose connection closes after
the request went out, or that a gateway in front of it answers with 504,
ends `unknown`: the webhook was reached and may have done the work, so the
run is no failure. It is never tried again, it does not count toward the
action's failures in a row, and its notice says to check before running it
again. Its backend may still report how it ended (`succeeded` or `failed`),
and that settles it. A webhook that cannot be reached at all (a refused
connection, a name that does not resolve) still fails the run.

For work longer than a few minutes, leave `finish` out: the webhook answers
2xx at once, the run is `running`, and the webhook reports how it ended
through `/v1/action-runs/{id}/report` (Steps and outputs). Nothing then holds
a connection open, and a hub restart loses nothing.

A long wait holds only if nothing between the hub and the webhook cuts the
connection first. The hub sets no limit of its own on the answer and probes
the connection every 30 seconds while it waits, so an idle NAT or load
balancer keeps it. A proxy or gateway in front of the webhook (an ingress's
read timeout, a cloud gateway's request timeout) must allow as long as the
`timeout`, or it answers 504 first, and the run ends `unknown`.

`finish: reveal` is for an answer that is a secret, such as a recovery key.
The run ends the same way, but the answer is written nowhere: not in the run,
its log, the activity log, an event, or a notice. It is on the answer to the
request that started the run, as `told`, up to 512,000 characters, and the web
app shows it on the run's page until the person leaves or reloads. The log
says only that it was given, and to whom. So the call is made as the person
(`onBehalf`, below), the action has no batch and joins no change set, and a
run is carried out only inside a request of its asker's own. A `GET` carries
no body.

The answer goes to whoever asked for the run, and to nobody else. A run that
waits for approval is asked by one person and may be approved by another: the
yes starts nothing then, and the run waits for its asker, who presses **Start
it** on its page and is shown the answer there (A run that waits for its
asker, below). When they approve their own run on its page, that one press
does both.

#### An answer no agent is given

An agent that runs such an action is given the answer, which suits rows of
data and not a password. `secret` marks an answer for people alone:

```yaml
backend:
  type: webhook
  url: https://people.example.org/accounts
  onBehalf: people
  finish: reveal
  secret: [password]
  body: { name: "{{ inputs.name }}" }
```

- `secret: true` marks the whole answer. A list marks fields of a JSON
  answer, by name; an answer that lacks one of them, or is no JSON object, is
  hidden whole.
- A person who runs the action by hand in the web app is answered at once.
- Asked for any other way (an agent's `run_action`, `orrery run`, a token, a
  product, a schedule), the run waits for the approval of the person it was
  asked for, and nobody else may give it. The agent fills in the form and
  hands over the link; the person presses **Approve** on the run's page and
  reads the answer there. This holds whatever `AGENT_PERSON_DECIDES` says,
  since the run waits for that person's own yes.
- An action that waits for approval anyway (`approval`, or a rule's) keeps
  doing so, and its asker is given the answer, whoever approves it.
- No agent is ever given it: not on the call that asked, and not later. The
  agent learns only how the run ended.
- The page shows each field on its own row. A secret one shows as dots, always
  as many, with **Show**, **Hide**, and **Copy**, which copies it without
  showing it.
- `list_actions` marks such an action `secret: true`.

#### A revealed answer that takes minutes

The request that started the run holds it until the answer comes, so a
revealed answer is waited for 30 seconds unless the action names a `timeout`,
and 10 minutes at most (a save that names more is refused):

```yaml
backend:
  type: webhook
  url: https://books.example.org/ask
  onBehalf: books
  finish: reveal
  timeout: 10m
  body: { question: "{{ inputs.question }}" }
```

A connection that says nothing for minutes is cut by many proxies, gateways,
and load balancers, and by the caller itself. So a long wait is told as an
event stream on every hop, and the hub keeps nothing of it.

**The backend to the hub.** The hub asks with `Accept: text/event-stream,
*/*;q=0.9`, unless the action's own `headers` name an `accept`. A backend that
cannot stream answers as it always did. One that can answers 200 with
`content-type: text/event-stream` and sends:

- a comment (`: keepalive`) every 15 seconds or so while it works;
- `event: progress` frames, as many as it likes, each with
  `{"message": "...", "tone": "ok"}` as its data: one line that says what it
  is doing. `tone` is `ok`, `warn`, or `fail`, and may be left out;
- one `event: answer` frame, last, with `{"status": 200, "body": ...}`: the
  status and the body its plain answer would have had. A status that is not
  2xx fails the run, as it does on a plain answer.

A stream that ends before its `answer` frame ends the run `unknown`.

**The hub to the one who asked.** An answer that comes within two seconds, and
every refusal, is plain JSON with its own status. A slower one is told as it
goes:

| Who asked | What they get |
| --- | --- |
| A person in the web app, as they run or approve | The run's page at once, with the step the backend is on. The answer comes to that tab alone, so the tab must stay open: the browser asks before it closes |
| An agent's `run_action` | The call's answer as an event stream: `notifications/progress` every 15 seconds and at each step when the client sent a `progressToken`, else comments, then the result |
| `orrery run` | Each step, then the answer, on the terminal |
| `POST /v1/actions/{id}/run` with `Accept: text/event-stream` | `event: run` with the run as it started, `event: progress` for each step, comments, then `event: answer` with `{"status": 201, "body": <the run, with told>}` |
| The same call without it | Plain JSON, once the run ends, with nothing on the connection until then |

An agent's client that gives up on a call after a set time must send a
`progressToken` and start its clock again at each progress notification, or
allow a tool call at least as long as the action's `timeout`. A limit on the
whole call that progress does not move must be longer than the `timeout`.

A step may name what the answer holds, so it goes to the one who asked and
into no log. When their request closes before the answer, nobody is left to
give it to: the hub closes its own request to the backend, and the run ends
`unknown`. A hub that stops cuts the requests it still holds after
`STOP_SECONDS`, and the answer with them, so raise it, and the pod's
termination grace period with it, where such a wait should outlive a release.

When the wait runs out, the hub closes its request and the run ends
`unknown`, with `webhook did not answer within 10 minutes, so the hub stopped
waiting and closed its request` in its log. A backend that stops when its
caller goes did not finish; one that carries on may have done its work. The
answer was revealed to nobody and is gone: run it again to read it.

### Calling an API as the person who asked

A webhook normally carries a hub secret, so the API sees the hub. When the API
has its own rules about who may do what, and its own audit log, it should see
the person instead:

```yaml
backend:
  type: webhook
  url: https://ops.example.org/users/{{ entity.fields.username }}/unlock
  onBehalf: ops                    # a delegate the hub is set up with
  finish: answer
  body: {}
```

The hub trades the person's own access token for one the issuer makes for
that API in their name (OAuth's on-behalf-of grant) and sends it as the bearer
token. The API then decides as it would if they had called it themselves, and
its log names them. The hub holds no right of its own there: a person the API
refuses is refused, and the run's log says what the API answered.

What the hub may call this way is the deployment's to say, never an action's.
`AUTH_DELEGATES` names each delegate, the scope asked for, and the URLs its
token may be sent to; an action that names a delegate with a URL it does not
list fails without calling anything. So nobody who can write an action can
send a person's token somewhere else.

A delegate whose `scope` is one of the hub's own audience (`AUTH_AUDIENCE`,
as `<audience>/<scope>` or `api://<audience>/<scope>`) takes the sign-in the
person already has here, as where one app at the issuer serves every tool of
an estate. Their token is then handed on as it is: nothing is traded, and the
pod needs no workload identity. It is called only inside the person's own
signed-in request, so a run that waits and an agent hold none: such a run
waits for its asker to start it.

The run is always called as the person who asked for it. Their token is at
hand only in their own request, so it is called from that request, signed in
on the page or through an app that holds their access token for the hub; from
what that request left the run, when it waits; or from the approval that
connected the agent that asks for it (below). Where there is none of these, the
run waits for them to start it. A machine that asks as itself is nobody to
be called as, and is refused: it names the person in `for`. Such an action
cannot be tried again or be a tool, and the save refuses a definition that
says so. Many at once works: each run is
called as the person who ticked them.

#### Run by an agent, as the person who connected it

An agent runs such an action for its person, at once and with no approval,
in either of two ways. Each carries the person's own sign-in; a token the hub
made never stands in for it.

- **The hub's own sign-in** (the agent plugin's way, with no key). When the
  person connects the agent in the browser, the approval is their own
  signed-in request. The hub trades the access token the login proxy passes
  with it for the issuer's grant that lasts, for every delegate the hub is
  set up with, and keeps each, sealed with `SECRET_KEY`, with that one agent.
  The approval page names the delegates: `An action it runs that calls ops
  calls it as you, from this approval`. A run the agent asks redeems the
  grant for a fresh token while the agent's request is under way, and keeps
  the one the issuer turns it over to, so it lasts as long as the agent is
  used. The token the hub made the agent only says which agent asks.
  Disconnecting the agent (Your agents) ends what it keeps with it. An agent
  connected before the hub kept this, or while the login proxy passed no
  access token, holds none: its run waits for the person to start it, its log
  says `the agent that asked holds no sign-in of theirs for "ops": connect
  the agent again`, and connecting it again in the browser mends it.
- **The issuer's own sign-in.** An MCP client that signs the person in at the
  identity provider itself, for the hub's scope (`AUTH_API_SCOPE`), calls
  `/mcp` with that access token. It is the person's own token, and the hub
  trades it on their behalf as it does a page's.

A schedule, a personal key, and a token the hub made hold no sign-in, so a run
asked with one waits for its person to start it. The issuer must give the hub
`offline_access` for the first way, as it must for a run that waits.

#### Approved by someone else, run as its asker

Put `approval: true` beside `onBehalf` (or a rule with `approval: true`), and
the run waits for a yes. The yes is only a yes: the run is still its asker's,
and is called as them.

```yaml
approval: true
backend:
  type: webhook
  url: https://ops.example.org/users/{{ entity.fields.username }}/unlock
  onBehalf: ops
  finish: answer
  body: {}
```

- The run's log says so as it is asked: `requested by dev@example.org;
  waiting for approval; it runs as dev@example.org`. `run_action` answers the
  run with `approve`, the link to the run's page, for the agent to hand to
  the person.
- Whoever approves it needs no right to run it and no account in the system
  it calls, and their approval needs no sign-in of its own: it may come from
  a list, a portal, or a notice.
- As it is asked, the hub asks the issuer for a grant that lasts (the
  `offline_access` scope beside the delegate's), and keeps it on the run,
  sealed with `SECRET_KEY`. An agent its person connected leaves the grant it
  holds. When the run starts, at the approval, at its start, or at its turn
  behind others of its action, the hub asks the issuer for a fresh token with
  it. The run lets go of it as it is handed on, or when it ends: it is used
  once. It lasts as long as the issuer lets that grant last.
- An asker who may no longer run the action there is not called as: the
  approval is refused with `409`, and a run put off is called off at its
  start.
- The API is called with the asker's token, so it decides and logs as it
  would for them. The run keeps who asked (`by`) and who approved
  (`decidedBy`), the activity row names `runsAs`, and the log says
  `approved by lead@example.org; it runs as dev@example.org`.
- A batch is approved once, with **Approve the waiting** on its page
  (`POST /v1/action-batches/{id}/approve`): every run of it that waits is
  approved as it would be alone, and runs as whoever asked. One the approver
  may not decide stays waiting, counted with why. A batch's line in the
  runs list says how many of its runs wait and opens that page, and so does
  the page of each run in it.
- The hub never tries such a run again (`retry` is refused), and a run asked
  again (a batch's failed ones, a change set's with **Retry**, a new run)
  waits for a new approval, and runs as whoever asks again.

#### A run that waits for its asker

Some runs can be carried out only inside a request of their asker's own: one
called as them that holds nothing of their sign-in, or that the issuer no
longer takes what it holds for, and one whose answer is shown once. When such
a run may start, it waits for them. It stays `queued`, `readyAt` says since
when, it holds no turn of its action, and its asker alone is told
(`action.ready`). They press **Start it** on its page (`POST
/v1/action-runs/{id}/start`), signed in, and it is carried out as them there
and then. Nobody else starts it, an admin and its approver included. When the
page's own sign-in passes a token for the hub that no longer verifies (a
login proxy that refreshed the session may pass one for another API), the hub
answers `401` with `signIn`, where the login proxy starts a fresh sign-in
(`AUTH_SIGN_IN_PATH`); the page sends the person through it and back. A run
nobody starts within a week is cancelled, and its log says so.

Setting it up at the issuer, once:

- The hub's app is given the delegated permission on the API, consented by an
  admin or pre-authorized by the API, and `offline_access`, so a run that waits
  can still run as its asker.
- The hub's pod runs with a workload identity that is that same app.
- The login proxy asks for the hub's own scope beside `openid` and passes the
  access token on (`--pass-access-token` on oauth2-proxy), so the hub has a
  token it may trade. An ID token cannot be traded.

**`github_workflow`** dispatches a workflow with `workflow_dispatch`.

```yaml
backend:
  type: github_workflow
  owner: example
  repo: platform
  workflow: upgrade-image.yml      # the file name under .github/workflows
  ref: main                        # the branch the workflow runs on (default main)
  secretRef: github_token          # a hub secret: a token with Actions read and write, and Checks read, on the repository
  inputs: { run: "{{ run.id }}", path: "{{ entity.fields.path }}", image: "{{ inputs.image }}", tag: "{{ inputs.tag }}" }
```

Every input is rendered and sent as text. GitHub takes at most ten inputs.
The hub asks GitHub for the run the dispatch starts, so the run's link is
that workflow run. The hub then looks at it every `ACTION_WATCH_SECONDS`
(default 30). The workflow still reports into its run. When the workflow run
ends without reporting, as when GitHub never starts its job, the hub finishes
the run with GitHub's conclusion and the reasons the failed jobs give, such
as a spent Actions allowance. When GitHub names no run, the link is the
workflow's page and the run waits for a report.

**`runner`** queues a job for a runner source, which claims it at once.

```yaml
backend:
  type: runner
  runner: lan-runner               # a source of class runner
  command: [kubectl, rollout, restart, "deployment/{{ entity.fields.name }}"]   # argv, rendered
  env: { NAMESPACE: "{{ entity.fields.namespace }}" }                            # rendered, on top of the runner's own
  timeout: 10m                     # default 10m
```

A command that hands a script to a shell or an interpreter may not have a
template inside the script: pass the value as an argument after it, or in
`env`. The command is argv: each argument goes to the program as it is, never
through a shell, so a value with a space, a quote, or a `$` needs no quoting.
A list renders two ways:

- **Inside other text, a list is JSON in one argument.** `"--want={{
  inputs.origins }}"` is `--want=["https://a.example.org","https://b.example.org"]`,
  and an empty list is `--want=[]`, so the argument is always there. Use this
  for a list and for the list `run.current` kept: the command reads each
  argument as JSON and compares them.
- **As the whole argument, a list is one argument per item**, and none for an
  empty list, so `[restart, "{{ inputs.workloads.key }}"]` runs `restart` with
  each key. Use it only for a list that comes last, since an empty one leaves
  no argument to mark where it was.
The runner runs the command, streams its output into the log, and finishes
the run with the exit code. The run's result is what the command writes to
stdout: a tool's answer, a data set's table, and a report's prose are read
from stdout alone. What it writes to stderr is a note for whoever reads the
run: the log keeps each such line, marked `stderr`, and nothing that reads
the run's result ever sees it. A marker line (`::step::`, `::output::`,
`::refresh::`, `::final::`) works from either stream. A runner older than
this, or one talking to an older hub, says both streams as one log, read as
stdout. A command that writes JSON lines names the run's
summary with a `summary` on a line, the last one wins; without one the
summary is the exit code. The run page shows a JSON line as its `msg` and
what else it carries, an error or a warning marked so, and the raw line on
hover.

A runner keeps one call to the hub open, and the hub answers it the moment a
job is queued, so a job starts in well under a second. `GET
/v1/ingest/runner/jobs?wait=<seconds>&max=<n>` is that call: `wait` holds it
for up to 30 seconds while nothing is queued, and `max` is how many jobs the
runner has room for. The stock runner runs up to `JOBS` commands at once
(default 4; 0 takes no jobs) and asks only for its free slots. A runner that
stops kills the commands it was running and reports each `failed`, so no run
is left open. While a command prints nothing, the runner says every half
minute that it still holds it, so a quiet job is never taken for a dead
one, however long its `timeout`. The hub gives up on a job two minutes
after its own `timeout` has passed with no result, or once its runner has
not been heard from for `ACTION_TIMEOUT_MINUTES` (A run lives by being
heard from, below).

The stock runner image is distroless and holds
only the runner; for jobs, build an image with the tools the jobs need and
copy `/runner` in from `orrery-runner`. `orrery-access-runner` is one: the
runner and `entra-grant` (Granting access in Entra, below). `orrery-azure-runner`
is another: the runner, `azure-restart` (Restarting Azure resources, below),
and `azure-job-start` (Starting Azure Container Apps jobs, below).
`orrery-telemetry-runner` is a third: the runner, `telemetry-query`
(Reading logs and metrics, below), and `annals-read` (Reading Annals'
tables, below).

**`job`** starts one container for the run, on a platform the estate runs.

```yaml
backend:
  type: job
  starter: job-starter             # a source of class runner: the starter that starts the job
  template: infra-apply            # one of the starter's own job templates, by name, or one the entity names
  image: "registry.example.org/infra/runner:{{ entity.fields.runner_version }}"   # rendered
  command: [infra, apply]          # argv, rendered (optional)
  args: ["--workspace", "{{ entity.key }}"]                                       # rendered (optional)
  env: { WORKSPACE: "{{ entity.key }}" }                                          # rendered (optional)
```

The starter claims the run the moment it is approved, starts a Kubernetes
Job or an Azure Container Apps job execution for it, and reports how its
container ended. Whoever asked need not stay. Use it for work that runs
long or waits for a person. One container for each run, below, has the
whole of it: what the job is handed, how it reports, the starter, and the
least role each platform needs.

**`record`** writes one entity of the catalog and succeeds the run.

```yaml
backend:
  type: record
  source: access-requests          # a source that pushes, registered for the blueprint
  blueprint: it_approval
  key: "orrery/{{ run.id }}"       # rendered
  mode: upsert                     # or enrich: only an entity that exists
  title: "{{ entity.title }} for {{ by.name }}"
  fields: { decision: pending, reason: "{{ inputs.reason }}", requested_at: "{{ run.at }}" }   # rendered
  relations: { app: "{{ entity.key }}" }                                                    # rendered
```

The entity is written as `source`, the same way that source's pusher would
write it, so it shows in that source's write record and the source owns what
it creates. A refused write fails the run with the hub's reason. A record
never writes a field or relation who a person is, or what a job runs as, is
decided from (Who may run an action, below), on any entity: the hub refuses to save such an action, and
checks again when a run starts.

**`caller`** hands nothing off: whoever asked for the run carries it out
and reports into it. It is for a tool that truly must run where it was
asked, and wants the hub's approval and a record of its own work: one that
needs the files, the sign-in, or the network of the machine it is on.

```yaml
backend: { type: caller }
backend: { type: caller, timeout: 8h }   # how long a run may go unheard from; default ACTION_TIMEOUT_MINUTES
```

Approved, or asked for without approval, the run waits `queued` for the one
who asked to start it, with the log line `waiting for <them> to start it`.
Their first `running` report starts it (Reporting back, below). A run nobody
starts within `ACTION_TIMEOUT_MINUTES` of its approval is cancelled, so a
tool that died while it waited leaves nothing open. Once started, it is
given up when the hub has not heard from it for its `timeout`; a tool that
keeps reporting keeps its run.

**Choose `job` instead when the work can run somewhere else.** With
`caller`, the thing that asked holds the work: it must still be awake when
the approval comes, and stay awake until the work ends. A run approved
after the asker went away is cancelled, and one whose asker died mid-work
ends `unknown`. An approval that takes hours, or work that takes hours,
outlives a shell, a laptop's lid, and an agent's session. A `job` holds
none of it in the asker: the run starts by itself when it is approved (One
container for each run, below).

The tool should ask as the person running it, so the run names who asked
and the approver knows whom they approve. A tool that holds a person's
sign-in asks the machine port with that person's access token
(`AUTH_API_SCOPE` in the README). `GET /v1/sign-in` on the machine port
answers, with no token, the `issuer` to ask and the `scope` to ask it for:

```bash
az account get-access-token --tenant <tenant> --scope "$(curl -s $ORRERY_URL/v1/sign-in | jq -r .scope)"
```

### Reports

An action with the `report` backend makes, changes, previews, or publishes
one of the hub's reports (docs/modelling.md, Reports). It acts as the
person who ran it, judged as theirs: the report's owner, someone who owns
the report's home while it is open, or an admin. Anyone else gets a failed run that says
why. Each verb reads its inputs by fixed names, and the action is refused
when it lacks one or names it with another kind:

| Verb | Runs on | Inputs |
| --- | --- | --- |
| `create` | nothing | `title` (string or text), `home` (entity, or a string holding `blueprint:key`), `layout` (markdown), `recipients` (email, many; optional), `note` (optional), `closed` (boolean; optional): made closed to its home |
| `edit` | `orrery_report` | `layout` (markdown), or `version` (number) to put that version back; `version` wins when both are sent; `note` (optional) |
| `recipients` | `orrery_report` | `recipients` (email, many) |
| `readers` | `orrery_report` | `readers` (email, many): the whole list of named readers; empty names none |
| `close` | `orrery_report` | `closed` (boolean): on closes the report to its home, off opens it again; it must be given |
| `hand` | `orrery_report` | `owner` (email): the new owner's sign-in address |
| `preview` | `orrery_report` | `fresh` (boolean; optional): read every tool again; `period` (string; optional), as for publish |
| `publish` | `orrery_report` | `period` (string; optional): the period the edition covers, such as `2026-03-05`, `2026-W10`, `2026-03`, or `2026-Q1`. Left out, a layout that covers a kind of period publishes the one that last closed, and one that covers days reads today |
| `remove` | `orrery_report` | none |

A layout that does not read is refused before the run is written, naming
`layout` and every problem with its line.

The hub brings a whole set itself, under ids no estate may take:
`orrery_report_new`, `orrery_report_edit`, `orrery_report_restore`,
`orrery_report_preview`, `orrery_report_publish`, `orrery_report_recipients`,
`orrery_report_readers`, `orrery_report_close`, `orrery_report_hand`, `orrery_report_move`, and `orrery_report_remove`. Each is open to everyone,
since the backend judges who may change the report, and none is a tile on
the self-service page: the Reports page and a report's own page offer them.
Nobody else changes or removes one, and no other action takes an id
starting `orrery_`. An estate defines its own beside them only to add what
they lack, such as an approval. The same set, as an estate would write it:

```yaml
- id: new_report
  title: New report
  access: { everyone: true }
  inputs:
    title: { type: string, required: true }
    home: { type: entity, blueprint: team, required: true }
    layout: { type: markdown, required: true }
    recipients: { type: email, many: true }
  backend: { type: report, verb: create }
- id: edit_report
  title: Edit report
  blueprint: orrery_report
  listed: false
  access: { everyone: true }
  inputs:
    layout: { type: markdown, required: true, default: "{{ entity.fields.layout }}" }
    note: { type: string, title: What changed }
  backend: { type: report, verb: edit }
- id: restore_report
  title: Put a version back
  blueprint: orrery_report
  listed: false
  access: { everyone: true }
  inputs: { version: { type: number, required: true } }
  backend: { type: report, verb: edit }
- id: preview_report
  title: Preview
  blueprint: orrery_report
  listed: false
  access: { everyone: true, tiers: [read] }   # the owner's writer and tools need the read tier on the report
  inputs: { period: { type: string, pattern: '^\d{4}-(\d{2}-\d{2}|\d{2}|Q[1-4]|W\d{2})$' } }
  backend: { type: report, verb: preview }
- id: publish_report
  title: Publish
  blueprint: orrery_report
  listed: false
  schedule: { min: 1d }                        # only publish may be scheduled
  access: { everyone: true, tiers: [read] }
  inputs: { period: { type: string, pattern: '^\d{4}-(\d{2}-\d{2}|\d{2}|Q[1-4]|W\d{2})$' } }   # left empty, the period that last closed
  backend: { type: report, verb: publish }
- id: report_recipients
  title: Change recipients
  blueprint: orrery_report
  listed: false
  access: { everyone: true }
  inputs: { recipients: { type: email, many: true, required: true } }
  backend: { type: report, verb: recipients }
- id: report_readers
  title: Change readers
  blueprint: orrery_report
  listed: false
  access: { everyone: true }
  inputs: { readers: { type: email, many: true, current: "{{ entity.fields.readers }}" } }
  backend: { type: report, verb: readers }
- id: close_report
  title: Close or open
  blueprint: orrery_report
  listed: false
  access: { everyone: true }
  inputs: { closed: { type: boolean, required: true } }
  backend: { type: report, verb: close }
- id: move_report
  title: Move home
  blueprint: orrery_report
  listed: false
  access: { everyone: true }
  inputs: { home: { type: entity, blueprint: team, required: true } }
  backend: { type: report, verb: move }
```

Approvals, rules, and quorums work as on any action: put `approval: true`
on `edit_report` to have every layout change approved. A change is made
before the request answers. A publish or a preview runs on behind it, in
the steps **Gather**, **Write** (when it has narrative blocks), **Draw**,
then for a publish **Publish**, **Deliver**, and **Verify**, which reads
the edition back. Each ends with the headline numbers as outputs. A
preview's link opens the drawing on the report's page; it is kept with the
run and sent to nobody.

A `hand` moves the report's owner and the owner of every schedule that runs
on the report, in one run. It is refused, naming `owner`, unless the new
owner has signed in, may see the report, and can read every saved query and
call every tool its layout names: the report's data is read as them from
then on.

A `readers` run sets the report's named readers to the list it is given, at
most 50 addresses: people who read its published editions though they may
not see its home (docs/modelling.md, Reports). Its activity row says who was
added and who taken off, and who changed it. Taking someone off ends what
they read at once.

A publish tells the notification desk once, as `report.published`, naming
the recipients who may see the report then, or are among its readers: at
most 20, what one event addresses. A wider audience subscribes to the report on the desk.

## Reporting back

A backend tells the hub how it is going:

```
POST /v1/action-runs/{id}/report
{ "state": "running" | "succeeded" | "failed", "label": "committing", "link": "https://...", "summary": "orrery is at 0.9.13", "log": ["checked out", "tag set"], "step": "Tag", "outputs": { "version": "0.9.13" } }
```

Every field is optional. Log lines are appended with the time they arrive.
`lines` carries them in place of `log`, each with the stream it came from,
`[{ "text": "...", "stream": "stdout" | "stderr" }]` (no stream is stdout);
a report carries one or the other, never both, and is refused with 400 for
both. A `stderr` line is kept in the log marked so, and is never part of
what a tool answers. A runner reads `streams: true` on each job it claims
as the hub's word that it reads `lines`.
`running` starts a run that is `queued`; on a serial action it is refused
with 409 while another run of its line is running (One at a time, below), and
on an action with a `concurrency` while it has no room (A few at a time,
below); the run stays `queued` until it may start. A
new `state` is logged too, with its summary (`succeeded: orrery is at 0.9.13`),
and a new summary on its own is logged as a line, so the log tells the whole
run. A terminal `state` closes the run and writes an `action.finished` activity
row.
The caller is an access token whose role holds `actions.report`. From a shell,
the CLI does it:

```bash
ORRERY_URL=https://orrery-ingest.example.org ORRERY_TOKEN=orr_acc_... \
  orrery report "$RUN" --label committing --log "tag set"
orrery report "$RUN" --state succeeded --link "$RUN_URL" --summary "orrery is at 0.9.13"
```

A runner reports on the job it claimed with its own source token, at
`POST /v1/ingest/runner/jobs/{id}/report`, the same body.

### Steps and outputs

A backend may say which step it is in and what the run ended with. Both are
optional: a run with neither is a log and a summary, as before.

A **step** is a name, 80 characters at most, and the moment it started. It
starts in one of three ways, and each line that follows is kept under it
until the next step starts:

- `step` on a report starts the step before that report's lines;
- a log line that is exactly `::step:: <name>` starts it, and the line
  itself is not kept;
- a JSON log line that carries a `step` starts it, and the line is kept.

A step may name the **icon** it is drawn with: `::step icon=<icon>:: <name>`,
or an `icon` beside the `step` on a JSON line. An icon is any name of the icon
set or a custom icon (`terraform`, `azure`, `shield_check`). A marker whose
icon is no such name is kept as an ordinary line; on a JSON line, the step
starts without it.

Naming the step a run is already in starts nothing. A step has no end of its
own: it ends when the next one starts or the run finishes, and the step
under way when a run fails is the one that failed. The run page draws the
steps on its track, each with its icon and how long it took, and folds the log
under them; pressing a step on the track opens its lines in the log.

An **output** is a named value the run ended with: a version, an address, a
count. It is set in one of two ways:

- `outputs` on a report, an object of names to a text, a number, or a
  boolean, and `null` to take one away;
- a log line that is exactly `::output:: <name>=<value>`, which is not kept
  as a line.

A log line `::refresh:: <field>=<value>` hands back a value of the entity
the run is on, to write once the run succeeds; it is not kept as a line
(Writing back what a run changed, below).

A log line that is exactly `::final::` says the try's failure is the answer:
an action with a `retry` (Trying again) does not try it again. The line is not
kept.

A name is 1 to 64 of `A-Z a-z 0-9 _ . -`, a text is 2,000 characters at
most, and a run holds 50. The last value set for a name wins. A marker line
that breaks a rule is kept as an ordinary line, so nothing a backend says is
lost; a report whose `outputs` would take the run past 50 is refused with
400. The run page shows the outputs in a Result panel above the log, each
with a copy button, and a value that is a web address as a link.

An output may be a picture: a PNG, JPEG, or WebP image as a base64 data
address, `data:image/jpeg;base64,...`, of at most 256 KB. The run page shows
it as an image, such as a screenshot of what the job looked at. Where no
picture shows, in a notification or an agent's answer, it reads as what it
is and its size.
`get_action_run` and `GET /v1/action-runs/{id}` carry `steps`, `outputs`, and
`url`, the run's page for a person (`link` is where its backend shows it),
and the finished event the notification desk gets carries the outputs.

The markers are what a `runner` job uses: the runner passes each line of the
command's output on as it is, and the hub reads the markers. So a shell job
names its steps and outputs with `echo`:

```bash
echo "::step icon=kubernetes:: Restart"
kubectl -n "$NAMESPACE" rollout restart "deployment/$NAME"

echo "::step:: Verify"
kubectl -n "$NAMESPACE" rollout status "deployment/$NAME" --timeout=5m
echo "::output:: replicas=$(kubectl -n "$NAMESPACE" get "deployment/$NAME" -o jsonpath='{.status.readyReplicas}')"
```

A backend that reports for itself does the same with the CLI:

```bash
orrery report "$RUN" --step Tag --log "tag set"
orrery report "$RUN" --state succeeded --output version=0.9.13 --output url="$RELEASE_URL"
```

**Name the last step Verify, and only where it is true.** A backend's last
step is named `Verify` and checks that the effect was observed: the new
worker answered, the rollout finished, the tag is on the remote. A backend
that only asks for a change and does not look afterwards has no `Verify`
step. A reader then knows what a green run means.

**Outputs are not secret.** An output is what the backend chose to report,
and it is shown to whoever may see the run, on the page, through the API, to
agents, and on the notification desk. Never put a password, a token, or a
key in one, or in a log line. The hub itself never puts a secret in an
output.

### A run lives by being heard from

A run under way lives by being heard from, not by a clock that started
with it. Every report counts, one that carries nothing included: `POST
/v1/action-runs/{id}/report` with `{}` or no body says only that the run is
alive, changes nothing a reader sees, and is stored at most once a minute.
A run that keeps reporting is never given up for how long it has run.

A run the hub has not heard from for `ACTION_TIMEOUT_MINUTES` (default 60),
counted from its last report, or from its start when nothing reported, is
given up with the log line `not heard from for 60 minutes; given up`.
Nothing said how it ended, and it may have done its work, so it ends
`unknown`, never `failed`; its backend may still report how it ended, and
that settles it. `heardAt` on a run says when the hub last heard from it.

An action may also name a `ceiling`, the longest a run may stay running
however often it reports:

```yaml
ceiling: 12h
```

A run past it ends `unknown` the same way, with `no result after 720
minutes; given up`. Each backend meets the two the way it holds its work:

| Backend | Given up for silence after | Its ceiling |
|---|---|---|
| `webhook`, `github_workflow` | `ACTION_TIMEOUT_MINUTES` | The action's `ceiling`, or none |
| `caller` | Its own `timeout`, or `ACTION_TIMEOUT_MINUTES` | The action's `ceiling`, or none |
| `runner` | `ACTION_TIMEOUT_MINUTES`; its runner says every half minute that it holds a quiet command | Its own `timeout` and two minutes more: the runner ends the command then. It takes no `ceiling` |
| `job` | `ACTION_TIMEOUT_MINUTES`; its starter says on every pass that the job runs | The action's `ceiling`, 7 days when it names none, and five minutes more: the starter stops the job then |

A GitHub workflow the hub watches is heard from each time GitHub says it is
still going, so a long workflow is not given up while GitHub can be asked
about it; one that has already ended is finished sooner, as
`github_workflow` above says. An approved `caller` run nobody starts within
`ACTION_TIMEOUT_MINUTES` is cancelled. `record`, `decide`, `schedule`, and
`report` runs are the hub's own, end as they start, and take no `ceiling`.

### Writing back what a run changed

A run often changes a value in the world that a source also reads into the
catalog, such as the web origins an app allows. The source comes round on
its own schedule, an hour later perhaps, and until then the catalog shows
the old value. The run knows the new one the moment it succeeds, so it can
hand it back.

The action names the fields it may write back, under `refreshes`:

```yaml
actions:
  - id: set_allowed_origins
    title: Set allowed origins
    blueprint: entra_app
    where: { field: allowed_origins, op: exists }
    inputs:
      origins: { type: string, required: true, description: The origins, one per line. }
    refreshes: [allowed_origins, allow_credentials]
    backend:
      type: runner
      runner: lan-runner
      command: [set-origins, "{{ entity.key }}", "{{ inputs.origins }}"]
```

Its command prints one line for each field, once it has set it:

```bash
echo '::refresh:: allowed_origins=["https://app.example.org","https://admin.example.org"]'
echo '::refresh:: allow_credentials=true'
```

The line is exactly `::refresh:: <field>=<value>`. The value is JSON: a
list is a JSON array, a boolean `true` or `false`, a number as it is
written, and a text in double quotes. A value that is not JSON is taken as
the text written, so `::refresh:: owner=platform` is the text `platform`.
A line is 64 KB at most; a longer one, or one that breaks the rule, stays an
ordinary log line. The line works from anything that reports: a command in
any language prints it, and the runner passes every line on as it is; a
backend that reports for itself puts it in `log`, and `orrery report --log`
does the same. No SDK is needed. The last value for a field wins.

The hub holds what the run hands back until the run ends, and then:

- **Only when the run succeeds.** A run that fails writes nothing, and its
  log says so; a run that is cancelled writes nothing either. A run whose outcome is `unknown` keeps what
  it handed back until its backend says how it ended. A run that is tried
  again starts with nothing held.
- **Only on the run's own entity.** The line names no entity: it is always
  the one the run ran on, in a batch each run's own.
- **Only the fields the action names.** A line for any other field is
  dropped as it arrives, with a log line that names it.
- **As the entity's owning source.** The value lands in that source's
  pushed layer, the way its own push writes it, so a field access is decided
  from, which only the owning source may write, takes it. The source's next
  push replaces it as usual. An entity kept by git or by people, or one that
  is gone, writes nothing, and the log says why.
- **A value of the wrong type is refused alone.** It is not written, the log
  says why (`not written back: allowed_origins: expected an array, got
  string`), and the run still succeeds with the rest written.

What was written is recorded: an `action.wrote_back` activity row names the
run, the action, the entity, the source it was written as, and each field
with the value it held before and the one it holds now. The run's page shows
a **Wrote back** panel with the same, beside the Result, and the run's
answer carries it as `wroteBack: [{field, was, now}]`; a reader who may not
see a field is not shown it there. A field that already held the value is
not written and not listed.

The hub refuses to save an action whose `refreshes` names a field that is not
a field of every blueprint it runs on, or one the hub works out (a
calculation, a mirror, an aggregation, a history trend), or one who a person
is, or what a job runs as, is decided from. It also refuses an action on no blueprint, and a backend
that reports nothing back: `record`, `decide`, `schedule`, `report`, and a
webhook with `finish`. A `runner`, a reporting `webhook`, a `caller`, and a
`github_workflow` whose steps call `orrery report` all write back the same
way.

## Who may run an action

Nobody but an admin, until the action says so. Its `access` block names who,
with the same grants that decide who sees a blueprint (see "Who sees what"
in the README): each grant starts from the signed-in person's own entity,
follows `path`, and lets them in when a value it reads is in `values`. A
grant with no path names people by their sign-in address, or a machine access
token by its name. Any grant is enough; `everyone: true` opens the action to
anyone signed in.

```yaml
access:
  everyone: false
  grants:
    - { values: [ada@example.org, release-bot] }        # these people and this token
    - { path: teams, values: [platform] }                 # anyone on the platform team
    - { path: teams.<-program:team, values: [orrery] }    # anyone on the team that owns the orrery program
```

So one project can carry ten actions for different hands: two for everyone
on the program, four for its developers, two for the infrastructure team,
and two for a few named people. The same grant shape covers all of them.

### An action's home

An action may name one entity it belongs to: `home: <blueprint>:<key>`. The
home is an entity of any blueprint, such as the program, the team, or the
product the action serves. The hub gives no blueprint a special meaning
here: the catalog's own entities are the homes, and the person setting's
ownership paths (README, What is yours) say who owns each one.

A home does two things.

- **It is where the action is listed.** On Self-service the action
  sits in its home's section, headed by the home's icon and title, in place
  of its `group`. The home's own page lists its actions as tiles, under
  Actions. An action with no `icon` is drawn with its home's icon.
- **It can say who runs it.** `home: true` under `access` opens the action
  to whoever owns its home, on everything it runs on, as a grant would. A
  list, such as `home: [lead]`, takes only those who own it in one of those
  ways: the `as` names of the ownership paths. So the people of a program
  run the program's actions, and nobody keeps a list of them on each one.

```yaml
- id: rotate_keys
  title: Rotate keys
  home: program:orrery
  access:
    home: [developer]     # the developers of the orrery program
```

The rules that keep this safe:

- Only an admin sets `home`, as only an admin sets `access`. A save by
  anyone else keeps the home it had. The home's blueprint must exist, and be
  one the person saving may see. The entity itself need not exist yet.
- `access.home` needs a `home`. It lets nobody in while the hub does not
  know what a person owns: no ownership paths, or no entity for the person.
- What a home's people are read from is guarded like every other value
  access is decided from (What the rules read is guarded, below).
- A reader who may not see the home's blueprint is told nothing of the home:
  not its id, title, or icon. For them the action sits under its `group`.
  The same holds when the home's entity is gone.
- `GET /v1/actions` gives each action `homeShown`: `{id, entity, title,
  icon, yours}` as the reader sees the home, or null. `yours` is true when
  the reader owns it. `home` stays what the definition says.
  `GET /v1/actions?for=<email>` and `list_actions` give `home: {id, title}`.
- `GET /v1/actions` also gives `reads`: the blueprints what the reader owns
  is read from, when any action has a home or a rule asks who owns what. The
  page reads its actions and pins again when one of them changes, so an
  action shows up, or leaves, as ownership moves. A machine gets none.

The Security page has an Actions tab: every action as a row, with its home,
who may run it, how many people that is, whether a run waits for approval,
its backend, and when it last ran. It says "its home's people" where an
action is open that way. Its filters keep what one person may run, what a
team or an audience opens, one backend, and what is open to everyone, never
waits for approval, or never ran. A row opens to the people it lets in.

The page raises three findings about actions: one open to the people of a
home nobody owns, one whose home is no longer in the catalog, and one nobody
has run in the last 90 days whose definition has not changed in that time.
An action with no form counts by its runs like any other.

Self-service is at `/actions`, second in the side bar after Reports, which is
the hub's home at `/`. First comes what waits on the reader: the runs,
change sets, and schedules that need their approval, each with Approve and
Decline where it stands, the new entries they vet, and their own things that
are failing or firing. Under it are the runs under way, each with where it
lands, what it changes, who asked, the step it is on, and how long it has run
against how long its action usually takes. That bar is time, not work done, and
it turns amber once a run is well past its usual. Then comes what finished,
on a timeline by day and hour: everyone's, the reader's own, or what failed
or ended unknown. A batch, a change set, and a schedule's day are one line
each there. What finished is read a page at a time
(`GET /v1/action-runs?state=<the ended states>&group=origin`).

Beside it sit the actions: one search box, which the `/` key reaches, then
Pinned: the actions the reader starred, a line each in the order they keep
them. The star on a line, and on an action's own page, pins it or lets it
go, and each pinned line has Move earlier and Move later. Pins are a
person's own and the hub keeps them, so they are the same in every browser:
50 at most, changed by nobody else, and written to no activity log. A pin to
an action the person may no longer run or change is kept and not shown, and
shows again when the action opens to them again. A machine's token keeps
none. An admin viewing the hub as someone sees that person's pins and
changes none. On a phone a switch at the top of Self-service turns between what
happens and the actions.

A holder of `actions.manage` also finds the actions nobody starts there. Under
the search, **Show hidden** says how many there are, and turned on it adds them
to the sections and the search, after the ones a person runs. Each says why it
is hidden: started by its tool (`form: false`), run by agents only
(`agents: true`), run from an item's page (`listed: false`), or built into
Orrery, and which source put it, if one did. A line opens the action's page,
where it is changed, and never runs or pins it. While it is off, a search says
how many hidden actions match too and shows them in one click. It starts off on
each visit and is stored nowhere. Nobody else sees any of it, and an admin
viewing the hub as someone sees what that person does.

| Call | What it does |
| --- | --- |
| `GET /v1/mine/pins` | `{pins: [{kind, id}]}`, in order: the pins to actions the caller may run or change today, and to blueprints they see, which the catalog's list puts first |
| `PUT /v1/mine/pins/action/<id>` | Pin an action the caller may run or change, after the others. Pinning one again changes nothing |
| `DELETE /v1/mine/pins/action/<id>` | Let a pin go |
| `PUT /v1/mine/pins` | Body `{order: [{kind: "action", id}]}`: the named pins come first, in that order, and the rest keep theirs after them |

Each answers the pins as they now stand. An action in `GET /v1/actions`
says `pinned` for a person, and `list_actions` says the same to an agent.

Below Pinned, the actions are lines in sections, each folded or open. An action with a home sits
in its home's section, headed by the home's icon and title, which open the
home's page. The homes the reader owns come first, headed "Your" and the
blueprint's title, such as "Your program: Orrery". Then come the other homes
and the groups, then "Everything else": the actions with neither. A line is
the action's icon and its title. The line opens the form in a panel at the side of the
page, and a small control on it opens the action's own page. The description
is the line's hover text, and is read in full at the top of the form. An
action with no `icon` is drawn with the icon of its home, else with the icon
of the blueprint it runs on when it runs on exactly one, and with a rocket
otherwise. A line carries a
mark when the action needs approval, and another when its last three runs or
more all failed. The form says the same of a failing action, and how long
the action usually takes: the median of its last twenty runs that succeeded,
once three have.

On an action's own page its runs are a list, in three tabs: the person's own, those
waiting for their approval, and everyone's. A run is named by what it ran
on, by title. A run's page shows what happened to it as a timeline (how long
it waited for approval, how long it sat queued and which runner took it, how
long it ran, and each step the backend named with its duration), then what it
ended with in a Result panel, then its log as it grows, and a Run again that
opens the form filled in as that run was. The log keeps a terminal's colours,
shows each line's time since the run started, folds under the steps (a step
under way or failed is open, a finished one closed), follows the newest line
when asked, and can be searched, copied, and downloaded as `<run id>.log`. Anyone folds a section
for themselves; whoever holds `catalog.organize` sets the order of the
sections and which start closed, for everyone, with the Organize control on
the page. The shared order names a home by its entity id and a group by its
name, and a reader's own homes are lifted above it for them alone. A home
the reader may not see is left out of the order they read, and kept where
it was when they save.

An action a person may not run is not there for them: not on
Self-service, not on an entity, not in an agent's answers. A holder of
`actions.manage` sees every action they may see the blueprints of, marked
with whether they may run it, so they can edit what they cannot run. Only an
admin sets or changes an action's `access` or its `home`, the way only an admin sets who
sees a blueprint; and the blueprints a grant's path reads through take
changes from admins only, so nobody adds themselves to a team.

| Permission | Lets a person or a token |
| --- | --- |
| `actions.report` | report on runs: for the workflows and runners that do the work |
| `actions.approve` | approve or decline any run that waits for it |
| `actions.manage` | define and remove actions |
| `actions.ask` | ask for an action in a named person's name (Asking in a person's name, below): for a product that takes a signed-in person's request. A machine access token only |
| `tools.lend` | call a tool in a named person's name, with the tiers their request holds (Tools, below): for a product whose agent works that person's request; or for the product's own agent that works for nobody, with the tiers the product's lane holds. A machine access token only |
| `tools.read` | call any tool of the `read` tier: for an assistant that only looks |
| `queries.read` | list and run the saved queries a named person may open, `GET /v1/queries?for=<email>` and `GET /v1/queries/<id>/run?for=<email>`, run a query sent in their name, `POST /v1/query?for=<email>` and `POST /v1/query/export?for=<email>`, list the datasets they may read, `GET /v1/datasets?for=<email>`, and list and read the reports they may read, with their editions, `GET /v1/reports?for=<email>`, `GET /v1/reports/<key>?for=<email>`, `GET /v1/reports/<key>/editions/<number>?for=<email>`, `GET /v1/reports/<key>/periods/<period>?for=<email>`, and one section of the newest edition as Markdown, `GET /v1/reports/<key>/section?name=<section>&for=<email>`: for a portal that shows each person their own. It reads as that person and changes nothing; an admin is read as anyone else, so a query they did not save or have shared with them is not found, and a blueprint, field, or dataset hidden from them is left out |
| `catalog.read` | read the catalog as a named person sees it: `GET /v1/blueprints?for=<email>`, `GET /v1/blueprints/<id>?for=<email>` (the fields their view withholds left out), `GET /v1/entities?for=<email>` (with `blueprint`, `q`, `filter`, `group`, `distribution`, `fields`, and `limit` as for anyone), and `GET /v1/entities/<blueprint>/<key>?for=<email>`. A blueprint or entity they may not see is not found. A machine access token only |
| `events.send` | send the events that start actions, `POST /v1/ingest/events` (Started by an event, below): for the broker that carries a product's events to the hub. A source gets it from the `events` grant an admin gives it |
| `actions.list` | list the actions a named person may run, `GET /v1/actions?for=<email>`, and read one with its form as they run it, `GET /v1/actions/<id>?for=<email>` (not found when they may not run it): for a portal that shows each person their own buttons. It reads as that person, changes nothing, and answers only what a button needs: id, title, description, icon, the icon to draw (`iconShown`), group, home (`{id, title}`, when the person may see it), blueprint, approval, and the last run |

An action with `approval: true` holds every run in `awaiting` until someone
approves it; declining closes it. A yes changes nothing about the run: it is
still its asker's, runs as them, and answers them. A holder of
`actions.approve` decides any run, unless its action names its approvers
(below). On an entity, so does anyone a rule lets
run the action there without approval: the people trusted to do it
themselves vouch for someone else. Each run awaiting approval says whether
the reader may decide it, as `canDecide`. The run keeps
who decided and when, as `decidedBy` and `decidedAt`. The runs waiting for a
person's approval are counted beside Self-service in the top bar, and the
tab of runs waiting for their approval has Approve and Decline on each row;
a reason for declining is given on the run's page.
`GET /v1/action-runs?by=<name>` lists the runs one person or token asked for.

Whoever may decide a run has a third answer: send it back. `POST
/v1/action-runs/{id}/return` with `{note}`, or Send back on the run's page,
ends the run as `returned` and keeps the note, which says what to change.
The run page of the person who asked shows it. They ask again with a new
run that names the old one, `revises: <run id>`, so the two read as one
story; only their own run of that action on that entity is revised, and only
one sent back or one still waiting for its decision. A declined run is over;
a returned one is an invitation.

Each run that revises another is the next round of the same ask. A round
that revises a run still waiting supersedes it: the older round ends
`cancelled`, its log saying `superseded by run <id>, its next round`, so only
the newest round of an ask is ever decided. A product that hears a person's
answer somewhere else, such as a comment on its ticket, asks its next round
this way without waiting for anyone to send the run back.

### Who asks

An agent is its own principal acting for one person, as in Vantage
(ORY-2003). It signs in with a personal key its person made for it, or
through the issuer, as an app that calls `/mcp` with a token signed for its
person. Either way the hub keeps one agent: its name, the client it came
through, and the machine it runs on, read as `<name> on <host>`.

A run an agent asks for is the person's run (`by`) and the agent's ask
(`agent`). Its log says `requested by <name>, the agent of <person>`, and
every activity row the agent writes carries `detail.agent` and
`detail.agentId`, so Annals records the agent as the actor, for its person.
The agent sees and may run what its person may, and it never decides a run
or a schedule: its person, or someone else, decides it signed in.

An agent that reaches the hub some other way, through the command line or a
pipeline that holds its person's token, names itself in the header
`x-orrery-agent`, on the machine port alone. The run then keeps the name as
`agent`, with `agentNamed: true`, and reads as that agent's ask everywhere.
The name is a label and grants nothing. It only takes away: a named agent
decides nothing and is refused what is reserved for people, and it never
changes who may decide the run. An agent the hub knows by its key or its
sign-in keeps the name the hub has. `orrery` sends the header by itself when
an agent runs it (`orrery agent` prints the name). A machine that carries an
agent's work, such as a pipeline that asks about a commit an agent wrote,
sends the same header beside its own token and says whom it asks for with
`requestedFor`.

`byHand` is true on a run a person asked for in the web app, with no agent;
it is null on a run older than the hub's record of it. `schedule` is the
schedule that fired it, `event` the type of the event that started it, and
`through` the product that asked in the person's name; `orrery` stands there
where the hub itself asked, to publish a report or read a dataset. Every row
that says who asked, and the run's own page, draws it: a person's face alone
means that person, by hand, and nothing else. A small mark on the corner is
what really asked for them. The words stand beside it or on a hover, and are
the same in a notice and in the approvals inbox:

| Who asked | The mark | How it reads |
| --- | --- | --- |
| A person in the web app | none | `Ada, by hand in Orrery` |
| Their agent | its logo, or a small robot | `Claude Code, for Ada` |
| A schedule of theirs | a clock | `a schedule, for Ada` |
| An event, run as them | a bolt | `an event, for Ada` |
| A product, in their name | its logo, or a window | `Graft, for Ada` |
| The job of another run | a prompt | `the job of another run, for Ada` |
| Something with their token that gave no name | a prompt | `a program that gave no name, for Ada` |
| Asked before the hub kept how | a question mark | `Ada, before Orrery kept how` |
| A machine, for a person | none: it stands as itself | `Graft, for Ada` |
| A machine, for a person, about an agent's work | the agent's logo | `Gate, for Ada. Claude Code wrote the change` |

A product's logo is the one picked for its key on the Sources page, else the
one the icon set has under its name. A script that asks with its person's
token names itself in `x-orrery-agent` to be more than a prompt.

A person lists their agents under their name, **Your agents**
(`GET /v1/me/agents`), and disconnects one there
(`DELETE /v1/me/agents/{id}`): its keys stop working at once, and a token
the issuer signed for it before then is refused.

`people: true` reserves an action for a person: an agent is never offered
it, and is refused it wherever it would ask, with 403 and `reserved for
people`. An action with the `decide` backend, and every action an approvals
source declares, is reserved so without saying it.

Whether the person decides what their own agent asks is the deployment's
(`AGENT_PERSON_DECIDES`). With `true`, the default, they are not its asker:
they may give the action's own approval and what its route asks, as anyone
else would, and they are told it waits. With `false`, the agent and its
person are one asker, judged as the person who asked, below. Either way
an agent's yes counts for nothing (ORC-2006).

The person who asked approves their own run too, when they may approve it at
all: approval starts with no friction (ORC-2006). The run still names who
asked and who approved, its log says `approved by <them>, who asked for it`,
and the activity row carries `selfApproved: true`. `selfApproval: false` on
an action asks for a second person: then someone other than the asker
approves each run of it, whether its own `approval`, a rule, or the judge's
route asks. Without it, the asker gives what the judge's route asks too,
when the route's grants let them in (ORY-2011).

A run that would wait for an approval nobody can give is refused as it is
asked: each person who signs in is judged as their Approve button would
judge them, and when none may decide it the ask answers `409` with what
would let someone (`selfApproval`, `actions.approve`, or a rule that runs it
without approval). In a batch each such run is turned down with that reason,
as one the rules turn down is. A run whose product or action named its
`approvers` waits for them, signed in yet or not.

An action may name who approves its runs, apart from who may run it:

```yaml
approval: true
approvers: [{ values: [lead@example.org, dev@example.org] }]
```

`approvers` is a list of grants, in the shape a rule's take. `values` alone
names people by address; `{ path: teams, values: [platform-engineering] }`
names everyone on that team. Only someone they let in decides a run of it:
no admin and no holder of `actions.approve` by that alone. They need no right
to run the action, and no access to what it calls or answers. The first yes
starts it, unless the action has a `quorum`. An asker among them approves
their own run, unless the action says `selfApproval: false`. Each of them is
told that a run waits. A run a product names `approvers` for, and one held
for its asker's own yes, are decided by those instead. Only an admin changes
who approves an action that is there.

A rule may say the same for the people it lets in: `approval: self` holds
their runs until they approve them themselves, having read what they asked
for (Who may run an action on what, below). It is for a request a product
drew up for them, such as a plan: the person sees it before anything runs.
A run held that way is decided by its asker alone, while a rule still lets
them run the action there: nobody else the same rule lets in, no holder of
`actions.approve`, and no admin approves, declines, or sends it back. An
admin still withdraws it. A rule that says self never lets a person vouch
for someone else's run. A run that asks for a tool tier its action does
not carry waits for someone who holds that tier instead, as any other run.
Each run says whose approval it waits for, from the moment it is asked:
`heldFor` is `self` for its asker's alone, `others` for anyone the action
lets decide it, its asker among them unless the action says
`selfApproval: false`, and null for a run that never waited. `others` never
means its asker is kept out: a run awaiting approval says that in
`askerDecides`, whether the person who asked may decide it themselves. A
product that relays the decision checks it against `heldFor` and
`decidedBy`.

A product that asks in a person's name may also name who decides the run
when it waits: `approvers`, a list of grants in the shape a rule's take
(`{ path, field, values }`), judged on the decider's own person entity.
`[{ path: teams, values: [platform-engineering] }]` names everyone on that
team. Then only someone those grants let in approves, declines, or sends
the run back: never the person it was asked for, and no admin or holder of
`actions.approve` by that alone. The rules still say whether it waits; the
approvers only say who decides it. A tool tier it asks for is still granted
only by an approver who holds it. A person asking for themselves names no
approvers: the hub refuses it. A product that asks for nobody but itself,
such as a pipeline, names them the same way, with a machine access token
holding `actions.ask`; its run then always waits for one of them. The product checks a decider itself before
it acts on a decision with `POST /v1/access/lets-in` (`{address, grants}`,
answered `{letsIn}`; a machine access token holding `actions.ask`). The run keeps them as `approvers`, and the
approvals inbox names those people as its `approvers`.

A product may also ask a run as itself, for a person who stays data:
`requestedFor: <address>` in place of `for`, from a machine access token
holding `actions.ask`. The action's own access must let the product in, as
any caller: a grant that names the token, `{ values: [<token name>] }`. The
person needs no role and sees nothing; the hub does not add them. The run
is the product's (`by` is the token), keeps the person as `requestedFor`,
and its page reads "Asked by <product>, for <person>". The person never
decides it, whoever else would, unless the product sends `requesterDecides:
true` with it: then the person may decide it as anyone the approvers let in,
is told that it waits, and the run says so. Their agent still never decides
it. With `approvers` it always waits, for one
of them, whatever the rule says: the product asks for their decision. Its
waiting notice goes to the approvers and names the person as "Asked for";
what becomes of it is told to nobody, so whatever the person hears comes
from the product. A tool tier its approver granted is lent to that person's
request (`as` with the run) while the run is under way and the product may
still ask for the action there, even when the person may not ask for it;
the lane's own tiers still need the person let in. The approvals inbox
names the person as its `requester`.

Whoever decides a run may leave a note: `POST
/v1/action-runs/{id}/approve` and `/decline` take an optional `{note}` and
`{reason}`. The run keeps it as `note`, beside `decidedBy` and `decidedAt`,
its page shows it, and the approvals inbox carries it as `decision_note`.

A job's run under way is stopped with the same call (How long it may run,
and stopping it, below).
The person who asked withdraws a run not started yet, waiting for approval
or approved, with `POST /v1/action-runs/{id}/withdraw` (body `{reason?}`), or
with Withdraw it on the run's page; so does an admin, and so does the product
that asked in their name, with its own access token. It ends `cancelled` and
never runs. Their agent withdraws one with `withdraw_run`, and the run's log
names the agent beside them.

### Asking in a person's name

A product that takes a signed-in person's request, such as a desk a person
reports a problem to, asks for the run as that person: `POST
/v1/actions/{id}/run` with `for: <their sign-in address>`, on the machine
port, with a machine access token whose role holds `actions.ask`.

A product whose own event asks the run, such as a request someone accepted,
sends that event's id with it: `event: <id>`, up to 256 characters of the
product's choosing. The hub keeps the run by the action, the product, and
the id. Asked again, even at the same moment, it answers the run it started
and starts nothing, so a product that lost the answer asks once more. The
first answer is `201`, and an answer again is `200`. A run that was refused
is not kept, so the same id asks again. The hub forgets an id when it
forgets old runs.

```
POST /v1/actions/change_stakeholder/run
{ "entity": { "blueprint": "repository", "key": "shop-api" }, "inputs": { "request": "req-41" }, "for": "ada@example.org" }
```

- The hub judges the request exactly as if the person had asked: the rules
  that let them in, the entities they may ask on, and whether it waits.
- The run names the person as who asked. Its log and its activity row name
  the product too (`requested by ada@example.org through desk`, `detail.via`),
  and in Annals the product is the actor, on the person's behalf.
- The product never borrows an admin's override. Asked for through a
  product, an admin is a person the rules either name or do not.
- A person the hub has not met is added with no role, as on a first
  sign-in. They may still ask only where a rule names them.
- Before it asks, the product can read where the person may ask: `GET
  /v1/actions/{id}/targets?for=<their sign-in address>`, with a machine
  access token whose role holds `actions.list`. It answers `{entities,
  approval}` as the rules alone judge that person: the entities they may
  run the action on, and the ids of those where a run waits. Someone the
  hub has not met is judged the same way, as a person with no role whom a
  rule may still name by address, and reading adds nobody.
- A person, or a token without the permission, is refused with 403, and the
  refusal is recorded.

### An action with no form

`form: false` is for an action whose work only a tool can do, such as a CLI
that applies the plan it saved on its own machine. Nobody gets a form for it:
it is not on Self-service, not on an entity, and not among the
actions an agent is offered, and a browser or an agent that asks to run it
is refused with 403, recorded as a refusal. A tool asks for its runs on the
machine port, under the action's own `access`. Its runs, the approvals they
wait for, the notices they send, and their history show as any other's, and
a holder of `actions.manage` still opens the action to edit it, from its runs
or from Self-service with **Show hidden** on.

### An action only agents run

`agents: true` makes an action a tool for agents, never a form for people.
An estate marks whole families this way: the query actions agents chain one
after another against a business system, and the dataset actions report
blocks read. A person asks their agent for what they want, and the agent
writes the inputs and runs it, as many times as the ask takes.

```yaml
id: orders_query
title: Query orders
agents: true
access: { everyone: true }
backend:
  type: webhook
  url: https://orders.example.org/query
  onBehalf: orders
  finish: answer
  body: { sql: "{{ inputs.sql }}" }
inputs:
  sql: { type: text, required: true }
```

- Nothing a person browses offers it: no line or pin on Self-service, no
  section of its home, nothing on an entity or a grid row, and no button in
  the grid. A person reads it with `canRun: false`.
- Its page stays at `/actions/{id}`, for whoever opens it by its address:
  it says the action is run by agents, in place of the form, and lists its
  runs. An admin, or a holder of `actions.manage`, edits it there, reached
  from **Security**, **Actions**, from Self-service with **Show hidden** on, or
  from any of its runs. The builder marks
  it with **Only agents run it**.
- A person's own browser is refused its run and its batch with 403, `run by
  agents: ask your agent to run it for you`, recorded as a refusal.
- An agent lists it with `list_actions` (each carries `agents: true`) and
  runs it with `run_action`, through the hub's own sign-in, a personal key,
  or the issuer's sign-in. `get_action_run` reads its runs, and an answer it
  reveals goes to the agent's `run_action` call, unless it is a `secret`. A token on the machine port,
  a product that speaks for a person, a schedule, an event, and a report run
  it as any other action, and its runs' pages show as any other's.
- Who may run it is still its `access`. It takes neither `people: true` nor
  `form: false`: the save refuses either beside it.

### An action run only from its rows

`listed: false` keeps an action off Self-service: no line, no pin,
and nothing on its home's page. People run it where it belongs, from a row of
its blueprint, an entity's page, or a tick of several, such as approving a
record in an approvals inbox. It needs a `blueprint`, and runs, approvals,
and access work as for any other action.

Every action is one of two kinds, and its definition says which:

- **A form action** is something a person sets out to do: send a command,
  deploy, request access, reserve an address. They start from
  Self-service, and the form asks what it runs on when it runs on
  something. It is listed.
- **A row action** answers a record that asks something of a person, such as
  an approval to decide or an alert to acknowledge. Nobody sets out to do it
  in general: they meet the record and act on it. It sits only on the
  record's row and page, and is `listed: false`. Its inputs, such as why a
  run was declined, are still asked when it runs.

When an action could be either, ask where a person is when they want it. If
they are looking at the record, it is a row action.

```yaml
id: approve_in_inbox
blueprint: it_approval
listed: false
backend: { type: decide, verdict: approve }
```

### More than one approval

An action that waits for approval needs one yes by default. `quorum` asks for more:

```yaml
id: restart_prod_database
blueprint: db_instance
approval: true
quorum: { need: 2 }
```

- The run waits until `need` different people have approved. Whoever may approve it by the action's rules approves; the same
  person's second yes is refused, and they are shown nothing more to decide. A decline or a send back from anyone ends it at once.
- Each approval is kept on the run (`approvedBy`) and logged as `action.voted`; the one that makes it enough starts the run and
  is the one `decidedBy` names. Two people approving at the same moment are two yeses, and the run starts once.
- The count is fixed when the run is asked. Changing the action later moves no run already waiting.
- A batch asks the same count of each run. A rule that lets someone approve their own run (`approval: self`) cannot be used with
  `quorum`, and an action nobody approves has no one to ask.
- `quorum` is an object so a rule beyond a bare count, such as one yes from each of two teams, can sit beside `need` without
  changing what exists.
- The inbox record says it: `approvals_needed`, and `approved_by` while it waits. For an approval another system holds, such as
  an Azure DevOps check, the connector sets `approvals_needed` from the check's own minimum. Orrery never decides that count
  for the owner; the owner's check is what DevOps enforces.

### One at a time

`serial` names the inputs that make runs one line. Runs of the action on the
same entity with the same values of those inputs are one line; `serial: []`
makes the entity alone the line.

```yaml
id: infra_apply
blueprint: sw_service
approval: true
inputs:
  environment: { type: string, required: true }
  commit: { type: string }
serial: [environment]
backend: { type: caller }
```

- Asking again for exactly what a run not started yet asked for, as the same
  person, gives back that run: nobody approves the same thing twice.
- A newer request of the line cancels every run of it not started yet,
  waiting for approval or approved, with the log line `replaced by run <id>`.
  Only the newest is ever approved and run.
- Only one run of the line runs at a time. A start while another runs is
  refused, and the run waits `queued` until that one ends.

Only a `runner`, a `job`, or a `caller` backend may be serial, because the
hub sees when they start; a runner or a starter is not handed a run whose
line is busy.

### A few at a time

`concurrency` is the most runs of the action in flight at once, on any
entity, across every batch and every single run. It is for a backend that
does one call at a time, or only a few, where handing it everything at once
would queue the work behind its own door until the hub stops waiting.

```yaml
id: grant_access
blueprint: account
batch: { max: 100 }
concurrency: 1
backend: { type: webhook, url: "https://grants.example.org/grant", finish: answer, timeout: 2m }
```

- A run with no room stays `queued`, with `waits its turn: 1 of its runs are
  in flight, the most it runs at once` in its log. Nothing is replaced or
  dropped: every run asked for, approved, or tried again runs.
- Runs take their turn oldest first, a run asked for alone before a run of a
  batch. As one ends (succeeded, failed, unknown, or put back to be tried
  again) the hub hands on the next.
- Approving many batches at once, or many runs one after another, keeps to
  it: a turn is taken under a lock, on any hub.
- A runner is not handed a job with no room, and a caller's start is refused
  with 409 until there is room.

Only a backend whose end the hub sees may name it: a `runner`, a `webhook`,
a `caller`, or a `github_workflow`. A webhook whose answer is revealed may
not, since its answer is given only on the request that asked for the run.
`serial` and `concurrency` may stand together: a run then waits for both.

Every request, refusal, approval, decline, cancel, and finish is an activity row
under the `actions` category, with the run id, the entity, and who did it. With Annals configured, each of those rows is also an event in it (README, Access), so a run's whole story, who asked, who approved, and how it ended, sits beside what every other product did.

### Many at once

`batch` lets a person run the action on many entities at once. `max` is the
most one batch holds, 50,000 at most. The hub plans one of thousands in a moment; the preview names the first 500 it runs on and counts all of them.

```yaml
id: kiosk_command
blueprint: kiosk
batch: { max: 5000 }
retry: { tries: 3, backoff: 5s }
inputs:
  command: { type: enum, values: [ping, restart, reboot], required: true }
backend: { type: runner, runner: kiosk-commands, command: [/kioskctl, "{{ inputs.command }}", "{{ entity.key }}"] }
```

- On the blueprint's grid, a person who may run it ticks rows, or ticks the box
  at the top for every row the grid's filter matches, and the action shows in
  the bar along the top. A person who may not edit the blueprint still ticks
  rows when a batch action is theirs to run.
- The drawer asks the action's own form once, then lists every entity it
  would run on, by title, and the ones it would not, with why: one gone, one
  the action's `where` leaves out, one no rule lets them run it on, or one
  whose own value an input refuses. Nothing is sent until they tick that they
  mean it and press Run. `POST /v1/actions/{id}/batch/preview` answers the
  same list.
- An input marked `narrows` is never asked of a batch: each run fills it from
  its own entity, as a run on one entity does, so one batch restarts apps in
  several environments, each run holding its own. What else is asked is one
  answer for all, so an input that reads the entity, or reads an input that
  narrows (in its `when`, its `value`, or a template), cannot be asked once
  for many: an action with `batch` and such an input is refused when it is
  saved.
- Sent (`POST /v1/actions/{id}/batch`), each entity gets its own run, judged by
  the same rules as a run asked for alone: a run that needs approval waits for
  it, and its deciders hear of it as of any other. The runs name the batch.
- A runner is handed every run asked for alone before any run of a batch, so
  one person's thousand never holds up another person's one. A runner runs as
  many at once as its `JOBS` says, and says so each time it asks for work
  (`width`), which the hub keeps on the runner's source.
- The drawer says how long the batch takes before it is sent: the action's
  mean time a run (its newest 50 that ended with the same inputs, failed ones
  too, or with any inputs while fewer than three did) times the runs,
  with what already waits for the same runner, over the runner's width. A
  webhook or workflow is handed every run at once, so it takes one run's time.
  It says nothing until the action has three timed runs, or while the runner
  has never said its width. `estimate` and `ahead` on the preview carry it.
- The batch page says how long is left (`left`): from the same history at
  first, then at the batch's own pace, once 20 of its runs have ended in the
  last five minutes. That pace holds what the history cannot see: claiming,
  retries, a slow day.
- The batch's page (`/actions/batches/{id}`) shows a card for every entity:
  how its newest run stands, what it said, and the first image it reported.
  The counts at the top filter the cards. Whoever asked, or an admin, stops it
  (what has not started is cancelled; what runs finishes), runs one entity
  again, or runs every one that failed again, in the same batch.
- An image a run reported is read alone at `GET
  /v1/action-runs/{run}/outputs/{name}`, so a page of a thousand cards loads
  each as it scrolls into view.
- With a `retry` (below), a run that fails for a passing reason is tried again
  before its card says failed, so a batch shows what each entity really said
  rather than a hiccup. A card waiting for its next try says Retrying, and
  past the first try, which try it is on.
- The runs list shows a batch as one line where its runs would have been many:
  what ran, on how many, a bar of how its runs stand, the picture one of them
  reported, and how long it took. Opened, it lists every run, the failed
  first, each opening its own page. `GET /v1/action-runs?group=batch` answers
  the runs asked alone in `runs` and the batches of the same span in
  `batches`, each with `cover` (the picture) and `endedAt`.
- What a schedule fired is one line too: one line a schedule a day, so a
  schedule that fires every hour does not bury what people asked by hand. The
  line names the schedule, how often it fires, what it runs on, how many times
  it fired, a bar of how its runs stand, and why the newest failure failed,
  counting a firing that asked nothing. Opened, it lists each firing, a batch
  as one line. `GET /v1/action-runs?group=origin&tz=<zone>` answers the runs
  and batches a person asked by hand in `runs` and `batches`, and the
  schedules' days of the same span in `schedules`, each day read in `tz`.
  Adding `schedule=<id>&from=<instant>&to=<instant>` lists that schedule's
  firings over the span instead. A reader sees a schedule's line where they
  would see its batches, and what it runs on only when it is theirs.
- The activity log holds one row for asking the batch (`action.batched`), one
  for each run's end as for any run, and one when its last run ends
  (`action.batch_finished`). The log page shows the batch as that first row,
  with how it stands, and opens it to every row it wrote:
  `GET /v1/changes?fold=batches` folds them and names each batch in
  `batches`, and `?batch=<id>` reads one batch's rows. Looking for one kind of
  row, or only what was refused or failed, shows every row unfolded. The dispatch desk hears of the batch when it is
  asked and when it ends, never of each run.

Every input of a batch is asked once for all of them, so an input whose
options, filter, default, or words read the entity it runs on is refused, as is
an action with an input that `narrows` what it runs on. The grid offers an
action for many only when each of its inputs is one pick from a fixed list.

### Many changes for one decision

A batch is one action with one answer for many entities. A change set is many
runs asked together for one decision, each with its own action, entity, and
inputs: add one person to one program and another to a second, and set a
third person's function, in one set. It is made by an agent or a product as
much as by a person, so it is asked through the API (`POST /v1/change-sets`)
or the agent's `propose_changes` tool, and decided on its page.

```json
{
  "title": "Program members for the fall term",
  "note": "The roster the program leads sent on Monday.",
  "items": [
    { "action": "add_to_program", "entity": { "blueprint": "person", "key": "a" }, "inputs": { "program": "program:803" } },
    { "action": "add_to_program", "entity": { "blueprint": "person", "key": "b" }, "inputs": { "program": "program:987" } },
    { "action": "set_function", "entity": { "blueprint": "person", "key": "c" }, "inputs": { "function": "QA" } }
  ]
}
```

- Every item is judged as a run of it alone would be: the action is open to
  whoever asks, its `where` takes the entity, a rule lets them run it there,
  and each input is checked as its kind checks it. When any item would be
  refused, nothing is asked, and the answer is `{error, items}`: each refused
  item by its `index`, with its `error` and, when the refusal is about one,
  its `input`. A set holds at most 500 changes.
- Every run of a set waits for the set's one decision, even one a rule would
  run at once. When whoever asked could run every item without anyone else's
  approval, it waits for their own yes; otherwise for someone else, each run
  decided by the rules that decide a run alone (`selfApproval`, a quorum, a
  rule that trusts someone there). Someone must be able to decide every run
  of it, and see what each runs on, or it is refused as it is asked.
- The approver sees one thing: one line in what waits on them on the
  hub's Self-service page, one record in the estate's approvals blueprint
  (`orrery/set/<id>`, kind `change set`), and one notice from the notification desk
  (`action.set_awaiting_approval`), with Approve all and Reject. The runs of a
  set never show as approvals of their own, and none is decided or withdrawn
  alone: their own approve, decline, and withdraw answer 409 with the set's
  link.
- The set's page (`/actions/sets/{id}`) lists every run, grouped by action and
  then by inputs, with what each runs on, then how each stands once it runs.
  Each run's page links back to its set, and the runs list shows a set as one
  line.
- One approval (`POST /v1/change-sets/{id}/approve`) approves every run that
  waits, in the set's order, each as it would be approved alone. Nothing is
  approved unless the approver may decide every one. A run called as a person
  (`onBehalf`) runs as whoever asked for the set, whoever approves it. A
  quorum asks each approver once for the whole set. Approved runs keep to each action's `concurrency`, and
  the runs of one action wait their turn in the order the set names them.
- `reject` declines every run that waits; `withdraw`, by whoever asked or an
  admin, cancels every one while the set waits.
- Once every run has ended with some failed, whoever asked (or an admin)
  asks again for the failed ones (`POST /v1/change-sets/{id}/retry`): a new
  set, judged and decided like the first, naming it as `retries`.
- `GET /v1/change-sets` lists the newest sets the reader may see, `by=<address>`
  those one person asked, and `waiting=true` those that wait for the reader's
  own decision. A reader sees a set only when they may see what every run of
  it runs on.
- The activity log holds a row for asking the set (`action.set_requested`),
  for its decision (`action.set_approved`, `action.set_rejected`,
  `action.set_withdrawn`), and for its end (`action.set_finished`), and each
  run's own rows name the set as `set`.

#### A set that runs in order

A set that says `"ordered": true` runs its changes one at a time, in the
order it names them. Each starts only once every change before it
succeeded. Once one ends any other way (failed, cancelled, unknown), none
after it starts: each is cancelled, and the set's page says `Never started:
change 2 did not succeed`, as `stoppedBy` on the item names the run. Nothing
that already ran is undone. Use it where a later change reads what an
earlier one makes.

#### A set a job fills

A job of a run under way may open a set, ask runs into it, and seal it once
it is whole. Nothing of it is asked for while it is open: nobody is told of
it, it is in no list, and nobody decides it.

```bash
# Open it, as the person who asked for this run.
curl -fsS "$ORRERY_URL/v1/action-runs/$ORRERY_RUN/sets" -H "Authorization: Bearer $ORRERY_TOKEN" \
  -d '{"title":"Three roots, in order","ordered":true}'
# Ask a run into it, in its next place: a report's ask, with set.
curl -fsS "$ORRERY_URL/v1/action-runs/$ORRERY_RUN/report" -H "Authorization: Bearer $ORRERY_TOKEN" \
  -d '{"ask":{"entity":{"blueprint":"service","key":"app"},"inputs":{"plan":"..."},"set":"<set>"}}'
# Seal it: it is asked for now, as a set asked whole is.
curl -fsS -X POST "$ORRERY_URL/v1/action-runs/$ORRERY_RUN/sets/<set>/seal" -H "Authorization: Bearer $ORRERY_TOKEN"
```

- Each run asked into it is judged as a run of it alone would be, asked by
  the person behind the job's run, and must name the job's action in its
  `askedBy` (Asking for a run from a job, below).
- The job that opened it asks into it, and so do the jobs of the runs that
  job asked for, for the same person. So a job may ask each part of a change
  to plan itself, and each plan's job asks its own apply into the set.
- Only the job that opened it seals it, or withdraws it
  (`.../sets/<set>/withdraw`, with a reason) while it is open or waits. A set
  that holds nothing is never sealed. One nobody may decide whole is
  withdrawn as it is sealed.
- A set still open when the run that opened it ends is withdrawn by the hub.

### Trying again

`retry` tries a failed run again, in the same run, before it is called
failed. `tries` is how many tries a run gets in all, 2 to 5. `backoff` is the
first wait, 1s to 10m; each wait after it is three times the one before, with
up to a fifth more at random, so a batch's retries do not land at once.

```yaml
retry: { tries: 3, backoff: 5s }    # waits about 5s, then 15s
```

- A try fails when its backend reports `failed`, a webhook answers a server
  error (5xx but 504), 408, or 429, or cannot be reached, or a workflow ends failed
  without reporting. The run goes back to the queue with a line in its log,
  `try 1 of 3 failed: <why>; trying again in 5s`, and an `action.retried`
  activity row. Its runner, start time, summary, and outputs are cleared for
  the next try; its log and steps keep every try's story.
- At the next try's time the hub hands it on: a runner may claim it again,
  a starter starts a new job for it, with a new credential, and a webhook or
  a workflow is called again. A runner's job asked for alone
  still goes before any of a batch.
- A failure that is an answer, not a hiccup, says so with a log line that is
  exactly `::final::` (Steps and outputs), and is never tried again. So is a
  webhook's other refusals (4xx), a workflow someone cancelled, a run the hub
  timed out (it may still be going), a run whose outcome is `unknown`, and
  one it cannot render.
- The run is one run throughout: one approval, one `action.finished` row when
  its last try ends, and `attempt` on the run says which try it is on. A run
  withdrawn or a batch stopped while it waits is cancelled, and is not tried
  again.
- Only a runner, a job, a webhook, or a workflow backend retries. A `record` backend
  writes in the hub at once, and a `caller` backend is started by whoever
  asked.

Try again only what is safe to do twice. A failed try may have done part of
its work before it failed.

### Later, once or on a schedule

Every action may be run later, once: a run put off to a moment the person
picks, at most a year ahead. `schedule` lets people also run the action on a
cadence, as themselves. `min` is the shortest gap between two firings a
schedule of it may ask for, an hour at the least.

```yaml
schedule: { min: 1d }
```

- A person sets one up with **Run later…** wherever they may run the action:
  its form, an entity's page, the grid's batch drawer for the rows picked, the
  query page, and the tray of things ticked on a map. They pick **Once**, at a
  moment (in an hour, tonight, tomorrow morning, Monday, or any date and
  time), or **On repeat**: every hour at a minute, every 2, 3, 4, 6, 8, or 12
  hours from a time, every day at a time, or on some days of the week at a
  time, in a time zone. They name it, and who else hears of each result. The
  form offers no cadence tighter than `min`, and **On repeat** only where the
  action has `schedule`. The form is checked as for a run before it opens.
- What it runs on is what the form ran on: one entity, the very entities
  picked (the same ones each time), every row the grid's filter matches when
  it fires (but the rows left out), or every row a saved query matches when
  it fires. All but one entity, or none, fire as a batch, and need an action
  that runs on many.
- One run of an action that waits for approval, or that is called as its
  asker (`onBehalf`), is asked at once, with its start: `start` on the
  request, an ISO 8601 time, kept on the run as `startAt`. It is approved
  before its moment or after it, never starts sooner, and is called with what
  its asker's request left it. `run_action` takes `start` as well. It is
  withdrawn on its page until it starts.
- Any other run put off asks nobody's approval: it fires at its moment as if
  its owner ran it then, and each run is approved as any other would be. Once
  it fired it is done, and **Run again now** fires it again.
- One on repeat runs nothing until someone who decides approvals (an admin, or a holder of
  `actions.approve`) approves it, on the Schedules page or in **Needs my
  approval**. The schedule says the load it adds first: the runs each firing
  asks, the runner time they take, how long one firing lasts at the runner's
  width, and when in the day it lands. Changing what it runs, on what, or
  when asks for approval again; changing its name, or who hears of what,
  keeps it as it stands. Whoever decides is told when one waits, and the
  owner when it is decided or stops.
- Each firing is an ordinary run or batch, judged as the owner's at that
  moment: retries, the time a batch takes, its page, and the activity log all
  apply, and each run and batch names its schedule. A schedule whose owner no
  longer signs in or may no longer run the action, whose action no longer
  allows schedules, or whose saved query is gone, pauses itself and says why.
  A firing the hub missed while it was down runs once, not once for each.
- Its owner, or someone who decides, pauses, resumes, changes, removes, or
  runs it now.
- **Tell me** (`tell`) says which results the owner, and everyone the
  schedule names, hear of: `failed` (the default) when its run failed or
  every run of its batch did, `anyFailed` when its run or any run of its
  batch failed, and `every` for every result. A run whose outcome is
  `unknown` is told as a failure is, since someone must look at it. A firing that could not ask
  anything (`schedule.failed`) and a schedule that stops are told whatever it
  says. A result nobody is told of still goes to the desk, for the channels
  whose subscriptions take it.
- The Schedules page is where an owner runs them. It says how theirs stand,
  then puts each schedule on one clock, grouped by state: every firing over
  the last day, week, or 30 days is a mark, its height the runner time it
  took and its colour how it went, and what is still to come is drawn past
  now. Under the lanes are the runner minutes those firings took, hour by
  hour. Beside them are an average day, as a dial of the runner minutes the
  running schedules ask each hour (what the waiting ones would add is dashed),
  and the window's tally: firings, runs, how they went, runner time, and
  single runs against batches. Someone who decides sees everyone's too.
- A schedule opens at its own address, `/actions/schedules/{id}`: its facts
  over 7, 30, or 90 days, a strip of every firing, and every firing as a row
  that opens to its runs. A run shows its steps and how it ended. A batch
  shows its runs counted by state, and the ones that did not succeed, by name.
- `GET /v1/schedules`, `POST /v1/schedules`, `PUT /v1/schedules/{id}`,
  `POST /v1/schedules/{id}/approve|decline|pause|resume|run`,
  `GET /v1/schedules/awaiting`, and `GET /v1/schedules/history?days=7`
  (add `&schedule={id}` for one). History gives each firing: its run or
  batch, its runs by how they ended, and the runner time they took. A firing
  that asked nothing gives its reason. The activity log holds `schedule.requested`,
  `schedule.approved`, `schedule.declined`, `schedule.changed`,
  `schedule.paused`, `schedule.removed`, and each `schedule.fired`.

### Started by an event

An action may be started by what happens elsewhere: an item moving on a
board, a release made, a page closed. `on` names the events that start it,
each a [CloudEvents](https://cloudevents.io) type, what the event's `data`
must hold, and the person each run is asked for:

```yaml
on:
  - event: com.example.item.moved
    where: { kind: beacon/bug, to: doing }   # fields of the event's data, each read as text; all must equal
    as: ada@example.com                      # the sign-in address the run is asked for
```

A run an event starts is that person's ask, as a schedule's firing is its
owner's: their access lets it in, its approval and rules hold it as they
would hold a run they asked for on the form, and its row names them, with
the sender that carried the event as `via`. A person who no longer signs in
starts nothing. An event names no entity, so such an action runs on no
blueprint, and a tool is never started by one. `on` holds at most 50
entries; an event that meets several entries of one action starts one run,
for the first.

The run's inputs are filled for the inputs the action declares, and no
others: `item` from the data's `item`, else the event's `subject`; `event`
from the event's `id`; any other from the data's field of the same name, as
text. An input the event says nothing of takes its default, or the run is
refused as a form missing it would be.

Events reach the hub at `POST /v1/ingest/events`, from a source an admin
gave the `events` grant (on the Sources page, or `events: true` with `PUT
/v1/sources/{id}`) or any caller whose role holds `events.send`. The body is
one envelope in structured mode (`application/cloudevents+json`) or a list
of up to 100 (`application/cloudevents-batch+json`); `application/json`
takes either. Binary mode, with the attributes in headers, is not read. A
list with an envelope that is not CloudEvents 1.0 (`specversion`, `id`,
`source`, `type`) is refused whole, naming its index. The hub answers `202`:

```json
{ "events": 1, "runs": [{ "event": "evt-1", "action": "triage", "run": "run_…" }], "refused": [] }
```

Each run is kept by its action and the event's id, so a broker that
delivers an event again, after a timeout or a restart, gets the run it
started with `"repeat": true` and starts nothing. A run an action refused
(a person no longer signed in, an input its kind refuses) is named under
`refused` with why, and nothing is kept for it: the event delivered again
tries again. What an event started is remembered as long as runs are kept
(`RUN_KEEP_DAYS`). `orrery.ingest.events` counts what the events did:
`started`, `repeat`, `refused`, and `unmatched`, an event no action names.
Each event writes one log line with its type, id, and the runs it started.

The hub reads no broker itself: whatever carries an estate's topic to the
hub (a subscription that pushes, a small relay) posts here with its token.

`GET /v1/actions?on=<type>`, for a caller that holds `actions.list`, says
which actions an event type starts: each with its id, title, description,
home, only its entries of that type, and `defined`: `git`, changed in its
catalog file, or `desk`. A product attaches an entry alone with `POST
/v1/actions/{id}/on` and the entry as the body, and takes one away with
`DELETE` and the same body; nothing else of the action moves. It answers
`{action: {id, title}, on, added}` (`removed` for a `DELETE`), false when
there was nothing to do. An action git defines keeps its `on` in its file,
and either is refused there with `409`. A caller names only themselves in
`as`, unless it is an admin or holds `actions.ask`, on these routes and in a
whole save alike; the person named must have signed in and be one who may
run the action.

#### A number that crosses its budget

The hub makes one event itself: `orrery.light.moved`, each time the light of
a budget moves from one value to another (Orchard decision 1015, point 3;
`docs/modelling.md`, The ground). An action names it as it names any other,
and a run starts within a few seconds of the move, on the same path and
under the same approvals. So a review opens when a number goes off track:

```yaml
id: open_review
title: Open a review
description: Asks the work tracker for a review of a service whose errors went over budget.
inputs:
  event: { type: string, required: true }      # light-<id>, the same each time this move is told
  entity: { type: string, required: true }
  title: { type: string, required: true }
  value: { type: number, required: true }
  max: { type: number }
  team: { type: string }                       # a field of the service
backend:
  type: webhook
  url: https://work.example.org/api/requests
  secretRef: work-token
  body:
    id: "{{ inputs.event }}"
    title: "{{ inputs.title }} went over its error budget"
    about: "{{ inputs.entity }}"
    errors: "{{ inputs.value }}"
    budget: "{{ inputs.max }}"
    team: "{{ inputs.team }}"
on:
  - event: orrery.light.moved
    where: { blueprint: service, number: errors, to: off_track }
    as: ada@example.com
```

| The event's data | What it holds |
| --- | --- |
| `entity`, `blueprint`, `key`, `title` | the entity: `entity` is `<blueprint>/<key>`, the event's `subject` too |
| `number`, `light` | the field that is judged, and the field that holds its light |
| `from`, `to` | the two lights: `on_track`, `look`, or `off_track` |
| `value`, `max`, `min` | the number and its bounds as the entity holds them when the run is asked. A bound the budget does not set is left out |

`where` tests these, and no other field of the entity. Any other input the
action declares that is a field of the entity is filled from its value; an
input with one of the names above is always the event's. Everything is read
as the person in `as` sees it. A field they may not see leaves its input
empty. When they may not see the entity, its timeline, the number, or its
light, which reads the bounds too, no run starts, and the hub's log says why.

A number that stays off track starts nothing more; one that comes back and
goes off again starts a second run. A light that comes or goes with its
number or its bound has not moved. One change can move many lights, such as
a new bound on a blueprint, and each starts its own run. A light that moved
before the hub did this, or while no action named the event, starts nothing
later. There is nothing to set up, and no sender may post the event: `POST
/v1/ingest/events` refuses every type that starts `orrery.light.` with
`400`.

### Every schedule in the catalog

The hub keeps every schedule that is still a job as an entity of its own
blueprint `orrery_schedule` (Schedule, in the Orrery section, beside Source
and Runner): one that waits for approval, fires, or is paused. One removed,
declined, or done drops out. The record says what action it runs, whose it
is, what it runs on, when, its next and last firing, how the last firing's
runs went, the runs and runner minutes it asks a day, who approved it and
when, why it is paused, and a link to its page. Its status is green while it
fires and its last firing went well, red when that firing failed, amber
when the hub paused it because it can no longer fire, and grey while it
waits or a person paused it. A change shows at once on the hub that took
it, and every change, a firing on another hub too, within half a minute.

Each record links to what its schedule runs on, through one relation for
each kind of thing an action runs on, named `on_<blueprint>`
(`on_k8s_node`, say). A schedule on one entity, or on the entities picked,
links to those. One on a filter or a saved query links to what it matched
when it was last saved or fired. So the page of each thing lists, under
**Schedules**, every schedule that runs on it. The relations follow the
actions: an action that runs on a new kind adds one within half a minute,
and a blueprint that is removed takes its relation with it.

Like the hub's other blueprints, only an admin sees it until an admin opens
it under Access. There an admin may also tick **Also show each one to anyone
who can see what it links to**: then a person sees each schedule that runs
on something they can see, and no other. The hub names every `on_`
relation in that rule itself, so a new one is covered the moment it appears.
They read the schedule and never change it. The grid, the query page, and
export read it as any other.
An action with the `schedule` backend pauses, resumes, or fires now the
schedule a record stands for, so a grid's batch drawer changes many at once:

```yaml
id: pause_schedule
blueprint: orrery_schedule
listed: false                                  # run from the record or the grid, never from Self-service
batch: { max: 100 }
backend: { type: schedule, verb: pause }       # or resume, or run
```

It changes the schedule as the person who ran it, judged as their own change
on the Schedules page would be: its owner, or someone who decides approvals.
Anyone else gets a failed run that says why, and the schedule is left as it
was.

### What self-service is used for

**Insights**, from Self-service for whoever holds `audit.view`,
reads it all from the runs the hub keeps, over the last 7, 30, or 90 days:
every action with its runs, the people who ran it, how many failed, were
tried again, ran in batches or on schedules, how long they took, and when it
last ran, so an action nobody uses shows; who runs the most; each action's
batches, how many, how big, how long; and each runner on an average day,
hour by hour, with the runner time its runs took, how long they waited for
it, and what approved schedules add. `GET /v1/action-insights?days=30`.

The metrics `orrery.action.runs`, `orrery.action.run.duration`,
`orrery.runner.queued`, `orrery.runner.running`, and `orrery.runner.width`
(README, Metrics) carry the same to a dashboard, to size and scale what
runs the runners.

### What a run is for

A change can look right and still belong to work that should not go on. So
an ask says what it is for (ORC-1032), beside what it changes:

```json
{
  "entity": { "blueprint": "k8s_workload", "key": "shop/orders" },
  "inputs": {},
  "work": ["SHOP-12"],
  "why": "The orders queue must exist before the page can read from it."
}
```

- `work` names the work, each by its short name, its key, its id, or its
  address. `why` is one sentence for whoever approves. Both are the asker's
  words: they are no part of the change statement, and they never decide who
  approves a run or whether it waits.
- `POST /v1/actions/{id}/run`, `POST /v1/change-sets`, and a job's `ask`
  take both. The `run_action` tool takes both, and `propose_changes` takes
  `work` beside its note.
- A run a job asks for carries the work and the why of the job's own run,
  and a run that `revises` another carries that one's, unless the ask says
  its own. So what a plan was asked for, its apply is asked for too.
- A run is never refused for them. Each run keeps at most 20 names, and a
  `why` of 500 characters; what is longer is cut.

An admin says which blueprint holds the estate's work, and where each thing
shown of it is kept:

```bash
curl -fsS -X PUT "$ORRERY_URL/v1/access/work" -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"blueprint":"work_item","key":"default/{name}","state":"state","url":"url","partOf":["epic","parent"],"decidedIn":["decisions"]}'
```

`key` says how a short name becomes a key. `state` and `url` name fields.
The first relation of `partOf` that holds something says what the work is
part of, and each of `decidedIn` what decided it. The run page and the page
of a change set then carry one slim line under their title: why it was asked,
and a link to the work. It opens to how the work stands, what it is part of,
and what decided it, each name a link. The hub
looks the names up as the page is read, as its reader, so the line is never
out of date and never shows work the reader may not see. A run that states
a change, or that an agent asked for, says `No work named` when it names
none, and one whose names the reader finds nothing for, `Work not found`. `GET /v1/action-runs/{id}` gives the same as `workFound`. With no work
blueprint, the line holds only the words that were sent.

### Explain with Sprout

A run that waits with a plan can carry a second line, `Explain with Sprout`.
One press tells the change in plain words: the story behind it, what it does,
what goes away, and what a yes and a no each lead to. It recommends neither.
The changes on the page stay the record of what runs.

Sprout is Vantage's. The hub asks the estate's Vantage for the words as the
person who reads the page, and tells it only what that page shows them: the
plan with each thing's own text and ids left out, why it was asked, who
asked, and the names of the work. Vantage adds the story of the work as that
person may see it there, writes the words, and keeps them until the change or
the work moves, so a second reader waits for nothing.

It is on when `AUTH_DELEGATES` names a delegate called `vantage` that lists
Vantage's approvals address:

```json
{ "vantage": { "scope": "api://vantage/access_as_user", "urls": ["https://vantage.example.org/api/v1/approvals/"] } }
```

A person Vantage does not open Sprout to sees no line. With no such delegate
nobody does. When Vantage does not answer, the panel says so and offers `Try
again`, and the run is read and decided as before.

- `POST /v1/action-runs/{id}/explain` with `{"press": true}` answers the
  words, or `ask`, the write under way. Without `press` it answers only words
  that still hold, and has none written.
- `GET /v1/action-runs/{id}/explain/{ask}` answers how that write stands.

### Sprout beside the page

With `VANTAGE_URL` set, a person whom Vantage opens Sprout to has a Sprout
button in the rail, and at the top of a phone. It opens Vantage's own chat in
a panel beside the page, with the same conversations they have everywhere.
Each page tells Sprout what it shows and which words are selected, and Sprout
reads the rest as that person. `Ask Sprout` on a thing or a run, and `Ask
Sprout more` under an explanation, open the one chat that person has on it.

Sprout may take the person to a thing, a list with its conditions, or a form
filled in. A form's address holds what it fills:

```text
/actions/<id>?entity=<blueprint>:<key>&input.<name>=<value>
/inventory/<blueprint>?q=<words>&filter=[{"field":"team","op":"eq","value":"shop"}]
```

It fills a form in and stops. The person reads it and presses `Run`, and the
run is theirs, judged as any run they ask for. Nothing the panel sends runs,
approves, or changes anything. With Vantage down, the panel says so and every
page works as before. The wall screen, a print, and a page seen as someone
else have no Sprout.

### A form inside a chat

With `VANTAGE_URL` set, Vantage may show an action's form in a card of its
chat. The form is the hub's own page in a frame, so it has every kind of input
the action has, and the run is the person's own: asked by their sign-in, held
to what they may run, and approved there when they may approve it.

| Page | Shows |
|---|---|
| `/embed/actions/<id>` | The action's form, then the run it asked for |
| `/embed/runs/<id>` | A run as it stands |
| `/embed/signed-in` | Where a sign-in opened from a card ends |

`?look=dark` or `?look=light` says which look it wears. Only the hub at
`VANTAGE_URL` may frame one, and opened on its own it goes to the ordinary
page. The two talk in messages, in the form `src/shared/embed.ts` holds:

- The frame says it is ready, and waits for a `fill`. The first is what the
  form starts from; each later one is put in while the form is open, and an
  input sent as null is emptied. What fills a form is never in its address.
- It says what the form holds and what is still missing, each time that moves,
  then the run it asked for and each state of it, or the schedule, or that the
  person discarded it.
- Nothing from outside submits, approves, starts, or withdraws. Each is a
  button in the frame that the person presses.

An answer marked `secret` is shown in the frame, in that page alone. It is in
no message, so neither the chat nor an agent in it is given one.

### Approvals as records

An estate that keeps one inbox of every approval its systems hold names the
blueprint it keeps them in under Access (`PUT /v1/access/approvals` with
`{ "blueprint": "it_approval" }`, an admin's). From then on the hub writes
its own approvals there, as the source `hub`: each run that waits for
someone to decide it, and each schedule that waits for approval, under the
key `orrery/run/<id>` or `orrery/schedule/<id>`, and keeps the record as the
run or schedule stands, from the activity log, as each one changes (a pass
every half minute catches what a stopped hub never wrote). The
rounds of one ask (each run that `revises` another) are one record, under
the key of its first round, as its newest round stands: one pending item an
ask, however many rounds it takes, titled `(round <n>)` from the second
round on. Deciding the record decides its newest round.

A record carries only what its blueprint declares of `source` (`orrery`),
`kind` (`action run`, `change set`, `schedule`, or `held entry`), `decision` (`pending`, `approved`,
`declined`, or `expired`; the blueprint must have this one), `reason`,
`requested_by`, `requested_at`, `decided_by`, `decided_at`, `decision_note`,
`round` (which round of its ask it shows, from 1), and `url` (the newest
round's page), and of the relations `requester` and `approvers` to the person
blueprint. `approvers` names everyone who may decide the run or schedule
while it waits, as its Approve button judges them: the people a rule names,
whoever holds `actions.approve`, and admins; for a run held for its asker's
own approval, the asker alone. Who that is is judged again for every
pending record when it may have moved: an action's definition, a role, a
person enrolled, changed, or removed, the access policy, and the approvals
setting. `decision_note` is what its decider wrote.
`reason` says each input the run was asked with, in full, in the order the
action declares them, so a plan a product asked about is read in the record
as well as on the run's page; a `planned` input reads as its counts in
words. `reason_parts`, an `array` field, says the same part by part, for a
portal that draws each part as its own: `{ "title", "value" }` for an input
of one line, `{ "title", "text" }` for a value of several lines kept as
given, `{ "title", "planned" }` for what a run plans to change, thing by
thing, in the shape of a `planned` input, and a plain string for a line of
its own, such as what a run adds to or removes from a list. A
record that should link to another record the asking product writes, such
as a change request, links by a relation rule on the run's address: the
product keeps the run's page in a field of its own record, and the rule
matches `target.<field> == source.url`. A person is linked only when
their record exists, so a run a machine asked for names no requester. The
entity a run or schedule acts on is linked too, through the one other
relation of the blueprint whose target is that entity's blueprint: declare
`service: { target: sw_service }` and an approval of a run on a service
links it, so the approval's team and program can be inherited through it.
None, or more than one, links nothing. An ownership path such as `{ as:
approver, path: <-it_approval:approvers }` and an `owners` rule on the
blueprint open each record to the people it names, and no other.

The rail shows, beside the approvals blueprint, how many of its pending
records name the reader among their `approvers`, of every system that writes
there, and beside Self-service how many runs and schedules wait for them.
`GET /v1/mine/approvals` answers the first: `{ blueprint, waiting }`.
With `?rows=<n>` it also lists the newest of them, each with the row
actions the reader may run on it and the inputs each asks. A portal that
shows a person their approvals reads it with `?for=<address>` and a token
that holds `actions.list`, judged as that person, and decides one by running
its action with `for` and a token that holds `actions.ask`. A decision the
hub takes only from the person's own sign-in is refused that way, and says
where to make it. The list says so first: such an action carries
`ownSignIn: true` (an action made as a person), so the portal draws it as a
link to the record's `url` in place of a button. Approving never does: a yes
lends the run nothing of the approver's.

A portal keeps what it read and asks again when the hub says it changed
(Orchard decision 1013). With `APPROVALS_EVENTS` set, each write to a record
of the approvals blueprint is told, a few seconds later, to each product
the setting names: a CloudEvent `orrery.approvals.changed` with data
`{ "people": [<address>, ...] }`, the people the records name as
`approvers` and the people a write took off a record's `approvers` (a
decided record names none, so its approvers learn it left their list),
POSTed to the product's event door with an app token the
pod's workload identity gets for the product's scope. The event says
whose list to read again, never what is on it, so the portal still reads
`GET /v1/mine/approvals?for=` for each person it names.

An action with the `decide` backend decides the run or schedule a record
stands for:

```yaml
id: approve_in_inbox
blueprint: it_approval
where: { field: source, op: eq, value: orrery }
listed: false                                   # run from the record, never from Self-service
backend: { type: decide, verdict: approve }    # or decline, with note: "{{ inputs.why }}"
```

It decides as the person who ran it, judged as their own decision on the run
or schedule would be: someone who may not decide it gets a failed run that
says why, and the run or schedule is left as it was.

A run whose action asks its approver for values (An input whoever approves
gives) is approved from its record the same way. The record's `reason` ends
`Whoever approves gives: <title> (required), ...` while the run waits for
them, `GET /v1/mine/approvals?rows=` lists those inputs on the Approve
action, first, beside the action's own, and the `decide` backend hands
their values to the run as its approve call would. A required one left out
of the yes that lets the run start refuses the press with 400, naming it,
and the run keeps waiting.

A held entity that waits to be vetted (ORY-2005, `holds` in the access
policy) is an approval too: the hub writes it under the key
`orrery/hold/<blueprint>:<key>` (the entity's id, URL-encoded), with
`kind` `held entry`, `requested_by` the source that owns it, and
`approvers` everyone who may release it: admins, and the people of its
vetting audience who hold `access.values`. It is `pending` while it waits,
`approved` once released (`decided_by` who released it, `decision_note` to
whom), and `expired` when the entity goes or its blueprint is no longer held.
The entity is linked as a run's is. Approving the record with a `decide`
action releases it as the person who ran it, judged as their release on the
Access page would be: to everyone its blueprint lets in, or, with `to` on
the backend, to the audiences it renders (a list, or names split by
commas). Nothing declines a held entity, so an action that declines is not
open on its record. A hold that waited before the hub wrote holds is
written on the next pass.

```yaml
id: release_in_inbox
blueprint: it_approval
where: { field: kind, op: eq, value: held entry }
listed: false
inputs: { to: { type: enum, values: [platform, readers], many: true } }
backend: { type: decide, verdict: approve, to: "{{ inputs.to }}" }
``` A record of another
system's is decided by an action of that system's, which is a row action
too: `listed: false`.

#### When a run ends

A product that tracks work waiting on a run, such as an item in a hub that
waits on an approval or an apply here, hears when the run ended and reads
it then (Orchard decision 1019). With `RUN_EVENTS` set, each run that ends
is told, a few seconds later, to each product the setting names: a
CloudEvent `orrery.runs.ended` with data `{ "runs": [<run id>, ...] }`,
POSTed to the product's event door with the same kind of app token
`APPROVALS_EVENTS` uses, a thousand runs to an event at most. A run ends
when it succeeds, fails, ends unknown, is declined, is cancelled or
withdrawn, or is sent back. The event names every run that ended, and
says nothing of how. A product that does not take it keeps the hub's mark
where it is, and the next pass sends again.

The product reads each run it waits on with its own token, as the person
it reads for: `GET /v1/action-runs/{id}?for=<address>`, with a token that
holds `actions.list`. The answer is the run as that person may see it:
`state`, `summary`, `note` (why it was declined or sent back), `link`, and
`url`, its page on the hub: hand out that one, and never put an address
together from the id. A run that person may not see
answers `404`, as an unknown one does. The event is only a hint: a product
keeps a timed read of the runs it still waits on, for an event it missed.

#### When an entity changes

A product that waits on one fact of a thing in the catalog, such as a step
in a hub that is done when a workload reads healthy, hears when the thing
changed and reads it then (Orchard decisions 1008 and 1019). With
`ENTITY_EVENTS` set, each entity that changes is told, a few seconds
later, to each product the setting names: a CloudEvent
`orrery.entities.changed` with data
`{ "entities": ["<blueprint>/<key>", ...] }`, POSTed to the product's
event door with the same kind of app token `APPROVALS_EVENTS` uses, a
thousand entities to an event at most. An entity changes when it is made,
written, deleted, restored, merged into another, found missing by its
source, or shown a new light. The event names every entity that changed,
and says nothing of what changed. The first pass of a hub starts at the
newest row of the activity log, so a product is never told of everything
the hub held before the setting was there. A product that does not take
the event keeps the hub's mark where it is, and the next pass sends again.

The product reads each entity it waits on with its own token, as the
person it reads for: `GET /v1/entities/{blueprint}/{key}?for=<address>`,
with a token that holds `catalog.read`. The answer is the entity as that
person may see it. The event is only a hint: a product keeps a timed read
of what it still waits on, for an event it missed.

#### A member's approvals

A member of the suite that holds approvals of its own, such as Vantage's
steward items, offers them to the inbox with one grant (ORY-2004). An admin
gives its source `approvals: true` (`PUT /v1/sources/{id}`). From then on the
member:

- writes its records into the approvals blueprint Access names, beside the
  blueprints its source is registered for, with its own `source`, `kind`,
  `reason`, and `url`, and `requester` and `approvers` keyed as the person
  blueprint keys people. Its snapshot owns them: a record it no longer sends
  goes missing and waits for nobody;
- declares row actions on that blueprint, and on no other unless its source
  also holds `actions`. The hub opens each to the people its record names in
  `approvers` (a rule `{ where: { relation: approvers, target: "@me" } }`,
  unless an admin set other access), marks it `people: true`, and keeps it
  off Self-service, but for whoever manages actions and shows the hidden ones,
  with no way to run it there. The member's own offer never says who runs it.

The member's action calls its decide endpoint with `onBehalf`, so pressing
Approve or Decline on a record calls the member as the person who pressed,
and the member decides by its own rules. The run's answer is the outcome, and
the member's next push moves the record. Someone the record does not name is
refused as on anything the action does not run on, and their agent is
refused it.

What an estate configures, once:

- The approvals blueprint under Access, with `decision`, and the relations
  `requester` and `approvers` to the person blueprint. Without `approvers`
  the member's actions are refused at the save: nobody could run them.
- The member's source, registered for the member's own kinds, with the
  `approvals` grant, and a source token the member keeps as its push setting.
- A delegate in `AUTH_DELEGATES` for the member's decide address, with the
  scope the member takes, such as
  `{"vantage": {"scope": "api://vantage/.default", "urls": ["https://vantage.example.com/api/v1/approvals/decide"]}}`,
  and the hub's app given that delegated permission at the issuer. The member
  names the same delegate in its own setting (Vantage: `CATALOG_PUSH`'s
  `approvals.delegate`), so its actions say `onBehalf: <delegate>`.

### Keeping runs

A run's pictures are kept apart from it, so a list of runs or a batch's grid
never reads them; the run names them, and each is read alone at `GET
/v1/action-runs/{run}/outputs/{name}`. The hub lets go of pictures older than
`RUN_IMAGE_DAYS` (30 by default) and of runs that ended longer ago than
`RUN_KEEP_DAYS` (365), with any batch none of whose runs are left, once an
hour, a few thousand rows at a time.

Runs are also a source on the **Query** page, **Action runs**: filtered on
their own columns (action, who asked, what they ran on, state, when asked,
started, and finished, seconds, tries, batch, schedule, who decided, summary)
and exported like any query. Each reader reads the runs the runs list shows
them: their own, those they decide or decided, those of actions they may run,
and every run for whoever manages actions.

## Telling people about runs

With `DISPATCH_URL` and `DISPATCH_TOKEN` set, the hub tells a dispatch desk
about every run, as one event each: `action.requested` when a run is asked
for and goes ahead, `action.awaiting_approval` when it waits,
`action.approved`, `action.declined`, `action.returned`,
`action.cancelled`, `action.ready` when it waits for its asker to start it,
and `action.succeeded` or `action.failed` when it ends. A batch is told as one: `action.batched` when it is asked, and
`action.batch_succeeded` or `action.batch_failed` (some of its runs failed)
when its last run ends. A schedule adds `schedule.awaiting_approval`,
`schedule.approved`, `schedule.declined`, `schedule.failed` (a firing that
asked nothing), and `schedule.paused`. A report's publish adds
`report.published`, a `notify` for its recipients, with what the edition says
in a line, its headline numbers, and links to read and forward it (Reports,
above). A tool's run (Tools, below) is told to nobody.

The hub also declares those kinds to the desk (`PUT /v1/kinds`), each with
a title, a sentence, and its weight, so each person can choose on the desk
how they hear of each kind. It declares them when it starts forwarding and
asks again on the next pass when the desk did not take them. Every event is
sent with its kind's weight: what worked, and what only says something was
asked, is a `notice`, which lands in a person's list on the desk and sends
nothing unless they choose a way for it; what failed or waits for someone is
a `notify`, which reaches them.

Who hears of what is decided in two places, each owning one question:

- The hub decides which events are for whom: the rules below, and a
  schedule's **Tell me**, which says which of its results are worth its
  people's attention.
- Each person decides on the desk how they hear of each kind, or not at all
  but in their list. The profile menu links there (`DISPATCH_PUBLIC_URL`).

The hub names the people an event is for, and the desk reaches each the way
they chose:

- A run that waits is for the people a rule lets decide it. An admin's
  override and `actions.approve` name nobody, since they would name the
  same people for every run. When no rule names anyone, or more than twenty
  people are named, it is for the desk group in `DISPATCH_APPROVERS_GROUP`;
  with no group set it is for nobody by name.
- Approved, declined, sent back, cancelled, and ended are for whoever
  asked, unless they did it themselves.
- A scheduled run's or batch's end is for the schedule's owner and the
  people it names, only when its **Tell me** asks for that result. A
  firing that asked nothing is for them always.
- A run that goes ahead without approval is for nobody by name.

Besides those people, dispatch's subscriptions send each event to the
channels that want it, such as a program's Teams channel for anything about
that program's services.

A run that has waited for `DISPATCH_REMIND_HOURS` (default 24; 0 turns it
off) is told to its deciders once more, as `action.awaiting_approval` under
the key `remind:<run id>`, and never again.

`DISPATCH_PUBLIC_URL` is the desk's address for people. With it set, the
profile menu links each person to the page where they choose how they are
told.

Each event carries:

- a title a person reads at a glance, such as "Restart a service on
  shop-api-prod waits for approval";
- the entity the run is on, so a subscription anchored on a program takes
  the runs on its app services;
- facts: the action, the entity under its blueprint's title, who asked,
  each input (an entity input by its title), and who decided;
- labels a subscription can match: `action`, `blueprint`, `state`,
  `schedule` (the schedule's id, on what a schedule ran), and each input
  whose value is a plain value, such as `tier=Prod`. A subscription that
  matches `schedule` to an empty value takes only what people ran by hand;
- a link to the run, where whoever may approve it approves it. Anyone else
  who follows it sees the run, or nothing, as the run's own access says.
- a `brief`: what it says in parts the desk draws for each medium, so a
  mail and a Teams card show it laid out. The hub fills the parts and never
  says how they look. A run that waits with a plan (a `planned` input) says
  what is done and to what, the plan in one sentence, where it lands and
  whether people use it there, who asked and by when to decide, why it is
  asked, each change in the groups its page shows, riskiest first, and the
  titled parts of its Markdown. Things changed alike are one line. What
  ended says how it went. Anything else is drawn from the title, text, and
  facts, which every event still carries for a phone, a webhook, and a desk
  that takes no brief;
- on a run that waits, `actions`: the hub's own approve and decline calls.
  A channel that can act, such as the desk's Teams bot, shows them as
  buttons. Whoever clicks one signs in as themselves and calls the hub with
  their own token (`AUTH_API_SCOPE` in the README), so the hub decides
  exactly as on the run's page: someone who may not decide it is refused.

A value that is only a digest is left out of the facts, a plan is said in its
sentence, and Markdown in its words.

A run that states a change (A change statement, above) and carries no plan is
asked with the statement in words: the event's text says each effect and each part nobody
could name, and its facts say the change's key and where it runs. The change
itself reaches the desk as its change events (A change statement, above),
never as a notice.

A pass reads the activity log the way the Annals forwarder does, keyed
`change:<id>`, so a desk that is down loses nothing and a row sent twice is
one event.

## Who may run an action on what

`grants` and `audiences` let a person run an action on everything it runs
on. `rules` say who may run it on which entity. A rule holds up to three
parts, and every part it gives must hold:

- **Who they are**: `audiences` and `grants`, as above: any one of them is
  enough. `require` narrows that with grants that must all hold, such as a
  program's team and one of the teams that do the work:
  `grants: [{ path: teams, values: [frontend, backend, qa] }]`,
  `require: [{ path: teams, values: [shop] }]`. A rule with none of them
  lets in anyone signed in, so the other parts decide.
- **What they are to the entity**: `owns`. `true` takes what is theirs in any
  way; a list of roles takes what they are those to. The roles are the `as`
  of the person setting's ownership paths (README, What is yours), so the
  catalog's own ownership decides it: a developer of the program that owns
  an app service, the QA owner of a program, an owner by name.
- **What the entity is**: `where`, the search filter, such as an environment.

A rule may also name people it never lets in, by sign-in address:
`except: [dana@example.org]`. That is a team but for one of its members.
Another rule may still let that person in.

`owns: [self]` lets a person in on their own person entity: the one the
person setting finds for whoever signs in. It counts only where a rule names
it: `owns: true` takes what is theirs by an ownership path, never their own
person entity. An admin is still let in on every entity; an action that must
run on the caller alone, an admin included, says `self: true` (An action on
yourself, below).

```yaml
access:
  rules:
    - { owns: [self] }             # each person on their own person entity
```

`@me` and the day names (`@today`, `@yesterday`, `@tomorrow`, `@now`) are
read for whoever asks in an action's own `where` and in each rule's, as in
any filter: `@me` as a field's value is their sign-in address, and as a
relation's target or `relatedTo` their own person entity. A filter that
names their own entity takes nothing for someone the catalog holds no person
for.

```yaml
- id: reset_my_laptop
  title: Reset my laptop
  blueprint: laptop
  where: { relation: holder, target: "@me" }   # the laptops whose holder is you, for an admin too
  access: { everyone: true }
```

A rule with `approval: true` holds the runs it lets in for approval, until
someone a rule lets in there without approval, or a holder of
`actions.approve`, approves it. `approval: self` holds them until the person
who asked approves their own, and nobody else decides them. Where more than one rule lets a person in on
an entity, the one without approval wins, then `self`, then `true`. An entity the action's own `where` leaves out is never offered,
whatever the rules say.

```yaml
- id: restart_shop_service
  title: Restart a shop service
  blueprint: [app_service, function_app, virtual_machine]
  where: { relation: program, target: program:shop }
  inputs:
    environment: { type: entity, blueprint: environment, narrows: environment, required: true }
  backend: { type: runner, runner: platform-runner, command: [restart, "{{ entity.blueprint }}", "{{ entity.fields.azure_id }}"] }
  access:
    rules:
      # Developers restart what their program owns, anywhere. A restart touches only their app.
      - { audiences: [digital_development], owns: [developer] }
      # QA restarts the program's app services in test.
      - { audiences: [digital_quality], owns: [qa], where: { relation: environment, target: environment:test } }
      # The program's project manager restarts production once one of its developers approves.
      - { owns: [program], where: { relation: environment, target: environment:production }, approval: true }
```

The hub works out, for each person and action, the entities its rules let
them run it on, and keeps that answer until something in the hub changes.
Every surface reads that one answer:

- The form's pick of what it runs on offers only those, narrowed by the
  inputs asked before it, and says which wait for approval. The hub
  searches them as the person types and sends the first page, so a pick
  over thousands of entities reads and sends only that page.
- `GET /v1/actions/{id}/targets?narrow={"environment":"environment:test"}`
  answers the same list: `{entities, approval}`. Add `q=<text>` to keep the
  targets that hold the text, `of=<blueprint:key>` to ask after one, or
  `limit=<n>` (at most 50), and it answers one page in title order with
  `total`, the count of every match.
- Each row of a grid block, and each entity page, carries `actions`: the
  ids the reader may run there. The entity page and the side panel show
  those as buttons, and an action is a column of buttons in its blueprints'
  grids, hidden until someone with `views.arrange` shows it.
- A run on anything else is refused the way a run on an entity that does not
  exist is, and recorded as `access.refused`, so a refusal tells nobody what
  exists.
- `list_actions` with `entity` lists the actions an agent may run on it.

**What the rules read is guarded.** A rule is only as good as the values it
reads. Every field and relation an action's `where` or a rule's `where` reads
on what it runs on, every relation the ownership paths a rule or an action's
`access.home` asks for follow, and what fills each of those (the paths and conditions a relation
inherits by, the field a relation rule matches on, the path of a mirror or
an aggregation, the fields a calculation names), and every field a `job`
backend's `template` reads on what it runs on (One action for many
identities, below), take changes by hand only
from an admin or a holder of `access.values`. A source writes them only on
an entity it owns, and git always may. Otherwise a person could move a
production service into test, or put their team on a program, and widen
their own reach. A guarded value says why on hover and opens no editor. The
Security page lists every value set by hand on one of them, to keep or clear.

**The backend acts as a machine.** A run hands the backend the entity it is
on; the backend acts with its own identity, never the person's. Give that
identity only what the actions need, such as restart and nothing else, on
the scope the actions cover, and lock in the pusher the field that names the
resource (`overridable: false`), so nobody points a row at another resource.
A `runner` backend takes its jobs from the hub over the machine port, so
nobody can start one any other way.

### An action on yourself

`self: true` runs the action on the caller's own person alone: the entity
the person setting finds for whoever signs in. It binds everyone, an admin
too, the way the action's `where` does, so the action shows on the caller's
own person page and on nobody else's, and a run asked for on another person
is refused as a run on nothing is. Someone the catalog holds no person for
runs it on nothing. Who may run it there is still its `access`:
`access: { everyone: true }` lets every person act on themselves. The action
runs on the blueprint the estate says a person is; one that names another, or
asks for a `batch`, is refused when it is saved.

```yaml
- id: allow_my_network
  title: Allow my network
  blueprint: person
  self: true
  access: { everyone: true }
  inputs:
    address: { type: string, required: true, default: "{{ by.address }}" }
  backend: { type: webhook, url: https://ops.example.org/hooks/allow }
```

### Delegating an action per entity

A grant says who may run an action; its `where` says which entities it runs
on. Together they delegate one action to one team for some entities only:
the entities name the teams in a field, and each delegated team has its own
action that runs where the field names it.

```yaml
- id: assign_application_service_desk
  title: Give someone an application (service desk)
  blueprint: it_application
  where: { field: assign_teams, op: contains, value: service-desk }
  access: { grants: [{ path: teams, values: [service-desk] }] }
  # inputs and backend as in Granting access in Entra, below
```

The hub applies `where` again when a run starts, so a run asked for on an
entity the filter does not take is refused, whatever the caller sent; an
entity input's `where` is applied again the same way. Access is decided from
every such field, so it is guarded without a mark: a person changes one only
as an admin or with `access.values`, and a source only on an entity it owns,
in either write mode. Every field or relation a grant's path reads, and every
field an admin marked, is guarded the same way, and a `record` backend never
writes one on any entity. Only the source that owns the entity, a git source,
or an admin does.

## Tools

A tool is a command an agent calls and reads the answer of: show how an app
is set up, read the last errors, restart a worker. It is an action with a
`tool` block. It has no form, no approval, and no access rule of its own;
who may call it is decided by its **tier**, and its command runs on a runner
with that runner's key. So a product lends an agent a tool, never a key.

A read tool with a `dataset` block is a **dataset**: one table a saved query
reads beside the catalog (docs/modelling.md, Datasets). It is the one tool
with `access` of its own, which says who may read it in a query. It is
called with no inputs, so each input takes a default or is not required.
The one exception is a dataset that declares `range`: it is called with the
time range a query reads, as the string inputs `from`, `to` (ISO times),
and `step` (a duration such as `5m`), which it must declare.

```yaml
- id: shop_app_show
  title: Show an app
  description: How one app of the shop is set up and whether it runs.
  blueprint: repository
  inputs:
    app: { type: string, required: true }
  backend: { type: runner, runner: shop-test-reader, command: [az, webapp, show, --name, "{{ inputs.app }}"], timeout: 30s }
  tool: { tier: read, from: "repository:shop-api" }
```

**Tiers.** `read` looks at how a thing is set up and how it runs. `data`
reads what it holds. `act` changes it. A tool has one tier.

**Who holds a tier.** An action's `access.tiers` are the tiers that come
with it: whoever may ask for that action on an entity holds those tiers
there. An admin holds every tier, and a machine access token with
`tools.read` holds `read` everywhere.

```yaml
access:
  rules: [{ owns: [developer] }]
  tiers: [read]        # a developer of the repository reads what its tools show
```

A run may ask for more than its action carries, with `tiers` on the request.
Such a run always waits, whatever its rule says, and only someone who holds
every tier it asks for on that entity approves it: nobody grants what they do
not hold. Approved, the run holds those tiers until it ends.

**Which runner runs it.** A runner lends its key only as its own rule says.
An admin sets that rule on the runner's source, as `serves`:

```yaml
serves:
  tiers: [read]                    # the tiers a tool on this runner may have
  sources: [desk-tools]            # sources that may put a tool on it with their own token; none: only an admin and git
  on:                              # where a tool on it may be declared from
    blueprint: repository
    where: { relation: program, target: "program:shop" }
```

A runner with no `serves` runs no tool. A tool names the entity it was
declared from in `tool.from`, such as the repository whose file holds it,
and the runner takes it only when that entity is one its `on` takes. So one
runner holds one key for one program at one tier, and no other program's
repository can put a command on it. The hub checks the rule when the tool is
saved, when it is listed, and again on every call. A runner with no `on`
serves tools of no entity, which only an admin or a `tools.read` token
calls.

Only an admin's save, a git file, or a source the runner names defines or
changes a tool. A holder of `actions.manage` does not: a tool's command is
whatever its definition says, run with the runner's key.

**Calling one.**

```
GET  /v1/tools?entity=repository:shop-api
POST /v1/tools/shop_app_show/call
{ "entity": { "blueprint": "repository", "key": "shop-api" }, "inputs": { "app": "shop-api-test" } }
```

The list answers the tools the caller holds the tier for on that entity,
each with its `tier` and `inputs`. The call queues the job, waits for the
runner, and answers on the same call:

```json
{ "run": "…", "state": "succeeded", "summary": "exit 0", "text": "…what the command wrote to stdout…", "truncated": false, "outputs": {} }
```

- A call waits as long as the tool's `timeout`. A tool no runner took in
  that time is cancelled, so nothing runs after its caller stopped waiting.
- `text` is at most 64 KB, its head kept, with `truncated: true` beyond
  that. A run holds at most 256 KB of what a tool printed.
- `text` is stdout alone. What the tool wrote to stderr stays in its run's
  log, marked `stderr`, for whoever reads the run, and is never in `text`.
- Every call is a run, with an `action.requested` and an `action.finished`
  activity row that carry `tool: <tier>`, so Annals holds each look and
  each change. Tool runs stay out of the run lists people read; `GET
  /v1/action-runs?tools=true` includes them.
- A caller who lacks the tier is refused with 403, and the refusal is
  recorded.

**Lending a tool to a person's request.** A product whose agent works a
person's request calls the tool in that person's name, with `as`, on the
machine port, with a machine access token whose role holds `tools.lend`:

```json
{ "entity": { "blueprint": "repository", "key": "shop-api" }, "inputs": { "app": "shop-api-test" },
  "as": { "person": "ada@example.org", "action": "change_developer", "entity": { "blueprint": "repository", "key": "shop-api" }, "run": "…" } }
```

- The tiers are worked out on every call, from what the hub holds now: the
  tiers of the action the person asked in, if they may still ask for it on
  that entity, plus the tiers `run` was granted, while that run is theirs,
  of that action, on that entity, and still `queued` or `running`. There is
  no token to steal and nothing to expire: when the run ends, or the person
  leaves the team, the next call is refused.
- A tier the person holds through some other action is not lent. The
  request stays in its lane.
- The call reaches only the entity the request is on.
- With the `act` tier, the product may also ask for a plain action through
  the same door, and the hub judges that as the person's own request.
- The run names the person, and `detail.via` names the product.
- `GET /v1/tools?entity=…&for=<person>&action=<action>[&run=<id>]` lists
  what such a call may reach.

**Lending a tool to a product's own agent.** An agent a product runs for
nobody, such as a scheduled job that works for a whole team, has no person
to lend to. The product names the agent in `as` in place of the person:

```json
{ "entity": { "blueprint": "repository", "key": "shop-api" }, "inputs": { "app": "shop-api-test" },
  "as": { "agent": "cost-review", "action": "shop_agent_cost_review", "entity": { "blueprint": "repository", "key": "shop-api" } } }
```

- The call is the product's own, named for its agent: the run's `by` is
  the product's token and its `agent` the name given, and nothing is
  written in any person's name.
- It holds the tiers of `action` while the product may ask for that action
  on that entity, worked out on every call: an admin lets the agent in by
  naming the product's token in the action's access, as a grant, and takes
  it away the same way. It holds no run's tiers, so `run` is refused
  beside `agent`.
- As with a person's request, the call reaches only the entity named, and
  a tier the product holds through some other action is not lent.
- `GET /v1/tools?entity=…&agent=<name>&action=<action>` lists what such a
  call may reach.

## Links that open a form filled in

`/actions/{id}?entity=<blueprint>:<key>&input.<name>=<value>` opens the
action's form on that entity with those inputs filled in. A many input takes
`input.<name>` more than once; a number or a boolean is typed as the input
is. An entity, the action's or an input's, may be named by its bare key when
the key holds no colon, and so may a person: `?entity=it_application:jira` and `?entity=jira` open
the same form. Nothing runs until the person presses Run, and the hub checks
every value as it would a typed one. A portal links to a request this way:
`/actions/request_app_access?entity=it_application:jira`.

## Requests and approvals

A yes is for what was asked. When an action's backend, or what it writes back,
changes while a run of it waits, or after its yes and before it starts, the run
is called off and has to be asked again. Only an admin changes whether an
action that is there asks for approval, how many approve it, whether its asker
may, and whether the judge is asked; a source's release changes its own.

The requests below are about applications. An application (`it_application`,
see the modelling guide) is what people use: installed, SaaS, or hosted
here. It names the Entra apps people sign in through (`sign_in`), how a
person gets it (`access`: `open`, `direct`, `group`, or `package`), the role
a direct grant gives (`access_role`), the groups a group grant adds people
to (`access_groups`), and, marked only an admin changes, the teams that may
grant it (`assign_teams`).

`it_approval` is a record of a request someone has to decide. The Entra
pusher writes the ones Entra holds (admin consent, access packages) with
`system: entra` and the page to decide on; they leave once decided there. A
request made here is an action with a `record` backend, one per access mode,
so the request's kind follows the application. It is decided by actions on
the approval itself, so the approval's page shows its buttons and the list
of pending approvals is the one place to look.

```yaml
- id: request_app_access
  title: Ask for an application
  blueprint: it_application
  where: { field: access, op: eq, value: direct }
  inputs:
    reason: { type: string, title: Why you need it, required: true }
  backend:
    type: record
    source: access-requests
    blueprint: it_approval
    key: "orrery/{{ run.id }}"
    title: "{{ entity.title }} for {{ by.name }}"
    fields:
      decision: pending
      kind: app_access
      system: orrery
      reason: "{{ inputs.reason }}"
      requested_by: "{{ by.name }}"
      requested_at: "{{ run.at }}"
    relations: { application: "{{ entity.key }}" }
  access: { everyone: true }

- id: request_group_access
  title: Ask for an application
  blueprint: it_application
  where: { field: access, op: eq, value: group }
  inputs:
    reason: { type: string, title: Why you need it, required: true }
  backend:
    type: record
    source: access-requests
    blueprint: it_approval
    key: "orrery/{{ run.id }}"
    title: "{{ entity.title }} for {{ by.name }}"
    fields:
      decision: pending
      kind: group_access
      system: orrery
      reason: "{{ inputs.reason }}"
      requested_by: "{{ by.name }}"
      requested_at: "{{ run.at }}"
    relations: { application: "{{ entity.key }}" }
  access: { everyone: true }

- id: decline_access
  title: Decline
  blueprint: it_approval
  where: { field: decision, op: eq, value: pending }
  inputs:
    note: { type: string, title: Why, required: true }
  backend:
    type: record
    source: access-requests
    blueprint: it_approval
    key: "{{ entity.key }}"
    mode: enrich
    fields: { decision: declined, decided_by: "{{ by.name }}", decided_at: "{{ run.at }}", decision_note: "{{ inputs.note }}" }
  access: { grants: [{ path: teams, values: [service-desk, platform] }] }
```

`it_approval` needs the relation `application` to `it_application`; the
`access-requests` source is registered for `it_approval`. An approve action
for a team picks the approval's application only when the application names
that team in `assign_teams`, so a team sees every approval but can grant only
its own.

## Restarting Azure resources

`cmd/azure-restart` restarts one Azure resource for a runner job: a web app, a
function app, a slot, or a virtual machine, named by its resource id. It
refuses any other kind of resource. It signs in as its own workload identity,
never with a secret, to the tenant the resource's subscription belongs to,
which it asks Azure for. So one identity serves several tenants: register a
multi-tenant app, give it a federated credential for the runner's service
account, and consent to it in each other tenant.

Azure answers an app's restart as soon as it has issued it, in about a
second, and the old worker goes on answering for a while. So an app is
restarted only once every one of its instances runs a worker process that
started after the restart was asked: it reads the app's instances and their
processes until they do, leaving out the deployment site's own. A worker
starts on an app's first request, so with `--url` it asks the app each round
too. An app whose workers it may not read is said to be issued, never
restarted. A virtual machine's restart is followed until Azure says it is done.
Then, with `--url`, it asks the app until it answers: at its health check path
when `--health` names one, which only a 2xx passes, else at its address, where
any answer below 500 does. A 401 or a 403 says only that the runner may not
reach it, and the summary says so. The restart and the answer share `--wait`
(10m). It names its steps, `Sign in`, `Restart`, and for an app `Verify`,
which is where it watches for the new worker and the answer; a virtual
machine's restart has no `Verify`, because nothing is checked after Azure says
it is done. Every step is a line in the run's log, and the summary says what came of
it and how long it took: "Restarted shop-api-test: a new worker started 29s after
the restart was asked, and its health check answered 200. 31s in all." It exits
0 when the resource restarted and, when asked, answered; 1 when it failed or did
not come back; and 2 when it was asked wrongly. The
`orrery-azure-runner` image is the runner with it.

The identity needs one custom role, and nothing else:

```json
{
  "Name": "Orrery Restarter",
  "Description": "Restarts web apps, function apps, their slots, and virtual machines, for Orrery self-service actions. Reads only the instances and processes of an app, to see a restart happen.",
  "Actions": [
    "Microsoft.Web/sites/restart/action",
    "Microsoft.Web/sites/slots/restart/action",
    "Microsoft.Web/sites/instances/read",
    "Microsoft.Web/sites/instances/processes/read",
    "Microsoft.Web/sites/slots/instances/read",
    "Microsoft.Web/sites/slots/instances/processes/read",
    "Microsoft.Compute/virtualMachines/restart/action",
    "Microsoft.Compute/locations/operations/read"
  ],
  "AssignableScopes": ["/providers/Microsoft.Management/managementGroups/<root>"]
}
```

It reads no resource's settings and lists nothing but a restarted app's
workers. The hub decides who may restart
what (Who may run an action on what); the role bounds the worst a mistake
there can do to a restart. Lock the field that holds the resource id in the
hub, so nobody points a row at another resource:

```yaml
- id: restart_service
  title: Restart a service
  blueprint: [azure_app_service, azure_compute]
  # Every app, and of the compute only the virtual machines: an app has no type.
  where: { or: [{ field: type, op: eq, value: vm }, { not: { field: type, op: exists } }] }
  inputs:
    tier: { type: enum, title: Environment, values: [Prod, Preprod, Test, Dev, RnD], narrows: env_tier, required: true }
  # An app is asked at its address and health check path once it restarted; a machine has neither, so they render empty.
  backend: { type: runner, runner: azure-restart, command: [/azure-restart, --url, "{{ entity.fields.url }}", --health, "{{ entity.fields.health_check_path }}", "{{ entity.fields.resource_id }}"], timeout: 15m }
```

## Starting Azure Container Apps jobs

`cmd/azure-job-start` starts one Azure Container Apps job for a runner job,
named by its resource id, and follows the execution it started until it
ends. It is for running a job on a schedule now, such as a pusher, instead of
waiting for its next run. It refuses anything that is not a Container Apps
job. It signs in as its own workload identity, never with a secret, to the
tenant the job's subscription belongs to, the same way `azure-restart` does.

```
azure-job-start [--wait 20m] <job resource id>
```

Azure names the execution when it takes the start; when it does not, the
newest execution that started since is the one followed. It names its steps
`Sign in`, `Start`, and `Run`. Every change of its
status is a line in the run's log, and the summary says how it ended and how
long it ran by Azure's clock: "comet-sync ran for 2m14s and succeeded." It
exits 0 when the execution succeeded; 1 when it failed, stopped, was
degraded, did not end within `--wait`, or Azure refused the start; and 2 when
it was asked wrongly. Keep the action's `timeout` longer than `--wait`. The
`orrery-azure-runner` image carries it at `/azure-job-start`.

The identity needs one custom role, and nothing else:

```json
{
  "Name": "Orrery Job Starter",
  "Description": "Starts Azure Container Apps jobs and follows their executions, for Orrery self-service actions.",
  "Actions": [
    "Microsoft.App/jobs/start/action",
    "Microsoft.App/jobs/executions/read",
    "Microsoft.App/jobs/read"
  ],
  "AssignableScopes": ["/subscriptions/<subscription>/resourceGroups/<the jobs' resource group>"]
}
```

It cannot change a job, read its secrets, or stop one. The hub decides who
may start what; the role's scope bounds which jobs a mistake there can
start. Lock the field that holds the job's id in the hub, so nobody points a
row at another job:

```yaml
- id: run_job_now
  title: Run now
  description: Run this job now instead of waiting for its schedule. The run follows it to the end.
  blueprint: orrery_source
  where: { field: job_id, op: exists }
  backend: { type: runner, runner: orrery-azure-runner, command: [/azure-job-start, "{{ entity.fields.job_id }}"], timeout: 20m }
```

## One container for each run

The `job` backend runs each run as one container of its own, on a platform
the estate runs: a Kubernetes Job, an execution of an Azure Container Apps
job, or an agent sandbox (ORY-4005). It is for work that runs long or waits
for a person. The rule
under it: work that waits for a person is never held by the thing that
asked. With `caller`, a tool that asks for an approval must also come back
and do the work, so a run approved overnight finds nothing awake to start
it. With `job`, the run's container is started the moment the run is
approved, or asked for when it needs no approval, and whoever asked may
stop and read the run later.

Three parts, each with one job:

- **The hub** holds the run, the approval, and the log. It holds no cloud
  or cluster credential, and starts nothing itself.
- **A starter** the estate runs (`cmd/job-starter`, the image
  `orrery-job-starter`) signs in to the hub as a runner source and connects
  out, as a runner does. It claims the runs that name it, starts one job
  for each from a template the estate owns, says while a job runs that it
  does, and reports how the container ended. It holds one right on its
  platform: start a job, see it, and stop it, and for an agent sandbox,
  suspend it and bring it back.
- **The job** is the container. It runs as its own identity, which the
  estate's template gives it (a service account with a workload identity,
  or a job's own managed identity). No shared runner holds that power, and
  neither does the starter.

### The definition

```yaml
backend:
  type: job
  starter: job-starter             # a source of class runner: the starter that starts the job
  template: infra-apply            # one of the starter's own templates, by name: lowercase letters, digits, - and _;
                                   # or a name the run's entity gives: One action for many identities, below
  image: "registry.example.org/infra/runner:{{ entity.fields.runner_version }}"   # rendered; required
  command: [infra, apply]          # argv, rendered; left out, the template's own command runs (optional)
  args: ["--workspace", "{{ entity.key }}"]                                       # rendered (optional)
  env: { WORKSPACE: "{{ entity.key }}", ASKED_BY: "{{ by.name }}" }               # rendered, over the template's own (optional)
ceiling: 12h                       # on the action: the longest a run may take; 7d when left out
```

`image`, `command`, `args`, and `env` are rendered over the run's scope, as
a runner's `command` and `env` are: a list as a whole argument is one
argument per item, and inside other text it is JSON (the `runner` backend,
above). An environment name is letters, digits, and `_`, and never starts
with `ORRERY_`: those are what the hub and the starter hand the job. An
image that renders to nothing fails the run before anything is started.

`template` is a name and nothing more. Where the job runs, as what, with
which resources and secrets, and which images it may run are the estate's
to say, in the starter's own config. The action asks; the starter's config
decides. So a value a caller types can never point a job at another
namespace or identity, and an image the template does not allow is refused
by the starter, with the run failed and the reason in its log. Take the
image, or its tag, from a field the estate locks, not from a free input,
where you can.

### One action for many identities

A template carries the identity its jobs run as. An estate with one
identity for each project, or each zone, has one template for each. One
action serves them all when the entity the run is on says which:

```yaml
blueprint: workspace
backend:
  type: job
  starter: job-starter
  template: "infra-apply-{{ entity.fields.infra_principal }}"   # the workspace's own field names the template
  image: registry.example.org/infra/runner:1.4.0
```

```yaml
# the blueprint
workspace:
  fields:
    infra_principal: { type: string, overridable: false }       # locked: only sources write it
```

A run on a workspace whose `infra_principal` is `network-prod` starts from
the starter's template `infra-apply-network-prod`. The starter is as it
was: it knows its templates by name, and each one still bounds its own
namespace, identity, and images.

The rule this keeps: **nobody who may run the action chooses what its job
runs as.** The estate's model decides, through the entity the run is on and
a field no caller writes. The hub holds that in four ways.

**The template reads the entity's own fields and nothing else.** Every
`{{ }}` in it is `entity.fields.<name>`. The save is refused for `inputs`,
which whoever asks chooses, for `by`, which is whoever asks, and for
anything else: the entity's key, title, or relations, the run, another
field's inside. An action on no blueprint has no entity to read, and is
refused too.

**Each field it reads is locked.** On every blueprint the action runs on,
the field is a `string` or an `enum` holding one value, a source stores it
(never a calculation, a mirror, an aggregation, or a trend), and it says
`overridable: false`. That is the lock the README describes (Locked
fields): only sources write it, and nobody sets or changes it by hand, an
admin included. The save is refused otherwise, saying which field and why. For
an `enum`, every value it allows must be fit for a name.

**The hub holds the field as a value access is decided from**, from the
moment the action is saved (What the rules read is guarded, above). Locked
says no person writes it. This says which machine may:

| Who | May they write the field? |
|---|---|
| The source that owns the entity | Yes. It is the estate's word on what the entity is |
| A catalog file in git | Yes |
| Another source, registered for the blueprint or not | No: the write is refused, as `access is decided from "infra_principal"` |
| A person by hand, an admin or a holder of `access.values` included | No: it is locked |
| An edit rule | No: it never opens the field |
| A `record` backend, on any entity | No: the save is refused, and the write is checked again when a run starts |
| A run's `refreshes` | No: the save is refused, the action's own included |
| A change set | No: it is runs of actions, each judged as above |

An action that already writes the field makes the job action's own save
fail, naming it: remove that write first.

**The name is worked out by the hub, from its own read of the entity.** Not
from what whoever asked may see: a field they cannot read still names the
template, and a refusal never says the value. It is read twice. When the
run is asked for, alone or in a batch, an entity whose field holds nothing,
or anything but lowercase letters, digits, `-` and `_`, is refused with
409, and a batch names it among the entities it will not run on. And again
as the starter claims the run, which is what the starter is handed: a run
approved after its source moved the entity starts as the model says then.
A run whose entity no longer names a template then fails before any job is
started, with why in its log. So does one whose field the model unlocked
after the action was saved: the lock is checked on every run, not only on
the save.

What is left to the estate: keep the sources that may create an entity of
the blueprint to the ones it trusts to say what that entity runs as, since
a source owns what it creates. And give the starter a template only for an
identity it should be able to start. A name no template has fails the run,
with the starter's reason.

A job action takes `approval`, `quorum`, access rules, `serial`,
`concurrency`, `retry`, `batch`, `schedule`, and `refreshes` as a runner's
does. It is never a tool: a tool answers in the call.

### Declaring one from a tool

A tool whose work should run this way declares the action from its own
source, as any product declares its actions (The definition, above): `PUT
/v1/actions/{id}` on the machine port with its source token, once an admin
gave its source the `actions` grant. The body is the definition, with the
`job` backend:

```bash
curl -X PUT "$ORRERY_URL/v1/actions/infra_apply" -H "authorization: Bearer $ORRERY_TOKEN" -H 'content-type: application/json' -d '{
  "title": "Apply infrastructure",
  "description": "Apply a planned change to one workspace. It waits for approval, then runs as a job of its own.",
  "blueprint": "workspace",
  "inputs": { "plan": { "type": "attachment", "title": "Plan", "required": true }, "reason": { "type": "string", "title": "Why", "required": true } },
  "approval": true,
  "serial": [],
  "ceiling": "12h",
  "backend": { "type": "job", "starter": "job-starter", "template": "infra-apply", "image": "registry.example.org/infra/runner:1.4.0", "command": ["infra", "apply"], "args": ["--workspace", "{{ entity.key }}"], "env": { "WORKSPACE": "{{ entity.key }}" } }
}'
```

The save is refused with 400 when `starter` is not a runner source, or
when its `template` reads anything but locked fields of the entity (One
action for many identities, above). The
tool then asks for a run (`POST /v1/actions/infra_apply/run`, as the person
running it, or `orrery run infra_apply --no-wait`), prints the run's id and
link, and exits. It does not wait for the approval, and it does not come
back to do the work. Only an admin sets the action's `access` and `home`.

### What the job is handed

The container starts with the template's own environment, the action's
`env` over it, and these:

| Name | What it is |
|---|---|
| `ORRERY_URL` | The hub's machine address, as the job reaches it |
| `ORRERY_RUN` | The run's id |
| `ORRERY_ACTION` | The action's id |
| `ORRERY_TOKEN` | A credential made for this run alone |

The run's inputs reach the job two ways. The action renders the ones the
job needs into `env`, `command`, and `args`. And the job reads its whole
run, every input included, with its credential: `GET
/v1/action-runs/$ORRERY_RUN` answers the run, with `inputs` as the hub
checked them. Read a long input, such as an `attachment`, that way: an
environment cannot carry one.

The credential (`orr_run_...`) is a handle on one run, never a hub token. It
opens two calls on the machine port, for its own run and no other: the
report and the read. A report may ask for another run where that run's
action allows it (Asking for a run from a job, below). Every other call with it, a list, an entity, another
run, an agent's tool, answers 401. The hub makes it as the starter claims
the run, hands it over once, and keeps only its hash. It ends when the run
does, or when the run is put back to be tried again. On Kubernetes it is in
a Secret the Job owns, never in the pod's spec. An agent sandbox's template
may hand none (`credential: none`, Agent sandboxes, below): such a sandbox
is given neither `ORRERY_TOKEN` nor `ORRERY_URL`, and its run is reported
only by its starter and by whoever asked for it. On Azure Container Apps an
execution can be handed nothing but environment values, so it is one, and
whoever may read the job's executions may read it: keep that to the people
who may see the run.

### How the job reports

The job says what it does on its own run, through the same call every
backend reports with (Reporting back, below):

```bash
orrery report "$ORRERY_RUN" --step Plan --log "3 to add, 1 to change"
orrery report "$ORRERY_RUN" --step Apply --log "applied module network"
orrery report "$ORRERY_RUN" --summary "4 changes applied" --output changes=4 --link "$STATE_URL"
```

`orrery report` reads `ORRERY_URL` and `ORRERY_TOKEN`, which the job has.
Without the CLI it is `POST $ORRERY_URL/v1/action-runs/$ORRERY_RUN/report`
with the credential as a bearer token. Steps, log lines, outputs, the
summary, the label, the link, and the `::step::`, `::output::`,
`::refresh::`, and `::final::` marker lines all work as they do for any
backend.

The job never says how its run ended: a report from it that carries a
`state` is refused with 400. The run's end is read from how the container
ended, by the starter: exit 0 is `succeeded`, anything else is `failed`. So
the job reports its summary, then exits with the code that says how it
went. A run whose job said nothing at all still ends truthfully. When the
job gave no summary, a failed run's summary is the platform's reason (`exit
137: OOMKilled`); when it gave one, that stands and the platform's reason
is a log line.

### Asking for a run from a job

Some work is two runs: a job plans a change, and another job applies
exactly that plan once a person approves it. The one that made the plan is
the one that knows what the apply changes, so it asks for the apply itself.
Whoever asked for the plan then needs to hold neither the plan nor the
systems it touched.

The action that is asked for gives the consent, by naming the job actions
whose runs may ask for it:

```yaml
- id: infra_apply
  approval: true
  serial: [workspace]
  askedBy: [infra_plan]            # a run of infra_plan may ask for one, for whoever asked for that run
  backend: { type: job, starter: job-starter, template: infra-apply, image: "{{ inputs.image }}" }
```

A job asks with a report that carries `ask` and nothing else, sent with its
own run's credential:

```bash
curl -fsS "$ORRERY_URL/v1/action-runs/$ORRERY_RUN/report" \
  -H "Authorization: Bearer $ORRERY_TOKEN" -H 'content-type: application/json' \
  -d '{"ask":{"action":"infra_apply","inputs":{"workspace":"network","plan":"..."}}}'
```

- The run is asked on the entity the job's own run is on, or on the one the
  ask names as `entity`. With no `action`, the hub asks the one action on
  that entity that names the job's action in `askedBy` and that the person
  may run there: none, or several, is refused.
- A job reads each run it asked for, as it stands and with its outputs:
  `GET /v1/action-runs/$ORRERY_RUN/asked/<run>`, with its own credential.
- `set` asks it into a change set the job opened (A set a job fills, above).
- It is asked in the name of whoever asked for the job's run, as they stand
  now: the action's own `access`, rules, `approval`, and `judge` decide it
  just as if they had asked, and never with an admin's override. They never
  approve it where they could not approve their own.
- It carries the `work` and the `why` of the job's own run, unless the ask
  says its own (What a run is for, above).
- An agent that asked for the job's run is the agent this one is asked by,
  so an action kept for people (`people: true`) refuses it.
- Its log says which run asked: `requested by ada@example.org through run
  4f1c09a2b7de of infra_plan`.
- The answer is 201 with `{asked, standing}`: the run, and the ids of every
  run of that action on that entity that has not ended. A job that keeps
  something for each run, such as a stored plan, clears what belongs to none
  of them.
- An action that does not name the job's own, a run nobody the hub knows
  asked for, or one a product asked for as itself, is refused with 403. A
  runner, a webhook, and a workflow cannot ask.

`askedBy` is not for a tool, for a webhook called as a person (`onBehalf`),
or for the action itself.

### How long it may run, and stopping it

A job's run lives as every run does, by being heard from (A run lives by
being heard from, below). The starter says it is alive on every pass while
the job runs, so nothing of the job's has to report for that. Its
`ceiling`, 7 days when the action names none, is how long it may run: the
starter stops a job past it and fails the run (`stopped: it ran past its
ceiling of 12h0m0s`), and on Kubernetes the Job's own deadline ends it then
too.

Whoever asked for a run, or an admin, stops it while its job runs: the
**Stop it** button on the run's page, or `POST
/v1/action-runs/{id}/withdraw`, the call that withdraws a run not started
yet. `canStop` on the run says the reader may. The run ends `cancelled` at
once, and the starter stops its job on its next pass. Only a job's run can
be stopped this way: for any other backend the hub has nothing it can have
stopped. The product that asked for a job's run may also end it
`succeeded` or `failed`, and have its sandbox suspended and brought back
(Ended, suspended, and resumed by whoever asked, below).

### The starter

The starter keeps nothing between passes. Each job it starts carries its
run's id, as labels on Kubernetes and in the execution's environment on
Azure Container Apps, and the hub answers which runs the starter claimed.
So a starter that restarts carries on from the two: on every pass (15
seconds by default) it reads the jobs it started and asks the hub how
those runs stand.

| What it finds | What it does |
|---|---|
| A running run, its job still going | Says the run is alive |
| A running run, its job ended | Reports `succeeded` or `failed`, with why |
| A running run, no job on the platform | Reports `unknown`: `its job is gone`. It waits two minutes after the claim first, since a new job may not show yet |
| A run the hub gave up for silence, its job still going | Leaves the job running; reports the true end when it ends |
| A cancelled run, its job still going | Stops the job |
| A run whoever asked ended, its sandbox still there | Deletes the sandbox, however it stands |
| A running run whoever asked wants suspended, its sandbox ready | Suspends the sandbox, a step a pass |
| A running run no longer wanted suspended, its sandbox suspended | Brings the same sandbox back, a step a pass |
| A sandbox whose standing or address changed | Reports its outputs `sandbox` and `address` |
| A job past its run's ceiling | Stops it, and fails the run, finally |
| A job whose container has not started within `start_within` | Stops it, and fails the run with what it waited for, such as `ImagePullBackOff` |
| A job of a run the hub does not say is the starter's | Leaves it alone |

A pass that cannot read the platform, or the hub, judges nothing: no run is
called gone because an API did not answer. A template whose jobs cannot be
read (a namespace the starter lost its right to, a job it cannot sign in
to) judges none of its own runs, and the starter logs which template and
why; every other template's runs are judged as ever. `unknown` is the starter's alone
to say: no other reporter may.

It reads its config from `CONFIG` (default `/etc/job-starter/config.yaml`):

```yaml
platform: kubernetes               # or azure-container-apps, or agent-sandbox; one starter serves one platform
start_within: 15m                  # how long a container may take to start (default 15m)
templates:
  infra-apply:
    images:                        # what a run may ask this template for
      - registry.example.org/infra/              # ends in /, :, or @: every image that starts with it
      - registry.example.org/tools/plan:1.2.3    # anything else: that one image
    container: main                # the container that takes the run's image, command, and environment; the first when left out
    namespace: infra-jobs          # kubernetes: the namespace its Jobs are made in
    manifest: infra-apply.yaml     # kubernetes: a Job manifest, in the config's own folder
    env:                           # set in every job of the template, over what its action renders
      INFRA_ROOT: github/example/app/infra
    # job: /subscriptions/<id>/resourceGroups/<group>/providers/Microsoft.App/jobs/infra-apply   # azure-container-apps: the job to start
```

A template with no `images` allows none, and the config is refused. A
template's `env` is the estate's word on the jobs it starts: it is set over
whatever the action renders, so no project or action changes it. It never
names the starter's own `ORRERY_` variables. Its
environment: `ORRERY_URL` and `ORRERY_TOKEN` (a token of its runner
source), `JOB_ORRERY_URL` when a job reaches the hub at another address,
`INTERVAL` (default `15s`), and `JOBS`, the most runs it claims in one ask
(default 10). The image holds the starter and nothing else: no shell, no
package manager, no cloud CLI. A job never runs in it. Each family of jobs
has an image of its own, with exactly the tools those jobs call, and a
template that names it. Run one starter for each platform and trust
boundary, never one that can start everything.

**On Kubernetes**, the template's manifest is an ordinary `batch/v1` Job
the estate writes and owns:

```yaml
apiVersion: batch/v1
kind: Job
spec:
  ttlSecondsAfterFinished: 86400   # how long a finished Job stays to be looked at (a day when left out)
  template:
    metadata:
      labels: { azure.workload.identity/use: "true" }
    spec:
      serviceAccountName: infra-apply          # the identity the job runs as
      containers:
        - name: main
          image: registry.example.org/infra/runner:0   # replaced by the run's
          resources: { limits: { memory: 2Gi } }
```

The starter names the Job `orrery-<run>-<try>`, puts it in the template's
namespace, labels it and its pod `orrery/starter`, `orrery/run`,
`orrery/try`, and `orrery/template`, sets the run's image, command,
arguments, and environment on the container, and leaves everything else as
written. Where the manifest names none, it sets `backoffLimit: 0` (the hub
tries a run again, never the platform), `restartPolicy: Never`, and a
deadline at the run's ceiling. The starter needs this Role in each
namespace its templates name, and nothing else in the cluster:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: orrery-job-starter, namespace: infra-jobs }
rules:
  - { apiGroups: [batch], resources: [jobs], verbs: [create, get, list, delete] }
  - { apiGroups: [""], resources: [pods], verbs: [list] }
  - { apiGroups: [""], resources: [secrets], verbs: [create] }
  - { apiGroups: [metrics.k8s.io], resources: [pods], verbs: [list] }   # its runs' peak memory and CPU (see agent sandboxes)
```

It reads no Secret: it may only create the one that holds a run's
credential, which the Job owns and takes with it when it goes. Whoever may
create a Job in a namespace may run a pod as any service account there, so
give job runs a namespace of their own, holding only the service accounts
jobs may run as.

**On Azure Container Apps**, the template names a job that exists. The
starter reads the job, and starts one execution of it with the job's own
containers, the run's image, command, arguments, and environment set on the
one the template names. The job's other containers, its resources, and its
secret references stand. So does the job's own environment, under the run's:
each variable the job sets keeps its value unless the run sets the same
name. A run's environment, in order, is the job's own, then what its action
renders, then the template's `env`, then the starter's `ORRERY_` variables,
each set over the one before. A value the estate sets on the job itself
holds only while no action renders that name: to hold it against any
action, set it in the template's `env` too. It signs in as its own workload identity
(`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_FEDERATED_TOKEN_FILE`), never
with a secret, to the tenant the job's subscription belongs to. The
execution runs as the job's own managed identity. The starter's identity
needs one custom role on the jobs its templates name, and nothing else:

```json
{
  "Name": "Orrery Job Run Starter",
  "Description": "Starts executions of Azure Container Apps jobs for Orrery job runs, reads them, and stops one.",
  "Actions": [
    "Microsoft.App/jobs/read",
    "Microsoft.App/jobs/start/action",
    "Microsoft.App/jobs/executions/read",
    "Microsoft.App/jobs/stop/execution/action"
  ],
  "AssignableScopes": ["/subscriptions/<subscription>/resourceGroups/<the jobs' resource group>"]
}
```

It cannot change a job or read its secrets. The job's own timeout
(`replicaTimeout`) is the platform's; the starter stops an execution at the
run's ceiling when that comes sooner.

### Agent sandboxes

**On agent sandboxes** (`platform: agent-sandbox`), each run is one sandbox
of the Kubernetes agent-sandbox API: a `Sandbox` (`agents.x-k8s.io/v1beta1`)
backed by one pod, made from a `SandboxTemplate` or claimed from a
`SandboxWarmPool` with a `SandboxClaim` (`extensions.agents.x-k8s.io/v1beta1`).
It is for an agent's session that a product drives for hours: the product
asks the run, reads the sandbox's address from it, and ends it when the
session is done. A template names where and as what:

```yaml
platform: agent-sandbox
templates:
  agent-desk:
    images: [registry.example.org/agents/]
    namespace: agents                  # the namespace its sandboxes are made in
    sandbox_template: agent            # make a Sandbox from this SandboxTemplate's pod
    # warm_pool: agent-pool            # or claim one from this SandboxWarmPool: one of the two
    runtime_class: kata-vm-isolation-v2   # the RuntimeClass its sandboxes run under
    snapshot_policy: agent-snapshots   # a PodSnapshotPolicy: names one to let its sandboxes be suspended
    port: 8080                         # put on the address the run reports
    credential: none                   # run (the default) or none
```

From a `sandbox_template`, the starter reads the template's pod, puts the
run's image, command, arguments, and environment on its container (the one
`container` names, or the first), sets the template's `runtime_class`
whatever the SandboxTemplate says, and makes a Sandbox named
`orrery-<run>-<try>`, labelled as a Job is. Its pod carries the same
labels under the domain `orrery.sandbox.users.io` (`orrery.sandbox.users.io/run`,
and so on), whether it is made, claimed, or brought back: the agent-sandbox
controller refuses a claim whose pod labels are of a domain outside its
`allowed-label-domains`, which is `sandbox.users.io` and its subdomains by
default and always on the AKS extension; an estate that sets its own
allowlist keeps `sandbox.users.io` in it. The starter finds what it made by
the labels on its Sandboxes, claims, and snapshot triggers, which stay
`orrery/*`. The SandboxTemplate's
`service`, `volumeClaimTemplates`, and `failedPodPolicy` stand. Its
`networkPolicy` is applied by the agent-sandbox controller to a warm pool's
sandboxes, not to a Sandbox made this way: fence the namespace with its own
NetworkPolicy.

From a `warm_pool`, the starter makes a SandboxClaim named
`orrery-<run>-<try>` on that pool, with the labels on the claimed pod and
the action's `env` on its container (the pool's SandboxTemplate must let
environment in). A pool's sandbox is already running, so the claim is
refused unless the pool's SandboxTemplate runs the run's image under the
template's `runtime_class`, and a run of it names no `command` or `args`.
A pool's sandbox started before its run, so it cannot hold the run's
credential: such a template says `credential: none`, or the config is
refused.

When the sandbox is ready, the starter reports where it stands and where
it is reached as outputs of the run, read from the platform: never from the
sandbox itself.

| Output | What it holds |
|---|---|
| `sandbox` | `starting` (not ready yet, or not ready again), `ready`, `suspending`, `suspended`, `suspend-failed` (still running; its suspend failed), or `resuming` |
| `address` | While `ready`: the sandbox's service name (`status.serviceFQDN`), or else its pod's first address, with the template's `port`. Taken away at any other time |

On every run it starts, a Job's or a sandbox's, the starter also keeps the
most its pod used, read each pass from the cluster's resource metrics API
(`metrics.k8s.io`, served by the metrics server) and summed over the pod's
containers. It raises each only when the pod uses more than the run holds,
so the run keeps its peak across suspends and after it ends. The metrics
server samples about every 15 seconds and reports CPU as a rate over its
window, so the peaks are the highest samples, not every spike. A cluster
with no metrics server, or a starter not let read it, reports neither, and
the run goes the same.

| Output | What it holds |
|---|---|
| `peak_memory_bytes` | The most memory the pod's containers used together, in bytes (their working set) |
| `peak_cpu_millicores` | The most CPU they used together, in thousandths of a core |

A sandbox's pod that reaches its end (its `Finished` condition) ends the
run as it did: `PodSucceeded` is `succeeded`, anything else `failed`. A
sandbox never started within `start_within` is deleted and its run failed.
A run that ended, whoever ended it, has its claim, its sandboxes, and every
snapshot of them deleted.

**Suspending a sandbox** uses the AKS Pod snapshot cluster extension, with
the Agent Sandbox cluster extension (both in preview on AKS). A template
that names a `snapshot_policy` may be suspended; the starter says so as it
starts each sandbox (`suspends` on the run), and a run whose starter did not
say so is refused a suspend. A suspend, a step a pass:

1. makes a `PodSnapshotManualTrigger` (`podsnapshot.aks.azure.com/v1alpha1`)
   named `orrery-<run>-<try>-s<n>`, with `targetPod` the sandbox's pod and
   `policyName` the template's `snapshot_policy`, and keeps the sandbox's
   spec on it in the annotation `orrery/sandbox-spec`;
2. once the trigger's `status.snapshotCreated.name` names a `PodSnapshot`
   whose `Ready` condition is true, deletes the sandbox (its claim, for a
   warm pool's), so a suspended sandbox holds no compute.

A trigger whose `Triggered` condition turns false for the reason `Failed`
is a failed suspend. The extension tries such a trigger again every minute
or two and never succeeds by itself, so on the pass that sees it the
starter reports `sandbox: suspend-failed`, writes the condition's reason and
message to the run's log, and logs a warning. The sandbox keeps running.
The starter then gives the suspend up: it writes the reason on the sandbox
as the annotation `orrery/suspend-failed`, and deletes the trigger and
every `PodSnapshot` it began, found by the annotation
`podsnapshot.aks.azure.com/triggered-by`. It asks no new suspend while
whoever asked still wants one. When they no longer do, it takes the
annotation off and the sandbox is `ready` again; a later suspend starts
afresh.

A resume makes the sandbox again under its own name, `orrery-<run>-<try>`,
from the kept spec, with `podsnapshot.aks.azure.com/restore: "true"` on its
pod template's labels beside the pod's own `orrery.sandbox.users.io/*`
labels (any `orrery/*` pod labels a spec kept before 3.14.1 holds are
taken off), and `podsnapshot.aks.azure.com/restore-from: <the
snapshot>` on its annotations, once the old sandbox and its pod are gone.
The Pod snapshot extension restores the pod's memory and processes from the
snapshot, so it is the same sandbox. A resume asked before a suspend is
done calls the suspend off: the trigger and every snapshot it made go, and the
sandbox stays. A snapshot holds what the sandbox held in memory, so a
template with a `snapshot_policy` hands no credential: it says
`credential: none`, or the config is refused.

The estate sets up the rest, once, in the namespace: a manual
`PodSnapshotPolicy` (`triggerConfig.type: manual`) whose selector matches
the sandboxes' pods (by the template's own labels, or by
`orrery.sandbox.users.io/*`, never by `orrery/*`, which a pod no longer
carries), its `PodSnapshotStorageConfig`, and a Role that grants
the agent-sandbox controller (`agent-sandbox-controller` in
`agent-sandbox-system`) the `restore` verb on `podsnapshots`. Restore asks
for the same node size, image, containers, command, and arguments as the
capture, and `enableServiceLinks: false` on the pod; put those in the
SandboxTemplate.

The starter needs this Role in each namespace its templates name, and
nothing else in the cluster:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: orrery-job-starter, namespace: agents }
rules:
  - { apiGroups: [agents.x-k8s.io], resources: [sandboxes], verbs: [create, get, list, patch, delete] }   # patch: a failed suspend's reason
  - { apiGroups: [extensions.agents.x-k8s.io], resources: [sandboxclaims], verbs: [create, list, delete] }
  - { apiGroups: [extensions.agents.x-k8s.io], resources: [sandboxtemplates, sandboxwarmpools], verbs: [get] }
  - { apiGroups: [podsnapshot.aks.azure.com], resources: [podsnapshotmanualtriggers], verbs: [create, list, delete] }   # only where a template names a snapshot policy
  - { apiGroups: [podsnapshot.aks.azure.com], resources: [podsnapshots], verbs: [get, list, delete] }   # the same; list: the snapshots a failed trigger began
  - { apiGroups: [""], resources: [pods], verbs: [get] }
  - { apiGroups: [""], resources: [secrets], verbs: [create] }   # only for a template that hands the credential
  - { apiGroups: [metrics.k8s.io], resources: [pods], verbs: [list] }   # its runs' peak memory and CPU
```

It holds no `restore` verb: the agent-sandbox controller restores the pod.
A namespace where no template names a snapshot policy needs neither
snapshot rule, and a cluster without the Pod snapshot extension needs no
rights to its kinds. The starter reads a run's snapshots by its namespace, not
its template: a run that suspended under a template that has since dropped
its policy still has its snapshots deleted when it ends, while another
template in the namespace still suspends.

### Ended, suspended, and resumed by whoever asked

A product that holds `actions.ask` asks a job's run as itself, for a
person, and is then the run's `by`. It alone, while the run is under way:

| Call | What it does |
|---|---|
| `POST /v1/action-runs/{id}/end` `{state: succeeded \| failed, summary?}` | Ends the run as it says. It is never tried again; the starter deletes the sandbox on its next pass. Written as `action.finished`, with `endedBy: asker` |
| `POST /v1/action-runs/{id}/suspend` | Asks that the run's sandbox be suspended. Refused 409 unless `suspends` is true on the run. The run stays `running`, kept by its starter, up to its `ceiling`. Written as `action.suspended` |
| `POST /v1/action-runs/{id}/resume` | Asks that the same sandbox be brought back. Written as `action.resumed` |

Each answers the run, with `suspend` saying what was asked. The starter
acts on it as it next asks how its runs stand (15 seconds by default), and
the outputs say where it got to: read `GET /v1/action-runs/{id}` until
`outputs.sandbox` is `suspended`, or `ready` with `outputs.address`. The
address may change across a suspend: read it again after each resume. A
run nobody ends lives by its starter's word and ends at its `ceiling`, as
every job's run does. An end or a suspend of a run that is not a job's, not
under way, or not the caller's is refused (409, or 403 for another
caller's).

A product's whole session, as calls:

```text
POST /v1/actions/agent_session/run   {inputs: {...}, requestedFor: "user@example.com"}   -> {id, state: queued}
GET  /v1/action-runs/{id}            until outputs.sandbox = ready                       -> outputs.address
POST /v1/action-runs/{id}/suspend    while it waits for the person                       -> outputs.sandbox: suspended
POST /v1/action-runs/{id}/resume     when the answer comes                               -> outputs.sandbox: ready, outputs.address
POST /v1/action-runs/{id}/end        {state: succeeded, summary: "..."}                  -> state: succeeded
```

### How the starter speaks to the hub

The starter speaks to the hub with three calls, as its runner source:

- `GET /v1/ingest/starter/jobs?wait=<seconds>&max=<n>` claims the queued
  runs that name it, held open up to 30 seconds while none is queued. Each
  is `{run, action, try, template, image, command, args, env, token,
  ceilingMs}`, and is `running` from then on.
- `POST /v1/ingest/starter/runs` with `{seen: [run ids]}` answers every run
  it holds that is still running, and each seen run it once claimed, as
  `{run, try, state, startedAt, ceilingMs, summary, suspend, outputs}`:
  `suspend` is what whoever asked wants of its sandbox, and `outputs` what
  the run holds, so the starter reports only what changed.
- `POST /v1/ingest/runner/jobs/{run}/report`, the runner's own report, for
  the runs it claimed. A report that carries nothing says the run is alive.
  Only a starter's report carries `suspends: true`, as it starts a job its
  platform can suspend.

### An example

An apply that waits for approval, one at a time for each workspace, and
runs for up to twelve hours as a job of its own:

```yaml
actions:
  - id: infra_apply
    title: Apply infrastructure
    description: Apply a planned change to one workspace. It waits for approval, then runs as a job of its own.
    blueprint: workspace
    inputs:
      plan: { type: attachment, title: Plan, required: true }
      reason: { type: string, title: Why, required: true }
    approval: true
    serial: []                     # one apply at a time on a workspace
    ceiling: 12h
    backend:
      type: job
      starter: job-starter
      template: infra-apply
      image: "registry.example.org/infra/runner:{{ entity.fields.runner_version }}"
      command: [infra, apply]
      args: ["--workspace", "{{ entity.key }}"]
      env: { WORKSPACE: "{{ entity.key }}", ASKED_BY: "{{ by.name }}" }
    access:
      rules:
        - { owns: true }
```

## Changing a Kubernetes cluster

The decision is ORY-4004. `kube-action` (the image `orrery-kube-action`) is a `job` backend's
container for the common changes to a running cluster: restart a workload,
set one of its settings, rotate a key its workloads hold, sync an Argo CD
application, and run a CronJob's job now. Each is one operation, and each
operation gets a template of its own in the starter's config, so each runs
as its own service account whose role holds that operation and nothing
else. The hub decides who may ask; the role decides what the job can do.
Each action states its change itself (A change the action states itself,
above), so a person on a form and a product asking for them are both
stated, routed, and recorded.

| Operation | Runs on | Arguments | States | Its role |
| --- | --- | --- | --- | --- |
| `restart` | a Deployment, StatefulSet, or DaemonSet | `--kind {{ entity.fields.kind }} {{ entity.key }}` | `stops`, path `rolling-restart`, undo `yes` | `get`, `patch` on `deployments`, `statefulsets`, `daemonsets` |
| `set-setting` | a workload with `settings` | as `restart`, with `--config-map {{ entity.fields.settings }} --setting {{ inputs.name }}`, and `SETTING_VALUE` in `env` | `stops`, path `rolling-restart`, undo `yes` | `patch` on `configmaps`, and what `restart` holds |
| `rotate-key` | a `sec_key` with `rotation: generate` | `--provider {{ entity.fields.provider }} --store {{ entity.fields.store }} --name {{ entity.fields.name }} --cluster <cluster>` | `cuts` on each of its `holders`, path `in-place`, undo `partial` | `list`, `patch` on `externalsecrets` and `get` on them; `list` on `secretstores`, `clustersecretstores`, and the workload kinds; what `restart` holds; and, in the vault, writing that one key |
| `sync-app` | an Argo CD application | `{{ entity.key }}`, and `ASKED_BY: "{{ by.name }}"` in `env` | the action's choice, such as an `unknown` part: what the commit changes is the commit's | `get`, `patch` on `applications` in Argo CD's namespace |
| `run-cronjob` | a CronJob | `{{ entity.key }}` | the action's choice, such as an `unknown` part: what the job does is the job's | `get` on `cronjobs`, `create` on `jobs` |

A key is the k8s pusher's, `<cluster>/<namespace>/<name>`: the job reads
the namespace and the name from it, so it changes the thing the run is on,
never one a field could be edited to name. Lock the `kind` it reads
(`overridable: false`). A restart patches the pod template's `restartedAt`, as `kubectl rollout
restart` does, and waits up to `--wait` (10 minutes) until every copy runs
the new template and is ready. A setting is merged into the ConfigMap the
workload names in its `orrery/settings` annotation, and the workload is
restarted to read it. A CronJob's job is the one it would start, owned by
it, named `<cronjob>-now-<unix seconds>`.

A rotation is held to its statement. It reads its own run, finds the
key's holders live the way the pusher finds them, and refuses when the two
differ, before anything is changed, reporting `statement_check: differed`,
so the run ends `refused`. Otherwise it reports `matched`, writes 32
random bytes as the key's new value (only Azure Key Vault, as the job's
workload identity), has every ExternalSecret that reads the key read it
again (the `force-sync` annotation) and waits until each says so, then
restarts each holder that runs; a CronJob reads the new value at its next
run. Only a key every reader lists in its `orrery/rotate` annotation is
rotated: a key someone else issues, such as a provider's client secret,
is never replaced by a random one.

Each line the job writes is reported on its run and printed as JSON. It
exits 0 when the change took, 1 when it failed or was refused, and 2 when
it was asked wrongly. An example, the restart:

```yaml
- id: restart_app
  title: Restart an app
  blueprint: k8s_workload
  where: { field: kind, op: in, value: [Deployment, StatefulSet, DaemonSet] }
  inputs:
    change:
      type: change
      states:
        effects:
          - { kind: stops, path: rolling-restart, undo: "yes" }
  judge: true
  backend:
    type: job
    starter: job-starter
    template: kube-restart
    image: ghcr.io/orchard-suite/orrery-kube-action:3.4.0
    args: [restart, --kind, "{{ entity.fields.kind }}", "{{ entity.key }}"]
  ceiling: 15m
```

## Reading logs and metrics

`cmd/telemetry-query` reads logs and metrics for a tool (Tools, above): log
lines from Loki, and series from Prometheus. It only reads. The two
addresses come from the runner's environment, never from an argument, and
it asks only the query paths, so nothing a caller types reaches a write, a
delete, or an admin endpoint. The `orrery-telemetry-runner` image is the
runner with it, at `/telemetry-query`.

```
telemetry-query logs --query '<LogQL>' [--since 1h] [--limit 200]
telemetry-query metrics --query '<PromQL>' [--since 1h] [--step 1m]
```

`logs` asks Loki for the lines the query finds in the last `--since` (1h),
at most `--limit` (200), newest first. It prints one line per entry: the
time in UTC, a few of the stream's labels (`namespace`, `pod`, `container`,
`app`, `service_name`, `job`, `level`, those it has), then the line. The
last line counts them, and says so when the limit was reached.

```
2026-03-10T11:59:00.000Z {namespace=shop pod=api-1 container=api app=shop-api level=error} it broke
2026-03-10T11:58:00.000Z {namespace=shop level=info} it started
2 log lines from the last 1h, newest first.
```

`metrics` without `--since` asks Prometheus for the query's value now, and
prints one line per series: its labels and its value. With `--since` it asks
for the range, a point every `--step` (1m), and prints each series' min,
max, last, and points count, then up to 30 of its points, evenly sampled.
The last line counts the series.

```
up{instance="a:80",job="shop"} min=0 max=1 last=1 points=61
  2026-03-10T11:00:00Z=1 2026-03-10T11:02:00Z=1 2026-03-10T11:04:00Z=0 ...
1 series, for the last 1h, a point every 1m.
```

A time span is a Go duration, or whole days or weeks: `30m`, `6h`, `2d`,
`1w`. An empty `--since`, `--limit`, or `--step` is the same as leaving it
out, and `--step` is read only with `--since`, so a tool may pass every flag
on every call.

Set these on the runner. Each command needs only its own address:

| Variable | What it is |
| --- | --- |
| `LOKI_URL` | Loki's address, such as `http://loki.example.org:3100`. `logs` needs it. |
| `LOKI_TOKEN` | Sent to Loki as a bearer token, when set. |
| `LOKI_TENANT` | Sent to Loki as `X-Scope-OrgID`, when set. |
| `PROMETHEUS_URL` | Prometheus' address, such as `http://prometheus.example.org:9090`. `metrics` needs it. |
| `PROMETHEUS_TOKEN` | Sent to Prometheus as a bearer token, when set. |

A tool's answer is at most 64 KB, so the command keeps its own small.
`--limit` is at most 1000 and `--since` at most 7d; more is brought down to
that. A log line is cut at 2000 bytes. A range's step is widened so a series
has at most 1000 points. Printing stops near 60 KB, and the last line then
says the output was cut and to narrow the query. Each request waits at most
25 seconds, so give the tool a `timeout` of 30s.

It exits 0 when the backend answered; 1 when the backend did not answer or
refused the query, with what the backend said; and 2 when it was asked
wrongly, such as with no query or with its address unset.

A tool for each. A number input renders as its digits, and an input left
out renders as its `default`, or as an empty argument when it has none:

```yaml
- id: read_logs
  title: Read logs
  description: Log lines from the estate's log store, newest first. The query is LogQL.
  inputs:
    query: { type: string, required: true }
    since: { type: string, default: 1h }
    limit: { type: number, default: 200 }
  backend: { type: runner, runner: telemetry-runner, command: [/telemetry-query, logs, --query, "{{ inputs.query }}", --since, "{{ inputs.since }}", --limit, "{{ inputs.limit }}"], timeout: 30s }
  tool: { tier: read }

- id: read_metric
  title: Read a metric
  description: What a PromQL query gives. With no since, its value now. With since, each series over that time.
  inputs:
    query: { type: string, required: true }
    since: { type: string }
    step: { type: string, default: 1m }
  backend: { type: runner, runner: telemetry-runner, command: [/telemetry-query, metrics, --query, "{{ inputs.query }}", --since, "{{ inputs.since }}", --step, "{{ inputs.step }}"], timeout: 30s }
  tool: { tier: read }
```

The runner's source needs `serves: { tiers: [read] }`, or it runs no tool.
These two name no entity, so an admin or a `tools.read` token calls them. To
lend them inside a person's request, give each a `blueprint` and a
`tool.from`, and the runner's `serves` an `on` that takes that entity
(Tools, above).

The runner reads whatever its addresses and tokens let it read, for every
caller who holds the tier. Bound that at the backend: a token or a tenant
that sees only what these tools should show.

## Reading Annals' tables

`cmd/annals-read` reads a table Annals publishes and prints it as the
`{ columns, rows }` a dataset or a report reads (Tools, above, and
docs/modelling.md, Datasets). It only reads. Annals' address and token come
from the runner's environment, never from an argument, and each command
asks one fixed path. The `orrery-telemetry-runner` image carries it, at
`/annals-read`.

```
annals-read gate-families [--weeks 12]
annals-read gate-drafts [--weeks 12]
annals-read gate-unstated [--weeks 12]
```

`gate-families` is the change gate's four numbers, one row a week and
effect family, each with its coverage: needless asks, misses, unknowns,
and the wait, and whether the family was scored or its watch too blind.
`gate-drafts` is each draft gate pack's replay, one row a week: how many
asks it would have sent to no one, and how many of those did harm.
`gate-unstated` is the changes nobody stated, one row a week and log: how
many, how many the watch closed on, saw harm in, or could not see at all,
counted apart from the gate's score. What
each column counts is Annals' own to say, in its README. `--weeks` is how
many weeks, the current one counted, from 1 to 52; empty or left out is
Annals' default, 12.

| Variable | What it is |
| --- | --- |
| `ANNALS_URL` | Annals' API port, such as `http://annals.example.org:8081`. |
| `ANNALS_TOKEN` | A token Annals issued. These tables are counts, so any token reads them. |

It exits 0 when Annals answered a table; 1 when Annals did not answer,
refused, answered something that is not a table, or answered more than a
tool call carries (ask fewer weeks); and 2 when it was asked wrongly.

The gate's numbers as three datasets, each read by a saved query or a report
as `$data:<id>`. Like the telemetry tools above, they name no entity, so an
admin and the people the dataset's `access` names read them:

```yaml
- id: gate_families
  title: Change gate by family
  description: Needless asks, misses, unknowns, and the wait, a row a week and effect family, from Annals.
  dataset:
    fresh: 1h
    columns:
      - { id: week, title: Week, type: datetime }
      - { id: family, title: Family }
      - { id: score, title: Score }
      - { id: needless, title: Needless asks, type: number }
      - { id: misses, title: Misses, type: number }
      - { id: unknowns, title: Unknowns, type: number }
      - { id: coverage, title: Coverage, type: number }
      - { id: wait_median, title: Median wait, type: number }
  backend: { type: runner, runner: telemetry-runner, command: [/annals-read, gate-families, --weeks, "12"], timeout: 30s }
  access: { audiences: [platform] }
  tool: { tier: read }

- id: gate_drafts
  title: Change gate drafts
  description: Each draft gate pack's asks it would have sent to no one, and their harm, a row a week, from Annals.
  dataset:
    fresh: 1h
    columns:
      - { id: week, title: Week, type: datetime }
      - { id: pack, title: Draft pack }
      - { id: to_no_one, title: Would send to no one, type: number }
      - { id: harmed, title: Of those, did harm, type: number }
      - { id: coverage, title: Coverage, type: number }
  backend: { type: runner, runner: telemetry-runner, command: [/annals-read, gate-drafts, --weeks, "12"], timeout: 30s }
  access: { audiences: [platform] }
  tool: { tier: read }

- id: gate_unstated
  title: Changes nobody stated
  description: The changes nobody stated, a row a week and log, with those the watch could not see, from Annals.
  dataset:
    fresh: 1h
    columns:
      - { id: week, title: Week, type: datetime }
      - { id: log, title: Log }
      - { id: changes, title: Unstated changes, type: number }
      - { id: watched, title: Watched, type: number }
      - { id: harm, title: Did harm, type: number }
      - { id: blind, title: Could not be seen, type: number }
  backend: { type: runner, runner: telemetry-runner, command: [/annals-read, gate-unstated, --weeks, "12"], timeout: 30s }
  access: { audiences: [platform] }
  tool: { tier: read }
```

A report keeps one edition a week when its publish action is scheduled
weekly on it (docs/modelling.md, Running a report).

## Reading Vantage's tables

`cmd/vantage-read` reads a summarised table Vantage publishes of its
counted facts and prints it as the `{ columns, rows }` a dataset or a
report reads. It only reads. Vantage's address and token come from the
runner's environment, never from an argument, and each command asks one
fixed path. The `orrery-telemetry-runner` image carries it, at
`/vantage-read`.

```
vantage-read runs-weekly [--weeks 12]
vantage-read shipped-weekly [--weeks 12]
vantage-read waits-weekly [--weeks 12]
vantage-read spend-weekly [--weeks 12]
vantage-read spend-daily [--weeks 12]
vantage-read spend-totals [--weeks 12]
```

`runs-weekly` is agent runs a week, by agent and the person it acts for,
with the items they worked, shipped, and saw come back. `shipped-weekly` is
items shipped a week by scope, with claim to shipped in hours at the median
and the 85th percentile. `waits-weekly` is asks answered and approvals
decided a week by scope, with how long they waited. `spend-weekly` is what
AI cost a week, by space and person, as building or talking; `spend-daily`
and `spend-totals` are the same money by day and by week. What each column
counts is Vantage's own to say, in its guide. `--weeks` is how many weeks,
the current one counted, from 1 to 52; empty or left out is Vantage's
default, 12.

| Variable | What it is |
| --- | --- |
| `VANTAGE_URL` | The Vantage hub, such as `https://vantage.example.org`. |
| `VANTAGE_TOKEN` | A Vantage automation token. A table counts only the workspaces it may open, so give it a viewer token at the reach the datasets should show. |

It exits 0 when Vantage answered a table; 1 when Vantage did not answer,
refused, answered something that is not a table, or answered more than a
tool call carries (ask fewer weeks); and 2 when it was asked wrongly.

The tables as datasets. Like the Annals datasets they name no
entity, so an admin and the people the dataset's `access` names read them:

```yaml
- id: vantage_runs_weekly
  title: Vantage runs by week and agent
  description: Agent runs a week, by agent and the person it acts for, with the items they worked, shipped, and saw come back. From Vantage.
  dataset:
    fresh: 1h
    columns:
      - { id: week, title: Week, type: datetime }
      - { id: agent, title: Agent }
      - { id: machine, title: Machine }
      - { id: person, title: Person }
      - { id: runs, title: Runs, type: number }
      - { id: items_worked, title: Items worked, type: number }
      - { id: shipped, title: Shipped, type: number }
      - { id: came_back, title: Came back, type: number }
  backend: { type: runner, runner: telemetry-runner, command: [/vantage-read, runs-weekly, --weeks, "12"], timeout: 30s }
  tool: { tier: read }
```

`vantage_shipped_weekly` (`shipped-weekly`: `week`, `scope`, `shipped`,
`median_hours`, `p85_hours`, `releases`, `came_back`) and
`vantage_waits_weekly` (`waits-weekly`: `week`, `scope`, `asks`,
`approvals`, `median_hours`, `waited_hours`) are defined the same way. So
are the spend tables: `vantage_spend_weekly` (`week`, `kind`, `space`,
`person`, `usd`, `usd_by_token`, `runs`, `name`, `building`, `talking`),
`vantage_spend_daily` (`day`,
`building`, `talking`, `usd`), and `vantage_spend_totals` (`week`,
`building`, `talking`, `usd`, `talking_part`).

## Granting access in Entra

`entra-grant`, in the `orrery-access-runner` image, gives the access: it
assigns a user a role on an enterprise app, or adds a user to a group, and
then marks the approval approved, with the runner's source token. It is
idempotent: access already held is success. It refuses a dynamic group, a
role the app does not give people, and a disabled user.

It takes access away the same way: it removes a user's or a group's role on
an app, or a user from a group. Access already gone is success. It refuses a
dynamic group and a role the app does not define, and takes access from a
disabled user too.

```
entra-grant assign --app <entra_app key or client id> --user <entra_user key, object id, or email> --role <value or default> [--approval <it_approval key> --by <email>]
entra-grant add-to-group --group <entra_group key or object id> --user <...> [--approval <it_approval key> --by <email>]
entra-grant unassign --app <...> (--user <...> | --group <entra_group key or object id>) --role <value or default>
entra-grant remove-from-group --group <...> --user <...>
```

Each run names its steps: `Sign in`, then `Give access` and, with
`--approval`, `Close the approval`; `Remove access` for the two that take it
away; `Review` and `Record the review` for a review (Reviewing access,
below). None is named `Verify`: the command trusts Entra's answer and does
not read the assignment back.

An application granted directly gets the assign action; one granted through
a group gets the group action. Each is an action on the approval, per
delegated team, with the approval's application and requester picked for
the approver. The application's first `sign_in` app is the one assigned, in
its `access_role`, or a role the approver picks from the app's roles:

```yaml
- id: approve_app_access_service_desk
  title: Approve and assign
  blueprint: it_approval
  where: { and: [{ field: kind, op: eq, value: app_access }, { field: decision, op: eq, value: pending }] }
  inputs:
    application: { type: entity, blueprint: it_application, required: true, default: "{{ entity.relations.application }}", where: { and: [{ relatedTo: "{{ entity.id }}" }, { field: assign_teams, op: contains, value: service-desk }] } }
    app: { type: entity, blueprint: entra_app, required: true, default: "{{ inputs.application.relations.sign_in }}", where: { relatedTo: "{{ inputs.application.id }}" } }
    user: { type: entity, blueprint: entra_user, required: true, where: { field: email, op: eq, value: "{{ entity.fields.requested_by }}" } }
    role: { type: enum, required: true, default: "{{ inputs.application.fields.access_role }}", values: "{{ inputs.app.fields.roles }}" }
  backend:
    type: runner
    runner: access-runner
    command: [/entra-grant, assign, --app, "{{ inputs.app.key }}", --user, "{{ inputs.user.key }}", --role, "{{ inputs.role }}", --approval, "{{ entity.key }}", --by, "{{ by.name }}"]
  access: { grants: [{ path: teams, values: [service-desk] }] }

- id: approve_group_access_service_desk
  title: Approve and add to the group
  blueprint: it_approval
  where: { and: [{ field: kind, op: eq, value: group_access }, { field: decision, op: eq, value: pending }] }
  inputs:
    application: { type: entity, blueprint: it_application, required: true, default: "{{ entity.relations.application }}", where: { and: [{ relatedTo: "{{ entity.id }}" }, { field: assign_teams, op: contains, value: service-desk }] } }
    group: { type: entity, blueprint: entra_group, required: true, default: "{{ inputs.application.relations.access_groups }}", where: { and: [{ relatedTo: "{{ inputs.application.id }}" }, { field: dynamic, op: eq, value: false }] } }
    user: { type: entity, blueprint: entra_user, required: true, where: { field: email, op: eq, value: "{{ entity.fields.requested_by }}" } }
  backend:
    type: runner
    runner: access-runner
    command: [/entra-grant, add-to-group, --group, "{{ inputs.group.key }}", --user, "{{ inputs.user.key }}", --approval, "{{ entity.key }}", --by, "{{ by.name }}"]
  access: { grants: [{ path: teams, values: [service-desk] }] }
```

An application's `access_role` empty leaves the role for the approver to
pick. Actions on `it_application` itself give someone an application with
no request at all, delegated the same way:

```yaml
- id: give_application_service_desk
  title: Give someone this application
  blueprint: it_application
  where: { and: [{ field: access, op: eq, value: direct }, { field: assign_teams, op: contains, value: service-desk }] }
  inputs:
    app: { type: entity, blueprint: entra_app, required: true, default: "{{ entity.relations.sign_in }}", where: { relatedTo: "{{ entity.id }}" } }
    user: { type: entity, blueprint: entra_user, required: true }
    role: { type: enum, required: true, default: "{{ entity.fields.access_role }}", values: "{{ inputs.app.fields.roles }}" }
  backend:
    type: runner
    runner: access-runner
    command: [/entra-grant, assign, --app, "{{ inputs.app.key }}", --user, "{{ inputs.user.key }}", --role, "{{ inputs.role }}"]
  access: { grants: [{ path: teams, values: [service-desk] }] }

- id: add_to_application_group_service_desk
  title: Add someone to this application's group
  blueprint: it_application
  where: { and: [{ field: access, op: eq, value: group }, { field: assign_teams, op: contains, value: service-desk }] }
  inputs:
    group: { type: entity, blueprint: entra_group, required: true, default: "{{ entity.relations.access_groups }}", where: { and: [{ relatedTo: "{{ entity.id }}" }, { field: dynamic, op: eq, value: false }] } }
    user: { type: entity, blueprint: entra_user, required: true }
  backend:
    type: runner
    runner: access-runner
    command: [/entra-grant, add-to-group, --group, "{{ inputs.group.key }}", --user, "{{ inputs.user.key }}"]
  access: { grants: [{ path: teams, values: [service-desk] }] }
```

The runner's identity needs leave to change assignments and members. Give it
only that:

- **With Entra ID P1:** a custom Entra role holding only
  `microsoft.directory/servicePrincipals/appRoleAssignedTo/update`, assigned
  to the identity at the scope of each enterprise app it may grant, one app at
  a time; and Groups Administrator, scoped to an administrative unit that
  holds only the access groups. It then cannot touch any other app or group,
  and needs no Graph application permission to write.
- **Without P1:** the Graph application permissions
  `AppRoleAssignment.ReadWrite.All` and `GroupMember.ReadWrite.All`. These
  reach every app and group in the tenant, and the first can grant the
  identity more permissions, so the actions' grants and filters are the only
  limit. Use its own registration with no secret, and only the access runner.

The runner's source must be registered for `it_approval` to close an
approval, and for `it_access_review` to record a review (below).

## Reviewing access

An access review is one person checking who holds an application, taking
away what should go, and signing off. The sign-off is an `it_access_review`
(see the modelling guide): when, by whom, which system, how many accounts
kept and removed, which were removed, and notes, with the relation
`application` to the `it_application`. An application's reviews are listed
on its page.

For an application people sign in to through Entra, the review removes and
signs off in one run. `entra-grant review` takes away each assignment named
after its flags, counts the user and group assignments the app keeps, then
writes the review with the runner's source token:

```
entra-grant review --application <it_application key> --app <entra_app key>... --key <it_access_review key> --by <email> [--note <text>] [<entra_app_role_assignment key>...]
```

An assignment the app no longer holds was removed already, and counts as
removed. When a removal fails it stops before writing the review, and the
log says what it removed; run it again to finish. The reviewer picks what to
take away from the assignments of the application's `sign_in` app; what is
left unpicked is kept:

```yaml
- id: review_app_access
  title: Review who has access
  description: Check who holds this application through Entra, take away what should go, and sign off. The removals happen in Entra at once; the sign-off is an access review on the application.
  blueprint: it_application
  where: { relation: sign_in }
  inputs:
    app: { type: entity, title: Sign-in app, blueprint: entra_app, required: true, default: "{{ entity.relations.sign_in }}", where: { relatedTo: "{{ entity.id }}" } }
    remove: { type: entity, title: Take away, description: Everyone left unticked keeps their access., blueprint: entra_app_role_assignment, many: true, where: { relation: app, target: "{{ inputs.app.id }}" } }
    note: { type: string, title: Note, description: "What you checked, and why anything went." }
  confirm: true
  backend:
    type: runner
    runner: access-runner
    command: [/entra-grant, review, --application, "{{ entity.key }}", --app, "{{ inputs.app.key }}", --key, "orrery/{{ run.id }}", --by, "{{ by.name }}", --note, "{{ inputs.note }}", "{{ inputs.remove.key }}"]
  access: { grants: [{ path: teams, values: [service-desk] }] }
```

The assignments come last in the command, one argument each (Backends,
`runner`). A filter follows one relation, so the form offers one sign-in
app's assignments at a time: an application that signs in through more than
one app is reviewed once per app.

For a system Orrery cannot change, the review records the decision, and the
removal happens in that system by hand. A `record` backend writes the review
straight from the form:

```yaml
- id: record_app_access_review
  title: Record an access review
  description: Sign off who holds this application in a system Orrery cannot change. Remove the accounts there by hand; this records what you kept and removed.
  blueprint: it_application
  where: { not: { relation: sign_in } }
  inputs:
    system: { type: string, title: System, required: true, default: "{{ entity.title }}", description: Where the access is kept. }
    kept: { type: number, title: Accounts kept, required: true }
    removed_count: { type: number, title: Accounts removed, required: true, default: 0 }
    removed: { type: string, title: Removed accounts, many: true, description: One per line, as the system names them. }
    note: { type: string, title: Note, description: "What you checked, and why anything went." }
  confirm: true
  backend:
    type: record
    source: access-requests
    blueprint: it_access_review
    key: "orrery/{{ run.id }}"
    title: "Access review by {{ by.name }}"
    fields:
      reviewed_at: "{{ run.at }}"
      reviewed_by: "{{ by.name }}"
      system: "{{ inputs.system }}"
      kept_count: "{{ inputs.kept }}"
      removed_count: "{{ inputs.removed_count }}"
      removed: "{{ inputs.removed }}"
      notes: "{{ inputs.note }}"
    relations: { application: "{{ entity.key }}" }
  access: { grants: [{ path: teams, values: [service-desk] }] }
```

A template cannot count, so the form asks for both counts. The
`access-requests` source is registered for `it_access_review` as well as
`it_approval`. Every run of either action reaches Annals like any other,
so each removal and sign-off is in the history too.

## Agents

The MCP server lists the actions the agent may run with `list_actions`, runs
one with `run_action`, and follows it with `get_action_run`, which carries
the run's log, each line under its step, its `steps`, and its `outputs`.
`list_actions` gives each input with its type and its rules, says what every
type is, and names the blueprint a `person` input picks from. It gives an
input's `when`, marks one the hub works out as `workedOut`, and gives its
`unique` and its `current`. For an input that changes a list the entity
holds, the agent sends the whole list as it should be, and `run_action`
answers `changes`: per input, what the run adds, what it removes, and how many
it keeps, for the agent to tell the person. A run that changes nothing is
refused over that input. An agent sends nothing for an input that is not asked or is worked
out: what it sends for one is dropped, never refused. A `run_action`
that is refused over one input answers `{error, input}`, with the input's
name, so the agent knows which value to change; `POST /v1/actions/{id}/run`
answers the same. `list_actions`
with `entity` lists only the actions the agent may run on that entity, with
whether a run there waits for approval. A run that waits answers `approve`,
the link to its page, and `next`, what to tell the person: the agent hands
the link on and never decides the run. Every run that waits is one the
person may approve, so an agent that asks again names the older run as
`revises`, which withdraws it, and takes back one that is no longer wanted
with `withdraw_run`. `next` also says, for every run not
yet ended, whether anything of the agent's must stay for it. For every
backend but `caller` nothing must: the hub holds the run, so the agent asks,
tells the person, and stops, and `get_action_run` reads the run's state,
steps, log, outputs, and link at any time after, from any session. From a
shell, `orrery run <action> --no-wait` asks and returns, and `orrery watch
<run> --once` reads the run as it stands. For an action called as a person
(`onBehalf` with `approval`), the run runs as the agent's person, whoever
approves it. An agent with a
person's key is that person; an agent with a machine token is named in a
grant by the token's name.

An agent that prepares many runs for a person to approve asks them as one
change set with `propose_changes`: a title, a note that says why, and the
items, each `{action, entity, inputs}`. A refused set names each refused item
by its `index`. A set that is asked answers `approve`, the link to its page,
where the person reads every change and approves them all at once.

`list_tools` lists the tools the agent holds the tier for, on an entity or
of none, and `call_tool` calls one and answers what it wrote to stdout (Tools,
above). An agent calls only with its own tiers; lending in a person's name
is the REST door's alone.

## A worked example: upgrade an ArgoCD application

The estate has `argocd_app` entities with `path` (where in the repository the
kustomization lives) and a `namespace` relation, and `k8s_workload` entities
with `images`, both from the Kubernetes pusher. The generic action picks the
app, a workload in the namespace it deploys into, the images to move, and a
tag for all of them; `overrides` takes `image:tag` lines for the odd case
where two images go to different versions in tandem.

```yaml
actions:
  - id: upgrade_argocd_app
    title: Upgrade an ArgoCD application
    description: Set container images to new tags in the application's kustomization, commit it, and let ArgoCD roll it out. Pick the workload that runs the images, the images to move, and the tag; add image:tag lines to send some to a different tag.
    icon: argocd
    group: Operations
    blueprint: argocd_app
    inputs:
      workload: { type: entity, title: Workload, blueprint: k8s_workload, required: true, where: { relation: namespace, target: "{{ entity.relations.namespace }}" } }
      images: { type: enum, title: Images, many: true, required: true, values: "{{ inputs.workload.fields.images }}" }
      tag: { type: string, title: New tag, required: true, description: The tag every picked image moves to, such as 0.9.13. }
      overrides: { type: string, title: Overrides, many: true, description: "image:tag, one per line, for an image that goes to a different tag." }
    backend:
      type: github_workflow
      owner: example
      repo: platform
      workflow: upgrade-image.yml
      secretRef: github_token
      inputs: { run: "{{ run.id }}", path: "{{ entity.fields.path }}", images: "{{ inputs.images }}", tag: "{{ inputs.tag }}", overrides: "{{ inputs.overrides }}" }
    access:
      grants:
        - { path: teams, values: [platform] }
```

A tailored action for one application needs no picking at all. Bound to the
one cluster workload it deploys, it shows what runs now beside the versions
on offer; a form whose `where` leaves one entity picks it on its own:

```yaml
  - id: deploy_orrery
    title: Deploy orrery
    description: Move the hub, the Kubernetes pusher, and the runner to one version, in one commit. Pick the version from the tags the registry holds.
    icon: rocket
    group: Orrery
    blueprint: k8s_workload
    where: { field: $key, op: eq, value: home/orrery/orrery }
    inputs:
      version: { type: entity, title: Version, required: true, blueprint: container_image, where: { relation: repository, target: "container_repository:registry.example.org/orrery" }, sort: -tag, current: "{{ entity.fields.images }}", description: "Running now: {{ entity.fields.images.0 }}" }
    backend:
      type: github_workflow
      owner: example
      repo: platform
      workflow: upgrade-image.yml
      secretRef: github_token
      inputs:
        run: "{{ run.id }}"
        path: kubernetes/workloads/orrery/envs/prod
        images: '["registry.example.org/orrery:{{ inputs.version.fields.tag }}", "registry.example.org/orrery-pusher-k8s:{{ inputs.version.fields.tag }}", "registry.example.org/orrery-runner:{{ inputs.version.fields.tag }}"]'
    access:
      grants:
        - { values: [ada@example.org] }
```

The hub needs the secret `github_token`: a fine-grained personal access token
with Actions read and write on the repository, set on the Sources page under
secrets. The repository needs `ORRERY_TOKEN`, an access token bound to a role
holding `actions.report`, and the variable `ORRERY_URL`, the hub's ingest
host.

The workflow takes `images` as a JSON list of `name:tag` (an image picked
from the workload comes with the tag it runs now, so `tag` says where it
goes; an override line, or a tailored action, names the tag outright). It
sets every entry in one commit, pushes, and reports. ArgoCD with automated
sync rolls the commit out on its own.

```yaml
name: Upgrade image
on:
  workflow_dispatch:
    inputs:
      run: { description: The orrery run to report into, required: true }
      path: { description: The ArgoCD application path, required: true }
      images: { description: 'JSON list of image:tag to set', required: true }
      tag: { description: The tag every listed image moves to; without it, each entry's own tag, required: false }
      overrides: { description: 'JSON list of image:tag that win over tag', required: false }
permissions:
  contents: write
jobs:
  upgrade:
    runs-on: ubuntu-latest
    env:
      ORRERY_URL: ${{ vars.ORRERY_URL }}
      ORRERY_TOKEN: ${{ secrets.ORRERY_TOKEN }}
      RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
    steps:
      - uses: actions/checkout@v4
      - name: A report helper
        run: |
          cat > /usr/local/bin/report <<'SH'
          #!/bin/sh
          # report <run> <json body>: tell the hub how the run is going.
          curl -sS -f -X POST "$ORRERY_URL/api/action-runs/$1/report" -H "authorization: Bearer $ORRERY_TOKEN" -H 'content-type: application/json' -d "$2" > /dev/null
          SH
          chmod +x /usr/local/bin/report
      - name: Report start
        run: |
          report "${{ inputs.run }}" "{\"label\": \"setting the tags\", \"link\": \"$RUN_URL\"}"
      - name: Set the tags
        env:
          IMAGES: ${{ inputs.images }}
          TAG: ${{ inputs.tag }}
          OVERRIDES: ${{ inputs.overrides }}
        run: |
          set -euo pipefail
          file="${{ inputs.path }}/kustomization.yaml"
          base="$(dirname "$(dirname "${{ inputs.path }}")")/base/kustomization.yaml"
          [ -f "$base" ] && file="$base"
          # Every image to set: picked images take TAG when given, overrides win, each entry is name:tag.
          wanted=$(jq -rn --arg tag "$TAG" --argjson images "$IMAGES" --argjson overrides "${OVERRIDES:-[]}" '
            ($images | map(if $tag == "" then . else (split(":")[:-1] | join(":")) + ":" + $tag end))
            + $overrides
            | map(split(":") | {name: (.[:-1] | join(":")), tag: .[-1]})
            | group_by(.name) | map(last) | .[] | "\(.name) \(.tag)"')
          changed=()
          while read -r name tag; do
            grep -q "name: $name\$" "$file" || { echo "$file does not list $name"; exit 1; }
            sed -i "\|name: $name\$|,\|newTag:|s|newTag: .*|newTag: \"$tag\"|" "$file"
            changed+=("$name to $tag")
          done <<< "$wanted"
          if git diff --quiet; then echo "nothing to change"; exit 1; fi
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          git commit -am "chore(k8s): upgrade $(IFS=,; echo "${changed[*]}") [skip ci]"
          git push
          report "${{ inputs.run }}" "$(jq -cn --arg file "$file" --arg sha "$(git rev-parse --short HEAD)" --args '{log: (($ARGS.positional | map($file + ": " + .)) + ["pushed " + $sha])}' "${changed[@]}")"
      - name: Report success
        run: |
          report "${{ inputs.run }}" '{"state": "succeeded", "summary": "the images are set; ArgoCD will roll them out"}'
      - name: Report failure
        if: failure()
        run: |
          report "${{ inputs.run }}" '{"state": "failed", "summary": "the upgrade did not go through; see the workflow run"}'
```
