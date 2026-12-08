# AfterBadge — What the badge won't tell you

**A full-stack app for exploring vehicle complaints and recalls**

AfterBadge imports public U.S. National Highway Traffic Safety Administration
(NHTSA) records so you can compare cars and trace recurring symptoms back to
the reports that mention them. Built with React, TypeScript, FastAPI,
SQLAlchemy, and SQLite.

## What you can do

- **Garage:** Search by model year, make, and model, then import complaints and
  recalls. Reopen recently viewed vehicle reports without fetching them again.
- **Compare:** Compare two saved vehicles by reported components and recalls.
- **Problem groups:** Browse recurring symptoms and open the exact supporting
  complaint narratives and official NHTSA links. The phrase-based explorer
  works without an AI key.
- **Optional Gemini analysis:** Classify an individual complaint, compare
  versioned runs, and flag uncertain results. Reviewer corrections stay
  separate from the original output.
- **Automated tests:** Exercise imports, comparison, symptom grouping, and
  analysis history without calling Gemini.

An owner report is not proof of a defect. AfterBadge does not assign reliability
or safety ratings.

## Run on macOS

Requires Python 3.11+ and Node.js 20+. Open this directory in VS Code.

### Terminal 1 (backend)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pytest -q
uvicorn app.main:app --reload
```

Backend docs: http://127.0.0.1:8000/docs

### Terminal 2 (frontend)

```bash
cd frontend
npm ci
npm run dev
```

Open http://127.0.0.1:5173.

### Enable Gemini (optional)

Add `GEMINI_API_KEY=your_key_here` to the ignored `backend/.env` file and
start the backend with `AFTERBADGE_ENABLE_AI=true uvicorn app.main:app --reload`.
Garage, Compare, and the phrase-based problem groups do not need a key.
Use only public complaint text with Gemini and keep your API key and local
database out of Git.

## Data flow

```text
React frontend (App.tsx)
  -> GET /api/vehicles/{id}
  -> FastAPI (main.py)
  -> SQLAlchemy (service.py, models.py)
  -> Complaint narratives in SQLite
  -> patterns.py: explicit phrase rules + per-pattern ODI IDs
  -> UI symptom cards -> click to filter source complaint records
```

Problem groups are computed from stored complaint descriptions when a vehicle
is viewed. Saved AI runs and reviews use separate tables in the same database.
By default, running from `backend/` uses `backend/autoinsight.db`.

## API

- `GET /api/health`: health check
- `GET /api/vehicles`: imported vehicle list
- `GET /api/vehicles/{vehicle_id}`: vehicle details including `problem_patterns`
- `GET /api/compare?left_id=1&right_id=2`: side-by-side component comparisons
- `POST /api/vehicles/sync?make=ACURA&model=RDX&year=2012`: import/refresh NHTSA records (local development only)

Each `problem_patterns` entry includes the group name, distinct report count,
matching ODI IDs, a quoted phrase for each report, and up to three examples.
Open **Problem groups** to browse matches and follow links to the original
NHTSA complaints. A report can appear in multiple groups for different
symptoms. For example, a soft brake pedal and a pedal that sinks while braking
both fit **Brake pedal loses pressure**.

## Important limitations and safeguards

- This is not a vehicle safety rating, an actuarial failure probability, or
  a substitute for a mechanic's pre-purchase inspection.
- Complaint narratives are user-submitted and may include mistaken statements,
  duplicates of real-world events, or phrases used in a different context.
- The rule engine uses explicit phrases and may miss alternate wording or
  incorrectly match a phrase in a quotation or hypothetical description.
- A complaint can mention multiple components and match multiple patterns.
- No matching phrase **does not** mean a vehicle is problem-free.
- Model-level recall records do not say whether a particular VIN has an open
  recall. Check that using NHTSA's official VIN lookup.
- The POST sync endpoint is for local testing; authenticate or disable it
  before public hosting. It has no production rate-limiting or job scheduler.
- Avoid committing private .env files or local databases.

## Next SWE milestones

1. Add explicit phrase context and negation handling, better rule-coverage tests.
2. Persist structured group assignments with provenance and incremental refreshes.
3. Add pagination and full-text search over complaint narratives.
4. Introduce backend sync jobs, retries, metrics, and a CI workflow.

## Sources

- https://www.nhtsa.gov/nhtsa-datasets-and-apis
- https://api.nhtsa.gov/complaints/complaintsByVehicle?make=acura&model=rdx&modelYear=2012
- https://api.nhtsa.gov/recalls/recallsByVehicle?make=acura&model=rdx&modelYear=2012

AfterBadge is not affiliated with NHTSA.


## AI complaint test cases

[The labeled test set](backend/tests/fixtures/complaint_cases.json) has five
made-up complaints and five excerpts from public NHTSA reports. Each case
lists the expected symptoms, quotes, and parts. The real cases include links
to the source and preserve the original NHTSA tags.

The analysis API returns `reported_components` from NHTSA and a separate
`component` for each AI-found symptom. The AI uses `unknown` when the report
does not point to a part. The labels describe what the owner reported.

Run `python -m pytest -q` from `backend/` to check the test cases and the
API response without calling Gemini. The tests check how the app handles
the labeled examples. They do not measure Gemini's accuracy.


### Saved AI runs

Open a complaint and select **Analyze with AI** to save a classification or reuse
the latest result that matches the complaint and configuration. Select **Run
history** to see past results without calling Gemini, **Run again** to save a
fresh result, and **Compare with** to put two runs side by side. Each run keeps
the original complaint, NHTSA tags, model, prompt, allowed labels, and reported
symptoms at the time of analysis. Previous in-memory results are not recoverable.

Runs are stored in the existing database. The backend creates the missing tables at
startup without replacing existing records. Analysis and its history are for
the local app; do not expose the API publicly without access controls.


### Review an AI result

In a saved run, open **Human review** to correct a label or flag a missed symptom.
Copy a quote from the original complaint. Reviews stay with that run and never
overwrite Gemini's output or the original report.

**Needs review** appears when Gemini flags a result as uncertain or the report
does not clearly identify a part. It is not a measured accuracy score. The
labeled cases test that unclear parts get flagged and clear examples do not
get flagged merely for differing from NHTSA's original component tags.
