/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using TypeGen.Core.SpecGeneration;

namespace Corsinvest.VisualStudio.Agents.Contracts;

// Lists the wire DTOs to emit as TS interfaces. Keeps the POCOs above attribute-free.
// Split by direction to mirror the two DTO files (ToWebViewDtos / FromWebViewDtos).
//
// Nullability rule: a reference field the emitter can leave absent is marked .Null() →
// generated `| null`, so the TS type never lies about what the wire can carry. Fields the
// emitter always sets (Val(x,""), ?? "", ?? [], .ToArray(), computed literals,
// enum.ToString()) stay non-null.
public class BridgeGenerationSpec : GenerationSpec
{
    public BridgeGenerationSpec()
    {
        RegisterToWebView();
        RegisterFromWebView();
    }

    // C# → WebView payloads (ToWebViewDtos.cs). Pass-through fields sourced from nullable
    // CLI event args are the bulk of the .Null() entries here.
    private void RegisterToWebView()
    {
        AddInterface<ContextUsageDto>();
        AddInterface<ModelInfoDto>();
        AddInterface<SlashCommandDto>();
        // permissionMode stays a plain string in C# (the wire value from the CLI), but
        // the WebView wants the narrowed union: point the member at the hand-written type.
        AddInterface<CliStateDto>()
            .Member(x => nameof(x.PermissionMode)).Type("PermissionMode", "../types")
            .Member(x => nameof(x.EffortLevel)).Null()
            .Member(x => nameof(x.AlwaysThinkingEnabled)).Null()
            .Member(x => nameof(x.SwitchModelsOnFlag)).Null()
            .Member(x => nameof(x.Ultracode)).Null()
            .Member(x => nameof(x.SpinnerVerbsConfig)).Null()
            .Member(x => nameof(x.RemoteControlAtStartup)).Null()
            .Member(x => nameof(x.RemoteControlAvailable)).Null();
        AddInterface<AtItemDto>();
        // NavigateTo can leave kind and container unset. The container is VS's localized prose
        // ("in Foo (project X)"): shown greyed in the row, never written into the prompt.
        AddInterface<SymbolItemDto>()
            .Member(x => nameof(x.Kind)).Null()
            .Member(x => nameof(x.Container)).Null();
        AddInterface<GetSymbolSuggestionsResponse>().Member(x => nameof(x.Unavailable)).Null();
        AddInterface<ResolveSymbolRangeResponse>();
        AddInterface<GetImageResponse>();
        AddInterface<SubagentUsageDto>();
        AddInterface<SubagentStartedNotification>().Member(x => nameof(x.ToolUseId)).Null();
        AddInterface<SubagentProgressNotification>()
            .Member(x => nameof(x.LastToolName)).Null()
            .Member(x => nameof(x.Summary)).Null()
            .Member(x => nameof(x.ToolUseId)).Null();
        AddInterface<SubagentEndedNotification>();
        // Both optional: a patch carries only the fields that changed.
        AddInterface<SubagentUpdatedNotification>()
            .Member(x => nameof(x.Status)).Null()
            .Member(x => nameof(x.Description)).Null();
        AddInterface<BackgroundTaskDto>().Member(x => nameof(x.ToolUseId)).Null();
        AddInterface<BackgroundTasksNotification>();
        AddInterface<CompactedNotification>();
        AddInterface<StatusNotification>();
        AddInterface<CliExitedNotification>();
        AddInterface<AgentRunTotalsDto>();
        AddInterface<PatchHunkDto>();
        // Every member is null for a tool that reports none, most of them.
        AddInterface<ToolResultExtrasDto>()
            .Member(x => nameof(x.AgentTotals)).Null()
            .Member(x => nameof(x.Patch)).Null();
        AddInterface<ToolResultNotification>()
            .Member(x => nameof(x.ParentToolUseId)).Null()
            .Member(x => nameof(x.AgentId)).Null()
            .Member(x => nameof(x.Extras)).Null();
        AddEnum<NoticeVariantDto>(asUnionType: true).StringInitializers();
        AddEnum<NoticePositionDto>(asUnionType: true).StringInitializers();
        AddEnum<EffortLevelDto>(asUnionType: true).StringInitializers();
        AddInterface<RateLimitNotification>();
        AddInterface<PromptSuggestionNotification>();
        AddInterface<CancelPromptResponse>();
        AddInterface<SideQuestionResponse>()
            .Member(x => nameof(x.Response)).Null()
            .Member(x => nameof(x.FallbackNotice)).Null()
            .Member(x => nameof(x.Error)).Null();
        AddInterface<TaskOutputResponse>();
        AddInterface<PromptsGoneNotification>();
        AddInterface<NoticeNotification>();
        AddInterface<ModelChangedNotification>();
        AddInterface<ClearedNotification>();
        AddInterface<SessionTitleNotification>().Member(x => nameof(x.Title)).Null();
        AddInterface<PermissionModeChangedNotification>();
        AddInterface<SetSideQuestionDraftNotification>();
        AddInterface<SetComposerNotification>().Member(x => nameof(x.Mentions)).Null();
        AddInterface<ComposerMention>()
            .Member(x => nameof(x.StartLine)).Null()
            .Member(x => nameof(x.EndLine)).Null();
        AddInterface<FilesDroppedNotification>();
        AddInterface<DroppedFile>();
        AddInterface<PromptHistoryNotification>();
        AddInterface<SlashCommandsNotification>();
        AddInterface<RemoteControlNotification>()
            .Member(x => nameof(x.Url)).Null()
            .Member(x => nameof(x.Detail)).Null();
        AddInterface<AssistantTextDeltaNotification>().Member(x => nameof(x.ParentToolUseId)).Null();
        AddInterface<ThinkingDeltaNotification>().Member(x => nameof(x.ParentToolUseId)).Null();
        AddInterface<ThinkingEndedNotification>().Member(x => nameof(x.ParentToolUseId)).Null();
        AddInterface<ToolProgressNotification>().Member(x => nameof(x.ParentToolUseId)).Null();
        AddInterface<ThemeChangedNotification>();
        AddInterface<GetSuggestionsResponse>().Member(x => nameof(x.Unavailable)).Null();
        AddInterface<ModelsNotification>();
        // usage rides on the first block of a turn only (null afterwards) / is null when
        // the result carried none, so it's genuinely nullable on the wire.
        AddInterface<AssistantTextNotification>()
            .Member(x => nameof(x.ParentToolUseId)).Null()
            // Absent on every message that isn't an API failure, which is nearly all of them.
            .Member(x => nameof(x.Error)).Null()
            .Member(x => nameof(x.Usage)).Null();
        AddInterface<SessionTokensDto>();
        AddInterface<ExchangeEndedNotification>()
            .Member(x => nameof(x.Usage)).Null()
            .Member(x => nameof(x.SessionTokens)).Null();
        AddInterface<EvictMessagesNotification>();
        AddInterface<IdeContextNotification>();
        AddInterface<CliErrorNotification>();
        AddInterface<UserImageDto>()
            .Member(x => nameof(x.Uuid)).Null()
            .Member(x => nameof(x.Preview)).Null();
        AddInterface<UserFileDto>().Member(x => nameof(x.Uuid)).Null();
        AddInterface<UserTextNotification>()
            .Member(x => nameof(x.Images)).Null()
            .Member(x => nameof(x.Files)).Null()
            .Member(x => nameof(x.ParentToolUseId)).Null()
            .Member(x => nameof(x.Uuid)).Null();
        AddInterface<ToolPermissionNotification>().Member(x => nameof(x.ParentToolUseId)).Null();
        AddInterface<ToolPermissionCancelNotification>();
        AddInterface<PlanUpdatedNotification>();
        AddInterface<HistoryEventDto>();
        AddInterface<GetHistoryResponse>().Member(x => nameof(x.SessionId)).Null();
        AddInterface<HistoryLoadedNotification>().Member(x => nameof(x.SessionId)).Null();
        AddInterface<GetSubagentResponse>();
        AddInterface<SubagentSummaryDto>().Member(x => nameof(x.ParentAgentId)).Null();
        AddInterface<ListSubagentsResponse>();
        AddInterface<GetCompactSummaryResponse>();
        AddInterface<SpinnerVerbsConfigDto>();
        AddInterface<InitConfigDto>();
        AddInterface<VsOptionsDto>()
            .Member(x => nameof(x.ViewMode)).Type("ViewMode", "../types");
        AddInterface<SetRemoteControlAtStartupResponse>().Member(x => nameof(x.Error)).Null();
        AddInterface<RemoteControlAtStartupChangedNotification>();
        AddInterface<InitPayloadNotification>()
            .Member(x => nameof(x.VsOptions)).Null();
        AddInterface<CliStateNotification>();
        AddInterface<AccountDto>();
        // Usage (get_usage), decoded once in HandleGetUsage into this typed shape.
        AddInterface<RateWindowDto>()
            .Member(x => nameof(x.ResetsAt)).Null()
            .Member(x => nameof(x.Severity)).Null();
        AddInterface<UsageInsightDto>();
        AddInterface<UsageAttributionDto>();
        AddInterface<UsageBehaviorsDto>();
        AddInterface<UsageDto>()
            .Member(x => nameof(x.Account)).Null()
            .Member(x => nameof(x.Day)).Null()
            .Member(x => nameof(x.Week)).Null();

        // Context-usage DTOs (get_context_usage). The handler always maps every field from the
        // JObject, so arrays/objects are non-null (empty [] when the CLI reports none).
        AddInterface<ContextCategoryDto>();
        AddInterface<ContextGridCellDto>();
        AddInterface<ContextMemoryFileDto>();
        AddInterface<ContextAgentDto>();
        AddInterface<ContextSkillDto>();
        AddInterface<ContextSkillsDto>();
        AddInterface<ContextCommandsDto>();
        AddInterface<ContextMcpToolDto>();
        AddInterface<ContextTokenGroupDto>();
        AddInterface<ContextMessageBreakdownDto>();
        AddInterface<GetContextUsageResponse>();

        // Statistics DTOs (get_stats).
        AddEnum<StatsScopeDto>(asUnionType: true).StringInitializers();
        AddEnum<StatsRangeDto>(asUnionType: true).StringInitializers();
        AddInterface<StatsModelDto>();
        AddInterface<StatsDayDto>();
        AddInterface<StatsDayModelDto>();
        AddInterface<StatsToolDto>();
        AddInterface<StatsResponse>();

        // Plugin-manager DTOs (from `claude plugin … --json`, mapped in PluginService).
        AddInterface<PluginDto>();
        AddEnum<PluginSourceKindDto>(asUnionType: true).StringInitializers();
        AddInterface<AvailablePluginDto>();
        // Url/Repo/Path are set only for matching source types → genuinely nullable on the wire.
        AddInterface<MarketplaceDto>()
            .Member(x => nameof(x.Url)).Null()
            .Member(x => nameof(x.Repo)).Null()
            .Member(x => nameof(x.Path)).Null();
        AddInterface<PluginListResponse>();
        AddInterface<MarketplaceListResponse>();
        AddInterface<PluginOpResultNotification>();

        // The Changes list. sessionId is null before the CLI has named one; disabled is null while
        // tracking is on; commandsNote is null while shell commands are followed.
        AddInterface<ChangedFileDto>()
            .Member(x => nameof(x.SharedWithPane)).Null();
        AddInterface<ChangedFilesNotification>()
            .Member(x => nameof(x.SessionId)).Null()
            .Member(x => nameof(x.Disabled)).Null()
            .Member(x => nameof(x.CommandsNote)).Null();
        AddInterface<ChangedFileFailureDto>();
        AddInterface<ChangedFilesActionResult>();
    }

