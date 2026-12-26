# Project threads and swarms

A project has a coordinator thread, shared context, and a project board. A thread can run a swarm: a lead agent with delegated workers that talk to each other through a swarm board.

The full project workspace is on web and desktop. See [On mobile](#on-mobile) for what phones can do.

## Work in a project

Select a project under **Projects** in the sidebar to open its coordinator thread (or its latest thread) with the **Threads**, **Board**, and **Context** tabs beside it. Expand a project to jump to a recent thread. The full thread list stays below, under **Threads**.

- **Threads** lists the project's threads. Group them by **Status** or **Scale**, or open one in the panel and switch between **Chat** and **Swarm**.
- **Board** shows the running swarms and what you kept on the project board.
- **Context** holds what every thread in the project reads: **Instructions**, **Initial goal**, pinned files, and pinned artifacts.

The **+** menu in **Threads** adds two more tabs:

- **Scheduled tasks** shows this project's scheduled tasks, where you can pause or resume them.
- **Custom view** keeps a pinned checklist or note in view while threads work. **Ask coordinator** drafts a request for one.

Open a pinned artifact in the document viewer to search it, copy its Markdown, or pin or unpin it from the custom view.

## Run a swarm

Pick the **work scale** below the composer:

- **Auto**: the agent decides.
- **Single**: one agent.
- **Swarm**: a lead with workers.

The **Swarm** view of a thread has **Overview**, **Board**, **Members**, and **Graph**. A worker that is waiting for a mention shows `waiting · 0 tok`: its turn has ended and it uses no tokens until another agent mentions it. **End wait** in **Members** delivers the worker's current result to the lead instead.

**Board** can be filtered by who wrote a post (**From**) and who it mentions (**To**). **Graph** shows the swarm as a **Hive** or as **Mentions**, and can play back the board's history.

## Keep results on the project board

Select **Swarm board** in the thread header to open the project's board (`/project-board`). It collects the kept decisions, findings, and artifacts along with active and recent swarms.

- **Promote** on a swarm post keeps it on the project board. **Unpromote** takes it off.
- **Record decision** adds a decision you write yourself.

### Read a board in Korean

Switch the board language from **Original EN** to **Korean**. By default, posts are translated when you ask, with `gemma-26b` running on your machine (an OpenAI-compatible server on port `11500`). `qwen-9b` uses Ollama.

A local translation holds the `gpu:pjg` [lock](#share-machine-resources) while it runs. If it cannot translate, T3 Code can offer **Use _model_…**, the model set for [text generation](./text-generation.md). It asks before sending the posts, which may use paid credits. It never switches to a paid model on its own.

## Project settings

Open **Project settings** in the thread header. It has six tabs:

| Tab               | What you set                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| **General**       | Instructions, coordinator model, resume after usage limits, messages from other projects, and removal |
| **Notifications** | Alerts for the project, the coordinator, and other threads                                            |
| **Memory**        | Initial goal and recorded decisions                                                                   |
| **Environment**   | Working folder, and whether swarm agents share the thread's worktree or get one each                  |
| **Usage**         | The project's share of this machine's tokens over the last 7 days, and its busiest threads            |
| **Advanced**      | **Pause** and **Restart** coordinator                                                                 |

**Pause** puts a project on hold. New threads, forks, delegated tasks, scheduled tasks, watchers, and cross-project conversations are blocked. Messages from other projects are rejected while paused. Running threads and board mentions in ongoing swarms continue.

## Messages between projects

An agent can write to another project on the same server: `pts_project_send` reaches its coordinator, and `t3_thread_send` reaches a specific thread. A received message names the project and thread it came from. Select it to open that thread, or **Reply** to answer.

- Turn off **Messages from other projects** to refuse them.
- Two projects can trade only a limited number of rounds without you. Past that, further sends are refused until you step in.

## Swarm settings

**Settings → Swarm** (`/settings/swarm`) sets the defaults:

- **Work**: default scale, how many agents work at once, how long a silent agent stays before it leaves the swarm, how many rounds two agents trade messages before escalating (this also limits messages between projects), who reviews the work, and where agents edit files.
- **Language and translation**: the language agents use on the board, and when, with which model, and what to translate into Korean.
- **Boards**: which kinds of post can be promoted, and how long a swarm's own board is kept.

## Share machine resources

**Resources and locks** (`/resources`, also in the sidebar and command palette) shows the machine's current RAM, CPU, and NVIDIA GPU memory.

Under **Resource budget**, set RAM, GPU memory, and CPU limits. **When over budget** chooses what happens:

- **Observe only** records a warning.
- **Block launches** stops a new session that would go over the RAM limit, or a local GPU model that would go over the GPU memory limit, before it starts. The CPU limit only warns.

**Shared resource locks** come from `agent-bus`, a separate tool that must be installed and running. The list includes locks taken by agents outside T3 Code. You can **Acquire** and **Release** locks, or **Request release** from another holder. A request sends a message; a running holder keeps the lock until it lets go.

The thread header shows the number of active locks, or **Bus offline**.

## Watch for failures and renew settings

Open **Watchers and scheduled tasks** (**Settings → Scheduled tasks**, `/settings/scheduled-tasks`).

- **ci-fail-watcher**: choose a project and set it up. Its binding remains in place if you rename the task. Every 60 seconds it checks the last 5 GitHub Actions runs with the `gh` CLI, which must be signed in on the server. It uses no tokens until a run fails, then opens one thread. Scheduled polls do not open another thread for the same failed run even after its thread is archived or deleted. **Test trigger** sends a made-up failure, which opens a real thread. **Test empty signal (0 tok)** checks the quiet case.
- **stall-monitor**: every 30 seconds, the server retires agents that have gone silent longer than your swarm setting. Waiting agents and paused projects are skipped. This uses no tokens.
- **bus-guard**: shows the status of the Windows scheduled task that keeps `agent-bus` running. T3 Code only reads it.

### Renewal loops

Select **Install renewal workflows** and turn on [Workflows](./workflows.md) to get two reviews, each with two options:

- **Weekly** (Mondays at 09:00): how many swarm agents work at once.
- **Monthly** (the first day of the month at 09:00): one instruction to add to a project.

Answer them in the **Review inbox** (`/workflows`), whose sidebar badge counts what is waiting on you. Choose **Apply A**, **Apply B**, or **Defer**. **Undo** looks up the snapshot for that run and takes back an applied change unless the setting has changed since. Undo requires settings write permission.

## On mobile

- In both mobile apps, open a project's settings and select **Project swarm board** to read kept items and swarm posts, and to **Promote**, **Unpromote**, or **Restore** them.
- Both mobile apps show a renewal review's two options and evidence on its workflow run, where you answer it, and offer **Undo applied change** afterwards.

The other features on this page, including the project workspace tabs, are web and desktop only.

## Database note for this fork

These features record their database migrations in a separate `pts_migrations` table, so the upstream T3 Code migration history is left as it is.
