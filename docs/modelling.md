# Modelling guide

How to put an estate into Orrery so that it stays consistent as it grows.

Orrery ships no model. A new hub holds only its own `orrery_source`,
`orrery_runner`, `orrery_schedule`, `orrery_report`, `orrery_report_edition`,
and `orrery_safe_path`. An estate brings its model itself: a file through Model →
Import in the web app, a catalog file in a git source, or the blueprints its
pushers offer. The rules in this guide hold for any model.

## Naming blueprints

Orrery holds any concept for any industry. Name blueprints by one method, so
that blueprints designed for one estate work in the next, and an estate only
adds what is its own.

**Every blueprint belongs to one pack, and its id says which.** An id is
`<prefix>_<thing>`, in lowercase letters, digits, and underscores. The title
stays plain ("Service"). The blueprint's `group` is its section in the
catalog's menu, not its pack: every estate has the same sections in the same
order, so people find a thing in the same place at every company. They are
Catalog, each cloud by its name, On-premises, Kubernetes, Network,
Organization, Finance, each workplace or home system by its name, Operations,
and Orrery. A thing gets no section because there is a lot of it: container
images are in Catalog, and security findings in Operations. A pack names each
blueprint's section and icon.

**Core is small and has no prefix.** An idea belongs in Core only if a
pharmacist, a plant manager, and a platform engineer would all mean the same
thing by it: organization, team, person, customer, vendor, site,
`program`, `project`, `program_portfolio`, `business_capability`. Those ids
are the standard's words for the ideas. An estate that says one another way uses its own word everywhere the
idea shows, its id, title, and every shared relation to it: where staff call
a customer an account, the blueprint is `account` and so is the relation.
Only Core is named per estate; pack ids are the same everywhere. A word that fails the test gets a pack, even
when the estate has one meaning for it today. "Service" is a service line in
a hospital and field service in a plant, so software's is `sw_service`.

**The organization's groups are one kind.** A department, a division, a
team, a guild, a program's team: each is a `team`. Its `level` says which,
in the estate's own words, and its `parent` is the team above it, so the
tree is one relation walked up or down. Never make a blueprint for each
level. A relation points at one blueprint, so a second kind for a level
cannot own a thing, hold members, or be a report's home wherever those
relations point at `team`, and the estate ends up keeping one group twice:
once as the level, and once as a team of the same name. What only one level
has, such as a cost centre, is a field on `team` the other levels leave
empty, and who sees it is the field's own access rule. A grid, a scorecard,
or an action for one level filters on `level`. An estate that already holds
a kind for a level folds it into `team` (see Changing the model).

**Each pack has a prefix.**

| Pack | Prefix | Holds |
| --- | --- | --- |
| Software engineering | `sw_` | repositories, services, APIs, workloads, environments, pipelines, releases, deployments, container images |
| Finance | `fin_` | the organization's own books: what it pays for on a recurring bill, what it bills customers |
| FinOps | `finops_` | what IT spends on cloud and software: invoices, invoice lines, purchases, billing periods, software subscriptions, program cost allocations, program portfolio costs |
| IT operations | `it_` | hardware, workstations, virtual machines, mobile devices, incidents, support tickets, machine identities, risks |
| Security | `sec_` | vulnerabilities, findings |
| An industry's own | its own | `mfg_` manufacturing, `rx_` pharmaceutical, and so on, made by the estate that needs it |

A prefix is taken once and never means two things.

**Claim only the meaning you hold.** A blueprint has three names, and each
does one job. Its id is the precise meaning, and it is taken for good. Its
title is the plain word people say, and other blueprints may share it. Its
section, the `group`, keeps blueprints that share a title apart: wherever the
hub shows a title another blueprint shares, it shows the section beside it,
as "Portfolio · Finance".

- Before taking an id, ask what else the word means: in another department,
  in another industry, or in this organization later. If it means anything
  else anywhere, qualify it: `program_portfolio`, not `portfolio`. A
  college's art, finance, and strategy departments can each have their own
  portfolio blueprint, all titled "Portfolio", in their own sections.
- A prefix scopes the field, not the meaning. `fin_` says finance, not which
  invoice. What one team tracks of its own takes that team's field: IT's
  cloud and software spend is `finops_`, so the company's finance keeps
  `fin_`, and IT's risk register is `it_risk`, so a company-wide register can
  come later.
- A bare id is for Core only, and only for a meaning every industry shares:
  `business_capability`, not `capability`, because a plant means a measure
  of a process by it.
- When in doubt, take the longer id. A narrow id can be widened later; a
  wide one, once taken, blocks the next meaning.

**Separate lists for separate things.** A pack splits a thing into its own
blueprints when people keep them as separate lists: different owners,
sources, fields, or life. A `kind` field only sorts inside one list. So
hardware, workstations, virtual machines, and mobile devices are four
blueprints, not one list of devices, and a cloud's machines stay in the
cloud's own list. Every estate weighs one long list of many kinds against
several short lists of one kind each: it may split a list further, or keep a
system's own list (a `vmware_vm`) as its virtual machines, but never merges
lists into one.

**A system's own objects are named after the system.** What one product's
pusher reads carries that product's prefix (`k8s_`, `argocd_`, `azure_`, `entra_`,
`proxmox_`, `github_`) and is defined by the pusher, not by a pack. `orrery_`
is the hub's own.

**Entra.** The Entra pusher brings its own lists: `entra_app`,
`entra_user`, `entra_group`, and `entra_app_role_assignment`, one per user or
group given a role on an app. It links a user to the core `person` only when
the estate imports, once, the relation rule that matches them by email:

```yaml
relationRules:
  - id: entra_user.person
    blueprint: entra_user
    relation: person
    match: { target: person, where: "target.email == source.email" }
```

`it_approval` is the IT pack's record of a request someone decides: one
Entra holds, which the pusher writes, or one asked for through an action
(`docs/actions.md`, Requests and approvals). Beside it, `it_access_review` is
the record of one person's sign-off of one application's access: who kept
access, who lost it, and when. An action on the application writes it, and
removes what the reviewer took away where Orrery can (`docs/actions.md`,
Reviewing access).

`it_application` is the IT pack's list of the applications people in the
organization use: a defined deployment someone signs in to or opens, whether
installed on their machine (a mail client), cloud-hosted on another
company's platform (an issue tracker bought as SaaS), or self-hosted here (a
deployment tool, a portal built in-house). An application is not a service.
Most services are jobs, APIs, backends, or products sold to customers, and
never become applications; an application links to the services it is
built from only when they were built here, and through them to their
repositories. It is inventory a person keeps, a short list that changes
slowly, kept by the portal that shows it (My Apps offers the blueprint).

| Field or relation | Means |
| --- | --- |
| `hosting` | `installed`, `saas`, or `self_hosted` |
| `url` | where people open it; for an installed one, where to get it |
| `lifecycle`, `tier`, `description` | the shared names |
| `access`, `access_role`, `access_groups` | how a person gets it: `open`, `direct` with a role, `group` through the groups named, or `package` |
| `assign_teams` | the teams that may grant it; the action that reads it guards it, so only an admin or a holder of `access.values` changes it |
| `sign_in` | the `entra_app`s people sign in through, test and production alike |
| `services`, `workload`, `api` | what it is built from, deployed as, or the outside API it is |
| `team`, `business_capabilities` | the shared names |

**A classification is its own blueprint, in its own pack.** A scheme that
sorts things (platform pillars, cost centres, product families, therapeutic
areas) is a blueprint of the pack it belongs to, never one shared "domain"
reused for several schemes. It has `order`, `description`, and an optional
`parent` to itself for a hierarchy. Things link to it by a relation named
after it (`pillars`), and its pack may add that relation, and the fields that
place a thing inside the scheme (`category`), to another pack's blueprint.

**Shared names fit the packs together.** A blueprint in any pack that needs
one of these uses exactly this name:

| Name | Kind | Means |
| --- | --- | --- |
| `team` | relation to `team` | owned by |
| `person` | relation to `person` | the one person accountable for it or using it |
| `site` | relation to `site` | where it physically is |
| `program` | relation to `program` | who pays |
| `vendor` | relation to `vendor` | who supplies it |
| `customer` | relation to `customer` | who it is for, under the estate's word for a customer |
| `business_capabilities` | relation to `business_capability` | the capabilities it serves |
| `parent` | relation to its own blueprint | the one above it in a hierarchy |
| `description`, `notes` | fields | one line, and the long story in markdown |
| `lifecycle` | enum field | `planned`, `active`, `retiring`, `retired` |
| `*_cents`, `*_at`, `*_count` | fields | money in the currency's smallest unit, a time, a count |

Any other relation to another pack's blueprint is named after the target's
thing without its prefix (`services`, `repository`), plural when it holds
many.

**A rename keeps the old name.** A blueprint or a relation moved to a new name
keeps the old one under `formerly`, as Changing the model says, so writers and
readers move at their own pace.

## An example: a software estate

The blueprints this guide names are one example, a model for an estate that
builds and runs software, named by the method above. An estate that models
something else keeps the rules and brings its own blueprints. Delivery,
Exposure, and Money below name blueprints the same way: they are the names to
use when an estate models those things, not blueprints the hub has.

### The pieces

| Blueprint | What it is | Who makes it |
| --- | --- | --- |
| `sw_repository` | A repository on a forge | A forge pusher |
| `sw_service` | One deployable piece of software, homed in a repository | A person |
| `program` | A body of work someone owns and pays for. Can span repositories | A person, or a pusher that reads the list of them |
| `sw_workload` | Services that are deployed together | A person |
| `sw_api` | An interface a service provides to consumers | A person, a pusher, or an uploaded specification |
| `sw_environment` | A place software runs as a whole: production, test, QA | A person |
| `business_capability` | A high-level concern that cuts across programs | A person |
| `organization`, `team`, `person` | Who owns things. A team at every level: a department is a team whose `level` says so | A person |
| Whatever runs things | Clusters, cloud resources, VMs, ArgoCD applications | Pushers |
| `sw_deployment` | One rollout | Pushers |

### Its rules

**A service lives in a repository.** That is the only "inside of" in the
model. A repository that holds several services is normal: each service names
the repository, and `path` says where in it.

**A workload comes from how things are deployed, not from who owns what.** A
workload lists its services. One service may be part of several workloads, and
a service that is deployed alone needs no workload at all. One workload is
deployed to as many environments as it needs; it is not made again per
environment.

**Each service, workload, and repository names its program.** Nothing is
implied. A service homed in one program's repository may be part of another
program's workload, and both facts stay true.

**A capability is a concern, not a parent.** Identity, billing, shipping.
Anything that takes part in it names it in `business_capabilities`: services,
workloads, databases, servers, outside APIs. A thing may name several. Model
the capabilities people talk about across programs. Do not model the modules
inside one application.

**An API is what consumers call.** A service's own administration endpoints
are not one. Every API goes in the one `sw_api` blueprint, whoever writes it
and whoever runs it: `external` and `visibility` are fields, not separate
kinds. An outside API earns a row when a service of the estate calls it,
such as Microsoft Graph or an email provider, so the row can carry its
consumers. A cloud's own services are not APIs: the cloud pusher catalogs
the resources, and the management API every one of them has links to no
service.

**Set ownership where it is known.** `team` inherits. A program owned by one
team needs the team set once, on the program. Where one workload or one
service belongs to someone else, set it there and it wins there.

**Let a record about a thing be seen by whoever sees the thing.** A finding,
a verdict, or a review names what it is about through a relation. Close the
blueprint to everyone, then name those relations in its rule's `subjects`:
whoever may see a resource sees the findings about it, and the findings
follow when access to the resource narrows. Never open such records to
everyone so the people who must act on them can read them. Leave out a
relation that names no subject, such as the pillar a finding sits under.

**Let a record name the people it is for, and close it to everyone else.**
A blueprint's rule may name `user` fields in `named`: each entity is open to
the people those fields name, whatever else the rule says. With `closedBy`,
a `boolean` field, an entity whose field is on is closed: only admins and the
people it names see it, and no grant, audience, owner, or subject opens it.
Use it for a record about a group's own people that only a few of them may
read; never invent an empty group to hold it. Both fields are what access is
decided from, so only an admin or the source that owns the entity changes
them.

**Open what belongs to a thing to the people of that thing.** When each
kind that sits under a program (repositories, issues, pipelines, findings)
is for the program's people alone, keep one ownership path that reaches the
program, and give each kind's rule `owners` with `through`: the relation path
from the kind to its program, such as `program` or `repository.program`. Add
the audiences that see everything to the same rule. Never write an ownership
path that ends on each kind: the person setting holds a few paths, and a
kind added later needs only its rule.

**Keep a timeline to the people who run the thing.** An entity's timeline
says what changed on it, who changed it, and what it replaced. Whoever sees
the entity reads it, until the blueprint's `timeline` rule names who does.
Give one to a blueprint whose changes say something about a person, such as
the people themselves: an audience of the access policy that runs the
estate reads it, and everyone else still sees the entity as it stands.

