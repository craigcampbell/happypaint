import { useEffect } from 'react';
import SiteNav from './SiteNav';
import SiteFooter from './SiteFooter';
import GuideLinks from './GuideLinks';

// Plain-language safety + data page for parents/guardians. Everything stated
// here reflects shipped behavior (anonymous-first, public-room moderation,
// play-money only, no public people search, local-first storage, account
// deletion). Keep it honest, do not claim features that aren't live.
// An item's optional `id` is its anchor: the room chat line links to /safety#chat
// and the chat's support note to /safety#help (src/data/chatCheck.js).

const SAFETY = [
  {
    icon: "👧",
    title: "Draw without an account",
    body: "Start drawing, coloring, and painting together without signing up or entering an email address. Optional accounts, when available, add gallery sync and persistent room ownership. Younger artists should draw with an adult present.",
  },
  {
    icon: "🛡️",
    title: "Understand the limits of moderation",
    body: "Chat in every room is checked by automated tools, including an AI service, and Drawesome's moderators can read chat, including in private rooms. Image scanning depends on a capable participant's device being available, and filters can miss harmful content. Hosts can review and hide flagged art. Use a private room with people you know for an adult-led group session.",
  },
  {
    id: "chat",
    icon: "💬",
    title: "How chat is checked",
    body: "Every chat message is checked before other people see it. Word filters and an AI service look for personal information, contact details, hate, bullying, sexual content and other risks. Messages like that are not sent, and some others are passed to moderators. If the AI service is unavailable, the word filters keep checking every message. Moderators can read chat in every room. Checks can miss things, so keep real names, schools and contact details out of chat, and report anything that worries you.",
  },
  {
    icon: "⭐",
    title: "Hosts have moderation tools",
    body: "Room hosts can lock or clear the canvas, mute or remove a painter, and review flags. In rooms that allow guest hosting, the first painter in the room is its temporary host; if they leave, the role goes to the next painter who joins, not to someone already in the room. A host role does not verify someone's age or identity. Hosts can also call the paint bots into a private room and send them home again. Anyone in a private room can send them home.",
  },
  {
    icon: "🔒",
    title: "Keep room invitations with people you know",
    body: "Private rooms are unlisted, but anyone with a room link or code can join, including a forwarded invitation. A Messy Bots practice room opened without an account is the exception: only the device that opened it can enter. Public-room art, chat, and display names may appear in room previews. Pip, Fern, Momo and Zed are Drawesome's paint bots. They are computer programs, not people. Their names always end in \"the bot\". They never chat, and they are never counted as painters. Use nicknames and keep personal details out of shared art and chat.",
  },
  {
    icon: "🤖",
    title: "Paint bots and Messy Bots",
    body: "Paint bots draw small doodles on empty parts of a page and never paint over anyone's art. They are scripted, with no AI. In the Messy Bots game they scribble a mess for you to rub out; when the round ends the mess is removed and anything rubbed out during the round comes back. Paint bots may also doodle in public rooms when Drawesome turns that on; their doodles can then appear in pictures of that room too.",
  },
  {
    id: "sketchbook",
    icon: "📒",
    title: "Personal sketchbooks, when available",
    body: "A signed-in artist can keep a sketchbook of drawings, including photos of drawings on paper. Every page starts private. Before a page can be public, a computer check looks at the picture, its title and caption, and the sketchbook's name, and says no to photos of people, personal details like names, schools, addresses and phone numbers, and anything unsafe. Public pages are seen only by people with the link: they are not in search engines and have no comments or followers. Anyone can report a page or a sketchbook, and moderators can hide it. Ask a grown-up before making pages public.",
  },
  {
    icon: "⚠️",
    title: "Anyone can report",
    body: "Use the report control in any room to send a concern to the moderation console for review. A report does not guarantee an immediate response. Leave the room and tell a trusted adult if something feels wrong.",
  },
  {
    id: "help",
    icon: "💛",
    title: "Get help",
    body: "If you're feeling unsafe or very sad, please tell a grown-up you trust right now, like a parent, a teacher or another adult you know. If you or someone else is in danger, call your local emergency number. You can also use Report in the room to tell Drawesome's moderators.",
  },
  {
    icon: "🚫",
    title: "How free rooms are funded",
    body: "Free spaces may show contextual, non-personalized ads marked child-directed. The in-app \"drops\" remain play-money earned by drawing; an adult can buy and manage an optional Jam Pass outside the canvas.",
  },
];

export default function SafetyPage({ onNavigate }) {
  // The page renders after load, so the browser's own jump to #chat or #help
  // finds nothing: scroll to the item once it exists (clear of the sticky nav).
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, []);

  return (
    <div className="site-page field-guide">
      <SiteNav onNavigate={onNavigate} current="/safety" />
      <main className="site-page-body guide-body">
      <section className="safety-hero">
        <h1>Room safety</h1>
        <p>
          Know what is shared, how room controls work, and where filters have limits.
          For younger artists, start with an adult and people you already know.
        </p>
      </section>

      <GuideLinks current="/safety" onNavigate={onNavigate} />

      <section className="safety-grid">
        {SAFETY.map((item) => (
          <article key={item.title} id={item.id} className="safety-card" style={item.id ? { scrollMarginTop: 80 } : undefined}>
            <span className="safety-icon" aria-hidden="true">
              {item.icon}
            </span>
            <h2>{item.title}</h2>
            <p>{item.body}</p>
          </article>
        ))}
      </section>

      <section className="safety-data">
        <h2>Your data &amp; privacy</h2>
        <ul>
          <li>
            <strong>Device and server storage.</strong> Settings and drafts can stay on your device.
            Shared drawings, chat, and server-saved artwork are sent to the server even when you draw as a guest.
          </li>
          <li>
            <strong>If you sign in</strong> (optional), account details connect your gallery and room
            ownership across devices. Free spaces may load a third-party advertising service when ads are configured.
          </li>
          <li>
            <strong>Deletion choices.</strong> The Account panel offers local-data and account deletion.
            Read the <a href="/privacy">Privacy page</a> for what is stored and which deletion options apply.
          </li>
          <li>
            <strong>Local creative helpers.</strong> The current AI Assist helpers run on your device.
            Sharing artwork in a room or posting it to the Wall still sends that artwork to the server.
          </li>
          <li>
            <strong>Custom coloring pages.</strong> A grown-up with a paid Jam Pass can send a scene description to OpenRouter from a private room they own. The generator screens descriptions and pictures for sexual or violent material. The grown-up previews each page before sharing it with the room.
          </li>
        </ul>
        <p className="safety-note">
          Use Report in the room to flag a drawing or chat message. For other safety concerns, <a href="/contact?topic=safety">contact the Drawesome team</a>.
        </p>
      </section>

      <section className="safety-cta">
        <button type="button" className="primary-action" onClick={() => onNavigate("/studio")}>
          🎨 Start drawing
        </button>
      </section>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
