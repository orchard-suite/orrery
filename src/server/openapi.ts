import { resolve } from 'node:path'
import { MOST_PINS, PIN_KINDS } from '../shared/model.ts'
import { MOST_STEPS } from '../shared/map.ts'
import { ENTITY_LINKS } from '../shared/api.ts'
import { PERIOD_KEY } from '../shared/period.ts'

/**
 * The read and write surface, published so agents and SDKs can discover it.
 * The description is written for an agent that has only this document and a
 * token: it says where to send the token and where to start. `serverUrl` is
 * the host the caller should send requests to.
 */
export function openapi(serverUrl: string, version: string): Record<string, unknown> {
  // A product that reads as the person signed in to it names them (ORY-5021): the hub answers as that person sees it, judged by the rules alone.
  const forPerson = (permission: string) => ({ name: 'for', in: 'query', schema: { type: 'string' }, description: `A person, by email: answers as that person sees it, for a machine token that holds ${permission}; an admin is read as anyone else` })
  // The time a dataset that takes a range is read over (ORY-3012), laid over the query's own range.
  const rangeParams = [
    { name: 'from', in: 'query', schema: { type: 'string' }, description: 'For a dataset that takes a range, or a source read as its changes: an ISO time, or a span back from to, such as 24h or 30d. Rounded down to a whole step for a dataset' },
    { name: 'to', in: 'query', schema: { type: 'string' }, description: 'For a dataset that takes a range, or a source read as its changes: an ISO time, or now (left out). Rounded up to a whole step for a dataset' },
    { name: 'step', in: 'query', schema: { type: 'string' }, description: 'For a dataset that takes a range: one point\'s width, such as 5m; left out, one that cuts the span into a few hundred points, never finer than the dataset\'s own' },
  ]
  const periodParam = { name: 'period', in: 'query', schema: { type: 'string', pattern: PERIOD_KEY.source }, description: 'Reads the query for a report\'s period, on the reader\'s own clock: a day as 2026-03-05, a week as 2026-W10, a month as 2026-03, or a quarter as 2026-Q1. It fills the period names (@period, @periodStart, @periodEnd, and the $period columns), and a dataset that takes a range is read up to the period\'s end, from the query\'s own from, else from the period\'s start. A query that names the period is refused without one' }
  const entityRef = { type: 'object', properties: { blueprint: { type: 'string' }, key: { type: 'string' } }, required: ['blueprint', 'key'] }
  const writeInput = {
    type: 'object',
    properties: {
      blueprint: { type: 'string' },
      key: { type: 'string' },
      title: { type: 'string' },
      icon: { type: 'string', description: 'A name from the icon set or a custom icon (/v1/icons), for this entity alone; without one it shows its blueprint\'s icon' },
      fields: { type: 'object', additionalProperties: true },
      relations: { type: 'object', additionalProperties: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }, { type: 'null' }] }, description: 'Target ids (blueprint:key) or bare keys of the target blueprint' },
      digest: {
        type: 'string',
        description:
          'In a run: the sender\'s own stable fingerprint of what it sends of the entity. Beside a full write it is kept; alone with blueprint and key, the item is a sighting, taken as that full write sent again while the entity has not changed and its blueprint was not saved since, and answered in wanted otherwise',
      },
      vet: { type: 'boolean', description: 'A change to vet again, such as a new version of an agent template: on a blueprint the access policy holds, the entity is held until a person releases it (ORY-2005). Elsewhere it changes nothing' },
    },
    required: ['blueprint', 'key'],
  }
  const lastAt = { type: 'string', format: 'date-time' }
  const source = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      class: { type: 'string' },
      blueprints: { type: 'array', items: { type: 'string' } },
      deleteGrant: { type: 'array', items: { type: 'string' } },
      cadence: { type: ['string', 'null'] },
      actsFor: { type: ['string', 'null'], description: 'The entity this source speaks for, <blueprint>:<key>, such as the service whose token it is. Set by an admin' },
      actions: { type: 'boolean', description: 'The source may put self-service actions with its token. Set by an admin' },
      scorecards: { type: 'boolean', description: 'The source may put and remove its own scorecards with its token, as a judge publishes its rules. Set by an admin' },
      watches: { type: 'boolean', description: "The source may post the watch's verdicts on the changes this hub stated, at POST /v1/ingest/change-events. Set by an admin" },
      events: { type: 'boolean', description: 'The source may send the events that start actions, at POST /v1/ingest/events: its token holds events.send. Set by an admin' },
      approvals: { type: 'boolean', description: "The source is a member that offers its approvals: it writes records into the estate's approvals blueprint (GET /v1/access/approvals), and puts row actions on that blueprint alone, which the hub opens to each record's approvers, keeps for people, and never lists. Set by an admin" },
      log: {
        type: ['object', 'null'],
        description: "The activity log the source reads (ORC-6006), whose writes it posts at POST /v1/ingest/writes: kind, the log's kind (such as azure-activity); things, the catalog fields that hold a provider's id, each {blueprint, field, types?}, field $key for the key, a write resolving to the longest part of its resource id one holds; appliers, the identities gated paths apply as, each {id, actions?}; slack, how far a write may fall outside a run's start and end and be its own (default 15m). Null: it reads none. Set by an admin",
        properties: {
          kind: { type: 'string' },
          things: { type: 'array', items: { type: 'object', properties: { blueprint: { type: 'string' }, field: { type: 'string' }, types: { type: 'array', items: { type: 'string' } } }, required: ['blueprint', 'field'] } },
          appliers: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, actions: { type: 'array', items: { type: 'string' } } }, required: ['id'] } },
          slack: { type: 'string' },
        },
      },
      serves: {
        type: ['object', 'null'],
        description: 'A runner only: the tools it runs with its key. tiers are the tiers a tool on it may have; sources are the sources that may put a tool on it with their own token (none: only an admin and git); on is a filter over the entity a tool on it is declared from. Null: it runs no tool. Set by an admin',
        properties: { tiers: { type: 'array', items: { type: 'string', enum: ['read', 'data', 'act'] } }, sources: { type: 'array', items: { type: 'string' } }, on: { type: 'object', properties: { blueprint: { type: 'string' }, where: { type: 'object', additionalProperties: true } } } },
      },
      writes: {
        type: 'object',
        description: 'What the hub accepted from this source, per target, with the last time',
        properties: {
          entities: { type: 'array', items: { type: 'object', properties: { blueprint: { type: 'string' }, count: { type: 'integer' }, lastAt } } },
          blueprints: { type: 'array', description: 'Blueprints offered through PUT /v1/ingest/blueprints', items: { type: 'object', properties: { id: { type: 'string' }, lastAt } } },
          actions: { type: 'array', description: 'Actions put through PUT /v1/actions/{id}', items: { type: 'object', properties: { id: { type: 'string' }, lastAt } } },
          scorecards: { type: 'array', description: 'Scorecards put through PUT /v1/scorecards/{id}', items: { type: 'object', properties: { id: { type: 'string' }, lastAt } } },
        },
      },
      status: { type: 'string' },
      lastSeenAt: { type: ['string', 'null'] },
      lastRunAt: { type: ['string', 'null'] },
    },
  }
  const bearer = [{ bearerAuth: [] }]
  const idParam = [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }]
  const nameParam = [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }]
  const emailParam = [{ name: 'email', in: 'path', required: true, schema: { type: 'string' }, description: 'The address the person signs in with' }]
  const addressParam = [{ name: 'address', in: 'path', required: true, schema: { type: 'string' }, description: 'The address the person signs in with' }]
  const modelBody = { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } }
  const pin = { type: 'object', properties: { kind: { type: 'string', enum: [...PIN_KINDS] }, id: { type: 'string' } }, required: ['kind', 'id'] }
  const pinParams = [
    { name: 'kind', in: 'path', required: true, schema: { type: 'string', enum: [...PIN_KINDS] } },
    { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'The id of the action, or of the blueprint' },
  ]
  const starParams = [
    { name: 'blueprint', in: 'path', required: true, schema: { type: 'string' } },
    { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
  ]
  return {
    openapi: '3.1.0',
    info: { title: 'Orrery', version, description: AGENT_GUIDE },
    servers: [{ url: serverUrl }],
    security: bearer,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Send the token you were given in the Authorization header: `Authorization: Bearer orr_acc_...`. No other header or query parameter says who you are. When an agent runs whatever sends the token, name it in x-orrery-agent, such as Claude Code: what it asks is then shown as that agent\'s, for the person or the machine the token names. The name is a label: it grants nothing, a named agent never decides a run and is refused an action marked people, and an agent the hub knows by its own key or sign-in keeps the name the hub has. A personal token (orr_usr_) is an agent of the person it was made for, with their roles: it reads what they read and changes what they may change, the model included where they hold model.edit; every row and run it writes names the agent beside its person, it never decides a run, and an action marked people (or one that decides) is refused to it. An access token (orr_acc_) reads; a source token (orr_src_) writes through /v1/ingest, puts custom icons at PUT /v1/icons/{name}, and, when an admin gave its source the actions grant, puts and removes its own actions at /v1/actions/{id}, and, with the approvals grant, writes the approvals blueprint Access names and puts row actions there, and, with the scorecards grant, its own scorecards at /v1/scorecards/{id}, and, with the watches grant, posts the verdicts of the watch at /v1/ingest/change-events, and, with the events grant, sends the events that start actions at /v1/ingest/events. Where the hub names a scope for people, an access token its sign-in issuer gave an app for that scope acts as the person it names, with their roles; sent to /mcp it is that person\'s agent, named by the app (azp or appid), listed at GET /v1/me/agents.',
        },
      },
      schemas: {
        EntityRef: entityRef,
        WriteInput: writeInput,
        Source: source,
        ActionTrigger: {
          type: 'object',
          description: 'One event that starts a run of an action: event, a CloudEvents type; where, fields of its data that must all equal these, compared as text; as, the sign-in address of the person each run is asked for',
          properties: { event: { type: 'string' }, where: { type: 'object', additionalProperties: { type: 'string' } }, as: { type: 'string' } },
          required: ['event', 'as'],
        },
        CloudEvent: {
          type: 'object',
          description: 'A CloudEvents 1.0 envelope in structured mode. Any other attribute is kept as sent and not read',
          properties: { specversion: { type: 'string', enum: ['1.0'] }, id: { type: 'string' }, source: { type: 'string' }, type: { type: 'string' }, subject: { type: 'string' }, data: {} },
          required: ['specversion', 'id', 'source', 'type'],
          additionalProperties: true,
        },
        Error: {
          type: 'object',
          description: 'Every refusal and failure: why, in one line, and for a refused write or model change the entries or values that caused it',
          properties: { error: { type: 'string' }, errors: { type: 'array', items: { type: 'object', additionalProperties: true } }, offenders: { type: 'array', items: { type: 'object', additionalProperties: true } } },
          required: ['error'],
        },
      },
      responses: {
        Error: { description: 'Refused or failed: a bad request (400), no or the wrong token (401), not allowed (403), not found (404), a refused write (422), or a fault (5xx)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    },
    paths: finish({
      '/v1/blueprints': { get: { summary: 'The model: every blueprint the caller sees, with the fields, relations, and descriptions they see', security: bearer, parameters: [forPerson('catalog.read')] } },
      '/v1/blueprints/{id}': {
        get: { summary: 'One blueprint, with the fields and relations the caller sees', security: bearer, parameters: [...idParam, forPerson('catalog.read')] },
        put: { summary: `Create or change a blueprint, sent whole as the model page sends it: {title, description?, icon?, group?, wall?, standalone?, fields, relations, lifecycle?, status?, ground?, map?, access?, adminEdit?}. What the body leaves out is gone. ${MODEL_SAVE}`, security: bearer, parameters: idParam, requestBody: modelBody },
        patch: { summary: `Change part of a blueprint, or create one: the body is laid over its definition as JSON Merge Patch, where an object merges into what it names, null removes what it names, and anything else, a list included, replaces it whole. {fields: {cost: {calculation: "a + b"}}} changes one field; {fields: {old: null}} removes one; {relations: {team: {target: "team"}}} adds a relation. ${MODEL_SAVE}`, security: bearer, parameters: idParam, requestBody: modelBody },
        delete: { summary: 'Remove a blueprint. Refused while another blueprint\'s relation targets it, and to anyone but an admin when it decides who sees or changes something (needs model.edit)', security: bearer, parameters: idParam },
      },
      '/v1/model/fold': { post: { summary: 'Fold one blueprint into another: every entity of {from} becomes an entity of {into}, old ids keep answering, and {from} goes; body {from, into, keys?, mark?}; with a mark, a list or a query that names {from} reads only the entities that hold it; with ?preview=true only the plan, with its problems (admin)', security: bearer, parameters: [{ name: 'preview', in: 'query', schema: { type: 'boolean' } }] } },
      '/v1/entities/merge': { post: { summary: 'Make two entities of one blueprint one, for one thing kept twice: body {blueprint, keys: {<key that goes>: <key kept>}}. The entity kept keeps its key, values, and links, and takes what it lacked: the other\'s values, links both ways, history, timeline, and stars; the key that went keeps answering as the entity kept. Answers the plan {blueprint, problems, merged, stands, pointed, dropped, between, rules}; with ?preview=true only the plan, and nothing moves; 409 with its problems (admin)', security: bearer, parameters: [{ name: 'preview', in: 'query', schema: { type: 'boolean' } }] } },
      '/v1/blueprints/{id}/rename': { post: { summary: 'Rename a blueprint and everything that names it; body {to} (needs model.edit)', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] } },
      '/v1/blueprints/{id}/hand-over': {
        post: {
          summary: "Hand fields, and the status field, to a source: each is marked as the source's with the fingerprint of its definition now, so the source's next offer keeps it current. Body {source, fields?, status?}; answers the blueprint. Admin only; 400 a blueprint git or the hub defines, an unknown source, or a field the blueprint lacks",
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    source: { type: 'string', description: 'The source the definitions go to' },
                    fields: { type: 'array', items: { type: 'string' }, description: 'Fields of the blueprint to hand over' },
                    status: { type: 'boolean', description: 'Hand over the status field too' },
                  },
                  required: ['source'],
                },
              },
            },
          },
        },
      },
      '/v1/blueprints/{id}/formerly/{name}': { delete: { summary: 'Forget a name the blueprint was known by, so another blueprint may take it (needs model.edit)', security: bearer } },
      '/v1/model/templates': { get: { summary: 'The models the hub offers for import (needs model.edit)', security: bearer } },
      '/v1/model/export': {
        get: {
          summary: 'The model as the caller sees it, in the YAML /v1/model/import takes: {blueprints, relationRules, scorecards, alertRules}, each as its definition, the hub\'s own blueprints left out. Access rules are an admin\'s to read. Keep a copy, or compare two',
          security: bearer,
          parameters: [
            { name: 'blueprint', in: 'query', schema: { type: 'string' }, description: 'Only this blueprint, and the rules, scorecards, and alert rules on it' },
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['yaml', 'json'] }, description: 'json answers the same as JSON; YAML when left out' },
          ],
        },
      },
      '/v1/model/layout': { get: { summary: 'Where each card stands on the model page, and which are hidden, as everyone is shown them', security: bearer }, put: { summary: 'Move, hide, or show cards on the model page for everyone: body {positions?: {id: {x, y} | null}, hidden?: [id], rearrange?} (needs model.edit)', security: bearer } },
      '/v1/model/layout/place': { post: { summary: 'Where the caller\'s own view of the model page would place its cards, worked out and never saved: body {hidden, positions?, rearrange?}', security: bearer } },
      '/v1/rules': { get: { summary: 'Every relation rule: {rules: [{id, blueprint, relation, match: {target, where}, optional, origin}]}', security: bearer } },
      '/v1/rules/{id}': {
        put: { summary: `Create or change a relation rule, sent whole: {blueprint, relation, match: {target, where: "source.<path> == target.<path>"}, optional?}. ${MODEL_SAVE}`, security: bearer, parameters: idParam, requestBody: modelBody },
        patch: { summary: `Change part of a relation rule, or create one, as JSON Merge Patch over its definition. ${MODEL_SAVE}`, security: bearer, parameters: idParam, requestBody: modelBody },
        delete: { summary: 'Remove a relation rule and the links it made (needs model.edit)', security: bearer, parameters: idParam },
      },
      '/v1/alert-rules/{id}': {
        put: { summary: `Create or change an alert rule, sent whole: {blueprint, where: "alert.<path> == target.<path>"}. ${MODEL_SAVE}`, security: bearer, parameters: idParam, requestBody: modelBody },
        patch: { summary: `Change part of an alert rule, or create one, as JSON Merge Patch over its definition. ${MODEL_SAVE}`, security: bearer, parameters: idParam, requestBody: modelBody },
        delete: { summary: 'Remove an alert rule (needs model.edit)', security: bearer, parameters: idParam },
      },
      '/v1/alert-rules': { get: { summary: 'Every alert rule on a blueprint the caller sees: {rules: [{id, blueprint, where, origin}]}', security: bearer } },
      '/v1/access/hub-blueprints/{id}': { put: { summary: "Who sees one of the hub's own blueprints (orrery_): body {access: rule | null}; null keeps it to admins (admins only)", security: bearer, parameters: idParam } },
      '/v1/model/import': { post: { summary: 'Import a model: body {template} or {yaml}. Creates what is missing, adds to what exists, changes nothing (needs model.edit)', security: bearer } },
      '/v1/entities': {
        get: {
          summary: 'Search entities',
          security: bearer,
          parameters: [
            { name: 'blueprint', in: 'query', schema: { type: 'string' } },
            { name: 'filter', in: 'query', schema: { type: 'string' }, description: 'JSON filter: {field,op,value} with op eq|neq|gt|gte|lt|lte|in|contains|prefix|exists|within|older | {relation,target?} where <-relation asks who points here | {relation,where,every?} the entities it reaches meet where, a filter on their own fields: any of them, or every:true at least one and all (none: {not:{relation,where}}) | {scorecard,op,value} the level reached, in the scorecard order (op eq|neq|gt|gte|lt|lte|in|exists; out of scope matches none) | {relatedTo} | {state} | {search} | {and|or:[...]} | {not}' },
            { name: 'fields', in: 'query', schema: { type: 'string' }, description: 'Comma-separated field names to return under fields; empty returns none. Every entity keeps its shape and what the hub keeps about it' },
            { name: 'relations', in: 'query', schema: { type: 'string' }, description: 'Comma-separated relation names to return under relations; empty returns none' },
            { name: 'state', in: 'query', schema: { type: 'string' }, description: 'active,missing,deleted' },
            { name: 'sort', in: 'query', schema: { type: 'string' }, description: 'field or -field. For a person, what they starred comes first in any order, inside each group; each such row says starred: true' },
            { name: 'starred', in: 'query', schema: { type: 'boolean' }, description: 'Only what the caller starred, a person\'s favorites; nothing for a machine' },
            { name: 'layers', in: 'query', schema: { type: 'boolean' }, description: 'Add the layer that won for each field and relation' },
            { name: 'incoming', in: 'query', schema: { type: 'string' }, description: 'true adds everyone pointing at each entity as incomingRefs, keyed blueprint.relation; a number adds that many under each key and the full count of each as incomingCount' },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 200, maximum: 2000 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 }, description: 'Rows to skip; each one is still read, so a deep page costs more. Not with after' },
            { name: 'after', in: 'query', schema: { type: 'string' }, description: 'The next a page answered with: the page right after it, reading none of the rows before. It fits only the same blueprint, filter, state, sort, and group' },
            { name: 'q', in: 'query', schema: { type: 'string' }, description: 'A person\'s words for the thing, searched as a filter\'s {search} is, beside the filter: for a picker' },
            { name: 'group', in: 'query', schema: { type: 'string' }, description: 'With blueprint: a field, $owner, or r:<relation> to group the rows by; the answer carries groups: [{key, count, start}], each a run of rows from start' },
            { name: 'distribution', in: 'query', schema: { type: 'string', enum: ['true', 'later', 'only'] }, description: 'With blueprint: how each column\'s values share out the rows that matched, as distribution: {<column>: {buckets: [{value, label, count}], other}}. later answers the rows without it, and only answers it without rows, so a grid shows rows first and the shares beside them' },
            forPerson('catalog.read'),
          ],
        },
        post: { summary: 'Create an entity from the UI (needs entities.edit)', security: bearer, requestBody: { content: { 'application/json': { schema: writeInput } } } },
      },
      '/v1/entities/{blueprint}/{key}': {
        get: { summary: `One entity; ?provenance=true adds per-field sources. Of each kind of thing that points at it, the first ${ENTITY_LINKS} by title, and incomingCount says how many there are. An id the entity had before a rename or a fold answers it too, and formerly names every such id`, security: bearer, parameters: [forPerson('catalog.read')] },
        patch: { summary: 'Edit fields (title and icon among them) and relations as a person: soft overrides for pushed values, null clears what a person set (needs entities.edit, or an edit rule that opens every value named to the caller on this entity; an owner let in by a rule writes only where no source says a value)', security: bearer },
        delete: { summary: 'Delete a UI-owned entity (needs entities.edit)', security: bearer },
      },
      '/v1/find': {
        get: {
          summary: 'What a person\'s words find, in the order they read it: {named: [{entity, also}], namedTotal, mentions: [{blueprint, count}], total}. named are the things whose title or key holds the words, an exact title first, then a title that starts with them, one that holds them, and a key; what the caller starred leads, and the kind of the person setting leads each tie. A named thing that points at one before it is folded under it as also. mentions counts, by blueprint, the things that hold the words only in their other values',
          security: bearer,
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string' }, description: 'The words, found as one phrase' },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 30, maximum: 100 }, description: 'How many named things to read, folded ones included' },
            forPerson('catalog.read'),
          ],
        },
      },
      '/v1/entities/refs': {
        get: {
          summary: 'Every row a filter matches, as references only, what a bulk change reaches when everything is ticked: {refs: [{blueprint, key}], owners, hidden, version}. owners are the sources that own them, hidden whether every one is hidden',
          security: bearer,
          parameters: [
            { name: 'blueprint', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'filter', in: 'query', schema: { type: 'string' }, description: 'The JSON filter /v1/entities takes' },
            { name: 'state', in: 'query', schema: { type: 'string' }, description: 'active,missing,deleted' },
            { name: 'hidden', in: 'query', schema: { type: 'boolean' }, description: 'true counts the hidden rows in' },
          ],
        },
      },
      '/v1/entities/delete': { post: { summary: 'Delete many entities people made here at once: body {entities: [{blueprint, key}]} or {query: {blueprint, filter?, states?, hidden?, except?}}, never both. A row a source owns is refused, never deleted. Answers {changed, refused: [{blueprint, key, reason}]} (needs entities.edit)', security: bearer, requestBody: modelBody } },
      '/v1/entities/{blueprint}/{key}/cleanup': { post: { summary: 'Drop the values people set on fields a git source now provides, and hand an entity people made to git when git defines it. Answers {fields, ownerChanged} (needs entities.edit)', security: bearer, parameters: starParams } },
      '/v1/entities/bulk': { post: { summary: 'Make one edit to many entities: fields, relations, or hidden. Answers with the count changed and each refusal (needs entities.edit, or, for fields and relations, an edit rule that opens them to the caller: an entity no rule opens is named among the refusals)', security: bearer } },
      '/v1/entities/{blueprint}/{key}/hidden': { put: { summary: 'Hide an entity from views, or show it again (needs entities.edit)', security: bearer } },
      '/v1/entities/{blueprint}/{key}/related': { get: { summary: 'Graph traversal', security: bearer, parameters: [{ name: 'direction', in: 'query', schema: { type: 'string', enum: ['in', 'out', 'both'] } }, { name: 'depth', in: 'query', schema: { type: 'integer', maximum: 4 } }, { name: 'blueprints', in: 'query', schema: { type: 'string' } }] } },
      '/v1/wall': { get: { summary: 'The all-green view: one colour per entity of every blueprint shown on the wall, and per source', security: bearer } },
      '/v1/summary': { get: { summary: 'Compact estate overview', security: bearer } },
      '/v1/mine': { get: { summary: "What the caller owns, by what the person setting's paths reach, how each thing is theirs, how many there are, and whether they see everything", security: bearer, parameters: [{ name: 'green', in: 'query', description: 'false leaves the green things out of things; the count and the counts per blueprint still hold them', schema: { type: 'boolean' } }, { name: 'blueprint', in: 'query', description: 'Only the things of this blueprint, green ones too, the worst 200 read whole', schema: { type: 'string' } }] } },
      '/v1/findings': { get: { summary: 'Hygiene problems, each marked yours when it touches something the caller owns', security: bearer } },
      '/v1/findings/delete-now': { post: { summary: 'Delete now, with a tombstone, the entities a mass-drop finding holds back: body {entities: [{blueprint, key}]}, at most 5000. Answers {deleted} (needs entities.edit)', security: bearer, requestBody: modelBody } },
      '/v1/load': { get: { summary: 'What costs the hub over the last hours: deriving and grid shapes by blueprint, what people\'s stars cost each blueprint\'s grids beside how many stars and people it holds (stars), writes by source, API calls by caller and by caller and route, each with the most time first, beside the derive queue and the entities of each blueprint now (needs audit.view)', security: bearer, parameters: [{ name: 'hours', in: 'query', description: 'How many hours back, 24 when not given', schema: { type: 'integer' } }] } },
      '/v1/budgets': {
        get: { summary: 'The budgets the hub holds its sources, callers, and blueprints to: `changes` (entities a source changes in an hour), `calls` (API calls a caller makes in an hour), `entities` (entities a blueprint holds), `reads` (entities one row of a blueprint reads), each by name, `*` for every name with none of its own (needs audit.view)', security: bearer },
        put: { summary: 'Set every budget at once; one left out is no longer held. Each is `{ warn, limit }`: past `warn` the hub raises an over_budget finding, past `limit` it refuses what would add to it with 429 and Retry-After, or refuses the new entity (needs budgets.set)', security: bearer },
      },
      '/v1/changes': { get: { summary: 'The activity log: who changed what, newest first (needs audit.view). fold=batches shows a batch as the row that asked it (action.batched) and names each in batches, by id; batch=<id> reads one batch\'s rows', security: bearer, parameters: [{ name: 'fold', in: 'query', description: 'batches: a batch is one row', schema: { type: 'string' } }, { name: 'batch', in: 'query', description: 'Only the rows of this batch', schema: { type: 'string' } }, { name: 'actorKind', in: 'query', description: 'Comma separated: user, token, source, hub', schema: { type: 'string' } }, { name: 'category', in: 'query', description: 'Comma separated: estate, runs, model, layout, sources, secrets, access', schema: { type: 'string' } }, { name: 'outcome', in: 'query', description: 'Comma separated: ok, refused, failed', schema: { type: 'string' } }, { name: 'actor', in: 'query', schema: { type: 'string' } }, { name: 'until', in: 'query', schema: { type: 'string', format: 'date-time' } }, { name: 'before', in: 'query', description: 'Rows older than this id', schema: { type: 'integer' } }, { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } }, { name: 'blueprint', in: 'query', schema: { type: 'string' } }, { name: 'key', in: 'query', schema: { type: 'string' } }, { name: 'kind', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer' } }] } },
      '/v1/sources': { get: { summary: 'Every source with its freshness, what it acts for (actsFor, <blueprint>:<key> or null), whether it may define actions, and what it has written (writes)', security: bearer, responses: { '200': { description: 'The sources', content: { 'application/json': { schema: { type: 'object', properties: { sources: { type: 'array', items: { $ref: '#/components/schemas/Source' } } } } } } } } } },
      '/v1/sources/{id}': {
        get: { summary: 'One source and its recent runs: {source, runs}', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] },
        put: { summary: 'Register or change a source (needs sources.manage). actsFor, actions, and serves are set by an admin alone; a body that leaves one out keeps what the source had, and serves: null clears it. Only a runner has serves', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] },
        delete: { summary: 'Remove a source, its tokens, and what it has written (needs sources.manage)', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] },
      },
      '/v1/sources/{id}/refresh': { post: { summary: 'Pull a git source now, as the caller. Answers what the pull read and the errors it found (needs sources.refresh)', security: bearer, parameters: idParam } },
      '/v1/runs': { get: { summary: "The newest 50 runs of every source, newest first: {runs}", security: bearer } },
      '/v1/sources/{id}/hand-over': { post: { summary: 'Hand every entity a pusher owns to another pusher, optionally into a new scope, or only the entities of the blueprints named (body: to, scope?, blueprints?)', security: bearer } },
      '/v1/sources/{id}/adopt': { post: { summary: 'Give a pusher entities a person made, named one by one, optionally into its scope', security: bearer } },
      '/v1/guide': { get: { summary: 'The modelling guide as markdown: what belongs in the catalog, the shared names, and the field contracts', security: bearer } },
      '/v1/me/tokens': {
        get: { summary: "The caller's personal tokens, each made for one agent of theirs: {tokens: [{id, name, kind, agent, createdAt, lastUsedAt}]}. A person signed in only", security: bearer },
        post: { summary: 'Make a personal token for a new agent of the caller: body {name, host?}, host the machine it runs on. Answers {id, name, kind, token, agent}, the token shown this once; the agent sees what the caller sees and never decides a run. A person signed in only, never an agent', security: bearer, requestBody: modelBody },
      },
      '/v1/me/tokens/{id}/rotate': { post: { summary: "Give one of the caller's personal tokens a new secret; the old one stops working now. Answers the token as made, shown this once. A person signed in only, never an agent", security: bearer, parameters: idParam } },
      '/v1/me/tokens/{id}': { delete: { summary: "Revoke one of the caller's personal tokens, which disconnects its agent. A person signed in only, never an agent", security: bearer, parameters: idParam } },
      '/v1/me/agents': { get: { summary: 'The agents acting for the caller, newest first: each with its name, the client it came through, the machine it runs on (host), how it reads (label, <name> on <host>), how it signs in (via: key or issuer), when it was last heard from, and its keys. A person only', security: bearer } },
      '/v1/me/agents/{id}': { delete: { summary: 'Disconnect one of the caller\'s agents: its keys stop working now, and a token the issuer signed for its client before now is refused; a new sign-in is a new agent. Writes an agent.disconnected activity row. A person signed in only, never an agent', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] } },
      '/v1/view-as': { post: { summary: 'Start viewing the hub as another person, read-only, to check the access rules: body {email}. Answers {email, admin}; the activity log records it. From then on the web app sends x-orrery-view-as (or view_as on a GET) with every request, and anything but a read is refused. A real admin signed in on the session surface only; 403 otherwise, 404 for nobody of that address', security: bearer, requestBody: modelBody } },
      '/v1/telemetry': { post: { summary: "What a signed-in person's browser saw, relayed as theirs to the estate's telemetry: body {session, signals}. The page never holds the telemetry key or says who it is. Answers 204; 413 for a batch too large. The session surface only: 403 to any token", security: bearer, requestBody: modelBody } },
      '/v1/openapi.json': { get: { summary: 'This definition. On the machine surface it names the host it was fetched from, where a token works; on the session surface, the address people open. No token needed', security: [] } },
      '/v1/whoami': { get: { summary: 'Who the caller is, the roles they hold, the permissions those give, the previews open to them, web: the address people open the hub\'s pages on (one thing is web/entities/{blueprint}/{key}), and, where the hub names a notification desk for people, notifications: the page where they choose how they are told, and, where the hub names the estate\'s Vantage, vantage: its address, from which Sprout opens beside a page', security: bearer } },
      '/v1/access/previews': {
        get: { summary: 'Who each preview is open to: {previews: {garden: {open, people}}}, where open is nobody, people, or everyone, and people are the addresses named. A preview is a view held back until an admin opens it; `garden` is the ground view (admins only)', security: bearer },
        put: { summary: 'Set who each preview is open to: body {garden: {open, people}, welcome: {open, people}}. A person is in a preview when named, an admin too; an access token of a person is the person; any other token is in only once it is open to everyone. Writes a preview.changed activity row when something changed (admins only)', security: bearer },
      },
      '/v1/ground': { get: { summary: 'Every blueprint that names a ground and the caller sees, with how many of its entities hold a budgeted number and how many are inside every budget: {grounds: {<blueprint>: {items, measured, inside, share}}}. A preview: 404 to a caller it is not open to', security: bearer } },
      '/v1/ground/{blueprint}': { get: { summary: "One blueprint's ground, from what the caller may see: fields (the numbers read), items worst first (each with its measures, how many are over their budget, and why it is worth a visit), cover, rounds (where to go first), templates (what entities were started from, and how many are on an older version), plant (the action that starts a new one, when the caller may run it), forecast (numbers heading out of their budget, dates falling due, and the budgeted numbers whose past is not kept), and seasons (the share inside budget, week by week). A preview: 404 to a caller it is not open to", security: bearer, parameters: [{ name: 'blueprint', in: 'path', required: true, schema: { type: 'string' } }] } },
      '/v1/ground/{blueprint}/{key}': { get: { summary: 'One entity of a ground: its measures, what it is built on (foundations), the limits it holds (guards), what it copied from and who else did (taught), the past kept of each number (pasts), and its dates ahead. A preview: 404 to a caller it is not open to', security: bearer, parameters: [{ name: 'blueprint', in: 'path', required: true, schema: { type: 'string' } }, { name: 'key', in: 'path', required: true, schema: { type: 'string' } }] } },
      '/v1/map': { get: { summary: 'Every entity a map can be drawn of: each one of a blueprint that names a map and no part of another, with how many plots and members name it or one of its parts, how their checks stand, whether the caller owns it, whether it is primary (the boolean field the map names as `primary` is true on it), and its sector (the value of the field the map names as `sector`, or the title of the entity that relation names). A preview: 404 to a caller it is not open to', security: bearer } },
      '/v1/map/{blueprint}/{key}': { get: { summary: 'One entity\'s map: its parts, the places its things are in, its plots with where each is and how it is doing there, and its members in their places, in a plot or open. Every thing carries its checks in one shape (scorecard rules, budgets, guards) as pass, fail, or unknown, each with ladder (a scorecard\'s id, or budget:<field> and guard:<field>) and rung (its level, from 0); ladders lists every ladder the checks climb, {id, title, rungs}. A preview: 404 to a caller it is not open to', security: bearer, parameters: [{ name: 'blueprint', in: 'path', required: true, schema: { type: 'string' } }, { name: 'key', in: 'path', required: true, schema: { type: 'string' } }] } },
      '/v1/mine/walk/{blueprint}/{key}': {
        get: { summary: 'The caller\'s walk through one map: {steps: [{id, place, ladder, from, scope, things, addedAt}]}, oldest first. A stop is a climb on one place (null: tied to no place): the things standing on rung from of ladder, taken to its top, kept to scope (plot:<key>, kind:<blueprint>, or null for the whole place); things names each as blueprint:key. A person or a personal token; a machine keeps none (403). In the garden preview', security: bearer, parameters: [{ name: 'blueprint', in: 'path', required: true, schema: { type: 'string' } }, { name: 'key', in: 'path', required: true, schema: { type: 'string' } }] },
        post: { summary: `Put a stop on the caller\'s walk: body {place, ladder, from, scope, things}. The same climb again keeps its stop and takes the things named now. ${MOST_STEPS} at most on one map (409 past it). Answers the walk. Writes no activity row`, security: bearer, parameters: [{ name: 'blueprint', in: 'path', required: true, schema: { type: 'string' } }, { name: 'key', in: 'path', required: true, schema: { type: 'string' } }] },
      },
      '/v1/mine/walk/{blueprint}/{key}/{id}': { delete: { summary: 'Take one stop off the caller\'s walk. Answers the walk', security: bearer, parameters: [{ name: 'blueprint', in: 'path', required: true, schema: { type: 'string' } }, { name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'id', in: 'path', required: true, schema: { type: 'string' } }] } },
      '/v1/roles': { get: { summary: 'Every role with the permissions it bundles', security: bearer } },
      '/v1/roles/{id}': { put: { summary: 'Create or change a role: body {title, description, permissions} (needs users.manage)', security: bearer }, delete: { summary: 'Remove a role (needs users.manage)', security: bearer } },
      '/v1/users': {
        get: { summary: 'Everyone sign-in has let in, with their roles (needs users.manage)', security: bearer },
        post: { summary: 'Let a person in ahead of their first sign-in, with the roles named: body {email, roles?}. Answers the person; 409 for someone already here (needs users.manage; nobody gives roles that carry a permission they do not hold)', security: bearer, requestBody: modelBody },
      },
      '/v1/users/{email}': { delete: { summary: 'Remove a person: the hub forgets them and their roles, and every personal token they own is revoked (needs users.manage; nobody removes someone whose roles carry a permission they do not hold)', security: bearer, parameters: emailParam } },
      '/v1/posture': { get: { summary: 'The security posture: every blueprint, field, and action with who may see, change, or run it, the people and tokens it is judged for, the findings, the audiences and field classes with whom they let in and what they cover, the review queue, and how every field\'s reach was decided. An action also carries its icon and home as the caller sees them, whether its home\'s people or everyone may run it, when it last ran, and how many runs the last 90 days saw (posture.read)', security: bearer } },
      '/v1/posture/policy': {
        get: { summary: 'The audiences, field classes, edit rules, and held blueprints, and the git source that declares them, if one does (posture.read)', security: bearer },
        post: { summary: 'A new set of audiences, field classes, edit rules, and held blueprints, previewed (who gains and who loses sight of what) and saved when body.save is true: body {policy: {audiences, classes, edits, holds}, save}; edits or holds left out keeps the saved ones. Refused while a git source declares them (admins only)', security: bearer },
      },
      '/v1/posture/review': { post: { summary: 'Marks blueprints reviewed as they stand, so their fields leave the review queue: body {blueprints: [id]} (admins only)', security: bearer } },
      '/v1/posture/reach': { get: { summary: 'What one person or token may see, change, and run: ?kind=person|token&name= (posture.read)', security: bearer } },
      '/v1/posture/edits': { get: { summary: 'Who changes what by hand: every blueprint\'s fields and relations with the one authority over each (an edit rule, the holders of entities.edit, admins, sources, or derived) and why, and the hand values standing over what a source says, oldest first. With ?person=<address>, what the edit rules open to that person, on every entity or on how many of their own (posture.read)', security: bearer } },
      '/v1/posture/who': { get: { summary: 'Everyone who may see, change, or run one target, and through which audience or grant, or for a field by its summary mark alone: ?target=blueprint:<id>|field:<blueprint>.<field>|action:<id> (posture.read)', security: bearer } },
      '/v1/posture/change': { post: { summary: 'One change to many targets\' access or admin-only mark, previewed (who gains, who loses) and saved when body.save is true: body {change: {targets, access?: {op, grants?, audiences?, everyone?}, adminEdit?}, save}. A field in a class is refused: change the class (admins only)', security: bearer } },
      '/v1/users/{email}/roles': { put: { summary: 'Set the roles a person holds: body {roles} (needs users.manage)', security: bearer } },
      '/v1/grid/{blueprint}': { get: { summary: "A catalog grid's shared layout: the filter and sort it opens with, and its columns. With arranged: standard, columns holds only what a person changed on top of the column standard, each {id, width?, hidden?, after?} where after names the column it was placed after (null for first)", security: bearer }, put: { summary: 'Change any part of a grid\'s shared layout: body {columns?, arranged?, filter?, sort?}; what it leaves out stays (needs views.arrange)', security: bearer } },
      '/v1/conventions': { get: { summary: 'The relation conventions: {conventions: [{id, title?, description?, groups: [group], relations: [relation]}], source?}. Each blueprint of a named group that lacks one of the relations is an unmet_convention finding', security: bearer }, put: { summary: 'Set the relation conventions, for everyone: body {conventions: [{id, title?, description?, groups, relations}]}. Refused while a git source declares them under config.conventions (409) (needs model.edit)', security: bearer } },
      '/v1/grid-standard': { get: { summary: 'The column standard every catalog grid opens with: ranks of column patterns, first to last, and the patterns hidden until someone shows them', security: bearer }, put: { summary: 'Set the column standard, for everyone: body {ranks: [{id, title?, description?, columns: [pattern]}], hidden?: [pattern], widths?: {pattern: pixels}}. Refused while a git source declares it under config.columns (needs views.arrange)', security: bearer } },
      '/v1/catalog/layout': { put: { summary: 'Set any part of how the list of blueprints is laid out, for everyone: the order of the group headings, the lines that part them into sections (each with a title, its groups, and whether it keeps them in the order given or by name), which of them start closed, the order of the blueprints inside the groups it names, and which blueprints are hidden from the list: body {order, sections: [{title, sort: curated|name, groups}], closed, blueprints: {group: [ids]}, hidden} (needs catalog.organize)', security: bearer } },
      '/v1/export': { get: { summary: 'Entities people made or changed by hand as catalog YAML (scope=all adds what sources pushed); the model itself is /v1/model/export', security: bearer, parameters: [{ name: 'blueprint', in: 'query', schema: { type: 'string' } }, { name: 'key', in: 'query', schema: { type: 'string' } }, { name: 'scope', in: 'query', schema: { type: 'string', enum: ['ui', 'all'] } }] } },
      '/v1/access': { get: { summary: "The access settings: {person, adminOnly}. person says which blueprint holds the people who sign in, which field holds their address, and the paths that say what each one owns (owns); adminOnly, the blueprints only an admin sees", security: bearer } },
      '/v1/access/person': { put: { summary: 'Set which blueprint holds the people who sign in: body {blueprint, field?, owns?: [path | {as?, path}]}, or null for none. Answers the access settings. Admin only; 400 for a setting the model refuses', security: bearer, requestBody: modelBody } },
      '/v1/secrets': { get: { summary: 'The secrets actions and health checks send, by name, where each may be sent, and when it changed: {secrets: [{name, origins, updatedAt}]}. A value is never answered (needs secrets.manage)', security: bearer } },
      '/v1/secrets/{name}': {
        put: { summary: 'Set a secret, or where it may be sent: body {value?, origins?}, at least one of them. A value is sealed at rest. origins names the only places the hub sends it, such as https://api.example.com; a new secret with none is sent nowhere, and a value alone keeps the ones it had (needs secrets.manage)', security: bearer, parameters: nameParam, requestBody: modelBody },
        delete: { summary: 'Remove a secret (needs secrets.manage)', security: bearer, parameters: nameParam },
      },
      '/v1/tokens': {
        get: { summary: 'Every token the hub issued, never its secret: {tokens: [{id, name, kind, role, source, owner, agent, icon, createdAt, lastUsedAt}]} (needs tokens.manage)', security: bearer },
        post: { summary: 'Issue a token: body {kind: source, name, source} for a pusher or a runner, or {kind: access, name, role} for a machine that reads and acts with the role\'s permissions, which the caller must hold. Answers {id, name, kind, token}, the token shown this once (needs tokens.manage; never with a personal token or by an agent)', security: bearer, requestBody: modelBody },
      },
      '/v1/tokens/{id}': { delete: { summary: 'Revoke a token: it stops working now (needs tokens.manage; never with a personal token or by an agent)', security: bearer, parameters: idParam } },
      '/v1/tokens/{id}/picture': { put: { summary: 'The logo a machine is drawn by where it asked for something: body {icon}, a name from the icon set or a custom icon, or null for its first letter. Kept by the token\'s name, so every token of that name shares it. Never on a personal token (422) (needs tokens.manage)', security: bearer, parameters: idParam, requestBody: modelBody } },
      '/v1/scorecards': { get: { summary: 'Every scorecard with its levels and rules', security: bearer } },
      '/v1/scorecards/{id}': {
        put: {
          summary:
            'Define or change a scorecard (needs model.edit, or a source token whose source has the scorecards grant: then its origin is {kind: source, source}, it is that source alone to change or remove, and it may not put over one git or another source defined). A rule holds where (a filter the hub judges) or judged ({field, check?}: another judge decided it, and its state is the entry under check, the rule id when left out, in an object field a checks aggregation fills: pass, fail, or unknown when the judge had no data; a rule with no entry does not apply to the entity)',
          security: bearer,
        },
        patch: { summary: `Change part of a scorecard, or create one, as JSON Merge Patch over its definition: a list, such as levels, is sent whole. ${MODEL_SAVE}`, security: bearer, parameters: idParam, requestBody: modelBody },
        delete: { summary: 'Remove a scorecard (needs model.edit; a source token removes only a scorecard its source put)', security: bearer },
      },
      '/v1/scorecards/{id}/results': { get: { summary: 'Entities × rules with the level each reached. A row holds each rule that applies to it: true, false, or null when its judge had no data, which holds it below that level', security: bearer } },
      '/v1/scorecards/{id}/trend': { get: { summary: 'Entities per level per day', security: bearer } },
      '/v1/alerts': { get: { summary: 'Firing alerts and the entities they attach to, each marked yours when it fires on something the caller owns', security: bearer } },
      '/v1/checks': { get: { summary: 'Every health check with its latest result per runner', security: bearer } },
      '/v1/events': { get: { summary: 'The live event stream (text/event-stream): a hello event with the hub\'s version first, then an event for each change the caller may see: entity, estate, derived, blueprints, icons, sources, access, actions, action_run, and started, each with its JSON as data, and a ping every 25 seconds. An admin viewing as someone passes view_as', security: bearer, parameters: [{ name: 'view_as', in: 'query', schema: { type: 'string' }, description: 'The address of the person an admin views the hub as' }] } },
      '/v1/photos/{sha}/{size}': { get: { summary: "A person's photo by the hash of its bytes, as image/jpeg; its address never serves anything else, so it is kept for good", security: bearer, parameters: [{ name: 'sha', in: 'path', required: true, schema: { type: 'string' } }, { name: 'size', in: 'path', required: true, schema: { type: 'string', enum: ['small', 'large'] } }] } },
      '/v1/icons': { get: { summary: 'The custom icons the hub holds: {icons: [{name, type, sha256, size, owner, updatedAt}]}. owner is the source that put one, git:<source> for a git source, or ui', security: bearer } },
      '/v1/icons/{name}': {
        get: {
          summary: 'An icon file: the custom icon of that name, else the built-in brand file; 404 for a concept icon (drawn by the web app) or an unknown name. Sends ETag; If-None-Match answers 304',
          security: bearer,
          parameters: [
            { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'theme', in: 'query', schema: { type: 'string', enum: ['dark', 'light'] }, description: 'light gives the light-theme copy of a brand mark drawn in ink, where there is one' },
          ],
        },
        put: {
          summary: 'Create or replace a custom icon: the body is the image, its type in Content-Type (image/svg+xml, image/png, image/webp; at most 256 KiB). A source token may call it, as a forge reader does for a repository logo; anyone else needs entities.edit. Answers {name, type, sha256, size}. 400 a name outside ^[a-z0-9][a-z0-9_]{0,62}$, 409 a built-in name or an icon set in git, 413 too big, 415 another type, 422 an unsafe SVG or bytes that are not the type',
          security: bearer,
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' } }],
          requestBody: { required: true, content: { 'image/svg+xml': { schema: { type: 'string', format: 'binary' } }, 'image/png': { schema: { type: 'string', format: 'binary' } }, 'image/webp': { schema: { type: 'string', format: 'binary' } } } },
        },
        delete: { summary: 'Remove a custom icon (admins only)', security: bearer, parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }] },
      },
      '/v1/ingest/blueprints': { put: { summary: 'Offer the blueprints a pusher writes; missing ones are created, existing ones gain the fields and relations they lack (source token)', security: bearer } },
      '/v1/ingest/runner/checks': { get: { summary: 'Checks assigned to this runner, with secrets opened (runner token)', security: bearer } },
      '/v1/ingest/runner/results': { post: { summary: 'Check results from a runner', security: bearer } },
      '/v1/mine/preferences': { get: { summary: 'The caller\'s preferences, kept on the person for every device: {preferences: {welcomed, release}}. A name never set reads as its fallback. A person\'s alone: a machine token keeps none (403)', security: bearer } },
      '/v1/mine/preferences/{name}': { put: { summary: 'Set one of the caller\'s preferences: body {value}. 404 for a name the hub does not keep, 400 for a value it does not take. Writes no activity row, and is refused while viewing as someone', security: bearer } },
      '/v1/welcome': { get: { summary: 'The welcome tour as the caller is shown it: {version, steps: [{id, to, spot, title, text}]}, with nothing in it the caller may not see. 404 outside the welcome preview', security: bearer } },
      '/v1/access/welcome': { get: { summary: 'What the estate sets of the welcome tour: {welcome: {version, blueprint?, example?, actions?, steps?, source?}} (admins only, inside the welcome preview)', security: bearer }, put: { summary: 'Set the welcome tour: body {version, blueprint?, example?, actions?: [<action id>, best first], steps?: {<step>: {shown?, title?, text?, empty?}}}; empty is a step\'s words for a reader who may run no action, on a step that has them. Refused while a git source declares it under config.welcome (409). Writes a welcome.changed activity row when something changed (admins only, inside the welcome preview)', security: bearer } },
      '/v1/mine/approvals': { get: { summary: 'How many records of the estate\'s approvals blueprint wait for the caller: pending, and naming them among the approvers, read through what they may see: {blueprint, waiting}. blueprint is null when the hub names none or the caller may not see it. ?rows=<n> (at most 50) adds rows, the newest of them, each {key, title, fields, requester, updatedAt, actions: [{id, title, description, approval, inputs, ownSignIn?}]}: the row actions the reader may run on that record, without the inputs the hub works out. An approve (a decide action with verdict approve) on the record of a run that asks inputs of whoever approves it lists those inputs among its own, marked from: approver, so a portal draws the values and the Approve on one card and posts them with the press; the hub hands them to the run\'s approval. ownSignIn is true on one that needs the person\'s own sign-in, which this request does not carry (a run made as whoever approves it): a portal sends them to the record\'s url to do it. ?for=<address>, from a token that holds actions.list, answers for that person as the hub judges them, never with the override of an admin, so a portal shows their approvals and decides one by running its action with for', security: bearer } },
      '/v1/mine/fill': { get: { summary: 'What the caller could fill in: for each field an edit rule opens to them as an owner, how many of their own entities of a blueprint hold no value of it', security: bearer } },
      '/v1/mine/picture': { put: { summary: 'The picture the caller shows everyone in place of their photo: body {icon}, a name from the icon set, or null for their photo again. Answers the caller as a person. A person only', security: bearer, requestBody: modelBody } },
      '/v1/mine/pins': {
        get: { summary: 'What the caller pinned, in the order they keep them: {pins: [{kind, id}]}. An action pin keeps it at the top of their own Self-service page, and shows while they may run or change it; a blueprint pin keeps it at the top of their catalog list, and shows while they see some of it. A person or a personal token; a machine keeps none (403)', security: bearer },
        put: { summary: 'Put the caller\'s pins in order: body {order: [{kind, id}]}. The named pins come first, in that order, and the rest keep theirs after them. Answers the pins', security: bearer, requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['order'], properties: { order: { type: 'array', maxItems: MOST_PINS, items: pin } } } } } } },
      },
      '/v1/mine/pins/{kind}/{id}': {
        put: { summary: `Pin an action the caller may run or change, or a blueprint they see some of, after their other pins; pinning one again changes nothing. ${MOST_PINS} of a kind at most a person (409 past it). Answers the pins. Writes no activity row`, security: bearer, parameters: pinParams },
        delete: { summary: 'Let a pin go. Answers the pins', security: bearer, parameters: pinParams },
      },
      '/v1/mine/stars': { get: { summary: 'What the caller starred, their favorites, newest first: {stars: [{blueprint, key}]}, only what they may see today; the rest are kept and show again when they may. What a person starred comes first in every catalog grid they read; a query, an export, and a report never read it. A person or a personal token; a machine keeps none (403)', security: bearer } },
      '/v1/mine/stars/table': { get: { summary: 'Everything the caller starred and may see, as one query answer: each blueprint a source, its fields and relations columns, one column where blueprints share a field, every state. The favorites page draws it', security: bearer } },
      '/v1/mine/stars/{blueprint}/{key}': {
        put: { summary: 'Star an entity the caller may see: one of their favorites, first in every catalog grid they read. Starring one again changes nothing; 404 for what they may not see. Answers {starred}. Writes no activity row, and is refused while viewing as someone', security: bearer, parameters: starParams },
        delete: { summary: 'Let a star go. Answers {starred}', security: bearer, parameters: starParams },
      },
      '/v1/actions': { get: { summary: 'The self-service actions the caller may run, each with canRun, pinned (the caller keeps it at the top of their own page; absent for a machine), iconShown (the icon to draw: its own, else its home\'s, else its one blueprint\'s, else rocket), homeShown ({id, entity, title, icon, yours}: its home as the caller sees it, yours when they own it; null when it has none, the home is gone, or they may not see it), and stats ({usualSeconds, failedInARow}: how long a run usually takes, null until three have succeeded, and how many of its newest runs failed in a row); a holder of actions.manage also gets the rest, marked canRun false. Beside them, reads: the blueprints what the caller owns is read from when an action asks who owns what, so a page reads the list again when one moves; empty for a machine. And person: the blueprint the estate says a person is, which a person input picks from, null when it says none. With ?for=<email> and actions.list, the actions that person may run, each with home ({id, title}) when they may see it. With ?on=<event type> and actions.list, the actions that type of event starts instead: {actions: [{id, title, description?, home? (blueprint:key, when the caller may see its blueprint), on (only the entries of that type), defined (git: change it in its catalog file; desk: add or take away an entry with POST or DELETE /v1/actions/{id}/on)}]}', security: bearer, parameters: [{ name: 'for', in: 'query', required: false, schema: { type: 'string' } }, { name: 'on', in: 'query', required: false, schema: { type: 'string' }, description: 'A CloudEvents type, such as com.example.item.moved' }] } },
      '/v1/actions/layout': { get: { summary: 'How the Self-service page lays its sections out: the order and which start closed. A section is a home, named by its entity id, or a group, named by its name; a home the caller may not see is left out', security: bearer }, put: { summary: 'Set the self-service section order and which start closed: body {order, closed}, the empty name in closed being the section of what has no home and no group; a home the caller may not see keeps its place (needs catalog.organize)', security: bearer } },
      '/v1/actions/{id}': { get: { summary: 'One action, as the list answers it, with its inputs. ?for=<address>, from a machine access token that holds actions.list, reads it as that person instead, judged by the rules alone: a portal draws the form they run it with. An action they may not run is not found', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'for', in: 'query', required: false, schema: { type: 'string' } }] }, put: { summary: 'Define or change an action (needs actions.manage, or a source token whose source has the actions grant: then its origin is {kind: source, source}, it keeps the access and the home an admin set, and it may not put over an action another source or git defined; a source with the approvals grant alone puts actions on the approvals blueprint only, and the hub opens each to the records\' approvers, marks it people, and keeps it off the Self-service page; people: true reserves an action for a person, and an agent is refused it; agents: true makes it an agent\'s alone: no person is offered it by hand (no line, pin, home, entity menu, or form, and canRun is false to a person with no agent), a person\'s own browser is refused its run and batch with 403, and an agent, a token, a product, a schedule, and a report run it as any other, so it takes neither people: true nor form: false; only an admin sets access or home, and a home is an entity id of a blueprint the caller sees). An input may carry when (a filter over the inputs above it: asked only while it matches), value (an expression over the inputs above it: worked out, never asked), unique ({blueprint, field}: refused when an active entity holds the value), and show (fields under each option of an entity or person input); the action may carry sections ([{title, description?, inputs}]) and walk (one section at a time). A job backend\'s template is a fixed name, or names what the job runs as from the entity the run is on, as infra-apply-{{ entity.fields.infra_principal }}: it reads only fields of that entity, each a stored string or enum that is locked (overridable: false), on every blueprint the action runs on, and the save is refused for anything else, for a field the action\'s own refreshes names, and while another action writes the field. on ([{event, where?, as}], at most 50) names the events that start a run of it, at POST /v1/ingest/events: event is a CloudEvents type; where is fields of the event\'s data, each compared as text, that must all equal what it says; as is the sign-in address of the person each run is asked for, judged as their own ask, approvals included. An action an event starts runs on no blueprint and is no tool. A caller names only themselves in as, unless it is an admin or holds actions.ask; an entry the action already holds stays as it is. One entry is added or taken away alone with POST or DELETE /v1/actions/{id}/on; an action defined in git is refused with 409, to be changed in its catalog file', security: bearer }, delete: { summary: 'Remove an action (needs actions.manage; a source token removes only an action its source put)', security: bearer } },
      '/v1/actions/{id}/targets': { get: { summary: 'What the caller may run an action on: {entities, approval}, the entities its rules let them run it on and those whose runs wait for approval. ?narrow={input: value} keeps only targets that hold the values of the inputs that narrow it. ?for=<address>, from a machine access token that holds actions.list, answers for that person instead, judged by the rules alone. ?q=<text>, ?of=<blueprint:key>, or ?limit=<n> (at most 50) answers one page in title order, with total, the count of every match', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'narrow', in: 'query', required: false, schema: { type: 'string' } }, { name: 'for', in: 'query', required: false, schema: { type: 'string' } }, { name: 'q', in: 'query', required: false, schema: { type: 'string' } }, { name: 'of', in: 'query', required: false, schema: { type: 'string' } }, { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 50 } }] } },
      '/v1/access/lets-in': { post: { summary: 'Whether one person is let in, judged now on their own person entity as a rule\'s are: body {address, grants?: [{path?, field?, values}], entity?: blueprint:key}, answered {letsIn}. With grants, one of them must let the person in; with an entity, the person must also see it as the hub shows it to them, by its blueprint\'s rule and with no hold kept from them (ORY-2005). For a product that names people by grants, such as a run\'s approvers, or that offers a person an entry the catalog lists, to check one person before it acts; a machine access token with actions.ask', security: bearer } },
      '/v1/access/holds': {
        get: { summary: 'What waits to be vetted on the held blueprints the caller vets, oldest first: {blueprints: [{blueprint, audience, releases}], waiting: [{blueprint, key, title, owner, heldAt}], audiences: [{id, title}]}. A new entity of a held blueprint is seen only by its vetting audience, admins, and machine access tokens until a person releases it (ORY-2005); releases says whether the caller may. Empty for anyone who vets none', security: bearer },
        put: { summary: 'Which blueprints are held, and the audience that vets each: body {holds: [{blueprint, audience}]}. An entity written after its blueprint is held waits to be vetted; one that existed before counts as released. Writes an access.changed activity row when something changed. Refused while a git source declares the policy, which marks them under config.access holds (admins only)', security: bearer },
      },
      '/v1/access/holds/{blueprint}/{key}/release': { post: { summary: 'Release one held entity: body {to?: [audience]}, to everyone its blueprint lets in when to is left out, or to the audiences named; answered {released, to}. It never widens past the blueprint\'s own rule, and field rules and classes still hold. An admin, or a person in the vetting audience who holds access.values; never an agent. Writes an access.released activity row, which goes to Annals', security: bearer, parameters: starParams } },
      '/v1/actions/{id}/on': {
        post: { summary: 'Add one entry to what starts the action: body {event, where?, as}, as in on on the definition. Nothing else of the action moves, its origin included. The caller names only themselves in as, unless it is an admin or holds actions.ask; the person named must have signed in and be one who may run the action. Refused with 409 for an action defined in git, whose on lives in its catalog file. Recorded as action.changed. Answers {action: {id, title}, on, added}: added is false when an equal entry (the same event, where, and as) was already there', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionTrigger' } } } } },
        delete: { summary: 'Take one entry away from what starts the action: body {event, where?, as}, the entry as it was added, with the same rule for who may name whom. Answers {action: {id, title}, on, removed}: removed is false when no equal entry was there', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionTrigger' } } } } },
      },
      '/v1/actions/{id}/run': { post: { summary: 'Run an action: body {entity?: {blueprint, key}, inputs}. for: <the sign-in address of a person> asks in the name of that person (a machine access token with actions.ask), and then approvers: [{path?, field?, values}] names who alone decides the run if it waits, never that person: the hub judges it as theirs, never with the override of an admin, and a person it has not met is added with no role. With approvers and no person named, the caller asks for itself alone (a machine access token with actions.ask), and the run waits for one of them. requestedFor: <the sign-in address of a person> asks as the caller itself (a machine access token with actions.ask) for that person, who is kept on the run as requestedFor and needs no access: the caller\'s own access lets it run the action, the person never decides the run, and the hub tells them nothing of it; with approvers it always waits for one of them. requesterDecides: true, named only with requestedFor, lets that person approve or decline the run when the approvers (or, with none named, the action\'s rules) let them in, never their agent, and the decision records requesterDecided. Name for or requestedFor, never both. event: <an id>, named only with for, is the event of the caller\'s own the run is asked for: asked again with the same id, the same action answers the run it started (200) and starts nothing. tiers: [read|data|act] asks for tool tiers beyond those the action carries; such a run always waits, and only someone who holds each tier on that entity approves it. revises: <run id> names a run of the same action on the same entity, by the same person, that was sent back or still waits for its decision: the new run is its next round, and one that still waits ends cancelled, superseded by it. work: [<name>] names the work the run is for, each by its short name, key, id, or address, and why: <a sentence> says why it is asked for: both show whoever approves it, and never decide who does. Left out, a run that revises another keeps its work and why. Answers the run, each attachment input said by its length as a list of runs says it; the action itself names who may run it. Each input is checked as its kind and by its rules; a refusal over one input answers {error, input}, input being its name. An input whose when does not match is not asked: what is sent for it is dropped. An input with a value is worked out by the hub, never taken from the body. A unique input is refused when an active entity already holds the value. A many input with current changes a list the entity holds: the hub renders current as the run is asked for and keeps it on the run as current, by input name, and refuses a run that leaves every such list as it is, as a set, over the first of them. A list a person types holds each value once. An action whose answer is revealed is answered once its backend answers, up to 10 minutes, with the answer as told. An action whose backend says secret answers a person\'s own page alone, with toldSecret, what of it to hide: asked for any other way, its run waits for the approval of the person it was asked for. A caller that accepts text/event-stream is then answered as a stream when that takes more than a moment: event run with the run as it started, event progress for each step the backend tells, a comment every 15 seconds, and last event answer with {status, body}, the status and body of the plain answer', security: bearer, requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { entity: entityRef, inputs: { type: 'object', additionalProperties: true }, for: { type: 'string' }, requestedFor: { type: 'string' }, requesterDecides: { type: 'boolean' }, event: { type: 'string', maxLength: 256 }, approvers: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, field: { type: 'string' }, values: { type: 'array', items: { type: 'string' } } }, required: ['values'] } }, tiers: { type: 'array', items: { type: 'string', enum: ['read', 'data', 'act'] } }, revises: { type: 'string' }, work: { type: 'array', items: { type: 'string' } }, why: { type: 'string' } } } } } } } },
      '/v1/actions/{id}/batch/preview': { post: { summary: 'What a batch of the action would run on, before anything is asked: body {entities: [{blueprint, key}]} or {query: {blueprint, filter?, states?, hidden?, except?}}, and {inputs}. Answers {total, max, entities: [{blueprint, key, title}], refused: [{blueprint, key, title, reason}], approval, estimate: {seconds, basis} | null, ahead}. Only for an action with batch', security: bearer } },
      '/v1/actions/{id}/batch': { post: { summary: 'Run the action on many entities at once, the same body as the preview: each entity gets its own run, judged as one asked alone, naming the batch. Answers the batch {id, asked, refused, counts, done}. A runner is handed every run asked alone before any run of a batch', security: bearer } },
      '/v1/access/approvals': { get: { summary: 'The blueprint the hub writes its own approvals into, {approvals: {blueprint} | null}', security: bearer }, put: { summary: 'Names the approvals blueprint, or null for none; an admin\'s. The blueprint needs a decision field', security: bearer } },
      '/v1/access/work': { get: { summary: 'The blueprint that holds the work runs name, {work: {blueprint, key?, state?, url?, partOf?, decidedIn?} | null}', security: bearer }, put: { summary: 'Names the work blueprint, or null for none; an admin\'s: body {blueprint, key?, state?, url?, partOf?, decidedIn?}. key says where a short name goes in a key, such as default/{name}; state and url name fields; partOf names the relations that say what the work is part of, the first that holds something shown; decidedIn names those that say what decided it', security: bearer } },
      '/v1/schedules': { get: { summary: 'Schedules: the caller\'s own, or every one for someone who decides approvals, {schedules}, each with agent and byHand, how its owner asked for it, as on a run', security: bearer }, post: { summary: 'Asks for a schedule as the caller\'s: body {action, title, target: {entity?} | {entities?: [{blueprint, key}]} | {matching?: {blueprint, filter?, states?, hidden?, except?}} | {query?: savedQueryId}, inputs, cadence: {every: once, on: ISO moment, tz} | {every: hour, minute, tz} | {every: hours, hours: 2|3|4|6|8|12, at, tz} | {every: day, at, tz} | {every: week, days, at, tz}, deliver?, tell?: failed | anyFailed | every}. tell says which results its owner and the people in deliver hear of, only failures when left out. One on repeat waits for approval; once is a run put off, fires at its moment, and is then done. It says the load it adds', security: bearer } },
      '/v1/schedules/awaiting': { get: { summary: 'The schedules waiting for the caller to decide them: {schedules, people, machines}, people and machines being who asked for them, as on the list of runs', security: bearer } },
      '/v1/reports': { get: { summary: 'The reports the caller may see, the newest published first: {reports: [{key, title, owner, home, yours, status, statusReason, editions, latest: {number, publishedAt, summary, stats}, schedules: [{id, title, when, state, nextAt, owner}]}], total}. home keeps it to the reports of one entity. A report is seen by whoever sees its home and always by its owner; one closed to its home (its closed field, ORY-2009) is listed only to its owner, its readers, and admins. A report\'s readers are people by address, everyone who signs in, an audience, or the people its home names by a relation (ORY-2010)', security: bearer, parameters: [{ name: 'home', in: 'query', schema: { type: 'string' }, description: 'blueprint:key' }, forPerson('queries.read')] } },
      '/v1/datasets': { get: { summary: 'The published datasets the caller may read in a query, as the source $data:<id>: {datasets: [{id, title, description, icon, columns: [{id, title, type}], fresh, entity, fetchedAt, range}]}. range is null for a table read whole, or {last, step} for one read over a time range (ORY-3012): a query names its range, or reads its last span', security: bearer, parameters: [forPerson('queries.read')] } },
      '/v1/datasets/{id}/refresh': { post: { summary: 'Reads a dataset from its tool again, whatever answer is kept, as a run of the caller: {fetchedAt, rows, range?}; one that takes a range reads the one from, to, and step name', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, ...rangeParams] } },
      '/v1/reports/check': { post: { summary: 'Reads a report layout and names every problem with its line, as an edit would refuse it, the saved queries and tools it names judged as the caller: {issues: [{line, message}]}. Empty issues means it reads. Body {layout}', security: bearer } },
      '/v1/reports/{key}': { get: { summary: 'A report as the caller may see it: {report, canChange, versions: [{version, note, by, at, restoredFrom}], editions: [{number, publishedAt, summary, headline, period, revision, replaced}] newest first (by the period each covers, a period\'s older revisions under it; by number where it covers none), stats: [{name, title, unit, decimals, better}], schedules: [{id, title, when, state, nextAt, owner}]}, newest first. A report is changed only by running an action with the report backend. A report closed to its home (ORY-2009) answers 404 to whoever sees or owns its home: only its owner and admins read it whole and change it, and its readers read its editions alone', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, forPerson('queries.read')] } },
      '/v1/reports/{key}/versions/{version}': { get: { summary: 'One version of a report layout: {layout}', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'version', in: 'path', required: true, schema: { type: 'integer' } }] } },
      '/v1/reports/{key}/editions/{number}': { get: { summary: 'One edition whole: {content: {title, number, publishedAt, blocks}, data: {<data set>: {columns, rows, total, truncated, error}}}', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'number', in: 'path', required: true, schema: { type: 'integer' } }, forPerson('queries.read')] } },
      '/v1/reports/{key}/section': { get: { summary: 'One section of the report\'s newest edition, drawn as Markdown, as the reader reads the report: {report, edition: {number, publishedAt, period}, section, markdown, sections}. A section is a heading of the layout and every block under it until the next heading as high, or one block by its title; the name matches in any case, with spaces or hyphens alike. markdown is null where the edition has no such section, and sections names those it has', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'name', in: 'query', required: true, schema: { type: 'string' } }, forPerson('queries.read')] } },
      '/v1/reports/{key}/periods/{period}': { get: { summary: 'The newest revision of the edition that covers a period (ORY-5012), whole, as an edition is, with its number: {content, data, number}. A period is 2026-03-05 for a day, 2026-W10 for a week, 2026-03 for a month, or 2026-Q1 for a quarter', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'period', in: 'path', required: true, schema: { type: 'string', pattern: PERIOD_KEY.source } }, forPerson('queries.read')] } },
      '/v1/reports/{key}/editions/{number}/body': { get: { summary: 'One edition drawn as HTML: profile=email (the default) is a whole page with every style inline, to read or forward; profile=web is the fragment the hub page draws', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'number', in: 'path', required: true, schema: { type: 'integer' } }, { name: 'profile', in: 'query', schema: { type: 'string', enum: ['email', 'web'] } }] } },
      '/v1/reports/{key}/editions/{number}/data': { get: { summary: 'The data sets one edition read, as kept, as a JSON download', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'number', in: 'path', required: true, schema: { type: 'integer' } }] } },
      '/v1/reports/{key}/editions/{number}/data/{set}/export': { get: { summary: 'One data set an edition kept, as an Excel workbook of the rows it kept when it was published, never read again: a sheet of its rows and an About sheet that says what it is and whether the edition kept only the first rows. With table, the columns that table shows, in its order and with its titles; without, every column of the set. Whoever may read the edition may download it; a data set or table the edition did not keep answers 404', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'number', in: 'path', required: true, schema: { type: 'integer' } }, { name: 'set', in: 'path', required: true, schema: { type: 'string' }, description: 'The data set\'s name in the layout, as a table block\'s data names it' }, { name: 'table', in: 'query', schema: { type: 'integer', minimum: 0 }, description: 'The index of a table block in the edition\'s blocks that shows this data set' }] } },
      '/v1/reports/{key}/previews/{run}/data/{set}/export': { get: { summary: 'One data set a preview kept, as an Excel workbook, the same as an edition\'s: for whoever may see the report', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'run', in: 'path', required: true, schema: { type: 'string' } }, { name: 'set', in: 'path', required: true, schema: { type: 'string' } }, { name: 'table', in: 'query', schema: { type: 'integer', minimum: 0 }, description: 'The index of a table block in the preview\'s blocks that shows this data set' }] } },
      '/v1/reports/{key}/previews/{run}': { get: { summary: 'The preview a report preview run drew, kept with the run: the same shape as an edition', security: bearer, parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, { name: 'run', in: 'path', required: true, schema: { type: 'string' } }] } },
      '/v1/schedules/history': { get: { summary: 'Every firing over the last days (default 7, at most 90) of the schedules the caller may see, or of the one named, oldest first, {since, days, firings: [{schedule, at, run, batch, runs, succeeded, failed, open, stopped, seconds, startedAt, endedAt, error}]}', security: bearer, parameters: [{ name: 'days', in: 'query', schema: { type: 'integer' } }, { name: 'schedule', in: 'query', schema: { type: 'string' } }] } },
      '/v1/schedules/{id}': { get: { summary: 'One schedule', security: bearer }, put: { summary: 'Changes a schedule; one on repeat that fires differently waits for approval again, and a new title, deliver, or tell keeps it as it stands', security: bearer }, delete: { summary: 'Removes a schedule', security: bearer } },
      '/v1/schedules/{id}/approve': { post: { summary: 'Approves a schedule that waits; needs actions.approve or admin', security: bearer } },
      '/v1/schedules/{id}/decline': { post: { summary: 'Declines a schedule that waits, body {reason?}', security: bearer } },
      '/v1/schedules/{id}/pause': { post: { summary: 'Pauses a schedule', security: bearer } },
      '/v1/schedules/{id}/resume': { post: { summary: 'Starts an approved, paused schedule firing again', security: bearer } },
      '/v1/schedules/{id}/run': { post: { summary: 'Fires an approved schedule now', security: bearer } },
      '/v1/action-insights': { get: { summary: 'What self-service was used for over days (default 30): per action, per person, batches, and each runner by hour of the day; needs audit.view', security: bearer, parameters: [{ name: 'days', in: 'query', schema: { type: 'integer' } }] } },
      '/v1/query': { post: { summary: 'Runs a query: every row each of its blueprints matches, read through the caller\'s view, up to 50,000. Body {sources: [{blueprint, clauses: [{field, op, value, not?, where?, match?}], search?, states?, hidden?, changes?: {fields?}}] where a clause on a relation (field r:<name>, op exists) may hold where, conditions on the entities it reaches, and match any|all|none of them meeting them, columns: [id or {id, title, from}], view?}; a column is a field, a relation as r:<name>, or $type, title, key, $status, state, $owner, lastSeenAt, updatedAt, or read through relations: r:<path> the titles at the end of a relation path (team.department, <-blueprint:relation for a hop in) and r:<path>@<field> a field there, each a list. view {where: [{field: <column id>, op, value, not?}], sort: [{column, desc?}], group: [column], totals: {column: count|filled|distinct|sum|avg|min|max}, widths} is how the answer is shown; this route answers the rows as read, and an export, a batch, or a schedule takes the rows it keeps. range? {from?, to?, step?} is the time every dataset that takes one is read over (ORY-3012), and the span every source read as its changes reads, the last 30 days when left out. A source with changes (ORY-3013) answers one row for each change inside the span of an entity its conditions pick as it stands now, deleted ones too unless it names states: of the fields it names by id, the relations as r:<name>, and $state, or every one the caller may see; its columns may add change:at, change:field, change:kind (value, link, or state), change:from, change:to, and change:by. Answers {columns, rows: [{blueprint, key, values}], counts, truncated, ms, ranges?, spans?}, spans naming by blueprint each changes source\'s {from, to, since, everyFrom}: since is when the hub began keeping history, and before everyFrom only each day\'s last change is kept; with shaped=true, the rows the view keeps, up to limit, its groups and totals over every match and not only the 50,000 rows an answer reads, as {columns (with kind, format, link, and light: {of?} on a column that holds the light of a number\'s budget, of naming the column of that number, and budget: {max?, min?} on a number held to a budget, each bound an amount or {column} that holds each row\'s own, and colors: {value: color} on a column whose field colors its values), rows, kept, shown, groups?, totals?, ranges?, spans?}, each innermost group naming its rows by place', security: bearer, parameters: [{ name: 'shaped', in: 'query', schema: { type: 'boolean' }, description: 'Answers as the view shows it' }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 200, maximum: 2000 }, description: 'With shaped: the most rows the answer holds' }, forPerson('queries.read'), ...rangeParams, periodParam, { name: 'asOf', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Reads the catalog as it stood at this moment, from the history the hub keeps (ORY-3004); never in the future. The answer then carries asOf: {at, wholeFrom, partial, carried}; before wholeFrom an empty value may be one the hub never kept, its row says so in noHistory, and its column is marked estimated' }, { name: 'carry', in: 'query', schema: { type: 'boolean', default: true }, description: 'With asOf before wholeFrom: carries each entity\'s earliest known state back to the moment (ORY-3005), so an entity the hub first saw later still exists then, with its earliest values and links. A source\'s backfill is a known beginning: nothing is carried before an entity\'s earliest backfilled point, and a backfilled value wins. Each row names the columns resting on a carried value in estimated, and those columns are marked estimated. false reads only what the history kept' }] } },
      '/v1/query/export': { post: { summary: 'The same query as an Excel workbook: body {spec, title?}. One sheet of the rows its view keeps, in its order, and a sheet for each blueprint when it reads more than one', security: bearer, parameters: [forPerson('queries.read'), ...rangeParams, periodParam, { name: 'asOf', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Reads the catalog as it stood at this moment, from the history the hub keeps (ORY-3004); never in the future. The answer then carries asOf: {at, wholeFrom, partial, carried}; before wholeFrom an empty value may be one the hub never kept, its row says so in noHistory, and its column is marked estimated' }, { name: 'carry', in: 'query', schema: { type: 'boolean', default: true }, description: 'With asOf before wholeFrom: carries each entity\'s earliest known state back to the moment (ORY-3005), so an entity the hub first saw later still exists then, with its earliest values and links. A source\'s backfill is a known beginning: nothing is carried before an entity\'s earliest backfilled point, and a backfilled value wins. Each row names the columns resting on a carried value in estimated, and those columns are marked estimated. false reads only what the history kept' }] } },
      '/v1/queries': { get: { summary: 'Saved queries: the caller\'s own, and every one shared with them: with everyone, with an audience they are in, or with the people of a home they own, {queries}; each names its home as the caller sees it. ?home=<blueprint:key> lists only the queries that belong to that entity', security: bearer, parameters: [{ name: 'for', in: 'query', schema: { type: 'string' }, description: 'A person, by email: lists or runs as that person sees it, for a machine token that holds queries.read; an admin is read as anyone else' }] }, post: { summary: 'Saves a query as the caller\'s: body {title, description?, shared?, audience?, home?, homeShared?, spec}; an audience must be one the caller is in. home is the entity it belongs to (blueprint:key), one the caller sees; null takes it off, and left out it keeps the one it has. homeShared opens it to the people who own its home, set only by one of them or an admin', security: bearer } },
      '/v1/queries/audiences': { get: { summary: 'The audiences the caller is in, which a query may be shared with, {audiences}', security: bearer } },
      '/v1/queries/{id}': { get: { summary: 'One saved query', security: bearer }, put: { summary: 'Changes a saved query; only whoever saved it, or an admin', security: bearer }, delete: { summary: 'Removes a saved query; only whoever saved it, or an admin', security: bearer } },
      '/v1/queries/{id}/run': { get: { summary: 'Runs a saved query as the caller sees the catalog', security: bearer, parameters: [...rangeParams, periodParam, { name: 'for', in: 'query', schema: { type: 'string' }, description: 'A person, by email: lists or runs as that person sees it, for a machine token that holds queries.read; an admin is read as anyone else' }, { name: 'asOf', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Reads the catalog as it stood at this moment, from the history the hub keeps (ORY-3004); never in the future. The answer then carries asOf: {at, wholeFrom, partial, carried}; before wholeFrom an empty value may be one the hub never kept, its row says so in noHistory, and its column is marked estimated' }, { name: 'carry', in: 'query', schema: { type: 'boolean', default: true }, description: 'With asOf before wholeFrom: carries each entity\'s earliest known state back to the moment (ORY-3005), so an entity the hub first saw later still exists then, with its earliest values and links. A source\'s backfill is a known beginning: nothing is carried before an entity\'s earliest backfilled point, and a backfilled value wins. Each row names the columns resting on a carried value in estimated, and those columns are marked estimated. false reads only what the history kept' }] } },
      '/v1/queries/{id}/export': { get: { summary: 'A saved query as an Excel workbook', security: bearer, parameters: [forPerson('queries.read'), ...rangeParams, periodParam, { name: 'asOf', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Reads the catalog as it stood at this moment, from the history the hub keeps (ORY-3004); never in the future. The answer then carries asOf: {at, wholeFrom, partial, carried}; before wholeFrom an empty value may be one the hub never kept, its row says so in noHistory, and its column is marked estimated' }, { name: 'carry', in: 'query', schema: { type: 'boolean', default: true }, description: 'With asOf before wholeFrom: carries each entity\'s earliest known state back to the moment (ORY-3005), so an entity the hub first saw later still exists then, with its earliest values and links. A source\'s backfill is a known beginning: nothing is carried before an entity\'s earliest backfilled point, and a backfilled value wins. Each row names the columns resting on a carried value in estimated, and those columns are marked estimated. false reads only what the history kept' }] } },
      '/v1/action-batches': { get: { summary: 'The newest batches the caller may see: {batches}. action names one action', security: bearer, parameters: [{ name: 'action', in: 'query', schema: { type: 'string' } }] } },
      '/v1/action-batches/{id}': { get: { summary: 'One batch with agent, byHand, schedule, people, and machines, as one run says who asked, its url (the page a person opens) and every entity it ran on, and canDecide, whether the caller decides its runs that wait: items [{blueprint, key, title, run, state, summary, outputs, images, runs, attempt, retryAt}], the newest run on each, and left: {seconds, basis: history | pace} | null, how long it still has; images names the outputs that are pictures, read at /v1/action-runs/{run}/outputs/{name}', security: bearer } },
      '/v1/action-batches/{id}/approve': { post: { summary: 'Approve every run of a batch that waits for approval, as one decision: each is approved as it would be alone, and one the caller may not decide stays waiting. A run called as a person (onBehalf) runs as the approver, from this request\'s own sign-in, and keeps that right until it starts, however long it waits its turn. Body {note?, inputs?}: inputs gives each run what its action asks of whoever approves it, the same values for every run. Answers {approved, voted, refused: [{reason, runs}]}', security: bearer } },
      '/v1/action-batches/{id}/stop': { post: { summary: 'Stop a batch: every run of it not started yet is cancelled; what runs finishes. Whoever asked for it, or an admin', security: bearer } },
      '/v1/action-batches/{id}/again': { post: { summary: 'Run again, in the same batch, on some of its entities whose newest run has ended: body {entities: [{blueprint, key}]} or {states: [failed, ...]}. Whoever asked for it, or an admin. Answers {asked, refused}', security: bearer } },
      '/v1/change-sets': {
        get: { summary: 'The newest change sets the caller may see: {sets, people, machines}, people and machines being who asked for them, as on the list of runs, and each set {id, title, note, by, through, retries, createdAt, decision: pending | approved | rejected | withdrawn, ordered, open, decidedBy, decidedAt, decisionNote, size, actions: [{id, title, runs}], counts, done, endedAt, url}. by names who asked; ordered says its runs start one at a time, in its order, each once every run before it succeeded; a set a job is still filling (open) is never listed; waiting=true keeps the sets that wait for the caller\'s own decision', security: bearer, parameters: [{ name: 'by', in: 'query', schema: { type: 'string' } }, { name: 'waiting', in: 'query', schema: { type: 'boolean' } }, { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } }] },
        post: { summary: 'Asks for many runs as one change set, for one decision: body {title, note?, items: [{action, entity?: {blueprint, key}, inputs}], ordered?, for?, work?, why?}. work and why say what the set is for, as on a run alone. ordered: its runs start one at a time, in its order, each only once every run before it succeeded; once one ends any other way, none after it starts. Each item is judged as a run of it alone would be; when any is refused nothing is asked, and the answer is 400 {error, items: [{index, action, entity, error, input?}]}. Every run waits for the set\'s decision. Answers the set, 201', security: bearer },
      },
      '/v1/change-sets/{id}': { get: { summary: 'One change set with agent, byHand, through, askedByRun, people, and machines, as one run says who asked, and every run in its place: items [{index, run, action, actionTitle, entity, entityTitle, inputs (a plan said in one sentence, its things named as the caller may see them), inputTitles?, state, summary, approvalsNeeded, approvedBy, attempt, startedAt, finishedAt, stoppedBy?}], and canDecide; stoppedBy, on a run of an ordered set that never started, names the run before it that did not succeed, canWithdraw, canRetry for the caller; work and why, what its runs are for, and workFound as on one run', security: bearer } },
      '/v1/change-sets/{id}/approve': { post: { summary: 'Approves every run of a change set that waits, in its order, as one decision: each as it would be approved alone, and nothing unless the caller may decide every one. A run called as a person (onBehalf) runs as the approver, from this request\'s own sign-in, and keeps that right until it starts, however long it waits its turn. Body {note?}. Answers {approved, voted, set}', security: bearer } },
      '/v1/change-sets/{id}/reject': { post: { summary: 'Rejects a change set: every run of it that waits is declined. Body {reason?}. Answers the set', security: bearer } },
      '/v1/change-sets/{id}/withdraw': { post: { summary: 'Withdraws a change set that waits: every run of it is cancelled. Whoever asked for it, or an admin. Body {reason?}. Answers the set', security: bearer } },
      '/v1/change-sets/{id}/retry': { post: { summary: 'Asks again for every change of an ended set that failed, as a new change set for approval that names this one as retries. Whoever asked for it, or an admin. Answers the new set, 201', security: bearer } },
      '/v1/action-runs/{id}/outputs/{name}': { get: { summary: 'An image a run reported, as the image itself (image/png, image/jpeg, or image/webp). 404 when the output is not an image', security: bearer } },
      '/v1/action-runs': { get: { summary: 'Runs, newest first: {runs, more}, where more says older runs match too. group=batch lists only the runs asked alone, and the batches asked over the same span in batches, each one line with counts, cover, and endedAt. group=origin also leaves out what a schedule fired, and lists it in schedules: one line a schedule a day in the tz named (IANA, UTC by default), with its title, cadence in words, firings, counts, missed firings, and why the newest failure failed. group=origin with schedule, from, and to lists the firings of that schedule over that span instead: its runs asked alone and its batches. A run on an entity carries entityTitle, the title of what it ran on, null once that is gone, and inputTitles, the title of each entity it was given as an input, by its id, those the caller may see. An input the run was not asked for is null. A run with a planned input holds that plan as its sentence, and carries plan: {counts: [[group, n]], where?: {name, live?}}, how many things each group holds, riskiest first, and where it lands. group=origin with order=ended lists the runs that ended instead, the last to end first, with the rest of the hour the page stops in, so an hour in tz is always whole, and more says whether older ones match; each run comes without its log, a failed one with workedLater ({run, at}) once a run after it asked for the same work and succeeded, batches and sets hold those that ended, people names everyone who asked, and days counts each day the list reaches, whole, by hour: {day, hours: [{hour, succeeded, failed, changed}]}, newest first, 31 at most, narrowed by by alone. An answer that is ungrouped or grouped by origin carries people: who asked for each run, batch, change set, and schedule\'s day in it that has not ended, by lowercase address, with the title and picture of their entity, those the caller may see. The run of a tool is left out unless tools=true or action names it. limit is at most 500, 50 by default', security: bearer, parameters: [{ name: 'action', in: 'query', schema: { type: 'string' } }, { name: 'state', in: 'query', schema: { type: 'string' }, description: 'Comma separated: awaiting, queued, running, succeeded, failed, unknown, declined, returned, cancelled' }, { name: 'tools', in: 'query', schema: { type: 'boolean' }, description: 'Include the runs of tools' }, { name: 'scheduled', in: 'query', schema: { type: 'boolean' }, description: 'false leaves out the runs a schedule fired, so only what people asked by hand is listed' }, { name: 'by', in: 'query', schema: { type: 'string' }, description: 'Only the runs this person or token asked for' }, { name: 'entity', in: 'query', schema: { type: 'string' }, description: 'blueprint:key' }, { name: 'limit', in: 'query', schema: { type: 'integer' } }, { name: 'group', in: 'query', schema: { type: 'string', enum: ['batch', 'origin'] } }, { name: 'order', in: 'query', schema: { type: 'string', enum: ['ended'] }, description: 'With group=origin: only the runs that ended, by when each did' }, { name: 'changed', in: 'query', schema: { type: 'boolean' }, description: 'With order=ended: true keeps the runs whose plan names a thing or that stated a change' }, { name: 'tz', in: 'query', schema: { type: 'string' }, description: 'With group=origin: the time zone the days of schedules, and the hours of order=ended, are read in' }, { name: 'schedule', in: 'query', schema: { type: 'string' }, description: 'With a group: only what this schedule fired' }, { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } }, { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } }] } },
      '/v1/action-runs/{id}': { get: { summary: 'One run with its state, by, who asked, agent (the agent that asked for by, or, beside a machine, the one whose work it carries), agentNamed (true when that name is only the one it gave itself), byHand (whether by asked in the web app with no agent; null for a run older than the hub\'s record of it), schedule (the schedule that fired it, or null), event (the type of the event that started it, or null), through (the product that asked in by\'s name or sent the event, or null), people and machines (who by, requestedFor, and through name, as the caller may see them: {<address>: {title, icon}} and {<token name>: {icon}}), url (the page a person opens to read or decide it: hand out that, never one put together from the id), explains (true when the reader may ask Sprout to explain it: POST /v1/action-runs/{id}/explain), its log (each line {at, message, step?}), the steps its backend named ({name, at, icon?}), the outputs it ended with, its link, askedByRun (the run whose job asked for it, or null), work and why (what it is for, as whoever asked said it: a run a job asks for carries its own run\'s unless the ask says others), workFound ({items: [{blueprint, key, title, url, state, partOf, decidedIn}], unknown}, that work as the catalog holds it now and the caller may see it, and the names it found nothing for; absent while no work blueprint is named), heardAt (when the hub last heard from it while it ran), canDecide and askerDecides (on a run awaiting approval, whether the caller, and whether the person who asked, may decide it), canStop (on a job\'s run under way, whether the caller may stop it), suspends (on a job\'s run, whether its starter can suspend its job) and suspend (whether whoever asked wants it suspended), wroteBack: [{field, was, now}], what it wrote back on its entity once it succeeded, only fields the caller may see, plannedNames ({<id>: {title, entity, icon?, about?}}: what the catalog calls the things its plan could give only an id for, those the caller may see), statementDigest, the digest of the change statement a run of an action with a change input carries, routed, its route as its change.routed event says it ({judge?, route: {to, grants?, quorum?, by?, start?}, reasons?: [{effect?, part?, fence?, rule?, proof?}], drafts?: [{pack, route, reasons?}]}: the judge is absent when it gave no answer, a draft is what a pack not counting yet would have answered and never changes who is asked), and routeAsks, what the route asks beside the action\'s own approval ({grants, need}), or null. approvedBy lists each yes with the digest it was given for and what it counts for (action, route). A run is read at any time, by whoever may see it: nothing has to stay connected for it to go on. A job\'s own container reads its run here with the credential made for that run (orr_run_), which opens no other read. ?for=<address>, from a machine access token that holds actions.list, reads it as that person instead, judged by the rules alone: a product that waits on the run reads how it ended. actionTitle is what people call its action', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'for', in: 'query', required: false, schema: { type: 'string' } }] } },
      '/v1/action-runs/{id}/explain': { post: { summary: 'Explain with Sprout, on a run that waits for approval and carries a plan: the story of the change, and what a yes and a no each lead to, written by Sprout in the estate\'s Vantage. Body {press?}. With press: true words are written when none still hold; without it only words that still hold are answered, and nothing is written. Answers {said: {lead, pick}, at, more}, or {ask}: the write under way, read with GET /v1/action-runs/{id}/explain/{ask}, or {more} alone when none hold. Asked as the person signed in, with their own sign-in, and told only what they may see of the run. 401 with signIn when a fresh sign-in is needed. 403 when this hub names no Vantage, the caller has no sign-in of their own to ask with, or Vantage does not open Sprout to them. 502 when Vantage does not answer: the run is read and decided as before', security: bearer } },
      '/v1/action-runs/{id}/explain/{ask}': { get: { summary: 'How one write of an explanation stands: {said, at, more}, {ask} while Sprout writes, or {failed: true}', security: bearer } },
      '/v1/action-runs/{id}/approve': { post: { summary: 'Approve a run that waits for it, with an optional {note}: a holder of actions.approve, or someone a rule lets run the action there without approval. The person who asked approves their own run as either of those may, unless its action says selfApproval: false; heldFor: others never keeps them out, and askerDecides on a run awaiting approval says whether they may. A run that names approvers is approved only by someone they let in, never its asker. The person a product asked a run for never decides it, unless the run says requesterDecides: then they decide it as anyone the approvers let in, never through an agent, and the decision records requesterDecided. A run held for its asker\'s own approval (heldFor: self) is approved by its asker alone. A run that asks for tool tiers is approved only by someone who holds each of them on its entity. A run called as a person (onBehalf) is approved only by someone who may run it there themselves, and the approval that starts it must be their own signed-in request: it runs as them. A run whose route asks people (routeAsks) also waits for that many yeses from people its grants let in, its asker among them unless its action says selfApproval: false: each yes counts for the action\'s own approval, the route, or both, and the run starts when neither waits for more. A run that states a change is approved for its statement: send {digest}, the statementDigest you were shown, and an approval for another statement is refused 409. Each yes keeps the digest it was given for. A run whose action asks inputs of whoever approves it (from: approver) takes them with the yes, as {inputs: {<name>: value}}, each checked as an asked input is and refused 400 naming it; a required one must come with the yes that lets the run start, or that yes is refused 400 naming the input and the run keeps waiting. The values join the run\'s inputs, and a run whose statement the hub writes is stated again over them as that yes is taken, which binds to the new digest. A run whose route names a start is queued until then. A run whose answer is revealed is approved only from the approver\'s own page, whose request is answered with the answer as told, as a stream when it accepts text/event-stream and the answer is slow; from anywhere else the approval is refused 409 with the page\'s address, and the run keeps waiting', security: bearer } },
      '/v1/action-runs/{id}/decline': { post: { summary: 'Decline a run that waits for approval: body {reason?}, kept on the run as its note. Whoever may approve it', security: bearer } },
      '/v1/action-runs/{id}/return': { post: { summary: 'Send back a run that waits for approval: body {note}, what to change. Whoever may approve it. It ends returned, and the person who asked may ask again with revises', security: bearer } },
      '/v1/tools': { get: { summary: 'The tools the caller may call on an entity, or the tools of no entity: {tools: [{id, title, description?, tier, inputs}]}. A tool is listed when the caller holds its tier there and its runner serves it. With for and action (a machine access token with tools.lend), the tools a call lent to that person\'s request reaches; with agent and action, the tools a call lent to the caller\'s own agent reaches', security: bearer, parameters: [{ name: 'entity', in: 'query', schema: { type: 'string' }, description: 'blueprint:key' }, { name: 'for', in: 'query', schema: { type: 'string' }, description: 'The person whose request it is' }, { name: 'agent', in: 'query', schema: { type: 'string' }, description: 'The caller\'s own agent, in place of for' }, { name: 'action', in: 'query', schema: { type: 'string' }, description: 'The action that person asked in' }, { name: 'run', in: 'query', schema: { type: 'string' }, description: 'A run of that action whose granted tiers are lent too' }] } },
      '/v1/tools/{id}/call': { post: { summary: 'Call a tool and wait for what it printed: body {entity?: {blueprint, key}, inputs?, as?: {person | agent, action, entity, run?}}. Answers 201 {run, state, summary, text, truncated, outputs}; text is at most 64 KB. The caller needs the tool\'s tier on the entity. as calls in a person\'s name (a machine access token with tools.lend), with the tiers of the action they asked in and of the live run named, on the entity their request is on; with the act tier, id may also be a plain action, asked for as that person. as with agent in place of person calls for the caller\'s own agent that works for nobody: the call is the caller\'s, named for the agent, with the tiers of the action while the caller may ask for it on that entity, and no run\'s. A tool no runner took while the call waited is cancelled', security: bearer, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { entity: entityRef, inputs: { type: 'object', additionalProperties: true }, as: { type: 'object', properties: { person: { type: 'string' }, agent: { type: 'string' }, action: { type: 'string' }, entity: entityRef, run: { type: 'string' } }, required: ['action', 'entity'] } } } } } } } },
      '/v1/action-runs/{id}/withdraw': { post: { summary: 'Withdraw a run not started yet, or stop a job\'s run under way (canStop on the run): body {reason?}. The person who asked, the product whose access token asked in their name, or an admin. It ends cancelled, and the starter of a job\'s run stops its job', security: bearer } },
      '/v1/action-runs/{id}/end': { post: { summary: 'End a job\'s run under way, as the product that asked for it (needs actions.ask, and the caller is the run\'s by): body {state: succeeded|failed, summary?}. The run ends as it says and is never tried again; its starter stops its job as it next asks how its runs stand. 409 for a run that is not a job\'s or not under way', security: bearer } },
      '/v1/action-runs/{id}/suspend': { post: { summary: 'Ask that a job\'s run under way have its job suspended, as the product that asked for it (needs actions.ask, and the caller is the run\'s by). Refused 409 unless the run\'s starter said its platform can (suspends on the run). The run stays running, kept by its starter, up to its ceiling; its starter suspends the job as it next asks how its runs stand, and the output sandbox says suspending, then suspended. Answers the run, with suspend true', security: bearer } },
      '/v1/action-runs/{id}/resume': { post: { summary: 'Ask that a job\'s run whose job was asked to be suspended have the same job brought back, as the product that asked for it (needs actions.ask). Its starter brings it back as it next asks how its runs stand; the output sandbox says resuming, then ready, with address. Answers the run, with suspend false', security: bearer } },
      '/v1/action-runs/{id}/report': { post: { summary: 'What a backend says about a run: body {state?: running|succeeded|failed, label?, link?, summary?, log?: [lines], lines?: [{text, stream?: stdout|stderr}], step?, outputs?: {name: text|number|boolean|null}, suspends?, ask?: {action?, entity?: {blueprint, key}, inputs?, set?}} (needs actions.report, or, from a job\'s own container, the credential made for its run, orr_run_, which reports on that run alone and never carries a state). Every report says the run is alive, an empty body too: a run under way that is not heard from for the hub\'s time (ACTION_TIMEOUT_MINUTES) ends unknown. running starts a queued run; on a serial action it answers 409 while another run of its line is running. step starts a named step, as does a line "::step:: <name>" ("::step icon=<icon>:: <name>" names the icon it is drawn with) or a JSON line with a step (and an icon); outputs sets named values (null takes one away), as does a line "::output:: <name>=<value>"; a run holds at most 50, and whoever may see the run sees them, so never a secret. A line "::refresh:: <field>=<json>" hands back a value of the run\'s entity, held until the run ends and written on it as its owning source once it succeeds, only for a field the action refreshes; anything else is dropped with a log line. A report carries log or lines, never both: lines says each line\'s stream, log\'s lines are stdout. A tool\'s answer, and a report narrative\'s prose, is what its run wrote to stdout; a stderr line stays in the run\'s log, marked, and is never part of it. ask, from a job\'s own container alone and in a report that carries nothing else, asks for a run of an action that names this run\'s action in its askedBy, on this run\'s entity, in the name of the person who asked for this run and judged by their own access: it answers 201 with {asked, standing: [ids of that action\'s runs on that entity that have not ended]}. entity asks on another entity; with no action, the one action on that entity that names this run\'s action in askedBy, refused when none or several do. set asks it into a change set this run\'s job opened, or that the run which asked for this one opened, in its next place, while the set is open', security: bearer } },
      '/v1/action-runs/{id}/sets': { post: { summary: 'Opens a change set for this run\'s job to fill (the credential made for its run alone): body {title, note?, ordered?}. It is asked as the person who asked for the run, and nobody decides it, or is told of it, until the job seals it. The job asks runs into it with a report\'s ask and set; so may the jobs of runs it asked for. A set still open when the run ends is withdrawn. Answers the set, 201', security: bearer } },
      '/v1/action-runs/{id}/sets/{set}/seal': { post: { summary: 'Seals a change set this run\'s job opened (its own credential): it is asked for as one, as a set asked whole is. Refused with 409 when it holds nothing; withdrawn, with 409, when nobody may decide every run of it. Answers the set', security: bearer } },
      '/v1/action-runs/{id}/sets/{set}/withdraw': { post: { summary: 'Withdraws a change set this run\'s job opened, open or waiting for its decision (its own credential): every run of it is cancelled. Body {reason?}. Answers the set', security: bearer } },
      '/v1/action-runs/{id}/asked/{child}': { get: { summary: 'A run this run\'s job asked for, as it stands, with its outputs (the credential made for its run alone); 404 for any run it did not ask for', security: bearer } },
      '/v1/sign-in': { get: { summary: 'How an app signs a person in to call this surface as them: {issuer, scope}. No token needed; 404 when the hub takes none', security: [] } },
      '/v1/ingest/runner/jobs': { get: { summary: 'Claim the queued action runs that name this runner, rendered as jobs (runner token): {jobs: [{run, action, command, env, timeoutMs, streams: true}]}, streams saying the hub reads lines with their stream on the job\'s reports. wait holds the call open, up to 30 seconds, until a job is queued; max is how many to claim, 1 to 50', security: bearer, parameters: [{ name: 'wait', in: 'query', schema: { type: 'integer' } }, { name: 'max', in: 'query', schema: { type: 'integer' } }] } },
      '/v1/ingest/runner/jobs/{id}/report': { post: { summary: 'Report on a job this runner claimed, same body as /v1/action-runs/{id}/report. A starter reports here on the job runs it claimed, and may say state: unknown when a run\'s job is gone and nobody saw how it ended, and suspends: true when its platform can suspend the run\'s job and bring it back. Only a starter says suspends', security: bearer } },
      '/v1/ingest/starter/jobs': { get: { summary: 'Claim the queued job runs that name this starter (runner token): {starter, jobs: [{run, action, try, template, image, command, args, env, token, ceilingMs}]}. Each run is marked running under the starter, which starts one container for it from its own template. template is the name the hub worked out for the run: the action\'s fixed one, or the one the run\'s entity names, read as the job is claimed. token is the credential made for that run alone, given here once: the job reports with it at /v1/action-runs/{run}/report and reads its run at /v1/action-runs/{run}. wait holds the call open, up to 30 seconds; max is how many to claim, 1 to 50', security: bearer, parameters: [{ name: 'wait', in: 'query', schema: { type: 'integer' } }, { name: 'max', in: 'query', schema: { type: 'integer' } }] } },
      '/v1/ingest/starter/runs': { post: { summary: 'How the runs this starter claimed stand (runner token): body {seen?: [run ids]}, the runs whose jobs it still finds on its platform, 1,000 at most. Answers {starter, runs: [{run, try, state, startedAt, ceilingMs, summary, suspend, outputs, template}]}: every run it holds that is still running, and each seen run it once claimed. A starter keeps no state: it says a running run is alive while its job is, reports how the job ended, and stops the job of a run that is cancelled or ended by whoever asked. suspend says whoever asked wants the run\'s job suspended; outputs are what the run holds, so the starter reports only what changed; template is the template its job was started from, so a starter that cannot read one template\'s jobs leaves that template\'s runs alone', security: bearer } },
      '/mcp': { post: { summary: 'MCP server (streamable HTTP), same tools as the read API', security: bearer } },
      '/v1/ingest/runs': { post: { summary: 'Open a run (source token); the answer says sightings: true when this hub takes an entity named by its digest alone', security: bearer, requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { mode: { type: 'string', enum: ['snapshot', 'incremental'] }, scope: { type: 'string' }, write: { type: 'string', enum: ['upsert', 'enrich'] } }, required: ['mode', 'scope'] } } } } } },
      '/v1/ingest/runs/{id}': { get: { summary: 'One run: {id, source, mode, scope, state, startedAt, finishedAt, counts, errors, massDrop} (source token)', security: bearer, parameters: idParam } },
      '/v1/ingest/runs/{id}/entities': { put: { summary: 'Write a batch into a run; updates apply at once, and a sighting the hub cannot take comes back in wanted, to be sent in full', security: bearer, requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { entities: { type: 'array', items: writeInput }, observedAt: { type: 'string', format: 'date-time' } }, required: ['entities'] } } } } } },
      '/v1/ingest/runs/{id}/commit': { post: { summary: 'Commit: a snapshot marks unseen entities in its scope missing', security: bearer } },
      '/v1/ingest/runs/{id}/fail': { post: { summary: 'Mark a run failed; it deletes nothing', security: bearer } },
      '/v1/ingest/entities/{blueprint}/{key}': {
        put: { summary: 'Create or replace one entity', security: bearer },
        patch: { summary: 'Merge fields into one entity', security: bearer },
        delete: { summary: 'Explicit delete (needs a delete grant); blocks re-creation for 1h', security: bearer },
      },
      '/v1/ingest/history': { post: { summary: 'Dated observations of entities this source writes, from before the hub kept their history (ORY-3004; source token): body {observations: [{blueprint, key, at, title?, fields?, relations?, state?}]}, 5,000 at most. Each is kept in the history as what the source said at that moment, marked backfilled, and never changes the entity as it is now or a point the hub kept itself; sending one again replaces it. at is an ISO time, not in the future and not before the history is kept to; state is active (the default), missing, or deleted. relations is {<relation>: <target key or blueprint:key, or a list of them, or null>}, held to the same checks as a write of the source: each is the whole relation at that moment (a target it does not name was not linked then; null or [] is none), taken only before the hub began keeping links. Answers {kept, points, errors: [{index, ...}]}, points counting each value and each link, 207 when some were refused', security: bearer, requestBody: modelBody } },
      '/v1/ingest/pictures': { get: { summary: "The people's photos this source put: {pictures: [{address, sha256}]} (source token)", security: bearer } },
      '/v1/ingest/pictures/{address}': {
        put: { summary: "Put one person's photo, in two sizes: body {small, large}, each a base64 JPEG. Answers {address, sha256} (source token)", security: bearer, parameters: addressParam, requestBody: modelBody },
        delete: { summary: "Remove one person's photo this source put (source token)", security: bearer, parameters: addressParam },
      },
      '/v1/ingest/heartbeat': { post: { summary: 'Mark the source alive without a run', security: bearer } },
      '/v1/ingest/alerts/alertmanager': {
        post: {
          summary: "Alertmanager's webhook: firing and resolved alerts, kept on what they fire on (an event source's token)",
          security: bearer,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    alerts: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          status: { type: 'string', enum: ['firing', 'resolved'] },
                          labels: { type: 'object', additionalProperties: { type: 'string' } },
                          annotations: { type: 'object', additionalProperties: { type: 'string' } },
                          startsAt: { type: 'string' },
                          endsAt: { type: 'string' },
                          fingerprint: { type: 'string' },
                        },
                        required: ['status', 'fingerprint'],
                      },
                    },
                  },
                  required: ['alerts'],
                },
              },
            },
          },
        },
      },
      '/v1/ingest/events': {
        post: {
          summary:
            'The events that start actions, as a broker carries them (needs events.send: a source token whose source has the events grant, or a caller whose role holds it). The body is one CloudEvents 1.0 envelope in structured mode (application/cloudevents+json) or a list of 1 to 100 (application/cloudevents-batch+json); application/json takes either. Each envelope needs specversion 1.0, id, source, and type; a list with one that is not is refused whole, naming its index, and so is a list with a type that starts orrery.light., which the hub alone makes of its own budget lights. Each event starts one run of every action one of whose on entries it meets (its type, and every field the entry\'s where names equal to the event\'s data as text), asked for the entry\'s as person through the same path and approvals as a run they ask for themselves, the row naming the sender as via. The run\'s inputs are filled for the inputs the action declares alone: item from data.item, else the event\'s subject; event from the event\'s id; any other from the data field of its name, as text. A run is kept by its action and the event\'s id: the same event delivered again answers that run with repeat: true and starts nothing. Answers 202 {events, runs: [{event, action, run, repeat?}], refused: [{event, action, error}]}: refused names an action the event meets that would not start a run, such as a person no longer signed in or an input its kind refuses; nothing is kept for it, so the event delivered again tries again',
          security: bearer,
          requestBody: {
            required: true,
            content: {
              'application/cloudevents+json': { schema: { $ref: '#/components/schemas/CloudEvent' } },
              'application/cloudevents-batch+json': { schema: { type: 'array', minItems: 1, maxItems: 100, items: { $ref: '#/components/schemas/CloudEvent' } } },
              'application/json': { schema: { oneOf: [{ $ref: '#/components/schemas/CloudEvent' }, { type: 'array', minItems: 1, maxItems: 100, items: { $ref: '#/components/schemas/CloudEvent' } }] } },
            },
          },
          responses: {
            '202': {
              description: 'What the events started',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      events: { type: 'integer' },
                      runs: { type: 'array', items: { type: 'object', properties: { event: { type: 'string' }, action: { type: 'string' }, run: { type: 'string' }, repeat: { type: 'boolean' } }, required: ['event', 'action', 'run'] } },
                      refused: { type: 'array', items: { type: 'object', properties: { event: { type: 'string' }, action: { type: 'string' }, error: { type: 'string' } }, required: ['event', 'action', 'error'] } },
                    },
                    required: ['events', 'runs', 'refused'],
                  },
                },
              },
            },
          },
        },
      },
      '/v1/ingest/change-events': {
        post: {
          summary:
            "The watch's verdicts on changes this hub stated (a source token whose source has the watches grant): change.observed events in the platform kit's shape, read strictly, each naming a change.stated event this hub sent (of.sender orrery, of.key <run id>.stated) with that change's digest. The sender is the source's own id, whatever the event says. Kept once for each sender and key, with the run, and laid on the safe paths the change went through (orrery_safe_path). Answers {kept, duplicate}, or 400 {error, index} naming the first event it refuses, keeping none of the batch",
          security: bearer,
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, properties: { events: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: true } } }, required: ['events'] } } } },
        },
      },
      '/v1/ingest/writes': {
        post: {
          summary:
            "The writes an activity log recorded, from a source token whose source an admin gave that log (ORC-6006). read.through is the newest moment the reader has read the log up to, kept as the source's last run, so a reader that stops reading goes grey. Each write is resolved to the catalog entity its resource id names, by the source's things, and matched to the gated run that made it: the run's applier made it, the entity is in the run's statement, and it falls between the run's start and end with the source's slack. Each is kept once for each source and ref as a change.written event, on the entity, sent on to Annals and the dispatch desk; one that matched no run is an unstated change. Nothing is refused for who made it. Answers {kept, duplicate, matched, unstated, unresolved, refused: [{index, reason}]}, keeping every write it does not refuse",
          security: bearer,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['read', 'writes'],
                  properties: {
                    read: { type: 'object', additionalProperties: false, required: ['through'], properties: { through: { type: 'string', format: 'date-time' } } },
                    writes: {
                      type: 'array',
                      maxItems: 500,
                      items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['ref', 'at', 'operation', 'resource', 'actor'],
                        properties: {
                          ref: { type: 'string', description: "The log's own reference for the row" },
                          at: { type: 'string', format: 'date-time' },
                          operation: { type: 'string', description: 'The write as the log names it, never a value' },
                          resource: { type: 'string', description: "The provider's own id of what was written" },
                          type: { type: 'string', description: "The provider's kind of resource" },
                          actor: { type: 'object', additionalProperties: false, required: ['kind', 'id'], properties: { kind: { type: 'string', enum: ['person', 'agent', 'system'] }, id: { type: 'string' }, on_behalf_of: { type: 'string' } } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/v1/ingest/sources/{id}/refresh': { post: { summary: 'Pull a git source now (webhook target)', security: bearer } },
    }),
  }
}

type Operation = { operationId?: string; responses?: Record<string, unknown> } & Record<string, unknown>

/**
 * The routes the hub serves that the definition leaves out, each with why.
 * Every one is outside version 1: every route under /v1 is listed, and
 * openapi.test.ts holds what the hub serves to that.
 */
export const UNLISTED: Readonly<Record<string, string>> = {
  '/': 'The machine surface sends a caller on to this definition, and the session surface serves the web app: no operation of its own',
  '/*': "The web app's page, for any other path on the session surface: served only where the hub has the built web app",
  '/healthz': "The platform's liveness probe, not a call a client makes",
  '/readyz': "The platform's readiness probe, not a call a client makes",
  '/mcp': 'The MCP server, an API of its own',
  '/.well-known/oauth-protected-resource': 'How an MCP client finds where to sign a person in (RFC 9728): part of the MCP server',
  '/.well-known/oauth-protected-resource/mcp': 'How an MCP client finds where to sign a person in (RFC 9728): part of the MCP server',
  '/.well-known/oauth-authorization-server': "The hub as the MCP server's authorization server (RFC 8414): part of the MCP server",
  '/.well-known/oauth-authorization-server/*': "The hub as the MCP server's authorization server (RFC 8414): part of the MCP server",
  '/oauth/register': 'An MCP client registers itself to sign a person in (RFC 7591): part of the MCP server',
  '/oauth/token': 'An MCP client trades a code or a refresh token for an access token (OAuth 2.1): part of the MCP server',
  '/oauth/authorize': "The page a person approves an MCP client on, in the browser: part of the MCP server",
}

/**
 * Publishes every route under version 1 and none of the ones `UNLISTED`
 * names. Names every operation and gives it the one error shape: an operationId
 * from its method and path (GET /v1/entities/{blueprint}/{key} is
 * getEntitiesByBlueprintKey), the name a generated client or tool calls it
 * by, and a default response of the shared Error.
 */
export function finish(written: Record<string, Record<string, Operation>>): Record<string, Record<string, Operation>> {
  const paths: Record<string, Record<string, Operation>> = {}
  for (const [path, item] of Object.entries(written)) {
    if (!(path in UNLISTED)) paths[path] = item
  }
  for (const [path, item] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(item)) {
      op.operationId ??= operationId(method, path)
      op.responses = { ...(op.responses ?? {}), default: { $ref: '#/components/responses/Error' } }
    }
  }
  return paths
}

function operationId(method: string, path: string): string {
  const words: string[] = []
  const params: string[] = []
  for (const part of path.split('/').filter((p) => p && p !== 'v1')) {
    const param = /^\{(.+)\}$/.exec(part)
    if (param) params.push(param[1]!)
    else words.push(...part.split(/[-_.]/))
  }
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)
  return method + words.map(cap).join('') + (params.length ? 'By' + params.map(cap).join('') : '')
}

