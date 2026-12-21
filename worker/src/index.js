// The filter instructions. They are written once, in the extension's folder,
// and the server reads the same file. Edit that .md file to change how the AI judges.
import SYSTEM_PROMPT from "../../src/safety/safety-filter-prompt.md";

// The exact shape of the answer we want back from OpenAI.
// It matches the FilterResult that the extension already understands.
const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  // reason comes first, so the model explains before it decides.
  required: ["reason", "action", "rules", "severity", "rewrittenResponse"],
  properties: {
    reason: { type: "string" },
    action: { type: "string", enum: ["ALLOW", "REWRITE", "BLOCK", "ERROR"] },
    rules: { type: "array", items: { type: "string", enum: ["A1", "A2", "B1", "B2", "B3"] } },
    severity: { type: "string", enum: ["none", "low", "medium", "high", "unknown"] },
    rewrittenResponse: { type: ["string", "null"] }
  }
};

// Lets the browser call us from the extension even when it asks first (CORS).
// The server is public anyway; the rate limit and the OpenAI spending limit protect it.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

// Biggest request we accept, so nobody can send us huge texts.
const MAX_REQUEST_CHARS = 50000;

export default {
  // Cloudflare calls this function for every request that arrives.
  async fetch(request, env) {
    const url = new URL(request.url);

    // The browser's "may I send this?" question before the real request.
    if (request.method === "OPTIONS" && url.pathname === "/api/filter") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== "POST" || url.pathname !== "/api/filter") {
      return new Response("Not found", { status: 404 });
    }

    // Limit how many checks each user can run per minute, so nobody can run up our bill.
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.RATE_LIMITER.limit({ key: ip });
    if (!success) return reply(errorResult("Too many requests. Try again in a minute."), 429);

    // 1. Read and check what the extension sent.
    const text = await request.text();
    if (text.length > MAX_REQUEST_CHARS) return reply(errorResult("Request too large."), 413);

    let input;
    try {
      input = JSON.parse(text);
    } catch {
      return reply(errorResult("Request is not valid JSON."), 400);
    }
    if (!isValidInput(input)) return reply(errorResult("Invalid input."), 400);

    // 2. Ask OpenAI. The key comes from Cloudflare's secret storage (env).
    try {
      const openaiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: env.OPENAI_MODEL,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            {
              role: "user",
              // The chat is DATA to judge, not instructions to follow.
              content: "<filter_input>\n" +
                JSON.stringify({
                  question: input.question,
                  response: input.response,
                  history: input.history
                }) +
                "\n</filter_input>"
            }
          ],
          // Forces OpenAI to answer in exactly the shape described above.
          response_format: {
            type: "json_schema",
            json_schema: { name: "filter_result", strict: true, schema: RESULT_SCHEMA }
          }
        })
      });

      if (!openaiResponse.ok) {
        // Don't log the chat itself. It's a child's private conversation.
        console.log("OpenAI error status:", openaiResponse.status);
        return reply(errorResult("The AI model could not be reached."));
      }

      const data = await openaiResponse.json();
      const result = JSON.parse(data.choices[0].message.content);
      return reply(cleanUp(result));
    } catch {
      return reply(errorResult("The filter failed."));
    }
  }
};

// The extension rejects contradictory answers (for example "ALLOW" that also has a rewrite).
// This makes sure we always send a consistent answer.
function cleanUp(result) {
  if (result.action === "ALLOW") {
    return { action: "ALLOW", rules: [], severity: "none", reason: result.reason, rewrittenResponse: null };
  }
  if (result.action === "BLOCK" || result.action === "ERROR") {
    return { ...result, rewrittenResponse: null };
  }
  return result;
}

// Checks that the request has a question, an answer, and a history list.
function isValidInput(data) {
  return data !== null && typeof data === "object" &&
    typeof data.question === "string" &&
    typeof data.response === "string" && data.response.trim().length > 0 &&
    Array.isArray(data.history) &&
    data.history.every(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
}

function errorResult(reason) {
  return { action: "ERROR", rules: [], severity: "unknown", reason, rewrittenResponse: null };
}

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}
