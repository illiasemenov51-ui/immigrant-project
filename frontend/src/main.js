const state = {
  route: getRouteFromLocation(),
  loading: true,
  error: null,
  bootstrap: null,
  auth: {
    loading: true,
    user: null,
    providers: [],
    mode: "login",
    provider: "local",
    form: {
      email: "",
      password: "",
      displayName: "",
    },
    error: null,
  },
  chat: {
    activeWorkflowId: null,
    threads: {},
    draft: "",
  },
};

const app = document.getElementById("app");

window.addEventListener("popstate", () => {
  state.route = getRouteFromLocation();
  render();
});

app.addEventListener("click", (event) => {
  const routeButton = event.target.closest("[data-route]");
  if (routeButton) {
    navigate(routeButton.dataset.route);
    return;
  }

  const providerButton = event.target.closest("[data-auth-provider]");
  if (providerButton) {
    const providerId = providerButton.dataset.authProvider;
    const provider = state.auth.providers.find((item) => item.id === providerId);

    if (provider && provider.enabled) {
      state.auth.provider = providerId;
      state.auth.error = null;
      render();
    }

    return;
  }

  const modeButton = event.target.closest("[data-auth-mode]");
  if (modeButton) {
    state.auth.mode = modeButton.dataset.authMode;
    state.auth.error = null;
    render();
    return;
  }

  const logoutButton = event.target.closest("[data-auth-logout]");
  if (logoutButton) {
    void handleLogout();
    return;
  }

  const workflowButton = event.target.closest("[data-workflow-id]");
  if (workflowButton) {
    state.chat.activeWorkflowId = workflowButton.dataset.workflowId;
    ensureThreadForActiveWorkflow();
    render();
    return;
  }

  const suggestionButton = event.target.closest("[data-chat-suggestion]");
  if (suggestionButton) {
    const suggestion = suggestionButton.dataset.chatSuggestion || "";
    state.chat.draft = suggestion;
    void submitChatMessage(suggestion);
    return;
  }

  const promptButton = event.target.closest("[data-chat-prompt]");
  if (promptButton) {
    const prompt = promptButton.dataset.chatPrompt || "";
    state.chat.draft = prompt;
    render();
    return;
  }
});

app.addEventListener("input", (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    if (target.closest("[data-auth-form]")) {
      state.auth.form[target.name] = target.value;
    }
    return;
  }

  if (target instanceof HTMLTextAreaElement) {
    if (target.closest("[data-chat-form]")) {
      state.chat.draft = target.value;
      target.style.height = "auto";
      target.style.height = `${Math.min(target.scrollHeight, 180)}px`;
    }
  }
});

app.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }

  if (form.matches("[data-auth-form]")) {
    event.preventDefault();
    void handleAuthSubmit();
    return;
  }

  if (form.matches("[data-chat-form]")) {
    event.preventDefault();
    void submitChatMessage(state.chat.draft);
  }
});

init();

async function init() {
  renderLoading("Подключаем preview, auth и knowledge base.");

  try {
    const [bootstrap, providers, currentAuth] = await Promise.all([
      loadBootstrap(),
      loadAuthProviders(),
      loadCurrentUser(),
    ]);

    state.bootstrap = bootstrap;
    state.chat.activeWorkflowId = bootstrap.workflows?.[0]?.id ?? null;
    state.auth.providers = providers;
    state.auth.user = currentAuth?.user ?? null;
    state.auth.loading = false;
    state.loading = false;
    ensureThreadForActiveWorkflow();
    render();
  } catch (error) {
    state.loading = false;
    state.auth.loading = false;
    state.error =
      error instanceof Error
        ? error.message
        : "Не удалось загрузить MVP-контекст.";
    render();
  }
}

function navigate(path, replace = false) {
  const nextPath = normalizePath(path);
  if (replace) {
    window.history.replaceState({}, "", nextPath);
  } else if (window.location.pathname !== nextPath) {
    window.history.pushState({}, "", nextPath);
  }

  state.route = getRouteFromLocation();
  render();
}

async function loadBootstrap() {
  return requestJson("/api/bootstrap");
}

async function loadAuthProviders() {
  const response = await requestJson("/api/auth/providers");
  return response.providers ?? [];
}

