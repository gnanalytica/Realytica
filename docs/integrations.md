# Integrations

Another system can read a firm's projects with an API key, and be told what happens on them at an address the firm registers. Both are set up by an owner or a manager on **Integrations** in the sidebar.

This version reads and tells. A key cannot write: there is no route under `/api/v1` that changes a record.

## API keys

A key is shown once, when it is made. The server keeps its first twelve characters, so the rows can be told apart, and a salted HMAC-SHA256 of the rest. Each key has a name, the things it may read, the projects it reaches (every project of the firm, or a list), an expiry (30 days, 90 days, a year, or none), the time it was last used, and can be revoked. A list of projects names at least one: an empty list is refused, since it would be kept as every project. Revoking takes effect on the next request, and is kept in a document of its own for each key, so no later write of the keys can bring a revoked key back.

Send it as a bearer token:

```bash
curl https://your-deployment.example/api/v1/projects \
  -H "Authorization: Bearer rlk_1a2b3c4d_…"
```

A key is accepted under `/api/v1` and nowhere else. On any other route it is answered `401`, whatever it is; and a person's sign-in is not accepted under `/api/v1`.

| Route | Scope | Answers with |
|---|---|---|
| `GET /api/v1/projects` | `projects:read` | `{ projects }`: the summary of each project the key reaches |
| `GET /api/v1/projects/:id` | `projects:read` | `{ project }`: one summary: name, reference, stage, status, health, counts |
| `GET /api/v1/projects/:id/alerts` | `projects:read` | `{ alerts }`: the open alerts; `?state=all` adds the resolved ones |
| `GET /api/v1/projects/:id/reports` | `reports:read` | `{ reports }`: the reports a person has issued, with who signed and when. Not their text, and no draft |
| `GET /api/v1/projects/:id/papers-owed` | `documents:read` | `{ total, owed, parties }`: the papers the checklist still waits for, grouped by who owes them |

Each answer is built from the view of the project the app gives one of the firm's own readers, and from what people have settled: a paper a matcher only suggests is still owed, and a report is listed once it is issued.

| Status | Means |
|---|---|
| `401` | No key, or one that is unknown, revoked or expired. The answer does not say which |
| `403` | The key does not hold the scope the route needs |
| `404` | No such project for this key: not there, another firm's, or not on the key's list |
| `429` | More than 120 requests in a minute from this key (`REALYTICA_RATE_LIMIT_KEY` changes the number), or too many from one address whatever key they carry. `Retry-After` says how long to wait |

Every request a key makes is written down: when, which route, and the status it was answered with. A request turned away with `429` is the exception: it is not written down, so a key held to its limit costs nothing more. Before any key is looked up, requests are counted by the address they come from: 300 a minute, or three times one key's limit where that is more. A caller with no key, or a made-up one, is stopped there. Both counts are kept per instance, so on a deployment with several warm instances the effective limits are higher.

## Webhooks

Register an `https` address and choose the events. The signing secret is shown once.

| Event | Sent when |
|---|---|
| `paper.filed` | A paper is added to a project, or a file is put on its row |
| `value.accepted` | A person accepts a value read off a paper, or the inputs to a valuation |
| `alert.raised` | An alert is raised |
| `alert.resolved` | An alert clears |
| `report.issued` | A person issues a report or a Cost Report |
| `webhook.test` | Somebody presses **Test** |

Nothing a model proposed and nobody accepted is an event.

The body is JSON:

```json
{
  "id": "evt_aud_1a2b3c",
  "type": "value.accepted",
  "timestamp": "2026-10-12T09:14:03.120Z",
  "data": {
    "project": { "id": "prj_…", "reference": "RYT-0007", "name": "Lake Road offices" },
    "actor": "lead@yourfirm.example",
    "paper": { "id": "ev_…", "title": "Sale deed", "kind": "document" },
    "key": "sale_consideration",
    "corrected": false
  }
}
```

It carries ids and a title, enough to say what happened. Read the rest with a key.

### Checking the signature

