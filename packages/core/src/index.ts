export const VERSION = "0.1.0";

export {
  AuditDataError,
  type AuditEvent,
  AuditNotAllowedError,
  type AuditRow,
  type AuditSink,
  type AuditType,
  appendAudit,
  createAuditSink,
  inviteRef,
  listAudit,
  verifyAuditChain,
} from "./audit/audit.js";
export {
  BudgetInputError,
  DEFAULT_LIMIT,
  listLimits,
  listPrices,
  MAX_MICROS,
  monthOf,
  monthRange,
  recordUsage,
  removePrice,
  type Standing,
  setLimit,
  setPrice,
  standing,
  usageByMonth,
} from "./budget/budget.js";
export {
  costOf,
  PRICES_CHECKED,
  type Price,
  priceFor,
  type Rates,
  type Served,
  SHIPPED_PRICES,
  type Tokens,
  WEB_SEARCH_MICROS,
} from "./budget/prices.js";
export { type AssistantConfig, parseAssistant } from "./config/assistant.js";
export {
  type OAuthClientConfig,
  parseClientHosts,
  parseClients,
} from "./config/clients.js";
export {
  type Config,
  loadConfig,
  loadMigrationConfig,
  type MigrationConfig,
} from "./config/config.js";
export { ConfigError, isLocalhost, readEnv } from "./config/env.js";
export {
  type JoinRule,
  type OidcProvider,
  parseProviders,
  parseSamlProvider,
  parseSamlProviders,
  type SamlProvider,
} from "./config/providers.js";
export {
  DecryptError,
  type NoteAad,
  openNote,
  type PersonalPayload,
  type Sealed,
  sealNote,
} from "./crypto/aead.js";
export { pepperUnwrap, pepperWrap } from "./crypto/pepper.js";
export {
  type Db,
  dumpDatabase,
  openDatabase,
  restoreDatabase,
} from "./db/connect.js";
export { latestMigration, migrate } from "./db/migrate.js";
export {
  type Dialect,
  type QueryResult,
  type RawBuilder,
  sql,
  type Tx,
  withSystem,
  withUser,
} from "./db/tx.js";
export {
  type Custodian,
  clearShares,
  closeRequest,
  type EscrowMember,
  EscrowNotAllowedError,
  type EscrowRelease,
  type EscrowRequest,
  EscrowRequestClosedError,
  EscrowTooManyRequestsError,
  enrolCustodian,
  escrowCounts,
  escrowMember,
  fingerprintOf,
  hasEscrowNotice,
  listCustodians,
  markSeen,
  myRequests,
  openRequest,
  openRequestsFor,
  releaseShare,
  requestContext,
  rotationDue,
  setShares,
  storeResealed,
  sweepEscrow,
  usableShares,
} from "./keys/escrow.js";
export type { KdfParams } from "./keys/kdf-params.js";
export {
  type Caller,
  createUnlockStore,
  type KeyBus,
  type UnlockStore,
} from "./keys/unlock-store.js";
export {
  checkDek,
  confirmKey,
  hasUserKey,
  loadKeyMaterial,
  lockPersonalSpace,
  NoUserKeyError,
  opensVerifier,
  PersonalBusyError,
  PurgeNotAllowedError,
  purgePersonalSpace,
  RecoveryProofError,
  RecoveryUsedError,
  remainingRecoveryCodes,
  replaceRecoveryCodes,
  replaceUserKeyWrap,
  rotateUserKey,
  StillAMemberError,
  saveUserKey,
  sealVerifier,
  takeRecoveryWrap,
  WrongKeyError,
} from "./keys/user-keys.js";
export {
  createNote,
  deleteNote,
  ForbiddenError,
  getNote,
  getRevision,
  InvalidPathError,
  LockedError,
  listNotes,
  listRevisions,
  MAX_BODY_BYTES,
  NotConfiguredError,
  type NoteSummary,
  type NoteView,
  NotFoundError,
  type PathCache,
  PathTakenError,
  type RevisionView,
  StaleRevisionError,
  TooLargeError,
  updateNote,
} from "./notes/repo.js";
export {
  type SearchHit,
  searchPersonal,
  searchShared,
} from "./notes/search.js";
export {
  appendVaultRevision,
  createVault,
  deletedVaultNotes,
  deleteVault,
  deleteVaultNote,
  insertVaultNote,
  MAX_VAULT_BYTES,
  MAX_VAULT_CIPHERTEXT,
  MAX_VAULT_NOTES,
  NoteExistsError,
  VAULT_DELETED_DAYS,
  VAULT_DELETED_SHOWN,
  VAULT_PAGE_BYTES,
  VaultExistsError,
  VaultFullError,
  type VaultHead,
  VaultMissingError,
  VaultStaleError,
  vaultHeads,
  vaultRevision,
  vaultRevisions,
  vaultState,
} from "./notes/vault.js";
export {
  NOTICE_TEMPLATE,
  type NoticeFacts,
  noticeFacts,
  recordTold,
  wasTold,
} from "./notice/notice.js";
export type { Actor } from "./policy/actor.js";
export {
  decide,
  decideBudget,
  decideSkill,
  type Target,
} from "./policy/policy.js";
export {
  changeSchedule,
  createSchedule,
  deleteSchedule,
  getSchedule,
  listSchedules,
  MAX_ACTIVE,
  type PausedBy,
  pauseSchedule,
  resumeSchedule,
  type ScheduleInput,
  type ScheduleView,
  type Timing,
  TooManySchedulesError,
} from "./schedules/schedules.js";
export {
  type OverviewRow,
  type ScheduleSettings,
  scheduleSettings,
  schedulesOverview,
  setScheduleSettings,
} from "./schedules/settings.js";
export { ScheduleInputError, zoneOf } from "./schedules/zones.js";
export {
  type Audience,
  approveSkill,
  checkSkillText,
  getSkillVersion,
  listSkills,
  refuseSkill,
  type Shipped,
  SKILL_LIMITS,
  SkillInputError,
  type SkillSummary,
  type SkillText,
  type SkillVersion,
  skillSet,
  skillsInUse,
  submitSkill,
  withdrawSkill,
} from "./skills/skills.js";
export { ExportTooLargeError, exportScope } from "./transfer/export.js";
export {
  type ImportEntry,
  type ImportPlan,
  ImportTooLargeError,
  InvalidArchiveError,
  MAX_IMPORT_BYTES,
  planImport,
  readZip,
  runImport,
} from "./transfer/import.js";
