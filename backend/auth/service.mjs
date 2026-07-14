import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

export function createAuthService(seedPath) {
  const seed = readJson(seedPath);
  const users = [];
  const sessions = new Map();
  const providerMap = normalizeProviders(seed.providers || {});
  const sessionTtlMs = Number(seed.sessionTtlDays || 14) * 24 * 60 * 60 * 1000;

  function getProviders() {
    return Object.entries(providerMap).map(([id, provider]) => ({
      id,
      ...provider,
    }));
  }

  function getCurrentUser(req) {
    const session = resolveSession(req);
    if (!session) {
      return null;
    }

    return {
      user: publicUser(session.user),
      session: publicSession(session.session),
    };
  }

  function register(payload) {
    const email = normalizeEmail(payload?.email);
    const password = String(payload?.password || "");
    const displayName = normalizeDisplayName(payload?.displayName) || fallbackDisplayName(email);

    if (!providerMap.local.enabled) {
      return errorResponse(503, "local_auth_disabled", "Email/password login is disabled.");
    }

    if (!email) {
      return errorResponse(400, "email_required", "Email is required.");
    }

    if (!password) {
      return errorResponse(400, "password_required", "Password is required.");
    }

    if (findUserByEmail(email)) {
      return errorResponse(409, "user_exists", "An account with this email already exists.");
    }

    const user = createUser({
      email,
      displayName,
      role: "user",
      authProviders: ["local"],
      password,
    });

    const session = createSession(user.id, "local");
    return authResponse(201, user, session, "local");
  }

  function login(payload) {
    const email = normalizeEmail(payload?.email);
    const password = String(payload?.password || "");

    if (!providerMap.local.enabled) {
      return errorResponse(503, "local_auth_disabled", "Email/password login is disabled.");
    }

    if (!email || !password) {
      return errorResponse(400, "invalid_credentials", "Email and password are required.");
    }

    const user = findUserByEmail(email);
    if (!user || !user.passwordHash) {
      return errorResponse(401, "invalid_credentials", "Invalid email or password.");
    }

    if (!verifyPassword(password, user.passwordHash, user.passwordSalt)) {
      return errorResponse(401, "invalid_credentials", "Invalid email or password.");
    }

    user.lastLoginAt = isoNow();
    const session = createSession(user.id, "local");
    return authResponse(200, user, session, "local");
  }

  function oauth(providerId, payload) {
    const provider = providerMap[providerId];

    if (!provider) {
      return errorResponse(404, "provider_not_found", `Unknown auth provider: ${providerId}.`);
    }

    if (!provider.enabled) {
      return errorResponse(
        501,
        "provider_planned",
        `${provider.label} login is planned but not enabled yet.`
      );
    }

    const email = normalizeEmail(payload?.email);
    const displayName = normalizeDisplayName(payload?.displayName) || fallbackDisplayName(email);
    const providerUserId =
      normalizeId(payload?.providerUserId) ||
      normalizeId(payload?.idToken) ||
      normalizeId(`${providerId}:${email || randomUUID()}`);

    if (!email) {
      return errorResponse(400, "email_required", "Email is required for OAuth exchange.");
    }

    if (!displayName) {
      return errorResponse(400, "display_name_required", "Display name is required.");
    }

    let user = findUserByProvider(providerId, providerUserId) || findUserByEmail(email);

    if (!user) {
      user = createUser({
        email,
        displayName,
        role: "user",
        authProviders: [providerId],
        providerLink: {
          providerId,
          providerUserId,
          email,
        },
      });
    } else {
      linkProvider(user, providerId, providerUserId, email);
      user.lastLoginAt = isoNow();
      if (!user.displayName) {
        user.displayName = displayName;
      }
    }

    const session = createSession(user.id, providerId);
    return authResponse(200, user, session, providerId, {
      oauthMode: provider.mode,
    });
  }

  function refresh(req) {
    const sessionContext = resolveSession(req);
    if (!sessionContext) {
      return errorResponse(401, "session_missing", "No active session found.");
    }

    sessions.delete(sessionContext.session.id);
    const session = createSession(sessionContext.user.id, sessionContext.session.provider);
    sessionContext.user.lastLoginAt = isoNow();
    return authResponse(200, sessionContext.user, session, sessionContext.session.provider);
  }

  function logout(req) {
    const sessionContext = resolveSession(req);
    if (sessionContext) {
      sessions.delete(sessionContext.session.id);
    }

    return {
      statusCode: 200,
      body: {
        status: "ok",
        message: "Logged out.",
      },
      headers: {
        "Set-Cookie": buildClearedCookie(),
      },
    };
  }

  function authResponse(statusCode, user, session, providerId, extraBody = {}) {
    return {
      statusCode,
      body: {
        status: "ok",
        authProvider: providerId,
        user: publicUser(user),
        session: publicSession(session),
        ...extraBody,
      },
      headers: {
        "Set-Cookie": buildSessionCookie(session),
      },
    };
  }

  function createUser(input) {
    const passwordRecord = input.password ? createPasswordRecord(input.password) : null;
    const user = {
      id: randomUUID(),
      email: input.email,
      displayName: input.displayName || "",
      role: input.role || "user",
      authProviders: Array.from(new Set(input.authProviders || [])),
      providerAccounts: {},
      createdAt: isoNow(),
      lastLoginAt: isoNow(),
      passwordHash: passwordRecord?.hash ?? null,
      passwordSalt: passwordRecord?.salt ?? null,
    };

    if (input.providerLink) {
      user.providerAccounts[input.providerLink.providerId] = {
        providerUserId: input.providerLink.providerUserId,
        email: input.providerLink.email,
        linkedAt: isoNow(),
      };
    }

    users.push(user);
    return user;
  }

  function linkProvider(user, providerId, providerUserId, email) {
    user.authProviders = Array.from(new Set([...user.authProviders, providerId]));
    user.providerAccounts[providerId] = {
      providerUserId,
      email,
      linkedAt: isoNow(),
    };
  }

  function createSession(userId, provider = "local") {
    const now = Date.now();
    const session = {
      id: randomUUID(),
      userId,
      provider,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + sessionTtlMs).toISOString(),
    };

    sessions.set(session.id, session);
    return session;
  }

  function resolveSession(req) {
    const cookies = parseCookies(req?.headers?.cookie || "");
    const sessionId = cookies.immigo_session;
    if (!sessionId) {
      return null;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      return null;
    }

    if (new Date(session.expiresAt).getTime() <= Date.now()) {
      sessions.delete(sessionId);
      return null;
    }

    const user = users.find((item) => item.id === session.userId);
    if (!user) {
      sessions.delete(sessionId);
      return null;
    }

    return { session, user };
  }

  function findUserByEmail(email) {
    return users.find((user) => user.email === email) || null;
  }

  function findUserByProvider(providerId, providerUserId) {
    return (
      users.find(
        (user) => user.providerAccounts?.[providerId]?.providerUserId === providerUserId
      ) || null
    );
  }

  function publicUser(user) {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      authProviders: user.authProviders,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
    };
  }

  function publicSession(session) {
    return {
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      provider: session.provider,
    };
  }

  function buildSessionCookie(session) {
    return `immigo_session=${session.id}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(
      sessionTtlMs / 1000
    )}`;
  }

  function buildClearedCookie() {
    return "immigo_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0";
  }

  return {
    getProviders,
    getCurrentUser,
    register,
    login,
    oauth,
    refresh,
    logout,
  };
}

