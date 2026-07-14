import http from "node:http";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createAuthService } from "./auth/service.mjs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const projectRoot = join(__dirname, "..");
const frontendRoot = join(projectRoot, "frontend");
const dataRoot = join(projectRoot, "backend", "data");
const apiRoot = join(projectRoot, "api");
const knowledgeBaseRoot = join(projectRoot, "knowledge-base", "poland");
const authSeedPath = join(dataRoot, "auth.seed.json");

const bootstrap = readJson(join(dataRoot, "bootstrap.json"));
const authService = createAuthService(authSeedPath);
const polandRules = readJson(join(knowledgeBaseRoot, "rules.json"));
const polandProcedures = readJson(join(knowledgeBaseRoot, "procedures.json"));
const polandSources = readJson(join(knowledgeBaseRoot, "sources.json"));
const openApiDocument = readJson(join(apiRoot, "openapi.json"));

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "127.0.0.1";

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, {
      status: "ok",
      service: "immigo-ai-backend",
      environment: "local-mvp",
    });
  }

  if (req.method === "GET" && pathname === "/api/bootstrap") {
    return sendJson(res, bootstrap);
  }

  if (req.method === "GET" && pathname === "/api/auth/providers") {
    return sendJson(res, {
      status: "ok",
      providers: authService.getProviders(),
    });
  }

  if (req.method === "GET" && pathname === "/api/auth/me") {
    const currentUser = authService.getCurrentUser(req);

    if (!currentUser) {
      return sendJson(
        res,
        {
          status: "anonymous",
          user: null,
        },
        401
      );
    }

    return sendJson(res, {
      status: "ok",
      ...currentUser,
    });
  }

  if (req.method === "POST" && pathname === "/api/auth/register") {
    return handleJsonRoute(req, res, (payload) => authService.register(payload));
  }

  if (req.method === "POST" && pathname === "/api/auth/login") {
    return handleJsonRoute(req, res, (payload) => authService.login(payload));
  }

  if (req.method === "POST" && pathname.startsWith("/api/auth/oauth/")) {
    const provider = pathname.replace("/api/auth/oauth/", "");
    return handleJsonRoute(req, res, (payload) => authService.oauth(provider, payload));
  }

  if (req.method === "POST" && pathname === "/api/auth/refresh") {
    return sendResult(res, authService.refresh(req));
  }

  if (req.method === "POST" && pathname === "/api/auth/logout") {
    return sendResult(res, authService.logout(req));
  }

  if (req.method === "GET" && pathname === "/api/workflows") {
    return sendJson(res, { workflows: bootstrap.workflows });
  }

  if (req.method === "GET" && pathname.startsWith("/api/workflows/")) {
    const workflowId = pathname.replace("/api/workflows/", "");
    const workflow = bootstrap.workflows.find((item) => item.id === workflowId);

    if (!workflow) {
      return sendJson(
        res,
        {
          error: "workflow_not_found",
          message: `Workflow ${workflowId} not found.`,
        },
        404
      );
    }

    return sendJson(res, workflow);
  }

  if (req.method === "GET" && pathname === "/api/knowledge/poland") {
    return sendJson(res, {
      country: "Польша",
      rules: polandRules,
      procedures: polandProcedures,
      sources: polandSources,
    });
  }

  if (req.method === "GET" && pathname === "/api/openapi.json") {
    return sendJson(res, openApiDocument);
  }

  if (req.method === "POST" && pathname === "/api/analyze/document") {
    return readRequestBody(req)
      .then((body) => parseJsonBody(body))
      .then((payload) => {
        const workflow = bootstrap.workflows.find(
          (item) => item.id === payload.workflowId
        );

        return sendJson(res, {
          task: "ocr",
          status: "ok",
          workflowId: payload.workflowId ?? null,
          confidence: workflow?.extraction.confidence ?? 0.9,
          document: workflow
            ? {
                title: workflow.title,
                fields: workflow.documentFields,
              }
            : null,
        });
      })
      .catch((error) =>
        sendJson(
          res,
          {
            error: "bad_request",
            message: error instanceof Error ? error.message : "Invalid JSON body.",
          },
          400
        )
      );
  }

  if (req.method === "GET" && pathname === "/") {
    return sendFile(res, join(frontendRoot, "index.html"));
  }

  if (req.method === "GET" && pathname.startsWith("/src/")) {
    return sendStaticAsset(res, join(frontendRoot, pathname));
  }

  if (req.method === "GET" && !pathname.startsWith("/api/")) {
    return sendFile(res, join(frontendRoot, "index.html"));
  }

  return sendJson(
    res,
    {
      error: "not_found",
      message: `Route ${pathname} is not available.`,
    },
    404
  );
});

server.listen(port, host, () => {
  console.log(`Immigo AI backend running at http://${host}:${port}`);
});

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function sendJson(res, payload, statusCode = 200, headers = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(payload, null, 2));
}

function sendResult(res, result) {
  return sendJson(res, result.body, result.statusCode || 200, result.headers || {});
}

function handleJsonRoute(req, res, handler) {
  return readRequestBody(req)
    .then((body) => parseJsonBody(body))
    .then((payload) => handler(payload))
    .then((result) => sendResult(res, result))
    .catch((error) =>
      sendJson(
        res,
        {
          error: "bad_request",
          message: error instanceof Error ? error.message : "Invalid JSON body.",
        },
        400
      )
    );
}

function sendFile(res, filePath) {
  const content = readFileSync(filePath);
  res.writeHead(200, {
    "Content-Type": getContentType(filePath),
    "Cache-Control": "no-store",
  });
  res.end(content);
}

function sendStaticAsset(res, filePath) {
  const cleanPath = normalize(filePath);
  if (!cleanPath.startsWith(normalize(frontendRoot))) {
    return sendJson(
      res,
      { error: "forbidden", message: "Asset path is outside the frontend root." },
      403
    );
  }

  return sendFile(res, cleanPath);
}

function getContentType(filePath) {
  switch (extname(filePath)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body is too large."));
        req.destroy();
      }
    });

    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function parseJsonBody(body) {
  if (!body) {
    return {};
  }

  return JSON.parse(body);
}