async function loadCurrentUser() {
  const response = await fetch("/api/auth/me", {
    headers: {
      Accept: "application/json",
    },
  });

  if (response.status === 401) {
    return null;
  }

  if (!response.ok) {
    const error = await parseApiError(response);
    throw new Error(error.message || `Auth check failed (${response.status}).`);
  }

  return response.json();
}

async function handleAuthSubmit() {
  state.auth.error = null;

  try {
    const provider = state.auth.provider;
    const payload = buildAuthPayload();
    let response;

    if (provider === "local") {
      const endpoint =
        state.auth.mode === "register" ? "/api/auth/register" : "/api/auth/login";
      response = await requestJson(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    } else {
      response = await requestJson(`/api/auth/oauth/${provider}`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    }

    state.auth.user = response.user;
    state.auth.form.password = "";
    state.bootstrap = await loadBootstrap();
    ensureThreadForActiveWorkflow();
    navigate("/app", true);
  } catch (error) {
    state.auth.error =
      error instanceof Error
        ? error.message
        : "Не удалось выполнить вход.";
    render();
  }
}

async function handleLogout() {
  const previousBootstrap = state.bootstrap;

  try {
    await requestJson("/api/auth/logout", {
      method: "POST",
    });
  } catch (_error) {
    // Keep local reset even if the server request fails.
  }

  state.auth.user = null;
  try {
    state.bootstrap = await loadBootstrap();
  } catch (_error) {
    state.bootstrap = previousBootstrap;
  }
  state.chat.activeWorkflowId = null;
  state.chat.threads = {};
  state.chat.draft = "";
  state.auth.error = null;
  state.auth.form.password = "";
  ensureThreadForActiveWorkflow();
  navigate("/", true);
}

async function submitChatMessage(message) {
  const text = String(message || "").trim();
  if (!text) {
    return;
  }

  const workflow = getActiveWorkflow();
  if (!workflow) {
    return;
  }

  const thread = getThread(workflow.id);
  thread.push(createMessage("user", text));
  thread.push(createAssistantReply(text, workflow));
  state.chat.draft = "";
  render();
}

async function requestJson(path, options = {}) {
  const headers = {
    Accept: "application/json",
    ...(options.headers || {}),
  };

  if (options.body) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers,
  });

  if (!response.ok) {
    const error = await parseApiError(response);
    throw new Error(error.message || `Request failed (${response.status}).`);
  }

  return response.json();
}

async function parseApiError(response) {
  try {
    return await response.json();
  } catch (_error) {
    return {
      message: `Request failed (${response.status}).`,
    };
  }
}

function render() {
  if (state.error) {
    renderError(state.error);
    return;
  }

  if (state.loading || state.auth.loading) {
    renderLoading("Подключаем рабочее пространство.");
    return;
  }

  if (!state.bootstrap) {
    renderLoading("Подготавливаем данные.");
    return;
  }

  document.title = routeTitle(state.route);

  if (state.route === "app") {
    if (!state.auth.user) {
      renderLoginPage("Войдите, чтобы открыть приватный чат и документы.");
      return;
    }

    renderWorkspace();
    return;
  }

  if (state.route === "login") {
    renderLoginPage(
      state.auth.user
        ? "Вы уже вошли. Можно сразу открыть приложение."
        : "Вход в Immigo AI откроет чат, документы и дорожные карты."
    );
    return;
  }

  renderPublicPreview();
}

