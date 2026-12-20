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
      title: String(input.title || "Monthly Performance Report").slice(0, 120),
      client: String(input.client || "").slice(0, 120),
      brand: String(input.brand || "Your Agency").slice(0, 120),
      period: String(input.period || "").slice(0, 80),
      preparedBy: String(input.preparedBy || "").slice(0, 120),
      summary: String(input.summary || "").slice(0, 4000),
      recommendations: String(input.recommendations || "").slice(0, 4000),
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
      return metric.label && metric.change.trim() !== "";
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

    function setStatus(message, kind) {
      status.textContent = message;
      status.className = "status" + (kind ? " status--" + kind : "");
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
      } catch (error) {
        storageAvailable = false;
        active = createReport();
        reports = [active];
        setStatus("Local storage is unavailable in this browser. Export a backup to keep your work.", "warning");
      }
    }

    function persist() {
      try {
        active.updatedAt = new Date().toISOString();
        const index = reports.findIndex(function (report) { return report.id === active.id; });
        if (index >= 0) reports[index] = active;
        else reports.unshift(active);
        if (reports.length > MAX_REPORTS) reports = reports.slice(0, MAX_REPORTS);
        root.localStorage.setItem(STORAGE_KEY, JSON.stringify(reports));
        root.localStorage.setItem(STORAGE_KEY + ".active", active.id);
        storageAvailable = true;
        dirty = false;
        setStatus("Saved in this browser · " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), "success");
        renderSavedReports();
      } catch (error) {
        storageAvailable = false;
        setStatus("Could not save locally. Export a JSON backup before leaving this page.", "error");
      }
    }

    function renderSavedReports() {
      reportSelect.innerHTML = reports.map(function (report) {
        const label = (report.client ? report.client + " — " : "") + report.title;
        return '<option value="' + escapeHtml(report.id) + '">' + escapeHtml(label.slice(0, 100)) + "</option>";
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
      byId("preview-generated-at").textContent = "Prepared " + new Date().toLocaleDateString();
    }

    let dirty = false;
    function refreshPreview() {
      dirty = true;
      renderPreview();
      dirty = true;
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

    byId("new-report").addEventListener("click", function () {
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
      setStatus("New report created · save to keep it in this browser", "info");
    });

    byId("duplicate-report").addEventListener("click", function () {
      const clone = normaliseReport(Object.assign({}, getActive(), { id: makeId(), title: getActive().title + " (copy)" }));
      reports.unshift(clone);
      active = clone;
      renderForm();
      renderPreview();
      persist();
    });

    byId("delete-report").addEventListener("click", function () {
      if (!root.confirm("Delete this saved report from this browser? This cannot be undone unless you exported a backup.")) return;
      reports = reports.filter(function (report) { return report.id !== getActive().id; });
      active = reports[0] || createReport();
      if (!reports.length) reports = [active];
      persist();
      renderForm();
      renderPreview();
    });

    reportSelect.addEventListener("change", function () {
      const nextId = reportSelect.value;
      const current = reports.findIndex(function (report) { return report.id === active.id; });
      if (current >= 0) reports[current] = active;
      persist();
      loadReport(nextId);
    });

    byId("sample-report").addEventListener("click", function () {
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

    byId("export-backup").addEventListener("click", function () {
      if (active) {
        const index = reports.findIndex(function (report) { return report.id === active.id; });
        if (index >= 0) reports[index] = active;
        else reports.unshift(active);
      }
      const payload = JSON.stringify({ schemaVersion: 1, exportedAt: new Date().toISOString(), reports: reports }, null, 2);
      downloadText("reportforge-backup-" + new Date().toISOString().slice(0, 10) + ".json", payload, "application/json;charset=utf-8");
      setStatus("JSON backup exported", "success");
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
        const usedIds = new Set(reports.map(function (report) { return report.id; }));
        imported.forEach(function (report) {
          if (usedIds.has(report.id)) report.id = makeId();
          usedIds.add(report.id);
        });
        const currentIndex = reports.findIndex(function (report) { return report.id === getActive().id; });
        if (currentIndex >= 0) reports[currentIndex] = active;
        if (!root.confirm("Import " + imported.length + " report(s)? They will be added to your existing local reports.")) return;
        reports = imported.concat(reports).slice(0, MAX_REPORTS);
        active = imported[0];
        persist();
        renderForm();
        renderPreview();
        setStatus("Imported " + imported.length + " report(s)", "success");
      } catch (error) {
        setStatus("Backup import failed: " + error.message, "error");
      } finally {
        event.target.value = "";
      }
    });

    byId("print-report").addEventListener("click", function () {
      renderPreview();
      persist();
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

    loadStorage();
    renderForm();
    renderPreview();
    root.addEventListener("beforeunload", function (event) {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = "";
    });
    if (storageAvailable) setStatus("Local workspace ready · save drafts in this browser", "info");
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