**Give each kind of responsibility a pair.** A team whose job it is, and a
person who answers, the person inheriting the team's lead: `team` and
`owner` for the thing itself, and as many more pairs as the estate has
layers, such as `app_team` and `app_owner` for what runs on a machine,
`platform_team` and `platform_owner` for what it sits on, or `qa_team` and
`qa_owner`. Use the same names on every blueprint, so one `owns` path in the
person setting covers them all. Naming a person on one entity never takes it
from the team: the lead still reaches it through the team, and
`{ as: team, path: <-lead.<-team }` puts it on their Now.

**Delegating upkeep never moves ownership.** When the team that owns a kind
of asset hands its day-to-day upkeep to another, such as DNS records or
employee accounts to a systems team, the owner keeps the platform pair and
the team that does the work takes `team` and `owner`. Both see it on their
Now, each by their own role.

**Keep a person's address in a `user` field.** Who asked, who decided, who
ran it: a source often knows a person only by their sign-in address. Type
that field `user`, never `string` or `email`. The grid and the entity page
show a `user` value as a link to the person the person setting finds by that
address, under their name, to a reader who may see them; to anyone else,
and for an address that is nobody here, it stays the address. A field links
to the person and never makes them an owner: ownership walks relations, so
name a person a thing answers to with a relation, as above.

**Let the entity pick the default.** When the team depends on the entity, as
a backend service takes its program's backend team and a frontend one the
frontend team, give `inherit` ordered cases with a `when`. Where nothing
above an entity holds a default, such as a workstation, end the cases with a
fixed `target`.

**Ownership is not a tag.** A cloud tag describes what a resource is: its
program, environment, and exposure. Who answers for it changes with people,
not with the resource, so it is set in the hub and inherited from the program
the tag names, never written into infrastructure code.

**Set the environment where things run.** `environment` inherits too. When a
whole subscription or cluster is production, say so on the subscription or
the cluster. When one holds several environments, leave it unset and say so on
each resource group or namespace.

**People author in the web app.** Programs, workloads, services, and
capabilities are made and changed there. Nothing in a code repository has to
describe itself to the hub. A repository may: see Landscape.

## Linking what is discovered

A running thing finds its service by a relation rule. The Kubernetes links
template on Model → Import brings these two, for a model that has
`sw_service`, `sw_workload`, `sw_environment`, and `team`:

| Thing | Finds | By |
| --- | --- | --- |
| Kubernetes workload | its service | the `app.kubernetes.io/name` label equals the service's key |
| ArgoCD application | its workload | its name equals the workload's key |

These are ordinary relation rules, on the Model page under rules. Change the
label, or add a rule for another platform:

```yaml
relationRules:
  - blueprint: azure_resource
    relation: service
    match: { target: sw_service, where: "target.key == source.tags['service']" }
```

A rule's link is the lowest thing above inheritance: anything a pusher sets,
or a person sets, wins over it.

## Bringing in your own platform

A pusher brings the blueprints it writes. To tie them into the model, add the
relations with a file of your own and import it. A blueprint that exists gains
what it lacks, so the file only has to name what is new:

```yaml
blueprints:
  - id: azure_subscription
    title: Azure subscription
    relations:
      environment: { target: sw_environment }
  - id: azure_resource_group
    title: Azure resource group
    relations:
      environment: { target: sw_environment, inherit: subscription.environment }
  - id: azure_resource
    title: Azure resource
    relations:
      service: { target: sw_service }
      environment: { target: sw_environment, inherit: resource_group.environment }
      team: { target: team, inherit: service.team }
  - id: sw_service
    title: Service
    status: { relations: ['<-azure_resource:service'] }
```

The last entry makes a service's status the worst of the resources that run
it.

An entity can also report its own status through an enum field of `red`,
`amber`, `green`, and `grey`, named by `status: { field: health }`. Write a
`health_reason` string beside it whenever the value is not green: the hub
shows it next to the status wherever the status is shown, so a person sees
why without reading the pusher. A timestamp in the reason, such as
`a client secret expires 2026-11-12T08:03:00Z`, is shown as a span from now.
Red is for something broken or about to break now; something that needs
attention before it breaks is amber.

## Currency

The hub has one number type and no decimal. Keep money as a whole number of
the currency's smallest unit, and say so in the field:

```yaml
cost_cents: { type: number, format: { kind: currency, currency: USD, minor: true } }
```

`123456` is shown as `$1,234.56` in tables, cards, and the entity page, and
the editor takes `1234.56`. The format is display only. The field is still the
stored number to a sort, a filter, an aggregation, and a calculation, so a sum
of cents is exact. A value with a fraction is refused on a `minor` field. A
`currency` is a three-letter ISO 4217 code, and only a `number` has a format.

## What belongs in the catalog

Every blueprint is one of four kinds. Decide which before adding one, and say
which in its description.

If an item carries its own data and identity, it is an entity, not a data
point (ORY-3009). A data point cannot hold its own fields and links, and
fields and links are what let a thing relate to the rest of the catalog.
Ask four questions. A thing is an entity when the answers are yes, yes,
business, yes:

1. **Identity.** Does it have its own name or id a person would use: the
   call from that customer at 2:10, invoice 4471, Tuesday's deploy? Nobody
   names one CPU sample.
2. **Relations.** Does it link to other entities people traverse? A call
   links to its queue, the agent who answered, the customer, maybe a
   ticket. A log line links to nothing.
3. **What makes more of them.** Does the business make more (a customer
   calls, a vendor bills, an engineer ships), or a clock or a loop (a
   scrape, a retry, a heartbeat)? The business means an entity; a clock or
   a loop means noise.
4. **One at a time.** Does anyone ask about a single one? If only the
   aggregate matters, it is noise.

Then pick its kind:

| Kind | What it is | How long it stays |
| --- | --- | --- |
| Inventory | A thing that exists now and whose state changes: a service, a repository, a pipeline, a machine, a subscription, a call queue. It carries its current status, and each push overwrites it | While a source still sees it |
| Record | Something a person acts on and answers for, then closes: an invoice, an incident, a help desk ticket, a risk | Its retention, said in its description |
| History | Something that happened and is finished, worth counting or asking about one at a time: a release, a deployment, a phone call | Its retention, set as `lifecycle.expire` |
| Noise | Anything that fails the four questions | Never kept |

The parts inside an entity are fields on it, not entities: a call's legs
and transfers, a pipeline's job steps. Samples about it, such as audio
quality per stream, stay noise.

A record earns a blueprint when a person acts on it, it links to inventory,
losing one is a real gap, and its number grows with the business rather than
with machine activity.

History is allowed only with `lifecycle.expire`, counted from the field that
says when it happened:

```yaml
lifecycle:
  expire: { after: 730d, field: released_at }
```

Name the field whenever the source knows when the thing happened. Without
one, age counts from when the hub first saw the entity, so a record a source
brings in late, or again after a backfill, lives a full term from then. A
record whose field already says it is past the term is never brought in. The
hub keeps when each entity's age counts from and reads only what is due, so a
kind of a million costs a pass what leaves and what changed.

History is not checked for its links as inventory is: a record pointing at
what is gone, or at nothing, is no gap, and the findings for a dangling
relation or an entity connected to nothing pass it over. Mark a relation of
history `required` only when a record without it is a real gap: that finding
still reads every record of the kind.

Noise is never a blueprint: a run, a build, a job execution, an intermediate
build output such as a package handed to a deploy, a commit, a log line, a
metric sample a scrape takes, or an alert below incident level. The
inventory entity carries the latest result, and a link goes to the system
that keeps the rest. A fact the business makes one at a time, with its own
fields and links, is no metric point, however many there are: run the four
questions.

What a model costs the hub shows on its Load page, and a hub may hold it to
budgets set there. Five habits keep a model inside them:

- **Send what changed.** A value that moves on every run, such as a time the
  source looked or a counter, makes every push a change, and each change is
  derived again with everything that reads it. Leave it out, or round it to
  what a person needs.
- **Count what repeats.** A counted column is counted under the grid on
  every build. Mark a text, address, or person field a chip when a few
  values repeat across many rows, such as a state or who asked; leave a
  name that is nearly always new, a street address, or an id as text. A
  chip of many values, such as a version, keeps its look with its count off
  (`spread: false`). The Load page's **Columns: counts** says which fit each
  way.
- **Let what happened expire.** History without `lifecycle.expire` grows
  for ever, and every grid of it counts every row.
- **Roll up in steps.** A field that aggregates over thousands of entities
  is worked out again when any one of them changes. Aggregate onto the
  thing one level up, and from there onto the next.
- **Count plainly.** A `count` of who points in along one hop, with no
  `where` and no window, is counted in the database: it reads none of what
  it counts, so a group of a hundred thousand costs one statement when one
  joins or leaves. Any other aggregation reads every entity it covers each
  time; for counts by week or by a value over a large group, ask a saved
  query instead of keeping a field.
- **Read once and listen.** A consumer pages through a list once, keeps what
  it read, and follows the events stream for what moves. One that pulls
  whole lists in a loop is held by its budget of calls.

How a measure moved over time is not a blueprint either. Mark the derived
field `history: { keep: 730d }` and the hub keeps a point each time its value
moves; a `trend` field with `history: { of: <field>, every: 1w, last: 104w }`
draws it. `metric: true` exports the field as a gauge for dashboards and
alerts on recent windows. Mark only the few measures someone watches: each
marked field is a point per entity on every move and, with `metric`, a series
per entity.

Some things go by more than one id: a cloud's directory may know one app by
the id you made its key and by another it uses in grants. Keep the second as a
`string` field and mark it `identifies: true`. A run's plan that could give
only that id then says the thing's title and links to it. An entity's key
needs no mark. Mark only ids that are the thing's own, never the id of
something it points at.

### A fact its owner confirms

A value that is a fact about one thing, such as how critical a workload is
or what data it holds, is a field on that thing, never a decision record
per thing (ORC-0079). The thing's owner, by the catalog's own ownership,
confirms it. Only a choice that departs from the standard for that thing
is a record, in its program's registry.

Give the field an action that sets it. Its rules let the owner set it at
once and hold anyone else's run until someone the rules let in without
approval, the owner, says yes. A `record` backend writes the field on the
thing itself:

```yaml
- id: set_criticality
  title: Set how critical it is
  description: Sets the program's criticality class. Its owner confirms it.
  blueprint: program
  inputs:
    criticality:
      type: enum
      title: Criticality
      values: [Critical, High, Standard, Low]
  access:
    rules:
      - { owns: true }                                     # the owner sets it at once
      - { grants: [{ path: teams, values: [platform] }], approval: true }   # anyone else asks, the owner says yes
  backend:
    type: record
    source: program-facts
    blueprint: program
    key: "{{ entity.key }}"
    mode: enrich
    fields: { criticality: "{{ inputs.criticality }}" }
```

An agent that knows the value for many things asks them as one change set
(`propose_changes`), and each owner approves theirs on one page. The
field's description says who confirms it, not a record that sets it.

### An example: a support phone queue

A support team takes calls into a phone queue.

- **The queue** is Inventory: it exists now, and its state (open, agents
  signed in, calls waiting) changes.
- **Each call** is History. It has its own identity (the call from that
  customer at 2:10), the business makes more (a customer calls), and
  people ask about one (did anyone call that customer back?). Its fields:
  how long the caller waited, who answered or that it was missed, how long
  they talked, the caller's number, whether a callback was done. Its
  relations: the queue, the agent's person, the customer. It expires after
  about 730 days, so a year can be compared with the one before.
- **A call's legs and transfers** are fields on the call.
- **Audio quality samples** per stream are noise.

Check the volume before you add it: tens of calls a day is about the scale
of deployments, well inside the budgets the Load page shows. A source that
makes thousands an hour needs its budget checked first.

The phone system keeps its call records for 30 days. So the rule under
Datasets, that a table kept and queried well elsewhere is a dataset, does
not apply: nothing outside keeps the calls long enough to answer a year
later.

## Reports

A report is a team's recurring summary kept in the hub: a weekly view of
test runs, a month's costs, a fleet's health. It is defined once and
published again and again, by a person or a schedule, and every published
copy is kept to read and compare later. The hub keeps both itself, in two of
its own blueprints:

- **Report** (`orrery_report`), inventory: one report people own. It holds
  its owner, its layout and the layout's version, its data sets, its
  writer, its recipients, its readers, whether it is closed to its home, and the newest edition's summary and headline
  numbers. It belongs to one home, usually a team, through a
  `home_<blueprint>` relation. Its schedules are the schedules of its
  publish action, under **Schedules** on its page.
- **Report edition** (`orrery_report_edition`), history: one published copy.
  It holds its number, when it was published, what it said in a line, its
  headline numbers, the layout version it used, who or what started it,
  and links to its body and its data. It expires `REPORT_KEEP_DAYS` (730 by
  default) after it was published.

A run is noise, and never an entity. An edition is something people read
and compare, as a release is.

Whoever may see a report's home sees the report, its owner always sees it,
and whoever sees a report sees its editions. Its owner, the people who own
its home, and admins change and publish it. An admin may widen who sees
reports under Access, as for the hub's other blueprints.

