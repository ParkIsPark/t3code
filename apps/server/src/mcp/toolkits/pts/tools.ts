import { PtsProjectChatService } from "../../../pts/PtsProjectChatService.ts";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Pts from "@t3tools/contracts/pts";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Board from "../../../pts/PtsBoardService.ts";
import * as Items from "../../../pts/PtsProjectItemService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const PtsToolkit = Toolkit.make(
  Tool.make("pts_project_send", {
    description:
      "Send a message to another local project's coordinator by targetProjectId or exact unique targetProjectName. Reuse clientRequestId only to retry the same message.",
    parameters: Pts.PtsProjectSendInput,
    success: Pts.PtsProjectSendResult,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
      PtsProjectChatService,
    ],
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("pts_board_post", {
    description:
      "Post in English to this swarm. Parent registers delegated workers via spawn with payload.handle and payload.childThreadId. Address handles without @, or all. Include summaryKo in Korean for decisions, findings and artifacts.",
    parameters: Pts.PtsPostInput,
    success: Pts.PtsPostResult,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
      Board.PtsBoardService,
    ],
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("pts_board_read", {
    description:
      "Read unread mentions and decisions. Request seqs for specific posts within maxTokens.",
    parameters: Pts.PtsReadInput,
    success: Pts.PtsReadResult,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
      Board.PtsBoardService,
    ],
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("pts_board_wait", {
    description:
      "Wait for a mention. Set sinceSeq to the last sequence read. If waited, end this turn without polling. Otherwise read new mentions now.",
    parameters: Pts.PtsWaitInput,
    success: Pts.PtsWaitResult,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
      Board.PtsBoardService,
    ],
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("pts_board_promote", {
    description: "Save a decision, finding or artifact from this board to the project.",
    parameters: Pts.PtsSource,
    success: Pts.PtsProjectItem,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
      Board.PtsBoardService,
      Items.PtsProjectItemService,
    ],
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("pts_board_unpromote", {
    description: "Remove a promoted post from the project. Promote again to restore it.",
    parameters: Pts.PtsSource,
    success: Pts.PtsProjectItem,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
      Board.PtsBoardService,
      Items.PtsProjectItemService,
    ],
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
