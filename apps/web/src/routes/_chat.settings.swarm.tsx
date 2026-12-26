import { createFileRoute } from "@tanstack/react-router";
import { PtsSwarmSettingsPage } from "../components/settings/PtsSwarmSettingsPage";

export const Route = createFileRoute("/_chat/settings/swarm")({ component: PtsSwarmSettingsPage });
