function showBeSafeBanner(active) {
  if (globalThis.BESAFE_CONFIG?.hiddenMode) {
    document.getElementById("besafe-banner")?.remove();
    return;
  }
  if (document.getElementById("besafe-banner")) return;

  const localization = BESAFE_LOCALIZATION;
  const { lang, dir } = localization.getPresentation();
  const message = key => localization.getUiMessage(key);
  const name = message("extension_name");
  const status = message(active ? "banner_active" : "banner_unavailable");

  const banner = document.createElement("div");
  banner.id = "besafe-banner";
  banner.dataset.besafeBrand = "";
  banner.dataset.besafeStatus = active ? "active" : "unavailable";
  banner.lang = lang;
  banner.dir = dir;
  banner.setAttribute("role", "group");
  banner.setAttribute("aria-label", name);

  const grip = document.createElement("span");
  grip.className = "besafe-banner-grip";
  grip.setAttribute("aria-hidden", "true");
  grip.textContent = "⠿";

  const details = document.createElement("div");
  details.id = "besafe-banner-details";
  const label = document.createElement("bdi");
  label.className = "besafe-banner-label";
  label.textContent = name;
  const statusEl = document.createElement("div");
  statusEl.id = "besafe-banner-status";
  statusEl.setAttribute("role", "status");
  const dot = document.createElement("span");
  dot.className = "besafe-banner-dot";
  dot.setAttribute("aria-hidden", "true");
  statusEl.append(dot, status);
  details.append(label, statusEl);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "besafe-banner-toggle";
  toggle.setAttribute("aria-controls", details.id);

  const mascot = document.createElement("img");
  mascot.className = "besafe-banner-mascot";
  mascot.src = chrome.runtime.getURL("assets/brand/besafe-mascot.svg");
  mascot.alt = "";
  mascot.draggable = false;
  const chevron = document.createElement("span");
  chevron.className = "besafe-banner-chevron";
  chevron.setAttribute("aria-hidden", "true");
  toggle.append(mascot, chevron);

  const hint = document.createElement("span");
  hint.id = "besafe-banner-move-hint";
  hint.className = "besafe-banner-visually-hidden";
  hint.textContent = message("banner_move_hint");
  toggle.setAttribute("aria-describedby", statusEl.id + " " + hint.id);

  banner.append(grip, details, toggle, hint);
  document.body.append(banner);

  const positionKey = "besafeBannerPosition";
  const storage = globalThis.chrome?.storage?.local;
  const defaultTop = parseFloat(getComputedStyle(banner).getPropertyValue("--besafe-banner-default-top")) || 88;
  let position;
  let hasMoved = false;
  let collapsed = false;
  let pointer;
  let dragged = false;

  function defaultPosition() {
    let top = defaultTop;
    for (const header of document.querySelectorAll('#page-header, header, [role="banner"], bard-sidenav-header')) {
      const rect = header.getBoundingClientRect();
      // Only consider the top bar. In-chat headings also use header elements.
      if (rect.top <= 16 && rect.top >= -8 && rect.width > 0 && rect.height > 0 &&
          rect.height <= 128 && getComputedStyle(header).visibility === "visible") {
        top = Math.max(top, rect.bottom + 8);
      }
    }
    return { end: 16, top };
  }

  function place() {
    const { clientWidth, clientHeight } = document.documentElement;
    const rect = banner.getBoundingClientRect();
    const clamp = (value, available) => {
      const gap = Math.max(0, Math.min(8, available / 2));
      return Math.max(gap, Math.min(value, available - gap));
    };
    const requested = position ?? defaultPosition();
    const end = clamp(requested.end, clientWidth - rect.width);
    const top = clamp(requested.top, clientHeight - rect.height);
    banner.style.insetInlineEnd = end + "px";
    banner.style.insetBlockStart = top + "px";
    return { end, top };
  }

  async function restorePosition() {
    try {
      const saved = (await storage?.get(positionKey))?.[positionKey];
      if (!hasMoved && !pointer && Number.isFinite(saved?.end) && Number.isFinite(saved?.top)) {
        position = saved;
        place();
      }
    } catch {
      // The banner remains movable if extension storage is unavailable.
    }
  }

  async function savePosition() {
    try {
      await storage?.set({ [positionKey]: position });
    } catch {
      // Keep the position for this page even when it cannot be persisted.
    }
  }

  function setCollapsed(value) {
    collapsed = value;
    banner.toggleAttribute("data-besafe-collapsed", value);
    toggle.setAttribute("aria-expanded", String(!value));
    const action = message(value ? "banner_expand" : "banner_collapse");
    toggle.setAttribute("aria-label", action);
    toggle.title = action;
    place();
  }

  banner.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    dragged = false;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: place(), savedPosition: position };
  });

  window.addEventListener("pointermove", event => {
    if (event.pointerId !== pointer?.id) return;
    const x = event.clientX - pointer.x;
    const y = event.clientY - pointer.y;
    if (!dragged && Math.hypot(x, y) < 5) return;
    if (!dragged) {
      banner.setPointerCapture(event.pointerId);
      banner.setAttribute("data-besafe-dragging", "");
      dragged = true;
    }
    position = { end: pointer.origin.end + (dir === "rtl" ? x : -x), top: pointer.origin.top + y };
    place();
  });

  function finishDrag(event) {
    if (event.pointerId !== pointer?.id) return;
    const { savedPosition } = pointer;
    pointer = undefined;
    banner.removeAttribute("data-besafe-dragging");
    if (!dragged) return;
    if (event.type === "pointerup") {
      hasMoved = true;
      position = place();
      void savePosition();
    } else {
      position = savedPosition;
      place();
    }
  }

  window.addEventListener("pointerup", finishDrag);
  window.addEventListener("pointercancel", finishDrag);
  banner.addEventListener("lostpointercapture", finishDrag);

  toggle.addEventListener("click", event => {
    if (dragged && event.detail > 0) return;
    setCollapsed(!collapsed);
  });

  toggle.addEventListener("keydown", event => {
    const step = 16;
    const offsets = {
      ArrowLeft: [dir === "rtl" ? -step : step, 0],
      ArrowRight: [dir === "rtl" ? step : -step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step]
    };
    const offset = offsets[event.key];
    if (!Array.isArray(offset) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    hasMoved = true;
    const { end, top } = place();
    position = { end: end + offset[0], top: top + offset[1] };
    position = place();
    void savePosition();
  });

  setCollapsed(false);
  window.addEventListener("resize", place);
  const resizeObserver = new ResizeObserver(place);
  resizeObserver.observe(banner);
  void restorePosition();
}