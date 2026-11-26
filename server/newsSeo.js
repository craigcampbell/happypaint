import { NEWS_ENTRIES, COMING_NEXT } from '../src/data/news.js';
import { groupByMonth, shortNewsDate } from '../src/utils/newsData.js';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const SAFE_HREF = /^\/[a-z0-9/-]*$/;
const SAFE_ID = /^[a-z0-9-]{1,40}$/;

// Crawlable HTML for /news, the same entries the React page shows, replaced by it on mount.
// Returns '' for every other path. Every string is escaped; links and ids are re-checked.
export function renderNewsLanding(rawPath, { entries = NEWS_ENTRIES, coming = COMING_NEXT } = {}) {
  const path = String(rawPath ?? '').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  if (path !== '/news') return '';
  const comingHtml = coming.length
    ? `<aside><h2>Coming next</h2><p>Being built now. Plans can change, and we only list work that is already underway.</p><ul>${coming.map((item) => `<li><h3>${escape(item.title)}</h3><p>${escape(item.body)}</p></li>`).join('')}</ul></aside>`
    : '';
  const months = groupByMonth(entries).map((month) => `<section><h2>${escape(month.label)}</h2>${month.entries.map((entry) => {
    const id = SAFE_ID.test(String(entry.id)) ? ` id="${escape(entry.id)}"` : '';
    const link = entry.link && SAFE_HREF.test(String(entry.link.href)) ? `<p><a href="${escape(entry.link.href)}">${escape(entry.link.label)}</a></p>` : '';
    return `<article${id}><time datetime="${escape(entry.date)}">${escape(shortNewsDate(entry.date))}</time><h3>${escape(entry.title)}</h3><p>${escape(entry.body)}</p>${link}</article>`;
  }).join('')}</section>`).join('');
  return `<main class="route-status" data-news-landing><nav aria-label="Drawesome"><a href="/">Drawesome</a></nav><p>What's new</p><h1>Drawesome, changed and changing.</h1><p>${coming.length ? "What we changed, newest first, and the short list of what we're building now." : 'What we changed, newest first.'}</p>${comingHtml}${months}</main>`;
}
