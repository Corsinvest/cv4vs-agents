/**
 * This is a TypeGen auto-generated file.
 * Any changes made to this file can be lost when this file is regenerated.
 */

import { ContextUsageDto } from './ContextUsageDto';
import { SessionTokensDto } from './SessionTokensDto';

export interface ExchangeEndedNotification {
    costUsd: number;
    durationMs: number;
    isError: boolean;
    usage: ContextUsageDto | null;
    sessionTokens: SessionTokensDto | null;
    errorText: string;
    errorKind: string;
}