function renderPublicPreview() {
  const workflow = state.bootstrap.workflows?.[0];

  app.innerHTML = `
    <div class="page page--preview">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark">Immigo AI</div>
          <div class="brand-note">Public preview · Poland first</div>
        </div>
        <nav class="nav-pill-row">
          <button class="nav-pill active" type="button" data-route="/">Preview</button>
          <button class="nav-pill" type="button" data-route="/login">Login</button>
          <button class="nav-pill nav-pill--strong" type="button" data-route="/app">
            Open app
            ${icon("arrow")}
          </button>
        </nav>
      </header>

      <main class="preview-layout">
        <section class="hero">
          <div class="hero-copy">
            <p class="eyebrow">Immigrant OS for Poland</p>
            <h1>Никогда больше не пропустите важный документ, срок или государственную процедуру.</h1>
            <p class="hero-text">
              Immigo AI объединяет документы, напоминания, roadmap по Польше и интеграции вроде
              gov.pl, ePUAP, ZUS и NFZ в одном спокойном рабочем пространстве.
            </p>

            <div class="hero-actions">
              <button class="primary-button" type="button" data-route="/login">
                Войти и начать
                ${icon("login")}
              </button>
              <button class="secondary-button" type="button" data-route="/app">
                Посмотреть приложение
                ${icon("arrow")}
              </button>
            </div>

            <div class="hero-stats">
              <div class="stat-card">
                <strong>OCR</strong>
                <span>Scan, classify, validate.</span>
              </div>
              <div class="stat-card">
                <strong>Deadlines</strong>
                <span>Smart reminders and timelines.</span>
              </div>
              <div class="stat-card">
                <strong>Roadmaps</strong>
                <span>Country-first procedures.</span>
              </div>
            </div>
          </div>

          <div class="hero-art">
            ${renderBrainScene()}
          </div>
        </section>

        <section class="feature-grid">
          ${previewFeatureCards()
            .map(
              (card) => `
                <article class="feature-card">
                  <div class="feature-icon">${icon(card.icon)}</div>
                  <div class="feature-content">
                    <h3>${card.title}</h3>
                    <p>${card.copy}</p>
                  </div>
                </article>
              `
            )
            .join("")}
        </section>

        <section class="snapshot-grid">
          <article class="snapshot-card snapshot-card--wide">
            <div class="section-kicker">AI timeline</div>
            <h2>${workflow.title}</h2>
            <div class="timeline-slim">
              ${workflow.roadmap
                .slice(0, 4)
                .map(
                  (step, index) => `
                    <div class="timeline-slim-row">
                      <span class="timeline-index">${index + 1}</span>
                      <div>
                        <strong>${step.title}</strong>
                        <p>${step.why}</p>
                      </div>
                    </div>
                  `
                )
                .join("")}
            </div>
          </article>

          <article class="snapshot-card">
            <div class="section-kicker">Integrations</div>
            <div class="integration-cloud">
              ${previewIntegrations()
                .map(
                  (item) => `
                    <span class="integration-chip">${item}</span>
                  `
                )
                .join("")}
            </div>
          </article>

          <article class="snapshot-card">
            <div class="section-kicker">Context</div>
            <h3>${workflow.title}</h3>
            <p>${workflow.nextAction}</p>
            <div class="mini-context">
              <span>${formatDateLabel(workflow.expiration.expiryDate)}</span>
              <span>${workflow.dependencies.length} dependencies</span>
              <span>${workflow.officialSources.filter((item) => item.url).length} official links</span>
            </div>
          </article>
        </section>
      </main>
    </div>
  `;
}

function renderLoginPage(message) {
  app.innerHTML = `
    <div class="page page--login">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark">Immigo AI</div>
          <div class="brand-note">Private workspace login</div>
        </div>
        <nav class="nav-pill-row">
          <button class="nav-pill" type="button" data-route="/">Preview</button>
          <button class="nav-pill active" type="button" data-route="/login">Login</button>
          <button class="nav-pill nav-pill--strong" type="button" data-route="/app">
            Open app
            ${icon("arrow")}
          </button>
        </nav>
      </header>

      <main class="login-layout">
        <section class="login-visual">
          <div class="eyebrow">Access the assistant</div>
          <h1>Публичная витрина ведёт в приватное рабочее пространство.</h1>
          <p>${message}</p>
          ${renderBrainScene()}
          <div class="login-badges">
            <span class="integration-chip">Email + password</span>
            <span class="integration-chip">Google</span>
            <span class="integration-chip integration-chip--muted">Facebook planned</span>
          </div>
        </section>

        <section class="auth-card">
          ${renderAuthPanel()}
        </section>
      </main>
    </div>
  `;
}

