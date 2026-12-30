# Conflux

Conflux is a small data-integration platform with a tracker on top. You connect sources (Kafka, PostgreSQL, MySQL, REST APIs, BigQuery, files), define in the browser how their rows are filtered, joined and reshaped, and write the result into a destination model you also define in the browser. When a model's fields are tagged with tracking roles, its records appear on a 3D globe with a per-item journey view and the lineage of every record back to its sources. What is tracked, the stages it passes through, how it travels, the kinds of place it moves between and what each of those looks like are configuration, not code: see [Make it yours](#make-it-yours). The Connections page draws the whole flow as a map (systems, the mechanism of each integration, the global model), a versioned HTTP interface exposes the same traceability to other systems, and checks you configure decide what counts as right and raise alerts when data or an integration stops matching.

The interface is light-themed only; there is no dark mode.

It ships with a demo set up for logistics: five simulated feeds (ERP purchase orders, carrier bookings, an AIS-style position stream, customs events, lorry telemetry) joined into a `Shipment` model, and a sixth (a site directory of factories, ports, warehouses and stores) feeding a `Place` model, so the tracker has moving data and places without any external system.

## Run it

Requires Node.js 22.5 or newer (the server uses the built-in `node:sqlite`).

```bash
npm install
npm run dev
```

Open http://localhost:5173. The API server listens on http://127.0.0.1:8787 and the web dev server proxies `/api` to it.

Other commands:

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Type-checks `shared`, `server` and `web` |
| `npm test` | Runs the expression-language and engine tests (vitest) |
| `npm run build -w web` | Production build of the web app into `web/dist` |

Environment variables for the server:

| Variable | Meaning |
| --- | --- |
| `CONFLUX_PORT` | Port of the API server (default 8787) |
| `CONFLUX_DB` | Path of the SQLite file (default `server/data/conflux.db`) |
| `CONFLUX_ALLOWED_ORIGINS` | Extra web origins allowed to call the API from a browser, comma-separated. Needed when the web app is served from anywhere other than port 5173, e.g. `http://127.0.0.1:5194` |
| `CONFLUX_TRACE_API_KEY` | When set, the traceability API requires this key as a bearer token (see below) |
| `CONFLUX_ALLOW_PRIVATE_URLS` | `true` lets file downloads and alert webhooks reach loopback and private-network addresses |
| `LOG_LEVEL` | Fastify log level (default `warn`) |

And for the web dev server:

| Variable | Meaning |
| --- | --- |
| `CONFLUX_API_TARGET` | Where Vite proxies `/api` (default `http://127.0.0.1:8787`) |
| `CONFLUX_TRACE_API_KEY` | The same key the server was given; the proxy adds it to the web app's own trace requests |

A second, independent instance next to the default one, with its own database:

```bash
CONFLUX_PORT=8794 CONFLUX_DB=/tmp/conflux-second.db CONFLUX_ALLOWED_ORIGINS=http://127.0.0.1:5194 npm run start -w server
cd web && CONFLUX_API_TARGET=http://127.0.0.1:8794 npx vite --port 5194 --strictPort
```

To start again from the demo content, delete `server/data/` or call `POST /api/demo/reset`. Both also discard the domain configuration and every uploaded 3D model.

## Layout

```
shared/   DTO types (src/types.ts is the API contract, src/domain.ts the domain configuration), expression language,
          country and port data
server/   Fastify API, SQLite store, connectors, pipeline engine, tracking layer (items, places, domain configuration,
          uploaded models), traceability API (src/trace), checks and alerting (src/quality), demo seed
web/      React app: overview, connections, models, pipeline builder, tracking globe, traceability, alerts
```

## Concepts

### Connections

A connection is a saved configuration for one external system. Each connector kind describes its own form (host, credentials and so on), so the UI is generated from the connector's spec.

