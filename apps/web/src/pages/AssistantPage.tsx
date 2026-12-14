import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Archive, ArchiveRestore, ChevronLeft, Plus } from "lucide-react";
import {
  ErrorCode,
  type ChatMessage,
  type ConversationStatus,
  type ConversationSummary,
  type FeedbackRating,
  type FeedbackReason,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { AssistantMessage } from "../components/assistant/AssistantMessage";
import { Composer } from "../components/assistant/Composer";
import { ConversationList } from "../components/assistant/ConversationList";
import { Notice } from "../components/Notice";
import { PageHeader } from "../components/ui/PageHeader";
import { primaryButton, rowButton, secondaryButton } from "../components/buttons";
import { ApiError } from "../lib/api";
import {
  createConversation,
  fetchAssistantStatus,
  fetchConversation,
  listConversations,
  newClientMessageId,
  sendErrorCopy,
  sendFeedback,
  sendMessage,
  setConversationStatus,
} from "../lib/assistant";
import { fetchEntitlements } from "../lib/usage";

/** Example questions on the empty state: generic HR topics, no company data. */
export const EXAMPLE_QUESTIONS = [
  "How many days of annual leave do I get?",
  "What are the normal working hours?",
  "How do I report that I’m sick and can’t come to work?",
];

type ListState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; items: ConversationSummary[]; nextCursor: string | null };

type Thread =
  | { id: string; kind: "ready"; conversation: ConversationSummary; messages: ChatMessage[] }
  | { id: string; kind: "error"; error: unknown };

interface Pending {
  conversationId: string | null;
  /** Where the question was asked (null = the new-conversation page). */
  askedFrom: string | null;
  content: string;
}

interface SendError {
  conversationId: string | null;
  content: string;
  clientMessageId: string;
  message: string;
  retry: boolean;
}

const noSession = () => new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);

function threadErrorCopy(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === ErrorCode.RESOURCE_NOT_FOUND)
      return "This conversation wasn’t found. It may belong to another account.";
    if (error.code === ErrorCode.UNAUTHENTICATED) return "Your session has ended. Sign in again to continue.";
    if (error.code === ErrorCode.COMPANY_SUSPENDED)
      return "This company’s workspace is paused. Contact your company admin.";
    if (error.code === ErrorCode.FORBIDDEN) return "The HR assistant isn’t available for your account.";
  }
  return "We couldn’t load this conversation. Try again in a moment.";
}

function UserBubble({ children, muted }: { children: string; muted?: boolean }) {
  return (
    <div
      className={`ml-auto max-w-[36rem] rounded-[18px] rounded-br-md px-4 py-2.5 text-[15px] whitespace-pre-wrap break-words ${
        muted ? "bg-muted text-muted-foreground" : "bg-brand-soft text-foreground"
      }`}
    >
      {children}
    </div>
  );
}

/**
 * The HR assistant (M5): a private chat where answers come only from the company's documents, with sources.
 * Each person sees only their own conversations (decided by the API). Answers can be rated; abstentions point
 * the employee to HR.
 */