A report may be **closed to its home** (ORY-2009), for a report about a
home's own people that only a few of them may read. It keeps its home, but
nobody sees it for seeing or owning the home: only its owner, its readers
(its editions alone), and admins see it, and only its owner and admins change
it. Whatever an admin opens the report blueprint to, a closed report stays
closed. Its owner closes or opens it with **Close or open**
(`orrery_report_close`), which must be told which, or makes it closed from
the start with **New report**'s `closed`, so it is never open for a moment.
Opening it again gives its home back what it had. Each change is in the
report's history with who made it, and the access review counts how many
reports are closed.

A report may also name **readers** (ORY-2007): people, by sign-in address, who read
that one report's published editions though they may not see its home or
the data behind it. It hands one person one report without opening a whole
home or an audience to them. The edition is the boundary: a reader sees the
report's page and each edition exactly as it was published, its body and the
data it kept, and nothing live. They see no layout or its versions, no saved
query, no preview, no schedule, and not the report's home; they cannot
change or publish it; and the report's record and its editions stay out of
their catalog. What an edition links to keeps its own access: a reader who
follows a link to something they may not see is refused as anywhere else.
The report is on their Reports page, and their agent reads it the same way
with `get_report` and `open_link`: editions alone, and no action to run on
it. Whoever may change the report sets its readers with **Change readers**
(`orrery_report_readers`). Taking a reader off ends what they read at once,
and every change to the readers is in the report's history with who made it
and when. A reader may be a recipient too, and is then sent each edition.

People meet reports on the **Reports** page: the newest editions first, then
their own. A report opens on its newest edition; its record, its schedule,
and its layout stand one click behind it. A home's own page lists its
reports.

**The Query page shapes; a report composes.** A report puts saved queries in
order, says what changed in words, freezes the result as an edition, and
sends it. It has no filters for its reader, no drill-down, no visuals beyond
its blocks, and no math of its own beyond a stat over a column. A
number or a chart is changed in its query. What a reader must click to
change belongs on the Query page, or in the estate's analysis tool, and a
report links to it.

### Designing a report

A report is read at a glance. People open it to see how a thing stands and
where it moves, and a picture shows that faster than rows of numbers. These
rules hold for every report an agent writes or changes:

- **Pictures first.** Every section opens with a chart, a flow, a
  scorecard, or stats. A table is the exception: it is for rows a reader
  must read as text to act on, such as an error to fix or a name to chase.
  It stands last in its section, with a `limit`, and only the columns that
  act needs.
- **A table never repeats a picture.** Every block's rows stay one click
  away on the page: **Rows** opens them, **Excel** downloads them, and
  **Open query** opens the saved query behind them. A grid is never needed
  to make the data available, so never add one for that.
- **Pick the form from the question:**

  | The question | The form |
  | --- | --- |
  | What share of the whole is each kind (space, cost, time)? | A `flow`, or stacked `bars`; in a table, a `split` cell |
  | How did it change over time? | A `trend`, or upright columns (`direction: columns`), with `lines` for a target or the day something changed |
  | How do these things compare? | `bars` of rows, coloured by `color` or chipped by `tag` |
  | How far along is it (a backfill, a migration, a fill)? | A stat with `also` (done / total), and stacked columns of done, partly done, and left |
  | How healthy is each thing? | A `scorecard` with its `mark` and a `trend` |
  | How fresh is it, or how far behind? | A stat judged with `good` and `bad`, with a `spark` |

- **A head ribbon.** The report opens with one stats block before its first
  heading: 4 to 8 judged numbers, one of them the `lead`, each with a
  `spark` where a daily series exists.
- **Shape each data set for its picture.** Never one wide grid per source,
  one row a thing and many columns: only a table can show that. Build a long
  series for a trend (one row a day or a month, oldest first), a breakdown
  for a flow or bars (one row a part), and one row a thing with trend
  columns for a scorecard. More, narrower data sets are right. The saved
  query or the tool does the shaping, since a report does no math of its own.
- **Cover what the subject has.** Not only what the first query hits:
  volume and size, rate over time, freshness, completeness, failures, and
  load or cost, each where the subject has it. Show the short window (a week
  or a month) and the long one where the history exists.
- **A floor.** At least as many pictures as tables. A section that is only
  a table needs a reason a picture cannot give.
- **Read it back.** Preview the edition before you publish, and walk each
  question the person asked. Each is answered by a picture they read at a
  glance, or the report is not done.

The example under The layout follows these rules.

### The layout

A layout is a short Markdown document. Front matter names the data sets and
the writer. Then come headings, plain paragraphs, and fenced blocks. Each
block is a small YAML map. Nobody writes HTML: the hub draws every edition
in one style, for its page and for mail.

````markdown
---
writer: write_prose            # a runner tool on orrery_report; needed only for narrative blocks
covers: 7                      # the days each edition covers, its publish day the last; or day, week, month, or quarter (Periods, below)
data:
  daily: { query: q_8f2c }     # a saved query, read as the report's owner: one row a day, oldest first
  by_stage: { query: q_51d0 }  # grouped by stage, adding up minutes
  by_suite: { query: q_7a19 }  # one row a suite: its stage, minutes, results, and four weeks of pass rate
  flaky: { tool: flaky_tests, entity: repo:api, inputs: { days: 7 }, behind: q_3e07 }   # a runner tool, called as the owner; behind: the saved query of the rows its numbers come from
---

# Weekly test automation

```stats
data: daily
items:
  - { name: pass_rate, title: Pass rate, of: last, column: pass_rate, unit: "%", good: 95, bad: 90, spark: pass_rate, lead: true }
  - { name: passed, title: Passed, of: sum, column: passed, better: up, spark: passed }
  - { name: failed, title: Failed, of: sum, column: failed, good: 0, bad: 10, spark: failed }
  - { name: minutes, title: Minutes, of: sum, column: minutes, unit: " min", better: down, spark: minutes }
  - { name: suites, title: Suites, data: by_suite, of: count }   # an item may count its own data set
  - { name: flaky_tests, title: Flaky tests, data: flaky, of: count, good: 0, bad: 5 }
```

```narrative
data: [daily, by_suite, flaky]
instruction: Say in two sentences how the week went, and name the worst suite.
```

## Day by day

```chart
type: trend
title: Pass rate
data: daily
x: day
y: [pass_rate, last_year]
dashed: [last_year]            # drawn as a dashed line, its key dashed too
max: 100                       # the top of the axis; min the bottom
axes: full                     # even gridlines with values, up to seven labels along the bottom
ends: true                     # each line named at its end with its last value
lines:
  - { y: 95, label: Target }              # dashed, across at a value
  - { x: 2026-03-02, label: New runner }  # dashed, upright at the point whose x says it
```

```chart
type: bars
direction: columns             # one upright column a row, time along the bottom
title: Runs a day
data: daily
x: day
y: [passed, failed, skipped]   # several columns stack
colors: [good, bad, plain]     # a role (series, good, watch, bad, plain) or a hue, one a column
key: amounts                   # each part's total after its name in the key
```

## Where the minutes go

```flow
title: Minutes by stage and suite
colors: { Build: blue, Test: teal, Deploy: purple }   # a node and the bands at it in its colour
links:                         # each row of a data set is one link
  - { data: by_stage, from: "All runs", to: stage, value: minutes_sum }   # quoted: a node's own name
  - { data: by_suite, from: stage, to: title, value: minutes }            # bare: a column, whose value names the node
```

## Suites

```scorecard
title: Suites
data: by_suite
label: title                   # what names each row; left out, the first column
columns: [pass_rate, nights_lost]
health:
  pass_rate: { good: 95, bad: 90 }
  nights_lost: { good: 0, bad: 2 }
trend: { columns: [week_1, week_2, week_3, week_4], title: Four weeks, good: 95, bad: 90, as: line }   # as: bars, the default, or line
mark: { title: Health, names: { good: Healthy, watch: Watch, bad: Act } }                             # the mark as its own last column
```

```chart
type: delta                    # trend, bars, or delta
title: Failures against last week
data: by_suite
x: title                       # the label, or the column along the bottom for a trend
y: failed                      # the number; a trend takes a list
```

## Flaky tests

```chart
type: bars
title: Failures by test
data: flaky
x: test
y: failures
note: last_seen                # a text column written after each bar
```

```table
data: flaky
columns: [test, failures, last_error]   # the error is what a reader acts on, so it stands as text; left out, every column
limit: 10                      # at most 200
health:
  failures: { good: 0, bad: 5 }   # marks each number: on track, to watch, or off track
wrap: [last_error]
```
````

That layout is what a report should look like: a ribbon of judged numbers,
then one section a question, each opened by a picture, and one short table
last, for the errors a reader must read to act. The rest of each block's
options follow one at a time. They are pieces to borrow, not a report:

````markdown
```chart
type: bars
title: Hours by month
data: hours
x: month
y: [ops_hours, web_hours]
stack: false                   # each column its own bar, side by side under the month
colors: [purple, teal]         # a hue: blue, orange, green, purple, teal, pink, gold
```

```chart
type: bars
data: by_team
x: team
y: hours
color: tint                    # a column holding each row's colour word, such as grey for other work
```

```chart
type: bars
data: by_crew
x: crew
y: [planned, unplanned]
tag: shift                     # a chip of each row's shift before its label
```

```chart
type: trend
data: weekly
x: week
y: [rate]
lines:
  - { y: { column: goal, of: first }, label: Goal }   # across at a value of the chart's own data
  - { changes: version, label: "Version {{ to }} replaced version {{ from }}" }   # upright wherever the column changes
```

```stats
data: backfill
items:
  - { name: done, title: Backfilled, of: last, column: done, also: { column: total }, spark: done, lead: true }   # 41,200 / 60,000, drawn larger
  - { name: open, title: Open, of: last, column: open, note: summary }   # a text column written small under the number
  - { name: score, of: first, column: score, better: up, spark: editions, change: { column: day_change, words: since yesterday } }   # its own line across editions, its change from the data
```

```table
data: suites
columns: [title, passed, failed, runs]
groups:
  - { title: Results, columns: [passed, failed] }
totals:
  title: All suites
  columns: { passed: sum, failed: sum, runs: { ratio: { of: passed, over: runs } } }
blanks: dash                   # an empty number reads as a dash
```

```table
data: teams
columns: [team, owner, code, tags, used, build, trend, hours, change, about]
cells:
  code: { as: code }                                # a short id in a monospace chip
  used: { as: bar, max: 1, target: 0.8 }            # a bar, a tick at its target
  build: { as: split, from: [build, run, idle] }    # one bar of several columns, a key under the table
  trend: { as: spark, from: [w1, w2, w3, w4] }      # a small line; left out, the cell's own list
  team: { dot: tint }                               # its words after a square of the row's colour word
  owner: { tag: role }                              # its words, then a small chip of the row's role
  tags: { as: code, split: ", " }                   # a chip for each code the value lists
  change: { tone: change_tone }                     # its words in the tone the row names: good, watch, or bad
  hours: { strong: below_standard }                 # bold where that column of the row is true
wrap: [about]                  # opens wider for its text; every text column wraps whole
signed: [change]               # +12 on a gain, −4 on a fall, 0 with no sign
```

```table
data: parts                    # a tool's data set: a saved query filters its own rows
columns: [title, state, mttr]
where: { column: state, not: not_applicable }      # leaves out the rows whose state is not_applicable
group:
  by: pillar                                       # a heading row before each pillar's rows
  names: { reliability: Reliability, security: Security }
  order: [reliability, security]
  bar: { column: pillar_read, max: 100, unit: "% read" }   # Reliability [bar] 77% read
cells:
  title: { note: next_step, before: "Next: " }      # a muted second line under its words
  mttr: { as: change, was: mttr_before, better: down }   # 0.6 → 1.2 h, the now in its tone
```
````

