from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from .. import models
from ..database import get_db


router = APIRouter(prefix="/vaults", tags=["vaults"])

CONTENT = (models.KnowledgeEntry, models.Flowchart, models.Note, models.Concept)


class VaultName(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=140)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value


class VaultRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    sort_order: int


def vaults(db: Session) -> list[models.Vault]:
    """Every vault (shown as a notebook), creating the first one ("My notebook") when there are none yet."""
    rows = db.query(models.Vault).order_by(models.Vault.sort_order, models.Vault.id).all()
    if not rows:
        db.add(models.Vault(id=1, name="My notebook", sort_order=0))
        db.commit()
        rows = db.query(models.Vault).all()
    return rows


def _vault_or_404(db: Session, vault_id: int) -> models.Vault:
    vault = db.get(models.Vault, vault_id)
    if vault is None:
        raise HTTPException(404, "Notebook not found")
    return vault


@router.get("", response_model=list[VaultRead])
def get_vaults(db: Session = Depends(get_db)):
    return vaults(db)


@router.post("", response_model=VaultRead, status_code=status.HTTP_201_CREATED)
def post_vault(payload: VaultName, db: Session = Depends(get_db)):
    existing = vaults(db)
    vault = models.Vault(name=payload.name, sort_order=max(item.sort_order for item in existing) + 1)
    db.add(vault)
    db.commit()
    db.refresh(vault)
    return vault


@router.patch("/{vault_id}", response_model=VaultRead)
def patch_vault(vault_id: int, payload: VaultName, db: Session = Depends(get_db)):
    vault = _vault_or_404(db, vault_id)
    vault.name = payload.name
    db.commit()
    db.refresh(vault)
    return vault


@router.delete("/{vault_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_vault(vault_id: int, db: Session = Depends(get_db)):
    """Only an empty vault can be deleted (Trash counts as content), and never the last one."""
    vault = _vault_or_404(db, vault_id)
    if vault_id == 1 or len(vaults(db)) <= 1:
        # Vault 1 is where requests without a vault land, so it always exists.
        raise HTTPException(409, "The first notebook cannot be deleted")
    for model in CONTENT:
        if db.query(model).execution_options(include_deleted=True, all_vaults=True).filter(model.vault_id == vault_id).first() is not None:
            raise HTTPException(409, "Only an empty notebook can be deleted. Move or delete what is in it first.")
    db.delete(vault)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
