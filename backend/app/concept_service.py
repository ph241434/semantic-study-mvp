"""Concept pages: a concept's outline is the source of truth for its description and outgoing relationships.

A line like ``name:: value`` is an attribute, and every name is the user's own: none is built in or required. One whose
value links concepts is also a relationship.

A bullet like ``uses:: [[c:12]] — to pick the closest node`` is a relationship of type USES to concept 12 with that
explanation. Saving a concept's page makes its outgoing relationships match those bullets; the legacy relationship
endpoints write the other way, so both always agree.
"""

import re
import uuid

from sqlalchemy.orm import Session

from . import models, schemas
from .note_service import CONCEPT_LINK, blocks_plain_text, require_base


ATTRIBUTE_NAME = re.compile(r"[^\W\d_][\w '’?-]{0,59}")
RELATION = re.compile(r"^\s*([^\W\d_][\w '’?-]{0,59}?)\s*::(.*)$", re.S)
# "type:: algorithm", from when kinds were a fixed list. It is an attribute like any other now; one of the old kinds is
# still copied to concept_type, which nothing shows.
KIND = re.compile(r"^\s*type::\s*([a-z]+)\s*$", re.I)


def flowchart_name(text: str) -> str | None:
    from .flowchart_text import flowchart_name as name

    return name(text)
BOLD = re.compile(r"\*\*(.+?)\*\*")
ITALIC = re.compile(r"\*(.+?)\*")


def new_block_id() -> str:
    return f"s{uuid.uuid4().hex[:12]}"


def block(text: str, depth: int = 0) -> dict:
    """A line of a concept page: plain text, like the journal's lines."""
    return {"id": new_block_id(), "text": text, "depth": depth, "collapsed": False, "style": "text"}


def kind_of(text: str) -> str | None:
    """The concept type a "type:: algorithm" line sets, or None for any other line."""
    match = KIND.match(text or "")
    word = match.group(1).lower() if match else None
    return word if word in schemas.CONCEPT_TYPES else None


def relation_label(relationship_type: str) -> str:
    return relationship_type.lower().replace("_", " ")


def relation_text(relationship_type: str, target_id: int, description: str = "") -> str:
    text = f"{relation_label(relationship_type)}:: [[c:{target_id}]]"
    return f"{text} — {description.strip()}" if description.strip() else text


def parse_relation(text: str) -> tuple[str, list[int], str] | None:
    """(RELATIONSHIP_TYPE, target ids, explanation) for a relation bullet, or None for an ordinary bullet."""
    match = RELATION.match(text)
    if not match or match.group(1).strip().lower() == "flowchart":
        return None
    rest = match.group(2)
    targets = [int(value) for value in CONCEPT_LINK.findall(rest)]
    if not targets:
        return None
    explanation = CONCEPT_LINK.sub("", rest).strip().lstrip(",;:—–- ").strip()
    explanation = re.sub(r"^(?:[,;\s]|and\b)+", "", explanation).strip()
    return schemas.normalize_relationship_type(match.group(1)), targets, explanation


def parse_attribute(text: str) -> tuple[str, str] | None:
    """(name, value) of an attribute line "name:: value", or None for any other line ("std::vector" isn't one)."""
    match = RELATION.match(text or "")
    if not match or match.group(1).strip().lower() == "flowchart":
        return None
    rest = match.group(2)
    return (match.group(1).strip(), rest.strip()) if not rest or rest[0].isspace() or rest.startswith("[[") else None


def page_attributes(blocks: list[dict]) -> list[dict]:
    """Every attribute on a page, in order, as stored (links by id). The lines under a flowchart are its steps."""
    found, chart_depth = [], None
    for item in blocks or []:
        depth, line = item.get("depth", 0), item.get("text", "")
        if chart_depth is not None and depth > chart_depth:
            continue
        chart_depth = depth if flowchart_name(line) is not None else None
        attribute = parse_attribute(line)
        if attribute:
            found.append({"label": attribute[0].replace("_", " "), "value": attribute[1][:400]})
    return found


