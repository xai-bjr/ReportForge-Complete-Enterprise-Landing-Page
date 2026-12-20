(function () {
  "use strict";

  const byId = function (id) { return document.getElementById(id); };
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");

  function setStatus(message, error) {
    const status = byId("share-status");
    status.textContent = message;
    status.classList.toggle("error", Boolean(error));
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = String(text);
    return element;
  }

  async function load() {
    if (!token || token.length > 160) {
      setStatus("This report link is missing or invalid.", true);
      return;
    }

    try {
      const response = await fetch("/api/public/reports", {
        method: "GET",
        credentials: "omit",
        headers: { "Accept": "application/json", "X-Report-Share-Token": token },
        cache: "no-store"
      });
      const data = await response.json().catch(function () { return {}; });
      if (!response.ok || !data.report) {
        throw new Error(data.error || "This report link is invalid or no longer available.");
      }

      const report = data.report;
      byId("share-brand").textContent = report.brand || "ReportForge";
      byId("share-title").textContent = report.title || "Shared report";
      byId("share-meta").textContent = [report.client, report.period, report.preparedBy ? "Prepared by " + report.preparedBy : ""].filter(Boolean).join(" · ");
      byId("share-summary").textContent = report.summary || "No executive summary was provided.";

      const kpis = byId("share-kpis");
      (report.metrics || []).slice(0, 4).forEach(function (metric) {
        const card = node("div", "kpi");
        card.appendChild(node("small", "", metric.label));
        card.appendChild(node("strong", "", metric.value));
        card.appendChild(node("em", "", metric.change || "No comparison"));
        kpis.appendChild(card);
      });

      const body = byId("share-metrics");
      (report.metrics || []).forEach(function (metric) {
        const row = document.createElement("tr");
        [metric.label, metric.value, metric.change || "—", metric.notes || "—"].forEach(function (value) {
          row.appendChild(node("td", "", value));
        });
        body.appendChild(row);
      });
      if (!(report.metrics || []).length) {
        const row = document.createElement("tr");
        row.appendChild(node("td", "", "No metrics were included in this report."));
        body.appendChild(row);
      }
      byId("share-recommendations").textContent = report.recommendations || "No recommendations were provided.";
      byId("share-issued").textContent = report.publishedAt ? "Published " + new Date(report.publishedAt).toLocaleDateString() : "";
      byId("share-sheet").classList.remove("hidden");
      setStatus("You are viewing a published, read-only report. This link may expire or be revoked by its owner.");
    } catch (error) {
      setStatus(error.message + " Contact the report owner if you need access.", true);
    }
  }

  load();
})();
