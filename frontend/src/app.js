const state = {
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
  bootstrap: null,
  workflowId: null,
  loading: true,
  error: null,
};

const app = document.getElementById("app");

app.addEventListener("click", (event) => {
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
  if (!workflowButton || !state.bootstrap) {
    return;
  }

  state.workflowId = workflowButton.dataset.workflowId;
  render();
});

app.addEventListener("input", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) {
    return;
  }

  const formField = input.name;
  if (!formField || !input.closest("[data-auth-form]")) {
    return;
  }

  state.auth.form[formField] = input.value;
});

app.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.matches("[data-auth-form]")) {
    return;
  }

  event.preventDefault();
  void handleAuthSubmit();
});

init();

async function init() {
  renderLoading();

  try {
    state.auth.providers = await loadAuthProviders();
    const currentAuth = await loadCurrentUser();
    state.auth.user = currentAuth?.user ?? null;
    state.auth.loading = false;

    if (state.auth.user) {
      const bootstrap = await loadBootstrap();
      state.bootstrap = bootstrap;
      state.workflowId = bootstrap.workflows?.[0]?.id ?? null;
      state.loading = false;
    } else {
      state.loading = false;
    }

    render();
  } catch (error) {
    state.auth.loading = false;
    state.loading = false;
    state.error =
      error instanceof Error
        ? error.message
        : "Не удалось загрузить данные MVP.";
    render();
  }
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

async function loadBootstrap() {
  return requestJson("/api/bootstrap");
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
    state.bootstrap = await loadBootstrap();
    state.workflowId = state.bootstrap.workflows?.[0]?.id ?? null;
    state.loading = false;
    render();
  } catch (error) {
    state.auth.error =
      error instanceof Error
        ? error.message
        : "Не удалось выполнить вход.";
    render();
  }
}

async function handleLogout() {
  try {
    await requestJson("/api/auth/logout", {
      method: "POST",
    });
  } catch (_error) {
    // Logout should still reset local state even if the request fails.
  }

  state.auth.user = null;
  state.bootstrap = null;
  state.workflowId = null;
  state.loading = false;
  state.auth.error = null;
  state.auth.form.password = "";
  render();
}

