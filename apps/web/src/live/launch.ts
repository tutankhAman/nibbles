// Only the dashboard's launch response may hand off a pairing code. Drop the
// transient POST location and the tag before routing or rendering anything.
export function takeLaunchCode({ document, history, location }: Window) {
  const meta = document.head.querySelector<HTMLMetaElement>(
    'meta[name="nibbles-launch"]',
  );
  meta?.remove();
  if (location.pathname !== "/launch") return;
  const exact = location.href === location.origin + "/launch";
  history.replaceState(null, "", "/pair");
  if (exact && meta && /^[a-f0-9]{32}$/.test(meta.content)) return meta.content;
}
