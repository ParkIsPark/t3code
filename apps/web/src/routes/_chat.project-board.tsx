import { createFileRoute } from "@tanstack/react-router";

import { projectBoardSearchFromUrl } from "../components/pts/projectBoardSearch";
import { PtsProjectBoardPage } from "../components/pts/PtsProjectBoardPage";

export const Route = createFileRoute("/_chat/project-board")({
  validateSearch: projectBoardSearchFromUrl,
  component: PtsProjectBoardPage,
});
