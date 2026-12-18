/**
 * This is a TypeGen auto-generated file.
 * Any changes made to this file can be lost when this file is regenerated.
 */

export interface SubagentSummaryDto {
    agentId: string;
    toolUseId: string;
    parentAgentId: string | null;
    description: string;
    agentType: string;
    spawnDepth: number;
    finished: boolean;
    stopped: boolean;
    startedAt: string;
    updatedAt: string;
    tokens?: number;
}
