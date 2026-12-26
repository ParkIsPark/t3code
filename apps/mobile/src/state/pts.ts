import { createPtsEnvironmentAtoms } from "@t3tools/client-runtime/state/pts";
import { connectionAtomRuntime } from "../connection/runtime";

export const pts = createPtsEnvironmentAtoms(connectionAtomRuntime);