| Block | What it shows |
| --- | --- |
| `stats` | Headline numbers. Each item's `of` is `count`, `sum`, `avg`, `min`, `max`, `first`, or `last` of a `column`. Its `name` is the number every edition keeps; `title`, `unit`, `decimals` (0 to 4), and `better` (`up` or `down`) say how it reads. A number in `%` changes in points: one that went from 15.6% to 17.0% says `▲ 1.4 pt`, on its tile, in the line over the report's numbers, in a comparison of two editions, and in mail; any other keeps its own unit (`▲ 13 h`). An item counts the block's `data` unless it names its own `data`, so one block shows numbers from several data sets side by side, as one grid; a block whose every item names its own needs no `data`. Each shows its change since the edition before. With no `items`, it shows what its data set brings: each total its saved query adds up (kept as `<data set>_<column>`), or how many rows it holds. A number over a column shown as money, or a total of one, is said as money, and so is its change; a `count` is a plain number, and an item's own `unit` wins over its column's format. An item's `note` names a text column (of the item's own `data`, else the block's) whose value in the first row is written small under its number, such as `4 of 21 resolved`; it is words only, and the number is unchanged. A judged tile with a note wears its mark along its left edge. An item's `spark` names a number column of its data set, bare or as `{ column }`: its values row by row, the last 24, are drawn as a small line under the number, its last point a dot in the tile's mark, so order the query oldest first. `spark: editions` draws the number's own values across the report's editions instead, the last edition of each day on the report's clock (for a report that covers periods, the newest revision of each), this edition last; a column named `editions` is written `{ column: editions }`. An item's `change: { column, words }` reads how far the number moved from the first row of a number column of its data set, in place of its change since the edition before, and says it with its `words`, such as `▲ 2 since yesterday · better`; `better` still says which way is good. An item's `also` is a second number written after the first with a soft slash, such as `240 h / 465 h`: the same `of` over another column, named bare or as `{ column, unit, decimals }` where it is said otherwise than the first; its change and its mark are the first number's. `lead: true` on one item of a block draws its number larger, in the same place in the grid, with its small line. On the page, the stats blocks that come before the report's first heading under its title are its headline numbers, drawn as a ribbon at its head, one row for each stats block, in order, each tile with its `lead`, its `also`, and its own `spark` (left out, its trend across editions); a stats block under a heading stays in its section, drawn the same, with its change since the edition before. |
| `chart` | `trend`: a line for each `y` column along `x`, in the rows' order. `bars`: one bar a row. `delta`: each row's `y` beside the same `x` in the edition before. What it leaves out it takes from its data set: a grouped query's groups and the column its own chart adds up, else bars of the first number column by the first column. Where every `y` column is shown in one money format, its values, axis, and labels are said as money; columns of mixed formats are plain numbers. A time along `x` is drawn as a date, and as a month (Jan 2026) where every point is the first of a month at midnight UTC. A trend's line breaks where a point is missing. **Stacked bars**: `type: bars` with `y` a list (up to 8 columns) draws one bar a row, its parts end to end in the series colours, every row on the scale of the largest row's whole, with a key under it naming each part by its column's title; a part that is zero or empty draws nothing. **Grouped bars**: `stack: false` on the same chart draws each `y` column as its own bar, side by side under the row's label, which is written once to the left of the group; every bar is on the scale of the largest bar and says its own amount at its right. A grouped chart takes no `note`, since a note is one a row and each bar already says its amount. A column that is zero or empty in every row draws no bar. `key: amounts` on bars of several `y` columns writes each part's total over the rows the chart draws after its name in the key, in the chart's number format, such as `Approved 412 · Waiting 31 · Open 9`; left out, the key names the parts alone. **The key** under bars of several columns names only the columns that are above zero in at least one row the chart draws, and every chart's key ends its block with a paragraph's room under it. `colors`, one a `y` column, names each column's colour, stacked or grouped: `series`, the palette's colour at the column's place; a mark, `good`, `watch`, `bad`, or `plain` (`grey`, `gray`), so parts read as passed, failed, and not run; or a hue of the palette by name, `blue`, `orange`, `green`, `purple`, `teal`, `pink`, or `gold`, the same colour `series` gives the column at that hue's place, so `purple` is always the palette's purple. `note` on a stacked chart or a chart of one column names a text column written after each bar in place of its amount, such as `87 of 91 passed, 96%`. **A trend's axis**: `max` fixes the top of its axis (100 for a percentage) and `min` the bottom, from 0 where no value is below it; `axes: full` draws five even gridlines with their values and up to seven labels along the bottom, spread evenly; `ends: true` names each line at its right end with its last value, the names kept apart, in place of the key; where the chart is drawn narrower than 480 pixels, as on a phone, the names and last values go in the key under it instead. On the page a trend and columns draw at their block's width, their text at its normal size; in mail a trend is the same picture, carried in the mail as an image (see the mail, below), and columns keep a fixed width. **Columns**: `direction: columns` on `bars` stands each row's bar upright over a bottom axis, as one a week or a month, with even gridlines and their values from zero; it stacks, groups (`stack: false`), and takes `colors` and the key as bars of rows do, and `max` fixes the top of its axis. It takes no `note`. **Lines**: `lines` on a trend or on columns is a list of dashed lines, at most 6: `{ y: <number>, label }` across at a value, such as a target, its label at its right (left out, the value), and `{ x: <value>, label }` upright at the point whose `x` is that value, as written or as shown, with a few words at its top, such as the week a change began. A line at a point an edition does not hold is left out of that edition. `{ changes: <column>, label }` stands an upright line at each point whose value of that column differs from the last point before it that held one, such as where a rubric's version changed; its label may say `{{ from }}` and `{{ to }}`, the values before and at the point (left out, `from → to`), and where the column never changes nothing is drawn. A line's words never cover a series, a point, or another line's words: each stands where it wants (at the right, just above a line across; at the top, beside a line upright) when that place is free, else on the other side of its line or further along it, and where no place along it is free, in a row above the plot, a line across saying its value first (`80 Provisional below`). A line's `y` may be `{ column, of }` in place of a number: `of` (`first` where left out, else `sum`, `avg`, `min`, `max`, or `last`) over that column of the chart's own data set, as a stats item reads one; where the data holds no value there, the line is left out. Bars drawn as rows have no axis and take no lines. **Dashed series**: `dashed` on a trend names the `y` columns drawn as dashed lines in their own colours, such as the same week a year before; the key draws each line as it is drawn. **Row colours**: `color` on bars drawn as rows of one column names a column holding each row's colour word, the words `colors` takes; a row with no word, or one it does not know, keeps the default. **Row chips**: `tag` on bars drawn as rows, of one column, stacked, or grouped, names a column whose words stand in a small chip before each row's label; a row with no words has no chip. Where the row is narrow its label wraps, taking a line of its own under the chip where it must; neither cuts. |
| `flow` | One graph of bands, left to right, from `links`: a list of maps, each `{ data, from, to, value }`. Each row of `data` is one link from `from` to `to`, as wide as its `value`, a number column. A bare `from` or `to` is a column, whose value in the row names the node; a quoted one is a node's own name, the same for every row. A column whose name would read otherwise is spelled out as `{ column: "Team, name" }`. Nodes of one name are one node, and links between the same two nodes add up, across lists too. Each node stands in the column of its longest way from a node nothing flows into. A row whose ends or value are empty, or whose value is zero, is no link; one below zero is left out and counted under the flow. Links between quoted nodes that loop are refused with the line of the link that closes the loop; a loop only the rows make, or more than 80 nodes, is a gap. Where every list's `value` is shown as money, every amount is. A flow reads up to 24 lists. `colors` is a map of node names, each to a colour word `colors` on a chart takes (`colors: { Planned: blue, Unplanned: orange }`), so a kind is one colour on every chart of a page: a node with a colour draws in it, and `plain` draws a node in the plain ink a stacked chart's `plain` takes. A band takes the colour of the end `colors` names, and the end it enters where it names both, so a plain middle node feeds coloured kinds (`colors: { Booked: plain, Repairs: blue, Training: green }`) and the bands into it from unnamed sources are plain. A node with none takes the palette's colours in turn, passing over those the layout named, so a plain node never reads as a named kind. A name no node has colours nothing. |
| `table` | The rows of a data set, the first `limit`. `health` judges a shown column's numbers by two marks. A column of a datetime field reads as a date and time on the report's clock (`Nov 30, 2026, 9:09 AM CST`), here and in a `scorecard`. Each table downloads as an Excel workbook of every row its edition kept, in its columns, a datetime as a date-time value on the same clock. On the page a table fits its width before it scrolls: each header wraps at its spaces, up to three lines; a column of numbers is as wide as its widest value or its header's widest word; a drawn cell gives back width down to a floor, then text columns do, each down to its longest word; a column of code chips never stands narrower than its widest chip, its chips stacking one a line where it is narrow; a text column is never cut: it grows to show its text on one line where the table has room to spare, and wraps it whole where it has not. Only a table that still cannot fit scrolls sideways, its first column staying put, and then a text column keeps a width to read at. A `scorecard` fits its box the same way, its label and every text column wrapping rather than cut. A table of up to 40 rows shows every row; a longer one scrolls inside its own box under a header that stays. `groups`, a list of `{ title, columns }`, heads columns that stand side by side with a header row above theirs, each group drawn with a line at its edges. `totals: { title, columns }` adds a bold last row: its first cell says `title` (Total where left out), and each column it names shows `sum`, `avg`, `min`, or `max` over every row the data set kept, not only the first `limit`, or `{ ratio: { of: <column>, over: <column> } }`, the sum of one over the sum of the other as a percentage. A total is said as the cells above it where its column names a unit or places, and a ratio otherwise as a percentage to one place. The totals row is the download's last row too. `blanks: dash` writes a dash in an empty cell of a number column. `signed`, a list of number columns it shows, here and on a `scorecard`, writes each with `+` on a gain and a true minus `−` on a fall, in the column's own format (`+$1,200`, `−4.5%`), and no sign on zero or on what rounds to it; its total too. The download keeps the plain number. A stat's change and a delta chart say a fall with `▼` and its size, never a minus. |
| `scorecard` | One row a thing: its name, a mark for the worst of its judged numbers, its `columns`, and its `trend` as small bars, one a column, oldest first (at most 12). `health` judges a column, shown or not: one it does not show marks the row and colours no cell. `good` and `bad` on `trend` judge each bar; a zero stands as a line on the floor, and a week not read as nothing. `as: line` on `trend` draws each row's trend as a small line, broken where a point is missing, its last point a dot in that point's mark; a mail draws the same line, as an image. `mark: { title, names: { good, watch, bad } }` draws each row's mark as its own last column, a pill with the mark's shape and that word (left out, Health and the mark's own names), in place of the mark beside its name. |
| `wrap` | On a `table` or a `scorecard`, a list of the columns it shows that open wider for their text, wider than a number's and never the whole table. Every text column shows its whole text on as many lines as it takes, on the page and in print, named here or not. A table fits the page before it scrolls: its text columns give back width, the widest first, down to a floor, a number column is never narrower than its widest value and its title, and a drawn cell or a column a person widened keeps its width; it scrolls sideways only when the floors still do not fit. |
| `group` | On a `table` or a `scorecard`, heading rows over its rows by a column: `group: <column>`, or `{ by, names, order, bar }`. Each value of `by` heads its rows, the heading saying the value, or the words `names` maps it to. The groups stand in the data's order, or `order`'s, a list of values, those it leaves out following in the data's order; rows keep their order within a group. `bar: { column, max, unit }` draws a bar in each heading of the number its group's first row holds in `column`, up to `max` (left out, the largest of the headings'), said after it with its `unit`, such as `Reliability [bar] 77% read`. A group with no rows has no heading. Its download holds the rows in the same order, the heading's words as its first column. |
| `where` | On a `table` or a `scorecard` over a tool's data set, the rows it keeps: `{ column, is }` those whose value of the column is one of `is`, a value or a list, or `{ column, not }` those whose value is none of `not`. The block's count and totals are of the rows it keeps, and its download holds those alone. A saved query filters its own rows: a block over one takes no `where` (ORY-5005). |
| `cells` | On a `table` or a `scorecard`, by a column it shows, how that column's cells draw: `{ as: bar, max, target }` a bar up to `max` (left out, the largest it shows) in the cell's mark, a tick at `target`, and its value beside it; `{ as: split, from: [<column>, ...], colors }` one bar of several number columns of the same row, each piece as long as its share, in `colors` as a stacked chart's, with a key under the block naming each; `{ as: spark, from: [<column>, ...] }` a small line of those columns, oldest first, or, left out, of the cell's own list of numbers; `{ as: code }` the value in a small monospace chip, for a short id, and with `split: ", "` a chip for each piece the value lists; `{ dot: <column> }` its plain words after a small square in the colour word that column of the same row holds (a mark's shape where the word is `good`, `watch`, or `bad`), none where it holds none; `{ tag: <column> }` its plain words with a small chip after them holding that column's words for the same row, none where it holds none, and beside `dot` too; `{ tone: <column> }` its plain words written in the tone that column of the same row names, `good`, `watch`, or `bad` in any case, with no mark's shape, so a fall is red where a threshold over the whole column is the wrong tool (pair it with `signed`, so the words say what the colour does); `{ strong: <column> }` its plain words in bold where that column of the same row is true, the word `true`, or a number that is not zero; `{ note: <column>, before }` a second line under its words, small and muted, holding that column's words for the same row after the fixed words `before`, such as `Next: ` (none where the row holds none). A row with no word, or a word it does not know, writes its words plain. The five stand together on one cell, and a column `health` judges keeps its own mark's colour. `{ as: change, was: <column>, better }` says the cell's number beside what it was, a number column of the same row: the was muted, an arrow, then the number bold, `0.6 → 1.2 h`, the unit the two share said once; where they differ as written and `better` (`up` or `down`) says which way is good, the number is in its mark's tone with the mark's shape, and plain where they do not; an empty one is `none`, and a cell with neither is empty. A scorecard's `label` column is its row's name and draws as text; it takes only `{ tag: <column> }` and `{ note: <column>, before }`. The cell's value is still its plain value: its tooltip, the download, and Markdown say that. |
| `narrative` | Prose written by the writer from the data sets it names, and the headline numbers. The writer may use a little Markdown, which the hub draws: headings, lists, tables, bold, italic, code, and links to an http address. Everything else is shown as text. A later block that says only `rest: true` goes on from it: the narrative then stands as its first paragraph alone, set apart as the lead, and the rest of its prose is drawn where that block stands. |

The shortest block names only its data: `data: cost` under `stats`,
`chart`, or `table` shows the saved query as the query shapes it. That is
what the form on the Reports page writes. It is a start, not a design: a
data set shaped as one wide grid shows only as a table. Shape each data set
for the picture it feeds (Designing a report, above).

A number is judged by two marks, `good` and `bad`, set together: on a
`stats` item, or for a column under `health`. Higher is better where `good`
is the larger, and lower where it is the smaller. A number at or past `good`
is on track, one short of `bad` is off track, and one between is to watch.
Each is drawn as a shape with a name and a colour. A layout sets no colour of its own: a stacked bar's `colors` names a mark or plain, never a colour.

A mail opens with the report's home, its title, and its date in the time
zone of the schedule that fired it, or its owner's when a person published
it. A mail's pictures are the page's: a `trend`, with its axis, its lines,
and its end names, every small line of a stat, a scorecard's `as: line`, and
a `spark` cell. Each goes as a PNG at twice its size, on a white ground in
the hub's face, carried in the mail and named by its content id, so every
client shows it without loading anything, and its words say each series'
first and last values to a reader who sees no picture. A trend shows 600
pixels wide and shrinks to a phone's width. The page served as a body to
forward writes the same pictures into itself. A mail holds at most 64
pictures and a megabyte of them: past that, a picture is drawn as table
cells, a trend as columns.
A `flow` in a mail is its links as bars, read left to right: each node that
flows on is a line with its amount, and under it a bar for each link it
sends on, as long as that link's share of it, with the amount and the share.
On the page a flow also folds its links into a table under the picture.

Every chart part draws on the page in both themes and at a phone's width.
Where a place cannot draw one, it says the plain value instead:

| Part | Page | Mail | Excel download | Markdown section |
| --- | --- | --- | --- | --- |
| A stat's `spark` | A small line | The same line, as a picture | Not in it: stats have no download | The number alone |
| A stat's `change` | Its change and its words | The same | Not in it | The same |
| A `trend` | Lines on an axis | The same picture | Not in it: charts have no download | The chart's table of values |
| A chart's `lines` | Dashed lines with their words | On a trend, the same, in its picture; on columns, said in words under it | Not in it | Said in words under its table |
| `direction: columns` | Upright columns | Upright columns of table cells | Not in it | The chart's table of values |
| `cells` `bar`, `split` | Drawn in the cell | Drawn in table cells | The plain value | The plain value |
| `cells` `spark`, a scorecard's `as: line` | A small line | The same line, as a picture | The plain value | The plain value |
| `cells` `change` | The was muted, the now bold in its tone | The same | Each number in its own column | `was → now`, with the mark's shape |
| `cells` `note` | A muted second line | The same | Its own column | After the words with ` · ` |
| `group` | Heading rows, each with its bar | The same | Its words as the first column, rows in the same order | A table a group, under its heading |
| `where` | The rows it keeps | The same | The rows it keeps | The rows it keeps |
| `cells` `code` | A monospace chip, one a piece where it has `split` | The same chips | The plain value | Code, one a piece |
| `cells` `dot` | A coloured square before the words | The same square | The plain value | The plain value |
| `cells` `tag` | A small chip after the words | The same chip | The plain value | The plain value |
| `cells` `tone`, `strong` | The words in the row's tone, bold where it says | The same | The plain value | The plain value |
| `signed` | `+` on a gain, `−` on a fall | The same | The plain number | The same as the page |
| A chart's `tag` | A chip before each row's label | The same chip | Not in it | The chart's table of values |
| A flow's `colors` | Each named node and its bands in its colour | Each link's bar in its colour, a square before the node | Not in it | Its table of links |
| A chart's `key: amounts` | Each part's total after its name | The same | Not in it | The chart's table of values |
| A stat's `also` | After the number with a slash | The same | Not in it | The same |
| A stat's `lead` | A larger number | A larger number | Not in it | The number as the rest |
| A trend's `dashed` | A dashed line, with a dashed key | Its columns pale, its name marked ┄ | Not in it | The chart's table of values |
| A chart's `color` | Each bar in its row's colour | The same | Not in it | The chart's table of values |
| `wrap` | Whole, on several lines | Whole, as every mail cell is | Whole | Whole |

A plain paragraph of a layout may hold links, bold, italic, and code, as a
writer's prose does. A paragraph that is one link alone is drawn as a
button.

A tool answers a list of rows, each an object of column values. To say how
its columns read, it answers `{ columns, rows }` instead: each row a list of
values, and each column its id, or `{ id, title, unit, decimals, format }`,
where `format` is money as a field says it: `{ kind: currency, currency: USD,
minor: true }`. A table, a scorecard, and a flow head the column with its
title and say each of its numbers with its format, else its unit and places.
A column's id names it alone; its title may repeat, as when several charts
each show a column titled `Other` in their legends. A tool that names one id
twice reads as a gap. A unit that starts with a letter stands after a space (`1,141 days`); a
symbol stays joined (`96%`). A stat's `unit` reads the same way.
A saved query's columns bring their own titles, and their fields' money
format: in each row, and in a total that is a sum, mean, least, or most of
the column.

A saved query's column of url fields is a column of links. A table shows
each link by the place it points into, never its address: the tool's name
with its logo (Vantage, GitHub, Grafana), the field's own `icon` where it
names one, else the link's host. Name the column for what the link is (a
field titled `Log`, `Item`, or `Orrery run`), since the cell says only
where it goes. An edition keeps each logo it draws inside itself, so it
draws the same wherever it is read; a mail shows the place's name alone.

A column is named by its id or its title. Numbers always come from data
sets; only a narrative block reaches a model, and only with the data the run
read.

A layout that does not read is refused before anything runs, with every
problem and its line: an unknown block, key, or data set, a stat named
twice, a saved query the owner may not read, a tool that is no tool. Agents
check one with `check_report_layout`, and people see the same message on the
form. A data set that fails to read at publish, or a writer that fails, is a
gap the edition says, never a failed publish.

### Data sets and the writer

A **query** data set is a saved query, read in the owner's view, as its own
view shapes it. A view that groups gives one row a group: the values it is
grouped by, `rows` (how many it holds), and each total it adds up, as
`<column>_<total>`. Any other view gives its rows, narrowed and ordered. The
totals over every row ride along for a `stats` block. A **tool** data set is a
runner tool that prints a table as JSON: a list of objects, or
`{ columns, rows }`. It runs on `entity`, or on the report when it is a
tool on `orrery_report` and names none. A report reads at most 24 data
sets, and a data set keeps at most 5,000 rows.

A data set's **`behind`** names the saved query that holds the rows its
numbers are worked out from, such as one row a person a week behind a
median of projects a week. A reader opens it from the edition with **Open
query**, beside the block's **Rows** and **Excel**, and from a headline
number's trend, and the Query page reads it for the edition's period. A
query data set's rows are its own query's unless it names another. The
check refuses a `behind` the report's owner may not read; a reader who may
not read it is refused by the Query page, as anywhere else. The report
still composes: the rows are worked over on the Query page, never on the
report.

A saved query's conditions, and its view's, may say `@me` and the day names
(`@today`, `@yesterday`, `@tomorrow`, `@now`), as an agent's filter does: the
hub fills them in each time the query is read. For a person they read on
their own clock; for a report, as its owner, on the report's clock (the
schedule's zone, else its owner's). Yesterday is `gte "@yesterday"` with
`lt "@today"`, midnight to midnight, where `within: 1d` is the last 24
hours. A report that covers a period says `@periodStart` and `@periodEnd`
instead, so an edition published again reads the same days.

The **writer** is a runner tool on `orrery_report` with two inputs,
`instruction` and `data`. Its command calls whatever model the estate uses
and prints the prose to stdout. The hub never calls a model. The narrative
is what the writer wrote to stdout and nothing else: a note for whoever
reads its run (why it dropped a sentence, what it retried) goes to stderr,
where the run's log keeps it marked `stderr` and no reader of the report
ever sees it. A writer that fails gives no prose; the block says the tool
failed, with the run's summary, and never what it wrote to stderr.

`data` is JSON: `period`, the period the edition covers, where it covers one,
as its `name` and the moments it runs `from` and `until`; `headline`, the
edition's headline numbers by name; and `data`, each data set the narrative
names. Every moment in it, a cell of a datetime column too, is said as a
reader says it on the report's clock, its weekday first (`Mon, Dec 21, 2026,
8:39 PM CST`), so a writer never works out a day or a clock itself. A set is `{ total, columns, rows }`:
`total` is how many rows it holds, `columns` lists each column as
`{ id, title }` in order, and each row is an object keyed by column **id**.
The title is only the column's label, as a chart or a table shows it: two
columns may share a title, and each still reaches the writer under its own
id with its own value. An instruction names a column by its id. A set that
could not be read is `{ error }`. The writer is given the first rows of each
set while the whole stays within 60,000 characters.

```yaml
id: write_prose
title: Write a report's prose
blueprint: orrery_report
inputs:
  instruction: { type: text, required: true }
  data: { type: attachment, required: true }
backend:
  type: runner
  runner: reports-runner
  command: [report-writer]
  env: { INSTRUCTION: "{{ inputs.instruction }}", DATA: "{{ inputs.data }}" }
tool: { tier: read }
```

**A sentence with no model.** Where a narrative only says its numbers, use
`/report-say`, which the `orrery-telemetry-runner` image carries, as the
writer's command, with the same two inputs and the same `env`. The
instruction is then a template (Go's `text/template` between `[[` and
`]]`), so every number it says is one the edition holds, and one the
edition lacks is a gap, never a guess:

```narrative
data: [weeks]
instruction: >-
  It cost [[ usd (headline "spent") ]]
  [[- with change (last "weeks" "usd") (before "weeks" "usd") "from last week" ]], [[ . ]][[ end ]].
```

`headline NAME` is a headline number; `last`, `before`, and `first`, each
with a data set and a column, are that column in the set's last row, the
one before it, and its first; `rows SET` counts a set; `usd NUMBER`,
`percent PART WHOLE`, and `change NOW BEFORE WORDS` say a number;
`[[ .period.name ]]` names the period.

Every data set and the writer are read **as the report's owner**: a saved
query through their view, a tool with the tiers they hold. So a report
never shows what its owner cannot see, and the owner needs the writer's tier
on the report: the publish action carries it (`access.tiers: [read]`).

### Running a report

Everything a report does is an action with the `report` backend
(docs/actions.md, Reports): create, edit, put an older version back,
preview, publish, change recipients, change readers, close or open, and remove. An edit form fills the
current layout in with `default: "{{ entity.fields.layout }}"`. The hub
brings these actions itself (`orrery_report_new`, `_edit`, `_restore`,
`_preview`, `_publish`, `_recipients`, `_readers`, `_close`, `_hand`, `_remove`), so an estate
defines none to start; it defines its own beside them only to add an
approval or a rule.

A preview reads its saved queries afresh, since they are what its author
just changed, and takes a tool's rows from the newest edition while the
layout asks the tool the same; `fresh` reads everything. It keeps the
drawing with its run alone. A publish keeps the next edition and sends it to
its recipients through the notification desk, each only while they may see
the report or are among its readers. The letter is the edition itself, drawn for mail. A recipient
who never signed in is judged as they would be on arriving: the access
rules decide, not whether they have visited. To publish on a schedule, schedule the publish action on the
report; run now, pause, and resume are the schedule's.

**Hand over** gives a report to a new owner, with every schedule that
publishes it. Its data is read as them from then on, so the hub refuses the
move unless they sign in and can read every saved query and call every tool
its layout names, as its owner. An owner always sees their report, closed or
open.

**Move home** moves a report to another home, which whoever moves it must
see. Its owner, editions, readers, and schedules stay; only who sees it
through its home changes, and who owns the home may change it. A reader it
names by a relation of its home (`home:lead`) must name someone in the new
home too, or the move is refused. Handing a report over never moves its home.

**Print or save as PDF**, under the report's "…" menu (or the browser's own
print), prints the edition shown as a clean document: its home, title, period,
and when it was read at its head, then the edition alone, in the light
colours, at the width the page drew it and scaled to a Letter page. Nothing
else prints: a notice, a dialog, or a menu open over the page is left out, and
the report prints at full strength under it. A heading, the line under it, and
the first thing they name start on the same page; after that a part breaks
between its blocks, so no page is left mostly empty. A chart, a flow, a row of
tiles, and a table row never split, and a table runs over pages a row at a time
with its header on each, every row of it. Each page's foot names
the report, its period, and the page.

### Periods

A layout whose `covers` is `day`, `week`, `month`, or `quarter` publishes
one edition a period (ORY-5012). A period is named by its key: `2026-03-05`
for a day, `2026-W10` for an ISO week, Monday first, `2026-03` for a month,
and `2026-Q1` for a quarter. It runs from midnight on its first day to
midnight on the next period's, on the clock of the schedule that fired the
publish, else of its owner.

- **Which period.** The publish and preview actions take `period`. Left
  empty, they cover the period that last closed: a monthly report published
  on April 3rd covers March, and a daily report published on a morning
  covers the day before, midnight to midnight. `current` covers the period
  under way (ORY-5022): a monthly report published on April 13th with `current` covers
  April so far. Either is worked out on the clock of the moment the run was
  asked, in the zone below, so a run that waits for approval still covers
  the period it was asked in.
- **What it reads.** Every saved query is read as the catalog stood at the
  period's end, from the history the hub keeps (History, below): values,
  links, what existed, and every mirror, aggregation, and calculation worked
  out from them. A period not yet over reads the catalog as it is.
- **Naming the period.** A query whose conditions say `@period`,
  `@periodStart`, or `@periodEnd`, or whose columns show `$period`,
  `$period_start`, or `$period_end`, reads the catalog as it is, with the
  period filled in, the way `@today` is. Use it for something that keeps its
  own dates, such as runs that happened inside the period:
  `{field: finished_at, op: gte, value: "@periodStart"}` and
  `{field: finished_at, op: lt, value: "@periodEnd"}`. A runner tool that
  declares an input named `period`, `period_start`, or `period_end` is given
  it. Outside a report, such a query reads for the period it is given
  (`period=2026-W10` on its run, on the reader's own clock), and without
  one it is refused with a reason, never answered empty.
- **Its head.** Each edition says the days it covers, in its own zone
  ("Week 50 · December 7 to 13, 2026"); how far its data reaches, the whole
  period, or, for one read before the period ended, marked so far with the
  moment it reaches and the days still to come; and when it was read, with
  its revision, or that it is a preview.
- **Its words.** A heading, a plain paragraph, any block's `title`, and
  every title nested in a block (a stat's `title`, a scorecard's
  `trend.title`, `mark.title`, and `mark.names`, a table's `groups` titles
  and `totals.title`) may name the period, filled in on each edition and
  preview:
  `{{ period.name }}` as the head says it ("November 2026"),
  `{{ period.month }}` ("November"), `{{ period.previous_month }}`
  ("October"), and `{{ period.year }}` ("2026"). A week or a quarter names
  the month it starts in. A layout that covers a number of days holds none
  of them, and the check refuses any other name with its line.
- **Again.** Publishing a period again keeps the edition before as an older
  revision and shows the newest. A backfill reruns cleanly this way.
- **Late.** A past period published late lies in its own place. The
  report still opens on its newest period, and so do its list, its section,
  and `get_report`. The late edition is sent to the recipients as every
  publish is, named by the period it covers.
- **Before.** An edition's change since the one before reads the newest
  revision of the previous period, and the edition names which one it read.
- **Estimates.** Where a period is older than the history the hub keeps,
  each thing is read as the hub first knew it, carried back to the period
  (below, under History). The block says it is an estimate, and a table
  marks each row that rests on one with ≈. A layout that says `carry: false`
  in its front matter reads only what the history kept: then a value it
  never kept is unknown, not empty, and marked the same way.
- **Schedules.** A monthly report is scheduled on a fixed day after its
  sources settle: the publish action with a cadence of
  `{ every: month, day: 3, at: "07:00", tz: <zone> }`, its period left
  empty. The day is 1 to 28, so every month has it.
  A daily report is the publish action with a cadence of
  `{ every: week, days: [mon, tue, wed, thu, fri], at: "07:00", tz: <zone> }`
  and `covers: day`: each morning's edition covers the day before. Its
  queries say `@periodStart` and `@periodEnd` for that day, never `@today`,
  so publishing a day again reads the same day.
  A report that shows the period so far is the publish action with
  `period: current` and a cadence that fires inside the period: a monthly
  report published every Monday is
  `{ every: week, days: [mon], at: "07:00", tz: <zone> }` with
  `inputs: { period: current }`. Each Monday's edition is the next revision
  of the month under way, marked so far. To publish the closed month once
  more when it ends, add a second schedule with its period left empty, on
  `{ every: month, day: 1, at: "07:00", tz: <zone> }`, or a later day once
  its sources settle: that edition is the month's last revision, read whole.

The report's page names each edition by its period, marks one a later
revision replaced, and lays two periods side by side. Its address takes
`?period=2026-03`, and `&against=2026-02` for the second.
`get_report` takes `period` and `comparePeriod`, and
`GET /v1/reports/<key>/periods/<period>` answers the newest revision.

Another product may show one part of a report in its own place.
`GET /v1/reports/<key>/section?name=<section>` answers one section of the
newest edition as Markdown, with the edition's number and date. A section is
a heading of the layout and every block under it until the next heading as
high, or one block by its title. The name matches in any case, with spaces or
hyphens alike, so `open-defects` finds `## Open defects`. Where the edition
has no such section, `markdown` is null and `sections` names those it has. So
name a section once and keep its heading: a product that shows it reads it by
those words.

### What a report is not

Reports are catalog data and frozen snapshots for people. A live series from
a metric or log store stays in the observability tool, where it is kept and
queried; a report is never a metric explorer. A number worth watching over
time in the catalog is a `history` field and a `trend`, as above; a report
draws its own numbers across its editions.

## History

The hub keeps every value a layer stored, every link, and whether each
entity was there, with the moment it changed (ORY-3004). Nothing is written
by hand for it: the database writes a point wherever a value moves. It keeps
the last 25 months (`HISTORY_MONTHS`) at every change for the newest 35 days
(`HISTORY_FINE_DAYS`) and the last value of each day before that.

**Reading as of a moment.** A query reads the catalog as it stood at any
moment inside that: `asOf` on `POST /v1/query`, on a saved query's run and
export, `asOf` on `run_query`, `--as-of` on `orrery query`, and the **As of**
box on the Query page. What is worked out from stored values (a mirror, an
aggregation, a calculation, a rollup) is worked out again as of the moment;
a check's result and a scorecard level are not kept, so they read as no
signal. Who may see what is judged by the rules as they stand now. The
answer says `asOf: {at, wholeFrom, partial}`. Before `wholeFrom`, an empty
value may be one the hub never kept: its row lists it in `noHistory`, and
its column is marked `estimated`.

**Carrying back.** Before `wholeFrom`, the hub reads each entity as it first
knew it, carried back to the moment (ORY-3005), so a month before the hub
was installed is an estimate, not an empty catalog. An entity exists then
with each field's earliest value and each relation's earliest whole set of
links: the links it saw before the first of them went. A source's backfill
is a known beginning: an entity it backfilled did not exist before its
earliest backfilled moment, and a backfilled value wins over a carried one.
So a source that writes one entity a period (a month's cost) backfills each
at its own period, and it stays out of the months before. Each row names
the columns that rest on what was carried in `estimated`, those columns are
marked `estimated`, and the answer says `carried: true`. `carry=false` on
the query routes, `carry: false` on `run_query`, `--no-carry` on `orrery
query`, and **Estimate before history** on the Query page read only what the
history kept. The past is built in the database for the
entities the query reaches (the rows it lists, only those its key condition
names where it has one, what its relation columns and conditions step to,
and what their derived fields read), never for every entity of a kind it
joins to. A read whose past holds more than `PAST_ENTITIES_MAX` entities
(250,000) is refused with a 400 that says so: read fewer rows or fewer
relation columns. A hub reads a few pasts at once (`PAST_READS_AT_ONCE`)
and lets a few more wait (`PAST_READS_WAITING`); one more is answered 503
with `Retry-After`. A read whose caller has gone stops.

**What changed between two moments.** A query reads what moved rather than
what stands when a source is read as its changes (ORY-3013): `changes` on a
source of `POST /v1/query` and of `run_query`, `| changes` in the query's
text, and **What changed** on a source of the Query page. It answers one row
for each change inside the span: a field's value as it shows, a relation's
targets, or the entity's state. A move under a value that does not show (a
source's value under a person's override) is no change. The span is the
query's `range` (`from` and `to`, an ISO time, or `from` a span back such as
`7d`), the last 30 days when it names none; a report's period wins over it.
The source's conditions pick the entities as they stand now, deleted ones
too unless it names its states, so "who in Finance was disabled last week"
is a source of people in Finance read for changes of `enabled`, and "who
left" is the changes of `$state`. Name what to watch by field id, a relation
as `r:<relation>`, and `$state`; with nothing named it watches every field,
relation, and the state the reader may see. A field the hub works out keeps
no history and is refused. Its columns read the entity as it stands now and
add `change:at`, `change:field`, `change:kind` (value, link, or state),
`change:from`, `change:to`, and `change:by` (the source or person whose
value it was). The answer's `spans` says, for each such source, the span
read, `since` (when the hub began keeping history), and `everyFrom`: before
it, only each day's last change is kept, so two moves in one day older than
35 days read as one. A read of more than 250,000 points of history is
refused: name a shorter span or fewer fields. A record whose own field says
when something happened (a sign-in, a termination date) is read as a record,
never as changes: the history says when the catalog learned of a change, not
when it happened in the world.

