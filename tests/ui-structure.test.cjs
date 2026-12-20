const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const appHtml = fs.readFileSync(path.join(root, "app.html"), "utf8");
const landingHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
const controller = fs.readFileSync(path.join(root, "assets", "reportforge.js"), "utf8");

test("every literal controller element reference exists in the app page", () => {
  const ids = new Set(Array.from(appHtml.matchAll(/\bid=["']([^"']+)["']/g), match => match[1]));
  const references = Array.from(controller.matchAll(/byId\(["']([^"']+)["']\)/g), match => match[1]);
  const missing = references.filter(id => !ids.has(id));
  assert.deepEqual(missing, []);
});

test("dynamic report editor fields are present", () => {
  const ids = new Set(Array.from(appHtml.matchAll(/\bid=["']([^"']+)["']/g), match => match[1]));
  for (const field of ["title", "client", "brand", "period", "preparedBy", "summary", "recommendations"]) {
    assert.ok(ids.has("field-" + field), "Missing editor field: " + field);
  }
});

test("app uses the local controller and has no external JavaScript dependency", () => {
  assert.match(appHtml, /src=["']assets\/reportforge\.js["']/);
  const scripts = Array.from(appHtml.matchAll(/<script\b[^>]*src=["']([^"']+)["'][^>]*>/gi), match => match[1]);
  assert.deepEqual(scripts, ["assets/reportforge.js"]);
});

test("landing navigation targets existing sections", () => {
  const ids = new Set(Array.from(landingHtml.matchAll(/\bid=["']([^"']+)["']/g), match => match[1]));
  for (const id of ["features", "templates", "integrations", "pricing", "faq", "download"]) {
    assert.ok(ids.has(id), "Missing landing section: " + id);
  }
});

test("landing page links to the working report editor", () => {
  assert.match(landingHtml, /href=["']app\.html["']/);
});

test("print stylesheet and responsive breakpoints are included", () => {
  assert.match(appHtml, /@media print/);
  assert.match(appHtml, /@media\(max-width:720px\)/);
});

test("product limitations are visible in app and landing copy", () => {
  assert.match(appHtml, /Direct analytics APIs, scheduled delivery, and external email integrations are not connected yet/);
  assert.match(landingHtml, /Direct connections to third-party platforms have not been implemented/);
  assert.match(landingHtml, /No paid plans are being offered/);
});


test("workspace administration controls and account password form are present", () => {
  const ids = new Set(Array.from(appHtml.matchAll(/\bid=["']([^"']+)["']/g), match => match[1]));
  for (const id of [
    "change-password-open", "password-form", "password-current", "password-new",
    "password-confirm", "client-notes", "client-cancel-edit", "team-form",
    "workspace-switcher", "audit-panel", "publish-report"
  ]) {
    assert.ok(ids.has(id), "Missing workspace control: " + id);
  }
});

test("backend routes cover core workspace administration", () => {
  const server = fs.readFileSync(path.join(root, "server.py"), "utf8");
  for (const route of [
    '/api/auth/password', '/api/clients/<client_id>', '/api/workspaces/activate',
    '/api/workspace/members', '/api/audit', '/api/backup', '/api/backup/restore'
  ]) {
    assert.ok(server.includes(route), "Missing backend route: " + route);
  }
});