function renderWorkspace() {
  const workflow = getActiveWorkflow();
  const thread = getThread(workflow.id);

  app.innerHTML = `
    <div class="page page--workspace">
      <header class="topbar topbar--workspace">
        <div class="brand">
          <div class="brand-mark">Immigo AI</div>
          <div class="brand-note">${state.auth.user.displayName} · ${state.bootstrap.appContext.country}</div>
        </div>
        <nav class="nav-pill-row">
          <button class="nav-pill" type="button" data-route="/">Preview</button>
          <button class="nav-pill" type="button" data-route="/login">Login</button>
          <button class="nav-pill active" type="button" data-route="/app">App</button>
          <button class="nav-pill nav-pill--ghost" type="button" data-auth-logout>
            Logout
            ${icon("logout")}
          </button>
        </nav>
      </header>

      <main class="workspace-layout">
        <aside class="sidebar sidebar--left">
          <section class="sidebar-card">
            <div class="section-kicker">Cases</div>
            <div class="case-list">
              ${state.bootstrap.workflows
                .map(
                  (item) => `
                    <button
                      class="case-card ${item.id === workflow.id ? "active" : ""}"
                      type="button"
                      data-workflow-id="${item.id}"
                    >
                      <div class="case-card-title">${item.title}</div>
                      <div class="case-card-subtitle">${item.subtitle}</div>
                      <span class="case-card-meta">${formatDaysLeft(daysBetween(todayDate(), parseDate(item.expiration.expiryDate)))}</span>
                    </button>
                  `
                )
                .join("")}
            </div>
          </section>

          <section class="sidebar-card">
            <div class="section-kicker">Modules</div>
            <div class="module-stack">
              ${["Chat", "Documents", "Timeline", "Lawyer mode"]
                .map(
                  (module) => `
                    <button class="module-chip" type="button" data-chat-prompt="Покажи ${module.toLowerCase()} для текущего сценария">
                      ${module}
                    </button>
                  `
                )
                .join("")}
            </div>
          </section>
        </aside>

        <section class="chat-shell">
          <div class="chat-header">
            <div>
              <div class="section-kicker">Chat</div>
              <h1>${workflow.title}</h1>
              <p>${workflow.subtitle}</p>
            </div>
            <div class="chat-badges">
              <span class="status-chip status-chip--soft">Confidence ${(workflow.extraction.confidence * 100).toFixed(0)}%</span>
              <span class="status-chip status-chip--soft">${workflow.dependencies.length} dependencies</span>
            </div>
          </div>

          <div class="chat-stream" data-chat-stream>
            ${thread
              .map(
                (message) => `
                  <article class="message ${message.role}">
                    <div class="message-meta">
                      <span>${message.role === "assistant" ? "Immigo AI" : state.auth.user.displayName}</span>
                      <span>${message.timeLabel}</span>
                    </div>
                    <div class="message-bubble">
                      ${escapeHtml(message.text).replaceAll("\n", "<br />")}
                    </div>
                    ${
                      message.highlights?.length
                        ? `
                        <div class="message-highlights">
                          ${message.highlights
                            .map((highlight) => `<span class="integration-chip">${escapeHtml(highlight)}</span>`)
                            .join("")}
                        </div>
                      `
                        : ""
                    }
                  </article>
                `
              )
              .join("")}
          </div>

          <div class="prompt-row">
            ${getChatSuggestions(workflow)
              .map(
                (prompt) => `
                  <button class="prompt-chip" type="button" data-chat-suggestion="${escapeHtml(prompt)}">
                    ${prompt}
                  </button>
                `
              )
              .join("")}
          </div>

          <form class="chat-form" data-chat-form>
            <label class="chat-input-wrap">
              <span class="chat-label">Ask Immigo AI</span>
              <textarea
                name="message"
                class="chat-input"
                rows="3"
                placeholder="Спроси о сроках, документах, зависимостях или следующем шаге..."
              >${escapeHtml(state.chat.draft)}</textarea>
            </label>
            <div class="chat-actions">
              <span class="chat-hint">Enter to send via button. Short, structured answers by design.</span>
              <button class="primary-button" type="submit">
                Send
                ${icon("send")}
              </button>
            </div>
          </form>
        </section>

        <aside class="sidebar sidebar--right">
          <section class="sidebar-card">
            <div class="section-kicker">Current dossier</div>
            <div class="dossier-stack">
              <div class="dossier-row">
                <span>Expiry</span>
                <strong>${formatDateLabel(workflow.expiration.expiryDate)}</strong>
              </div>
              <div class="dossier-row">
                <span>Risk</span>
                <strong>${workflow.expiration.riskLevel}</strong>
              </div>
              <div class="dossier-row">
                <span>Reminders</span>
                <strong>${workflow.expiration.reminderDays.join(" / ")} days</strong>
              </div>
            </div>
          </section>

          <section class="sidebar-card">
            <div class="section-kicker">Dependencies</div>
            <div class="dependency-stack">
              ${workflow.dependencies
                .map(
                  (item) => `
                    <div class="dependency-item">
                      <strong>${item.label}</strong>
                      <span>${item.effect}</span>
                    </div>
                  `
                )
                .join("")}
            </div>
          </section>

          <section class="sidebar-card">
            <div class="section-kicker">Integrations</div>
            <div class="integration-cloud">
              ${previewIntegrations()
                .slice(0, 6)
                .map((item) => `<span class="integration-chip">${item}</span>`)
                .join("")}
            </div>
          </section>

          <section class="sidebar-card">
            <div class="section-kicker">Official sources</div>
            <div class="source-stack">
              ${workflow.officialSources
                .map(
                  (item) => `
                    <div class="source-item">
                      <strong>${item.label}</strong>
                      <span>${item.url ? "linked" : "manual"}</span>
                    </div>
                  `
                )
                .join("")}
            </div>
          </section>
        </aside>
      </main>
    </div>
  `;

  const stream = app.querySelector("[data-chat-stream]");
  if (stream) {
    stream.scrollTop = stream.scrollHeight;
  }
}