**Backfill.** A source that knows what an entity held before the hub kept
it posts dated observations to `POST /v1/ingest/history`, with its own
token, 5,000 at a time:

```json
{ "observations": [
  { "blueprint": "service", "key": "billing", "at": "2026-01-31T23:59:00Z", "title": "Billing", "fields": { "monthly_cost": 4210 }, "relations": { "team": "payments", "depends_on": ["ledger", "auth"] } },
  { "blueprint": "service", "key": "legacy", "at": "2026-01-31T23:59:00Z", "state": "deleted" }
] }
```

**Links in a backfill.** `relations` says what the entity linked to at that
moment, beside its fields, so a mirror, an aggregation, and a path column
read the past's links: a device counts toward the program it belonged to
then. Each relation names a target's key (or `blueprint:key`), a list of
them, or `null`, and is checked as a write of the source would be. Each is
the whole relation at that moment: a target it does not name was not linked
then, and `null` or `[]` says nothing was. A link stands until the next
moment the source gives that relation, or until the hub began keeping links
(`wholeFrom` on a fresh hub), from when it saw every link itself; so links
are taken only for a moment before that, and the order observations arrive
in does not matter. Sending a moment's relation again replaces it.

A link the hub kept itself is dated when its row was made, and a source that
sends the same link on every run leaves that date alone: the link reads as
standing from when it was first made, never from the last write.