def derived_description(db: Session, blocks: list[dict]) -> str:
    """What a list or search shows for the concept, as plain text: the first top-level line that is ordinary writing,
    or else the first attribute with something written in it (whichever that is; no name is special)."""
    plain_text = lambda item: ITALIC.sub(r"\1", BOLD.sub(r"\1", blocks_plain_text(db, [item]))).strip()  # noqa: E731
    top = [item for item in blocks if item.get("depth", 0) == 0 and item.get("text", "").strip() and flowchart_name(item["text"]) is None]
    for item in top:
        if parse_attribute(item["text"]) is None:
            return plain_text(item)
    for item in top:
        _name, value = parse_attribute(item["text"])
        if CONCEPT_LINK.sub("", value).strip(" ,;"):
            return plain_text({**item, "text": value})
    return ""


def sync_relationships(db: Session, concept: models.Concept) -> None:
    """Make the concept's outgoing relationships match its relation bullets, keeping rows (and their review data)
    whose type and target are unchanged."""
    desired: dict[tuple[str, int], str] = {}
    for item in concept.blocks or []:
        parsed = parse_relation(item.get("text", ""))
        if parsed is None:
            continue
        relationship_type, targets, explanation = parsed
        for target in targets:
            if target != concept.id:
                desired.setdefault((relationship_type, target), explanation)
    if desired:
        existing_targets = {row.id for row in db.query(models.Concept.id).filter(models.Concept.id.in_({target for _, target in desired}))}
        desired = {key: value for key, value in desired.items() if key[1] in existing_targets}

    kept: set[tuple[str, int]] = set()
    for row in db.query(models.Relationship).filter(models.Relationship.source_concept_id == concept.id).order_by(models.Relationship.id):
        key = (row.relationship_type, row.target_concept_id)
        if key in desired and key not in kept:
            kept.add(key)
            if row.description != desired[key]:
                row.description = desired[key]
        else:
            db.delete(row)
    for (relationship_type, target), explanation in desired.items():
        if (relationship_type, target) not in kept:
            db.add(models.Relationship(source_concept_id=concept.id, target_concept_id=target, relationship_type=relationship_type, description=explanation))


def apply_page(db: Session, concept: models.Concept, blocks: list[dict]) -> None:
    """Saves a concept's outline and everything derived from it."""
    concept.blocks = blocks
    concept.description = derived_description(db, blocks)
    kinds = [kind for kind in (kind_of(item.get("text", "")) for item in blocks) if kind]
    if kinds:
        concept.concept_type = kinds[-1]
    sync_relationships(db, concept)
    # A /flowchart block on the page builds its flowchart.
    from .flowchart_text import sync_flowcharts

    db.flush()
    sync_flowcharts(db, concept)
    db.flush()


class ConceptConflict(ValueError):
    """The name is already used by another concept (possibly in Trash)."""


def _require_unique_name(db: Session, name: str) -> None:
    """A name is taken only by a concept you still have, not by one in Trash (an undone creation goes there too)."""
    if db.query(models.Concept).filter(models.Concept.name == name).first() is not None:
        raise ConceptConflict("A concept with that name already exists")


def create_concept(db: Session, payload: schemas.WorkspaceConceptCreate) -> models.Concept:
    """A concept created by citing it: its page starts with the optional one-liner and first relationship."""
    _require_unique_name(db, payload.name)
    blocks = [item.model_dump() for item in payload.blocks]
    if not blocks and payload.description.strip():
        blocks = [block(payload.description.strip())]
    if not payload.blocks and payload.relation is not None:
        if db.query(models.Concept).filter(models.Concept.id == payload.relation.target_id).first() is None:
            raise ValueError("The related concept does not exist")
        blocks.append(block(relation_text(payload.relation.type, payload.relation.target_id)))
    concept = models.Concept(name=payload.name, concept_type=payload.concept_type, description="", blocks=[])
    db.add(concept)
    db.flush()
    apply_page(db, concept, blocks)
    return concept


def update_concept(db: Session, concept: models.Concept, payload: schemas.WorkspaceConceptUpdate) -> models.Concept:
    if payload.name is not None and payload.name != concept.name:
        from .workspace_service import rename_concept

        rename_concept(db, concept.id, payload.name)
    if payload.concept_type is not None:
        concept.concept_type = payload.concept_type
    if payload.blocks is not None:
        blocks = [item.model_dump() for item in payload.blocks]
        require_base(concept.blocks, blocks, payload.base)
        apply_page(db, concept, blocks)
    db.flush()
    return concept


