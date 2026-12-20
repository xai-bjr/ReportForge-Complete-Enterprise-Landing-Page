const test = require("node:test");
const assert = require("node:assert/strict");
const rf = require("../assets/reportforge.js");

test("CSV parser handles commas and escaped quotes in quoted cells", () => {
  assert.deepEqual(rf.parseCSV('metric,value,notes\r\n"Sessions",240,"Search, social"\r\n"Quoted ""name""",12,"Fine"'), [
    ["metric", "value", "notes"],
    ["Sessions", "240", "Search, social"],
    ['Quoted "name"', "12", "Fine"]
  ]);
});

test("CSV parser handles newlines inside quoted cells", () => {
  assert.deepEqual(rf.parseCSV('metric,value,notes\nSessions,20,"first line\nsecond line"'), [
    ["metric", "value", "notes"],
    ["Sessions", "20", "first line\nsecond line"]
  ]);
});

test("CSV parser rejects unmatched quotes", () => {
  assert.throws(() => rf.parseCSV('metric,value\n"Sessions,20'), /unmatched quotation/);
});

test("metric CSV requires metric and value headers", () => {
  assert.throws(() => rf.parseMetricCSV("name,change\nSessions,+4%"), /headers must include/);
});

test("metric CSV maps optional change and notes fields", () => {
  const metrics = rf.parseMetricCSV("metric,value,change,notes\nSessions,1200,+12%,Organic traffic");
  assert.equal(metrics.length, 1);
  assert.equal(metrics[0].label, "Sessions");
  assert.equal(metrics[0].value, "1200");
  assert.equal(metrics[0].change, "+12%");
  assert.equal(metrics[0].notes, "Organic traffic");
});

test("metric CSV rejects rows missing a label or value", () => {
  assert.throws(() => rf.parseMetricCSV("metric,value\nSessions,\n"), /must have both/);
});

test("numeric parser accepts grouped, currency and percentage values", () => {
  assert.equal(rf.parseNumeric("24,860"), 24860);
  assert.equal(rf.parseNumeric("$4,200"), 4200);
  assert.equal(rf.parseNumeric("3.8%"), 3.8);
  assert.equal(rf.parseNumeric("not available"), null);
});

test("insight generator describes entered changes and flags review", () => {
  const insight = rf.buildInsight([
    { label: "Sessions", change: "+12%" },
    { label: "Leads", change: "-3%" },
    { label: "Quality score", change: "steady" }
  ]);
  assert.match(insight, /Sessions/);
  assert.match(insight, /Leads/);
  assert.match(insight, /Quality score/);
  assert.match(insight, /verify context and causation/);
});

test("insight generator does not invent a conclusion without comparison values", () => {
  assert.match(rf.buildInsight([{ label: "Sessions", change: "" }]), /Add comparison values/);
});

test("CSV export quotes values and escapes quotation marks", () => {
  const csv = rf.metricsToCSV([{ label: 'Reach, "organic"', value: "10", change: "+1%", notes: "line 1\nline 2" }]);
  assert.match(csv, /"Reach, ""organic"""/);
  assert.match(csv, /"line 1\nline 2"/);
});

test("report normalisation supplies safe defaults and trims oversized input", () => {
  const report = rf.normaliseReport({ title: "A".repeat(200), metrics: [{ label: "B".repeat(200), value: 5 }] });
  assert.equal(report.title.length, 120);
  assert.equal(report.metrics[0].label.length, 100);
  assert.equal(report.brand, "Your Agency");
  assert.ok(report.id);
});

test("CSV export neutralises spreadsheet formula prefixes", () => {
  const csv = rf.metricsToCSV([
    { label: "=HYPERLINK(\"https://example.com\")", value: "+1", change: "-3%", notes: "@SUM(A1:A2)" }
  ]);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"'\+1"/);
  assert.match(csv, /"'-3%"/);
  assert.match(csv, /"'@SUM/);
});

test("HTML escaping prevents markup from being interpreted", () => {
  assert.equal(rf.escapeHtml('<script>"x" & \'y\'</script>'), "&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;");
});
