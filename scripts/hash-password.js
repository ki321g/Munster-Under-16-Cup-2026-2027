'use strict';

// Usage: npm run hash-password
// Prompts for a password (input hidden) and prints a bcrypt hash for ADMIN_PASSWORD_HASH.

const bcrypt = require('bcryptjs');

function prompt(question) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    if (!stdin.isTTY) {
      let buf = '';
      stdin.on('data', (d) => (buf += d));
      stdin.on('end', () => resolve(buf.split(/\r?\n/)[0]));
      return;
    }
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off('data', onData);
        stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        process.exit(1);
      } else if (ch === '\u007f' || ch === '\b') {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

(async () => {
  const password = await prompt('Admin password: ');
  if (password.length < 10) {
    console.error('Use at least 10 characters.');
    process.exit(1);
  }
  console.log('\nADMIN_PASSWORD_HASH=' + bcrypt.hashSync(password, 12));
})();