Deliveries are signed as [Standard Webhooks](https://www.standardwebhooks.com/) signs them, so its libraries verify them as they are. Three headers come with each:

| Header | Holds |
|---|---|
| `webhook-id` | The event's id. The same on every attempt: drop one you have already handled |
| `webhook-timestamp` | When this attempt was sent, in seconds since 1970 |
| `webhook-signature` | `v1,` then the base64 HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{body}` |

The key is the secret with `whsec_` taken off, decoded from base64. Sign the body exactly as it arrived, before parsing it, compare in constant time, and refuse a timestamp more than five minutes from your own clock.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(secret, headers, rawBody) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest();
  return headers['webhook-signature'].split(' ').some((entry) => {
    const given = Buffer.from(entry.replace(/^v1,/, ''), 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

### Delivery

- Answer with any `2xx` within five seconds. Anything else is a failure, a redirect included: redirects are not followed.
- A failed delivery is tried again by a timer, up to five attempts in all, with a longer wait after each (an hour, six hours, a day, two days). The timer runs every ten minutes where the plan allows it (`/api/cron/often` in `vercel.json`) and with the daily run in any case, so with the daily run alone each retry lands on the next day's run after it is due. Nothing retries on the next event, and nothing is retried where `CRON_SECRET` is not set.
- After the fifth failure the delivery is given up, the endpoint is marked **Failing**, the firm's owners and managers are emailed (when `REALYTICA_RESEND_API_KEY` is set), and nothing more is sent there. Events that happen while it is failing are not kept for later. A **Test** that goes through clears the mark.
- An event can arrive twice, when two instances save the same project at the same moment. The `webhook-id` is the same both times.
- Every delivery is on the Integrations page with its status, the receiver's answer and the number of attempts.

### Where a webhook may be sent

Only to a public address over `https`. An address inside the deployment's own network is refused: loopback, private ranges, link-local (where a cloud keeps its metadata endpoint), carrier NAT, and any IPv6 address that is not global unicast. A name is looked up and every answer checked when the endpoint is registered, and again by the connection that makes each delivery, so a name that later comes to point inside reaches nothing. An address carrying a user name or password is refused.

## Field Companion

Field Companion is the one assistant on WhatsApp for every product. Realytica keeps its web chat and its record; Field Companion takes WhatsApp. A firm links the two under Integrations; after that Field Companion asks Realytica for a person by their phone, sends what they say and send, and is told what Realytica tells them. Realytica answers by rule from the record, and nothing Field Companion sends is accepted on anybody's behalf: it waits as a suggestion for a lead or signer.

### No WhatsApp of Realytica's own

Realytica does not send on WhatsApp and takes nothing in from it. A request to an outside party goes by email (`POST /api/outside/projects/:projectId/requests/:requestId/send` with `{ channel?: 'email', to }`); any other channel is refused with `400`. There is no `/api/outside/hooks/whatsapp`, and the `REALYTICA_WHATSAPP_*` settings are read by nothing. A request sent on WhatsApp before this, and a reply that came back on it, stay on the project as they were and read "sent by WhatsApp" (`OutsideChannel` keeps `whatsapp` for that).

### People and their phones

People are found by phone. A firm member (membership) and a collaborator on a project (grant) can each carry one:

- kept in E.164: `+`, the country code and the number, digits only (`+919800000000`);
- read from what a person types by `normalisePhone` (`packages/shared/src/operating-model/phone.ts`): spaces, dashes, dots and brackets go; a 10-digit Indian number gains `+91`, with or without its leading `0` or `91`; `00` before a country code reads as `+`; anything else is refused, not guessed at;
- the person's, not one record's: set on the member list, on an invite, or on a project grant, it goes on their membership and on every grant they hold in the firm;
- one phone names at most one person in a firm: a phone somebody else in the firm holds is refused with `409`;
- optional: a record without one reads as before. A stored phone written by hand is read into the one shape when the workspace is read, and one that is not a phone is not kept.

| Route | Body | |
|---|---|---|
| `POST /api/members` | `{ email, role, phone? }` | Invite, with a phone |
| `PATCH /api/members/:email` | `{ role?, phone? }` | Change the role, the phone, or both. `phone: ''` or `null` takes it off |
| `POST /api/projects/:projectId/people` | `{ email, …reach, phone? }` | Add a collaborator, with a phone |
| `PATCH /api/projects/:projectId/people/:grantId` | `{ …reach, phone? }` | Change their reach or their phone |

`GET /api/members` answers every person's `phone` to an owner or a manager, and to anybody else only their own: a phone is who answers as that person on WhatsApp. `GET /api/projects/:projectId/people` is the firm's own people's, and answers each phone where one is set. A phone that is not one answers `400`. A phone written on an invite is logged and mailed to the person, as every change of a phone is.

Taking a member out of the firm (`DELETE /api/members/:email`) ends each of their live grants in it (ended, kept on record), and Field Companion knows only the firm's members: a grant left with no membership names nobody, as on the web.

Field Companion names people by reference: a firm member `m:<membershipId>`, a collaborator `g:<grantId>`. A grant has its id (`grn_…`). A membership's id (`mem_…`) is worked out from the firm and the address (`apps/api/src/auth/membership-id.ts`), so every instance reading the same row gives it the same id, and it is written on the row. A person who is both a member and a collaborator is named once: by their membership, unless they are a collaborator in the firm and only a grant carries the phone. A collaborator's `g:` names their earliest grant that carries the phone, ended or not, so it stays the same while their grants expire; an expired grant of theirs still names them, and what they reach is their live grants. A grant that is removed is gone from the record: if it was the one their ref names, the ref changes and they join again in Field Companion. A person's phone changed by somebody else is written in the log with who changed it, and the person is sent an email saying so (where mail is set up): the phone is who answers as them on WhatsApp.

### Linking a firm

An owner or a manager opens Integrations › Field Companion, pastes the code Field Companion showed (`RL-XXXX-XXXX`) and presses **Link**. The code is read as Field Companion reads it: case, spaces and dashes do not matter, O is 0, I and L are 1, and the `RL` prefix may be left off. Realytica sends, unsigned, `POST {FIELD_COMPANION_URL}/webhooks/realytica/link` with `{ code, firmId, firmName }`, and keeps the `linkId` and the 64-hex `secret` Field Companion answers with, the secret sealed with `REALYTICA_CREDENTIAL_KEY`. A firm has one live link. The card shows the link and when projects and people were last sent, and says what the deployment lacks when a setting is missing.

| Route (signed in, owner or manager) | Body | Answers |
|---|---|---|
| `GET /api/integrations/field-companion` | | `{ link, missing }`: `link.linked`, `orgName`, `linkedAt`, `linkedBy`, `lastSyncAt`, `lastSyncOk`, `lastSyncError`, or the last `ended` link; `missing` is a sentence for each setting that is absent |
| `POST /api/integrations/field-companion/link` | `{ code }` | `201 { link }`. `400` a setting is missing, a code that is not one, or one Field Companion does not know, has used or let expire; `409` already linked; `429` Field Companion asks to wait; `502` it did not answer, or answered wrongly: try again with the same code |
| `POST /api/integrations/field-companion/resync` | | `{ outcome, link }`: the projects and people sent again now |
| `POST /api/integrations/field-companion/unlink` | | `{ told, link }`: Field Companion is told with a signed `POST /webhooks/realytica/unlink` and body `{}`; the link ends here whether or not it answered, and where it did not take it, the outbox tells it again (signed by the ended link) until it answers `2xx` or `401` |

### Signing

Every call after the link is signed both ways with the link's secret. Three headers:

| Header | Holds |
|---|---|
| `x-rl-link` | The link's id |
| `x-rl-timestamp` | Seconds since 1970 |
| `x-rl-signature` | `sha256=` and the hex HMAC-SHA256, keyed with the secret as UTF-8, of `<timestamp>.<raw body>` |

A time more than 300 seconds off, a missing or wrong signature, an unknown link or an ended one: each is the same `401 {"error":"unauthorized"}`, compared in constant time. `503 {"error":"unavailable"}` when the links cannot be read or the key that seals them is missing. A `401` from Field Companion means the link has ended there, and Realytica ends it too. Calls follow no redirect, go over `https` (plain `http` only to `localhost`), read at most 256 KB of an answer, and give up after 8 seconds (20 for the snapshot).

The test vector: secret `0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef`, timestamp `1765700000`, body `{"phone":"+919800000000"}` (25 bytes) gives `sha256=72235bfcb88828fbf2441c773f1d5625a25d664b8bf49039a5be9e5e32f65bd2` (`test/fc-sign.test.ts`).

### What Field Companion asks

`POST /api/fc/<route>`, signed, JSON. Every route but `identify`, `resync` and `unlink` carries `{ ref, phone }`, and the person is worked out again on every call: the ref must name somebody in the linked firm who holds that phone now, and a project must be theirs to open. They see what their own copy of the project holds, as on the web: a collaborator is held to their grant. Lists hold at most 20 items, with `more: n` for the rest; a line is at most 300 characters. Everything is read off the record by rule; no model writes a word.

| Route | Body beyond `{ ref, phone }` | Answers |
|---|---|---|
| `identify` | `{ phone }` alone | `{ people: [{ ref, name, firmRole, projects: [{ id, name, departments: [{ department, role }] }], more? }] }`: at most 200 projects a person, with `more: n` for the rest |
| `me` | | `{ person: { ref, name, firmRole, professionalRole }, projects: [{ id, name, reference, stage, departments }], more? }`: at most 200 projects, with `more: n` for the rest. A department's `role` is `viewer` in every department for somebody the write gate refuses (a viewer of the firm, a read-only grant), whatever the team list says: offer them nothing to file |
| `work` | `projectId?` | `{ items: [{ kind, projectId, title, due?, url }] }`: suggestions they may accept, papers owed and actions on them, alerts for them |
| `status` | `projectId` | `{ project: { name, reference, stage, health, percentComplete, plannedCompletion, projectedCompletion, extensionLikely }, milestones: { late, slipping, dueIn30, counts: { late, slipping, dueIn30 } }, cost, papersOwed: { total, byParty }, alerts: { open, byKind }, decisionsWaiting, suggestionsWaiting }`. `cost` is read from the last issued Cost Report only, or `null`. Each milestone list holds at most 20; `counts` says how many there are in all |
| `milestones` | `projectId, filter: late \| due \| all` | `{ milestones: [{ id, name, planned, projected, percent, standing }] }` |
| `cost` | `projectId` | `{ asAt, currency, budget, forecast, variance, report, packages: [{ name, budget, forecast, movement, reason }] }`, movement against the Cost Report issued before it. Where none was issued, the same shape with `asAt`, `budget`, `forecast`, `variance` and `report` null and no packages |
| `papers_owed` | `projectId` | `{ total, parties: [{ party, papers: [{ title, due?, key?, department?, standing? }] }] }`. `key` is the line's key on the list of papers owed (`l:`, `r:`, `c:`; `f:` is a field, never sent): the key `paper_match` gives, `document` takes as `owedKey`, and `queue` lists a paper by. `standing` is `not_asked`, `asked`, `answered` or `partial`. A paper whose line cannot be told apart, or that no paper can be sent for (a document the checks expect with no row of its own, or a key longer than 400 characters), carries none of the three |
| `paper_match` | `projectId, fileName, title?, department?` | `{ candidates: [{ key, title, party?, department, standing, due?, sure }], more }`: at most 5 lines still owed that a paper may be for, by its names alone (no model). `sure` where the name is one line's own title and only one line owed has it; sure ones first, then the department asked about. Only lines in a department where the person may send a paper; a request made by hand has no department and is offered in the one asked about, else Construction. A collaborator is `403`, as for `document` |
| `queue` | `projectId?`, `after?` (not used) | `{ items: [{ id, projectId, kind: action \| finding \| risk \| paper_owed, title, department, ownerRef, ownerName, place, due?, severity?, status, version, mayDecide, url }], more }`: the dispatch board's list, at most 100 across the projects asked about, what is due first. Open findings, actions and risks, with who holds each as a reference where the row's owner names one person of the firm (`ownerRef`, else null; `ownerName` as the row says it). A row whose owner names nobody of the firm's on WhatsApp (a contractor, a member with no phone, a name two people share) is held all the same: `ownerRef` null, `ownerName` set, and `ownerOutside: true`; an `ownerRef` null with no `ownerName` is a row nobody holds. Then papers a party owes (id the line's key, the party as `place`, no owner). A document the checks expect that nobody was asked for is owed by nobody and not listed. Read off the person's own copy: a collaborator sees what their grant shows |
| `registers` | `projectId, kind: findings \| risks \| actions \| decisions, state: open \| all` | `{ items: [{ id, title, owner?, due?, severity?, status }] }` |
| `suggestions` | `projectId` | `{ items: [{ id, place, label, value, source: { kind: paper \| said \| public, title, page?, quote? }, by, at }] }`: what waits that this person may accept |
| `ask` | `projectId, question` | `{ ruled: true, answer: { lines, sources } }` when a rule answers, else `{ ruled: false }` |
| `act` | `requestId, op, projectId, …` | below |
| `invite_member` | `requestId, email, role: owner \| manager \| staff \| viewer \| collaborator, name?, inviteePhone?` (`+E164`, written on the new membership) | `201 { outcome: "invited", email, role, signedIn: false }`; the same address with the same role already in is `200 { outcome: "already_in", email, role, signedIn }`, so a retry is safe (nothing is changed on them); with another role `409 { error: "already_member", role }`. As the person asking, by the web invite's own rules: only an owner or manager of the firm (never a grant's person), and only an owner invites an owner, else `403 { error: "not_allowed", message }`. A phone that cannot be read is `400 { error: "bad_request", message }`, one held by somebody else `409 { error: "phone_taken", message }`. No mail is sent: the invite is claimed on Google sign-in |
| `resync` | `{}` | `202`: the snapshot is sent again |
| `unlink` | exactly `{}` | `200 {}`: the link ends here |

`403 {"error":"not_allowed"}`: the ref does not name that phone in the firm, or the person may not do that. `404 {"error":"not_found"}`: no such project for them, or no such route. A body larger than 5 MB is `413` before its signature can be checked, and more than 600 calls a minute from one address is `429`. `400 {"error":"bad_request","detail"}`: a body that does not fit.

`act` is done once for each `requestId` a person sends: the answer is kept seven days and given again, status and all, to the same request. Every op done is `200`. The request is claimed in storage before anything is written, so the same request reaching another instance while the first works is answered `202 {"status":"working"}` and does nothing; ask again with the same id for the answer. A claim older than five minutes was a call that died, and is taken over. Taken over, a request whose write had landed does not write again: `say` and `decide` keep their answer on the project with the change, a `site_log` entry and a `register` row are named by the request, and a photograph is stored under it. So it is safe to send the same `requestId` again after any answer that is not `200`, `403` or `404`.

`409 {"error":"conflict"}` means nothing of the act was written: somebody changed the same project at the same moment, the claim is given back, and the same request may be sent again at once. On `assign` that is `503 {"error":"unavailable"}` instead, because there a `409` says who holds the row. `422 {"error":"request_reused"}`, kept: the `requestId` already named a card of another op. A conflict on another project, or on the workspace document, is not the act's: its own project was written, and it is answered `200` and kept. `503` is the store not answering. `500` is a write that failed; the act may have been written all the same (its own project was, and storage failed on another), or may be written by a later save on that instance. Either way it carries the request's mark, so sending the same `requestId` again is safe and does not do it twice.

Before any op, the web's write gate: a viewer of the firm, or a collaborator whose grant is read-only, is `403` on every op, whatever a stale team list says.

| `op` | Body | Answers | Who |
|---|---|---|---|
| `photo` | `contentType: image/jpeg \| image/png, base64, takenAt, lat?, lng?, stationId?, caption?` | `200 { photoRef }`. At most 3 MB (`413`); a file that is not the picture it says is `400` | a construction lead, contributor or signer |
| `site_log` | `date, text, manpower?, weather?, readings?: [{ milestoneId, percent }], photoRefs?`. `text` at most 4,000 characters, `weather` at most 100, `manpower` a whole number up to 100,000 or up to 40 `{ trade, count }` with each count up to 100,000, at most 60 readings and 20 photographs | `200 { entryId, url }`. The entry is filed as the site app files one; each reading waits on its milestone as a suggestion; a photograph is placed at its station, else the one within 30 m, else left without a place | the same |
| `say` | `text` | `200 { suggested: [{ place, label, value }], url }`. Read as the web chat reads a message, and every value and row it finds waits as a suggestion said on WhatsApp; nothing is accepted | anybody who may write on the project |
| `decide` | `decisions: [{ suggestionId, accept: true } \| { suggestionId, accept: false, reason }]` | `200 { done: [ids], refused: [{ suggestionId, why }] }`. Each is checked on its own: only a lead or signer of the department it is in | anybody who may write on the project; each item is refused unless they lead or sign its department |
| `register` | `kind: finding \| risk \| action, title, detail?, severity?, owner?, due?, photoRefs?` | `200 { suggestionId, url }`: the row waits for a lead or signer of Construction | a construction lead, contributor or signer |
| `document` | `file: { fcMediaId, url, expiresAt, contentType, sizeBytes, sha256, fileName }, title?, department?, owedKey?, documentType?, caption?`. Nothing else | `200 { suggestionId, department, owed: { key, title, party? } \| null, selfDecide, url }`: the paper waits to be filed in its department (the owed line's, else `department`, else Construction). Accepted by a lead or signer there, on WhatsApp (`decide`) or the web, it is filed with its file, and the line it was sent for is marked in hand (a list's line), answered (a request), or fills its expected row (a check's document). `selfDecide` is whether the sender may accept it. Below for what is refused | a firm member who leads, contributes or signs in that department; a collaborator is `403` |
| `assign` | `kind: finding \| risk \| action, rowId, ownerRef, expectOwnerRef`. Nothing else | `200 { suggestionId, url }`: the change of the row's owner waits for a lead or signer of Construction, "Assigned from Field Companion by <name>"; accepted, the row is given to that person as the register gives it, unless somebody else was given it meanwhile. `200 { suggestionId: null, unchanged: true, url }` where they hold it already. `409 conflict` where it is held by anybody but `expectOwnerRef` (null: nobody), read by the rule `queue` reads it by; `404` no such row on their copy; `422 unknown_person` a ref that is nobody of the firm's on WhatsApp; `503 unavailable` a store conflict, nothing written, send the same request again. The same request made again, even after its card was accepted, is its own answer, and accepting two changes that give the row to the same person gives it once | a construction lead, contributor or signer |

A paper (`document`) is never sent in the call. Field Companion signs a short-lived address of it in its own storage, and Realytica fetches it after every check and before anything is written: from an origin on `FIELD_COMPANION_MEDIA_ORIGINS` (comma-separated; none set, every address is refused) under `/storage/v1/object/sign/`, over `https` unless that origin is plain `http`, with no redirect followed, 20 seconds at most, read no further than `sizeBytes`. Its length, its SHA-256 and the kind its first bytes show (PDF, JPEG, PNG, or a Word document said to be one) must agree with the call. At most 15 MiB. Refused: `502 file_unavailable` (the address ran out or storage did not give the file: sign a fresh one and send the same `requestId`), `422 file_refused` (the address is not one taken here), `413 too_large`, `415 file_type`, `422 file_mismatch`. None of these is kept as the request's answer: the same request may be sent again. Kept as its answer: `403`, `404 not_found` (no such line), `409 already_in_hand`, `422 not_a_paper` (an `f:` key). The paper is stored under a name worked out from the request, and its card is named by it too, so the same request sent again after its answer was lost is answered from the card without fetching anything. The address, the bytes and the file's name are never logged; Field Companion's `fcMediaId` and the reason are. A `409 conflict` on `document` may be sent again; on `assign` it is only the row held by somebody else, and is kept. An accepted paper sent for a document the checks expect fills that row, unless another paper filled it meanwhile: then it is filed as a row of its own. Whoever accepts a paper sent from Field Companion, on WhatsApp or the web, leads or signs in the department it waits in, and an accept from the web cannot change its department, the line it answers, where it came from, or which row a change of owner is for.

A paper accepted from WhatsApp is not read at once yet: "Read the filed documents" reads it, as it does any row with no values.

### What Realytica sends

Signed, to `{FIELD_COMPANION_URL}/webhooks/realytica/…`:

- `sync`, after a link, on `resync`, and when the firm's projects or people change (looked at every ten minutes, sent at most once a minute): `{ syncId, projects: [{ id, name, reference, stage, address, city, towers: [{ id, name }] }], people: [{ ref, name, phone, firmRole, professionalRole, projectIds }] }`. Only people with a phone are in it.
- `event`, a notice: `{ eventId, type: "notice", projectId, recipients: ["m:…"], notice: { kind, title, detail, action, url } }`, `detail` at most 300 characters and `action` at most 140. One event a person. Kinds: `paper_filed`, `value_accepted`, `value_changed`, `request_answered`, `alert`, `action_overdue`, `suggestions_waiting`. Whoever is told in Realytica and has a phone is told here too; `suggestions_waiting` goes to each lead or signer once a day while anything waits for them, and at once when somebody else files suggestions. A notice for somebody the last snapshot Field Companion took did not name (a phone put on them since) has the firm's snapshot sent first, so Field Companion's roster holds them when the notice lands. An event is tried at once, then by the ten-minute and daily runs, five times in all; `400`, `404`, `409`, `410`, `413` and `422` are not tried again, and `401` ends the link. The `eventId` is the same on every try.
- `unlink`, with body `{}`, when the firm unlinks, signed by the link that ended. Not taken at once, it waits in the outbox and is tried again as an event is (five times in all); `2xx` and `401` are taken. A `401` to anything else ends only the link it was sent for, never one the firm made since. A build from before `unlink` events takes one for a notice and uses it up (sent to `/event`, refused or given up), so every instance runs this build before any firm unlinks.

### A second firm

One deployment can hold more than one firm, each seeing only its own. A firm is added by whoever runs the deployment (`POST /api/operator/firms`, see [docs/auth.md](auth.md)), with its first owner invited by email. A link to Field Companion is per firm.

## Settings

| Variable | What it does |
|---|---|
| `REALYTICA_CREDENTIAL_KEY` | Seals webhook signing secrets and the Field Companion link's secret at rest. Without it no endpoint can be registered and no firm linked, and the page says so. API keys do not need it |
| `REALYTICA_RATE_LIMIT_KEY` | Requests a minute for one API key. 120 by default |
| `FIELD_COMPANION_URL` | Where Field Companion is, `https://…` (plain `http` only on `localhost`). Read as it is, without the `REALYTICA_` prefix, as Field Companion's own setting. Without it no firm can link, and the card says so. The link's secret is sealed with `REALYTICA_CREDENTIAL_KEY`, which a link needs too |
| `FIELD_COMPANION_MEDIA_ORIGINS` | The origins of Field Companion's file storage, comma-separated, e.g. `https://<ref>.supabase.co`. Read as it is, without the prefix. A paper sent from WhatsApp (`document`) is fetched only from one of these, under `/storage/v1/object/sign/`. Not set, every paper is refused `422 file_refused`, which Field Companion raises as an alert |
| `REALYTICA_RESEND_API_KEY`, `REALYTICA_ALERT_FROM`, `REALYTICA_APP_URL` | The email that says an endpoint is failing. Without them it is said on the page only |

## Where it lives

| | |
|---|---|
| `apps/api/src/routes/integrations.ts` | `/api/v1`, the refusal of a key anywhere else, and `/api/integrations` |
| `apps/api/src/integrations/keys.ts` | Making, matching and revoking keys |
| `apps/api/src/integrations/webhooks.ts` | The address check, signing, delivery and retry |
| `apps/api/src/integrations/observe.ts` | The one place events leave from: a look at each project as the store saves it |
| `apps/api/src/integrations/documents.ts` | The four documents all of this is kept in, outside the workspace document, and one small document for each revoked key |
| `apps/api/src/cron/webhook-retry.ts` | `retryWebhooks(now)`, for the ten-minute and the daily timer |
| `apps/api/src/routes/fc.ts` | `/api/fc/*`: the signed routes Field Companion calls, mounted ahead of sign-in and the JSON reader |
| `apps/api/src/fc/` | The link: `sign.ts` (the signature), `link.ts` (linking and unlinking), `people.ts` (who a ref and a phone are), `reads.ts` and `suggestions.ts` (the answers), `act.ts` (what a person sends), `sync.ts` (the snapshot), `outbox.ts` and `waiting.ts` (notices), `documents.ts` (the three documents it is kept in) |
| `apps/api/src/cron/field-companion.ts` | The snapshot, the notices and the daily "what waits" for the ten-minute and the daily timer |
| `packages/shared/src/operating-model/integrations.ts` | Scopes, event names, and which events a saved project has had |
