import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { projectBoardSearchFromUrl } from "../components/pts/projectBoardSearch";
import { PtsResourcesPage } from "../components/pts/PtsResourcesPage";

interface ResourcesSearch {
  readonly environmentId?: EnvironmentId | undefined;
}

export const Route = createFileRoute("/_chat/resources")({
  validateSearch: (search: Record<string, unknown>): ResourcesSearch => ({
    environmentId: projectBoardSearchFromUrl(search).environmentId,
  }),
  component: PtsResourcesPage,
});
