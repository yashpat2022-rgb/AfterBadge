# AfterBadge

I built AfterBadge because I wanted a better way to see what people were actually reporting about a car. If I'm comparing two cars, I'd rather see what keeps coming up and read a few of the original complaints than just look at a reliability score.

It pulls public complaints and recalls from the National Highway Traffic Safety Administration (NHTSA). I used React and TypeScript for the frontend and Python, FastAPI, SQLAlchemy, and SQLite for the backend.

## what you can do

- **Garage:** Pick a year, make, and model to load its complaints and recalls. Once the car is saved, you can open its report again without importing it again.
- **Compare:** Pick two saved cars and see their recalls and most reported parts side by side.
- **Problem groups:** See complaints that describe the same thing, even if the wording is a little different. A soft brake pedal and a pedal that sinks while braking can both show up under **Brake pedal loses pressure**. Click a group to read the complaints it matched.
- **AI analysis:** Open a complaint and use Gemini to pull out the symptoms and the parts the owner mentioned. This part is optional. The rest of the app works without an API key.

## how to run it on macOS

You'll need Python 3.11 or newer and Node.js 20 or newer. Open the project in VS Code and use two terminals.

### Launch the whole demo on a Mac

Once you have installed the dependencies below, double-click **Start AfterBadge.command** in the project folder. Leave the window open while using [AfterBadge](http://127.0.0.1:5174/). Press Control+C to stop the processes the launcher started.

The launcher starts the Garage on port 8000, NHTSA lookups on 8001 and Gemini on 8002. All three use the same database. Gemini needs a key in the backend environment or its private .env file. Live searches and new analyses need network access to their respective providers. The service checks only test local configuration and availability. Saved reports, run history and corrections use the Garage directly.

For development with a single API instead, use the two terminals below and leave VITE_SEPARATE_LOOKUP unset.

### Terminal 1: backend

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pytest -q
uvicorn app.main:app --reload
```

The API docs are at http://127.0.0.1:8000/docs.

### Terminal 2: frontend

```bash
cd frontend
npm ci
npm run dev
```

Open http://127.0.0.1:5173.

### if you want to use Gemini

Put `GEMINI_API_KEY=your_key_here` in `backend/.env`. Then start the backend with this instead:

```bash
AFTERBADGE_ENABLE_AI=true uvicorn app.main:app --reload
```

Keep your key and local database out of Git. Only send public complaint text to Gemini.

## how it works

When you import a car, the backend pulls its complaints and recalls from NHTSA, cleans up the records, and saves them in SQLite with their original IDs. When you open a report, the app looks for specific phrases in the saved complaints. A group shows the number of matching reports, a quote from each match, and links back to the originals. A single complaint can show up in more than one group.

For Gemini, I kept the original NHTSA tags separate from the parts the AI identifies. If a complaint doesn't clearly point to a part, the AI can label it `unknown`. The app can also show **Needs review** when the result is uncertain. That label isn't an accuracy score.

- **Analyze with AI** saves a result or reuses one if the complaint and settings haven't changed.
- **Run history** lets you open past results without calling Gemini. Use **Run again** for a fresh result and **Compare with** to see two runs side by side.
- **Review this run** lets you fix a label or flag a symptom that was missed. You add a quote from the complaint so someone else can see why. The review gets saved separately, so the original AI output stays there.

Each AI run keeps the complaint, NHTSA tags, prompt, model, allowed labels, and results from when it ran. SQLite is at `backend/autoinsight.db` by default. The backend adds the tables it needs without replacing existing records. Older results that were only held in memory won't show up in the new history.

## a few API routes

| Route | What it does |
| --- | --- |
| `GET /api/health` | Checks if the backend is running |
| `GET /api/vehicles` | Lists the cars already imported |
| `GET /api/vehicles/{vehicle_id}` | Gets a vehicle report, including `problem_patterns` |
| `GET /api/compare?left_id=1&right_id=2` | Compares two saved vehicles |
| `POST /api/vehicles/sync?make=ACURA&model=RDX&year=2012` | Imports or refreshes a car's records. For local development only |

## tests and things to keep in mind

Run `python -m pytest -q` from `backend/`. The [labeled complaint examples](backend/tests/fixtures/complaint_cases.json) include five made-up cases and five excerpts from public reports. The tests check how the app handles the examples and saves results without needing Gemini. They don't tell you how accurate Gemini is in general.

These are reports from owners, so they can be wrong or describe the same issue more than once. The rules can miss a phrase or match it out of context. Finding no matches doesn't mean the car has no problems. For an open recall on a specific car, check its VIN with NHTSA. I'd still get a used car inspected before buying it.

The import and AI routes are meant for a local setup. Add access controls before exposing the API publicly.

## what I want to work on next

I want the phrase matching to handle more ways people describe the same issue, including when they say something *didn't* happen. I'd also like to save how problem groups were built, make the full complaints easier to search, and make large imports easier to run and retry.

## where the data comes from

- [NHTSA datasets and APIs](https://www.nhtsa.gov/nhtsa-datasets-and-apis)
- [Example complaints: 2012 Acura RDX](https://api.nhtsa.gov/complaints/complaintsByVehicle?make=acura&model=rdx&modelYear=2012)
- [Example recalls: 2012 Acura RDX](https://api.nhtsa.gov/recalls/recallsByVehicle?make=acura&model=rdx&modelYear=2012)

AfterBadge is my own project and isn't affiliated with NHTSA.

## Report tools

Open a saved car and choose **Problem groups** for the mileage breakdown. Select a range to see the original complaints. The app looks for explicit mileage in the text and skips conflicting readings. These are mentions, not verified failure mileages. Search complaints by words, part labels or ODI number. Compare uses each car’s own complaint count as the denominator.

**Copy summary link** creates a snapshot of totals, top groups, categories, mileage bands and sample public record IDs. It leaves out full complaints, reviews and AI history. Anyone with the link can read or edit its values. Check NHTSA for current records. **Save PDF** opens the browser print dialog. Choose Save as PDF.

## Check predictions

From backend with the project environment active, run `python evaluate.py --live` to send the ten labeled fixture texts to Gemini. This uses API quota. The command prints expected and predicted labels, exact matches, part precision and recall. Repeated labels count separately. A different name for the same symptom fails the strict name check. Review the quotes before interpreting the results.

From the project root with Node 22.18+ run `node --test frontend/tests/*.mjs` to test the report tools. From backend, `python -m pytest -q` tests the API and scoring without a Gemini key.