function buildAuthPayload() {
  const email = state.auth.form.email.trim();
  const displayName =
    state.auth.form.displayName.trim() || deriveDisplayNameFromEmail(email);
  const basePayload = {
    email,
    displayName,
  };

  if (state.auth.provider === "local") {
    return {
      ...basePayload,
      password: state.auth.form.password,
    };
  }

  return {
    ...basePayload,
    providerUserId: `${state.auth.provider}:${email.toLowerCase()}`,
    idToken: `${state.auth.provider}.token.${email.toLowerCase()}`,
  };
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
    renderError(state.error ?? "Неизвестная ошибка.");
    return;
  }

  if (state.auth.loading || state.loading) {
    renderLoading();
    return;
  }

  if (!state.auth.user) {
    renderAuthScreen();
    return;
  }

  if (!state.bootstrap) {
    renderLoading();
    return;
  }

  const { appContext, workflows } = state.bootstrap;
  const workflow = getSelectedWorkflow(workflows);
  const today = todayDate();
  const expiryDate = parseDate(workflow.expiration.expiryDate);
  const daysLeft = daysBetween(today, expiryDate);
  const reminders = buildReminderRows(workflow, today);
  const nextReminder = reminders.find((item) => item.delta >= 0) ?? reminders[0];

  app.innerHTML = `
    <div class="app-shell">
      <header class="app-header">
        <div class="brand-block">
          <div class="brand-row">
            <span class="brand-name">${appContext.productName}</span>
            <span class="brand-badge">MVP</span>
          </div>
          <p class="brand-subtitle">
            ${appContext.country} · ${appContext.province} · версия правил ${appContext.lawVersion}
          </p>
        </div>
        <div class="header-meta">
          <span class="meta-pill">JSON-first</span>
          <span class="meta-pill">OCR</span>
          <span class="meta-pill">Reminders</span>
          <span class="meta-pill">Roadmap</span>
          <span class="meta-pill">${state.auth.user.displayName}</span>
          <button class="meta-pill meta-button" type="button" data-auth-logout>
            Выйти
          </button>
        </div>
      </header>

      <div class="workspace">
        <aside class="side-rail">
          <section class="rail-panel">
            <p class="section-kicker">Текущий сценарий</p>
            <h1 class="rail-title">${workflow.title}</h1>
            <p class="rail-subtitle">${workflow.subtitle}</p>

            <div class="status-stack">
              <span class="status-chip ${toneClass(workflow.riskTone)}">${workflow.statusLabel}</span>
              <span class="status-chip neutral">Осталось ${formatDaysLeft(daysLeft)}</span>
              <span class="status-chip neutral">Следующее напоминание: ${formatReminderBadge(nextReminder)}</span>
            </div>

            <p class="rail-next">
              <strong>Следующий шаг:</strong> ${workflow.nextAction}
            </p>
          </section>

          <section class="rail-panel">
            <p class="section-kicker">Сценарии</p>
            <div class="workflow-list">
              ${workflows
                .map(
                  (item) => `
                    <button
                      class="workflow-button ${item.id === workflow.id ? "active" : ""}"
                      data-workflow-id="${item.id}"
                      type="button"
                    >
                      <span class="workflow-button-title">${item.title}</span>
                      <span class="workflow-button-subtitle">${item.subtitle}</span>
                    </button>
                  `
                )
                .join("")}
            </div>
          </section>
        </aside>

        <main class="main-stack">
          <section class="panel">
            <div class="panel-head">
              <div>
                <p class="section-kicker">Контекст</p>
                <h2 class="panel-title">Рабочий пакет по ${appContext.country}</h2>
              </div>
              <div class="panel-actions">
                <span class="status-chip ${toneClass(workflow.riskTone)}">Risk ${workflow.expiration.riskLevel}</span>
                <span class="status-chip neutral">Confidence ${(workflow.extraction.confidence * 100).toFixed(0)}%</span>
              </div>
            </div>

            <div class="metrics-grid">
              <div class="metric">
                <span class="metric-label">Дней до окончания</span>
                <strong class="metric-value ${daysLeft <= 30 ? "danger" : daysLeft <= 90 ? "warning" : ""}">
                  ${formatDaysLeft(daysLeft)}
                </strong>
              </div>
              <div class="metric">
                <span class="metric-label">Дата окончания</span>
                <strong class="metric-value">${formatDate(expiryDate)}</strong>
              </div>
              <div class="metric">
                <span class="metric-label">Перескан</span>
                <strong class="metric-value">${workflow.extraction.needsRescan ? "Нужен" : "Не нужен"}</strong>
              </div>
              <div class="metric">
                <span class="metric-label">Качество OCR</span>
                <strong class="metric-value">${humanizeQuality(workflow.extraction.visibleTextQuality)}</strong>
              </div>
            </div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div>
                <p class="section-kicker">OCR</p>
                <h2 class="panel-title">Распознавание документа</h2>
              </div>
              <div class="panel-actions">
                <span class="status-chip neutral">Confidence ${(workflow.extraction.confidence * 100).toFixed(0)}%</span>
                <span class="status-chip ${workflow.extraction.needsRescan ? "danger" : "success"}">
                  ${workflow.extraction.needsRescan ? "Пересканить" : "Годится"}
                </span>
              </div>
            </div>

            <p class="panel-copy">${workflow.extraction.summary}</p>

            <div class="field-grid">
              ${workflow.documentFields
                .map(
                  (field) => `
                    <div class="field-row">
                      <span class="field-label">${field.label}</span>
                      <strong class="field-value">${field.value}</strong>
                    </div>
                  `
                )
                .join("")}
            </div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div>
                <p class="section-kicker">Сроки</p>
                <h2 class="panel-title">Напоминания и таймлайн</h2>
              </div>
              <div class="panel-actions">
                <span class="status-chip neutral">${workflow.expiration.reminderDays.length} уведомлений</span>
              </div>
            </div>

            <div class="timeline-list">
              ${reminders
                .map(
                  (item) => `
                    <div class="timeline-row ${item.state}">
                      <div class="timeline-main">
                        <strong>${item.label}</strong>
                        <span>${item.reason}</span>
                      </div>
                      <div class="timeline-meta">
                        <span>${formatDate(item.date)}</span>
                        <span>${formatRelativeDelta(item.delta)}</span>
                      </div>
                    </div>
                  `
                )
                .join("")}
            </div>

            <div class="note-grid">
              ${workflow.expiration.consequences
                .map(
                  (item) => `
                    <div class="note-item">${item}</div>
                  `
                )
                .join("")}
            </div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div>
                <p class="section-kicker">Зависимости</p>
                <h2 class="panel-title">Что связано с этим документом</h2>
              </div>
            </div>

            <div class="dependency-grid">
              <div>
                <h3 class="subhead">Связанные документы</h3>
                <div class="dependency-list">
                  ${workflow.dependencies
                    .map(
                      (item) => `
                        <div class="dependency-row">
                          <div class="dependency-title">${item.label}</div>
                          <div class="dependency-effect">${item.effect}</div>
                          <span class="dependency-priority ${item.priority}">${item.priority}</span>
                        </div>
                      `
                    )
                    .join("")}
                </div>
              </div>

              <div class="split-stack">
                <div>
                  <h3 class="subhead">Known facts</h3>
                  <ul class="plain-list">
                    ${workflow.knownFacts.map((item) => `<li>${item}</li>`).join("")}
                  </ul>
                </div>
                <div>
                  <h3 class="subhead">Unknowns</h3>
                  <ul class="plain-list">
                    ${workflow.unknowns.map((item) => `<li>${item}</li>`).join("")}
                  </ul>
                </div>
              </div>
            </div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div>
                <p class="section-kicker">Польша</p>
                <h2 class="panel-title">Пошаговая дорожная карта</h2>
              </div>
            </div>

            <ol class="roadmap-list">
              ${workflow.roadmap
                .map(
                  (step, index) => `
                    <li class="roadmap-row">
                      <div class="roadmap-index">${index + 1}</div>
                      <div class="roadmap-body">
                        <div class="roadmap-title-row">
                          <strong>${step.title}</strong>
                          <span class="status-chip ${toneClass(step.risk)}">${step.risk}</span>
                        </div>
                        <p class="roadmap-copy">${step.why}</p>
                        <div class="roadmap-tags">
                          ${step.docs.map((doc) => `<span class="tag">${doc}</span>`).join("")}
                        </div>
                      </div>
                    </li>
                  `
                )
                .join("")}
            </ol>
          </section>

          <section class="panel">
            <div class="panel-head">
              <div>
                <p class="section-kicker">Источники</p>
                <h2 class="panel-title">Официальные опоры для backend</h2>
              </div>
            </div>

            <div class="source-list">
              ${workflow.officialSources
                .map((item) => {
                  const content = item.url
                    ? `<a href="${item.url}" target="_blank" rel="noreferrer">${item.label}</a>`
                    : `<span>${item.label}</span>`;

                  return `
                    <div class="source-row">
                      ${content}
                      <span class="source-state">${item.url ? "link" : "manual review"}</span>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </section>
        </main>
      </div>
    </div>
  `;
}

function renderAuthScreen() {
  const selectedProvider =
    state.auth.providers.find((item) => item.id === state.auth.provider) ??
    state.auth.providers[0];
  const actionLabel = authActionLabel(state.auth.provider, state.auth.mode);
  const passwordFieldVisible = state.auth.provider === "local";
  const providerNote =
    state.auth.provider === "local"
      ? "Email и пароль подходят для самостоятельного входа."
      : "Для Google и Facebook backend принимает OAuth-профиль и создает или связывает аккаунт.";

  app.innerHTML = `
    <div class="auth-shell">
      <section class="auth-hero">
        <p class="section-kicker">Immigo AI</p>
        <h1 class="auth-title">Новая страна без потерь в сроках</h1>
        <p class="auth-copy">
          Один вход для документов, напоминаний и пошаговых процедур. Сначала авторизация,
          потом OCR, сроки и дорожные карты.
        </p>

        <div class="auth-chips">
          <span class="status-chip success">Email + Google</span>
          <span class="status-chip warning">Facebook planned</span>
          <span class="status-chip neutral">Session 14 days</span>
        </div>

        <div class="auth-highlights">
          <div class="auth-highlight">
            <strong>Document vault</strong>
            <span>Храним документы и зависимости отдельно от промпта.</span>
          </div>
          <div class="auth-highlight">
            <strong>Deadline tracking</strong>
            <span>Напоминания строятся от срока действия документа.</span>
          </div>
          <div class="auth-highlight">
            <strong>Poland roadmap</strong>
            <span>Процедуры идут через отдельную knowledge base.</span>
          </div>
        </div>
      </section>

      <section class="panel auth-panel">
        <div class="panel-head">
          <div>
            <p class="section-kicker">Вход</p>
            <h2 class="panel-title">Аккаунт Immigo AI</h2>
          </div>
          <span class="status-chip neutral">MVP auth</span>
        </div>

        <div class="segmented" role="tablist" aria-label="Auth mode">
          <button
            class="segmented-button ${state.auth.mode === "login" ? "active" : ""}"
            type="button"
            data-auth-mode="login"
          >
            Войти
          </button>
          <button
            class="segmented-button ${state.auth.mode === "register" ? "active" : ""}"
            type="button"
            data-auth-mode="register"
          >
            Регистрация
          </button>
        </div>

        <div class="provider-grid">
          ${state.auth.providers
            .map((provider) => {
              const isActive = provider.id === state.auth.provider;
              const disabled = !provider.enabled;
              return `
                <button
                  type="button"
                  class="provider-card ${isActive ? "active" : ""} ${disabled ? "disabled" : ""}"
                  data-auth-provider="${provider.id}"
                  ${disabled ? "disabled" : ""}
                >
                  <span class="provider-card-label">
                    <strong>${provider.label}</strong>
                    <span>${provider.description}</span>
                  </span>
                  <span class="provider-card-state">${provider.status}</span>
                </button>
              `;
            })
            .join("")}
        </div>

        <form class="auth-form" data-auth-form>
          <label class="auth-field">
            <span class="field-label">Email</span>
            <input
              class="field-input"
              name="email"
              type="email"
              value="${escapeHtml(state.auth.form.email)}"
              autocomplete="email"
              placeholder="name@domain.com"
              required
            />
          </label>

          <label class="auth-field">
            <span class="field-label">Имя профиля</span>
            <input
              class="field-input"
              name="displayName"
              type="text"
              value="${escapeHtml(state.auth.form.displayName)}"
              autocomplete="name"
              placeholder="Как показывать имя"
            />
          </label>

          ${
            passwordFieldVisible
              ? `
            <label class="auth-field">
              <span class="field-label">Пароль</span>
              <input
                class="field-input"
                name="password"
                type="password"
                value="${escapeHtml(state.auth.form.password)}"
                autocomplete="${state.auth.mode === "register" ? "new-password" : "current-password"}"
                placeholder="Минимум 8 символов"
                required
              />
            </label>
          `
              : `
            <div class="auth-note">
              ${providerNote}
            </div>
          `
          }

          <button class="primary-button" type="submit">
            ${actionLabel}
          </button>
        </form>

        ${state.auth.error ? `<div class="auth-error">${escapeHtml(state.auth.error)}</div>` : ""}

        <p class="auth-footer">
          ${selectedProvider?.enabled ? `Выбран провайдер: ${selectedProvider.label}.` : "Выбери доступный провайдер."}
        </p>
      </section>
    </div>
  `;
}

function renderLoading() {
  app.innerHTML = `
    <div class="state-screen">
      <div class="state-panel">
        <p class="section-kicker">Immigo AI</p>
        <h1 class="state-title">Поднимаем рабочий контекст</h1>
        <p class="state-copy">Читаю данные из backend, чтобы собрать экран с OCR, напоминаниями и дорожной картой.</p>
      </div>
    </div>
  `;
}

function authActionLabel(provider, mode) {
  if (provider === "local") {
    return mode === "register" ? "Создать аккаунт" : "Войти";
  }

  if (provider === "facebook") {
    return "Продолжить с Facebook";
  }

  return "Продолжить с Google";
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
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

function renderError(message) {
  app.innerHTML = `
    <div class="state-screen">
      <div class="state-panel">
        <p class="section-kicker">Ошибка запуска</p>
        <h1 class="state-title">Backend недоступен</h1>
        <p class="state-copy">${message}</p>
        <p class="state-copy">Запусти проект командой <strong>npm run dev</strong> и открой <strong>http://localhost:3000</strong>.</p>
      </div>
    </div>
  `;
}

function getSelectedWorkflow(workflows) {
  return workflows.find((item) => item.id === state.workflowId) ?? workflows[0];
}

function todayDate() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function parseDate(value) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function daysBetween(start, end) {
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  return Math.round((end.getTime() - start.getTime()) / millisecondsPerDay);
}

function addDays(date, amount) {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + amount);
  return next;
}

function buildReminderRows(workflow, today) {
  const expiry = parseDate(workflow.expiration.expiryDate);

  return workflow.expiration.reminderDays
    .map((daysBefore) => {
      const date = addDays(expiry, -daysBefore);
      const delta = daysBetween(today, date);
      const state = delta < 0 ? "missed" : delta === 0 ? "today" : delta <= 7 ? "soon" : "planned";

      return {
        label: `${daysBefore} дней до окончания`,
        reason: reminderReason(daysBefore),
        date,
        delta,
        state,
      };
    })
    .sort((left, right) => left.date.getTime() - right.date.getTime());
}

function reminderReason(daysBefore) {
  if (daysBefore >= 60) {
    return "Раннее планирование и проверка зависимостей";
  }

  if (daysBefore >= 30) {
    return "Начать сбор комплекта и сверить источники";
  }

  if (daysBefore >= 7) {
    return "Плотная проверка готовности документов";
  }

  return "Финальное уведомление и быстрое действие";
}

function formatDate(date) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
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

function formatRelativeDelta(delta) {
  if (delta < 0) {
    return `пропущено ${Math.abs(delta)} дн. назад`;
  }

  if (delta === 0) {
    return "сегодня";
  }

  return `через ${delta} дн.`;
}

function formatReminderBadge(item) {
  if (!item) {
    return "нет активного";
  }

  return `${formatDate(item.date)} · ${formatRelativeDelta(item.delta)}`;
}

function toneClass(tone) {
  switch (tone) {
    case "high":
      return "danger";
    case "medium":
      return "warning";
    case "low":
      return "success";
    default:
      return "neutral";
  }
}

function humanizeQuality(value) {
  switch (value) {
    case "good":
      return "Хорошее";
    case "partial":
      return "Частично";
    case "poor":
      return "Плохое";
    default:
      return "Неизвестно";
  }
}
