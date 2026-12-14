# Signing in

Realytica does not issue identities. Google does, and the server checks the
token Google signed. That means there are no passwords in this system, no
password reset, and nothing to leak — the whole of the security story on our
side is: *is this token genuine, and does the person it names belong to this
workspace?*

Pick one of the two Google products below. Everything after the setup is
identical.

---

## Option A — Google Identity Services (an OAuth client)

The lightest path. One client id, no SDK, no Firebase project.

**In Google Cloud Console**

1. **APIs & Services → OAuth consent screen.** Internal if everybody is on your
   Workspace domain; External otherwise. Fill in the app name and support
   email.
2. **APIs & Services → Credentials → Create credentials → OAuth client ID.**
   Application type **Web application**.
3. **Authorized JavaScript origins** — add every origin the app is served from.
   This is the one people get wrong: it is the *origin*, no path and no
   trailing slash.
   ```
   https://realytica.yourfirm.in
   http://localhost:5173
   ```
4. Copy the client id. It looks like `1234-abc.apps.googleusercontent.com` and
   it is **not a secret** — it ships in the browser bundle by design.

**Configure**

```bash
# API
REALYTICA_AUTH_MODE=google
REALYTICA_AUTH_CLIENT_ID=1234-abc.apps.googleusercontent.com

# Web, at build time
VITE_GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com
```

---

## Option B — Identity Platform / Firebase Authentication

Choose this if you want more than Google sign-in later — email links, SAML,
Microsoft, phone. The server side is one variable; the client side needs the
Firebase SDK and a replacement for `apps/web/src/pages/SignIn.tsx`, which is
deliberately the only file that knows how a token is obtained.

**In Google Cloud Console**

1. Enable **Identity Platform** on the project.
2. Add the **Google** provider (and any others you want).
3. Under **Settings → Authorised domains**, add the domain the app is served
   from.

**Configure**

```bash
REALYTICA_AUTH_MODE=identity_platform
REALYTICA_AUTH_PROJECT=your-gcp-project-id
```

The server derives the rest: Identity Platform issues tokens with
`iss = https://securetoken.google.com/<project-id>` and `aud = <project-id>`,
signed with keys published at Google's `securetoken` JWKS endpoint.

Replace `SignIn.tsx` with the Firebase SDK's sign-in and call
`setToken(await user.getIdToken())`. Nothing else in the app changes: every
request already carries whatever token that function was given.

---

## Any other OIDC provider

```bash
REALYTICA_AUTH_MODE=oidc
REALYTICA_AUTH_ISSUER=https://issuer.example.com
REALYTICA_AUTH_AUDIENCE=the-audience-it-mints-for
REALYTICA_AUTH_JWKS_URL=https://issuer.example.com/.well-known/jwks.json
```

RS256 only.

---

## Local development

```bash
REALYTICA_AUTH_MODE=off
```

Every request becomes one named local operator — through the real tenancy
path, with a real membership and a real role, not around it. A bypass that
skipped tenancy would hide tenancy bugs until the day they mattered.

**This mode refuses to start when `NODE_ENV=production`.** A deployment that
forgets to configure auth fails loudly instead of coming up green and serving
every project to anybody who finds the URL.

Optional:

```bash
REALYTICA_AUTH_LOCAL_EMAIL=you@yourfirm.in   # who the audit trail names
REALYTICA_AUTH_LOCAL_NAME="Your Name"
```

---

## Who gets in

**The first person to sign in claims the workspace and becomes its owner.**
That is right for a firm standing up its own instance and wrong for anything
already on a public URL, so pin it before you deploy:

```bash
REALYTICA_AUTH_BOOTSTRAP_EMAILS=you@yourfirm.in,partner@yourfirm.in
```

Anybody else is refused with *"You are not a member of this workspace"* until
an admin invites them under **People** in the sidebar. An invite is a row
against an email address; no email is sent, and the person claims it by signing
in with that address. From then on their provider subject is what matches — an
email can be reassigned inside a company, a subject cannot, so a later invite
to the same address cannot promote an account that already exists.

An owner can open the workspace to a whole domain, which admits colleagues as
**staff** and never as managers. Public mailbox domains (gmail.com and friends)
are refused: "anyone with a gmail address may join" is not a workspace.

