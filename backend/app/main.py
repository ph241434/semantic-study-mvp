import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .database import SessionLocal, init_db
from .routers import (
    concepts,
    dashboard,
    flowcharts,
    graph,
    graph_views,
    journal,
    seen,
    knowledge,
    notes,
    vaults,
    questions,
    recall,
    relationships,
    search,
    study,
    workspace,
)
from .seed import seed_database


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if os.getenv("SEMANTIC_STUDY_SKIP_STARTUP") != "1":
        init_db()
        db = SessionLocal()
        try:
            seed_database(db)
        finally:
            db.close()
    yield


app = FastAPI(
    title="Semantic Study",
    description="A local-first semantic knowledge graph with active recall and mastery tracking.",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5174",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Workspace-Action", "X-Workspace-Label", "X-Workspace-Changes", "X-Workspace-Notice"],
)


@app.middleware("http")
async def workspace_metadata(request, call_next):
    from urllib.parse import quote
    import json
    from .workspace_service import current_request

    from .database import current_vault

    token = current_request.set(request)
    raw_vault = request.headers.get("X-Vault", "")
    vault_token = current_vault.set(int(raw_vault) if raw_vault.isdigit() and int(raw_vault) > 0 else 1)
    try:
        response = await call_next(request)
        metadata = getattr(request.state, "workspace_action", None)
        if metadata and response.status_code < 400:
            action_id, label, changes = metadata
            response.headers["X-Workspace-Action"] = str(action_id)
            response.headers["X-Workspace-Label"] = quote(label)
            response.headers["X-Workspace-Changes"] = json.dumps(changes)
        notice = getattr(request.state, "workspace_notice", None)
        if notice and response.status_code < 400:
            response.headers["X-Workspace-Notice"] = quote(notice)
        return response
    finally:
        current_vault.reset(vault_token)
        current_request.reset(token)

app.include_router(concepts.router)
app.include_router(relationships.router)
app.include_router(graph.router)
app.include_router(graph_views.router)
app.include_router(flowcharts.router)
app.include_router(knowledge.router)
app.include_router(journal.router)
app.include_router(seen.router)
app.include_router(notes.router)
app.include_router(vaults.router)
app.include_router(questions.router)
app.include_router(study.router)
app.include_router(recall.router)
app.include_router(workspace.router)
app.include_router(dashboard.router)
app.include_router(search.router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
