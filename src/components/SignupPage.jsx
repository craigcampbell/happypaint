// Sign-up / log-in page. Accounts are optional and only unlock saving your
// gallery across devices, drawing never requires one. Email + password is the
// primary path; Google appears only once it's configured in PocketBase.
import { useEffect, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { safeSignInReturn } from "../utils/signInReturn";
import { formatGiftCode, normalizeGiftCode } from "../data/giftPass";
import {
  OAUTH_PROVIDERS,
  getEnabledOAuthProviderIds,
  getSession,
  isCloudConfigured,
  onAuthStateChange,
  sessionLabel,
  signInWithEmail,
  signInWithProvider,
  signOut,
  signUpWithEmail,
} from "../utils/auth";

export default function SignupPage({ onNavigate }) {
  const [session, setSession] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState(() =>
    new URLSearchParams(window.location.search).get("mode") === "login" ? "login" : "signup",
  ); // "signup" | "login"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [oauthIds, setOauthIds] = useState([]);
  // Where to go afterwards. Only our own few destinations are honored (never an
  // arbitrary URL, that would be an open redirect): a room the person was
  // trying to enter (the private-room gate sends `/join/CODE`), their rooms, or
  // the Jam Pass page.
  const returnPath = (() => {
    const requested = new URLSearchParams(window.location.search).get("return") || "";
    return safeSignInReturn(requested);
  })();
  const friendsReturn = returnPath.startsWith("/friends");
  const passReturn = returnPath === "/jam-pass" || returnPath === "/family";
  const bookReturn = returnPath === "/coloring-book";
  const creditsReturn = returnPath === "/credits" || returnPath.startsWith("/credits?");
  const messagesReturn = returnPath === "/messages";
  const promptReturn = returnPath.startsWith("/draw?");
  // A gift link's code rides this page's fragment and comes back the same way (gift spec 9.1).
  const giftCode = returnPath === "/gift" ? normalizeGiftCode(window.location.hash.slice(1)) : null;
  const returnTarget = giftCode ? `/gift#${formatGiftCode(giftCode)}` : returnPath;
  const giftReturn = returnPath === "/gift" ? "unwrap" : returnPath.startsWith("/gift/buy") ? "buy" : returnPath.startsWith("/gifts/") ? "card" : "";
  // A rejected token may still look valid to the local PocketBase store.
  // The prompt's explicit reauthentication link opens the form in that case.
  const reauthenticate = (promptReturn || friendsReturn || passReturn || bookReturn || creditsReturn || messagesReturn) && new URLSearchParams(window.location.search).get("reauth") === "1";
  const showSignedIn = session && !reauthenticate;
  const newRoomPath = () => {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 6; i += 1) code += alphabet[Math.floor(Math.random() * alphabet.length)];
    return `/join/${code}`;
  };
  // A NEW account starts in its own fresh room ("keep your art forever");
  // someone logging BACK in lands on their rooms to pick up where they left off
  //, never a random empty room, which is what made logging in feel like a loop.
  const afterAuthPath = (authMode) => returnTarget || (authMode === "signup" ? newRoomPath() : "/me");
  // A planned event's page is always a full page load, so the analytics tag never sees
  // its link (spec D18); everything else stays in the app.
  // A gift link with its code is a full page load too.
  const go = (path) => (path.startsWith("/gift#") || path.startsWith("/plan/") ? window.location.assign(path) : onNavigate(path));
  // A guest can't enter a private room (the door asks for an account), so the
  // guest exit goes to the open studio rather than a random private code.
  // From a gift, the way out goes back to the gift (its code still in the fragment), never to a room.
  const guestPath = giftReturn ? returnTarget : friendsReturn ? "/friends" : promptReturn ? "/draw" : (passReturn || bookReturn) ? "/jam-pass" : "/join/MAIN";
  // Age screen (COPPA hygiene): accounts are 13+ or parent/guardian-made.
  // "" until answered; signup stays disabled until one option is picked.
  const [ageBand, setAgeBand] = useState("");

  useEffect(() => {
    let active = true;
    getSession().then((v) => active && setSession(v));
    const unsub = onAuthStateChange((v) => active && setSession(v));
    getEnabledOAuthProviderIds().then((ids) => active && setOauthIds(ids));
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const submitEmail = async (event) => {
    event.preventDefault();
    if (mode === "signup" && ageBand !== "13plus" && ageBand !== "parent") return;
    setBusy(true);
    setMessage("");
    const result = await (mode === "signup" ? signUpWithEmail : signInWithEmail)(email, password);
    setMessage(result.message);
    setBusy(false);
    if (result.ok) {
      // Keep the attestation on-device (what was answered + when), the only
      // record we need, and nothing personal beyond a yes/no leaves the browser.
      try {
        window.localStorage.setItem(
          "drawesome:age-attestation:v1",
          JSON.stringify({ band: ageBand || "login", ts: Date.now() }),
        );
      } catch { /* best-effort */ }
      go(afterAuthPath(mode));
    }
  };

  const handleProvider = async (provider) => {
    // OAuth can CREATE an account too, so the age screen gates it in signup mode.
    if (mode === "signup" && ageBand !== "13plus" && ageBand !== "parent") {
      setMessage("Pick who this account is for first (13+ or parent-made).");
      return;
    }
    const popup = window.open("", "_blank", "width=520,height=680");
    setBusy(true);
    const result = await signInWithProvider(provider, popup);
    setMessage(result.message);
    setBusy(false);
    if (result.ok) go(afterAuthPath(mode));
  };

  const oauthProviders = OAUTH_PROVIDERS.filter((p) => oauthIds.includes(p.id));

  if (!isCloudConfigured) {
    return (
      <div className="site-page field-guide account-page">
        <SiteNav onNavigate={onNavigate} current="/signup" />
        <main className="site-page-body site-page-narrow">
          <h1>Draw as a guest</h1>
          <p className="site-lead">Accounts are turned off on this site. You can still make a solo drawing, join a public room, or invite friends by code.</p>
          <div className="site-page-actions">
            <a href="/draw" className="guide-primary">Open a solo canvas</a>
            <a href="/friends">Make a room with friends</a>
          </div>
        </main>
        <SiteFooter onNavigate={onNavigate} />
      </div>
    );
  }

  return (
    <div className="site-page field-guide account-page">
      <SiteNav onNavigate={onNavigate} current="/signup" />
      <main className="site-page-body site-page-narrow">
        <h1>{showSignedIn ? "You’re signed in"
          : bookReturn ? "Sign in to My Coloring Book"
          : creditsReturn ? "Sign in to buy page credits"
          : passReturn ? "Your Drawesome Jam Pass"
          : giftReturn === "unwrap" ? "Sign in to unwrap your gift"
          : giftReturn === "buy" ? "Sign in to give a Jam Pass"
          : giftReturn === "card" ? "Sign in to see your gift"
          : mode === "login" ? "Welcome back"
          : friendsReturn ? "Sign up to draw with friends"
          : promptReturn ? "Sign up for your drawing prompt"
          : "Keep your gallery across devices"}</h1>
        <p className="site-lead">
          {bookReturn ? "Open the private collection of outlines and finished paintings saved with your Jam Pass."
            : creditsReturn && showSignedIn ? "Continue to see your page credits and choose a pack."
            : creditsReturn ? "Page credits are bought by a grown-up on their own Drawesome account. Sign in or create a free account, then choose a pack."
            : passReturn && showSignedIn ? "Continue to Jam Pass to see the subscription on this account."
            : passReturn ? "Already have a Jam Pass? Sign in with the Drawesome account you used at checkout. To get a pass, create a free account and choose a plan through Stripe."
            : giftReturn === "unwrap" && showSignedIn ? "Continue to unwrap your Jam Pass gift."
            : giftReturn === "unwrap" ? "A Jam Pass gift is unwrapped on a grown-up’s Drawesome account. Sign in, or create a free account, and you’ll come straight back to your gift."
            : giftReturn === "buy" && showSignedIn ? "Continue to choose a gift and pay securely through Stripe."
            : giftReturn === "buy" ? "A Jam Pass gift is bought by a grown-up on their own Drawesome account. Sign in or create a free account, then choose 1 month or 1 year."
            : giftReturn === "card" ? "Sign in with the account you used to buy the gift to see its code and card."
            : friendsReturn ? "Choose a nickname and exchange friend codes to draw and color together."
            : promptReturn ? "Your selected prompt opens on a private canvas after you sign in. You can also start with a blank canvas as a guest."
            : <>You never need an account to draw. Make a free one to <strong>save your gallery</strong> and find it on any device.</>}
        </p>

        <div className="signup-card">
          {showSignedIn ? (
            <>
              <p className="signup-signedin">✅ Signed in as <strong>{sessionLabel(session)}</strong>.</p>
              <button type="button" className="primary-action" onClick={() => go(returnTarget || "/me")}>
                {returnPath === "/gift" ? "Back to your gift →" : returnPath.startsWith("/gift/buy") ? "Continue to the gift →" : bookReturn ? "Open My Coloring Book →" : creditsReturn ? "Continue to page credits →" : messagesReturn ? "Open Messages →" : passReturn ? "Continue to Jam Pass →" : friendsReturn ? "Open Friends →" : promptReturn ? "Open my drawing prompt →" : returnPath.startsWith("/join/") ? "🎨 Back to your room →" : returnPath === "/rooms" ? "🎨 Continue to my rooms →" : returnPath.startsWith("/plan/") ? "Back to the event →" : returnPath === "/events" ? "Back to the events calendar →" : "🎨 Continue to my studio →"}
              </button>
              <button type="button" className="signup-guest" onClick={() => onNavigate(newRoomPath())}>
                ✨ Start a private Art Jam
              </button>
              {/* Without a way out, a stale sign-in here could never be fixed. */}
              <button
                type="button"
                className="signup-toggle"
                onClick={async () => {
                  await signOut();
                  setSession(null);
                  setMode("login");
                }}
              >
                Not you? Sign out
              </button>
            </>
          ) : (
            <>
              <form className="signup-form" onSubmit={submitEmail}>
                {mode === "signup" ? (
                  <fieldset className="signup-age" disabled={busy}>
                    <legend>Who is this account for?</legend>
                    <label>
                      <input
                        type="radio"
                        name="ageBand"
                        value="13plus"
                        checked={ageBand === "13plus"}
                        onChange={() => setAgeBand("13plus")}
                      />
                      <span>I&rsquo;m 13 or older</span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="ageBand"
                        value="parent"
                        checked={ageBand === "parent"}
                        onChange={() => setAgeBand("parent")}
                      />
                      <span>I&rsquo;m a parent/guardian making this for my kid</span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="ageBand"
                        value="under13"
                        checked={ageBand === "under13"}
                        onChange={() => setAgeBand("under13")}
                      />
                      <span>I&rsquo;m under 13</span>
                    </label>
                    {ageBand === "under13" ? (
                      <p className="signup-age-note">
                        You can draw on a blank canvas as a guest! If you want art saved across
                        devices, ask a parent or guardian to make the account with you. 💛
                      </p>
                    ) : null}
                  </fieldset>
                ) : null}
                <label className="signup-field">
                  <span>Email</span>
                  <input
                    type="email"
                    value={email}
                    autoComplete="email"
                    placeholder="you@example.com"
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </label>
                <label className="signup-field">
                  <span>Password</span>
                  <input
                    type="password"
                    value={password}
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    placeholder={mode === "signup" ? "8+ characters" : "Your password"}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </label>
                <button
                  type="submit"
                  className="primary-action signup-submit"
                  disabled={busy || (mode === "signup" && ageBand !== "13plus" && ageBand !== "parent")}
                >
                  {mode === "signup" ? "Create account" : "Log in"}
                </button>
              </form>

              <button
                type="button"
                className="signup-toggle"
                onClick={() => {
                  setMode((m) => (m === "signup" ? "login" : "signup"));
                  setMessage("");
                }}
              >
                {mode === "signup" ? "Already have an account? Log in" : "New here? Create an account"}
              </button>

              {oauthProviders.length ? (
                <>
                  <div className="signup-or"><span>or</span></div>
                  {oauthProviders.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="signup-google"
                      onClick={() => handleProvider(p.id)}
                      disabled={busy}
                    >
                      {p.label}
                    </button>
                  ))}
                </>
              ) : null}

              <button type="button" className="signup-guest" onClick={() => go(guestPath)}>
                {giftReturn === "buy" ? "Back to the gift choices →" : giftReturn ? "Back to the gift →" : (passReturn || bookReturn) ? "Explore Jam Pass →" : friendsReturn ? "Back to Friends →" : promptReturn ? "Open a blank canvas as a guest →" : "Keep drawing as a guest →"}
              </button>
            </>
          )}
          {message ? <p className="account-status">{message}</p> : null}
        </div>

        <ul className="signup-perks">
          <li>🖼️ Your gallery saved to your account</li>
          <li>📱 Open your art on any device</li>
          <li>🛡️ No behavioral ads or child-facing buys; delete anytime</li>
        </ul>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