### Roles

The shape is a developer and their people. Four roles reach every project in
the workspace; the fifth reaches only what it is given.

| | Reads every project | Writes | Manages people | Owns the workspace |
|---|---|---|---|---|
| **Owner** | ✓ | ✓ | ✓ | ✓ |
| **Manager** | ✓ | ✓ | ✓ | |
| **Staff** | ✓ | ✓ | | |
| **Viewer** | ✓ | | | |
| **Collaborator** | — | per grant | | |

Write covers everything on a file: checks, evidence, findings, risks, reports.
Manager adds creating and deleting projects and running the people list. Owner
adds transferring the workspace.

Writing is not deciding. Whether a value read off a document is accepted is a
department's call on each project, and staff do not hold it by default: see
[Departments](#departments).

Analytics are for the firm's own people: a collaborator is refused on
`/api/analytics`. Figures about one person are read by that person, and by
somebody who leads a department on the project the work is on (by the team
list or by their firm role), for that project only. A signer does not count as
a lead here. A viewer reads no figures about a person, their own included. No
figures are kept about a collaborator.

Set up is for the firm's own people too: `GET /api/setup` is read-only, says
what is connected and what each thing still needs, and is refused to a
collaborator (403). Keys and webhooks are in its answer for an owner or a
manager only, as on `/api/integrations`. The sidebar lists a place only for
somebody who may use it (`workspace-menu.ts`: Law and policy and Set up for
the firm's own people, Integrations for an owner or a manager). Papers owed
are each department's own list, on its Documents: somebody working from a
grant keeps the list of each department they were given, without the firm's
replies or its requests made by hand, and Overview's count across departments
is not shown to them. Hiding an entry is a courtesy; each route refuses by
itself.

A workspace always keeps at least one owner. The last one cannot demote or
remove themselves — there is no way back into a workspace that has nobody who
can administer it.

### Collaborators, and what a grant says

A collaborator — a contractor, a consultant, a site helper — reaches **nothing
until they are named on a project**, under **People** on the project itself.
The grant narrows in four steps:

```
project  →  which assessments  →  which scopes inside them  →  which areas
```

Areas are the parts of a file that belong to no scope: the valuation, the
decisions, the reports, the budget, the site record. Each is off unless ticked,
and `allAssessments: false` with an empty list means none rather than all — a
convention where "empty" silently meant "everything" is the one that puts the
wrong contractor on the acquisition file.

A grant can carry an expiry, which the server enforces. Contractors churn and
nobody remembers to revoke.

Three things follow from the grant rather than being written per route:

- **Reads are redacted, not filtered.** The project handed to any reader —
  including the chat, the search index and the graph — is a copy with the
  withheld parts absent. A model told to withhold the valuation mentions it; a
  model handed a file that has no valuation on it cannot.
  The stored graph is the one thing kept whole. What it answers is cut to the
  caller's reach before it is handed on: to the page
  (`GET /graph/neighbourhood`), to the model answering in their chat, and to a
  flow they run. What a change reaches (`GET /graph/impact`) is not asked of
  the store at all for somebody working from a grant. It is worked out on
  their own copy, and a record that is not on it is not found.
  A field's node is handed on only where the caller's own copy draws it, and
  with what their copy says of it: a figure worked out from records they are
  not handed is not the figure the whole file works out.
  A route that answers with something other than a project answers from the
  caller's copy too: a check's fields (`GET /checks/:checkId/fields`), the
  dashboard's counts, what changed since the last assessment, and every
  report route.
- **Writes are gated separately.** The API mutates the real project, not the
  copy, so a request naming a record that exists but is not in the caller's
  projection is refused — whether the id came from the path or the body.
- **Refusals are 404.** For the same reason as a project in another workspace:
  a 403 answers the question the caller was really asking.

Tenders, bidders and bids are withheld unless the grant lists the scope
`procurement`, which the team list writes for anybody given a role in
Procurement. `allScopes` alone does not open them, and neither does the Budget
and figures area. A Finance collaborator whose grant lacks Procurement cannot
reach the route that accepts a tender's offer (404); the firm's own Finance
lead or signer accepts.

Kept owner packs, the report day, who was told of what (`tell`) and the
connected folder are never on a collaborator's copy of a project. A paper the
folder brought is on it without its folder path or link. A report the timer
prepared is not on it until a person issues it, and an issued status report is
on it without the checklist's lines.

**Field sheets on a collaborator's copy.** A function's sheets and records are
on it only where the grant names a scope the function's checks sit in, and
the function passes the gate the rest of the copy is cut by
(`fieldFunctionsInReach`):

| Function's sheets | Also needs |
|---|---|
| Procurement's (bids, earnest money, orders, vendors) | The scope `procurement` on the grant. `allScopes` does not name it, and a scope the function shares with Finance does not open it |
| Finance › Budget | The Budget and figures area |
| Finance › Valuation | The Valuation area |
| Engineering › Site record (the photo stations) | The Site record area |

The same test decides what they may write: a sheet that is not on their copy
is not found by the routes that type into it, add a record to it, decide one
of its values, set its situation or put one of its lines off. A check's own
fields are not sheets: they go with the check, by its scope.

Nothing worked out from a sheet is kept on the project. A figure, a mirror, a
standing, a rule's sentence, a pairing and the counts under Needs you are
worked out from the copy each time it is read, so one that reads a sheet out
of reach has no answer on that copy. A line put off (`fieldSnoozes`) is kept
under its line's key and goes only where the line can be drawn.

Four things are narrower than that, whatever the grant names:

- **Buyers are nobody's outside the firm.** The buyers' set
  (`commercial.inventory.buyers`, the sets in `CUSTOMER_SETS`) is never on the
  copy, and neither is a party record one of them names (a buyer, a
  co-applicant), that the buyer's tax deduction or the buyer's ledger names
  (`finance.tax.buyer_tds`, `finance.ledgers.customer_ledgers`), or that
  carries the role customer.
- **A shared record carries only what is in reach.** A unit, a party, a
  building is one record that several departments add their own facts to. The
  copy holds the record's own fields and the additions of functions in the
  grant's reach: a surveyor on Handover reads the unit and its possession, and
  none of its sale.
- **A report is cut by the same rule.** A section that names a field out of
  reach, a buyers' set, a department's addition out of reach, or a list of
  parties kept as it read one day, is left out of the copy whole. So is a
  frozen section that prints the name of a party the copy is not handed: a
  frozen row keeps a link as the name it read that day.
- **A report is written to within the same reach.** Somebody whose grant
  ticks Reports makes a report, adds sections and edits them. A function's
  report whose template reads a field out of their reach, and a section whose
  source does, are refused before anything is written (404). Every report
  route answers with the report as their copy holds it. Freezing a section
  (detach) and issuing a report are for the firm's own people (403), on the
  routes and in the chat: what is frozen is read off the whole file, and an
  issued report is signed.

A firm's own fields (Set up › Fields) and the rule rows it has verified are
read by anybody who can read; only a firm admin changes the first or verifies
the second.

### Who runs the deployment

Two things reach past a workspace and are therefore not any admin's:

- **Model spend** (`/api/telemetry`) is scoped to the caller's workspace. Every
  call is stamped with the workspace that made it, so one firm never reads
  another's bill.
- **The prompt registry** (`/api/prompts`) is one registry for the whole
  deployment. Any admin may read it; changing it needs an operator:

  ```bash
  REALYTICA_OPERATORS=ops@yourfirm.in,partner@yourfirm.in
  ```

  Unset, the owner of the *only* workspace on the deployment is the operator —
  which is what a local install and a single-firm deployment are, and neither
  should need configuration to edit a prompt. That rule stops the moment a
  second workspace appears: a shared deployment has no operator until somebody
  says who it is. Refusing an edit is recoverable; letting one firm rewrite
  another's agents is not.

- **Adding a firm** (`/api/operator/firms`) is for an address named in
  `REALYTICA_OPERATORS` and nobody else; the sole-owner rule above does not
  reach it. The first sign-in on an empty deployment makes the first firm;
  every other firm is made here, with its first owner invited by email:

  ```bash
  curl -X POST https://realytica.yourfirm.in/api/operator/firms \
    -H "authorization: Bearer <an operator's Google ID token>" \
    -H 'content-type: application/json' \
    -d '{"name":"Second Firm","ownerEmail":"owner@secondfirm.in"}'
  ```

  `GET /api/operator/firms` lists the firms with their people and projects.
  Anybody else gets a 404. The owner signs in with the invited address and
  lands in the new firm, which starts empty; an owner already in another firm
  is the same person in one more firm, though not with the phone they carry
  there: a phone in another firm may have been written there by somebody
  else, and they put theirs on in this one. Before the second firm is made,
  every project written before tenancy (one that names no firm) is given the
  first firm, and every project the index names is read first: if any cannot
  be read the firm is not made (`503`), so none is left naming no firm; from
  then on a record that names no firm is nobody's.

- **Putting a person in a firm** (`POST /api/operator/firms/:firmId/people`,
  `{"email","role","phone"?}`) adds somebody new or somebody already in
  another firm, with a role in this one; already in it, their role there
  changes, and the last owner cannot be demoted. A phone given is checked
  against the firm's other people, logged, and mailed to the person, as any
  change of a phone is. Left without one, none is carried over from another
  firm.

- **Moving a project** (`POST /api/operator/projects/:projectId/move`,
  `{"toFirm"}`) makes it the other firm's from the next request on. Its
  collaborator grants go with it; each holder becomes a collaborator in the
  new firm where they are not in it. A grant keeps a phone only where the
  person already has one in the new firm (that one); a phone written only in
  the old firm is taken off and named in the answer (`phonesTakenOff`).
  People on the project's team list who are not in the new firm stay on the
  list and are named in the answer and on the project's trail. What the
  project taught memory is retagged with the new firm. The grants and
  members are written first and the project second; a move not written puts
  back only the rows it touched and its own trail line. The move is on the
  trail, and both firms' Field Companion snapshots are sent again on the next
  run.

There is a page for all of this, **Firms** in the sidebar, shown only to an
address in `REALYTICA_OPERATORS`.

### One person, several firms

A Google address may be in several firms with a role in each: one
membership row per firm and address, the shape a single-firm store already
has, so nothing stored changes. Signing in claims every firm's invite to the
address. A request names the firm it acts in with the header
`x-realytica-firm: <firmId>`; the server takes it only from the person's own
firms and refuses any other with a 403 (and `x-realytica-firm-refused: 1`),
the same whether that firm exists or not. Without the header the person's
first firm (the first membership written for them) is used, which for
somebody in one firm is that firm.

The web app shows a **Firm** switcher in the sidebar to anybody in more than
one firm, keeps the choice in the browser, sends it on every request, and
forgets it on sign-out or when the server refuses it. Everything firm-scoped
reads the firm acting: projects, portfolio, my work, members, integrations,
law watch, report settings, devices, keys, webhooks and the Field Companion
card.

Three callers do not read the header. A **paired phone** acts in the firm it
was paired in; an **API key** in the firm that made it; **Field Companion**
in its link's firm, where a person in two firms is a separate member (`m:`
reference) on each firm's link and never sees the other firm's projects.

A phone is one person within a firm. The same person may carry the same
phone in several firms; nobody else may take it in a firm where it is held.

Agent memory is cross-project by design and workspace-scoped by enforcement: a
fact learned on one firm's file is never recalled into another firm's prompt.

---

## What the server actually checks

In this order, because it is the order an attacker tries:

1. **The algorithm is ours to state.** RS256, taken from our config and only
   matched against the token's. `alg: none` and the HS256 key-confusion trick
   are refused before anything else is read.
2. **The key must be one the issuer publishes**, fetched from the JWKS and
   cached. A `kid` we do not hold forces exactly one refresh — Google rotates
   keys, and an unknown kid is usually our cache being behind.
3. **The signature verifies.** Only then are the claims read at all; an
   unverified token's claims are attacker input.
4. **Expiry, not-before and issued-at**, with a minute of clock tolerance.
5. **Issuer and audience** must be the ones configured. A whole-value
   comparison, so `your-project-staging` does not pass as `your-project`.
6. **The email is verified** by the provider, unless
   `REALYTICA_AUTH_REQUIRE_VERIFIED_EMAIL=false`.

Then, separately, whether that identity has a membership here. A genuine Google
account nobody invited is a genuine Google account with no business on your
files.

Projects are scoped by workspace in Express's `param` handler, before any route
handler runs, so a route added later is scoped by construction. A project in
another workspace returns **404, not 403** — a 403 confirms the project exists,
which is the fact somebody probing is looking for.

---

## Phones: the site app

The site app never sees a Google sign-in. A signed-in person opens **People ›
The site app › Pair a phone**, which shows an 8-character code (and the same
code as a QR) valid for ten minutes and one use. The phone trades it at
`POST /api/devices/claim` for a token of its own, `rdt_…`, kept on the phone in
its secure store and on the server only as a SHA-256 hash.

Every call from the phone resolves the token to the person who paired it, as
the workspace knows them *now*: remove the person, or revoke the phone from
People, and the next call is a 401. A phone's token reaches only the site
routes — the projects list, a project's site view, the site log and its
photographs, milestone progress and alert reads — and anything else is a 403.
Department roles apply as they do on the web: logging from site needs a lead,
contributor or signer in Construction.

## Departments

Inside a project, what a person may do is decided per department. Their firm
role sets the default — owners and managers lead every department, staff
contribute, viewers read — and the project's team list says otherwise where it
needs to. Someone from outside the firm reaches only the departments given to
them; that is written as a project grant (the scopes whose checks those
departments hold, and the matching areas), so the response redaction described
above applies to them unchanged.

| | Edits the department's records | Decides |
|---|---|---|
| **Lead** | ✓ | ✓ |
| **Signer** | ✓ | ✓ |
| **Contributor** | ✓ | |
| **Viewer** | | |

In Finance › Budget the same two columns hold. A lead, contributor or signer
starts a Cost Report, fills its ledger, adds a contract or a bill, passes a
line and records a payment. Issuing a Cost Report or opening a revision of one, issuing or
withdrawing a bill's certificate, voiding a payment and removing a bill or a
contract need a lead or signer in Finance, and answer 403 for anybody else
(`allowed` in `routes/workspace.ts`).

What a person is told (`/api/tell`) is their own by address. Nobody reads,
marks or quiets for anybody else, whatever their role. Somebody working from a
grant is told only of a paper, request or action their own copy of the project
holds, and never of a checklist line. A viewer may quiet a project for
themselves; that is a personal setting.

The law and policy watch is the firm's own: a collaborator is refused every
route with 403. Changing the list and asking for a look need an admin.
Confirming or dismissing a change needs an admin or one of the firm's people
who leads a department on a project, and a lead may put actions only on
projects and departments they lead; a confirmation that names one they do not
lead is refused whole and nothing is written. A lead's decision stands for the
projects they lead only: the change waits for the rest until their leads decide
or an admin closes it, and a project decided once is refused a second decision,
an admin's included. The sidebar shows the entry to
everybody, and a collaborator who opens it reads the refusal.

An owner pack is issued or reopened by a lead or a signer of any department
the project runs, as a letter is approved, not by Finance alone as a Cost
Report is (`mayIssueOwnerPack`, `report-day.ts`).

### Who decides what a document states

Reading a document proposes values; a person decides where each one stands.
Accepting a value, setting it aside, reopening it, and picking one of two that
disagree are all decisions, and a decision is for **a lead or a signer of the
department the value belongs to**. A contributor files documents and records
what they find. They decide nothing that was read.

| What is decided | Whose it is |
|---|---|
| What a document states, on its own row | The department whose function holds the document. While no function holds it: a lead or signer of any department the project uses. |
| A value waiting on a check | The check's department |
| A value waiting on a field of a function's sheet, a dispute between two values, a situation, a field or section marked not applicable, a record taken off its list, a Due-soon line put off | A lead or signer of the function's department. On a shared record: a lead or signer of any department. |
| A value offered to the valuation, and which comparables count | Finance |
| Moving a document out of the function that holds it | The department that holds it now |
| Saying what kind of document a row is, once a value on it has been decided | The department that holds it |

The server checks this. What it checks, by the way a decision arrives:

| Way in | Routes, under `/projects/:id` |
|---|---|
| The document's row | `POST /evidence/:evidenceId/facts/review` |
| The check | `POST /proposals/:proposalId/fields`, `/proposals/:proposalId/accept`, `/proposals/:proposalId/set-aside`, `/checks/:checkId/fields/:key/pick` |
| The Value tab | `POST /value/accept`, `/value/set-aside`, `/comparables/decide` |
| The chat | An approval typed or pressed: `POST /chat`, `/chat/proposals/:proposalId/commit`, `/chat/proposals/:proposalId/reject`. The firm's own chat and a collaborator's. |
| A plan | A step that accepts, run from the chat |
| Where a document is held | `PUT /evidence/:evidenceId/workstream` and its `null`, "File … under …" in the chat, a card that files a document under a function, `POST /certified`, `POST /evidence/:evidenceId/document-type/confirm` and `/correct` |

Each route hands the shared function that does the deciding the caller's
standing (`decidesFor`), and that function refuses before anything changes.
Two routes also ask for themselves, because they write a correction onto a
card before the card is decided: `POST /proposals/:proposalId/accept` and
`POST /chat/proposals/:proposalId/commit` take a corrected value only from
somebody who may decide that card. Whatever the card, the correction belongs
to that one commit: where the commit is refused, fails, or leaves the card
waiting, the card is put back exactly as it was raised. And where a card
would file a document is the card's own, like the document it names, and
cannot be sent with an accept.

Handed nobody, a shared function takes the work for the server's own and
refuses nothing. A call that left the caller out would let anybody through,
so a test reads the source for one (`test/decide-gate.test.ts`). Every such
call in the API passes the caller in the code of the call, not in a comment or
a string and not as `undefined`; none of these functions is handed on under
another name; and the two calls in the shared package that pass nobody are
listed there, each with why nobody is asking.

What the rule does not cover. Each of these is as it was before the rule, and
each lets somebody without the role change what is decided or who decides it:

- **A document held only because a check lists it.** A document of no kind,
  with no function given to it, is held by the first check that lists it.
  Listing it on a check, or taking it off one, changes who holds it, and is
  not held to the rule for a move or written as one
  (`recordCheckResult` in `operations.ts`). So is the first reading of such a
  document: a row with no kind yet is named by the reading, and its kind then
  says who holds it.
- **Undo.** A person takes back their own chat message, and what it changed
  goes back as it was: a document it moved, a value it accepted or set aside.
  Nobody is asked for the role, at the time of the undo or for what it puts
  back (`undoTurn` in `chat-changes.ts`).
- **Marking a document's row.** Setting a row to rejected or superseded takes
  what was accepted on it out of force, and setting it back to received puts
  it back in force. Anybody who may write to the row may do either
  (`PATCH /evidence/:evidenceId`, `POST /evidence/status`).
- **Comparables other than deciding them.** One added by hand counts from the
  moment it is added, and changing a comparable's adjustments or weight needs
  no role (`POST /comparables`, `PATCH /comparables/:comparableId`).
- A value typed onto a check by hand (`PUT /checks/:checkId/fields`), and the
  valuation's own fields. It goes on the record under the name of whoever typed
  it, and settles nothing that was read.
- A card that is not a read value: a finding, a request, a DD to start, a
  result suggested for a check, a suggested answer on a questionnaire. And a
  card that writes what a document says about the project itself onto the
  project's own record, its survey number or its address. Anybody who may
  write accepts these.
- A card on a check, for a lead or signer from outside the firm. The cards are
  not on their copy of the project, so the write gate answers 404 before this
  rule is asked. They decide on the document's row and in the chat.

What follows from the rule:

- **A decision stops at the department's edge.** A Legal lead who accepts what
  a sale deed states records it on Legal's checks. A rate the same deed states
  stays waiting on Finance's check, for Finance. The other way round too:
  Finance accepting that rate on its own check does not accept it on Legal's
  document.
- **A check takes what the document was accepted as stating.** A figure
  corrected on the document, or the other reader's value kept there, is what
  another department's check records when its own lead accepts it, never the
  figure its card was raised with. A value set aside on the document is taken
  by no check from there until it is reopened, however the document is read
  afterwards. A figure the check's own lead types, on the check or on the card
  as they accept it, is theirs and is recorded as typed.
- **Moving a document is a decision too.** Which function holds a document
  says whose its values are, so whoever could move one could decide it. A lead
  of Engineering cannot take Finance's valuation report: not by filing it
  under Site, not by handing back to its own kind a document somebody gave to
  Finance, not by accepting a card that files it elsewhere, not by filing it
  as a signed report of their own, and not by saying it is another kind of
  document. A document no function holds yet is given its first home by
  anybody who may file. Between the design workstreams, which are one
  function, nothing has moved. Each of these moves is on the trail when it is
  made: from where, to where, by whom. The moves the rule does not cover are
  listed above, and are not written as moves.
- **A file never renames a row.** Putting a file on a row that already has a
  kind leaves the kind as it is, whatever the file reads as: by upload, in
  parts, from the chat, or by a plan that reads the filed documents. What the
  file reads as is kept beside the row's kind as an offer, and taking the
  offer is saying what the document is, which is held to the rule for a move.
  A row with no kind yet is named by the first reading put on it.
- **Saying what a document is can be a decision on its values.** A row's kind
  says which of its values stand. Once a value on the row has been accepted or
  set aside, confirming or correcting its kind takes a lead or signer of the
  department that holds it, even where the document would stay in the same
  function. Setting an offer aside renames nothing, and is anybody's.
- **Reading a document again undoes nobody's decision.** A value a person
  accepted or corrected stays in force. A value a person set aside stays set
  aside whatever is read afterwards: the same value read again brings nothing
  new, and a different value waits beside it as a new proposal. No number of
  files put on the row brings back what somebody set aside; only reopening it
  does, and that takes the role.
- **A collaborator is judged on the whole project.** Their chat runs on their
  copy, and a copy with Legal's checks taken out cannot say that Legal holds a
  document. Where a document is held, and where a check sits, are worked out on
  the real project. What their chat accepts is written on the real trail, and
  only that: a line is carried back where the record it names is on the real
  project.
- **A refusal is a 403 that names the department**, by the menu's word for it:
  *"Deciding what was read on this paper needs a lead or signer in Legal."* The
  caller can already see the document, so there is nothing a 404 would protect.
  Where the project's team list is why, because it gives somebody less than
  their firm role would, the refusal says so: *"On this project the team list
  makes you a viewer there."* The chat refuses nothing outright. It takes what
  the person may decide and says how many values wait, and for which
  department; a value is counted once, however many places it waits in.
- **Owners and managers lose nothing. Staff and collaborators do.** Staff
  contribute by default and a collaborator holds nothing by default, so either
  has to be made a lead or a signer of a department on the project's team list
  before they decide there.

Saying what a document is, where a reading only offered a kind, is for
anybody who may write while no function holds the document and nothing on it
has been decided. Where a function holds it and the kind would move it, or a
value on it has been decided, it is that department's. The values that kind of
document cannot carry are set aside with it only when the person may decide
the document. From anybody else they stay waiting, where nobody can accept
them, for somebody who may.

## Deploying behind this

- Serve over HTTPS. A bearer token on plain HTTP is a bearer token anybody on
  the path can copy.
- Set `REALYTICA_AUTH_BOOTSTRAP_EMAILS` **before** the first deploy, not after.
- The routes outside sign-in are `/api/health`, `POST /api/devices/claim`,
  `/api/cron`, `/api/outside/hooks/*` and `/api/v1`. The timed routes under
  `/api/cron` take only `CRON_SECRET`. The hooks check a provider's signature
  and do nothing without their secrets. `/api/v1` is behind an API key
  instead of a person's sign-in; a key is refused with 401 on every other
  route. Health reports the auth mode so the web app knows whether to show the
  door, and with it the version, how many projects the instance holds, which
  graph store answers and the upload limits; claim trades a pairing code for
  a phone's token, ten tries a minute per address.
- The token lives in `localStorage`, which is the accepted trade for a
  single-page app with no server session. It is short-lived — Google issues an
  hour — and a 401 anywhere drops it and returns you to sign-in.
