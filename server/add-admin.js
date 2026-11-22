// Create an admin login, or reset an existing one's password:
//   npm run add-admin -- <username> <password>
// On the VPS, point it at the live data folder:
//   sudo -u bookauthor DATA_DIR=/var/lib/bookauthor node server/add-admin.js <username> <password>
'use strict';

const { loadEnvFile } = require('./env');
if (process.env.ENV_FILE && !loadEnvFile(process.env.ENV_FILE)) {
  console.log(`Can't read ${process.env.ENV_FILE}. Pass DATA_DIR=... instead.`);
  process.exit(1);
}
loadEnvFile();

const [, , username, password] = process.argv;
if (!username || !password) {
  console.log('Usage: npm run add-admin -- <username> <password>');
  process.exit(1);
}
if (password.length < 8) {
  console.log('Passwords need at least 8 characters.');
  process.exit(1);
}
const { users, DATA_DIR } = require('./store');
const existed = !!users.find(username);
users.upsert(username, password);
console.log(`${existed ? 'Updated password for' : 'Created admin'} "${username}" in ${DATA_DIR}`);
