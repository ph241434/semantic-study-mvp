# Semantic Study

Semantic Study is a local-first study app. You write notes the way you normally would, and the concepts in them become linked pages of their own, filed in simple folders by what they connect to. From there, the same notes and concepts can be seen in different visual forms and practised with different learning modes.

## Project Statement

**The goal is a bare-bones, simple structure** — a journal, folders, and concept pages, with as few popups and controls as possible — that carries:

1. **Different visual representations of notes.** The same material can be read as a written note, a concept page, or a flowchart of steps, and more views can be added on the same data.
2. **An interaction system between notes and the concepts in them.** Writing `[[Heap]]` or `/link` in a note links a concept; `/new` and `/add` send lines into concept pages; lines like `/question: …` or `/uses: [[Heap]]` give a concept attributes and connections, named by whoever writes them. A concept's page shows every note, page and step that mentions it, and new concepts are filed near the ones they connect to.
3. **Learning devices for systems and processes.** Once notes, concepts and their relationships are in place, the app turns them into ways of learning a system or process intuitively, through separate learning-method modes. The first is recall: testing yourself on the attributes you chose for your concepts, and on the steps of a flowchart.

Everything else is kept out of the way: plain indicators, no glow or motion, and nothing on screen that doesn't do something.

## Current Path

Where the project is now, in the order things were built:

- **Journal first.** The app opens on today's note. Notes are plain lines (`- ` makes a bullet), named by the date and time they were started (`11/5/2026 09:12`), and listed by date: the time and the note's first line, or the name you give it.
- **Notes per subject.** A note is meant to be about one subject rather than a whole day. Notes stay in the Journal; Files holds only the concepts pulled out of them, filed by what they connect to.
- **Concepts made inline.** `/new` (or a new name in `[[ ]]`) only needs a name. Tab goes through the attributes the notebook's owner chose (Settings › Attributes), a line to add any other, and notes; Create makes its page in the folder it names. At rest it shows only what's filled in; `/add` makes a + line that adds to an existing concept. Moving on sends them too, with a notice and Ctrl+Z, no popup.
- **Concept pages** read like journal notes: the name, then plain lines and attributes. No attribute is built in: `/anything: …` records something under a name of your own, and one that links a concept connects the two. Below: where it came from, what other concepts say about it, and every note, page and step that mentions it.
- **One `/` menu** for every command, and **Settings › Commands and shortcuts** lists them all with the keyboard shortcuts.
- **Flowcharts written as text.** `/flowchart Name` in a note or on a concept page, with its steps on the lines under it, builds a flowchart and draws it right there; a step can open a more detailed flowchart (the lines under it) and link to concepts. The text is the only way to edit one, and a concept its steps link lists it under Mentioned in as its text and its drawing.
- **Memory recall** (optional, in Settings) is the first learning mode. For concepts, you choose which attributes it asks about: it shows a concept's name and those attributes, you check each answer and grade it Again, Hard, Good or Easy, each showing when it would be asked again. For flowcharts, it hides the steps you've gone longest without seeing. Up to ten due concepts are offered at a time. Recall › Dashboard reports how concept reviews have gone: what's due, the grades over the last 30 days, 3 months or year, and how each attribute and concept is remembered, the hardest first.
- **Dark and light** versions, chosen in Settings.
- **Notebooks** keep separate sets of notes and files; a demo notebook ("a year of study") shows the app as someone would use it over months.

## Next

- More visual representations built from the same notes and concepts.
- Richer interaction between a note and the concepts in it.
- Learning-method modes beyond recall, each aimed at understanding how a system or process works rather than memorising facts.

## How It's Organized

```text
Journal   = every note, by date (your rough drafts, one per subject)
Files     = folders of concept pages, and nothing else
Concepts  = shared pages linked from notes, pages and flowchart steps, with attributes and connections you name
Modes     = ways of learning from all of the above (recall today; more to come)
```

`KnowledgeEntry` rows make up the folder tree; a concept file points at a `Concept` rather than copying it, so one concept can appear in many places. `Note` rows hold the journal; `Flowchart`, `FlowNode` and `FlowEdge` hold processes; `Relationship` rows connect concepts and are kept in step with the attribute lines that link a concept (`/uses: [[Heap]]`) on concept pages. `ConceptAnswerMemory` and `FlowNodeMemory` rows hold when each concept answer and flowchart step was last recalled; `ConceptAnswerReview` keeps every grade given, which the dashboard is counted from.

