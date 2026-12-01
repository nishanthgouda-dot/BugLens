const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = 5001;

// Middleware
app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(__dirname));

// Helper paths for local JSON data stores
const REPORTS_FILE = path.join(__dirname, 'reports.json');

// Stores: email -> { code, expiresAt, attempts }
const verificationCodes = new Map();
const CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_ATTEMPTS = 5;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function readReports() {
  if (!fs.existsSync(REPORTS_FILE)) {
    fs.writeFileSync(REPORTS_FILE, JSON.stringify([], null, 2));
    return [];
  }
  const raw = fs.readFileSync(REPORTS_FILE, 'utf8').trim();
  return raw ? JSON.parse(raw) : [];
}

function writeReports(reports) {
  fs.writeFileSync(REPORTS_FILE, JSON.stringify(reports, null, 2));
}

// Serve buglens.html on root URL
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'buglens.html'));
});

// 1. GET: Load all reports
app.get('/api/reports', (req, res) => {
  try {
    const reports = readReports();
    res.json(reports);
  } catch (err) {
    console.error('GET /api/reports failed:', err);
    res.status(500).json({ error: 'Failed to read reports' });
  }
});

// 2. POST: Submit a new report
app.post('/api/reports', (req, res) => {
  try {
    const reports = readReports();
    const nowIso = new Date().toISOString();

    const newReport = {
      ...req.body,
      id: req.body.id || 'BL-' + Math.floor(1000 + Math.random() * 9000),
      status: req.body.status || 'Submitted',
      date: req.body.date || nowIso,
      createdAt: req.body.createdAt || nowIso
    };

    reports.unshift(newReport);
    writeReports(reports);

    res.status(201).json(newReport);
  } catch (err) {
    console.error('POST /api/reports failed:', err);
    res.status(500).json({ error: 'Failed to save report' });
  }
});

// 3. PATCH: Update report severity and/or status
app.patch('/api/reports/:id', (req, res) => {
  try {
    const { id } = req.params;
    const { severity, status } = req.body || {};

    const reports = readReports();
    const index = reports.findIndex((item) => String(item.id) === String(id));

    if (index === -1) {
      return res.status(404).json({ ok: false, error: 'Report not found' });
    }

    if (typeof severity === 'string' && severity.trim()) {
      const cleanSeverity = severity.trim();
      reports[index].severity = cleanSeverity;
      reports[index].finalSeverity = cleanSeverity;
    }

    if (typeof status === 'string' && status.trim()) {
      reports[index].status = status.trim();
    }

    writeReports(reports);
    return res.json({ ok: true, report: reports[index] });
  } catch (err) {
    console.error('PATCH /api/reports/:id failed:', err);
    return res.status(500).json({ ok: false, error: 'Failed to update report' });
  }
});

// 4. POST: Generate and store a 6-digit login code
app.post('/api/auth/send-code', (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, error: 'Enter a valid email address.' });
  }

  const code = String(crypto.randomInt(100000, 999999));

  verificationCodes.set(email, {
    code,
    expiresAt: Date.now() + CODE_TTL_MS,
    attempts: 0
  });

  console.log(`[AUTH] Verification code for ${email}: ${code}`);

  return res.json({
    success: true,
    code
  });
});

// 5. POST: Strictly verify the 6-digit code
app.post('/api/auth/verify', (req, res) => {
  const email = normalizeEmail(req.body.email);
  const submittedCode = String(req.body.code || '').trim();
  const record = verificationCodes.get(email);

  if (!record) {
    return res.status(400).json({ success: false, error: 'No code found. Request a new code.' });
  }

  if (Date.now() > record.expiresAt) {
    verificationCodes.delete(email);
    return res.status(400).json({ success: false, error: 'Code expired. Request a new code.' });
  }

  if (record.attempts >= MAX_ATTEMPTS) {
    verificationCodes.delete(email);
    return res.status(429).json({ success: false, error: 'Too many wrong attempts. Request a new code.' });
  }

  const expectedBuf = Buffer.from(record.code);
  const submittedBuf = Buffer.from(submittedCode);
  const isMatch =
    expectedBuf.length === submittedBuf.length &&
    crypto.timingSafeEqual(expectedBuf, submittedBuf);

  if (!isMatch) {
    record.attempts += 1;
    const remaining = MAX_ATTEMPTS - record.attempts;
    return res.status(401).json({
      success: false,
      error: `That code is wrong. ${remaining} attempt(s) left.`
    });
  }

  verificationCodes.delete(email);
  const role = email === 'admin@company.internal' ? 'admin' : 'reporter';

  return res.json({
    success: true,
    user: { email, role }
  });
});

// Start the server (always keep this at the bottom)
app.listen(PORT, () => {
  console.log(`BugLens backend server running on http://localhost:${PORT}`);
});
