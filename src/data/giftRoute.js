// The two Jam Pass gift values the router needs on every page (docs/specs/gift.md),
// apart from giftPass.js so the homepage entry does not carry the gift plans and copy.
// giftPass.js re-exports both.
//
// Google Analytics never runs on a gift page (spec D12). The router sets this
// flag before it renders one reached in the app; index.html covers a full load.
export const GA_DISABLE_KEY = 'ga-disable-G-9TG5C3N1YP';
export const GIFT_PATH = /^\/gifts?(?:\/|$)/;