Each is held to what a write of the source would be (a blueprint it is
registered for, no field access is decided from on what it does not own),
kept as what the source said then and marked backfilled, and never changes
the entity as it is now or a point the hub kept itself. Sending one again
replaces it. The answer is `{kept, points, errors}`, 207 when some were
refused, each error naming its index. The Go SDK's `Backfill` posts it.

## Datasets

Some facts live in a store outside the catalog and belong there: a
warehouse's tables, a lakehouse's views. Copying them into entities makes
two stores to keep in step. A **dataset** lets a saved query read such a
table beside the catalog instead, so people filter, group, total, and chart
it on the Query page, and a report reads it like any other saved query.

A dataset is a read tool with a `dataset` block. Its command runs on a
runner, under the runner's own identity, and prints the rows as JSON (a list
of objects, or `{ columns, rows }`). The hub holds no key to the store.

```yaml
id: nightly_runs
title: Nightly test runs
description: One row a pipeline a night, from the quality lakehouse.
blueprint: lakehouse                 # the kind of record the store is in the catalog
tool: { tier: read }
dataset:
  entity: lakehouse:quality          # the record it reads: the tool is called on it
  fresh: 15m                         # how long an answer is kept; 15m when left out
  columns:
    - { id: pipeline, title: Pipeline }
    - { id: night, type: datetime }
    - { id: passed, type: number }
    - { id: pass_rate, title: Pass rate, type: number }
access: { audiences: [quality] }     # who may read it; left out, only who holds the read tier there
backend:
  type: runner
  runner: reports-runner
  command: [read-view, quality.nightly_runs]
```

- **One dataset is one table**, already at the grain people ask about. The
  tool takes no inputs, and its answer is at most what one tool call
  carries (64 KB), so publish a summarised view, never a raw fact table.
