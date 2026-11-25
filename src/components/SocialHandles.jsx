// A friends profile's social handles as links (Connect). Only accepted friends
// and, by the owner's opt-in, viewers of the owner's artist studios ever
// receive handles; this component only draws what it is given.
//
// Every link is rebuilt here from the platform's fixed https host through
// handleUrl(), which validates the name again first, so whatever a response
// holds can never become a link anywhere else. A handle that fails is skipped.
//
// Props:
//   handles: null | { instagram?, x?, tiktok?, youtube? }, bare account names
//   label?: string shown before the links ("Find the artist:")
//   compact?: boolean, the platform name only as link text, with the account
//             name moved to the accessible name and title (the studio banner)
import { Fragment } from "react";
import { SOCIAL_PLATFORMS, handleUrl } from "../data/socialPlatforms";
import "./social-handles.css";

export default function SocialHandles({ handles, label = "", compact = false }) {
  if (!handles || typeof handles !== "object") return null;
  const links = SOCIAL_PLATFORMS.flatMap(({ id, label: platform }) => {
    const handle = typeof handles[id] === "string" ? handles[id] : "";
    const href = handle ? handleUrl(id, handle) : null;
    return href ? [{ id, platform, handle, href }] : [];
  });
  if (!links.length) return null;
  return <p className={"social-handles" + (compact ? " is-compact" : "")}>
    {label ? <span className="social-handles-label">{label}</span> : null}
    {links.map(({ id, platform, handle, href }, index) => {
      const full = `${platform}: @${handle}, opens in a new tab`;
      return <Fragment key={id}>
        {index > 0 && !compact ? <span className="social-handles-sep" aria-hidden="true">·</span> : null}
        <a className="social-handle" href={href} target="_blank" rel="noopener noreferrer nofollow"
          aria-label={compact ? full : `${platform} @${handle}, opens in a new tab`} title={full}>
          {compact ? platform : <>{platform} <span className="social-handle-name">@{handle}</span></>}
        </a>
      </Fragment>;
    })}
  </p>;
}