## Project Structure

```text
semantic-study-mvp/
├── backend/            FastAPI + SQLAlchemy + SQLite
│   ├── app/
│   │   ├── routers/            notes, journal, concepts, knowledge, flowcharts, vaults, workspace, …
│   │   ├── flowchart_text.py   flowcharts built from /flowchart lines in notes and on concept pages
│   │   ├── promote_service.py  sending ◇ / + lines into concepts, filing concepts
│   │   ├── concept_service.py  concept pages, attributes, relationships
│   │   ├── recall_service.py   recall: what is due, grades and intervals
│   │   ├── recall_report.py    the recall dashboard's figures
│   │   ├── migrations.py       small additive upgrades, each backing the database up first
│   │   └── demo_data.py        the demo notebook (python -m app.demo_data)
│   └── tests/
├── frontend/           React + TypeScript + Vite
│   └── src/
│       ├── pages/FlowchartPage.tsx   the workspace: sidebar, notes, concept pages, flowcharts
│       ├── notes/                    the note editor, / menu, concept links, maths
│       ├── flowchart/                sidebar (Journal / Files) and flowchart canvas
│       ├── concepts/                 concept pages, their recall test and its dashboard
│       └── workspace/                settings, help, search, trash, undo
└── README.md
```

## Tech Stack

### Frontend

- React
- TypeScript
- Vite
- React Flow (`@xyflow/react`)
- `d3-force`
- Vitest
- Testing Library

### Backend

- Python
- FastAPI
- SQLAlchemy
- SQLite
- pytest

## Requirements

- Python 3.12+
- Node.js 20+
- npm (included with Node.js), or pnpm 9+

The application runs locally and does not require Docker, authentication, cloud services, or an external database.

## Start an Already Set Up Project (Windows)

From the project root in PowerShell:

```powershell
.\start-local.ps1
```

This uses the installed `backend/.venv` and `frontend/node_modules`, starts both servers on `127.0.0.1`, and verifies that they respond. It never installs dependencies. Open [the app](http://127.0.0.1:5173/); the API health check is [here](http://127.0.0.1:8000/health). Logs from this command go in the ignored `.runtime` folder. Running it again reuses this project's servers; an occupied port belonging to another process produces an error instead of silently choosing a different port.

The servers must be started again after Windows restarts. Use `.\start-local.ps1 -CheckOnly` to check existing services without starting anything. For development with automatic backend reloading, use the separate terminal commands below instead. Restart the backend after changing Python files when using the startup script.

## Backend Setup

From the project root:

```powershell
cd .\backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Start the API:

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

The backend creates the SQLite database automatically. Upgrades to an existing database are additive and back it up first.

## Frontend Setup

Open a second terminal:

```powershell
cd .\frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Then open:

```text
http://127.0.0.1:5173
```

The frontend connects to:

```text
http://127.0.0.1:8000
```

by default.

A different backend URL can be supplied with:

```text
VITE_API_BASE_URL
```

## Main API Endpoints

### Knowledge navigation

```text
GET /knowledge
```

Returns the filesystem entries used by the knowledge browser.

### Semantic graph

```text
GET /graph/{concept_id}?depth=1
```

Returns the selected concept, visible neighboring concepts, and relationships among the visible nodes.

### Concepts

```text
GET    /concepts
POST   /concepts
GET    /concepts/{id}
PATCH  /concepts/{id}
DELETE /concepts/{id}
```

### Relationships

```text
GET    /relationships
POST   /relationships
PATCH  /relationships/{id}
DELETE /relationships/{id}
```

The backend also has notes (`/notes`, `/journal/today`, `/notes/{id}/promote`), flowcharts, recall (`/recall/…`, with its report at `/recall/dashboard`), notebooks (`/vaults`), search, trash and undo (`/workspace/…`) APIs. Earlier study, question and graph APIs remain from the first prototype.

## Demo Notebook

A separate notebook, "Demo notebook · a year of study", shows the app as someone would use it: about a year of journal notes, subject notes, concept pages, flowcharts written as text and recall history. Rebuild it (it only ever touches the demo notebook) from `backend`:

```powershell
.\.venv\Scripts\python.exe -m app.demo_data
```

## Testing

Backend:

```powershell
cd .\backend
.\.venv\Scripts\python.exe -m pytest
```

Frontend:

```powershell
cd .\frontend
pnpm test
```

Production frontend build:

```powershell
cd .\frontend
pnpm build
```