- **A dataset over time takes a range.** One that reads a time series, the
  way a dashboard panel does, declares `range`, and the tool is called with
  the span a query reads as three string inputs it declares: `from` and
  `to`, ISO times, and `step`, a duration. A series answers one row a
  step; a table at a coarser grain, such as one row a person a week,
  answers its rows inside the span.

  ```yaml
  inputs:
    from: { type: string }
    to: { type: string }
    step: { type: string }
  dataset:
    range: { last: 24h, step: 5m }   # read when a query names no range; the step is the finest it takes
  ```

  A query names its range as `range: { from, to, step }`, or as `from`,
  `to`, and `step` on its address (`POST /v1/query?from=7d`). `from` is an
  ISO time or a span back from `to`; `to` is an ISO time or `now`, and
  left out is now. A step left out is the one that cuts the span into a few
  hundred points, never finer than the dataset's. The hub rounds `from`
  down and `to` up to whole steps, a week's starting on a Monday, so readers who ask nearly the same span
  share one call, and keeps each rounded range's answer for `fresh`. The
  answer names the range it read under `ranges`. A range is refused when it
  ends before it starts or is cut into more than 2000 steps.

  A query read for a report's period (`?period=2026-11`, as a report reads
  it and its **Open query** link opens it) reads up to the period's end:
  from the query's own `from` when it names one, a time or a span back
  such as `84d` for the 12 weeks a number is worked over, else from the
  period's start.

  A table too large for one call, such as one row a person a week, is read
  **one step at a time**: `range: { last: 84d, step: 1w, each: step }`.
  The hub calls the tool once for each whole step, from the one the span
  starts in to the last that ended by its end, so the 84 days before a
  period's end are its 12 whole weeks. Each step's answer is kept as a
  range of its own, so a past week is read once while it is fresh and
  shared by every span that holds it, and the answers are joined in order.
  Each call still answers at most 64 KB; a read takes 60 steps at most. It
  names its `step`.
- **Its columns are declared**, each a `string`, `number`, `boolean`, or
  `datetime`, so a column sorts, filters, and adds up as its type before any
  row is read. A number that is money says so with a field's `format`
  (`{ kind: currency, currency: USD }`), and reads as money everywhere a
  field of that format does. A column the tool does not answer is empty; one
  the dataset does not name is dropped.
- **Who may read it** is the action's `access`, set by an admin as on any
  action, or the `read` tier on the entity it names. A dataset is the one
  tool with access of its own. A shared query that reads a dataset leaves
  it out for a reader it is not open to.
- **A read is a run** of whoever read it, in the ledger like any tool call.
  An answer is kept for `fresh`, so a query costs a runner's job only when
  its rows are stale. **Refresh** on the Query page reads it again.
- **In a query it is the source `$data:<id>`**, and its columns are its
  fields. It reads beside blueprints, never joined to them: a report puts a
  dataset query and a catalog query side by side, and a written summary may
  read both.
- **Only an admin, git, or a source its runner names defines one**, as for
  any tool: its command runs with the runner's key.

Keep to this: an entity is something the estate has or did, with its own
identity and data, an owner, and a page; the four questions under "What
belongs in the catalog" decide it. A table of measurements about it, kept
and queried well elsewhere, is a dataset. A store that keeps its facts only
briefly is no such place: the facts in it that pass the four questions are
entities.

## Delivery

| Blueprint | Kind | One per | Kept |
| --- | --- | --- | --- |
| `sw_pipeline` | Inventory | CI/CD pipeline | While the forge has it |
| `sw_release` | History | Version of a service | 730 days from `released_at` |
| `sw_deployment` | History | Rollout of a version to an environment | 180 days from `deployed_at` |
| `sw_container_image` | Inventory | Tag in a registry of our own; a tag from anyone else's only while something runs it | While the registry has it |

A pipeline run is never an entity. The pipeline carries what its runs say:

| Field | Type | Meaning |
| --- | --- | --- |
| `system` | enum `github`, `gitlab`, `azure_devops` | Where it runs |
| `url` | url | The pipeline's page |
| `default_branch` | string | The branch its numbers are counted on |
| `last_status` | enum `success`, `failed`, `running`, `canceled`, `other` | Its newest run on the default branch |
| `last_run_at`, `last_run_url` | datetime, url | That run |
| `recent_runs` | array | The newest five runs, newest first, each `{status, at, url, duration_seconds}` |
| `runs_7d`, `runs_30d` | number | Finished runs in each window |
| `success_rate_7d`, `success_rate_30d` | number | Percent of finished runs that succeeded; empty with no runs |
| `trend_week`, `trend_month` | enum `improving`, `steady`, `worsening` | The window's success rate against the window before it: ten points or more up is improving, ten or more down is worsening; empty when either window has no runs |
| `duration_p50_seconds` | number | The median length of the successful runs in the last 30 days |

A pipeline links to its `sw_repository` through `repository`. A container
image is a published artifact: a registry of our own keeps every tag, and a
workload links to the images it runs.

## Exposure

A machine or an image carries its software and known vulnerabilities as
fields, whatever reads them:

| Field | Meaning |
| --- | --- |
| `software_count` | Packages or applications found |
| `cve_total`, `cve_critical`, `cve_high` | Known vulnerabilities, all and by severity |
| `cve_kev` | Those in the CISA Known Exploited Vulnerabilities catalog |
| `cve_fixable` | Those with a fixed version available |
| `epss_max` | The highest EPSS score among them |

Only a notable vulnerability becomes a `sec_vulnerability` entity: one in
KEV, rated Critical, or with an EPSS of at least 0.1. Every other one is only
counted on the machine or image. A vulnerability is keyed by its CVE id and
carries `severity`, `cvss`, `epss`, `kev`, `kev_due`, `fix_state`,
`fixed_in`, `description`, and `url`, with one relation for each blueprint it
is found on, named after that blueprint's thing without its prefix
(`hardware` for `it_hardware`, `workstations` for `it_workstation`, `images` for `sw_container_image`). A record that
names a machine, such as a risk, reads its exposure through that link.

## Money

What IT pays for software and cloud is FinOps's own. Two blueprints hold it:

| Blueprint | Kind | Fields |
| --- | --- | --- |
| `finops_software_subscription` | Inventory | `vendor`, `product`, `plan`, `status`, `billing_model`, `seats`, `first_billed`, `last_billed`, `next_billed`, `yearly_cost_cents`, `url` |
| `finops_invoice` | Record | `vendor`, `billing_account`, `invoice_date`, `period_start`, `period_end`, `amount_cents`, `currency`, `status`, `document` |

A `finops_invoice_line` is one charge on an invoice, linked to the invoice and,
where it bought one, to its subscription. A subscription links to what it
serves.

Money is held close with a field class, not a rule on each field. Name every
amount so one pattern finds it wherever it lands: a cost ends `_cents`
(`cost_month_to_date_cents`, `amount_cents`), and a budget starts `budget`.
A class matching `*_cents` then covers a new blueprint's money the moment it
arrives. A field that looks like money but is not, such as a public tax line,
is left out of the class with its reason.

## Who writes what

The system of record pushes, and the catalog links. A register that owns a
list (reservations, risks, vendors) pushes it from its own
records, and its owner keeps changing it there. A person types an entity in by
hand only for a short list of valuable things that change slowly. A list that
grows on its own, or that a person would have to keep up, needs a source that
pushes it, or it stays out.

Give each fact one source where you can. Where several sources know the
same thing and none is wrong to say it, rank them on the blueprint, highest
first:

```yaml
id: store
sources: [device-pusher, billing-pusher, ticketing-pusher]
fields:
  phone: { type: string, sources: [billing-pusher, device-pusher] }
```

- The hub keeps each source's last value of every field, `title` and `icon`
  included. Each field shows the value of the first source in the order
  that holds one that is not empty (not null, not `""`, not an empty list).
  When that source empties the field, or stops seeing the entity, the next
  one's value shows.
- A field's own `sources` ranks that field alone, in place of the
  blueprint's. `title` and `icon` follow the blueprint's order.
- A person's change still stands over every source, as it does over one.
- A source the order leaves out ranks below every source it names. Among
  those, the last to write shows, and taking a value from another of them
  is still a finding.
- A lower source writing under a higher one changes nothing that shows: it
  is no change in the entity's timeline or its history, and no finding.
- Every source that writes an entity in full (not as an enricher) keeps it
  alive. A snapshot that no longer sees an entity another source still sends
  lets go of it: its values leave, and the entity stays. Only when no source
  sends it does it go missing, as it always has.
