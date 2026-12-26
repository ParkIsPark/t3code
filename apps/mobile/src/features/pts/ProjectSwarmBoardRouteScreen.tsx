import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { pts } from "../../state/pts";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportFailure } from "../workflows/WorkflowStepCard";
type Params = { environmentId: EnvironmentId; projectId: ProjectId; projectTitle?: string };
type Filter = "all" | "decision" | "finding" | "artifact";
export function ProjectSwarmBoardRouteScreen({ route }: StaticScreenProps<Params>) {
  const { environmentId, projectId, projectTitle } = route.params;
  const gt = useGT();
  const navigation = useNavigation();
  const [filter, setFilter] = useState<Filter>("all");
  const [threadId, setThreadId] = useState<ThreadId | null>(null);
  const [busy, setBusy] = useState(false);
  const items = useEnvironmentQuery(
    pts.ptsProjectItems({ environmentId, input: { projectId, includeRemoved: true } }),
  );
  const swarms = useEnvironmentQuery(pts.ptsProjectSwarms({ environmentId, input: { projectId } }));
  const posts = useEnvironmentQuery(
    threadId === null ? null : pts.ptsBoardPosts({ environmentId, input: { threadId } }),
  );
  const settings = useEnvironmentQuery(pts.ptsSettings({ environmentId, input: {} }));
  const canUnpromoteItem = useAtomValue(pts.ptsUnpromoteItem.permissionAtom(environmentId));
  const unpromoteItem = useAtomCommand(pts.ptsUnpromoteItem, {
    label: "unpromote item",
    reportFailure: false,
  });
  const canPromote = useAtomValue(pts.ptsPromote.permissionAtom(environmentId));
  const canUnpromote = useAtomValue(pts.ptsUnpromote.permissionAtom(environmentId));
  const canRestore = useAtomValue(pts.ptsRestore.permissionAtom(environmentId));
  const promote = useAtomCommand(pts.ptsPromote, { label: "promote", reportFailure: false });
  const unpromote = useAtomCommand(pts.ptsUnpromote, { label: "unpromote", reportFailure: false });
  const restore = useAtomCommand(pts.ptsRestore, { label: "restore", reportFailure: false });
  const act = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    await work().finally(() => {
      setBusy(false);
    });
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={projectTitle ?? gt`Project swarm board`}
        onBack={() => navigation.dispatch(StackActions.pop())}
      />
      <ScreenScrollView contentContainerClassName="gap-4 px-4 py-4">
        <Text className="font-t3-bold text-lg text-foreground">
          <T>Items saved to the board</T>
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {(
            [
              ["all", gt`All`],
              ["decision", gt`Decisions`],
              ["finding", gt`Findings`],
              ["artifact", gt`Artifacts`],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              label={label}
              tone={filter === value ? "primary" : "secondary"}
              onPress={() => setFilter(value)}
            />
          ))}
        </View>
        {items.error === null ? null : (
          <Text className="text-danger-foreground">{items.error}</Text>
        )}
        {items.isPending && items.data === null ? (
          <Text>
            <T>Loading…</T>
          </Text>
        ) : items.data?.filter((item) => filter === "all" || item.kind === filter).length === 0 ? (
          <Text>
            <T>No saved items yet</T>
          </Text>
        ) : null}
        {(items.data ?? [])
          .filter((item) => filter === "all" || item.kind === filter)
          .map((item) => (
            <View key={item.id} className="gap-2 rounded-xl border border-border p-3">
              <Text className="font-t3-medium text-foreground">{item.title}</Text>
              <Text className="text-sm text-foreground-secondary">{item.body}</Text>
              {item.sourceSeq === null ? null : (
                <Text className="text-xs text-foreground-muted">#{item.sourceSeq}</Text>
              )}
              {item.removedAt !== null ? (
                <Button
                  label={gt`Restore`}
                  disabled={!canRestore || busy}
                  onPress={() =>
                    void act(async () =>
                      reportFailure(
                        gt`Could not restore the item`,
                        await restore({ environmentId, input: { projectId, id: item.id } }),
                      ),
                    )
                  }
                />
              ) : (
                <Button
                  label={gt`Unpromote`}
                  disabled={!canUnpromoteItem || busy}
                  onPress={() =>
                    void act(async () =>
                      reportFailure(
                        gt`Could not unpromote the item`,
                        await unpromoteItem({ environmentId, input: { projectId, id: item.id } }),
                      ),
                    )
                  }
                />
              )}
            </View>
          ))}
        <Text className="font-t3-bold text-lg text-foreground">
          <T>Active and recent swarms</T>
        </Text>
        {swarms.error === null ? null : (
          <Text className="text-danger-foreground">{swarms.error}</Text>
        )}
        {swarms.isPending && swarms.data === null ? (
          <Text>
            <T>Loading…</T>
          </Text>
        ) : swarms.data?.length === 0 ? (
          <Text>
            <T>No swarms yet</T>
          </Text>
        ) : null}
        {(swarms.data ?? []).map((swarm) => (
          <Button
            key={swarm.threadId}
            label={swarm.title}
            tone={threadId === swarm.threadId ? "primary" : "secondary"}
            onPress={() => setThreadId(swarm.threadId)}
          />
        ))}
        {posts.error === null ? null : (
          <Text className="text-danger-foreground">{posts.error}</Text>
        )}
        {threadId === null ? (
          <Text>
            <T>Select a swarm to view posts</T>
          </Text>
        ) : posts.isPending && posts.data === null ? (
          <Text>
            <T>Loading…</T>
          </Text>
        ) : posts.data?.length === 0 ? (
          <Text>
            <T>No posts yet</T>
          </Text>
        ) : null}
        {(posts.data ?? []).map((post) => {
          const saved = items.data?.find(
            (item) =>
              item.sourceThreadId === post.threadId &&
              item.sourceSeq === post.seq &&
              item.removedAt === null,
          );
          const eligible =
            post.kind === "decision" || post.kind === "finding" || post.kind === "artifact";
          return (
            <View key={post.seq} className="gap-2 rounded-xl border border-border p-3">
              <Text className="text-xs text-foreground-muted">
                #{post.seq} ·{" "}
                {post.kind === "decision"
                  ? gt`Decision`
                  : post.kind === "finding"
                    ? gt`Finding`
                    : post.kind === "artifact"
                      ? gt`Artifact`
                      : post.kind}
              </Text>
              <Text className="text-sm text-foreground">{post.body}</Text>
              {!eligible ? null : (
                <Button
                  label={saved ? gt`Unpromote` : gt`Promote`}
                  disabled={
                    busy ||
                    (saved
                      ? !canUnpromote
                      : !canPromote ||
                        !(
                          settings.data?.promotable ?? ["decision", "finding", "artifact"]
                        ).includes(post.kind as "decision" | "finding" | "artifact"))
                  }
                  onPress={() =>
                    void act(async () =>
                      reportFailure(
                        gt`Could not update the board`,
                        await (saved ? unpromote : promote)({
                          environmentId,
                          input: { threadId: post.threadId, seq: post.seq },
                        }),
                      ),
                    )
                  }
                />
              )}
            </View>
          );
        })}
      </ScreenScrollView>
    </View>
  );
}