function renderAuthPanel() {
  const selectedProvider =
    state.auth.providers.find((item) => item.id === state.auth.provider) ??
    state.auth.providers[0];
  const actionLabel = authActionLabel(state.auth.provider, state.auth.mode);
  const passwordVisible = state.auth.provider === "local";
  const note =
    state.auth.provider === "local"
      ? "Локальный вход подходит для быстрого MVP и тестовых аккаунтов."
      : "OAuth-профиль связывается с учеткой и открывает доступ к приватному чату.";

  return `
    <div class="auth-panel">
      <div class="auth-panel-head">
        <div class="section-kicker">Login</div>
        <h2>Аккаунт Immigo AI</h2>
      </div>

      <div class="segmented">
        <button class="segmented-button ${state.auth.mode === "login" ? "active" : ""}" type="button" data-auth-mode="login">
          Войти
        </button>
        <button class="segmented-button ${state.auth.mode === "register" ? "active" : ""}" type="button" data-auth-mode="register">
          Регистрация
        </button>
      </div>

      <div class="provider-list">
        ${state.auth.providers
          .map(
            (provider) => `
              <button
                type="button"
                class="provider-card ${provider.id === state.auth.provider ? "active" : ""} ${provider.enabled ? "" : "disabled"}"
                data-auth-provider="${provider.id}"
                ${provider.enabled ? "" : "disabled"}
              >
                <span>
                  <strong>${provider.label}</strong>
                  <small>${provider.description}</small>
                </span>
                <em>${provider.status}</em>
              </button>
            `
          )
          .join("")}
      </div>

      <form class="auth-form" data-auth-form>
        <label class="field">
          <span>Email</span>
          <input
            type="email"
            name="email"
            value="${escapeHtml(state.auth.form.email)}"
            autocomplete="email"
            placeholder="name@domain.com"
            required
          />
        </label>

        <label class="field">
          <span>Имя профиля</span>
          <input
            type="text"
            name="displayName"
            value="${escapeHtml(state.auth.form.displayName)}"
            autocomplete="name"
            placeholder="Как показывать имя"
          />
        </label>

        ${
          passwordVisible
            ? `
              <label class="field">
                <span>Пароль</span>
                <input
                  type="password"
                  name="password"
                  value="${escapeHtml(state.auth.form.password)}"
                  autocomplete="${state.auth.mode === "register" ? "new-password" : "current-password"}"
                  placeholder="Минимум 8 символов"
                  required
                />
              </label>
            `
            : `
              <div class="auth-note">
                ${note}
              </div>
            `
        }

        <button class="primary-button primary-button--full" type="submit">
          ${actionLabel}
          ${icon("login")}
        </button>
      </form>

      ${state.auth.error ? `<div class="auth-error">${escapeHtml(state.auth.error)}</div>` : ""}

      <div class="auth-footer">
        <span>${selectedProvider?.enabled ? `Selected: ${selectedProvider.label}` : "Choose an available provider."}</span>
      </div>
    </div>
  `;
}

