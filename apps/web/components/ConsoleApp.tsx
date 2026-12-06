"use client";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  BookOpen,
  Braces,
  Check,
  ChevronDown,
  ChevronsUpDown,
  Code2,
  Copy,
  ExternalLink,
  FlaskConical,
  FolderKanban,
  KeyRound,
  Layers2,
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  Plus,
  RadioTower,
  RotateCcw,
  Send,
  Webhook,
  X,
} from "lucide-react";
import Overview from "./Overview";
import {
  ConsoleViews,
  DeliveryDialog,
  EventDialog,
  NewEventDialog,
} from "./console/ConsoleViews";
import { bindWorkspace, call, type UserSession, type View } from "./model";
const headings: Record<View, string> = {
  overview: "Overview",
  events: "Events",
  endpoints: "Endpoints",
  failed: "Failed deliveries",
  keys: "API keys",
  quickstart: "API quickstart",
};
const nav = [
  { id: "overview", icon: LayoutDashboard },
  { id: "events", icon: Activity },
  { id: "failed", icon: RotateCcw },
  { id: "endpoints", icon: Webhook },
  { id: "keys", icon: KeyRound },
] as const;
function Logo() {
  return (
    <span className="k-logo">
      <svg width="33" height="34" viewBox="0 0 45 42" aria-hidden="true">
        <g
          fill="none"
          stroke="currentColor"
          strokeWidth="4"
          strokeLinejoin="round"
        >
          <path d="m4 25 9-16h12l-9 16z" />
          <path d="m20 33 9-16h12l-9 16z" />
        </g>
      </svg>
      HookRelay
    </span>
  );
}
function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      className="k-dialog"
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        <button
          className="k-icon-button"
          onClick={close}
          aria-label="Close dialog"
        >
          <X size={20} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
