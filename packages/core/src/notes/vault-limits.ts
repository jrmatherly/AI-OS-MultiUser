// No import, so the desktop's entry can carry these without the database.

/** 2.5 MiB. The device checks the sealed length before it sends. */
export const MAX_VAULT_CIPHERTEXT = 2_621_440;
export const MAX_VAULT_NOTES = 5_000;
/** 64 MiB of live head ciphertext for one person. */
export const MAX_VAULT_BYTES = 67_108_864;
/** A page of heads stops at 8 MiB of ciphertext or 500 heads. */
export const VAULT_PAGE_BYTES = 8_388_608;
export const VAULT_DELETED_DAYS = 30;
export const VAULT_DELETED_SHOWN = 100;
