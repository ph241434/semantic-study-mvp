export const VAULT_STORAGE_KEY = 'semanticStudy.vault';

/** The vault this browser works in; every request sends it as X-Vault. Vault 1 always exists. */
export function currentVaultId(): number {
  try {
    const value = Number(localStorage.getItem(VAULT_STORAGE_KEY));
    return Number.isInteger(value) && value > 0 ? value : 1;
  } catch {
    return 1;
  }
}

/** Switching reloads the app, so lists, the open item and undo history all start clean in the new vault. */
export function switchVault(vaultId: number, reload: () => void = () => window.location.reload()) {
  try { localStorage.setItem(VAULT_STORAGE_KEY, String(vaultId)); } catch { /* Without storage the app stays in vault 1. */ }
  reload();
}