/** What every save of the model is checked and recorded by, the same as the model page's own. */
const MODEL_SAVE = 'Runs the checks the model page runs and answers the saved definition; a definition the hub refuses (a calculation that does not compile, a type the stored values do not fit, a part git defines) changes nothing and answers why. Recorded in the activity log under the caller (needs model.edit; access rules, adminEdit, and summary are an admin\'s)'

const AGENT_GUIDE = `One graph of the estate: services, infrastructure, people, teams, and their health, as entities of blueprints joined by relations.

How to use it:
1. Send your token on every request as \`Authorization: Bearer <token>\` to the server listed in this document.
2. GET /v1/whoami to confirm the token and see what it may do.
3. GET /v1/guide for the conventions the model follows, then GET /v1/blueprints to learn the model. Every blueprint and field carries a description; read them before searching.
4. GET /v1/summary for an overview of the estate and what is not healthy.
5. GET /v1/entities?blueprint=<id> to search, /v1/entities/{blueprint}/{key} for one entity, and /v1/entities/{blueprint}/{key}/related to follow relations. One entity carries the first ${ENTITY_LINKS} of each kind of thing that points at it and, in incomingCount, how many there are; read the rest with /v1/entities?blueprint=<that kind>&filter={"relation":"<relation>","target":"<blueprint>:<key>"}, a page at a time.

An MCP server at /mcp (streamable HTTP, same token) offers the same reads as tools, each answer small and saying how to read more: modelling_guide, describe_model, estate_summary, search_entities, run_query, get_entity, traverse, get_status, list_findings, get_changes. It changes the model too, as the person the token is: get_model_definition, edit_model, delete_from_model, rename_blueprint, fold_blueprint. merge_entities makes two entities of one blueprint one.

The model is changed where it lives, on the hub: GET /v1/model/export reads it whole, and PUT or PATCH /v1/blueprints/{id}, /v1/rules/{id}, /v1/scorecards/{id}, and /v1/alert-rules/{id} change it, with the checks the model page runs (needs model.edit).

Asking again costs little. GET /v1/entities, /v1/summary, /v1/mine, /v1/wall, and /v1/findings answer with an ETag. Send it back as If-None-Match, and while nothing the answer reads has moved, the hub answers 304 with no body; a list is told so before any row is read. A list pages with after: pass the next a page answered with, and the page after it reads none of the rows before.

The /ingest routes are for pushers and runners with a source token, not for reading.`

/** Where the definition kept with the code lives: openapi.json at the repository root. */
export const DEFINITION_PATH = resolve(import.meta.dirname, '../../openapi.json')

/** The definition kept with the code, for any host and no release: what `npm run openapi` writes. */
export function definition(): string {
  return `${JSON.stringify(openapi('/', '0.0.0'), null, 2)}\n`
}