function Access({
  mode,
  close,
  success,
  switchMode,
}: {
  mode: "signup" | "login";
  close: () => void;
  success: (s: UserSession) => void;
  switchMode: (mode: "signup" | "login") => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError("");
    try {
      success(await call<UserSession>(mode, "POST", data));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const signup = mode === "signup";
  return (
    <Modal
      title={signup ? "Create workspace" : "Sign in to HookRelay"}
      close={close}
    >
      <form className="k-form" onSubmit={submit}>
        {signup && (
          <>
            <label>
              Your name
              <input name="name" required maxLength={80} />
            </label>
            <label>
              Workspace name
              <input name="workspaceName" required maxLength={80} />
            </label>
          </>
        )}
        <label>
          Email
          <input type="email" name="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input
            type="password"
            name="password"
            autoComplete={signup ? "new-password" : "current-password"}
            minLength={signup ? 10 : 1}
            maxLength={256}
            required
          />
        </label>
        {signup && <small>Use at least 10 characters.</small>}
        {error && (
          <div className="k-error" role="alert">
            {error}
          </div>
        )}
        <button className="button primary" disabled={busy}>
          {busy ? "Working…" : signup ? "Create workspace" : "Sign in"}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => switchMode(signup ? "login" : "signup")}
        >
          {signup ? "Use an existing account" : "Create an account"}
        </button>
      </form>
    </Modal>
  );
}
let pending: Promise<UserSession> | null = null;
async function readSession(signal?: AbortSignal): Promise<UserSession | null> {
  const res = await fetch("/api/session", { cache: "no-store", signal });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error("The workspace could not load.");
  return res.json() as Promise<UserSession>;
}
function bootstrap() {
  if (!pending)
    pending = readSession()
      .then((s) => s ?? call<UserSession>("demo", "POST", {}))
      .finally(() => {
        pending = null;
      });
  return pending;
}
function Quickstart({ go, send }: { go: (v: View) => void; send: () => void }) {
  const [copied, setCopied] = useState(false),
    [copyError, setCopyError] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const example = [
    "curl -X POST '" + origin + "/v1/events' \\",
    '  -H "Authorization: Bearer ${HOOKRELAY_API_KEY}" \\',
    '  -H "Content-Type: application/json" \\',
    '  -H "Idempotency-Key: order-4821-created" \\',
    `  -d '{"type":"order.created","payload":{"order_id":"4821"}}'`,
  ].join("\n");
  return (
    <section>
      <header className="k-page-head">
        <div>
          <h1>API quickstart</h1>
          <p>Send a signed webhook through your workspace.</p>
        </div>
        <button className="button primary" onClick={send}>
          <Send size={16} />
          Send event
        </button>
      </header>
      <div className="k-panel k-guide">
        <h2>Connect a receiver</h2>
        <p>
          Register an approved demo receiver, subscribe it to{" "}
          <code>order.created</code>, and verify it. The receiver can return
          success, throttling, or failure so you can inspect the retry policy.
        </p>
        <button className="button small" onClick={() => go("endpoints")}>
          Manage endpoints
        </button>
        <hr />
        <h2>Create an API key</h2>
        <p>
          Generate a key with event-write access. Copy the value once and save
          it as <code>HOOKRELAY_API_KEY</code> in your own environment.
        </p>
        <button className="button small" onClick={() => go("keys")}>
          Manage API keys
        </button>
        <hr />
        <h2>Submit an event</h2>
        <p>
          A successful submission returns an event ID with HTTP 202. Open Events
          to inspect delivery attempts. Reusing a key with the same payload
          returns the original event.
        </p>
        <div className="k-code-head">
          <span>Shell</span>
          <button
            className="button small"
            onClick={() =>
              navigator.clipboard
                .writeText(example)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1600);
                })
                .catch(() => setCopyError(true))
            }
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}{" "}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <pre>{example}</pre>
        {copyError && (
          <p role="status">Select the command to copy it manually.</p>
        )}
        <p className="k-note">
          The private hosted demo also requires Sites access. The command works
          directly against a local Node deployment. In the hosted console, use
          Send event to try the same request with your session.
        </p>
      </div>
    </section>
  );
}
function locationView(): View {
  const s = location.hash.slice(1);
  return Object.hasOwn(headings, s) ? (s as View) : "overview";
}
export default function Console() {
  const [view, setView] = useState<View>("overview"),
    [session, setSession] = useState<UserSession | null>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [opening, setOpening] = useState(true),
    [retry, setRetry] = useState(0);
  const [menu, setMenu] = useState(false),
    [mobile, setMobile] = useState(false),
    [access, setAccess] = useState<"signup" | "login" | null>(null),
    [send, setSend] = useState(false),
    [delivery, setDelivery] = useState<string | null>(null),
    [event, setEvent] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setOpening(true);
    bootstrap()
      .then((s) => {
        if (live) {
          bindWorkspace(s.workspace.id);
          setSession(s);
          setError("");
        }
      })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setOpening(false));
    return () => {
      live = false;
    };
  }, [retry]);
  useEffect(() => {
    if (opening || session) return;
    const controller = new AbortController();
    let checking = false;
    async function refresh() {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const active = await readSession(controller.signal);
        if (active && !controller.signal.aborted) {
          bindWorkspace(active.workspace.id);
          setSession(active);
          setAccess(null);
          setMenu(false);
          setError("");
        }
      } catch {
        // A transient read failure can be retried on the next focus.
      } finally {
        checking = false;
      }
    }
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [opening, session]);
  useEffect(() => {
    const change = () => {
      setView(locationView());
      setMobile(false);
      setMenu(false);
      setEvent(null);
      setDelivery(null);
    };
    change();
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    if (!menu && !mobile) return;
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setMobile(false);
        setMenu(false);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [menu, mobile]);
  function go(v: View) {
    setView(v);
    setMenu(false);
    setMobile(false);
    if (location.hash !== "#" + v) location.hash = v;
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    const invalidate = (e: Event) => {
      bindWorkspace(null);
      setSession(null);
      setError("");
      setSend(false);
      setDelivery(null);
      setEvent(null);
      setMenu(false);
      if ((e as CustomEvent<number>).detail === 401) setAccess("login");
      else {
        setAccess(null);
        setRetry((value) => value + 1);
      }
    };
    window.addEventListener("hookrelay-session-change", invalidate);
    return () =>
      window.removeEventListener("hookrelay-session-change", invalidate);
  }, []);
  function signed(s: UserSession) {
    bindWorkspace(s.workspace.id);
    setSend(false);
    setDelivery(null);
    setEvent(null);
    setSession(s);
    setAccess(null);
    setMenu(false);
    setRevision((r) => r + 1);
    setError("");
    go("overview");
  }
  async function logout() {
    setMenu(false);
    try {
      await call("logout", "POST", {});
      bindWorkspace(null);
      setSend(false);
      setDelivery(null);
      setEvent(null);
      setSession(null);
      setAccess("login");
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const change = () => setRevision((r) => r + 1);
  const sessionUnknown = opening || (!session && !!error);
  const showAccess = (m: "login" | "signup") => {
    setMenu(false);
    setMobile(false);
    setAccess(m);
  };
  const button = (n: (typeof nav)[number]) => (
    <a
      key={n.id}
      href={"#" + n.id}
      className={"k-nav-link" + (view === n.id ? " selected" : "")}
      aria-current={view === n.id ? "page" : undefined}
      onClick={() => go(n.id)}
    >
      <n.icon size={18} />
      {headings[n.id]}
    </a>
  );
  return (
    <div className="k-console">
      <a
        href="#main-content"
        className="k-skip"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
      >
        {" "}
        Skip to content
      </a>
      {mobile && (
        <button
          className="k-shade"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <aside className={"k-sidebar" + (mobile ? " is-open" : "")}>
        <a
          className="k-brand"
          href="#overview"
          aria-label="HookRelay overview"
          onClick={() => go("overview")}
        >
          <Logo />
        </a>
        <div className="k-workspace-wrap">
          <button
            className="k-space-switch"
            disabled={sessionUnknown}
            onClick={() => setMenu((m) => !m)}
            aria-expanded={menu}
          >
            <span className="k-space-icon">
              <Layers2 size={17} />
            </span>
            <span>
              <small>Workspace</small>
              <b>{session?.workspace.name || "HookRelay"}</b>
            </span>
            <ChevronsUpDown size={15} />
          </button>
          {menu && !sessionUnknown && (
            <>
              <button
                className="k-dismiss"
                aria-label="Close workspace menu"
                onClick={() => setMenu(false)}
              />
              <div className="k-space-menu">
                {!session && (
                  <button onClick={() => showAccess("signup")}>
                    <Plus size={15} />
                    Create workspace
                  </button>
                )}
                {(!session || session.workspace.demo) && (
                  <button onClick={() => showAccess("login")}>
                    <LogIn size={15} />
                    {session ? "Use my account" : "Sign in"}
                  </button>
                )}
                {session && (
                  <button onClick={logout}>
                    <LogOut size={15} />
                    Sign out
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        <nav aria-label="Workspace navigation">
          <p>Monitoring</p>
          {nav.slice(0, 3).map(button)}
          <p>Configuration</p>
          {nav.slice(3).map(button)}
        </nav>
        <div className="k-side-footer">
          <a
            className={
              "k-nav-link" + (view === "quickstart" ? " selected" : "")
            }
            href="#quickstart"
            onClick={() => go("quickstart")}
          >
            <BookOpen size={17} />
            API quickstart
          </a>
          {session && (
            <div className="k-user">
              <span>{session.user.name.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong>{session.user.name}</strong>
                <small>
                  {session.workspace.demo
                    ? "Demo workspace"
                    : "Workspace owner"}
                </small>
              </div>
            </div>
          )}
        </div>
      </aside>
      <div className="k-body">
        <header className="k-top">
          <div className="k-crumb">
            <button
              onClick={() => setMobile(true)}
              aria-label="Open navigation"
              className="k-nav-toggle"
            >
              <Menu size={20} />
            </button>
            <FolderKanban size={16} />
            <span className="k-desktop-crumb">Workspace</span>
            <span className="k-mobile-brand">HookRelay</span>
            <i>/</i>
            <b>{headings[view]}</b>
          </div>
          <span className="k-environment">
            {session?.workspace.demo ? (
              <FlaskConical size={14} />
            ) : (
              <RadioTower size={14} />
            )}{" "}
            {session?.workspace.demo
              ? "Demo environment"
              : session
                ? "Workspace console"
                : "Delivery console"}
          </span>
        </header>
        <main id="main-content" tabIndex={-1} className="k-content">
          {session ? (
            <>
              {view === "overview" ? (
                <Overview
                  key={session.workspace.id + session.user.id}
                  revision={revision}
                  send={() => setSend(true)}
                  go={go}
                  open={setDelivery}
                />
              ) : view === "quickstart" ? (
                <Quickstart go={go} send={() => setSend(true)} />
              ) : (
                <ConsoleViews
                  key={view + session.workspace.id}
                  view={view}
                  revision={revision}
                  onChange={change}
                />
              )}
            </>
          ) : (
            <div className="k-boot">
              <Logo />
              <h1>
                {opening
                  ? "Opening your workspace…"
                  : error
                    ? "Unable to open workspace"
                    : "Welcome to HookRelay"}
              </h1>
              {error && <p role="alert">{error}</p>}
              {!opening && error && (
                <button
                  className="button primary"
                  onClick={() => setRetry((r) => r + 1)}
                >
                  Try again
                </button>
              )}
              {!sessionUnknown && (
                <div>
                  <button
                    className="button primary"
                    onClick={() => setRetry((r) => r + 1)}
                  >
                    Open demo workspace
                  </button>{" "}
                  <button
                    className="button"
                    onClick={() => showAccess("login")}
                  >
                    Sign in
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
      {access && (
        <Access
          key={access}
          mode={access}
          close={() => setAccess(null)}
          success={signed}
          switchMode={setAccess}
        />
      )}
      {send && (
        <NewEventDialog
          onClose={() => setSend(false)}
          onCreated={(id) => {
            setSend(false);
            change();
            setEvent(id);
          }}
        />
      )}
      {event && (
        <EventDialog
          eventId={event}
          onClose={() => setEvent(null)}
          onChange={change}
        />
      )}
      {delivery && (
        <DeliveryDialog
          deliveryId={delivery}
          onClose={() => setDelivery(null)}
          onChange={change}
        />
      )}
    </div>
  );
}
