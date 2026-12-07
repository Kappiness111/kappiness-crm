"use client";

import { useEffect } from "react";

const PREFIX = /^\(\d+\)\s/;

/* Shows the unread notification count at the start of the browser tab title, for example "(2) Kappiness CRM",
   and removes it when the count is zero. Only the "(N) " prefix is added or removed: the page's own title is
   kept, and if the page changes its title (for example after navigating) the prefix is put back. */
export default function useUnreadTitle(count) {
  useEffect(() => {
    const apply = () => {
      const base = document.title.replace(PREFIX, "");
      const next = count > 0 ? `(${count}) ${base}` : base;
      if (document.title !== next) document.title = next;
    };
    apply();
    const titleEl = document.querySelector("head > title");
    const observer = titleEl ? new MutationObserver(apply) : null;
    if (observer) observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return () => {
      if (observer) observer.disconnect();
      // Leave the page's own title behind (no stale count) when the bell goes away.
      document.title = document.title.replace(PREFIX, "");
    };
  }, [count]);
}
