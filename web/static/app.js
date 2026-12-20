(function () {
  "use strict";

  const state = {
    language: localStorage.getItem("linbpq_language") || detectLanguage(),
    user: null,
    status: null,
    page: 1,
    totalPages: 1,
    messageCategory: "",
    messageQuery: "",
    unreadOnly: false,
    pendingMarks: new Set(),
    view: "messages-view",
    detail: null,
    fitDetailColumns: null,
    composeContext: null,
    files: {
      groups: [],
      sort: ["date", "name", "type"].includes(localStorage.getItem("linbpq_files_sort")) ? localStorage.getItem("linbpq_files_sort") : "date",
      mode: ["cards", "list"].includes(localStorage.getItem("linbpq_files_mode")) ? localStorage.getItem("linbpq_files_mode") : "cards",
      showAuxiliary: localStorage.getItem("linbpq_files_show_auxiliary") === "true",
      query: ""
    },
    lightboxTrigger: null,
    zoom: 1
  };
  let messageLoadToken = 0;
  let messageListToken = 0;
  let noticeTimer = null;
  let imageDrag = null;

  const $ = (selector) => document.querySelector(selector);
  const mobileLayout = matchMedia("(max-width: 720px)");

  function detectLanguage() {
    return navigator.language && navigator.language.toLowerCase().startsWith("en") ? "en" : "es";
  }

  function translate(key) {
    const dictionary = window.LIN_BPQ_I18N[state.language] || window.LIN_BPQ_I18N.es;
    return dictionary[key] || key;
  }

  function translateLabel(element) {
    const label = translate(element.dataset.i18nAriaLabel);
    element.setAttribute("aria-label", label);
    if (element.classList.contains("icon-button") || element.hasAttribute("data-theme-picker")) element.title = label;
  }

  function format(key, values) {
    return translate(key).replace(/\{(\w+)\}/g, (_, name) => values[name] == null ? "" : values[name]);
  }

  function routeFromHash() {
    const hash = window.location.hash.slice(1);
    if (hash === "compose") return { view: "compose-view" };
    if (hash === "files") return { view: "files-view" };
    const messageMatch = /^msg-(\d+)$/.exec(hash);
    if (messageMatch) return { view: "message-detail", number: messageMatch[1] };
    return { view: "messages-view" };
  }

  function hashForView(view, messageNumber) {
    if (view === "compose-view") return "#compose";
    if (view === "files-view") return "#files";
    if (view === "message-detail" && /^\d+$/.test(String(messageNumber))) {
      return `#msg-${messageNumber}`;
    }
    return "#messages";
  }

  function updateHistory(view, messageNumber, historyMode) {
    if (historyMode === "none") return;
    const hash = hashForView(view, messageNumber);
    const routeState = { view, messageNumber: messageNumber == null ? null : String(messageNumber) };
    if (window.location.hash === hash || historyMode === "replace") {
      window.history.replaceState(routeState, "", hash);
      return;
    }
    window.history.pushState(routeState, "", hash);
  }

  function clearRouteHistory() {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }

  function restoreRoute() {
    const route = routeFromHash();
    if (route.view === "message-detail") {
      loadMessage(route.number, { historyMode: "none" });
      return;
    }
    setView(route.view, { historyMode: "replace" });
  }

  function applyTranslations() {
    document.documentElement.lang = state.language;
    document.querySelectorAll("[data-i18n]").forEach((element) => {
      element.textContent = translate(element.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((element) => {
      element.placeholder = translate(element.dataset.i18nPlaceholder);
    });
    document.querySelectorAll("[data-i18n-aria-label]").forEach(translateLabel);
    $("#login-language").value = state.language;
    $("#app-language").value = state.language;
    if (state.user) {
      renderUser();
    }
    renderComposeContext();
    renderStatus();
  }

  function setLanguage(language) {
    state.language = language === "en" ? "en" : "es";
    localStorage.setItem("linbpq_language", state.language);
    applyTranslations();
    if (!$("#app-view").hidden && state.view === "messages-view") {
      loadMessages();
    } else if (!$("#app-view").hidden && state.view === "files-view") {
      renderFiles();
    } else if (!$("#app-view").hidden && state.view === "message-detail" && state.detail) {
      renderDetailMetadata(state.detail.message);
      renderDetailMarks();
    }
  }

  async function request(path, options) {
    const response = await fetch(path, Object.assign({
      credentials: "same-origin",
      headers: { "Accept": "application/json" }
    }, options || {}));
    let data = null;
    try {
      data = await response.json();
    } catch (_) {
      data = {};
    }
    if (response.status === 401 && path !== "/api/login") {
      throw Object.assign(new Error(translate("errors.session")), { sessionExpired: true, status: 401 });
    }
    if (!response.ok) {
      throw Object.assign(new Error(data.error || translate("errors.generic")), { status: response.status });
    }
    return data;
  }

  function showLogin() {
    messageLoadToken++;
    messageListToken++;
    clearRouteHistory();
    closeFileLightbox();
    $("#login-view").hidden = false;
    $("#app-view").hidden = true;
    state.user = null;
    state.detail = null;
    state.pendingMarks = new Set();
    state.page = 1;
    setMessageCategory("");
    setUnreadOnly(false);
    $("#message-filters").reset();
    setMessageQuery("");
    setSearchOpen($("#message-search-toggle"), false);
    setSearchOpen($("#files-search-toggle"), false);
    $("#files-options").open = false;
    $("#account-toggle").setAttribute("aria-expanded", "false");
    $("#messages-body").replaceChildren();
    state.status = null;
    renderStatus();
    hideBanner("#app-error");
    hideBanner("#app-notice");
  }

  function showApp(user) {
    state.user = user;
    $("#login-view").hidden = true;
    $("#app-view").hidden = false;
    renderUser();
    loadStatus();
    restoreRoute();
  }

  function renderUser() {
    const { user } = state;
    const fullName = [user.name, user.address].filter(Boolean).join(" · ");
    $("#current-user").textContent = user.callsign;
    $("#current-user-name").textContent = fullName;
    $("#current-user").closest(".user-badge").title = [user.callsign, fullName].filter(Boolean).join(" · ");
  }

  async function loadStatus() {
    try {
      state.status = await request("/api/status");
      renderStatus();
    } catch (error) {
      if (!error.sessionExpired) handleError(error);
    }
  }

  function renderStatus() {
    const line = $("#status-line");
    const warning = $("#import-warning");
    const status = state.status;
    const missingImport = Boolean(status && !status.import_configured);
    line.hidden = missingImport;
    warning.hidden = !missingImport;
    if (!status) {
      line.textContent = translate("compose.subtitle");
      return;
    }
    const bbs = status.bbs_name || "LinBPQ";
    if (missingImport) {
      warning.textContent = format("status.importMissing", { bbs });
      return;
    }
    const delay = formatDuration(status.delay_seconds);
    line.textContent = format("status.importReady", { bbs, delay: delay || translate("status.unknown") });
  }

  function formatDuration(seconds) {
    seconds = Number(seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) return "";
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    const remaining = minutes % 60;
    return remaining ? `${hours} h ${remaining} min` : `${hours} h`;
  }

  function setView(view, options) {
    const historyMode = options && options.historyMode ? options.historyMode : "push";
    const messageNumber = options && options.messageNumber;
    if (view !== "files-view") {
      closeFileLightbox();
    }
    if (view !== "message-detail") {
      messageLoadToken++;
    }
    state.view = view;
    updateHistory(view, messageNumber, historyMode);
    document.querySelectorAll(".view").forEach((element) => {
      element.hidden = element.id !== view;
    });
    const activeTab = view === "message-detail" ? "messages-view" : view;
    document.querySelectorAll(".tab[data-view]").forEach((button) => {
      const active = button.dataset.view === activeTab;
      button.classList.toggle("active", active);
      if (active) {
        button.setAttribute("aria-current", "page");
      } else {
        button.removeAttribute("aria-current");
      }
    });
    if (view === "messages-view") {
      loadMessages();
    } else if (view === "files-view") {
      loadFiles();
    }
  }

  function showBanner(selector, message, warning = false) {
    const element = $(selector);
    const announcement = $(`${selector}-announcement`);
    if (announcement) {
      element.querySelector("span").textContent = message;
      announcement.textContent = message;
    } else {
      element.textContent = message;
    }
    element.hidden = false;
    if (selector === "#app-notice") {
      element.classList.toggle("warning", warning);
      clearTimeout(noticeTimer);
      if (!warning) noticeTimer = setTimeout(() => hideBanner(selector), 6000);
    }
  }

  function hideBanner(selector) {
    const element = $(selector);
    element.hidden = true;
    const announcement = $(`${selector}-announcement`);
    if (announcement) {
      element.querySelector("span").textContent = "";
      announcement.textContent = "";
    } else {
      element.textContent = "";
    }
    if (selector === "#app-notice") clearTimeout(noticeTimer);
  }

  function handleError(error, selector) {
    if (error.sessionExpired) {
      showLogin();
      showBanner("#login-error", translate("errors.session"));
      return;
    }
    showBanner(selector || "#app-error", error.message || translate("errors.generic"));
  }

  function formatDate(seconds) {
    if (!seconds) return "—";
    return new Intl.DateTimeFormat(state.language, {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: "UTC"
    }).format(new Date(Number(seconds) * 1000));
  }

  function formatCompactDate(seconds) {
    if (!seconds) return "—";
    const parts = new Intl.DateTimeFormat(state.language, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "UTC"
    }).formatToParts(new Date(Number(seconds) * 1000));
    const value = (type) => parts.find((part) => part.type === type).value;
    return `${value("month")}${value("day")}/${value("hour")}${value("minute")}`;
  }

  async function loadSession() {
    try {
      const data = await request("/api/me");
      showApp(data.user);
    } catch (error) {
      if (!error.sessionExpired) showLogin();
    }
  }

  async function login(event) {
    event.preventDefault();
    hideBanner("#login-error");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      const data = await request("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ callsign: form.get("callsign"), password: form.get("password") })
      });
      formElement.reset();
      showApp(data.user);
      showBanner("#app-notice", translate("notices.welcome"));
    } catch (error) {
      const message = error.status === 401 ? translate("errors.login") : (error.message || translate("errors.generic"));
      showBanner("#login-error", message);
    }
  }

  async function logout() {
    try {
      await request("/api/logout", { method: "POST" });
    } catch (_) {
      // Aunque el servidor no responda, limpiar el estado local de la aplicación.
    }
    showLogin();
  }

  async function loadMessages() {
    if (!state.user || state.view !== "messages-view") return;
    const token = ++messageListToken;
    const params = new URLSearchParams({ page: String(state.page), page_size: "50" });
    if (state.messageQuery) params.set("q", state.messageQuery);
    if (state.messageCategory === "starred") params.set("starred", "true");
    else if (state.messageCategory) params.set("type", state.messageCategory);
    if (state.unreadOnly) params.set("unread", "true");
    try {
      const data = await request(`/api/messages?${params}`);
      if (token !== messageListToken || state.view !== "messages-view") return;
      state.totalPages = Math.max(1, data.total_pages || 1);
      if (state.page > state.totalPages) {
        state.page = state.totalPages;
        return loadMessages();
      }
      renderMessages(data.messages || []);
      $("#page-label").textContent = format("messages.page", { page: state.page, pages: state.totalPages });
      $("#previous-page").disabled = state.page <= 1;
      $("#next-page").disabled = state.page >= state.totalPages;
    } catch (error) {
      if (token === messageListToken) handleError(error);
    }
  }

  function setMessageCategory(category) {
    state.messageCategory = category;
    $("#message-category-select").value = category;
    $("#message-favorites").setAttribute("aria-pressed", category === "starred");
    document.querySelectorAll("#message-categories button").forEach((button) => {
      const selected = button.dataset.category === category;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", selected);
    });
  }

  function setUnreadOnly(unreadOnly) {
    state.unreadOnly = unreadOnly;
    $("#message-unread").setAttribute("aria-pressed", unreadOnly);
  }

  function updateClearSearch() {
    $("#clear-message-query").hidden = !state.messageQuery && !$("#message-query").value;
  }

  function setMessageQuery(query) {
    state.messageQuery = query;
    setSearchIndicator($("#message-search-toggle"), "messages", Boolean(query));
    updateClearSearch();
  }

  function setSearchIndicator(toggle, scope, active) {
    toggle.classList.toggle("has-query", active);
    toggle.dataset.i18nAriaLabel = `${scope}.${active ? "activeSearch" : "search"}`;
    translateLabel(toggle);
  }

  function setSearchOpen(toggle, open) {
    toggle.setAttribute("aria-expanded", open);
    document.getElementById(toggle.getAttribute("aria-controls")).classList.toggle("is-open", open);
  }

  function setupSearchDisclosure(toggle) {
    const panel = document.getElementById(toggle.getAttribute("aria-controls"));
    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      setSearchOpen(toggle, open);
      if (open) panel.querySelector("input").focus();
    });
    const closeOnEscape = (event) => {
      if (event.key !== "Escape" || toggle.getAttribute("aria-expanded") !== "true" || !toggle.getClientRects().length) return;
      event.preventDefault();
      setSearchOpen(toggle, false);
      toggle.focus();
    };
    toggle.addEventListener("keydown", closeOnEscape);
    panel.addEventListener("keydown", closeOnEscape);
  }

  function reloadFirstPage() {
    state.page = 1;
    loadMessages();
  }

  function renderMessages(messages) {
    const body = $("#messages-body");
    const focusedStar = body.contains(document.activeElement) ? document.activeElement : null;
    body.replaceChildren();
    const empty = $("#messages-empty");
    empty.hidden = messages.length !== 0;
    const noFavoriteFilters = state.messageCategory === "starred" && !state.unreadOnly && !state.messageQuery;
    empty.textContent = translate(noFavoriteFilters ? "messages.emptyFavorites" : "messages.empty");
    messages.forEach((message) => {
      const row = document.createElement("tr");
      row.classList.toggle("is-unread", !message.read);

      const from = String(message.from || "").trim();
      const to = String(message.to || "").trim();
      const route = formatMessageRoute(message.route);
      const title = String(message.title || "").trim() || "(sin asunto)";
      const size = Number(message.size);
      const sizeLabel = Number.isFinite(size) && size >= 0 ? formatBytes(size) : "—";
      const compactSizeLabel = Number.isFinite(size) && size >= 0 ? formatCompactBytes(size) : "—";
      const dateLabel = formatDate(message.date);
      const compactDateLabel = formatCompactDate(message.date);

      [
        ["col-number", message.number],
        ["col-date", dateLabel, dateLabel],
        ["col-type", message.type],
        ["col-status", message.status],
        ["col-size", sizeLabel, sizeLabel],
        ["col-to", to, to],
        ["col-route", route.label, route.full],
        ["col-from", from, from]
      ].forEach(([className, value, fullValue]) => {
        row.appendChild(createMessageCell(className, value, fullValue));
      });

      const subject = document.createElement("td");
      subject.className = "message-desktop-cell col-subject";
      subject.appendChild(createMessageLink(title, message));
      row.appendChild(subject);

      const actionCell = document.createElement("td");
      actionCell.className = "message-desktop-cell col-actions";
      actionCell.appendChild(createMessageActions(message));
      row.appendChild(actionCell);

      const mobileCell = document.createElement("td");
      mobileCell.className = "message-mobile-cell";
      mobileCell.colSpan = 10;
      const mobileEntry = document.createElement("div");
      mobileEntry.className = "message-mobile-entry";
      const mobileMeta = document.createElement("div");
      mobileMeta.className = "message-mobile-meta";
      mobileMeta.append(
        createMobileMessageValue("message-mobile-number", message.number),
        createMobileMessageValue("message-mobile-type-status", `${message.type || "—"}·${message.status || "—"}`),
        createMobileMessageValue("message-mobile-size", compactSizeLabel, sizeLabel)
      );
      const address = from && to ? `${from} → ${to}` : from || to;
      if (address) {
        const addressCell = createMobileMessageValue("message-mobile-address", address, address);
        if (from) {
          const sender = document.createElement("span");
          sender.className = "message-mobile-sender";
          sender.textContent = from;
          addressCell.replaceChildren(sender, to ? ` → ${to}` : "");
        }
        mobileMeta.appendChild(addressCell);
      }
      if (route.label) mobileMeta.appendChild(createMobileMessageValue("message-mobile-route", route.label, route.full));
      mobileMeta.appendChild(createMobileMessageValue("message-mobile-date", compactDateLabel, dateLabel));
      const mobileSubject = document.createElement("div");
      mobileSubject.className = "message-mobile-subject";
      mobileSubject.appendChild(createMessageLink(title, message));
      mobileSubject.appendChild(createMessageActions(message));
      mobileEntry.append(mobileSubject, mobileMeta);
      mobileCell.appendChild(mobileEntry);
      row.appendChild(mobileCell);

      body.appendChild(row);
    });
    if (focusedStar && focusedStar.dataset.starKey) {
      const categorySelect = $("#message-category-select");
      const mobile = categorySelect.getClientRects().length > 0;
      const cellClass = mobile ? "message-mobile-cell" : "message-desktop-cell";
      const replacement = body.querySelector(`.${cellClass} [data-star-key="${focusedStar.dataset.starKey}"]`);
      const activeCategory = mobile
        ? (state.messageCategory === "starred" ? $("#message-favorites") : categorySelect)
        : $("#message-categories button.active");
      (replacement || activeCategory).focus();
    }
  }

  function createMessageCell(className, value, fullValue) {
    const cell = document.createElement("td");
    cell.className = `message-desktop-cell ${className}`;
    const text = value == null ? "" : String(value).trim();
    cell.textContent = text || "—";
    if (!text) cell.classList.add("is-empty");
    if (fullValue) cell.title = fullValue;
    return cell;
  }

  function createMessageLink(title, message) {
    const button = document.createElement("button");
    button.className = "table-link";
    button.type = "button";
    button.textContent = title;
    button.title = title;
    if (!message.read) {
      button.classList.add("message-unread");
      button.setAttribute("aria-label", format("messages.unreadSubject", { subject: title }));
    }
    button.addEventListener("click", () => loadMessage(message.number));
    return button;
  }

  function createMessageActions(message) {
    const actions = document.createElement("div");
    actions.className = "message-row-actions";
    if (message.mark_key) {
      const star = document.createElement("button");
      star.type = "button";
      star.className = "message-action message-star";
      star.dataset.starKey = message.mark_key;
      renderStar(star, message);
      star.addEventListener("click", () => changeMessageMarks(message, { starred: !message.starred }, star));
      actions.appendChild(star);
    }
    actions.append(
      createMessageActionButton("reply", message),
      createMessageActionButton("copy", message)
    );
    return actions;
  }

  function renderStar(button, message) {
    if (!button.querySelector("svg")) button.textContent = message.starred ? "★" : "☆";
    button.title = translate(message.starred ? "messages.removeFavorite" : "messages.addFavorite");
    button.setAttribute("aria-label", translate("messages.favorite"));
    button.setAttribute("aria-pressed", Boolean(message.starred));
  }

  async function changeMessageMarks(message, change, button) {
    const user = state.user;
    const pending = state.pendingMarks;
    if (!user || !message.mark_key || pending.has(message.mark_key)) return;
    pending.add(message.mark_key);
    if (button) button.setAttribute("aria-disabled", "true");
    if (state.detail?.message === message) renderDetailMarks();
    try {
      const result = await request(`/api/messages/${encodeURIComponent(message.number)}/state`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ mark_key: message.mark_key, ...change })
      });
      if (state.user !== user) return;
      Object.assign(message, result);
      if (state.detail?.message.mark_key === message.mark_key) Object.assign(state.detail.message, result);
      if (button?.classList.contains("message-star")) renderStar(button, message);
      if (state.view === "messages-view") loadMessages();
    } catch (error) {
      if (state.user !== user) return;
      if (error.sessionExpired) handleError(error);
      else showBanner("#app-error", translate(error.status === 404 || error.status === 409 ? "messages.stateConflict" : "messages.stateError"));
    } finally {
      pending.delete(message.mark_key);
      if (button) button.removeAttribute("aria-disabled");
      if (state.user === user && state.detail?.message.mark_key === message.mark_key) renderDetailMarks();
    }
  }

  async function clearReadHistory(event) {
    if (!window.confirm(translate("messages.confirmClearHistory"))) return;
    const user = state.user;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await request("/api/messages/read-history", { method: "DELETE" });
      if (state.user !== user) return;
      state.page = 1;
      loadMessages();
      showBanner("#app-notice", translate("messages.historyCleared"));
    } catch (error) {
      if (state.user !== user) return;
      if (error.sessionExpired) handleError(error);
      else showBanner("#app-error", translate("messages.historyError"));
    } finally {
      button.disabled = false;
    }
  }

  function createMessageActionButton(action, message) {
    const button = document.createElement("button");
    const key = action === "reply" ? "messages.reply" : "messages.copy";
    const shortKey = action === "reply" ? "messages.replyShort" : "messages.copyShort";
    button.className = "message-action";
    button.type = "button";
    button.textContent = translate(shortKey);
    button.title = translate(key);
    button.setAttribute("aria-label", translate(key));
    button.addEventListener("click", () => loadMessageForCompose(action, message));
    return button;
  }

  function createMobileMessageValue(className, value, fullValue) {
    const element = document.createElement("span");
    element.className = className;
    element.textContent = value == null ? "" : String(value);
    if (fullValue) element.title = fullValue;
    return element;
  }

  function formatMessageRoute(route) {
    const value = String(route || "").trim().replace(/^@/, "").trim();
    if (!value) return { label: "", full: "" };
    const full = `@${value}`;
    return { label: `@${value.split(".")[0]}`, full };
  }

  async function loadMessage(number, options) {
    const historyMode = options && options.historyMode ? options.historyMode : "push";
    const requestToken = ++messageLoadToken;
    try {
      const data = await request(`/api/messages/${encodeURIComponent(number)}`);
      if (requestToken !== messageLoadToken) return;
      renderMessageDetail(data.message, data.body, data.body_available);
      setView("message-detail", { historyMode, messageNumber: number });
      if (data.body_available && !data.message.read) changeMessageMarks(data.message, { read: true });
    } catch (error) {
      if (requestToken !== messageLoadToken) return;
      handleError(error);
      if (state.user && routeFromHash().view === "message-detail") {
        setView("messages-view", { historyMode: "replace" });
      }
    }
  }

  async function loadMessageForCompose(action, message) {
    try {
      const data = await request(`/api/messages/${encodeURIComponent(message.number)}`);
      openMessageCompose(action, data.message || message, data.body || { body: "" });
    } catch (error) {
      handleError(error);
    }
  }

  function renderMessageDetail(message, body, bodyAvailable) {
    state.detail = { message, body: body || { body: "" }, bodyAvailable };
    renderDetailMarks();
    $("#detail-title").textContent = `#${message.number} · ${message.title || "(sin asunto)"}`;
    renderDetailMetadata(message);
    const routing = $("#detail-routing");
    const routingLines = $("#detail-routing-lines");
    const routes = body?.routing || [];
    routingLines.replaceChildren();
    routing.open = false;
    routing.hidden = routes.length === 0;
    $("#detail-routing-count").textContent = `(${routes.length})`;
    for (const route of routes) {
      const line = document.createElement("div");
      line.textContent = route;
      routingLines.appendChild(line);
    }
    renderAttachments(body && Array.isArray(body.attachments) ? body.attachments : []);
    const bodyElement = $("#detail-body");
    bodyElement.textContent = bodyAvailable === false
      ? translate("messages.bodyUnavailable")
      : (body?.body || (body?.attachments?.length ? "" : translate("messages.emptyBody")));
    bodyElement.classList.toggle("is-unavailable", bodyAvailable === false);
    renderDetailReadingMode();
  }

  function renderDetailMetadata(message) {
    const meta = $("#detail-meta");
    meta.replaceChildren();
    const route = formatMessageRoute(message.route);
    const fields = [
      ["messages.detailFrom", message.from],
      ["messages.detailTo", message.to],
      ["messages.route", route.full, "meta-route"],
      ["messages.detailType", message.type],
      ["messages.detailStatus", message.status],
      ["messages.detailDate", formatDate(message.date), "meta-date"]
    ];
    for (const [key, value, className] of fields) {
      const field = document.createElement("div");
      if (className) field.className = className;
      const term = document.createElement("dt");
      term.textContent = translate(key);
      const description = document.createElement("dd");
      description.textContent = value || "—";
      field.append(term, description);
      meta.appendChild(field);
    }
  }

  function renderDetailReadingMode() {
    const body = $("#detail-body");
    const button = $("#detail-fit");
    const hasText = state.detail?.bodyAvailable !== false && Boolean(state.detail?.body.body);
    const fit = hasText && (state.fitDetailColumns ?? mobileLayout.matches);
    button.hidden = !hasText;
    button.setAttribute("aria-pressed", fit);
    body.classList.toggle("fit-columns", fit);
    if (fit) body.tabIndex = 0;
    else body.removeAttribute("tabindex");
  }

  function observeDetailWidth() {
    const body = $("#detail-body");
    const metrics = document.createElement("canvas").getContext("2d");
    if (!metrics) return;
    metrics.font = `100px ${getComputedStyle(body).fontFamily}`;
    const columnWidth = metrics.measureText("0".repeat(80)).width / 100;
    let previousWidth = 0;
    new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width <= 1 || width === previousWidth) return;
      previousWidth = width;
      const fontSize = Math.floor((width - 1) / columnWidth * 10) / 10;
      body.style.setProperty("--detail-fit-size", `${fontSize}px`);
    }).observe(body);
  }

  function renderDetailMarks() {
    const { message, bodyAvailable } = state.detail;
    const star = $("#detail-star");
    const read = $("#detail-read");
    const pending = state.pendingMarks.has(message.mark_key);
    star.hidden = !message.mark_key;
    read.hidden = !message.mark_key || (!message.read && !bodyAvailable);
    star.setAttribute("aria-disabled", pending);
    read.setAttribute("aria-disabled", pending);
    renderStar(star, message);
    const readLabel = translate(message.read ? "messages.markUnread" : "messages.markRead");
    read.querySelector("span").textContent = readLabel;
    read.querySelector("use").setAttribute("href", message.read ? "#icon-envelope-open" : "#icon-envelope");
    read.setAttribute("aria-label", readLabel);
    read.title = readLabel;
  }

  function renderAttachments(attachments) {
    const section = $("#detail-attachments");
    const list = $("#detail-attachments-list");
    list.replaceChildren();
    section.hidden = attachments.length === 0;
    attachments.forEach((attachment) => {
      const item = document.createElement("article");
      item.className = "attachment-item";
      const type = String(attachment.content_type || "application/octet-stream").toLowerCase();
      if (["image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "image/avif"].includes(type) && attachment.url) {
        const preview = document.createElement("img");
        preview.className = "attachment-preview";
        preview.loading = "lazy";
        preview.alt = attachment.name || translate("messages.attachments");
        preview.src = attachment.url;
        item.appendChild(preview);
      }
      const details = document.createElement("div");
      details.className = "attachment-details";
      const name = document.createElement("strong");
      name.textContent = attachment.name || translate("messages.attachments");
      const meta = document.createElement("span");
      meta.className = "muted small";
      meta.textContent = `${type} · ${formatBytes(Number(attachment.size) || 0)}`;
      details.append(name, meta);
      if (attachment.url) {
        const download = document.createElement("a");
        download.className = "secondary file-download";
        download.href = attachment.url;
        download.download = attachment.name || "attachment";
        download.textContent = translate("messages.downloadAttachment");
        details.appendChild(download);
      }
      item.appendChild(details);
      list.appendChild(item);
    });
  }

  function openDetailMessageCompose(action) {
    if (!state.detail) return;
    openMessageCompose(action, state.detail.message, state.detail.body);
  }

  function openMessageCompose(action, message, body) {
    const form = $("#compose-form");
    form.reset();
    hideBanner("#compose-error");

    const originalTitle = String(message.title || "").trim() || "(sin asunto)";
    const bodyText = body && typeof body.body === "string" ? body.body : "";
    const copiedTitle = `CP ${state.user ? state.user.callsign : ""}: ${originalTitle}`;
    const title = action === "reply" ? `Re: ${originalTitle}` : copiedTitle;
    const titleInput = form.querySelector('[name="title"]');
    const bodyInput = form.querySelector('[name="body"]');
    const recipientInput = form.querySelector('[name="to"]');
    form.querySelector('[name="type"]').value = "P";
    recipientInput.value = action === "reply" ? (message.from || "") : "";
    form.querySelector('[name="via"]').value = "";
    titleInput.value = title.slice(0, titleInput.maxLength);
    bodyInput.value = action === "reply" ? quoteMessageBody(bodyText) : copiedMessageBody(message, body, bodyText);

    state.composeContext = {
      key: action === "reply" ? "compose.replyContext" : "compose.copyContext",
      number: message.number
    };
    renderComposeContext();
    setView("compose-view");

    const focusTarget = action === "reply" ? bodyInput : recipientInput;
    focusTarget.focus();
    if (action === "reply") focusTarget.setSelectionRange(0, 0);
  }

  function quoteMessageBody(body) {
    if (!body) return "";
    const quoted = String(body).replace(/\r\n?/g, "\n").split("\n").map((line) => `> ${line}`).join("\n");
    return `\n\n${quoted}`;
  }

  function copiedMessageBody(message, body, originalBody) {
    const details = [];
    const path = body && Array.isArray(body.path)
      ? body.path.map((callsign) => String(callsign || "").trim()).filter(Boolean)
      : [];
    if (path.length) details.push(`Path: !${path.join("!")}!`);

    const recipient = String(message.to || "").trim();
    if (recipient) {
      const route = formatMessageRoute(message.route).label;
      const destination = route && !recipient.includes("@") ? `${recipient}${route}` : recipient;
      details.push(`Original to ${destination}`);
    }

    if (!details.length) return originalBody;
    return `${details.join("\n")}\n\n${originalBody}`;
  }

  function renderComposeContext() {
    const context = $("#compose-context");
    if (!context) return;
    if (!state.composeContext) {
      context.hidden = true;
      context.textContent = "";
      return;
    }
    context.textContent = format(state.composeContext.key, { number: state.composeContext.number });
    context.hidden = false;
  }

  function clearComposeContext() {
    state.composeContext = null;
    renderComposeContext();
  }

  async function submitCompose(event) {
    event.preventDefault();
    hideBanner("#compose-error");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      const data = await request("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({
          type: form.get("type"),
          to: form.get("to"),
          via: form.get("via"),
          title: form.get("title"),
          body: form.get("body")
        })
      });
      formElement.reset();
      const notice = !data.import_configured
        ? translate("notices.sentUnconfigured")
        : (data.delay_secs
          ? format("notices.sentDelay", { delay: formatDuration(data.delay_secs) })
          : translate("notices.sent"));
      showBanner("#app-notice", notice, !data.import_configured);
      setView("messages-view");
    } catch (error) {
      handleError(error, "#compose-error");
    }
  }

  async function loadFiles() {
    if ($("#files-view").hidden) return;
    try {
      const data = await request("/api/files");
      state.files.groups = data.files || [];
      renderFiles();
    } catch (error) {
      handleError(error);
    }
  }

  function setFileSort(sort) {
    state.files.sort = ["date", "name", "type"].includes(sort) ? sort : "date";
    localStorage.setItem("linbpq_files_sort", state.files.sort);
    renderFiles();
  }

  function setFileMode(mode) {
    state.files.mode = mode === "list" ? "list" : "cards";
    localStorage.setItem("linbpq_files_mode", state.files.mode);
    renderFiles();
  }

  function fileGroupFiles(group) {
    return [group.primary].concat(group.auxiliary || []).filter(Boolean);
  }

  function fileGroupName(group) {
    return group.primary ? group.primary.name : group.name;
  }

  function fileGroupRepresentative(group) {
    if (group.primary) return group.primary;
    return fileGroupFiles(group).reduce((latest, file) => {
      if (!latest) return file;
      return (Date.parse(file.modified) || 0) > (Date.parse(latest.modified) || 0) ? file : latest;
    }, null);
  }

  function fileGroupDate(group) {
    const representative = fileGroupRepresentative(group);
    return representative ? representative.modified : "";
  }

  function fileGroupType(group) {
    const representative = group.primary || fileGroupRepresentative(group);
    if (representative && representative.mime) return representative.mime.toLowerCase();
    const name = representative ? representative.name : group.name;
    const extension = name.lastIndexOf(".");
    return extension >= 0 ? name.slice(extension + 1).toLowerCase() : "";
  }

  function fileType(file) {
    if (!file) return "—";
    if (file.mime) return file.mime;
    const extension = file.name ? file.name.lastIndexOf(".") : -1;
    return extension >= 0 ? file.name.slice(extension + 1).toLowerCase() : "—";
  }

  function fileSize(file) {
    return file && Number.isFinite(Number(file.size)) ? formatBytes(Number(file.size)) : "—";
  }

  function fileGroupSearchText(group) {
    return [group.name].concat(fileGroupFiles(group).reduce((values, file) => values.concat(file.name, file.mime), [])).join(" ").toLowerCase();
  }

  function sortedFileGroups(groups) {
    const collator = new Intl.Collator(state.language, { numeric: true, sensitivity: "base" });
    return groups.slice().sort((left, right) => {
      if (state.files.sort === "date") {
        const dateDifference = (Date.parse(fileGroupDate(right)) || 0) - (Date.parse(fileGroupDate(left)) || 0);
        if (dateDifference !== 0) return dateDifference;
      } else if (state.files.sort === "type") {
        const typeDifference = collator.compare(fileGroupType(left), fileGroupType(right));
        if (typeDifference !== 0) return typeDifference;
      }
      return collator.compare(fileGroupName(left), fileGroupName(right));
    });
  }

  function formatFileDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat(state.language, {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: "UTC"
    }).format(date);
  }

  function syncFileControls() {
    const { sort, query, mode, showAuxiliary } = state.files;
    const search = $("#files-search");
    const modeButton = $("#files-view-mode");
    const nextMode = mode === "cards" ? "list" : "cards";
    $("#files-sort").value = sort;
    if (search.value !== query) search.value = query;
    $("#clear-files-query").hidden = !query;
    setSearchIndicator($("#files-search-toggle"), "files", Boolean(query.trim()));
    $("#files-grid").dataset.mode = mode;
    $("#files-show-auxiliary").checked = showAuxiliary;
    modeButton.dataset.i18nAriaLabel = nextMode === "list" ? "files.showList" : "files.showCards";
    translateLabel(modeButton);
    modeButton.querySelectorAll("svg").forEach((icon) => {
      icon.toggleAttribute("hidden", icon.dataset.mode !== nextMode);
    });
    document.querySelectorAll("#files-mode-buttons button").forEach((button) => {
      button.setAttribute("aria-pressed", button.dataset.mode === mode);
    });
  }

  function renderFiles() {
    const grid = $("#files-grid");
    const query = state.files.query.trim().toLowerCase();
    const visibleGroups = state.files.showAuxiliary ? state.files.groups : state.files.groups.map((group) => {
      const visible = (file) => file && !/\.(err|7ix|7mf)$/i.test(file.name || "");
      return Object.assign({}, group, {
        primary: visible(group.primary) ? group.primary : null,
        auxiliary: (group.auxiliary || []).filter(visible)
      });
    }).filter((group) => group.primary || (group.auxiliary && group.auxiliary.length));
    const groups = sortedFileGroups(visibleGroups.filter((group) => !query || fileGroupSearchText(group).includes(query)));
    grid.replaceChildren();
    syncFileControls();
    const empty = $("#files-empty");
    empty.hidden = groups.length !== 0;
    const onlyHiddenFiles = state.files.groups.length > 0 && visibleGroups.length === 0;
    empty.textContent = translate(query ? "files.noResults" : onlyHiddenFiles ? "files.hiddenAuxiliary" : "files.empty");
    if (state.files.mode === "list" && groups.length) {
      renderFileDirectory(groups);
      return;
    }
    groups.forEach((group) => {
      const card = document.createElement("article");
      card.className = "file-card";
      if (group.primary && group.primary.mime && group.primary.mime.startsWith("image/")) {
        const preview = document.createElement("button");
        preview.className = "file-preview";
        preview.type = "button";
        preview.setAttribute("aria-label", format("files.previewLabel", { name: group.primary.name }));
        const image = document.createElement("img");
        image.loading = "lazy";
        image.alt = group.primary.name;
        image.src = `/api/files/${encodeURIComponent(group.primary.name)}`;
        preview.appendChild(image);
        preview.addEventListener("click", () => openFileLightbox(group.primary, preview));
        card.appendChild(preview);
      } else {
        const icon = document.createElement("div");
        icon.className = "file-icon";
        icon.textContent = group.primary ? "7+" : "META";
        card.appendChild(icon);
      }
      const content = document.createElement("div");
      content.className = "file-card-content";
      const title = document.createElement("h3");
      title.textContent = fileGroupName(group);
      content.appendChild(title);
      const representative = fileGroupRepresentative(group);
      if (representative) {
        const details = document.createElement("p");
        details.className = "muted small file-details";
        details.textContent = `${format("files.modified", { date: formatFileDate(representative.modified) })} · ${fileSize(representative)} · ${fileType(representative)}`;
        content.appendChild(details);
      }
      if (group.primary) {
        const actions = document.createElement("div");
        actions.className = "file-actions";
        const download = document.createElement("a");
        download.className = "secondary file-download";
        download.href = `/api/files/${encodeURIComponent(group.primary.name)}`;
        download.download = group.primary.name;
        download.textContent = translate("files.download");
        actions.appendChild(download);
        content.appendChild(actions);
      }
      card.appendChild(content);
      grid.appendChild(card);
    });
  }

  function renderFileDirectory(groups) {
    const wrapper = document.createElement("div");
    wrapper.className = "table-wrap files-directory";
    const table = document.createElement("table");
    const caption = document.createElement("caption");
    caption.className = "sr-only";
    caption.textContent = translate("files.tableCaption");
    table.appendChild(caption);

    const head = document.createElement("thead");
    const headerRow = document.createElement("tr");
    ["files.name", "files.type", "files.size", "files.date", "files.actions"].forEach((key) => {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = translate(key);
      headerRow.appendChild(cell);
    });
    head.appendChild(headerRow);
    table.appendChild(head);

    const body = document.createElement("tbody");
    groups.forEach((group) => {
      const row = document.createElement("tr");
      const representative = fileGroupRepresentative(group);

      const nameCell = document.createElement("td");
      nameCell.className = "file-directory-name";
      const nameLine = document.createElement("div");
      nameLine.className = "file-name-line";
      const marker = document.createElement("span");
      marker.className = "file-kind";
      marker.textContent = group.primary ? "7+" : "META";
      const name = document.createElement("span");
      name.className = "file-name";
      name.textContent = fileGroupName(group);
      nameLine.append(marker, name);
      nameCell.appendChild(nameLine);
      if (group.auxiliary && group.auxiliary.length) {
        const auxiliary = document.createElement("div");
        auxiliary.className = "muted small file-auxiliary";
        auxiliary.textContent = `${translate("files.auxiliary")}: ${group.auxiliary.map((file) => file.name).join(", ")}`;
        nameCell.appendChild(auxiliary);
      }
      row.appendChild(nameCell);

      const type = document.createElement("td");
      type.textContent = fileType(representative);
      row.appendChild(type);

      const size = document.createElement("td");
      size.textContent = fileSize(representative);
      row.appendChild(size);

      const date = document.createElement("td");
      date.textContent = representative ? formatFileDate(representative.modified) : "—";
      row.appendChild(date);

      const actions = document.createElement("td");
      if (group.primary) {
        const download = document.createElement("a");
        download.className = "secondary file-download";
        download.href = `/api/files/${encodeURIComponent(group.primary.name)}`;
        download.download = group.primary.name;
        download.textContent = translate("files.download");
        actions.appendChild(download);
      } else {
        actions.textContent = "—";
      }
      row.appendChild(actions);
      body.appendChild(row);
    });
    table.appendChild(body);
    wrapper.appendChild(table);
    $("#files-grid").appendChild(wrapper);
  }

  function openFileLightbox(file, trigger) {
    const lightbox = $("#file-lightbox");
    const image = $("#file-lightbox-image");
    const download = $("#file-lightbox-download");
    const viewport = $("#file-lightbox-viewport");
    state.lightboxTrigger = trigger;
    state.zoom = 1;
    viewport.scrollLeft = 0;
    viewport.scrollTop = 0;
    viewport.classList.remove("pannable");
    $("#file-zoom-out").disabled = true;
    $("#file-zoom-in").disabled = true;
    image.style.width = "";
    image.style.height = "";
    $("#file-lightbox-title").textContent = file.name;
    image.src = `/api/files/${encodeURIComponent(file.name)}`;
    image.alt = file.name;
    download.href = `/api/files/${encodeURIComponent(file.name)}`;
    download.download = file.name;
    lightbox.hidden = false;
    document.body.classList.add("modal-open");
    if (image.complete && image.naturalWidth) updateImageZoom();
    $("#file-lightbox-close").focus();
  }

  function updateImageZoom() {
    const image = $("#file-lightbox-image");
    const viewport = $("#file-lightbox-viewport");
    if (!image.naturalWidth || !image.naturalHeight || $("#file-lightbox").hidden) return;
    const fit = Math.min(1, viewport.offsetWidth / image.naturalWidth, viewport.offsetHeight / image.naturalHeight);
    image.style.width = `${image.naturalWidth * fit * state.zoom}px`;
    image.style.height = `${image.naturalHeight * fit * state.zoom}px`;
    viewport.classList.toggle("pannable", viewport.scrollWidth > viewport.clientWidth || viewport.scrollHeight > viewport.clientHeight);
    $("#file-zoom-out").disabled = state.zoom <= 1;
    $("#file-zoom-in").disabled = state.zoom >= 5;
  }

  function setImageZoom(value, anchor) {
    const zoom = Math.max(1, Math.min(5, value));
    const image = $("#file-lightbox-image");
    if (zoom === state.zoom || !image.naturalWidth) return;
    const viewport = $("#file-lightbox-viewport");
    const bounds = viewport.getBoundingClientRect();
    const x = anchor ? anchor.clientX : bounds.left + viewport.clientWidth / 2;
    const y = anchor ? anchor.clientY : bounds.top + viewport.clientHeight / 2;
    const before = image.getBoundingClientRect();
    state.zoom = zoom;
    updateImageZoom();
    const after = image.getBoundingClientRect();
    viewport.scrollLeft += after.left + (x - before.left) * after.width / before.width - x;
    viewport.scrollTop += after.top + (y - before.top) * after.height / before.height - y;
  }

  function closeFileLightbox() {
    const lightbox = $("#file-lightbox");
    if (!lightbox || lightbox.hidden) return;
    lightbox.hidden = true;
    $("#file-lightbox-image").removeAttribute("src");
    $("#file-lightbox-download").removeAttribute("href");
    $("#file-lightbox-download").removeAttribute("download");
    document.body.classList.remove("modal-open");
    imageDrag = null;
    $("#file-lightbox-viewport").classList.remove("dragging");
    const trigger = state.lightboxTrigger;
    state.lightboxTrigger = null;
    if (trigger && document.contains(trigger)) trigger.focus();
  }

  function formatBytes(size) {
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatCompactBytes(size) {
    if (size < 1024) return `${size}B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)}K`;
    return `${(size / (1024 * 1024)).toFixed(1)}M`;
  }

  function handleHistoryNavigation() {
    if (!state.user) {
      clearRouteHistory();
      return;
    }
    restoreRoute();
  }

  function syncResponsiveOrder(mobile) {
    const active = document.activeElement;
    const search = $("#files-search-panel");
    const clear = $("#clear-compose");
    if (mobile) {
      search.parentElement.append(search);
      clear.parentElement.append(clear);
    } else {
      search.parentElement.prepend(search);
      clear.parentElement.prepend(clear);
    }
    if (document.activeElement !== active && active.getClientRects().length) {
      active.focus({ preventScroll: true });
    }
  }

  function init() {
    applyTranslations();
    syncResponsiveOrder(mobileLayout.matches);
    mobileLayout.addEventListener("change", (event) => {
      syncResponsiveOrder(event.matches);
      renderDetailReadingMode();
    });
    observeDetailWidth();
    const accountToggle = $("#account-toggle");
    const filesOptions = $("#files-options");
    const searchToggle = $("#message-search-toggle");
    const queryInput = $("#message-query");
    document.querySelectorAll(".search-disclosure").forEach(setupSearchDisclosure);
    syncFileControls();
    $("#login-form").addEventListener("submit", login);
    $("#logout-button").addEventListener("click", logout);
    accountToggle.addEventListener("click", () => {
      accountToggle.setAttribute("aria-expanded", accountToggle.getAttribute("aria-expanded") !== "true");
    });
    document.addEventListener("click", (event) => {
      if (!accountToggle.closest(".account").contains(event.target)) {
        accountToggle.setAttribute("aria-expanded", "false");
      }
      if (filesOptions.open && !filesOptions.contains(event.target)) filesOptions.open = false;
    });
    $("#login-language").addEventListener("change", (event) => setLanguage(event.target.value));
    $("#app-language").addEventListener("change", (event) => setLanguage(event.target.value));
    document.querySelectorAll(".tab[data-view]").forEach((button) => button.addEventListener("click", () => {
      if (button.dataset.view === "compose-view") clearComposeContext();
      setView(button.dataset.view);
    }));
    window.addEventListener("popstate", handleHistoryNavigation);
    $("#message-filters").addEventListener("submit", (event) => {
      event.preventDefault();
      queryInput.value = queryInput.value.trim();
      setMessageQuery(queryInput.value);
      if (searchToggle.getClientRects().length) {
        setSearchOpen(searchToggle, false);
        searchToggle.focus({ preventScroll: true });
      }
      reloadFirstPage();
    });
    queryInput.addEventListener("input", updateClearSearch);
    $("#clear-message-query").addEventListener("click", () => {
      queryInput.value = "";
      queryInput.focus();
      if (!state.messageQuery) {
        updateClearSearch();
        return;
      }
      setMessageQuery("");
      reloadFirstPage();
    });
    document.querySelectorAll("#message-categories button").forEach((button) => button.addEventListener("click", () => {
      setMessageCategory(button.dataset.category);
      reloadFirstPage();
    }));
    $("#message-category-select").addEventListener("change", (event) => {
      setMessageCategory(event.target.value);
      reloadFirstPage();
    });
    $("#message-favorites").addEventListener("click", () => {
      setMessageCategory(state.messageCategory === "starred" ? "" : "starred");
      reloadFirstPage();
    });
    $("#message-unread").addEventListener("click", () => {
      setUnreadOnly(!state.unreadOnly);
      reloadFirstPage();
    });
    $("#clear-read-history").addEventListener("click", clearReadHistory);
    $("#refresh-messages").addEventListener("click", loadMessages);
    $("#previous-page").addEventListener("click", () => { if (state.page > 1) { state.page--; loadMessages(); } });
    $("#next-page").addEventListener("click", () => { if (state.page < state.totalPages) { state.page++; loadMessages(); } });
    $("#close-detail").addEventListener("click", () => setView("messages-view"));
    $("#detail-reply").addEventListener("click", () => openDetailMessageCompose("reply"));
    $("#detail-copy").addEventListener("click", () => openDetailMessageCompose("copy"));
    $("#detail-fit").addEventListener("click", (event) => {
      state.fitDetailColumns = event.currentTarget.getAttribute("aria-pressed") !== "true";
      renderDetailReadingMode();
    });
    $("#detail-star").addEventListener("click", () => {
      const { message } = state.detail;
      changeMessageMarks(message, { starred: !message.starred });
    });
    $("#detail-read").addEventListener("click", () => {
      const { message } = state.detail;
      changeMessageMarks(message, { read: !message.read });
    });
    $("#compose-form").addEventListener("submit", submitCompose);
    $("#compose-form").addEventListener("reset", () => {
      clearComposeContext();
      hideBanner("#compose-error");
    });
    $("#refresh-files").addEventListener("click", loadFiles);
    $("#files-show-auxiliary").addEventListener("change", (event) => {
      state.files.showAuxiliary = event.target.checked;
      localStorage.setItem("linbpq_files_show_auxiliary", String(state.files.showAuxiliary));
      renderFiles();
    });
    $("#files-search").addEventListener("input", (event) => {
      state.files.query = event.target.value;
      renderFiles();
    });
    $("#clear-files-query").addEventListener("click", () => {
      state.files.query = "";
      $("#files-search").focus();
      renderFiles();
    });
    $("#files-sort").addEventListener("change", (event) => setFileSort(event.target.value));
    $("#files-view-mode").addEventListener("click", () => {
      setFileMode(state.files.mode === "cards" ? "list" : "cards");
    });
    document.querySelectorAll("#files-mode-buttons button").forEach((button) => {
      button.addEventListener("click", () => setFileMode(button.dataset.mode));
    });
    $("#file-lightbox-close").addEventListener("click", closeFileLightbox);
    $("#file-lightbox-backdrop").addEventListener("click", closeFileLightbox);
    document.querySelectorAll("[data-dismiss]").forEach((button) => {
      button.addEventListener("click", () => hideBanner(`#${button.dataset.dismiss}`));
    });
    $("#app-notice").addEventListener("focusin", () => clearTimeout(noticeTimer));
    $("#file-lightbox-image").addEventListener("load", updateImageZoom);
    $("#file-zoom-in").addEventListener("click", () => setImageZoom(state.zoom * 1.25));
    $("#file-zoom-out").addEventListener("click", () => setImageZoom(state.zoom / 1.25));
    $("#file-zoom-reset").addEventListener("click", () => setImageZoom(1));
    const viewport = $("#file-lightbox-viewport");
    viewport.addEventListener("wheel", (event) => {
      if (!event.deltaY || event.ctrlKey) return;
      event.preventDefault();
      const delta = event.deltaMode === 0 ? event.deltaY / 100 : event.deltaY / 3;
      setImageZoom(state.zoom * 1.25 ** -Math.max(-1, Math.min(1, delta)), event);
    }, { passive: false });
    viewport.addEventListener("pointerdown", (event) => {
      if (imageDrag || !viewport.classList.contains("pannable") || event.button !== 0) return;
      imageDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add("dragging");
    });
    viewport.addEventListener("pointermove", (event) => {
      if (!imageDrag || imageDrag.pointerId !== event.pointerId) return;
      viewport.scrollLeft = imageDrag.left - (event.clientX - imageDrag.x);
      viewport.scrollTop = imageDrag.top - (event.clientY - imageDrag.y);
    });
    viewport.addEventListener("lostpointercapture", (event) => {
      if (!imageDrag || imageDrag.pointerId !== event.pointerId) return;
      imageDrag = null;
      viewport.classList.remove("dragging");
    });
    window.addEventListener("resize", updateImageZoom);
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      closeFileLightbox();
      if (accountToggle.getAttribute("aria-expanded") === "true" && accountToggle.getClientRects().length) {
        accountToggle.setAttribute("aria-expanded", "false");
        accountToggle.focus();
      } else if (filesOptions.open && filesOptions.contains(event.target)) {
        filesOptions.open = false;
        filesOptions.querySelector("summary").focus();
      }
    });
    loadSession();
  }

  document.addEventListener("DOMContentLoaded", init);
}());
