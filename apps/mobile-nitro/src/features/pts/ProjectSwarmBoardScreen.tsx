import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { pts } from "../../state/pts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportFailure } from "../workflows/WorkflowStepCard.tsx";
const noPosts = Atom.make(
  AsyncResult.initial<readonly import("@t3tools/contracts/pts").PtsBoardPost[]>(),
);
type Filter = "all" | "decision" | "finding" | "artifact";
export function ProjectSwarmBoardScreen() {
  const { environmentId, projectId } = useRoute().params as DetailRoutes["ProjectSwarmBoard"];
  const m = useMessages();
  const theme = useTheme();
  const [filter, setFilter] = useState<Filter>("all");
  const [threadId, setThreadId] = useState<ThreadId | null>(null);
  const [busy, setBusy] = useState(false);
  const itemsResult = useAtomValue(
    pts.ptsProjectItems({ environmentId, input: { projectId, includeRemoved: true } }),
  );
  const swarmsResult = useAtomValue(pts.ptsProjectSwarms({ environmentId, input: { projectId } }));
  const postsResult = useAtomValue(
    threadId === null ? noPosts : pts.ptsBoardPosts({ environmentId, input: { threadId } }),
  );
  const items = AsyncResult.getOrElse(itemsResult, () => []);
  const swarms = AsyncResult.getOrElse(swarmsResult, () => []);
  const posts = AsyncResult.getOrElse(postsResult, () => []);
  const settings = AsyncResult.getOrElse(
    useAtomValue(pts.ptsSettings({ environmentId, input: {} })),
    () => null,
  );
  const canUnpromoteItem = useAtomValue(pts.ptsUnpromoteItem.permissionAtom(environmentId));
  const canPromote = useAtomValue(pts.ptsPromote.permissionAtom(environmentId));
  const canUnpromote = useAtomValue(pts.ptsUnpromote.permissionAtom(environmentId));
  const canRestore = useAtomValue(pts.ptsRestore.permissionAtom(environmentId));
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    await work().finally(() => {
      setBusy(false);
    });
  };
  return (
    <ScrollPage gap={12} paddingHorizontal={16} paddingTop={16} paddingBottom={24}>
      <Text fontSize={18} fontWeight="bold" color={theme.foreground}>
        {m(msg("Items saved to the board"))}
      </Text>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {(
          [
            ["all", m(msg("All"))],
            ["decision", m(msg("Decisions"))],
            ["finding", m(msg("Findings"))],
            ["artifact", m(msg("Artifacts"))],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            label={label}
            compact
            tone={filter === value ? "primary" : "secondary"}
            onPress={() => setFilter(value)}
          />
        ))}
      </View>
      {itemsResult._tag === "Failure" ? (
        <Text color={theme.danger}>{m(msg("Could not load board items"))}</Text>
      ) : null}
      {itemsResult._tag === "Initial" ? (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : itemsResult._tag === "Success" &&
        items.filter((item) => filter === "all" || item.kind === filter).length === 0 ? (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("No saved items yet"))}
        </Text>
      ) : null}
      {items
        .filter((item) => filter === "all" || item.kind === filter)
        .map((item) => (
          <View
            key={item.id}
            layout={{ gap: 8, padding: 12, borderWidth: 1 }}
            style={{ borderColor: theme.border, cornerRadius: 12 }}
          >
            <Text fontWeight="medium" color={theme.foreground}>
              {item.title}
            </Text>
            <Text fontSize={14} color={theme.secondary}>
              {item.body}
            </Text>
            {item.sourceSeq === null ? null : (
              <Text fontSize={12} color={theme.muted}>{`#${item.sourceSeq}`}</Text>
            )}
            {item.removedAt !== null ? (
              <Button
                label={m(msg("Restore"))}
                disabled={!canRestore || busy}
                onPress={() =>
                  void act(async () =>
                    reportFailure(
                      m(msg("Could not restore the item")),
                      await runAtomCommand(
                        appAtomRegistry,
                        pts.ptsRestore,
                        { environmentId, input: { projectId, id: item.id } },
                        { reportFailure: false },
                      ),
                    ),
                  )
                }
              />
            ) : (
              <Button
                label={m(msg("Unpromote"))}
                disabled={!canUnpromoteItem || busy}
                onPress={() =>
                  void act(async () =>
                    reportFailure(
                      m(msg("Could not unpromote the item")),
                      await runAtomCommand(
                        appAtomRegistry,
                        pts.ptsUnpromoteItem,
                        { environmentId, input: { projectId, id: item.id } },
                        { reportFailure: false },
                      ),
                    ),
                  )
                }
              />
            )}
          </View>
        ))}
      <Text fontSize={18} fontWeight="bold" color={theme.foreground}>
        {m(msg("Active and recent swarms"))}
      </Text>
      {swarmsResult._tag === "Failure" ? (
        <Text color={theme.danger}>{m(msg("Could not load swarms"))}</Text>
      ) : null}
      {swarmsResult._tag === "Initial" ? (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : swarmsResult._tag === "Success" && swarms.length === 0 ? (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("No swarms yet"))}
        </Text>
      ) : null}
      {swarms.map((swarm) => (
        <Button
          key={swarm.threadId}
          label={swarm.title}
          tone={threadId === swarm.threadId ? "primary" : "secondary"}
          onPress={() => setThreadId(swarm.threadId)}
        />
      ))}
      {postsResult._tag === "Failure" ? (
        <Text color={theme.danger}>{m(msg("Could not load board posts"))}</Text>
      ) : null}
      {threadId === null ? (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("Select a swarm to view posts"))}
        </Text>
      ) : postsResult._tag === "Initial" ? (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("Loading…"))}
        </Text>
      ) : postsResult._tag === "Success" && posts.length === 0 ? (
        <Text fontSize={12} color={theme.muted}>
          {m(msg("No posts yet"))}
        </Text>
      ) : null}
      {posts.map((post) => {
        const saved = items.find(
          (item) =>
            item.sourceThreadId === post.threadId &&
            item.sourceSeq === post.seq &&
            item.removedAt === null,
        );
        const eligible =
          post.kind === "decision" || post.kind === "finding" || post.kind === "artifact";
        return (
          <View
            key={post.seq}
            layout={{ gap: 8, padding: 12, borderWidth: 1 }}
            style={{ borderColor: theme.border, cornerRadius: 12 }}
          >
            <Text fontSize={12} color={theme.muted}>
              {`#${post.seq} / ${post.kind === "decision" ? m(msg("Decision")) : post.kind === "finding" ? m(msg("Finding")) : post.kind === "artifact" ? m(msg("Artifact")) : post.kind}`}
            </Text>
            <Text fontSize={14} color={theme.foreground}>
              {post.body}
            </Text>
            {!eligible ? null : (
              <Button
                label={saved ? m(msg("Unpromote")) : m(msg("Promote"))}
                disabled={
                  busy ||
                  (saved
                    ? !canUnpromote
                    : !canPromote ||
                      !(settings?.promotable ?? ["decision", "finding", "artifact"]).includes(
                        post.kind as "decision" | "finding" | "artifact",
                      ))
                }
                onPress={() =>
                  void act(async () =>
                    reportFailure(
                      m(msg("Could not update the board")),
                      await runAtomCommand(
                        appAtomRegistry,
                        saved ? pts.ptsUnpromote : pts.ptsPromote,
                        { environmentId, input: { threadId: post.threadId, seq: post.seq } },
                        { reportFailure: false },
                      ),
                    ),
                  )
                }
              />
            )}
          </View>
        );
      })}
    </ScrollPage>
  );
}