    // WebView → C# payloads (FromWebViewDtos.cs). sessionId/agentId can arrive absent (the
    // handler falls back to the current session / main transcript) → nullable.
    private void RegisterFromWebView()
    {
        AddInterface<SendPromptNotification>()
            .Member(x => nameof(x.Attachments)).Null()
            .Member(x => nameof(x.Priority)).Null();
        // denyMessage/updatedInput/updatedPermissions are each sent only on some paths
        // (allow-with-input vs deny vs allow-with-suggestion) → optional.
        AddInterface<RespondPermissionNotification>()
            .Member(x => nameof(x.DenyMessage)).Optional()
            .Member(x => nameof(x.UpdatedInput)).Optional()
            .Member(x => nameof(x.UpdatedPermissions)).Optional();
        AddInterface<SetSendSelectionNotification>();
        AddInterface<SetViewModeNotification>();
        AddInterface<SetRemoteControlAtStartupRequest>();
        AddInterface<IdeFileNotification>();
        // refresh rides only on the first request of an opening → optional.
        AddInterface<GetSuggestionsRequest>().Member(x => nameof(x.Refresh)).Optional();
        AddInterface<GetSymbolSuggestionsRequest>();
        AddInterface<ResolveSymbolRangeRequest>();
        // agentId/toolName omitted by openError() → optional.
        AddInterface<ToolOutputNotification>()
            .Member(x => nameof(x.AgentId)).Optional()
            .Member(x => nameof(x.ToolName)).Optional();
        // sessionId is OMITTED by the WebView on these (the handler falls back to the current
        // session) → optional `?`, not `| null`, so the call sites don't have to pass null.
        AddInterface<GetSubagentRequest>().Member(x => nameof(x.SessionId)).Optional();
        AddInterface<ListSubagentsRequest>().Member(x => nameof(x.SessionId)).Optional();
        AddInterface<GetImageRequest>().Member(x => nameof(x.SessionId)).Optional();
        AddInterface<GetCompactSummaryRequest>().Member(x => nameof(x.SessionId)).Optional();
        AddInterface<SubagentCancelNotification>();
        AddInterface<SubagentDetachNotification>();
        AddInterface<GetTaskOutputRequest>();
        AddInterface<TaskOutputOpenNotification>();
        AddInterface<SetPromptSuggestionsPausedNotification>();
        AddInterface<CancelPromptRequest>();
        AddInterface<SideQuestionHistoryItem>();
        AddInterface<SideQuestionRequest>();
        AddInterface<CancelSideQuestionRequest>();
        // getHistory always sends sessionId → keep it required-nullable.
        AddInterface<GetHistoryRequest>().Member(x => nameof(x.SessionId)).Null();
        AddInterface<GetUsageRequest>();
        AddInterface<GetContextUsageRequest>();
        AddInterface<GetStatsRequest>();
        AddInterface<OpenDocumentNotification>().Member(x => nameof(x.SessionId)).Optional();
        AddInterface<OpenAttachmentNotification>();
        AddInterface<DiffDialogNotification>();
        // The banner has no container transcript to name → agentId omitted there.
        AddInterface<OpenPlanNotification>().Member(x => nameof(x.AgentId)).Optional();
        AddInterface<SetPermissionModeNotification>();
        AddInterface<SetModelNotification>();
        AddInterface<ForkNotification>().Member(x => nameof(x.SessionId)).Optional();
        AddInterface<ExternalUrlNotification>();
        AddInterface<OpenOptionsNotification>().Member(x => nameof(x.Page)).Optional();
        AddInterface<ChangedFileRequest>();
        AddInterface<OpenChangedFileNotification>();

        // Plugin-manager requests. Scope is omitted by the WebView (host defaults to "user").
        AddInterface<PluginInstallNotification>().Member(x => nameof(x.Scope)).Optional();
        AddInterface<PluginUninstallNotification>().Member(x => nameof(x.Scope)).Optional();
        AddInterface<PluginUpdateNotification>().Member(x => nameof(x.Scope)).Optional();
        AddInterface<PluginSetEnabledNotification>().Member(x => nameof(x.Scope)).Optional();
        AddInterface<MarketplaceAddNotification>();
        AddInterface<MarketplaceRemoveNotification>();
        AddInterface<MarketplaceRefreshNotification>();
    }
}