The Connections page is a data-flow map read left to right. The left column lists the connected systems with their mode, last connectivity result and rows read. The middle column has one lane per integration (pipeline): its health, schedule, last run, and for the lane in focus the graph of its steps with the row counts of the last run. The right column is the global model being assembled: each destination model with every field, the expression that fills it and the source systems it depends on. Links between the columns are coloured by health (red failing, amber degraded) and animate in the direction of flow. Hovering a system, a step or a model field highlights everything it is connected to and dims the rest. Clicking a system opens its settings, where you can test it, pull a 20-row sample or delete it; "New connection" starts the two-step wizard; the "List" toggle shows the same systems as a plain table. The map is drawn from the traceability API described below.

| Kind | Reads | Mode |
| --- | --- | --- |
| `kafka` | A topic (JSON or text messages) | stream, resumes from saved offsets |
| `postgres`, `mysql` | The result of one read-only `SELECT`, optionally incremental on a column | batch |
| `bigquery` | The result of one Standard SQL query, optionally incremental | batch |
| `rest` | A JSON endpoint, with bearer, basic or API-key auth and page, offset or cursor pagination | batch |
| `file` | CSV, JSON or NDJSON, pasted, from a URL, or from a local path under the connection's base path | batch |
| `simulator` | The built-in demo feeds | stream |

Secret fields are never returned by the API. They come back as a mask, and sending the mask back on update keeps the stored value.

### Models and tracking roles

A model is the destination schema: named, typed fields and a primary key used for upserts. Every write is recorded as a change event with its lineage (pipeline, run, contributing sources, steps).

Each field can carry a semantic role such as `trackingId`, `originLat`, `destLng`, `currentLat`, `stage`, `mode`, `eta` or `carrier`. A model becomes trackable (an item model) once `trackingId`, `originLat`, `originLng`, `destLat` and `destLng` are mapped. `stage` and `mode` values are read against the configured stages and modes: a value may be a stage's id, its label or one of its aliases, in any capitalisation, and anything else counts as the default stage or mode. With the default configuration the stage ids are `origin`, `origin_port`, `in_transit`, `dest_port`, `customs`, `last_mile`, `delivered` and the mode ids `sea`, `air`, `road`, `rail`. A pipeline can normalise source-specific values into these, or you can add the source's own values as aliases and leave the pipeline alone.