function createPasswordRecord(password, salt = randomBytes(16).toString("hex")) {
  const hash = scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, passwordHash, passwordSalt) {
  const nextHash = scryptSync(password, passwordSalt, 64);
  const savedHash = Buffer.from(passwordHash, "hex");
  return savedHash.length === nextHash.length && timingSafeEqual(savedHash, nextHash);
}

function parseCookies(header) {
  return header.split(";").reduce((cookies, part) => {
    const [rawName, ...rawValueParts] = part.trim().split("=");
    if (!rawName) {
      return cookies;
    }

    cookies[rawName] = decodeURIComponent(rawValueParts.join("=") || "");
    return cookies;
  }, {});
}

function normalizeProviders(providers) {
  return Object.fromEntries(
    Object.entries(providers).map(([id, provider]) => [
      id,
      {
        id,
        label: provider.label || id,
        description: provider.description || "",
        enabled: Boolean(provider.enabled),
        status: provider.status || "ready",
        recommended: Boolean(provider.recommended),
        modes: Array.isArray(provider.modes) ? provider.modes : [],
        mode: provider.mode || (provider.enabled ? "ready" : "planned"),
      },
    ])
  );
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeDisplayName(value) {
  return String(value || "").trim();
}

function normalizeId(value) {
  return String(value || "").trim();
}

function fallbackDisplayName(email) {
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

function isoNow() {
  return new Date().toISOString();
}

function errorResponse(statusCode, error, message) {
  return {
    statusCode,
    body: {
      status: "error",
      error,
      message,
    },
  };
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}