export function AssistantPage() {
  const { conversationId = null } = useParams();
  const navigate = useNavigate();
  const { getAccessToken } = useAuth();

  const [availability, setAvailability] = useState<"unknown" | "available" | "unavailable">("unknown");
  // M7: the company's AI allowance for this month is used up (from /company/entitlements or a 402 reply).
  const [allowanceUsedUp, setAllowanceUsedUp] = useState(false);
  const [filter, setFilter] = useState<ConversationStatus>("active");
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [listReload, setListReload] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [thread, setThread] = useState<Thread | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [sendError, setSendError] = useState<SendError | null>(null);
  const [draft, setDraft] = useState<{ text: string; key: number } | undefined>();
  const [archiving, setArchiving] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const loadedId = thread?.id ?? null;

  // Whether the assistant can answer (its AI providers are configured on the server).
  useEffect(() => {
    const ac = new AbortController();
    getAccessToken()
      .then((accessToken) => {
        if (!accessToken) throw noSession();
        return fetchAssistantStatus({ accessToken, signal: ac.signal });
      })
      .then((s) => {
        if (!ac.signal.aborted) setAvailability(s.available ? "available" : "unavailable");
      })
      .catch(() => {
        if (!ac.signal.aborted) setAvailability("unknown");
      });
    // Display only: the server checks the allowance again before every answer.
    getAccessToken()
      .then((accessToken) => (accessToken ? fetchEntitlements({ accessToken, signal: ac.signal }) : null))
      .then((e) => {
        if (e && !ac.signal.aborted) setAllowanceUsedUp(e.level === "exhausted");
      })
      .catch(() => undefined);
    return () => ac.abort();
  }, [getAccessToken]);

  // The person's conversations.
  useEffect(() => {
    const ac = new AbortController();
    getAccessToken()
      .then((accessToken) => {
        if (!accessToken) throw noSession();
        return listConversations({ accessToken, signal: ac.signal, status: filter });
      })
      .then((r) => {
        if (!ac.signal.aborted) setList({ kind: "ready", items: r.conversations, nextCursor: r.nextCursor });
      })
      .catch(() => {
        if (!ac.signal.aborted) setList({ kind: "error" });
      });
    return () => ac.abort();
  }, [getAccessToken, filter, listReload]);

  // The open conversation (skipped when it is already on screen, e.g. right after creating it).
  useEffect(() => {
    if (!conversationId || loadedId === conversationId) return;
    const ac = new AbortController();
    getAccessToken()
      .then((accessToken) => {
        if (!accessToken) throw noSession();
        return fetchConversation(conversationId, { accessToken, signal: ac.signal });
      })
      .then((d) => {
        if (!ac.signal.aborted) {
          setThread({
            id: conversationId,
            kind: "ready",
            conversation: d.conversation,
            messages: d.messages,
          });
        }
      })
      .catch((error: unknown) => {
        if (!ac.signal.aborted) setThread({ id: conversationId, kind: "error", error });
      });
    return () => ac.abort();
  }, [getAccessToken, conversationId, loadedId]);

  const current = conversationId && thread?.id === conversationId ? thread : null;
  const messages = current?.kind === "ready" ? current.messages : [];
  // Also matched on `askedFrom`: the router applies navigate() as a transition, so for a moment the URL is
  // still /assistant after the new conversation's id is known. Without this the question would flicker away.
  const showPending =
    pending && (pending.conversationId === conversationId || pending.askedFrom === conversationId)
      ? pending
      : null;
  const showError = sendError && sendError.conversationId === conversationId ? sendError : null;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, showPending, showError]);

  function upsertListItem(c: ConversationSummary) {
    setList((prev) =>
      prev.kind === "ready" && filter === c.status
        ? { ...prev, items: [c, ...prev.items.filter((x) => x.id !== c.id)] }
        : prev,
    );
  }

  async function ask(content: string, clientMessageId = newClientMessageId(), target = conversationId) {
    if (pending) return;
    setSendError(null);
    setPending({ conversationId: target, askedFrom: target, content });
    let convId = target;
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw noSession();
      if (!convId) {
        // A new conversation is titled with its first question; the answer comes from the next call.
        const conv = await createConversation(content, { accessToken });
        convId = conv.id;
        setThread({ id: conv.id, kind: "ready", conversation: conv, messages: [] });
        upsertListItem(conv);
        setPending({ conversationId: conv.id, askedFrom: target, content });
        void navigate(`/assistant/${conv.id}`);
      }
      const r = await sendMessage(convId, { content, clientMessageId }, { accessToken });
      const id = convId;
      setThread((prev) =>
        prev && prev.id === id && prev.kind === "ready"
          ? {
              ...prev,
              conversation: r.conversation,
              messages: [
                ...prev.messages.filter((m) => m.id !== r.userMessage.id && m.id !== r.assistantMessage.id),
                r.userMessage,
                r.assistantMessage,
              ],
            }
          : prev,
      );
      upsertListItem(r.conversation);
    } catch (err) {
      if (err instanceof ApiError && err.code === ErrorCode.AI_ALLOWANCE_EXHAUSTED) setAllowanceUsedUp(true);
      setSendError({ conversationId: convId, content, clientMessageId, ...sendErrorCopy(err) });
    } finally {
      setPending(null);
    }
  }

  async function archive(status: ConversationStatus) {
    if (current?.kind !== "ready") return;
    setArchiving(true);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw noSession();
      const c = await setConversationStatus(current.id, status, { accessToken });
      setThread({ ...current, conversation: c });
      setList((prev) =>
        prev.kind === "ready"
          ? {
              ...prev,
              items:
                c.status === filter
                  ? [c, ...prev.items.filter((x) => x.id !== c.id)]
                  : prev.items.filter((x) => x.id !== c.id),
            }
          : prev,
      );
    } catch {
      setSendError({
        conversationId: current.id,
        content: "",
        clientMessageId: "",
        message: "We couldn’t update this conversation. Try again.",
        retry: false,
      });
    } finally {
      setArchiving(false);
    }
  }

  async function loadMore() {
    if (list.kind !== "ready" || !list.nextCursor) return;
    setLoadingMore(true);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw noSession();
      const r = await listConversations({ accessToken, status: filter, cursor: list.nextCursor });
      setList((prev) =>
        prev.kind === "ready"
          ? { kind: "ready", items: [...prev.items, ...r.conversations], nextCursor: r.nextCursor }
          : prev,
      );
    } catch {
      // Keep what is shown; the button stays so the person can try again.
    } finally {
      setLoadingMore(false);
    }
  }

  function feedbackFor(messageId: string) {
    return async (rating: FeedbackRating, reason: FeedbackReason | null) => {
      const accessToken = await getAccessToken();
      if (!accessToken) throw noSession();
      return (await sendFeedback(messageId, { rating, reason }, { accessToken })).feedback;
    };
  }

  const archived = current?.kind === "ready" && current.conversation.status === "archived";
  const replied = new Set(messages.filter((m) => m.role === "assistant").map((m) => m.replyToId));
  const composerDisabled =
    !!pending || availability !== "available" || allowanceUsedUp || archived || current?.kind === "error";

  return (
    <div className="space-y-4">
      <PageHeader
        id="h-assistant"
        title="HR assistant"
        description="Ask about your company’s HR policies. Answers come from your company’s documents, with their sources."
        actions={
          <Link to="/assistant" className={primaryButton} onClick={() => setSendError(null)}>
            <Plus aria-hidden="true" className="size-4" />
            New conversation
          </Link>
        }
      />

      {allowanceUsedUp ? (
        <Notice tone="warning" title="This month’s AI allowance is used up" assertive={false}>
          The assistant is paused until next month. Your HR team can still help.{" "}
          <Link to="/requests/new" className="font-medium underline underline-offset-2">
            Create an HR request
          </Link>
          . Your earlier conversations are still here.
        </Notice>
      ) : availability === "unavailable" ? (
        <Notice tone="info" title="The assistant isn’t available yet" assertive={false}>
          Your company’s HR assistant is still being set up. Please contact HR directly in the meantime. Your
          earlier conversations are still here.
        </Notice>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside
          className={`rounded-[20px] bg-card p-3 shadow-card lg:flex lg:h-[calc(100dvh-14rem)] lg:min-h-[30rem] lg:flex-col ${
            conversationId ? "hidden" : ""
          }`}
        >
          <ConversationList
            filter={filter}
            onFilter={(f) => {
              setFilter(f);
              setList({ kind: "loading" });
            }}
            state={
              list.kind === "ready" ? { kind: "ready", items: list.items, hasMore: !!list.nextCursor } : list
            }
            selectedId={conversationId}
            loadingMore={loadingMore}
            onLoadMore={() => void loadMore()}
            onRetry={() => {
              setList({ kind: "loading" });
              setListReload((k) => k + 1);
            }}
          />
        </aside>

        <section
          aria-labelledby="thread-title"
          className="flex min-h-[30rem] flex-col rounded-[20px] border border-border p-3 sm:p-4 lg:h-[calc(100dvh-14rem)]"
        >
          <div className="mb-3 flex items-center gap-2">
            {conversationId ? (
              <Link to="/assistant" className={`${rowButton} -ml-2 lg:hidden`}>
                <ChevronLeft aria-hidden="true" className="size-4" />
                All conversations
              </Link>
            ) : null}
            <h2 id="thread-title" className="min-w-0 flex-1 truncate font-semibold tracking-tight">
              {current?.kind === "ready" ? current.conversation.title : "New conversation"}
            </h2>
            {current?.kind === "ready" ? (
              <button
                type="button"
                className={rowButton}
                disabled={archiving || !!pending}
                onClick={() => void archive(archived ? "active" : "archived")}
              >
                {archived ? (
                  <ArchiveRestore aria-hidden="true" className="mr-1.5 size-4" />
                ) : (
                  <Archive aria-hidden="true" className="mr-1.5 size-4" />
                )}
                {archived ? "Restore" : "Archive"}
              </button>
            ) : null}
          </div>

          <div
            className="fy-scroll -mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 pb-2"
            aria-live="polite"
          >
            {conversationId && !current ? (
              <p role="status" className="py-12 text-center text-muted-foreground">
                Loading conversation…
              </p>
            ) : null}

            {current?.kind === "error" ? (
              <Notice tone="error" title="Conversation unavailable">
                {threadErrorCopy(current.error)}{" "}
                <button
                  type="button"
                  className="font-medium underline underline-offset-2"
                  onClick={() => setThread(null)}
                >
                  Try again
                </button>
              </Notice>
            ) : null}

            {!conversationId && !showPending && !showError ? (
              <div className="mx-auto flex max-w-lg flex-col items-center gap-4 py-10 text-center">
                <p className="text-lg font-semibold tracking-tight">What would you like to know?</p>
                <p className="text-sm text-pretty text-muted-foreground">
                  Ask in your own words. The assistant only answers from your company’s HR documents and shows
                  where each answer comes from. Your conversations are private to you.
                </p>
                <ul className="flex w-full flex-col gap-2" aria-label="Example questions">
                  {EXAMPLE_QUESTIONS.map((q, i) => (
                    <li key={q}>
                      <button
                        type="button"
                        onClick={() => setDraft({ text: q, key: i + 1 + (draft?.key ?? 0) * 10 })}
                        className="fy-focus w-full rounded-xl bg-card px-4 py-3 text-left text-sm shadow-card hover:bg-brand-soft"
                      >
                        {q}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="space-y-1.5">
                  <UserBubble muted={m.status === "failed"}>{m.content}</UserBubble>
                  {m.status === "failed" && m.clientMessageId && !replied.has(m.id) && !showError ? (
                    <p className="flex flex-wrap items-center justify-end gap-2 text-sm text-muted-foreground">
                      Not answered.
                      <button
                        type="button"
                        className={rowButton}
                        disabled={composerDisabled}
                        onClick={() => void ask(m.content, m.clientMessageId!, current?.id ?? null)}
                      >
                        Retry
                      </button>
                    </p>
                  ) : null}
                </div>
              ) : (
                <AssistantMessage
                  key={m.id}
                  message={m}
                  question={messages.find((q) => q.id === m.replyToId)?.content}
                  onFeedback={feedbackFor(m.id)}
                />
              ),
            )}

            {showPending ? (
              <div className="space-y-3">
                <UserBubble>{showPending.content}</UserBubble>
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className="size-2 animate-pulse rounded-full bg-brand-600 motion-reduce:animate-none"
                  />
                  Searching your HR documents…
                </p>
              </div>
            ) : null}

            {showError ? (
              <div className="space-y-3">
                {showError.content ? <UserBubble muted>{showError.content}</UserBubble> : null}
                <Notice tone="error" title="No answer this time">
                  {showError.message}
                  {showError.retry && showError.content ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="font-medium underline underline-offset-2"
                        disabled={!!pending}
                        onClick={() =>
                          void ask(showError.content, showError.clientMessageId, showError.conversationId)
                        }
                      >
                        Retry
                      </button>
                    </>
                  ) : null}
                </Notice>
              </div>
            ) : null}
            <div ref={endRef} />
          </div>

          <div className="mt-3 space-y-2">
            {archived ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] bg-card p-4 shadow-card">
                <p className="text-sm text-muted-foreground">This conversation is archived.</p>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={archiving}
                  onClick={() => void archive("active")}
                >
                  Restore to continue
                </button>
              </div>
            ) : (
              <Composer
                onSend={(q) => void ask(q)}
                disabled={composerDisabled}
                draft={draft}
                placeholder={
                  allowanceUsedUp
                    ? "Paused until next month: raise an HR request instead"
                    : availability === "unavailable"
                      ? "The assistant isn’t available yet"
                      : undefined
                }
              />
            )}
            <p className="px-2 text-center text-xs text-pretty text-muted-foreground">
              Answers come from your company’s HR documents. The assistant can’t make HR decisions and isn’t
              legal advice. Don’t share ID numbers, bank or medical details.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