def page_blocks(description: str | None, relationships: list[tuple[str, int, str | None]]) -> list[dict]:
    """The starting outline for a concept that predates concept pages: its description, then one bullet per
    (relationship_type, target id, explanation), in the given order."""
    blocks = [block(description.strip())] if (description or "").strip() else []
    for relationship_type, target_id, explanation in relationships:
        blocks.append(block(relation_text(relationship_type, target_id, explanation or "")))
    return blocks


def page_from_record(concept: models.Concept, relationships: list[models.Relationship]) -> list[dict]:
    ordered = sorted(relationships, key=lambda item: item.id or 0)
    return page_blocks(concept.description, [(row.relationship_type, row.target_concept_id, row.description) for row in ordered])


def backfill_pages(db: Session) -> int:
    """Gives every concept without a page one built from its description and relationships. Returns how many."""
    concepts = db.query(models.Concept).execution_options(include_deleted=True, all_vaults=True).all()
    relationships = db.query(models.Relationship).execution_options(include_deleted=True, all_vaults=True).all()
    by_source: dict[int, list[models.Relationship]] = {}
    for row in relationships:
        by_source.setdefault(row.source_concept_id, []).append(row)
    converted = 0
    for concept in concepts:
        if concept.blocks:
            continue
        blocks = page_from_record(concept, by_source.get(concept.id, []))
        if blocks:
            concept.blocks = blocks
            converted += 1
    if converted:
        db.commit()
    return converted


# --- the other direction: legacy relationship writes keep the source concept's page in agreement ------------------


def _bullet_links(text: str, relationship_type: str, target_id: int) -> bool:
    parsed = parse_relation(text)
    return parsed is not None and parsed[0] == relationship_type and target_id in parsed[1]


def add_relation_bullet(concept: models.Concept, relationship_type: str, target_id: int, description: str = "") -> None:
    blocks = list(concept.blocks or [])
    if any(_bullet_links(item.get("text", ""), relationship_type, target_id) for item in blocks):
        return
    blocks.append(block(relation_text(relationship_type, target_id, description)))
    concept.blocks = blocks


def remove_relation_bullet(concept: models.Concept, relationship_type: str, target_id: int) -> None:
    """Drops the link from its relation bullet; a bullet left without links is removed."""
    blocks = []
    token = f"[[c:{target_id}]]"
    for item in concept.blocks or []:
        if not _bullet_links(item.get("text", ""), relationship_type, target_id):
            blocks.append(dict(item))
            continue
        parsed = parse_relation(item["text"])
        if parsed and len(parsed[1]) > 1:
            blocks.append({**item, "text": re.sub(r"\s*,?\s*" + re.escape(token), "", item["text"], count=1)})
    previous = -1
    for item in blocks:
        item["depth"] = max(0, min(item.get("depth", 0), previous + 1))
        previous = item["depth"]
    concept.blocks = blocks


def describe_relation_bullet(concept: models.Concept, relationship_type: str, target_id: int, description: str) -> None:
    """Updates the explanation on a single-link relation bullet."""
    blocks = []
    for item in concept.blocks or []:
        parsed = parse_relation(item.get("text", ""))
        if parsed and parsed[0] == relationship_type and parsed[1] == [target_id]:
            item = {**item, "text": relation_text(relationship_type, target_id, description)}
        blocks.append(item)
    concept.blocks = blocks


def set_description_bullet(db: Session, concept: models.Concept, description: str) -> None:
    """A legacy description edit rewrites the bullet the description is derived from (or adds one first)."""
    blocks = list(concept.blocks or [])
    for index, item in enumerate(blocks):
        if item.get("depth", 0) == 0 and item.get("text", "").strip() and parse_attribute(item["text"]) is None:
            if description.strip():
                blocks[index] = {**item, "text": description.strip()}
            else:
                blocks.pop(index)
            break
    else:
        if description.strip():
            blocks.insert(0, block(description.strip()))
    concept.blocks = blocks
    concept.description = derived_description(db, blocks)