function renderBrainScene() {
  return `
    <div class="brain-scene">
      <div class="brain-card">
        <div class="brain-core">
          ${icon("brain")}
        </div>
        <div class="brain-orbit brain-orbit--books">
          ${icon("book")}
          <span>Books</span>
        </div>
        <div class="brain-orbit brain-orbit--card">
          ${icon("card")}
          <span>Karta pobytu</span>
        </div>
        <div class="brain-orbit brain-orbit--integration">
          ${icon("link")}
          <span>ePUAP · ZUS · NFZ</span>
        </div>
        <div class="brain-orbit brain-orbit--calendar">
          ${icon("calendar")}
          <span>Deadlines</span>
        </div>
        <div class="brain-network-line brain-network-line--a"></div>
        <div class="brain-network-line brain-network-line--b"></div>
        <div class="brain-network-line brain-network-line--c"></div>
      </div>
    </div>
  `;
}

function previewFeatureCards() {
  return [
    {
      icon: "document",
      title: "Document Vault",
      copy: "OCR extracts document type, expiry and key fields, then stores them in a clean vault.",
    },
    {
      icon: "calendar",
      title: "Expiration Tracker",
      copy: "Timeline alerts at 90, 60, 30, 7 and 1 day before a document expires.",
    },
    {
      icon: "book",
      title: "Roadmaps",
      copy: "Country-first procedures explain the next step, why it matters and what to prepare.",
    },
    {
      icon: "link",
      title: "Integrations",
      copy: "Prepare for gov.pl, ePUAP, ZUS, NFZ, calendar, email and future messaging hooks.",
    },
    {
      icon: "shield",
      title: "Lawyer Mode",
      copy: "High-risk cases can be flagged and escalated without mixing them with routine guidance.",
    },
    {
      icon: "brain",
      title: "AI Context",
      copy: "Dependencies connect passport, visa, residence card, insurance and other linked documents.",
    },
  ];
}

function previewIntegrations() {
  return ["gov.pl", "ePUAP", "ZUS", "NFZ", "mObywatel", "Calendar", "Email", "Telegram"];
}

function getChatSuggestions(workflow) {
  return [
    `Что делать дальше по ${workflow.title.toLowerCase()}?`,
    "Какие документы нужны?",
    "Покажи зависимости по этому документу",
    "Сколько дней осталось до срока?",
  ];
}

function ensureThreadForActiveWorkflow() {
  const workflow = getActiveWorkflow();
  if (!workflow) {
    return;
  }

  if (!state.chat.threads[workflow.id]) {
    state.chat.threads[workflow.id] = [
      createMessage(
        "assistant",
        `Я открыл сценарий "${workflow.title}". Спроси меня про сроки, документы, зависимости или следующий шаг.`,
        [workflow.title, workflow.subtitle]
      ),
    ];
  }
}

function getThread(workflowId) {
  if (!state.chat.threads[workflowId]) {
    const workflow = state.bootstrap?.workflows?.find((item) => item.id === workflowId);
    if (workflow) {
      state.chat.threads[workflowId] = [
        createMessage(
          "assistant",
          `Я открыл сценарий "${workflow.title}". Спроси меня про сроки, документы, зависимости или следующий шаг.`,
          [workflow.title, workflow.subtitle]
        ),
      ];
    } else {
      state.chat.threads[workflowId] = [];
    }
  }

  return state.chat.threads[workflowId];
}

function createMessage(role, text, highlights = []) {
  return {
    role,
    text,
    highlights,
    timeLabel: timeLabel(),
  };
}

