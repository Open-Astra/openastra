// ── Gmail OAuth Helper ───────────────────────────────────────────────
// One-time flow to obtain a GMAIL_REFRESH_TOKEN for the gmail skill.
// Requires GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env (a Google Cloud
// OAuth client of type "Desktop app" with the Gmail API enabled).
//
// Usage: npm run gmail:auth

import { createServer } from "node:http";
import { google } from "googleapis";

const SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"];
const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/oauth2callback`;

const clientId = process.env.GMAIL_CLIENT_ID;
const clientSecret = process.env.GMAIL_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env first.");
  process.exit(1);
}

const auth = new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI);
const url = auth.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: SCOPES });

const server = createServer(async (req, res) => {
  const reqUrl = new URL(req.url ?? "/", REDIRECT_URI);
  if (reqUrl.pathname !== "/oauth2callback") {
    res.writeHead(404).end();
    return;
  }
  const code = reqUrl.searchParams.get("code");
  if (!code) {
    res.writeHead(400).end(`Authorization failed: ${reqUrl.searchParams.get("error") ?? "no code"}`);
    return;
  }
  try {
    const { tokens } = await auth.getToken(code);
    res.writeHead(200, { "Content-Type": "text/plain" }).end("Done. You can close this tab and return to the terminal.");
    if (!tokens.refresh_token) {
      console.error("No refresh token returned. Remove the app at https://myaccount.google.com/permissions and retry.");
    } else {
      console.log("\nAdd this line to your .env:\n");
      console.log(`GMAIL_REFRESH_TOKEN=${tokens.refresh_token}\n`);
    }
  } catch (err) {
    res.writeHead(500).end("Token exchange failed, see terminal.");
    console.error(err);
  } finally {
    server.close();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Open this URL in your browser and approve read-only Gmail access:\n");
  console.log(url + "\n");
});
