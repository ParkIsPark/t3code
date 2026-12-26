import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";

export interface ProjectBoardSearch {
  readonly projectId?: ProjectId | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly returnThreadId?: ThreadId | undefined;
}

// The router parses a bare number or boolean out of the URL, so an ID made of digits arrives as one.
const idFrom = (value: unknown) => {
  const id = typeof value === "number" ? String(value) : value;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined;
};

/** Keys left out or unreadable are `undefined`, which also clears a parent route's value. */
export function projectBoardSearchFromUrl(search: Record<string, unknown>): ProjectBoardSearch {
  const projectId = idFrom(search.projectId);
  const environmentId = idFrom(search.environmentId);
  const returnThreadId = idFrom(search.returnThreadId);
  return {
    projectId: projectId === undefined ? undefined : ProjectId.make(projectId),
    environmentId: environmentId === undefined ? undefined : EnvironmentId.make(environmentId),
    returnThreadId: returnThreadId === undefined ? undefined : ThreadId.make(returnThreadId),
  };
}