function createAssistantReply(text, workflow) {
  const normalized = text.toLowerCase();
  const expiry = parseDate(workflow.expiration.expiryDate);
  const daysLeft = daysBetween(todayDate(), expiry);

  if (matchesAny(normalized, ["срок", "истека", "deadline", "expiration"])) {
    return createMessage(
      "assistant",
      `По сценарию "${workflow.title}" срок окончания: ${formatDateLabel(workflow.expiration.expiryDate)}. Осталось ${formatDaysLeft(daysLeft)}. Я бы включил напоминания по схеме ${workflow.expiration.reminderDays.join(" / ")} дней.`,
      [
        formatDateLabel(workflow.expiration.expiryDate),
        `${formatDaysLeft(daysLeft)}`,
        `${workflow.expiration.reminderDays.length} reminders`,
      ]
    );
  }

  if (matchesAny(normalized, ["документ", "documents", "что нужно", "список"])) {
    const labels = workflow.documentFields.slice(0, 5).map((item) => item.label);
    return createMessage(
      "assistant",
      `Для "${workflow.title}" я вижу базовый пакет: ${labels.join(", ")}. ` +
        `Почему он нужен: без этих полей система не сможет проверить срок, идентичность и следующий шаг.`,
      labels
    );
  }

  if (matchesAny(normalized, ["завис", "dependency", "связ", "что связано"])) {
    return createMessage(
      "assistant",
      `Связанные документы для "${workflow.title}": ${workflow.dependencies
        .map((item) => item.label)
        .join(", ")}. ` +
        `Эти зависимости важны, потому что срок или статус одного документа может повлиять на другой.`,
      workflow.dependencies.map((item) => item.label)
    );
  }

  if (matchesAny(normalized, ["шаг", "roadmap", "next", "дальше", "делать"])) {
    return createMessage(
      "assistant",
      `Следующий шаг по "${workflow.title}": ${workflow.nextAction} ` +
        `Я бы начал с: ${workflow.roadmap[0]?.title || "проверки исходных данных"}.`,
      [workflow.roadmap[0]?.title || "Next step", workflow.nextAction]
    );
  }

  if (matchesAny(normalized, ["страх", "insurance", "ubezpieczenie"])) {
    const insurance = state.bootstrap?.workflows?.find((item) =>
      item.title.toLowerCase().includes("страх")
    );
    if (insurance) {
      return createMessage(
        "assistant",
        `Страховка обычно связана с текущим статусом и следующей процедурой. ` +
          `В системе есть отдельный сценарий "${insurance.title}" со сроком ${formatDateLabel(
            insurance.expiration.expiryDate
          )}.`,
        [insurance.title, formatDateLabel(insurance.expiration.expiryDate)]
      );
    }
  }

  return createMessage(
    "assistant",
    `Я держу в контексте сценарий "${workflow.title}". Могу проверить сроки, документы, зависимости или следующий шаг по Польше.`,
    [
      workflow.title,
      formatDateLabel(workflow.expiration.expiryDate),
      workflow.nextAction,
    ]
  );
}

function matchesAny(text, list) {
  return list.some((item) => text.includes(item));
}

function getActiveWorkflow() {
  const workflows = state.bootstrap?.workflows || [];
  return (
    workflows.find((item) => item.id === state.chat.activeWorkflowId) ?? workflows[0] ?? null
  );
}

function renderLoading(message) {
  app.innerHTML = `
    <div class="state-screen">
      <div class="state-card">
        <div class="section-kicker">Immigo AI</div>
        <h1>Подготавливаем рабочее пространство</h1>
        <p>${message}</p>
      </div>
    </div>
  `;
}

function renderError(message) {
  app.innerHTML = `
    <div class="state-screen">
      <div class="state-card">
        <div class="section-kicker">Ошибка</div>
        <h1>Не получилось запустить интерфейс</h1>
        <p>${escapeHtml(message)}</p>
        <button class="primary-button" type="button" data-route="/">
          Вернуться к preview
          ${icon("arrow")}
        </button>
      </div>
    </div>
  `;
}

function routeTitle(route) {
  switch (route) {
    case "app":
      return "Immigo AI · App";
    case "login":
      return "Immigo AI · Login";
    default:
      return "Immigo AI · Preview";
  }
}

function getRouteFromLocation() {
  return normalizePath(window.location.pathname).replace(/^\/+/, "") || "preview";
}

function normalizePath(path) {
  const normalized = String(path || "/").trim();
  if (!normalized || normalized === "preview" || normalized === "/") {
    return "/";
  }

  if (normalized.startsWith("/")) {
    return normalized;
  }

  return `/${normalized}`;
}

function buildAuthPayload() {
  const email = state.auth.form.email.trim();
  const displayName = state.auth.form.displayName.trim() || deriveDisplayNameFromEmail(email);
  const base = {
    email,
    displayName,
  };

  if (state.auth.provider === "local") {
    return {
      ...base,
      password: state.auth.form.password,
    };
  }

  return {
    ...base,
    providerUserId: `${state.auth.provider}:${email.toLowerCase()}`,
    idToken: `${state.auth.provider}.token.${email.toLowerCase()}`,
  };
}