- A new order shows at once, on every entity, when the blueprint is saved.
- Only the estate sets the order: on the model page (the blueprint's
  Lifecycle tab, and each field's form), with `edit_model`, through the
  model API, or in a catalog file. A pusher's offer never carries one.
- `get_entity` with provenance, and the entity page, name the source that
  shows and list what each source holds, in the order they rank. A list read
  with `layers=true` names the source of each field in `layerSources`.

Ranks decide a value, never a relation: a relation two sources write holds
what both write.

What access is decided from (the person blueprint, every blueprint a grant's
path walks through, a field marked admin only, and what a grant, a rule, or
an action's filter reads) is kept to the source that made each entity: any
other source's write to it is refused. An order of sources is how an admin
names another writer. A source the order names for a field or a relation
may write it on any entity, and its value ranks as every other's; a source
it leaves out is refused as before. On such a blueprint or field only an
admin sets the order, so naming a source is an admin's consent. Before you
name one, know that its links are added to the owner's, never ranked, so a
source you name can widen who sees what through a relation a grant walks.

## Landscape

The landscape is every piece of software the platform runs or calls, placed
on the concerns it covers, and the flows between them. It needs no
blueprint of its own:

| Thing | Blueprint | Key |
| --- | --- | --- |
| Software built here | `sw_service`, `origin: built` | its repository path, such as `github/acme/tally/cmd/tally` |
| Open source the estate runs | `sw_service`, `origin: adopted` | its upstream repository, such as `github/argoproj/argo-cd` |
| A service someone else runs, only called | `sw_api`, `external: true` | `<vendor>/<api>`, such as `cloudflare/api` |
| What a service offers others | `sw_api`, with its `service` | `<service key>/<id>` |
| A flow that works | `sw_service.consumes` to an `sw_api` | |
| A flow still to build | `sw_service.will_consume` to an `sw_api` | |

An estate places its services on its own scheme of concerns, a
classification of its own (see Naming blueprints): a service names every
concern it covers, so overlap is several, and a field such as `category` is
its box inside one. The software side of a service, these fields and
relations, is the same in every estate that runs it; where it runs, what it
costs, and how it is doing belong to the estate.

**A repository describes the service it builds.** It keeps an `orrery.yaml`
at its root, or beside each service when it builds several: its key, the APIs it `provides`, and the API keys it `consumes`
and `will_consume`; its logo under `icon:`, a custom icon name and a file in
the repository (`icon: { name: tally, file: logo.svg }`, both or neither);
its `domains` and the `features` in them, each feature a named group
of the surfaces people and agents use it through (the describe skill gives
the shape);
and, when the software belongs to one estate, its place in that estate's
scheme under `fields:` and `relations:`, written onto its service as they
are. Software meant for any estate leaves them out, and each estate places it
in its own scheme. The forge reader that reads the repository for an estate
reads the file with it and writes the service, its logo, its connectors, and
each API it provides. So an estate lists the services of the repositories it
reads, and nothing else: a running app never writes its own description, and
an estate that runs an app from a repository it does not read sees its
workload and its image, never its service. A file whose key is not its
repository's, or a folder in it, describes nothing; one in a folder names a
service at or under that folder. Software that has no
such file, such as open source the estate runs and services only called, is
written by a person or a catalog file. Its mark is a built-in brand icon when
the set has one, and otherwise a custom icon in the catalog repository's
`icons/` beside its catalog files.

## Shared names

The same idea has the same name in every estate, so an agent that knows one
knows the other:

| Idea | Blueprint |
| --- | --- |
| Someone in the organization | `person`, keyed by their email |
| A body of work someone owns and pays for | `program` |
| Services deployed together | `sw_workload` |
| A stage software runs in | `sw_environment`, with `type` `development`, `pre_production`, or `production`; its key is the name the deploy system uses |
| A code issue: a bug or a feature in a repository | `github_issue`, or the forge's own name |
| A help desk ticket from a person who needs help | `it_support_ticket` |
| The application a grant, a request, or a review is about | the relation `application`, to `it_application`; a system's grant reaches it directly or through the system's own app, as an Entra assignment does through the application's `sign_in` |
| Money | A whole number of the currency's smallest unit, in a field ending `_cents` |
| A key | `<scope>/<stable id>`, never a display name |
| Open source the estate runs | `sw_service` with `origin: adopted` |

## Keeping it honest

- **Scorecards.** A model brings its own. The example model would ask of a
  service whether it is homed, owned, classified, and operable, and of a
  program whether it has an owner and something in it. A scorecard can be scoped to what it should judge, can score
  several blueprints on the same levels, and its level can be read by a
  filter or an aggregation; see "Health, scorecards, nesting" in the README.
- **A judge's scorecard.** When another tool judges (a conformance board,
  a scanner), copy each of its rules, never one tier number: a level then
  shows what it asks, rule by rule. The judge writes, on its record about
  each entity, an object of its rule ids to `pass`, `fail`, `unknown` (it
  had no data), `not_read` (it leaves the rule unread on purpose), or
  `not_applicable`. An aggregation with `fn: checks` reads that object
  onto the entity, the worst answer winning, and is marked a summary so
  everyone who sees the entity sees the answers and nothing else of the
  record. Each scorecard rule is then `judged: { field, check }`, its
  state that entry: a failure, `unknown`, and `not_read` hold the entity
  below the level, and a rule the judge left out or said is
  `not_applicable` does not apply to it. Scope the
  scorecard to `{ field, op: exists }`, what the judge answered on. A
  judge whose source holds the `scorecards` grant puts these scorecards
  itself, so a new rule is a new column with no hand edit.
- **Summaries.** A count or a level worked out from entities only some
  people may see is hidden from everyone else, like the entities. When the
  number is for everyone and the list is not (how many findings stand open
  on a service, the tier it reached, what a judge said of each rule), mark
  the aggregation `summary: true`.
  Readers who may not see the list then get the number and what is worked
  out from it, and nothing of the list. Mark the aggregation, never the
  fields that read it. Only an admin sets it, and it is off unless set. Do
  not mark a count whose size alone gives the list away, such as one over a
  list of one. See "Access" in the README.
- **Findings.** The hub reports a required relation that is not set, a
  relation whose target never arrived, a path in the model that names
  something the model no longer has, a field one source wrote and another
  overwrote (where the blueprint ranks its sources, only between two the
  order leaves out), and an entity connected to nothing. That last one is how a
  thing nobody has linked shows up. Mark a blueprint `standalone: true` only
  when its entities are complete on their own, such as a mailing list or an
  invoice. Never mark it to quiet a gap a rule or an owner should fill.
- **Conventions.** Where every blueprint of a group should carry the same
  relations, such as the platform pair on everything a cloud pusher brings,
  declare a relation convention for the group. The hub reports each
  blueprint of the group that lacks one, including one a pusher offers
  later. It never adds the relation: add it in the model.
- **Required relations.** Mark a relation `required` when an entity without it
  is wrong, and the hub lists every one that lacks it. An inherited relation
  counts as set.

## The ground

The ground view is in preview: it shows only to the people an admin opened
it to. The model's part of it is ordinary model, read and written like the
rest, and worth setting before anyone looks.

- **A budget is the estate's own number.** Put `budget: { max }`, `{ min }`,
  or both on a `number` field when there is a value the entity should stay
  inside: minutes a pipeline may take, a share of tests that must pass.
  Write only a budget someone agreed to; a guessed one teaches people to
  ignore it. It is not a load budget: it refuses nothing and raises no
  finding. A budget on a field a source brought is still yours: the source
  keeps the field's rule current and never moves the budget.
- **Each entity may hold its own amount.** A bound is a number, the same for
  every entity, or a `number` field of the same entity:
  `max: { field: budget_month_cents }`, with `default` for an entity that
  holds none. The source that pushes the cost pushes the budget beside it,
  from wherever the estate sets it, so nobody sets one by hand.
- **A look band warns before the bound.** `look` is a share of the bound,
  such as `0.1` for the last tenth before it, the same for every entity or
  read from a field (`look: { field: budget_look, default: 0.1 }`).
  `forecast` names a `number` field of the same entity that forecasts the
  value at period end: past the bound, it looks too.
- **A light says where each entity stands.** An `enum` field with
  `light: <number field>` holds `on_track`, `look`, or `off_track`, worked
  out from that number's budget alone, or nothing where the number or its
  bound is missing. It is filtered, sorted, queried, and shown like any
  field. A cost judged for this period and the last is two numbers, each
  with its budget and its light. A light that moves from one value to
  another is an `entity.light` row in the activity log, which the hub's
  forwarders carry, and an `orrery.light.moved` event that can start an
  action (`docs/actions.md`, A number that crosses its budget).

  ```yaml
  fields:
    cost_month_cents: { type: number, budget: { max: { field: budget_month_cents }, look: { field: budget_look, default: 0.1 }, forecast: forecast_month_cents } }
    cost_last_month_cents: { type: number, budget: { max: { field: budget_month_cents }, look: { field: budget_look, default: 0.1 } } }
    forecast_month_cents: { type: number }
    budget_month_cents: { type: number }
    budget_look: { type: number }
    month_light: { type: enum, light: cost_month_cents }
    last_month_light: { type: enum, light: cost_last_month_cents }
  ```
- **A model file can carry both.** An import gives a blueprint that exists
  the file's `ground` when it has none, and the file's `budget` on a number
  that has none. To put a budget on a field a source brought, name the field
  in the file with its type and the budget, and nothing else. Change either
  afterwards in the model editor; an import never moves one that is set.
- **Name a ground on the blueprint people tend.** That is the one whose
  entities are each somebody's work, such as a repository or a service.
  `ground` says which field is how long one round of work takes (`loop`),
  how often work gets stuck (`friction`), how much is there that should not
  be (`unwanted`), and how busy it is (`activity`). Leave out a part no
  source counts yet. Never point one at a number that means something else
  to fill the picture.
- **A source counts; the ground only shows.** Each number is a field a
  source writes or the hub derives. Friction has to be counted where the
  work happens, by a source that writes the count here.
- **Keep a past for a number you budget.** Mark it `history: { keep }` and
  give it a `trend` from history, or name the trend a source fills under
  `ground.trends`. The forecast and the weeks read only numbers with a past.
- **`taughtBy` is a relation to where a pattern came from.** Set it when
  one entity was copied from another, so a fault found in one leads to the
  one that taught it and to everything else that learned from it.
- **A template is an entity.** Model what entities are started from as a
  blueprint of their own, with the version current now as a field, and name
  it under `ground.template` with the action that starts a new one. The hub
  ships no template and starts nothing itself; the action hands off as any
  action does.
- **`trial` marks the few that take changes first.** A boolean field, true
  on the entities a change to the platform lands on before the rest.
- **A map shows one holder whole.** Put `map` on the blueprint whose
  entities hold others, such as a program. `places` is the blueprint of the
  places things run, such as environments. `plots` names the blueprint of
  what people tend there, such as services, its relation to the holder, and
  `placedBy`: the blueprint that puts a plot in a place, such as a running
  service, with its relations to the plot and the place. `members` lists
  what else is deployed for the holder, such as apps and databases, each by
  its relations to the holder, its place, and its plot. A member that names
  no plot lies open on its place. `parts` is a to-one relation of the
  blueprint to itself, such as a program's parent: a part's things are drawn
  on its holder's map. An import sets `map` only where none is set.
- **Say which holders come first, and what groups them.** Where a hub holds
  many holders, the page that shows them all at once draws most as small
  dots. `map.primary` names a boolean field of the holder's blueprint: the
  few on which it is true are drawn large and named. Mark the handful the
  estate would name first, not most of them. `map.sector` names a field of
  the blueprint, or a to-one relation of it, such as an account or a
  portfolio: holders that share its value stand together, each on a
  bearing of its own that does not move when its health does. Leave either
  out and every holder is drawn by what it holds, in one group.
- **One shape for every check.** On a map, each scorecard rule, each budget,
  and each guard holds, is broken, or has no data. A rule whose fields hold
  nothing the reader may see has no data; it never counts as a pass or a
  fail. So a missing value never reads as zero.

## Changing the model

- **Rename** a blueprint from the model editor. Its entities, what people
  typed on them, and everything that names it move with it. The old id
  stays in the blueprint's `formerly`: a source, a reader, or an offer that
  still names it reaches the renamed blueprint, so writers can move to the
  new id at their own pace, and no blueprint is made again under the old
  one. A filter that names one of its entities by the old id, such as
  `old_id:key` in an action's input or a saved query, still finds it, and
  the filters in the model are moved to the new id. A catalog file renames a blueprint it defines by giving the new id
  and the old one under `formerly`.
- **Forget a former name** once every writer has moved off it:
  `DELETE /v1/blueprints/<id>/formerly/<name>`. A former name holds its
  word as long as it is kept, so forget one another blueprint may need. A
  writer or a catalog file that still lists it under `formerly` puts it back.
- **Fold** one blueprint into another when one kind of thing was modelled
  as two: `POST /v1/model/fold` with `{from, into}`, or an agent's
  `fold_blueprint`. An admin's alone. Every entity of `from` becomes an
  entity of `into` and keeps its values, its links in both directions, its
  history, its timeline, and its stars; then `from` goes. The old id stays
  in `into`'s `formerly`, and every old entity id keeps answering as the
  entity it became, on a read and on a write, so a source or a link that
  still names one loses nothing. An entity answers every other id it is
  read by as `formerly`, after a rename too, so a product that stored one
  moves what it holds to the id the entity has now.
  - A fold moves no model. First give `into` every field and relation
    `from` has, by the ordinary saves, so who sees each value is decided
    where every rule is. The entities take `into`'s access rule, and the
    plan says `opens` when that differs from the one they had. What was
    `from`'s alone is not carried, and the plan names it under `left`.
  - `keys` gives an entity another key, by its key today. A key that names
    an entity `into` already holds says the two are one thing: that entity
    keeps every value and link it holds and takes what it lacked, and a
    relation that holds many holds both.
  - `mark` names a stored field of both and the value only the folded
    entities hold in it, such as `level` and `department`. An action, an
    action's entity input, a scorecard, a saved query, and a schedule that
    asked for every entity of `from` then ask for the entities of `into`
    that hold the mark, so each reads what it read. Relation rules and
    alert rules move to `into` whole, and the plan names them under
    `rules`: read each one after.
  - The old id keeps naming what it named. The fold writes the mark on
    `into` as `folded`, by the old id, and from then on a list, a count, a
    search, or a query that names the old id reads only the entities that
    hold it: whoever still lists the kind that went, from a script, another
    product, or an agent, gets what it got, and never every entity of
    `into`. The mark is read as the caller's own condition, so a reader
    who may not see its field is refused. So a fold into a blueprint that
    holds other entities always asks for a mark. One entity is still read
    by any id it had. Saving `into` with an empty list for the old id
    (`folded: { department: [] }`) lets it go, and so does forgetting the
    former name.
  - Ask with `?preview=true` first. The plan says what moves, what merges,
    which values stand where both held one, and under `problems` every
    reason the fold cannot be done, each saying what to change. A fold with
    a problem moves nothing.
  - Never folded: the hub's own blueprints, the blueprint a person is, a
    blueprint git defines (take it out there first), and one an edit rule
    or a hold of the access policy names. A former key is never given to a
    new entity.
- **Merge** two entities of one blueprint when one thing was kept twice:
  `POST /v1/entities/merge` with `{blueprint, keys}`, or an agent's
  `merge_entities`. An admin's alone. `keys` names each entity that goes,
  by its key, and the entity it is one thing with. The entity kept keeps
  its key, every value it holds, and every link it holds. It takes what it
  lacked: the other's values, its links in both directions, its history,
  its timeline, and its stars. A relation that holds one target keeps the
  kept entity's, and one that holds many holds both. A link that ran
  between the two goes: one thing does not link to itself by it.
  - Keep the entity whose key is the stable id, as the key rule says. A
    key another system reads from the catalog, such as a ledger's number
    an action sends back to the ledger, is the one to keep.
  - The key that went keeps answering as the entity kept, on a read and on
    a write, as after a fold. A source that still writes it writes the
    entity kept, a link written by it lands there, and the entity names it
    under `formerly`, so a product that stored the old id moves what it
    holds. A former key is never given to a new entity. A definition that
    names it reads the entity kept: an inherited relation's fixed
    `target`, a filter on a relation, and an access rule's `values` on a
    path that ends at the entity.
  - A value worked out from a key changes with it: a calculation or a
    mirror that reads the key of the entity that went reads the kept key
    from then on. Before a merge, look for what another system matches by
    such a value's text.
  - A link between the two goes: one thing does not link to itself. So a
    path that stepped from one to the other reaches nothing from then on.
    Where a team named its department and the two are now one, a path
    `team.department.qa_team` finds no department to step to. Give what
    read that path a case that reads the entity itself
    (`team.qa_team`) before the merge, ahead of the longer one.
  - Ask with `?preview=true` first. The plan says what merges, under
    `stands` the fields and the relations holding one target that both
    held, where the kept entity's stands, how many links follow
    (`pointed`), how many ran between the two (`dropped`) and of which
    relations (`between`), the access rules that name either (`rules`),
    and under `problems` every reason it cannot be done. A merge with a
    problem moves nothing. Look in the model for every path that steps
    through a relation `between` names.
  - Read every rule the plan names before you merge. The two become one,
    so a rule that names either lets in whoever its path reaches at
    either. A rule that reads a person's department and names the team's
    key matched nobody while the two were apart; after the merge it
    matches everyone in the department. Take a value out of a rule that
    should not grow, on the Security page, where its reach is shown. A
    rule that names the title that goes matches nobody after, where the
    two titles differ: name the key.
  - Every list reads right from the moment the merge answers: a stored row
    that named the entity that went is worked out again before it is
    shown.
  - Never merged: the hub's own entities, two entities of the blueprint a
    person is, a deleted entity, and entities of a blueprint the access
    policy holds for vetting. Merge one pair, then the next, where one
    entity is in two pairs.
- **Add a field** in the model editor, or from the catalog table like adding a
  column.
- **Import again** after an upgrade to pick up what a newer template adds.
  Nothing you changed is touched.
