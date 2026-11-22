// Load KEY=value lines from the project's .env file into process.env (local runs).
// Variables that are already set (for example by systemd's EnvironmentFile) win.
'use strict';

const fs = require('fs');
const path = require('path');

// Returns false when the file can't be read
function loadEnvFile(file) {
  let text;
  try { text = fs.readFileSync(file || path.join(__dirname, '..', '.env'), 'utf8'); } catch (e) { return false; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m || line.trim().startsWith('#') || process.env[m[1]] != null) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return true;
}

module.exports = { loadEnvFile };