A model whose fields map `placeId`, `placeLat` and `placeLng` is a place model instead: each of its records is a place on the tracker. A model is an item model, a place model or neither, never both. [Make it yours](#make-it-yours) lists every role.

### Pipelines and the expression language

A pipeline is a graph you draw in the builder: source nodes, transform nodes (`filter`, `map`, `join`, `aggregate`, `union`, `dedupe`, `sort`) and destination nodes that map columns onto a model's fields. You can preview the rows at every node without writing anything, validate, run manually, or schedule a run every N seconds.

Transforms are written in a small expression language, for example:

```
if(leg == 'DELIVERY', plate, coalesce(vessel.name, flightNo))
round(sog_knots * 1.852, 1)
upper(supplier_country) != upper(delivery_country)
status in ['HELD', 'INSPECTION']
```

It has arithmetic, comparison and boolean operators, `in`, dotted paths into nested JSON, and about 70 functions for text, numbers, logic, dates, JSON and geography (`countryName`, `portLat`, `portLng`, `distanceKm` and others backed by a built-in table of countries and ports). The editor in the builder autocompletes columns and functions and lists every function with an example.

### Tracking

The Tracking page shows every record of every trackable model on a globe: origin, destination, route, current position and stage, together with every place from every place model. Selecting an item opens its journey scene, the timeline of changes and the lineage showing which connections and pipeline steps produced the record. Selecting a place shows what is heading there, what has left, what is there now and what ended its journey there. Updates arrive over server-sent events as pipelines run.

Progress along the journey is estimated by the server from the configured stages. A terminal stage is 100 %. A stage whose behaviour is "at origin" is that stage's own progress. For any other stage, when the record has a current position, progress is the share of the great-circle distance already covered, kept between the stage's progress and that of the next stage; without a position it is the stage's progress.

## Make it yours

Nothing about shipments, ports or lorries is built in. The logistics set-up the demo starts with is the default domain configuration, and the Configure page (`/configure`, or `GET`/`PUT /api/domain`) changes all of it. A lab tracing samples from clinics to laboratories, a fleet operator following vehicles between depots, or a food business tracing batches from farms to shops uses the same tool with different words, stages and places. `POST /api/domain/reset` goes back to the default and keeps uploaded models.

### Vocabulary

Four words: what one tracked thing is called and its plural ("Shipment", "Sample", "Batch"), and what the things move between ("Place", "Site", "Facility"). Each is at most 40 characters.

### Stages

A stage is a step of the journey. Each has:

| Setting | Meaning |
| --- | --- |
| id | The value a record carries in its `stage` field. Lower-case letters, digits, `_` and `-`; unique |
| label, colour | How it is shown. Colours are written `#rrggbb`. A label may not also be the id or label of another stage |
| aliases | Other raw values that mean this stage, compared without regard to case. An alias may not also be the id, label or alias of another stage |
| progress | 0 to 1: how far along the journey an item is when it enters the stage. Stages are ordered by it |
| behaviour | `at_origin` (the item is at its origin place), `moving` (travelling, drawn as its mode's vehicle), `at_place` (stopped somewhere on the way) or `at_destination` |
| terminal | The journey is over; the item counts as completed |
| exception | A problem state, shown in red: the item's status, its step in the journey and its scene (held under a red lamp in the inspection scene). Only this flag does that; the wording of a record's status does not |
| scene, appearance | The animated scene of the journey view, and a look that overrides the mode's vehicle while in this stage |

A record's value is matched against ids first, then labels, then aliases. A value that matches nothing, or no value, counts as the default stage. The same goes for modes and place types.

### Transport modes

A mode is a way of travelling: an id, a label, aliases, a colour, whether its route is drawn along the surface or as a raised arc, and the look of its vehicle.

### Place types

A place type is a kind of place: an id, a label and its plural, aliases, a colour, an icon, a look, and what it can be for an item: `source`, `destination`, `both` or `waypoint`. The default types are factory, port, warehouse and store.

### Place models and roles

Places are ordinary records. Create a model on the Models page, give its fields place roles, and fill it with a pipeline from any connection, or by hand:

| Role | Meaning |
| --- | --- |
| `placeId` (required) | The identifier items refer to |
| `placeLat`, `placeLng` (required) | Where it is |
| `placeName`, `placeType` | Its name, and its kind: a place type's id, label or alias |
| `placeCountry`, `placeAddress`, `placeCapacity`, `placeStatus` | Shown on the place |

Item models link to places with three more optional roles: `originPlaceId`, `destPlaceId` and `currentPlaceId`, each holding a `placeId`.

- Where the item model maps such a role and the record has a value, the item is linked to the place with that id. An id that matches no place links to nothing; it is not replaced by a guess.
- Otherwise the item is linked to the nearest place within the link radius (default 30 km, at most 1000 km) of its origin or destination coordinates. For an origin a place whose type can be a source is preferred, for a destination one that can be a destination.
- Without a current place id, an item in an `at_origin` stage is at its origin place, one in an `at_destination` stage at its destination place, and any other at the nearest place within the radius of its last position, if there is one.

Per place the tracker counts items as *present* (they are there and their journey is not over), *inbound* (it is their destination and they are not there yet), *outbound* (it is their origin and they have left) or *completed* (their stage is terminal and it is their destination). `GET /api/tracking/sites` returns every place with these counts and `GET /api/tracking/sites/:modelId/:recordKey` the items behind them (the 50 most recent completed ones).

The demo shows the pattern: the connection "Site directory (simulated master data)" lists sites under its own codes and kinds (`FCTY`, `SEAPORT`, `AIRPORT`, `DC`, `RETAIL`), the pipeline "Place directory" turns those kinds into place-type ids with one `switch()` and writes the `Place` model every minute, and the `Shipment` model carries the site codes of its factory, its delivery site and the port it is at. A demo database created before places existed gets these added once, on the first start; if its tracking pipeline was changed beyond recognition the pipeline is left alone and shipments are linked by proximity.

### Manual entry

Any model can be filled without a pipeline. `POST /api/models/:id/records` with `{ "data": { … } }` inserts or updates one record by the model's primary key, and `DELETE /api/models/:id/records/:recordKey` removes one together with its history. Deleting a place, or clearing or deleting a place model, also removes the looks given to those places one by one.

```bash
curl -s -X POST http://127.0.0.1:8787/api/models/<placeModelId>/records -H 'Content-Type: application/json' \
  -d '{"data": {"place_id": "PARIS-01", "name": "Paris pop-up", "type": "store", "lat": 48.8566, "lng": 2.3522}}'
```

Values are converted to the field types as a pipeline write would convert them. Fields left out of an update keep their stored value; `null` clears one. The request is refused with 400 when a primary-key field is missing, a required field would be empty, a field does not exist, a value cannot be converted, or a field with a latitude or longitude role holds a value outside ±90 or ±180 (the tracker would ignore such a record). Spaces around a primary-key value and around a `placeId`, `trackingId` or place-link id are removed, and the key of a new record may be at most 400 characters long. The record's lineage reads "Manual entry", in the tracker and in the traceability API alike.

### Your own 3D models

Stages, modes and place types are drawn with built-in low-poly shapes. Any of them, and any single place, can use a model you upload instead, with a scale, a rotation and a vertical offset to make it sit right. A look for one place only (a flagship store, say) is stored under that place's `<modelId>|<recordKey>`.

```bash
curl -s -X POST 'http://127.0.0.1:8787/api/assets?name=Flagship%20store&fileName=store.glb' \
  -H 'Content-Type: application/octet-stream' --data-binary @store.glb
```

Rules and limits:

- Binary glTF 2.0 (`.glb`) only, at most 25 MB per file and 200 files. A text `.gltf`, a glTF 1 binary or any other format is refused with the reason.
- The file is checked before it is stored: the `glTF` signature, container version 2, a declared length equal to the bytes received, a first chunk that is valid glTF 2 JSON, and after it at most one binary chunk. A file with a second JSON chunk, a second binary chunk or anything else after them is refused.
- The model must be self-contained. Every `uri` in it has to be a `data:` URI; a model that names an `http(s):` or `file:` address or a relative path is refused, because the browser would fetch whatever it names. Export with buffers and textures embedded.
- Files are kept next to the database: in `server/data/assets/` by default, and in `<name>.assets/` beside a database given with `CONFLUX_DB`. They are served from `/api/assets/:id/file` as `model/gltf-binary`.
- A model that a stage, mode, place type or place still uses cannot be deleted; the refusal (409) says where it is used. Saving a configuration that refers to a model that does not exist is refused.
- Uploaded files are not scanned beyond these checks and are served only to the Conflux web app. Compressed geometry or textures (Draco, Meshopt, KTX2) are stored as they are; whether they display depends on the viewer. The Conflux web app draws Meshopt-compressed models but ships no Draco or KTX2 decoder: the Configure page refuses such a file before uploading it, and where a stored model cannot be drawn the previews say so and show the built-in shape. Lights and cameras inside a model are not used.

## Traceability API

Everything Conflux knows about an integration is exposed on a versioned, read-only HTTP interface at `/api/trace/v1`, so a data catalogue, a monitoring system or a script can ask where data comes from without going through the UI. "Integration" is the external name for a pipeline: its sources, the steps that transform them, and the destination models it writes.

The Traceability page in the app is a client of this interface. Per integration it shows health and 24-hour figures, active alerts, the end-to-end path with row counts, field-level lineage and recent runs; "Record trace" follows one record (current values, the runs and sources that produced it, its change history, the row-level checks it breaks); the "Open interface" tab lists every endpoint with a copyable curl command and a "Try it" button, and links the OpenAPI document. In the dev setup the same routes are also reachable through the web port (`http://127.0.0.1:5173/api/trace/v1`).

| Route | Returns |
| --- | --- |
| `GET /openapi.json` | The OpenAPI 3.1 description of every route below, with schemas for every response |
| `GET /integrations` | Every integration: health, sources, steps, destinations, last run, 24-hour run figures, open alerts |
| `GET /integrations/:id` | The same plus the graph, field-level lineage, recent runs and the active alerts |
| `GET /integrations/:id/runs?limit` | Stored runs, newest first |
| `GET /integrations/:id/openlineage?limit` | The recent runs as [OpenLineage](https://openlineage.io) `RunEvent`s (`START`, then `COMPLETE` or `FAIL`) |
| `GET /connections/:id` | The connection, the integrations that read it and the models they feed |
| `GET /models/:id` | The model, the integrations that write it with their sources, and the latest result of its checks |
| `GET /records/:modelId/:recordKey` | One record: current value, lineage, change history and the row-level checks it breaks |

```bash
API=http://127.0.0.1:8787/api/trace/v1

curl -s $API/openapi.json                        # the contract
curl -s $API/integrations                        # all integrations and their health
ID=$(curl -s $API/integrations | python3 -c "import json,sys; print(json.load(sys.stdin)[0]['id'])")
curl -s $API/integrations/$ID                    # graph, field lineage, recent runs, alerts
curl -s "$API/integrations/$ID/runs?limit=5"
curl -s "$API/integrations/$ID/openlineage?limit=5"
curl -s $API/models/<modelId>
curl -s $API/records/<modelId>/<recordKey>       # URL-encode the record key
```

How to read the answers:

- **Health** is `idle` (disabled, or never ran), `failing` (the last run failed, or a critical alert is active about the pipeline or one of the connections it reads), `degraded` (the last run had row errors, or another alert is active: a warning, or a non-info alert about the data of a model it writes) or `healthy`. A critical data-quality alert on a model, such as the demo's "Customs holds", therefore degrades the integration rather than marking it failing: the integration delivered the data, and it is the data that needs attention.
- **Field lineage** is derived statically. Each destination mapping is parsed and the columns it references are followed back through maps, joins, aggregates and the other steps to source columns. It follows top-level column names (`carrier.name` is reported as `carrier`). To tell which side of a join a column comes from, the server reads a small preview sample of each source and remembers its column names for five minutes; when a source cannot be sampled, every source that could supply the column is listed. Treat it as a well-informed map, not a proof.
- **24-hour figures** cover the runs the server still has. It keeps the latest 100 runs per pipeline, which for a pipeline on a 5-second schedule is a few minutes.
- **OpenLineage events** use job namespace `conflux` and the integration name as job name. Inputs are datasets named after what is read (`feed bookings`, `topic orders`, the SQL text) in the namespace `<connector kind>://<connection name>`; outputs are the models, each with a `schema` facet and, on terminal events, `outputStatistics`. `run.runId` is the Conflux run id. `FAIL` events carry an `errorMessage` run facet. The events are served for pulling; Conflux does not push them to a lineage backend.

### Access

By default the traceability API follows the same rule as the rest of the API: the server listens on 127.0.0.1 only and answers requests addressed to localhost. A non-browser client on the same machine (curl, a script, an agent) needs no credentials. Browser pages are accepted only from the Conflux web app or an origin listed in `CONFLUX_ALLOWED_ORIGINS`.

Set `CONFLUX_TRACE_API_KEY` to require a key:

```bash
CONFLUX_TRACE_API_KEY=choose-a-long-random-value npm run dev
curl -s -H "Authorization: Bearer choose-a-long-random-value" http://127.0.0.1:8787/api/trace/v1/integrations
```

With the key set:

- Every trace route, `openapi.json` included, answers `401` without `Authorization: Bearer <key>`.
- Nothing but the key grants access. The server does not treat a request as "from the web app" because of its `Origin` or `Sec-Fetch-Site` header: only a browser is prevented from forging those.
- The Conflux web app keeps working because its own web server presents the key for it. Start the web server with the same `CONFLUX_TRACE_API_KEY` (`npm run dev` passes it to both); the Vite dev/preview proxy then adds `Authorization: Bearer <key>` to the trace requests made by the page it served, and the key never reaches the browser. Without the variable on the web side, the Traceability page and the flow map on Connections answer 401. The web server listens on 127.0.0.1 only and is not meant to be published: anything that can reach it can use the key it holds. Publish the API port's `/api/trace/v1` instead.
- A trace request that carries the valid key is not also required to be addressed to localhost. That is the one exception to the host check, and it is what lets you publish `/api/trace/v1` (and nothing else) through a reverse proxy. Every other route, and any trace request without a valid key, is still refused unless it is addressed to localhost.

## Checks and alerting

A check states what "right" looks like. When a check fails, an alert opens; when it passes again, the alert resolves by itself. Checks, alerts and delivery channels are managed on the Alerts page or through `/api/checks`, `/api/alerts` and `/api/channels`.

| Kind | Right means | Evaluated |
| --- | --- | --- |
| `row_rule` | Every record of a model satisfies an expression, e.g. `customs_status != 'HELD'` | About 2 s after the model is written |
| `bounds` | A number or datetime field stays within `[min, max]` (either side optional) | Same |
| `required` | The listed fields are neither null nor blank | Same |
| `freshness` | A pipeline delivered rows to the model within `maxAgeSec` | Every 15 s, and after writes |
| `volume` | The last successful run of a pipeline delivered between `minRows` and `maxRows` rows | After every run of that pipeline |
| `run_failure` | A pipeline (or any pipeline) has not failed `consecutive` times in a row (1 to 90) | After every run |
| `error_rate` | Row errors divided by rows read in the last run stay at or under `maxErrorPct` | After every run |
| `connection` | A connection (or every connection) passes its connectivity test | Every `intervalSec` (15 s at least) |

Every check is also evaluated once shortly after the server starts, and on demand with `POST /api/checks/:id/run`. `POST /api/checks/evaluate` tries a draft without storing anything or touching alerts.

Details that matter when you configure one:

- `row_rule`, `bounds` and `required` accept `tolerancePct`: the share of violating records that still passes (default 0).
- A record on which a row rule cannot be evaluated counts as violating it. Null values are not a bounds violation; use `required` for that. Datetimes are compared as instants, numbers numerically.
- `volume` counts the rows a run delivered to its destinations, whether or not they changed anything. An upsert that finds every record already up to date is a healthy run, not an empty one.
- `freshness` measures deliveries, not changes: a run that hands the model rows which are all already up to date keeps it fresh. A run that delivers no rows at all does not. A model that holds no records is treated as last written when it was created or last edited.
- `run_failure` accepts at most 90 for `consecutive`, because only the latest 100 runs of a pipeline are kept and a longer streak could never be observed.
- A check that cannot be evaluated (its model lost the field it refers to, say) shows a result with status `error`. That opens no alert. An alert the check already had open is closed, with a message saying the check can no longer be evaluated, because what it claimed can no longer be verified; fix the check. Editing a model re-evaluates its checks at once.
- Results carry how many records were examined, how many violated and up to 20 offending record keys. `GET /api/trace/v1/records/:modelId/:recordKey` lists the row-level checks a given record breaks.

### Alerts

There is at most one active alert per check and target (a check that covers every pipeline or every connection alerts per pipeline or connection). While the check keeps failing, the alert's `occurrences`, `lastSeenAt`, message and sample keys are updated. Acknowledging an alert marks it as seen and it stays acknowledged until it resolves. Resolving one by hand closes it, and a new alert opens if the check still fails at its next evaluation. Every change is pushed to the UI as an `alert` event on `/api/events`. The 500 most recently resolved alerts are kept as history.

Disabling, redefining or deleting a check resolves its active alerts. Deleting a model, pipeline or connection deletes the checks that target it specifically (resolving their alerts); checks that cover every pipeline or connection simply stop reporting on the deleted one.

### Channels

A channel is a webhook. When an alert opens, and when it resolves if the channel asks for that, Conflux POSTs to every enabled channel whose minimum severity the alert reaches:

```json
{ "event": "opened", "alert": { "id": "…", "checkName": "Customs holds", "severity": "critical", "message": "2 of 54 records violate customs_status != 'HELD'; e.g. NSLU-034-2, ORNT-002-2", "target": { "modelId": "…", "name": "Shipment" }, "sampleKeys": ["NSLU-034-2", "ORNT-002-2"] }, "sentAt": "2026-01-01T12:00:00.000Z", "source": "conflux" }
```

Deliveries time out after 5 seconds, never delay an evaluation, and are not retried; the outcome of the latest one is shown on the channel. "Test" sends a sample marked `"event": "test", "test": true`. Webhook requests follow the same rules as file downloads: loopback, link-local and private-network addresses are refused unless `CONFLUX_ALLOW_PRIVATE_URLS=true`, and a redirect is not followed except a 307/308 within the same origin.

### Demo checks

The demo content comes with seven checks: "Shipment tracking pipeline is failing" (critical), "Shipments are stale" (warning, 60 s), "Weight within plausible bounds" (warning, 0 to 100 000 kg), "Customs holds" (critical, `customs_status != 'HELD'`), "Tracking essentials present" (warning), "Lane summary volume" (info) and "Sources reachable" (warning, every connection, each minute). The simulated customs feed holds a shipment from time to time, so "Customs holds" opens and resolves by itself while the demo runs. A database created before checks existed gets these seven added once, on the first start, if the demo pipeline is still there.

## Swapping a simulated source for a real one

The seeded pipeline "Global shipment tracking" reads five simulator connections (a sixth feeds "Place directory"). To replace one, for example purchase orders from a real PostgreSQL database:

1. On Connections, create a connection of the real kind, fill in its settings, and use Test and Sample data until it returns rows.
2. Open the pipeline in the builder, select the source node, choose the new connection and fill in its source options (SQL query, topic, path).
3. Check the node preview. If the real column names differ from the simulated ones, either alias them in the query or add a `map` node after the source that renames them to the names the downstream nodes use (`po_number`, `supplier_country`, `factory_lat` and so on).
4. Validate, save and run. The destination model and the tracker need no changes.

## Limitations

- Secrets are stored unencrypted in the local SQLite file. Protect `server/data/` accordingly. There is no authentication or user management (the optional `CONFLUX_TRACE_API_KEY` protects the traceability API only); the server binds to 127.0.0.1 only.
- Places and items are related in memory on each request: every place and every tracked record is read, and items are matched to places through an index, which suits thousands of each, not millions. Live place counts are recomputed at most once a second.
- The scheduler is in-process and single-node. Stop the server and schedules stop; there is no distributed locking, retry queue or backfill.
- Checks are evaluated in-process over all records of a model on each evaluation, which suits thousands of records, not millions. Webhook deliveries are not retried, and webhook URLs are stored unencrypted like other settings.
- Processing is micro-batch, not true streaming. Stream connectors are polled each run with a cursor, and each run reads at most the source node's row limit (default 5000).
- Joins, aggregates and dedupes run in memory over the rows read in that run. There is no state across runs other than source cursors and the destination records.
- The Kafka, PostgreSQL, MySQL, BigQuery and REST connectors are implemented but were not exercised against live production systems in this build. Only their failure paths (unreachable hosts, bad credentials) and, for REST, a local test endpoint were run.
- An empty BigQuery credentials field falls back to the Application Default Credentials of the machine running the server.
- Routes on the globe are great-circle arcs, so sea routes are drawn across land.
- The simulator reuses shipment identifiers after each journey (connection option "Identifier generations") so the demo model does not grow without bound; a reused identifier restarts from the first stage.
