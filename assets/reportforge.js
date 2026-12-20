(function (root) {
  "use strict";

  const STORAGE_KEY = "reportforge.studio.reports.v1";
  const MAX_REPORTS = 100;
  const MAX_METRICS = 500;
  const MAX_CSV_BYTES = 2 * 1024 * 1024;
  const MAX_BACKUP_BYTES = 5 * 1024 * 1024;

  function makeId() {
    if (root.crypto && typeof root.crypto.randomUUID === "function") return root.crypto.randomUUID();
    return "rf-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char];
    });
  }

  function parseCSV(text) {
    if (typeof text !== "string") throw new TypeError("CSV input must be text.");
    const input = text.replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;

    for (let i = 0; i < input.length; i += 1) {
      const char = input[i];
      if (quoted) {
        if (char === '"') {
          if (input[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            quoted = false;
          }
        } else {
          field += char;
        }
      } else if (char === '"' && field.length === 0) {
        quoted = true;
      } else if (char === ",") {
        row.push(field);
        field = "";
      } else if (char === "\n" || char === "\r") {
        if (char === "\r" && input[i + 1] === "\n") i += 1;
        row.push(field);
        if (row.some(function (cell) { return cell.trim() !== ""; })) rows.push(row);
        row = [];
        field = "";
      } else {
        field += char;
      }
    }

    if (quoted) throw new Error("The CSV contains an unmatched quotation mark.");
    row.push(field);
    if (row.some(function (cell) { return cell.trim() !== ""; })) rows.push(row);
    return rows;
  }

  function parseMetricCSV(text) {
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error("The CSV needs a header row and at least one metric row.");
    const headers = rows[0].map(function (header) { return header.trim().toLowerCase(); });
    const labelIndex = headers.findIndex(function (h) { return h === "metric" || h === "label" || h === "name"; });
    const valueIndex = headers.indexOf("value");
    const changeIndex = headers.indexOf("change");
    const notesIndex = headers.findIndex(function (h) { return h === "notes" || h === "note" || h === "description"; });

    if (labelIndex < 0 || valueIndex < 0) {
      throw new Error('CSV headers must include "metric" (or "label") and "value". Optional columns: change, notes.');
    }
    const metrics = rows.slice(1).map(function (cells) {
      return {
        id: makeId(),
        label: String(cells[labelIndex] || "").trim().slice(0, 100),
        value: String(cells[valueIndex] || "").trim().slice(0, 80),
        change: changeIndex >= 0 ? String(cells[changeIndex] || "").trim().slice(0, 60) : "",
        notes: notesIndex >= 0 ? String(cells[notesIndex] || "").trim().slice(0, 500) : ""
      };
    }).filter(function (metric) { return metric.label || metric.value; });

    if (!metrics.length) throw new Error("No usable metric rows were found.");
    if (metrics.length > MAX_METRICS) throw new Error("A report can contain at most " + MAX_METRICS + " metrics.");
    if (metrics.some(function (metric) { return !metric.label || !metric.value; })) {
      throw new Error("Every imported metric must have both a name and a value.");
    }
    return metrics;
  }

  function normaliseReport(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid report record.");
    const metrics = Array.isArray(input.metrics) ? input.metrics.slice(0, MAX_METRICS) : [];
    return {
      id: typeof input.id === "string" && input.id ? input.id.slice(0, 100) : makeId(),
      clientId: typeof input.clientId === "string" ? input.clientId.slice(0, 100) : "",
      title: String(input.title || "Monthly Performance Report").slice(0, 120),
      client: String(input.client || "").slice(0, 120),
      brand: String(input.brand || "Your Agency").slice(0, 120),
      period: String(input.period || "").slice(0, 80),
      preparedBy: String(input.preparedBy || "").slice(0, 120),
      summary: String(input.summary || "").slice(0, 4000),
      recommendations: String(input.recommendations || "").slice(0, 4000),
      status: input.status === "published" ? "published" : "draft",
      metrics: metrics.map(function (metric) {
        return {
          id: typeof metric.id === "string" && metric.id ? metric.id.slice(0, 100) : makeId(),
          label: String(metric.label || "").slice(0, 100),
          value: String(metric.value == null ? "" : metric.value).slice(0, 80),
          change: String(metric.change || "").slice(0, 60),
          notes: String(metric.notes || "").slice(0, 500)
        };
      }),
      updatedAt: typeof input.updatedAt === "string" ? input.updatedAt : new Date().toISOString()
    };
  }

  function createReport() {
    return normaliseReport({
      id: makeId(),
      title: "Monthly Performance Report",
      client: "",
      clientId: "",
      brand: "Your Agency",
      period: new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" }),
      preparedBy: "",
      summary: "",
      recommendations: "",
      metrics: []
    });
  }

  function parseNumeric(value) {
    const cleaned = String(value == null ? "" : value).replace(/,/g, "").replace(/[^\d.+-]/g, "");
    if (!cleaned || cleaned === "-" || cleaned === "." || cleaned === "+") return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function buildInsight(metrics) {
    const usable = (metrics || []).filter(function (metric) {
      return metric.label && String(metric.change || "").trim() !== "";
    });
    if (!usable.length) return "Add comparison values in the Change column to draft a short performance note. Review the result before sharing it.";
    const positive = [];
    const negative = [];
    const neutral = [];
    usable.forEach(function (metric) {
      const amount = parseNumeric(metric.change);
      if (amount === null) neutral.push(metric.label);
      else if (amount > 0) positive.push(metric.label);
      else if (amount < 0) negative.push(metric.label);
      else neutral.push(metric.label);
    });
    const parts = [];
    if (positive.length) parts.push("Positive movement was entered for " + positive.slice(0, 4).join(", ") + (positive.length > 4 ? " and " + (positive.length - 4) + " more metric(s)" : "") + ".");
    if (negative.length) parts.push("Declines were entered for " + negative.slice(0, 4).join(", ") + (negative.length > 4 ? " and " + (negative.length - 4) + " more metric(s)" : "") + ".");
    if (neutral.length) parts.push("No numeric direction was inferred for " + neutral.slice(0, 4).join(", ") + (neutral.length > 4 ? " and " + (neutral.length - 4) + " more metric(s)" : "") + ".");
    return parts.join(" ") + " This note is generated only from the values entered here; verify context and causation before sending.";
  }

  function csvCell(value) {
    const text = String(value == null ? "" : value);
    const safeText = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safeText.replace(/"/g, '""') + '"';
  }

  function metricsToCSV(metrics) {
    const rows = [["metric", "value", "change", "notes"]];
    (metrics || []).forEach(function (metric) {
      rows.push([metric.label, metric.value, metric.change, metric.notes]);
    });
    return rows.map(function (row) { return row.map(csvCell).join(","); }).join("\r\n");
  }

  function downloadText(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    root.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function boot() {
    const byId = function (id) { return document.getElementById(id); };
    const status = byId("save-status");
    const reportSelect = byId("saved-reports");
    const metricBody = byId("metric-rows");
    const preview = byId("report-preview");
    if (!preview || !metricBody) return;

    let reports = [];
    let active = null;
    let storageAvailable = true;
    let apiAvailable = false;
    let apiMode = false;
    let csrfToken = "";
    let currentUser = null;
    let clients = [];
    let editingClientId = "";
    let workspaces = [];
    let members = [];
    let auditEvents = [];
    let savedReportIds = new Set();
    let dirty = false;

    function setStatus(message, kind) {
      status.textContent = message;
      status.className = "status" + (kind ? " status--" + kind : "");
    }

    function showAuth(message) {
      byId("auth-gate").classList.remove("hidden");
      byId("password-panel").classList.add("hidden");
      byId("workspace-content").classList.add("hidden");
      byId("change-password-open").classList.add("hidden");
      byId("workspace-user").classList.add("hidden");
      byId("workspace-switcher").classList.add("hidden");
      byId("sign-out").classList.add("hidden");
      byId("team-panel").classList.add("hidden");
      byId("audit-panel").classList.add("hidden");
      byId("share-panel").classList.add("hidden");
      byId("share-report-open").classList.add("hidden");
      byId("auth-message").textContent = message || "";
    }

    function showWorkspace() {
      byId("auth-gate").classList.add("hidden");
      byId("workspace-content").classList.remove("hidden");
      ["new-report", "save-report", "print-report", "publish-report"].forEach(function (id) { byId(id).classList.remove("hidden"); });
      byId("share-report-open").classList.toggle("hidden", !apiMode || !["admin", "editor"].includes(currentUser.role));
      byId("share-panel").classList.add("hidden");
      byId("workspace-user").classList.remove("hidden");
      byId("change-password-open").classList.toggle("hidden", !apiMode);
      byId("password-panel").classList.add("hidden");
      byId("sign-out").classList.toggle("hidden", !apiMode);
      byId("workspace-user").textContent = apiMode
        ? currentUser.fullName + " · " + currentUser.role + " · " + currentUser.workspaceName
        : "Browser-local mode";
      byId("workspace-switcher").classList.toggle("hidden", !apiMode || workspaces.length < 2);
      byId("team-panel").classList.toggle("hidden", !apiMode || currentUser.role !== "admin");
      byId("audit-panel").classList.toggle("hidden", !apiMode || !["admin", "editor"].includes(currentUser.role));
      byId("clients-panel").classList.toggle("hidden", !apiMode);
    }

    function updateAuthForm() {
      const registerMode = byId("auth-mode").value === "register";
      byId("auth-name-fields").classList.toggle("hidden", !registerMode);
      byId("auth-workspace-fields").classList.toggle("hidden", !registerMode);
      byId("auth-title").textContent = registerMode ? "Create your workspace" : "Sign in to your workspace";
      byId("auth-intro").textContent = registerMode
        ? "Create an account and an isolated workspace. The first account owner receives the administrator role."
        : "Sign in to access your saved reports, clients, team roles, and workspace audit history.";
      byId("auth-submit").textContent = registerMode ? "Create workspace" : "Sign in";
      byId("auth-password").setAttribute("autocomplete", registerMode ? "new-password" : "current-password");
      byId("auth-password").setAttribute("minlength", registerMode ? "12" : "1");
    }

    async function apiRequest(path, method, body) {
      const options = {
        method: method || "GET",
        credentials: "same-origin",
        headers: { "Accept": "application/json" }
      };
      if (body !== undefined) {
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
      }
      if (options.method !== "GET") options.headers["X-CSRF-Token"] = csrfToken;
      const response = await root.fetch(path, options);
      const contentType = response.headers.get("content-type") || "";
      const data = contentType.includes("application/json") ? await response.json() : {};
      if (!response.ok) {
        const error = new Error(data.error || "The server request failed (" + response.status + ").");
        error.status = response.status;
        throw error;
      }
      return data;
    }

    function getActive() {
      if (!active) active = createReport();
      return active;
    }

    function loadStorage() {
      try {
        const saved = root.localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) reports = parsed.slice(0, MAX_REPORTS).map(normaliseReport);
          else if (parsed && Array.isArray(parsed.reports)) reports = parsed.reports.slice(0, MAX_REPORTS).map(normaliseReport);
        }
        const activeId = root.localStorage.getItem(STORAGE_KEY + ".active");
        active = reports.find(function (report) { return report.id === activeId; }) || reports[0] || createReport();
        if (!reports.length) reports = [active];
      } catch (_error) {
        storageAvailable = false;
        active = createReport();
        reports = [active];
        setStatus("Local storage is unavailable in this browser. Export a backup to keep your work.", "warning");
      }
    }

    function updateReportList() {
      const index = reports.findIndex(function (report) { return report.id === active.id; });
      if (index >= 0) reports[index] = active;
      else reports.unshift(active);
      if (reports.length > MAX_REPORTS) reports = reports.slice(0, MAX_REPORTS);
    }

    async function persist() {
      try {
        active.updatedAt = new Date().toISOString();
        updateReportList();
        if (apiMode) {
          const payload = {
            id: active.id,
            clientId: active.clientId || "",
            title: active.title,
            brand: active.brand,
            period: active.period,
            preparedBy: active.preparedBy,
            summary: active.summary,
            recommendations: active.recommendations,
            status: active.status || "draft",
            metrics: active.metrics
          };
          const isSaved = savedReportIds.has(active.id);
          const result = await apiRequest(isSaved ? "/api/reports/" + encodeURIComponent(active.id) : "/api/reports", isSaved ? "PUT" : "POST", payload);
          active = normaliseReport(result.report);
          savedReportIds.add(active.id);
          updateReportList();
          dirty = false;
          setStatus("Saved securely to " + currentUser.workspaceName, "success");
          renderForm();
          renderPreview();
          return true;
        }
        root.localStorage.setItem(STORAGE_KEY, JSON.stringify(reports));
        root.localStorage.setItem(STORAGE_KEY + ".active", active.id);
        storageAvailable = true;
        dirty = false;
        setStatus("Saved in this browser · " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), "success");
        renderSavedReports();
        return true;
      } catch (error) {
        if (error.status === 401 && apiMode) {
          setStatus("Your session expired. Sign in again to continue.", "error");
          currentUser = null;
          showAuth("Your session expired. Please sign in again.");
        } else {
          setStatus("Could not save: " + error.message, "error");
        }
        return false;
      }
    }

    function renderSavedReports() {
      reportSelect.innerHTML = reports.map(function (report) {
        const label = (report.client ? report.client + " — " : "") + report.title + (report.status === "published" ? " · Published" : "");
        return '<option value="' + escapeHtml(report.id) + '">' + escapeHtml(label.slice(0, 120)) + "</option>";
      }).join("");
      reportSelect.value = active.id;
    }

    function renderForm() {
      const report = getActive();
      ["title", "client", "brand", "period", "preparedBy", "summary", "recommendations"].forEach(function (field) {
        const element = byId("field-" + field);
        if (element) element.value = report[field] || "";
      });
      renderMetrics();
      renderSavedReports();
    }

    function renderMetrics() {
      const metrics = getActive().metrics;
      metricBody.innerHTML = metrics.map(function (metric, index) {
        return '<tr data-metric-row="' + index + '">' +
          '<td><input aria-label="Metric name ' + (index + 1) + '" data-metric-field="label" maxlength="100" value="' + escapeHtml(metric.label) + '" placeholder="e.g. Website sessions"></td>' +
          '<td><input aria-label="Metric value ' + (index + 1) + '" data-metric-field="value" maxlength="80" value="' + escapeHtml(metric.value) + '" placeholder="e.g. 24,860"></td>' +
          '<td><input aria-label="Metric change ' + (index + 1) + '" data-metric-field="change" maxlength="60" value="' + escapeHtml(metric.change) + '" placeholder="e.g. +12%"></td>' +
          '<td><input aria-label="Metric note ' + (index + 1) + '" data-metric-field="notes" maxlength="500" value="' + escapeHtml(metric.notes) + '" placeholder="Optional context"></td>' +
          '<td><button class="icon-button danger" type="button" data-remove-metric="' + index + '" aria-label="Remove metric ' + (index + 1) + '">×</button></td>' +
          "</tr>";
      }).join("");
      byId("metric-count").textContent = metrics.length + " / " + MAX_METRICS + " metrics";
    }

    function renderPreview() {
      const report = getActive();
      byId("preview-brand").textContent = report.brand || "Your Agency";
      byId("preview-client").textContent = report.client || "Client name";
      byId("preview-title").textContent = report.title || "Report title";
      byId("preview-period").textContent = report.period || "Reporting period";
      byId("preview-author").textContent = report.preparedBy ? "Prepared by " + report.preparedBy : "Prepared for review";
      byId("preview-summary").textContent = report.summary || "Your executive summary will appear here after you add it in the editor.";
      byId("preview-recommendations").textContent = report.recommendations || "Add next steps or recommendations in the editor.";
      const metricCards = report.metrics.slice(0, 4);
      byId("preview-kpis").innerHTML = metricCards.length ? metricCards.map(function (metric) {
        return '<div class="kpi"><span>' + escapeHtml(metric.label || "Metric") + '</span><strong>' + escapeHtml(metric.value || "—") + '</strong><small>' + escapeHtml(metric.change || "No comparison entered") + "</small></div>";
      }).join("") : '<div class="empty-preview">Add metrics to build the KPI summary.</div>';

      const numeric = report.metrics.map(function (metric) {
        return { label: metric.label, value: parseNumeric(metric.value), raw: metric.value };
      }).filter(function (item) { return item.value !== null; });
      const max = numeric.reduce(function (current, item) { return Math.max(current, Math.abs(item.value)); }, 0) || 1;
      byId("preview-chart").innerHTML = numeric.length ? numeric.slice(0, 8).map(function (item) {
        const width = Math.max(2, Math.round(Math.abs(item.value) / max * 100));
        return '<div class="chart-row"><span title="' + escapeHtml(item.label) + '">' + escapeHtml(item.label || "Metric") + '</span><div class="chart-track"><i style="width:' + width + '%"></i></div><b>' + escapeHtml(item.raw) + "</b></div>";
      }).join("") : '<p class="empty-preview">Numeric values will appear in this chart.</p>';

      byId("preview-table-body").innerHTML = report.metrics.length ? report.metrics.map(function (metric) {
        return "<tr><td>" + escapeHtml(metric.label) + "</td><td>" + escapeHtml(metric.value) + "</td><td>" + escapeHtml(metric.change || "—") + "</td><td>" + escapeHtml(metric.notes || "—") + "</td></tr>";
      }).join("") : '<tr><td colspan="4" class="empty-preview">No metrics have been added yet.</td></tr>';
      byId("preview-status").textContent = report.status === "published" ? "PUBLISHED" : "DRAFT";
      byId("publish-report").textContent = report.status === "published" ? "Move to draft" : "Mark published";
      byId("preview-generated-at").textContent = "Prepared " + new Date().toLocaleDateString();
    }

    function refreshPreview() {
      dirty = true;
      renderPreview();
      setStatus("Unsaved changes", "warning");
    }

    function loadReport(id) {
      const found = reports.find(function (report) { return report.id === id; });
      if (!found) return;
      active = normaliseReport(found);
      renderForm();
      renderPreview();
      setStatus("Draft loaded", "info");
    }

    function addMetric(metric) {
      const report = getActive();
      if (report.metrics.length >= MAX_METRICS) {
        setStatus("This report has reached the " + MAX_METRICS + " metric limit.", "error");
        return;
      }
      report.metrics.push(metric || { id: makeId(), label: "", value: "", change: "", notes: "" });
      renderMetrics();
      renderPreview();
      dirty = true;
      setStatus("Unsaved changes", "warning");
    }

    function readFile(file, maxBytes) {
      return new Promise(function (resolve, reject) {
        if (!file) return reject(new Error("No file selected."));
        if (file.size > maxBytes) return reject(new Error("File is too large. Maximum size is " + Math.round(maxBytes / 1024 / 1024) + " MB."));
        const reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || "")); };
        reader.onerror = function () { reject(new Error("The selected file could not be read.")); };
        reader.readAsText(file);
      });
    }

    function renderClients() {
      const list = byId("client-list");
      if (!clients.length) {
        list.innerHTML = '<p class="hint">No client records yet. Add a client above, then attach it to a report.</p>';
        return;
      }
      list.innerHTML = clients.map(function (client) {
        const canEdit = currentUser && ["admin", "editor"].includes(currentUser.role);
        const canDelete = currentUser && currentUser.role === "admin";
        const statusLabel = client.isActive ? "Active" : "Archived";
        return '<div class="client-item"><div><strong>' + escapeHtml(client.name) + '</strong><small>' +
          escapeHtml(client.company || client.email || "Client record") + " · " + statusLabel +
          '</small></div><div class="client-actions">' +
          (client.isActive ? '<button class="btn" type="button" data-use-client="' + escapeHtml(client.id) + '">Use</button>' : "") +
          (canEdit ? '<button class="btn" type="button" data-edit-client="' + escapeHtml(client.id) + '">Edit</button>' : "") +
          (canEdit ? '<button class="btn" type="button" data-toggle-client="' + escapeHtml(client.id) + '">' + (client.isActive ? "Archive" : "Restore") + '</button>' : "") +
          (canDelete ? '<button class="btn danger ghost" type="button" data-delete-client="' + escapeHtml(client.id) + '">Delete</button>' : "") +
          '</div></div>';
      }).join("");
    }

    function resetClientForm() {
      editingClientId = "";
      byId("client-form").reset();
      byId("create-client").textContent = "Add client";
      byId("client-cancel-edit").classList.add("hidden");
    }

    function beginClientEdit(client) {
      editingClientId = client.id;
      byId("client-name").value = client.name || "";
      byId("client-company").value = client.company || "";
      byId("client-email").value = client.email || "";
      byId("client-notes").value = client.notes || "";
      byId("create-client").textContent = "Save changes";
      byId("client-cancel-edit").classList.remove("hidden");
      byId("client-name").focus();
    }

    function renderWorkspaces() {
      const picker = byId("workspace-switcher");
      picker.innerHTML = workspaces.map(function (workspace) {
        return '<option value="' + escapeHtml(workspace.id) + '">' + escapeHtml(workspace.name + " · " + workspace.role) + "</option>";
      }).join("");
      const selected = workspaces.find(function (workspace) { return workspace.active; });
      picker.value = selected ? selected.id : currentUser.workspaceId;
    }

    function renderMembers() {
      const list = byId("team-list");
      if (currentUser.role !== "admin") {
        list.innerHTML = "";
        byId("team-panel").classList.add("hidden");
        return;
      }
      if (!members.length) {
        list.innerHTML = '<p class="hint">No other workspace members yet.</p>';
        return;
      }
      list.innerHTML = members.map(function (member) {
        return '<div class="team-row" data-member-row="' + escapeHtml(member.id) + '">' +
          '<div><strong>' + escapeHtml(member.fullName) + '</strong><small>' + escapeHtml(member.email) + '</small></div>' +
          '<select data-member-role aria-label="Role for ' + escapeHtml(member.email) + '">' +
          '<option value="viewer"' + (member.role === "viewer" ? " selected" : "") + '>Viewer</option>' +
          '<option value="editor"' + (member.role === "editor" ? " selected" : "") + '>Editor</option>' +
          '<option value="admin"' + (member.role === "admin" ? " selected" : "") + '>Administrator</option>' +
          '</select><button class="btn" type="button" data-update-member>Update</button>' +
          '<button class="btn danger ghost" type="button" data-remove-member>Remove</button></div>';
      }).join("");
    }

    async function refreshMembers() {
      if (!apiMode || currentUser.role !== "admin") return;
      const result = await apiRequest("/api/workspace/members", "GET");
      members = result.members || [];
      renderMembers();
    }

    function renderAudit() {
      const list = byId("audit-list");
      if (!auditEvents.length) {
        list.innerHTML = '<p class="hint">No workspace events have been recorded yet.</p>';
        return;
      }
      list.innerHTML = auditEvents.map(function (item) {
        const when = item.createdAt ? new Date(item.createdAt).toLocaleString() : "";
        return '<div class="audit-item"><div><strong>' + escapeHtml(item.action.replace(/\./g, " · ")) + '</strong><small>' + escapeHtml(item.actor) + " · " + escapeHtml(item.entityType) + (item.entityId ? " · " + escapeHtml(item.entityId.slice(0, 12)) : "") + '</small></div><span class="audit-time">' + escapeHtml(when) + '</span></div>';
      }).join("");
    }

    async function refreshAudit() {
      if (!apiMode || !["admin", "editor"].includes(currentUser.role)) return;
      const result = await apiRequest("/api/audit", "GET");
      auditEvents = result.events || [];
      renderAudit();
    }

    async function loadRemoteWorkspace() {
      const [reportData, clientData, workspaceData] = await Promise.all([
        apiRequest("/api/reports", "GET"),
        apiRequest("/api/clients", "GET"),
        apiRequest("/api/workspaces", "GET")
      ]);
      reports = reportData.reports.map(normaliseReport);
      savedReportIds = new Set(reports.map(function (report) { return report.id; }));
      clients = clientData.clients || [];
      workspaces = workspaceData.workspaces || [];
      active = reports[0] || createReport();
      dirty = false;
      renderClients();
      renderWorkspaces();
      if (currentUser.role === "admin") {
        await refreshMembers();
      } else {
        members = [];
        renderMembers();
      }
      if (["admin", "editor"].includes(currentUser.role)) {
        await refreshAudit();
      } else {
        auditEvents = [];
        renderAudit();
      }
      showWorkspace();
      renderForm();
      renderPreview();
      setReadOnly();
      setStatus("Connected to " + currentUser.workspaceName + " · " + reports.length + " report(s)", "success");
    }

    function setReadOnly() {
      const readOnly = apiMode && currentUser && currentUser.role === "viewer";
      ["new-report", "save-report", "publish-report", "duplicate-report", "delete-report", "add-metric", "import-csv", "import-backup", "clear-metrics", "create-client", "sample-report", "draft-insight"]
        .forEach(function (id) { byId(id).disabled = Boolean(readOnly); });
      byId("client-name").disabled = Boolean(readOnly);
      byId("client-company").disabled = Boolean(readOnly);
      byId("client-email").disabled = Boolean(readOnly);
      byId("client-notes").disabled = Boolean(readOnly);
      byId("client-cancel-edit").disabled = Boolean(readOnly);
      byId("field-client").readOnly = Boolean(apiMode);
      byId("field-client").placeholder = apiMode ? "Select a client from the workspace list below" : "Client name";
      byId("client-form").classList.toggle("hidden", Boolean(readOnly));
      byId("editor-panel").querySelectorAll("input, textarea").forEach(function (input) {
        input.disabled = Boolean(readOnly);
      });
      byId("editor-panel").querySelectorAll("[data-remove-metric]").forEach(function (button) {
        button.disabled = Boolean(readOnly);
      });
    }

    async function refreshSessionAndWorkspace() {
      const result = await root.fetch("/api/session", { credentials: "same-origin", headers: { "Accept": "application/json" } });
      if (!result.ok || !(result.headers.get("content-type") || "").includes("application/json")) throw new Error("Workspace session is unavailable.");
      const data = await result.json();
      csrfToken = data.csrfToken || "";
      if (!data.authenticated) {
        apiMode = true;
        currentUser = null;
        showAuth("");
        return false;
      }
      apiMode = true;
      currentUser = data.user;
      showWorkspace();
      await loadRemoteWorkspace();
      setReadOnly();
      return true;
    }

    async function initialiseWorkspace() {
      try {
        const response = await root.fetch("/api/session", { credentials: "same-origin", headers: { "Accept": "application/json" } });
        if (!response.ok || !(response.headers.get("content-type") || "").includes("application/json")) throw new Error("No ReportForge backend detected.");
        apiAvailable = true;
        const data = await response.json();
        csrfToken = data.csrfToken || "";
        if (!data.authenticated) {
          apiMode = true;
          showAuth("");
          setStatus("Sign in to your ReportForge workspace", "info");
          return;
        }
        apiMode = true;
        currentUser = data.user;
        showWorkspace();
        await loadRemoteWorkspace();
        setReadOnly();
      } catch (_error) {
        apiAvailable = false;
        apiMode = false;
        currentUser = null;
        byId("auth-gate").classList.add("hidden");
        showWorkspace();
        byId("clients-panel").classList.add("hidden");
        renderForm();
        renderPreview();
        setStatus("Browser-local mode · server workspace not configured here", "warning");
      }
    }

    byId("auth-mode").addEventListener("change", updateAuthForm);
    updateAuthForm();

    byId("auth-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      const registerMode = byId("auth-mode").value === "register";
      const message = byId("auth-message");
      const payload = {
        email: byId("auth-email").value.trim(),
        password: byId("auth-password").value
      };
      if (registerMode) {
        payload.fullName = byId("auth-full-name").value.trim();
        payload.workspaceName = byId("auth-workspace-name").value.trim();
      }
      byId("auth-submit").disabled = true;
      message.textContent = registerMode ? "Creating your workspace…" : "Signing in…";
      try {
        await apiRequest(registerMode ? "/api/auth/register" : "/api/auth/login", "POST", payload);
        await refreshSessionAndWorkspace();
        message.textContent = "";
      } catch (error) {
        message.textContent = error.message;
      } finally {
        byId("auth-submit").disabled = false;
      }
    });

    byId("change-password-open").addEventListener("click", function () {
      byId("password-panel").classList.toggle("hidden");
      byId("password-message").textContent = "";
    });

    byId("change-password-close").addEventListener("click", function () {
      byId("password-panel").classList.add("hidden");
      byId("password-form").reset();
    });

    byId("password-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      const currentPassword = byId("password-current").value;
      const newPassword = byId("password-new").value;
      const confirmPassword = byId("password-confirm").value;
      if (newPassword !== confirmPassword) {
        byId("password-message").textContent = "The new password and confirmation do not match.";
        return;
      }
      if (newPassword.length < 12) {
        byId("password-message").textContent = "Use at least 12 characters for the new password.";
        return;
      }
      byId("password-submit").disabled = true;
      byId("password-message").textContent = "Updating password…";
      try {
        await apiRequest("/api/auth/password", "POST", {
          currentPassword: currentPassword,
          newPassword: newPassword
        });
        byId("password-form").reset();
        byId("password-message").textContent = "Password updated successfully.";
        setStatus("Account password updated", "success");
      } catch (error) {
        byId("password-message").textContent = error.message;
        setStatus("Could not update password: " + error.message, "error");
      } finally {
        byId("password-submit").disabled = false;
      }
    });

    byId("sign-out").addEventListener("click", async function () {
      try {
        if (dirty && !await persist()) return;
        await apiRequest("/api/auth/logout", "POST", {});
        currentUser = null;
        csrfToken = "";
        reports = [];
        active = createReport();
        savedReportIds.clear();
        await refreshSessionAndWorkspace();
        setStatus("You have signed out", "info");
      } catch (error) {
        setStatus("Could not sign out: " + error.message, "error");
      }
    });

    byId("client-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      const name = byId("client-name").value.trim();
      if (!name) return;
      const payload = {
        name: name,
        company: byId("client-company").value.trim(),
        email: byId("client-email").value.trim(),
        notes: byId("client-notes").value.trim(),
        isActive: editingClientId
          ? Boolean((clients.find(function (item) { return item.id === editingClientId; }) || {}).isActive)
          : true
      };
      try {
        if (editingClientId) {
          const updated = await apiRequest("/api/clients/" + encodeURIComponent(editingClientId), "PUT", payload);
          const index = clients.findIndex(function (item) { return item.id === editingClientId; });
          if (index >= 0) clients[index] = updated.client;
          if (active.clientId === editingClientId) active.client = updated.client.name;
          setStatus("Client record updated", "success");
        } else {
          const created = await apiRequest("/api/clients", "POST", payload);
          clients.push(created.client);
          setStatus("Client added to workspace", "success");
        }
        resetClientForm();
        renderClients();
        renderPreview();
      } catch (error) {
        setStatus("Could not save client: " + error.message, "error");
      }
    });

    byId("client-cancel-edit").addEventListener("click", resetClientForm);

    byId("workspace-switcher").addEventListener("change", async function () {
      const workspaceId = byId("workspace-switcher").value;
      if (!workspaceId || workspaceId === currentUser.workspaceId) return;
      if (dirty && !await persist()) {
        renderWorkspaces();
        return;
      }
      try {
        await apiRequest("/api/workspaces/activate", "POST", { workspaceId: workspaceId });
        await refreshSessionAndWorkspace();
      } catch (error) {
        setStatus("Could not switch workspace: " + error.message, "error");
        renderWorkspaces();
      }
    });

    byId("team-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      const email = byId("team-email").value.trim();
      if (!email) return;
      byId("team-add").disabled = true;
      byId("team-message").textContent = "Adding workspace member…";
      try {
        await apiRequest("/api/workspace/members", "POST", {
          email: email,
          role: byId("team-role").value
        });
        byId("team-form").reset();
        await refreshMembers();
        byId("team-message").textContent = "Member added. They can now switch to this workspace after signing in.";
        setStatus("Workspace member added", "success");
      } catch (error) {
        byId("team-message").textContent = error.message;
        setStatus("Could not add member: " + error.message, "error");
      } finally {
        byId("team-add").disabled = false;
      }
    });

    byId("team-list").addEventListener("click", async function (event) {
      const row = event.target.closest("[data-member-row]");
      if (!row) return;
      const memberId = row.getAttribute("data-member-row");
      try {
        if (event.target.closest("[data-update-member]")) {
          const role = row.querySelector("[data-member-role]").value;
          await apiRequest("/api/workspace/members/" + encodeURIComponent(memberId), "PATCH", { role: role });
          await refreshMembers();
          setStatus("Member role updated", "success");
        } else if (event.target.closest("[data-remove-member]")) {
          if (!root.confirm("Remove this user from the current workspace? Their account and other workspace memberships will remain.")) return;
          await apiRequest("/api/workspace/members/" + encodeURIComponent(memberId), "DELETE");
          await refreshMembers();
          setStatus("Member removed from workspace", "success");
        }
      } catch (error) {
        setStatus("Team update failed: " + error.message, "error");
      }
    });


    byId("client-list").addEventListener("click", async function (event) {
      const useButton = event.target.closest("[data-use-client]");
      const editButton = event.target.closest("[data-edit-client]");
      const toggleButton = event.target.closest("[data-toggle-client]");
      const deleteButton = event.target.closest("[data-delete-client]");
      const target = useButton || editButton || toggleButton || deleteButton;
      if (!target) return;
      const clientId = target.getAttribute("data-use-client") || target.getAttribute("data-edit-client") ||
        target.getAttribute("data-toggle-client") || target.getAttribute("data-delete-client");
      const client = clients.find(function (item) { return item.id === clientId; });
      if (!client) return;

      if (useButton) {
        active.clientId = client.id;
        active.client = client.name;
        byId("field-client").value = client.name;
        refreshPreview();
        setStatus("Client attached to report · save to confirm", "warning");
        return;
      }
      if (editButton) {
        beginClientEdit(client);
        return;
      }
      try {
        if (toggleButton) {
          const updated = await apiRequest("/api/clients/" + encodeURIComponent(client.id), "PUT", {
            name: client.name, company: client.company, email: client.email, notes: client.notes,
            isActive: !client.isActive
          });
          const index = clients.findIndex(function (item) { return item.id === client.id; });
          if (index >= 0) clients[index] = updated.client;
          renderClients();
          setStatus(updated.client.isActive ? "Client restored" : "Client archived", "success");
        } else if (deleteButton) {
          if (!root.confirm("Permanently delete this client record? Reports linked to it will be kept without a client association.")) return;
          await apiRequest("/api/clients/" + encodeURIComponent(client.id), "DELETE");
          clients = clients.filter(function (item) { return item.id !== client.id; });
          if (active.clientId === client.id) {
            active.clientId = "";
            active.client = "";
            byId("field-client").value = "";
            refreshPreview();
          }
          renderClients();
          if (editingClientId === client.id) resetClientForm();
          setStatus("Client record deleted", "success");
        }
      } catch (error) {
        setStatus("Client action failed: " + error.message, "error");
      }
    });

    byId("editor").addEventListener("submit", function (event) { event.preventDefault(); });

    byId("editor").addEventListener("input", function (event) {
      const target = event.target;
      const field = target.getAttribute("data-field");
      if (field) {
        const map = {
          title: "title", client: "client", brand: "brand", period: "period",
          preparedBy: "preparedBy", summary: "summary", recommendations: "recommendations"
        };
        if (map[field]) {
          getActive()[map[field]] = target.value;
          if (field === "client") getActive().clientId = "";
          refreshPreview();
        }
        return;
      }
      const metricField = target.getAttribute("data-metric-field");
      const row = target.closest("[data-metric-row]");
      if (metricField && row) {
        const metric = getActive().metrics[Number(row.getAttribute("data-metric-row"))];
        if (metric) {
          metric[metricField] = target.value;
          refreshPreview();
        }
      }
    });

    metricBody.addEventListener("click", function (event) {
      const button = event.target.closest("[data-remove-metric]");
      if (!button) return;
      const index = Number(button.getAttribute("data-remove-metric"));
      getActive().metrics.splice(index, 1);
      renderMetrics();
      refreshPreview();
    });

    byId("add-metric").addEventListener("click", function () { addMetric(); });
    byId("save-report").addEventListener("click", persist);

    byId("publish-report").addEventListener("click", async function () {
      active.status = active.status === "published" ? "draft" : "published";
      dirty = true;
      const saved = await persist();
      if (saved) setStatus(active.status === "published" ? "Report marked as published in this workspace" : "Report returned to draft", "success");
    });

    byId("refresh-audit").addEventListener("click", async function () {
      try {
        await refreshAudit();
        setStatus("Audit history refreshed", "success");
      } catch (error) {
        setStatus("Could not refresh audit history: " + error.message, "error");
      }
    });

    async function refreshShares() {
      if (!apiMode || !active || !active.id) return;
      const result = await apiRequest("/api/reports/" + encodeURIComponent(active.id) + "/shares", "GET");
      const list = byId("share-list");
      const shares = result.shares || [];
      if (!shares.length) {
        list.innerHTML = '<p class="hint">No client links have been created for this report.</p>';
        return;
      }
      list.innerHTML = shares.map(function (share) {
        const expiry = share.expiresAt ? new Date(share.expiresAt).toLocaleString() : "No expiry";
        return '<div class="share-item" data-share-row="' + escapeHtml(share.id) + '"><div><strong>' +
          escapeHtml(share.label || "Client report link") + '</strong><small>' +
          escapeHtml(share.active ? "Active · expires " + expiry : share.revokedAt ? "Revoked" : "Expired") +
          '</small></div><div class="share-actions">' +
          (share.active ? '<button class="btn danger ghost" type="button" data-revoke-share="' + escapeHtml(share.id) + '">Revoke</button>' : "") +
          '</div></div>';
      }).join("");
    }

    byId("share-report-open").addEventListener("click", async function () {
      if (!active || !savedReportIds.has(active.id)) {
        byId("share-message").textContent = "Save the report before managing client links.";
      }
      byId("share-panel").classList.remove("hidden");
      byId("share-generated").classList.add("hidden");
      byId("share-url").value = "";
      byId("share-message").textContent = active.status === "published"
        ? "Links can be created for this published report."
        : "Publish this report before creating client links.";
      try {
        await refreshShares();
      } catch (error) {
        byId("share-message").textContent = error.message;
      }
    });

    byId("share-panel-close").addEventListener("click", function () {
      byId("share-panel").classList.add("hidden");
      byId("share-generated").classList.add("hidden");
    });

    byId("share-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!apiMode || !active || !savedReportIds.has(active.id)) {
        byId("share-message").textContent = "Save this report to the server first.";
        return;
      }
      if (dirty && !await persist()) return;
      if (active.status !== "published") {
        byId("share-message").textContent = "Publish this report before creating a client link.";
        return;
      }
      byId("create-share").disabled = true;
      byId("share-message").textContent = "Creating an expiring report link…";
      try {
        const result = await apiRequest("/api/reports/" + encodeURIComponent(active.id) + "/shares", "POST", {
          label: byId("share-label").value.trim() || "Client report link",
          expiryDays: Number(byId("share-expiry").value)
        });
        const shareUrl = new URL("shared-report.html?token=" + encodeURIComponent(result.share.token), root.location.href).href;
        byId("share-url").value = shareUrl;
        byId("share-generated").classList.remove("hidden");
        byId("share-message").textContent = "Link created. The private token is not shown again after you close this panel.";
        await refreshShares();
        setStatus("Client report link created", "success");
      } catch (error) {
        byId("share-message").textContent = error.message;
        setStatus("Could not create report link: " + error.message, "error");
      } finally {
        byId("create-share").disabled = false;
      }
    });

    byId("copy-share-url").addEventListener("click", async function () {
      const field = byId("share-url");
      if (!field.value) return;
      try {
        if (root.navigator.clipboard && root.navigator.clipboard.writeText) {
          await root.navigator.clipboard.writeText(field.value);
        } else {
          field.focus();
          field.select();
          document.execCommand("copy");
        }
        byId("share-message").textContent = "Share link copied.";
      } catch (_error) {
        field.focus();
        field.select();
        byId("share-message").textContent = "Copy is unavailable here. The link is selected so you can copy it manually.";
      }
    });

    byId("share-list").addEventListener("click", async function (event) {
      const button = event.target.closest("[data-revoke-share]");
      if (!button || !active) return;
      const shareId = button.getAttribute("data-revoke-share");
      if (!root.confirm("Revoke this client link now? Anyone using it will lose access.")) return;
      try {
        await apiRequest(
          "/api/reports/" + encodeURIComponent(active.id) + "/shares/" + encodeURIComponent(shareId),
          "DELETE"
        );
        await refreshShares();
        byId("share-message").textContent = "Link revoked.";
        setStatus("Client share link revoked", "success");
      } catch (error) {
        byId("share-message").textContent = error.message;
      }
    });

    byId("new-report").addEventListener("click", async function () {
      if (dirty && !await persist()) return;
      if (active && reports.some(function (report) { return report.id === active.id; })) {
        const existing = reports.findIndex(function (report) { return report.id === active.id; });
        reports[existing] = active;
      }
      active = createReport();
      reports.unshift(active);
      if (reports.length > MAX_REPORTS) reports = reports.slice(0, MAX_REPORTS);
      renderForm();
      renderPreview();
      dirty = true;
      setStatus("New report created · save to keep it", "info");
    });

    byId("duplicate-report").addEventListener("click", async function () {
      if (dirty && !await persist()) return;
      const clone = normaliseReport(Object.assign({}, getActive(), {
        id: makeId(), title: getActive().title + " (copy)", status: "draft"
      }));
      reports.unshift(clone);
      active = clone;
      renderForm();
      renderPreview();
      dirty = true;
      persist();
    });

    byId("delete-report").addEventListener("click", async function () {
      if (!root.confirm("Delete this saved report? This cannot be undone unless you exported a backup.")) return;
      const deletingId = getActive().id;
      try {
        if (apiMode && savedReportIds.has(deletingId)) {
          await apiRequest("/api/reports/" + encodeURIComponent(deletingId), "DELETE");
          savedReportIds.delete(deletingId);
        }
        reports = reports.filter(function (report) { return report.id !== deletingId; });
        active = reports[0] || createReport();
        if (!reports.length) reports = [active];
        if (!apiMode) await persist();
        else setStatus("Report deleted from workspace", "success");
        renderForm();
        renderPreview();
      } catch (error) {
        setStatus("Could not delete report: " + error.message, "error");
      }
    });

    reportSelect.addEventListener("change", async function () {
      const nextId = reportSelect.value;
      if (active && dirty) {
        const saved = await persist();
        if (!saved) {
          renderSavedReports();
          return;
        }
      }
      loadReport(nextId);
    });

    byId("sample-report").addEventListener("click", async function () {
      if (dirty && !await persist()) return;
      active = normaliseReport({
        title: "Monthly Marketing Performance",
        client: "Northstar Coffee (sample)",
        brand: "Studio North (sample)",
        period: "November 2026",
        preparedBy: "ReportForge sample workspace",
        summary: "Illustrative sample data only. Replace these values with verified client data before using the report.",
        recommendations: "1. Review channel-level conversion quality.\n2. Compare paid and organic traffic against the agreed target.\n3. Confirm the next reporting period's measurement plan.",
        metrics: [
          { label: "Website sessions", value: "24,860", change: "+12%", notes: "Illustrative sample value" },
          { label: "Conversion rate", value: "3.8%", change: "+0.4 pp", notes: "Illustrative sample value" },
          { label: "Qualified leads", value: "412", change: "-3%", notes: "Illustrative sample value" },
          { label: "Ad spend", value: "$4,200", change: "+5%", notes: "Illustrative sample value" }
        ]
      });
      reports.unshift(active);
      if (reports.length > MAX_REPORTS) reports = reports.slice(0, MAX_REPORTS);
      renderForm();
      renderPreview();
      dirty = true;
      setStatus("Loaded a clearly labelled sample report · save to keep it", "info");
    });

    byId("draft-insight").addEventListener("click", function () {
      getActive().summary = buildInsight(getActive().metrics);
      byId("field-summary").value = getActive().summary;
      refreshPreview();
    });

    byId("csv-file").addEventListener("change", async function (event) {
      try {
        const file = event.target.files && event.target.files[0];
        const content = await readFile(file, MAX_CSV_BYTES);
        const metrics = parseMetricCSV(content);
        if (getActive().metrics.length + metrics.length > MAX_METRICS) throw new Error("Import would exceed the " + MAX_METRICS + " metric limit.");
        getActive().metrics = getActive().metrics.concat(metrics);
        renderMetrics();
        renderPreview();
        dirty = true;
        setStatus("Imported " + metrics.length + " metric(s). Save to keep the changes.", "success");
      } catch (error) {
        setStatus(error.message, "error");
      } finally {
        event.target.value = "";
      }
    });

    byId("import-csv").addEventListener("click", function () { byId("csv-file").click(); });

    byId("export-csv").addEventListener("click", function () {
      const filename = (getActive().client || "report").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "report";
      downloadText(filename + "-metrics.csv", metricsToCSV(getActive().metrics), "text/csv;charset=utf-8");
      setStatus("Metrics CSV exported", "success");
    });

    byId("export-backup").addEventListener("click", async function () {
      try {
        let backup;
        if (apiMode) {
          backup = await apiRequest("/api/backup", "GET");
        } else {
          updateReportList();
          backup = { schemaVersion: 1, exportedAt: new Date().toISOString(), reports: reports };
        }
        const payload = JSON.stringify(backup, null, 2);
        downloadText("reportforge-backup-" + new Date().toISOString().slice(0, 10) + ".json", payload, "application/json;charset=utf-8");
        setStatus("Workspace backup exported", "success");
      } catch (error) {
        setStatus("Could not export backup: " + error.message, "error");
      }
    });

    byId("import-backup").addEventListener("click", function () { byId("backup-file").click(); });
    byId("backup-file").addEventListener("change", async function (event) {
      try {
        const textContent = await readFile(event.target.files && event.target.files[0], MAX_BACKUP_BYTES);
        const parsed = JSON.parse(textContent);
        const incoming = Array.isArray(parsed) ? parsed : parsed && parsed.reports;
        if (!Array.isArray(incoming) || !incoming.length) throw new Error("Backup must contain a non-empty reports array.");
        if (incoming.length > MAX_REPORTS) throw new Error("Backup contains more than " + MAX_REPORTS + " reports.");
        const imported = incoming.map(normaliseReport);
        if (!root.confirm("Import " + imported.length + " report(s)? They will be added to this workspace.")) return;
        if (apiMode) {
          const result = await apiRequest("/api/backup/restore", "POST", {
            clients: Array.isArray(parsed.clients) ? parsed.clients : [],
            reports: imported
          });
          await loadRemoteWorkspace();
          setStatus("Restored " + result.restoredClients + " client(s) and " + result.restoredReports + " report(s)", "success");
        } else {
          const usedIds = new Set(reports.map(function (report) { return report.id; }));
          imported.forEach(function (report) {
            if (usedIds.has(report.id)) report.id = makeId();
            usedIds.add(report.id);
          });
          reports = imported.concat(reports).slice(0, MAX_REPORTS);
          active = imported[0];
          dirty = true;
          await persist();
        }
        renderForm();
        renderPreview();
        setStatus("Imported " + imported.length + " report(s)", "success");
      } catch (error) {
        setStatus("Backup import failed: " + error.message, "error");
      } finally {
        event.target.value = "";
      }
    });

    byId("print-report").addEventListener("click", async function () {
      renderPreview();
      if (dirty && !await persist()) return;
      root.print();
    });

    byId("clear-metrics").addEventListener("click", function () {
      if (!root.confirm("Remove all metrics from this report?")) return;
      getActive().metrics = [];
      renderMetrics();
      renderPreview();
      dirty = true;
      setStatus("Metrics cleared · save to keep the change", "warning");
    });

    root.addEventListener("beforeunload", function (event) {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = "";
    });

    loadStorage();
    renderForm();
    renderPreview();
    initialiseWorkspace();
  }

  const publicApi = {
    parseCSV: parseCSV,
    parseMetricCSV: parseMetricCSV,
    normaliseReport: normaliseReport,
    parseNumeric: parseNumeric,
    buildInsight: buildInsight,
    metricsToCSV: metricsToCSV,
    escapeHtml: escapeHtml
  };

  if (typeof module !== "undefined" && module.exports) module.exports = publicApi;
  if (root.document) {
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