function deriveDisplayNameFromEmail(email) {
  if (!email) {
    return "";
  }

  const [name] = email.split("@");
  return name
    .split(/[._-]+/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function authActionLabel(provider, mode) {
  if (provider === "local") {
    return mode === "register" ? "Создать аккаунт" : "Войти";
  }

  if (provider === "google") {
    return "Продолжить с Google";
  }

  if (provider === "facebook") {
    return "Продолжить с Facebook";
  }

  return "Продолжить";
}

function formatDateLabel(value) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(parseDate(value));
}

function formatDaysLeft(daysLeft) {
  if (daysLeft < 0) {
    return `истек ${Math.abs(daysLeft)} дн. назад`;
  }

  if (daysLeft === 0) {
    return "сегодня";
  }

  return `${daysLeft} дн.`;
}

function daysBetween(start, end) {
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  return Math.round((end.getTime() - start.getTime()) / millisecondsPerDay);
}

function todayDate() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function parseDate(value) {
  const [year, month, day] = String(value).split("-").map(Number);
  return new Date(year, month - 1, day);
}

function timeLabel() {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
}

function icon(name) {
  switch (name) {
    case "brain":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 8.5C7 6.1 8.9 4 11.4 4c1.3 0 2.5.5 3.4 1.5.7-.3 1.4-.5 2.2-.5 2.2 0 4 1.8 4 4 0 1-.4 1.9-1 2.6.7.7 1 1.6 1 2.5 0 2.2-1.8 4-4 4-.7 0-1.3-.2-1.9-.5-.7 1.2-2 2-3.5 2-1.7 0-3.1-1-3.8-2.4-.4.1-.8.1-1.2.1-2.2 0-4-1.8-4-4 0-1.4.7-2.7 1.8-3.4C6.9 9.7 7 9.1 7 8.5Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M9 8.5c.8.2 1.5.7 2 1.4m0 0c.8 1 1.5 2 2.8 2.4m-2.8-2.4c-.2-1-.1-2 .4-2.9m2.4 5.3c1.3.4 2.4 1.4 2.8 2.7m-5.2-8.9c1 .2 2 .7 2.7 1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          <circle cx="9" cy="8.5" r="1" fill="currentColor"/>
          <circle cx="15.4" cy="9.1" r="1" fill="currentColor"/>
          <circle cx="12.4" cy="13.2" r="1" fill="currentColor"/>
        </svg>
      `;
    case "book":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 5.5h8.5a3 3 0 0 1 3 3V19H8a3 3 0 0 0-3 3V5.5Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          <path d="M13.5 5.5H19V19a3 3 0 0 0-3-3h-2.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          <path d="M8.5 9h4M8.5 12h4M8.5 15h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    case "card":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="4" y="6" width="16" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>
          <path d="M4 10h16" fill="none" stroke="currentColor" stroke-width="1.5"/>
          <path d="M7 14h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    case "link":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9.5 14.5 14.5 9.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          <path d="M7.2 7.2a4 4 0 0 1 5.7 0l1.4 1.4a4 4 0 0 1 0 5.7l-1 1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          <path d="M16.8 16.8a4 4 0 0 1-5.7 0l-1.4-1.4a4 4 0 0 1 0-5.7l1-1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    case "calendar":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="4" y="5" width="16" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>
          <path d="M4 9h16" fill="none" stroke="currentColor" stroke-width="1.5"/>
          <path d="M8 3.8v3.2M16 3.8v3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    case "send":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m4 12 16-8-5.3 16-3.2-6.2L4 12Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          <path d="M11.5 13.8 20 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    case "login":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 7 15 12l-5 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M15 12H4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          <path d="M20 5v14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    case "logout":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 17H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          <path d="M14 8l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M18 12H10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    case "arrow":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12h13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          <path d="m13 6 6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      `;
    case "shield":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3 19 6v5c0 4.5-3 7.7-7 10-4-2.3-7-5.5-7-10V6l7-3Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          <path d="M9.5 11.5 11.5 13.5 15 9.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      `;
    case "document":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 3.5h7.5L19 8v12.5H7A3.5 3.5 0 0 1 3.5 17V7A3.5 3.5 0 0 1 7 3.5Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          <path d="M14.5 3.5V8H19" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          <path d="M8.5 11h7M8.5 14h5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      `;
    default:
      return "";
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
