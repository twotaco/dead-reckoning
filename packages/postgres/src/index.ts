export {
  assertVerifiedPrincipalContext,
  PgTenantTransactionRunner,
  type OrganizationRole,
  type PrincipalType,
  type TenantTransactionRunner,
  type VerifiedPrincipalContext,
} from "./transaction-runner.js";

export {
  ObservationIngestError,
  ObservationIngestService,
  validateObservationEnvelope,
  type ObservationIngestFailureCode,
} from "./observation-ingest.js";

export {
  InvestigationCheckpointService,
  type AdvanceInvestigationRequest,
  type CreateInvestigationRequest,
  type InvestigationCheckpointServiceOptions,
} from "./investigation-checkpoint.js";

export {
  PgSnapshotInferencePersistence,
  type SnapshotInferencePersistenceOptions,
} from "./snapshot-inference-persistence.js";

export {
  InvestigationCheckpointError,
  planInvestigationTransition,
  type CaseHistoryState,
  type DurableInvestigationOutcome,
  type InvestigationCheckpointFailureCode,
  type InvestigationCheckpointRecord,
  type InvestigationStatus,
  type InvestigationTransition,
  type PendingCheckpointWork,
  type PendingStepKind,
  type PlannedInvestigationTransition,
} from "./investigation-state.js";

export type {
  AdvanceInvestigationInput,
  ActionProposalRepository,
  ApplyInferenceInput,
  ApplyInferenceResult,
  EnvironmentRecord,
  EnvironmentRepository,
  FrozenInferenceSnapshot,
  InvestigationRepository,
  MateRecord,
  MateRepository,
  LoadedPhysicalActionPolicyContext,
  ObservationEnvelope,
  ObservationIngestResult,
  ObservationRecord,
  ObservationRepository,
  OrganizationRecord,
  OrganizationRepository,
  PendingInvestigationRecord,
  PersistedActionProposal,
  ProviderRecord,
  ProviderRepository,
  StartInvestigationInput,
  StartInvestigationResult,
  TenantRepositories,
} from "./repositories.js";

export {
  PgWorldRepository,
  type ConnectionProtocolRecord,
  type DeviceBodyFact,
  type DeviceBodySearch,
  type DeviceSteering,
  type DeviceTrigger,
  type DeviceTriggerSetting,
  type DeviceViewRecord,
  deviceTriggers,
  type RegistryDeviceModel,
  type SettingRangeRecord,
  type TimelineRecord,
  type WorkspaceSnapshot,
  type WorldRepository,
  type ChannelSetting,
} from "./world-repository.js";

export {
  CharacterTurnConflictError,
  PgCharacterTurnRepository,
  type CharacterTurnInputKind,
  type CharacterTurnRepository,
  type PersistCharacterTurnInput,
} from "./character-turn-repository.js";

export {
  PgWorldSetupRepository,
  WorldSetupError,
  validateNewDevice,
  validateNewMate,
  validateCharacter,
  validChannelPublicFrom,
  NOT_A_TIME,
  type CharacterInput,
  readSpendAlarm,
  readTalkativeness,
  SPEND_ALARM_MAX,
  type SpendWarning,
  TALKATIVENESS_DEFAULT,
  TALKATIVENESS_MAX,
  TALKATIVENESS_MIN,
  type NewDeviceInput,
  type NewMateInput,
  type WorldSetupErrorCode,
  type WorldSetupRepository,
  type WorldMode,
  type OperatingHours,
  type DirectorSettings,
} from "./world-setup-repository.js";

export {
  EpisodeConflictError,
  PgEpisodeRepository,
  citedIds,
  loadDayReadOnly,
  dayContinuity,
  type DayAction,
  type DayBelief,
  type DayFact,
  type DayLine,
  type DayMate,
  type DayMedia,
  type DayMemory,
  type DayRecords,
  type DayThought,
  type EpisodeRecord,
  type EpisodeRepository,
  type EpisodeStatus,
  type FinishedEpisode,
  type PostDraft,
  type PostDrafts,
} from "./episode-repository.js";

export {
  PgSocialRepository,
  type EpisodePostRecord,
  type FinishPostInput,
  type PostMode,
  type PostState,
  type SaveAccountInput,
  type SocialAccountRecord,
  type SocialAccountStatus,
  type SocialPlatformName,
  type UpdateCredentialInput,
} from "./social-repository.js";

export {
  DISPLAY_NAME_MAX,
  MEMBER_STILL_FRESH_MS,
  MAX_CLIENT_LINE_ID,
  REPEATED_LINE_MS,
  PeopleError,
  PgPeopleRepository,
  displayNameOf,
  type MemberProfileRecord,
  type MemberStillStanding,
  type PeopleErrorCode,
  type PeopleRepository,
} from "./people-repository.js";

export {
  PgPendingWorkQueue,
  PgPendingWorkRepository,
  type ClaimedWork,
  type EnqueueWorkInput,
  type PendingWorkKind,
  type PerceivePayload,
  type PendingWorkQueue,
  type PendingWorkRepository,
  type WorkLane,
  type WorkOutcome,
} from "./pending-work.js";

export {
  PgChannelRepository,
  type ChannelCapability,
  type ChannelMate,
  type CapabilityDefinition,
  type BodyKnowledgeFact,
  BODY_KNOWLEDGE_GIVEN,
  type WorldSummary,
  type WorldFact,
  type WorldFactBefore,
  type NewWorldFact,
  FACT_HISTORY_GIVEN,
  WORLD_FACTS_MAX,
  type WorldDecision,
  type WorldDecisionBefore,
  type NewWorldDecision,
  DECISION_HISTORY_GIVEN,
  WORLD_DECISIONS_MAX,
  type ChannelMessageRecord,
  type ChannelObservation,
  type DeviceClip,
  type DetectionClip,
  type ChannelPage,
  type ChannelRepository,
  type ChannelSenderKind,
  type ChannelWakeReason,
  type MateThoughtRecord,
  type MemberMessageContext,
  type NewChannelMessage,
  type NewMateThought,
  type ObservationRouting,
  type TriggerJudgementRecord,
  type WorldDirection,
} from "./channel-repository.js";

export {
  ControllerReportError,
  PgControllerRepository,
  type ControllerRepository,
  type DeviceInventory,
  type InventoryCheck,
  type InventoryPart,
  type RecognitionRule,
} from "./controller-repository.js";
export {
  PgGatewayRepository,
  type GatewayDeviceRecord,
  type GatewayRecord,
  type GatewayRepository,
} from "./gateway-repository.js";
export {
  DeviceActionError,
  PgDeviceActionRepository,
  type CameraPreset,
  type BoundedMovementProposalRecord,
  type ClaimedDeviceAction,
  type DeviceActionRepository,
  type BodyFactRecord,
  type NewBodyFact,
  type DeviceActionResult,
  type ActionOutcomeInput,
  type DeviceActionSummary,
  type MovementLoopSummary,
  type OpenMovementLoop,
  type DeviceCommand,
  type ClaimKind,
  type ForItselfUse,
  type ProposeOptions,
  type SavedViewStill,
  type RunningBodySearch,
  type AdvanceBodySearchResult,
  type BodySearchActivity,
  type BodySearchRecord,
} from "./device-action-repository.js";
export {
  PgVoiceRepository,
  VoiceError,
  settingsOf,
  type BoardVoiceSettings,
  type MateSpeechState,
  quietAt,
  type SpeechState,
  type SpokenLineContext,
  type VoiceRepository,
  type VoiceSettings,
} from "./voice-repository.js";
export {
  PgReturnPolicyRepository,
  ReturnPolicyError,
  type ReturnPolicyRepository,
  type ReturnPolicyState,
} from "./return-policy-repository.js";
export {
  MovementCapabilityError,
  PgMovementCapabilityRepository,
  type MovementCapabilityConfig,
  type MovementCapabilityRepository,
  type MovementCapabilityState,
  type MovementProposalInputs,
  type MovementStatusReport,
} from "./movement-capability-repository.js";

export {
  AGENT_CONNECTION_OPERATION,
  AgentConnectionError,
  AgentConnectionService,
  MAX_CREDENTIAL_LIFETIME_MS,
  MIN_CREDENTIAL_LIFETIME_MS,
  credentialExpiryIsValid,
  validateAgentName,
  validatePermissions,
  type AgentConnectionFailureCode,
  type AgentConnectionField,
  type AgentConnectionServiceOptions,
  type AgentSession,
  type ConnectionTarget,
  type CreateAgentConnectionInput,
  type CredentialDelivery,
  type RotateCredentialInput,
} from "./agent-connection-service.js";

export type {
  ListedReviewRequest,
  LockedReviewRequest,
  ReviewConnectionState,
  ReviewOutcome,
  ReviewRequestRepository,
  ReviewRequestStatus,
  StoredReviewRequest,
} from "./review-request-repository.js";

export type {
  AgentConnectionMetadata,
  AgentConnectionRepository,
} from "./agent-connection-repository.js";

export {
  AGENT_ACCESS_VIEW_OPERATION,
  AgentAccessService,
  ManifestUnavailableError,
  type AccessViewer,
  type AgentAccessServiceOptions,
  type MakerViewResult,
} from "./agent-access-service.js";

export { computeProposalDigest } from "./agent-review-digest.js";

export {
  PgEventInfrastructureRepository,
  type EventInfrastructureRepository,
  type ModelUsageInput,
  type TurnInputRecordInput,
  type TurnTiming,
} from "./event-infrastructure.js";

export {
  PgAgentReadRepository,
  type AgentReadRepository,
  type DraftLookup,
  type SubmittedReviewRequest,
  type SpendRow,
  type WorldEventRow,
} from "./agent-read-repository.js";

export {
  AgentRequestCancelledError,
  AgentTenantTransactionRunner,
  defaultAgentOperationRules,
  READ_EVENTS_SINCE_OPERATION,
  evaluateAgentAuthorization,
  parseRequestedWorld,
  requestedWorldMatches,
  type AgentAuthoritySnapshot,
  type AgentDecision,
  type AgentDecisionInput,
  type AgentDenialCategory,
  type AgentOperationRule,
  type AgentRequest,
  type AgentRunResult,
  type AgentTenantTransactionRunnerOptions,
  type EffectiveAgentAuthorization,
  type RequestedWorld,
} from "./agent-tenant-transaction-runner.js";

export {
  CREDENTIAL_MAX_LENGTH,
  CREDENTIAL_ROUTE_BINDING,
  CredentialPepperError,
  OneTimeCredential,
  createCredentialPepper,
  generateCredential,
  parseCredential,
  verifyCredentialDigest,
  type CredentialPepper,
  type GeneratedCredential,
  type ParsedCredential,
} from "./agent-credential.js";
